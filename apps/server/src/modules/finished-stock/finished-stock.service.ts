import { orderOwnerFilter, orderOwnerId, ownedOrderSql } from '../../common/utils/order-read-scope.util';
import { dirname } from 'node:path';
import { CustomerDisplayService, orderCustomerCodeSql, type CustomerReference } from '../../common/services/customer-display.service';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository, SelectQueryBuilder } from 'typeorm';
import {
  DIMENSION_UNIT,
  FINISHED_BIZ_TYPE,
  FINISHED_BIZ_TYPE_OPTIONS,
  FINISHED_DOC_STATUS,
  FINISHED_DOC_STATUS_OPTIONS,
  ORDER_STATUS,
  PART_GROUP_OPTIONS,
  PART_TYPE_OPTIONS,
  PRODUCT_GROUP_TYPE_OPTIONS,
  SIDE_OPTIONS,
  STOCK_DIRECTION,
  customerDisplayOf,
  formatDimensionView,
  hasSocket,
  isValidSide,
  partGroupParts,
  productGroupTypeLabel,
  productLevelModel,
  productSideQtyRows,
  sideLabel,
  sanitizeItemCode,
  toMm,
} from '@hb-oms/shared';
import { keywordContainsSql, splitSearchKeywords } from '../../common/utils/keyword-search.util';
import { FinishedDoc } from './entities/finished-doc.entity';
import { FinishedItem } from './entities/finished-item.entity';
import { FinishedBalance } from './entities/finished-balance.entity';
import { User } from '../system/entities/user.entity';
import {
  ConfirmFinishedDocDto,
  CreateFinishedDocDto,
  QueryBalanceDto,
  QueryFinishedDocDto,
  QueryFinishedLineDto,
  QueryStockGroupOptionDto,
  ReverseFinishedDocDto,
  SaveFinishedStockColumnsDto,
  UpdateFinishedDocDto,
} from './dto/finished-stock.dto';
import { loadInboundQuota, quotaKey } from '../assembly/assembly-quota.util';
import {
  DeliveryNoteSourceRow,
  buildDeliveryRows,
  deliveryNoOf,
  sumByUnit,
} from './delivery-note.util';
import { InboundNoteSourceRow, buildInboundRows } from './inbound-note.util';
import {
  OUTBOUND_FAMILY_PARAMS,
  OUTBOUND_FAMILY_SQL,
  syncOrderFinishState,
} from '../order/order-owed.util';
// 仅取类型：期初入参形状定义在 opening 模块，此处 import type 编译后即擦除，无运行时耦合
import type { OpeningFinishedDto } from '../opening/dto/opening.dto';
import { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { auditOnCreate, auditOnUpdate } from '../../common/utils/audit.util';
import {
  ProductSnapshot,
  ProductSnapshotService,
} from '../../common/services/product-snapshot.service';
import { NumberGeneratorService } from '../../common/services/number-generator.service';
import { SystemConfigService } from '../system-config/system-config.service';
import { RecordOwnershipService } from '../../common/services/record-ownership.service';
import { dictLabeler, loadDictLabels } from '../../common/utils/dict-label.util';
import {
  assertBusinessDateNotFuture,
  assertBusinessToday,
  businessToday,
} from '../../common/utils/date-range.util';
import {
  EXPORT_ROW_LIMIT,
  addTipsSheet,
  cellString,
  createWorkbook,
  dateTimeText,
  importRejected,
  loadFirstSheet,
  styleSheet,
} from '../../common/utils/excel.util';
import { IdempotencyService } from '../../common/services/idempotency.service';
import { StocktakeLateService, type LateCorrection } from '../../common/services/stocktake-late.service';
import { finishedInventoryKey, InventoryEventsService, inventorySecond, SQL_TIME_FORMAT } from '../../common/services/inventory-events.service';
import { OrderReferenceLockService } from '../../common/services/order-reference-lock.service';
import { stageFinishedExportSheets, writeFinishedExportWorkbook, type FinishedExportRow } from './finished-stock-export.util';

/** 单据类型 → 采番前缀（设计文档 §4.7：期初走 FGO 序列） */
function prefixOf(bizType: string): string {
  if (bizType === FINISHED_BIZ_TYPE.INBOUND) return 'FGI';
  if (bizType === FINISHED_BIZ_TYPE.STOCKTAKE_GAIN || bizType === FINISHED_BIZ_TYPE.STOCKTAKE_LOSS) return 'FGA';
  if (bizType === FINISHED_BIZ_TYPE.REVERSAL) return 'FGR';
  return 'FGO';
}

/** 单据类型 → 方向：只有销售出库是出向，期初与生产入库都是入向 */
function directionOf(bizType: string): number {
  return bizType === FINISHED_BIZ_TYPE.SALE_OUTBOUND ? STOCK_DIRECTION.OUT : STOCK_DIRECTION.IN;
}

/** 成品出入库产品选择器中由全部可选记录去重得到的下拉项。 */
export interface StockGroupFilterOptions {
  customerNames: string[];
  productModels: string[];
  productTypes: string[];
  surfaceTypes: string[];
  colors: string[];
}

type FinishedListItem = FinishedItem & {
  groupTypes: ProductSnapshot['groupTypes'];
  materialThickness: string | null;
};

type FinishedItemFilters = { conditions: string[]; params: Record<string, string | number> };

type FinishedExportTrace = { itemId: number; poNo: string | null; originDocNo: string | null; occurredAt: string | null };

type FinishedExportColumn = {
  header: string;
  pick: (row: {
    doc: FinishedDoc;
    item: FinishedListItem;
    customerLabel: string;
    reversed: number;
    trace?: FinishedExportTrace;
  }) => string | number;
  alignLeft?: boolean;
};

const FINISHED_EXPORT_BATCH_SIZE = 50;

const PART_TYPES = PART_TYPE_OPTIONS.map(({ value }) => value);
const partMask = (parts: string[]) => PART_TYPES.reduce(
  (mask, part, index) => parts.includes(part) ? mask | (1 << index) : mask, 0,
);

// 每个部件占一位，SQL 用按位或合并同一订单产品的部件组，等价于共享包取部件并集。
const PRODUCT_PART_MASK_SQL = `(SELECT BIT_OR(CASE CAST(g.group_type AS BINARY)
  ${PART_GROUP_OPTIONS.map(({ value, parts }) => `WHEN '${value}' THEN ${partMask(parts)}`).join('\n')}
  ELSE ${partMask(partGroupParts(undefined))} END)
  FROM t_order_part_group g
  JOIN t_order_product p ON p.id = g.order_product_id
  JOIN t_order o ON o.id = p.order_id
  WHERE g.order_product_id = i.order_product_id AND CHAR_LENGTH(g.group_type) > 0)`;

function matchingPartMasks(label: string, railSection: string): string {
  const masks: number[] = [];
  for (let mask = 1; mask < (1 << PART_TYPES.length); mask++) {
    const parts = PART_TYPES.filter((_, index) => mask & (1 << index));
    if (productGroupTypeLabel(parts, railSection) === label) masks.push(mask);
  }
  return masks.join(',');
}

@Injectable()
export class FinishedStockService {
  constructor(
    private readonly customerDisplay: CustomerDisplayService,
    @InjectRepository(FinishedDoc) private readonly docRepo: Repository<FinishedDoc>,
    @InjectRepository(FinishedItem) private readonly itemRepo: Repository<FinishedItem>,
    @InjectRepository(FinishedBalance) private readonly balanceRepo: Repository<FinishedBalance>,
    private readonly dataSource: DataSource,
    // 成品锚产品行，故读产品级快照（部件组级快照留给外发用）
    private readonly productSnapshot: ProductSnapshotService,
    private readonly numberGenerator: NumberGeneratorService,
    // 「颜色」是可停用的业务字段（§5.7），导出列随开关增减；导出文件由服务端生成，
    // 前端的列显隐管不到，故这里也要读一次开关
    private readonly systemConfig: SystemConfigService,
    private readonly ownership: RecordOwnershipService,
    private readonly idempotency: IdempotencyService,
    private readonly orderReferenceLock: OrderReferenceLockService,
    private readonly inventory: InventoryEventsService,
    private readonly late: StocktakeLateService,
  ) {}

  /* ==================== 查询 ==================== */

  async getColumnPreferences(userId: number) {
    const user = await this.dataSource.getRepository(User).findOne({
      select: { id: true, finishedStockHiddenColumns: true }, where: { id: userId },
    });
    if (!user) throw new NotFoundException('用户不存在');
    return { hiddenColumns: user.finishedStockHiddenColumns };
  }

  async saveColumnPreferences(userId: number, dto: SaveFinishedStockColumnsDto) {
    const update = this.dataSource.getRepository(User).createQueryBuilder().update()
      .set({ finishedStockHiddenColumns: dto.hiddenColumns, updatedAt: () => 'updated_at' })
      .where('id = :userId', { userId });
    // 多台设备同时带入旧偏好时只初始化一次，避免覆盖已保存的账号设置。
    if (dto.onlyIfUnset) update.andWhere('finished_stock_hidden_columns IS NULL');
    const result = await update.execute();
    return result.affected ? { hiddenColumns: dto.hiddenColumns } : this.getColumnPreferences(userId);
  }

  /** 列表每行附带 `canModify`，供前端禁用草稿的编辑、作废与确认按钮。 */
  async findList(query: QueryFinishedDocDto, user: CurrentUserPayload) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const owner = orderOwnerId(user);
    const qb = this.buildDocQuery(query, owner);
    const { conditions, params } = await this.buildItemFilters(query);
    if (conditions.length) {
      qb.andWhere(`EXISTS (SELECT 1 FROM t_finished_item i WHERE i.doc_id = d.id AND ${conditions.join(' AND ')})`, params);
    }
    this.applySearchKeywords(qb, query.keyword, true);
    const [docs, total] = await qb.skip((page - 1) * pageSize).take(pageSize).getManyAndCount();
    const byDoc = await this.loadListItems(docs.map((doc) => doc.id), owner);
    const visibleDocs = owner === null ? docs : docs.filter((doc) => byDoc.has(doc.id));
    const modifiable = await this.ownership.canModifyMany('finished', visibleDocs, user);
    return {
      list: visibleDocs.map((doc, index) => {
        const items = byDoc.get(doc.id) ?? [];
        return Object.assign(doc, {
          items,
          itemCount: items.length,
          totalQty: items.reduce((sum, item) => sum + (item.quantity || 0), 0),
          canModify: modifiable[index],
        });
      }),
      total,
      page,
      pageSize,
    };
  }

  /** 筛选和分页基于明细行，单据合计仍按整单计算。 */
  async findLines(query: QueryFinishedLineDto, user: CurrentUserPayload) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const owner = orderOwnerId(user);
    const filters = await this.buildItemFilters(query);
    const { total, itemTotal, references, docs, items, totals } = await this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      const qb = this.buildLineQuery(query, owner, manager, filters);
      const count = await qb.clone().select('COUNT(*)', 'total').addSelect('COUNT(i.id)', 'itemTotal')
        .orderBy().getRawOne<{ total: string; itemTotal: string }>();
      const total = Number(count?.total ?? 0);
      const itemTotal = Number(count?.itemTotal ?? 0);
      if (page > Math.ceil(total / pageSize)) return { total, itemTotal, references: [], docs: [], items: [], totals: [] };
      const references = await qb.select('d.id', 'docId').addSelect('i.id', 'itemId')
        .orderBy('d.docDate', 'DESC')
        .addOrderBy('i.productionNo', 'ASC')
        .addOrderBy('i.productName', 'ASC')
        .addOrderBy('i.customerName', 'ASC')
        // 同日同生产单、产品和客户时保留原有单据和单内顺序，保证分页稳定。
        .addOrderBy('d.id', 'DESC')
        .addOrderBy('i.sort', 'ASC').addOrderBy('i.id', 'ASC')
        .offset((page - 1) * pageSize).limit(pageSize)
        .getRawMany<{ docId: number; itemId: number | null }>();
      const docIds = [...new Set(references.map(({ docId }) => docId))];
      const itemIds = references.flatMap(({ itemId }) => itemId == null ? [] : [itemId]);
      const docs = await manager.getRepository(FinishedDoc).findBy({ id: In(docIds) });
      const itemRepo = manager.getRepository(FinishedItem);
      const items = await this.enrichListItems(await itemRepo.findBy({ id: In(itemIds) }), manager);
      const totals = await itemRepo.createQueryBuilder('i')
        .select('i.docId', 'docId').addSelect('COUNT(*)', 'itemCount').addSelect('SUM(i.quantity)', 'totalQty')
        .where('i.docId IN (:...docIds)', { docIds }).groupBy('i.docId')
        .getRawMany<{ docId: number; itemCount: string; totalQty: string }>();
      return { total, itemTotal, references, docs, items, totals };
    });
    if (!docs.length) return { list: [], total, itemTotal, page, pageSize };

    const editable = await this.ownership.canModifyMany('finished', docs, user);
    const totalsByDoc = new Map(totals.map((row) => [row.docId, row]));
    const docsById = new Map(docs.map((doc, index) => {
      const counts = totalsByDoc.get(doc.id);
      return [doc.id, Object.assign(doc, {
        itemCount: Number(counts?.itemCount ?? 0),
        totalQty: Number(counts?.totalQty ?? 0),
        canModify: editable[index],
      })] as const;
    }));
    const itemsById = new Map(items.map((item) => [item.id, item]));
    const list = references.map(({ docId, itemId }) => ({
      doc: docsById.get(docId)!,
      item: itemId === null ? null : itemsById.get(itemId)!,
    }));
    return { list, total, itemTotal, page, pageSize };
  }

  /** 单据级条件与整单归属校验。 */
  private buildDocQuery(query: QueryFinishedDocDto, owner: number | null, manager?: EntityManager) {
    const qb = (manager?.getRepository(FinishedDoc) ?? this.docRepo).createQueryBuilder('d');
    if (owner !== null) qb.andWhere(this.ownedDocSql('d.id', ':owner'), { owner });
    if (query.bizType) qb.andWhere('d.bizType = :bt', { bt: query.bizType });
    if (query.direction != null) qb.andWhere('d.direction = :dir', { dir: query.direction });
    if (query.status != null) qb.andWhere('d.status = :st', { st: query.status });
    if (query.dateFrom) qb.andWhere('d.docDate >= :df', { df: query.dateFrom });
    if (query.dateTo) qb.andWhere('d.docDate <= :dt', { dt: query.dateTo });
    return qb.orderBy('d.id', 'DESC');
  }

  private async buildItemFilters(query: QueryFinishedDocDto, inchFactor?: number): Promise<FinishedItemFilters> {
    let dimensionMm = query.dimensionMm;
    if (query.dimensionInch != null) {
      if (dimensionMm != null) throw new BadRequestException('产品规格只能选择一种单位');
      const inchToMm = inchFactor ?? (await this.systemConfig.getFeatureFlags()).inchToMm;
      dimensionMm = toMm(query.dimensionInch, DIMENSION_UNIT.INCH, inchToMm);
      if (dimensionMm < 1 || dimensionMm > 2147483647) throw new BadRequestException('产品规格超出可查询范围');
    }
    const itemFilters: string[] = [];
    const itemParams: Record<string, string | number> = {};
    const productionNo = query.productionNo?.trim();
    const productName = query.productName?.trim();
    const group = PRODUCT_GROUP_TYPE_OPTIONS.find(({ value }) => value === query.groupType);
    if (productionNo) {
      itemFilters.push(keywordContainsSql('i.production_no', ':productionNo'));
      itemParams.productionNo = productionNo;
    }
    if (productName) {
      itemFilters.push(keywordContainsSql('i.product_name', ':productName'));
      itemParams.productName = productName;
    }
    if (dimensionMm != null) {
      itemFilters.push('i.dimension_mm = :dimensionMm');
      itemParams.dimensionMm = dimensionMm;
    }
    if (group) {
      itemFilters.push(`FIND_IN_SET(${PRODUCT_PART_MASK_SQL},
        IF(CAST(i.rail_section AS BINARY) = 'two_section', :twoSectionMasks, :threeSectionMasks)) > 0`);
      itemParams.twoSectionMasks = matchingPartMasks(group.label, 'two_section');
      itemParams.threeSectionMasks = matchingPartMasks(group.label, 'three_section');
    }
    return { conditions: itemFilters, params: itemParams };
  }

  /** 列表、导出预检和 Excel 按同一明细行匹配。保留无明细历史单的列表占位行。 */
  private buildLineQuery(
    query: QueryFinishedDocDto, owner: number | null, manager: EntityManager,
    filters: FinishedItemFilters,
  ) {
    const qb = this.buildDocQuery(query, owner, manager).leftJoin(FinishedItem, 'i', 'i.docId = d.id');
    if (filters.conditions.length) qb.andWhere(filters.conditions.join(' AND '), filters.params);
    this.applySearchKeywords(qb, query.keyword, false);
    return qb;
  }

  private applySearchKeywords(qb: SelectQueryBuilder<FinishedDoc>, keyword: string | undefined, wholeDoc: boolean) {
    const terms = splitSearchKeywords(keyword);
    if (terms.length && !wholeDoc) qb.leftJoin('t_order', 'o', 'o.id = i.order_id');
    terms.forEach((term, index) => {
      const key = `keyword${index}`;
      const match = (column: string) => keywordContainsSql(column, `:${key}`);
      const itemMatches = [
        'i.order_no', 'i.customer_name', 'i.production_no', 'i.item_no', 'i.product_name',
        'i.product_model', orderCustomerCodeSql(),
      ].map(match).join(' OR ');
      const itemScope = wholeDoc
        ? `EXISTS (
          SELECT 1 FROM t_finished_item i LEFT JOIN t_order o ON o.id = i.order_id
          WHERE i.doc_id = d.id AND (${itemMatches})
        )`
        : `(${itemMatches})`;
      qb.andWhere(`(${match('d.docNo')} OR ${itemScope})`, { [key]: term });
    });
  }

  private async loadListItems(docIds: number[], owner: number | null, manager?: EntityManager) {
    const byDoc = new Map<number, FinishedListItem[]>();
    if (!docIds.length) return byDoc;
    const items = await this.enrichListItems(await this.loadVisibleItems(docIds, owner, true, manager), manager);
    items.forEach((it) => {
      const arr = byDoc.get(it.docId) ?? [];
      arr.push(it);
      byDoc.set(it.docId, arr);
    });
    return byDoc;
  }

  private async enrichListItems(items: FinishedItem[], manager?: EntityManager): Promise<FinishedListItem[]> {
    if (!items.length) return [];
    const productIds = items.map((it) => it.orderProductId);
    const [itemSnapshots, thicknessByProduct] = await Promise.all([
      this.productSnapshot.load(manager ?? null, productIds, { includeCancelledOrder: true }),
      this.loadThicknessByProduct(productIds, manager),
    ]);
    return items.map((it) => Object.assign(it, {
      groupTypes: itemSnapshots.get(it.orderProductId)?.groupTypes ?? [],
      materialThickness: thicknessByProduct.get(it.orderProductId) ?? null,
    }));
  }

  /** 详情附带 `canModify` 与 `editors`，供草稿编辑页展示修改权限。 */
  async findOne(id: number, user: CurrentUserPayload) {
    const owner = orderOwnerId(user);
    const doc = await this.mustGet(id, owner);
    const rawItems = await this.loadVisibleItems([id], owner);
    if (owner !== null && !rawItems.length) throw new NotFoundException('单据不存在');
    const items = doc.bizType === FINISHED_BIZ_TYPE.SALE_OUTBOUND
      ? await this.customerDisplay.attachDeliveryCustomerNames(rawItems)
      : rawItems;
    const itemSnapshots = await this.productSnapshot.load(
      null,
      items.map((it) => it.orderProductId),
      { includeCancelledOrder: true },
    );
    // 已被红字冲销的数量（按原明细行聚合），供界面显示可再冲销余量
    const reversed = await this.loadReversedQty(items.map((it) => it.id));
    return Object.assign(doc, {
      canModify: await this.ownership.canModify('finished', doc, user),
      editors: await this.ownership.editorsText('finished', doc),
      items: items.map((it) =>
        Object.assign(it, {
          groupTypes: itemSnapshots.get(it.orderProductId)?.groupTypes ?? [],
          reversedQty: reversed.get(it.id) ?? 0,
          reversibleQty: Math.max((it.quantity || 0) - (reversed.get(it.id) ?? 0), 0),
        }),
      ),
      totalQty: items.reduce((s, it) => s + (it.quantity || 0), 0),
    });
  }

  /* ==================== 送货单（打印取数） ==================== */

  /**
   * 送货单取数（CLAUDE.md §5.6「送货单打印」）：一张**销售出库单**出一张送货单。
   *
   * 锚点选出库单而不是新建一张送货单表：出库单就是发货动作本身，客户/生产单号/
   * 型号/规格/数量都已快照，且受结存守卫，账实一致；纸质单专有的托数等信息借用备注格。
   *
   * 本方法**不持有任何版式知识**——候选字段一律给全，哪几列上纸面由前端模板注册表决定。
   * 出库明细缺的四个字段（PO#/物料编码/产品名称/产品要求描述/订单单位）不在快照里，
   * 这里 JOIN 订单侧实时取：送货单是只读展示，不落库，不构成新的快照口径。
   */
  async buildDeliveryNote(id: number, user: CurrentUserPayload) {
    const owner = orderOwnerId(user);
    const doc = await this.mustGet(id, owner);
    if (doc.bizType !== FINISHED_BIZ_TYPE.SALE_OUTBOUND) {
      throw new BadRequestException(
        '只有「销售出库」单可以打印送货单（生产入库 / 期初 / 红字冲销单都不是对客户的发货动作）',
      );
    }
    if (doc.status === FINISHED_DOC_STATUS.CANCELLED) {
      throw new BadRequestException('该单据已作废，不能打印送货单');
    }

    const raw: Array<
      DeliveryNoteSourceRow & {
        customer_name: string | null;
        customer_id: number | null;
        salesman: string | null;
        merchandiser: string | null;
        delivery_address: string | null;
      }
    > = await this.dataSource.query(
      `SELECT i.id, i.sort, i.order_product_id, i.side, i.quantity,
              i.order_no, i.customer_name, i.production_no, i.item_no,
              i.product_model, i.dimension_mm, i.dimension_text,
              CASE WHEN p.id IS NULL THEN i.color ELSE p.color END AS color,
              CASE WHEN p.id IS NULL THEN i.surface_type ELSE p.surface_type END AS surface_type,
              i.remark,
              p.material_code, p.customer_drawing_no, p.product_name, p.product_requirement,
              p.unit, p.dimension_raw, p.dimension_unit, p.delivery_address,
              p.is_split, p.rail_section,
              (SELECT GROUP_CONCAT(g.group_type ORDER BY g.sort, g.id) FROM t_order_part_group g
                WHERE g.order_product_id = p.id) AS group_types,
              o.po_no, o.customer_id, o.salesman, o.merchandiser
         FROM t_finished_item i
         LEFT JOIN t_order_product p ON p.id = i.order_product_id
         LEFT JOIN t_order o ON o.id = p.order_id
        WHERE i.doc_id = ?${owner === null ? '' : ` AND ${this.ownedDocSql('i.doc_id')}`}
        ORDER BY i.sort ASC, i.id ASC`,
      owner === null ? [id] : [id, owner],
    );
    if (!raw.length) throw new BadRequestException('该单据没有明细，无法打印送货单');

    // 历史订单可能以代码为名称快照，收货方以关联档案为准。
    const recipients = await this.customerDisplay.deliveryRecipients(raw.map((row) => ({
      orderNo: row.order_no,
      orderProductId: Number(row.order_product_id),
      customerId: row.customer_id,
      customerName: row.customer_name,
    })));
    const conflict = await this.customerDisplay.describeDeliveryConflict(recipients);
    if (conflict) {
      throw new BadRequestException(
        `本单含 ${conflict.count} 个客户的货（${conflict.labels}），` +
          '一张送货单只能对应一个客户，请按客户分单出库后再打印',
      );
    }

    // 同名多码时，地址、电话和模板取明细顺序中首个可识别的档案。
    const firstRecipient = recipients.find((row) => row.customer) ?? recipients[0];
    const customer = firstRecipient.customer;
    const snapshotName = recipients[0].fields.customerName?.trim();
    const customerName = !snapshotName || snapshotName === recipients[0].customer?.customerCode
      ? firstRecipient.name
      : snapshotName;
    const customerCodeLabels = [...new Set(recipients.map((row) => customerDisplayOf(row.fields, true)).filter(Boolean))];

    // 送货单「表面处理」格取订单产品行的表面处理 + 颜色（订单产品已删时才回落明细快照），
    // 字典在服务端转中文并拼成「表面处理/颜色」，页面与 PDF 同值
    const surfaceLabeler = dictLabeler(await loadDictLabels(this.dataSource, ['surface_type']));
    // 「料厚」列（2026-09-26）：与入库单同一取法（各部件组料厚按组序去重「/」并列）
    const thickness = await this.loadThicknessByProduct(raw.map((r) => Number(r.order_product_id)));
    const rows = buildDeliveryRows(
      raw,
      (v) => surfaceLabeler('surface_type', v),
      (pid) => thickness.get(pid) ?? '',
    );
    const totals = sumByUnit(rows);
    const joinDistinct = (list: Array<string | null>) =>
      [...new Set(list.map((v) => String(v ?? '').trim()).filter(Boolean))].join('、');

    return {
      docId: doc.id,
      docNo: doc.docNo,
      /** 纸面「NO:」——由单号派生，不采番（见 deliveryNoOf 注释） */
      deliveryNo: deliveryNoOf(doc.docNo),
      docDate: doc.docDate,
      bizType: doc.bizType,
      status: doc.status,
      /** 单头备注：纸面合计行的备注格（车间在那里写「共19托」这类装箱信息） */
      remark: doc.remark ?? '',
      /** 制单 = 开这张出库单的人 */
      creatorName: doc.creatorName ?? '',
      customerName,
      customerCode: customer?.customerCode ?? '',
      customerCodeLabels,
      customerPhone: customer?.contactPhone ?? '',
      /**
       * 纸面「收货地址」（2026-09-25 调整，2026-09-26 标签由「送货地址」改名）：**优先取订单产品行的「交货地址」**——同一客户不同订单
       * 可能送不同地点，订单上的才是这一次的实际去处；订单没填才回落客户资料的送货地址。
       * 一张出库单跨多个产品行且地址不同时去重后用「；」并列，不悄悄只取其一。
       */
      customerAddress:
        [...new Set(raw.map((r) => String(r.delivery_address ?? '').trim()).filter(Boolean))].join('；') ||
        (customer?.deliveryAddress ?? ''),
      /** 客户绑定的模板编码；空串 = 前端取系统配置的全局默认 */
      templateCode: customer?.deliveryTemplate?.trim() ?? '',
      salesman: joinDistinct(raw.map((r) => r.salesman)),
      merchandiser: joinDistinct(raw.map((r) => r.merchandiser)),
      rows,
      totals,
      /** 全单单位是否一致：一致时表头写「数量（套）」，不一致则退化为「数量」+ 单元格带单位 */
      unitConsistent: totals.length <= 1,
      unitLabel: totals.length === 1 ? totals[0].unitLabel : null,
    };
  }

  /* ==================== 入库单（打印取数） ==================== */

  /**
   * 入库单取数（CLAUDE.md §5.6「入库单打印」）：一张**生产入库单**出一张入库单。
   *
   * 车间原本手工填一张 A5 的《成品入库单》交仓库收货，与系统里的生产入库单记的是
   * 同一件事。锚点选既有出入库单而不是新建一张入库单表：入库单据本身就是入库动作，
   * 产品型号/规格/数量都已快照且受装配闸门守卫（§5.6），账实一致。
   *
   * 与送货单一样**不持有版式知识**——候选字段一律给全，哪几列上纸面由前端纸面组件决定。
   * 出库明细缺的三个字段（订单单位、规格原值与单位）不在快照里，这里 JOIN 订单侧实时取：
   * 入库单是只读展示，不落库，不构成新的快照口径。
   */
  async buildInboundNote(id: number, user: CurrentUserPayload) {
    const owner = orderOwnerId(user);
    const doc = await this.mustGet(id, owner);
    if (doc.bizType !== FINISHED_BIZ_TYPE.INBOUND) {
      throw new BadRequestException(
        '只有「生产入库」单可以打印入库单（期初 / 销售出库 / 红字冲销单都不是车间的入库动作）',
      );
    }
    if (doc.status === FINISHED_DOC_STATUS.CANCELLED) {
      throw new BadRequestException('该单据已作废，不能打印入库单');
    }

    const raw: InboundNoteSourceRow[] = await this.dataSource.query(
      `SELECT i.id, i.sort, i.order_product_id, i.side, i.quantity,
              i.order_no, i.production_no, i.item_no, i.product_model, i.product_type,
              i.dimension_mm, i.dimension_text, i.color, i.surface_type, i.remark,
              p.product_name, p.unit, p.dimension_raw, p.dimension_unit,
              p.is_split, p.rail_section,
              (SELECT GROUP_CONCAT(g.group_type ORDER BY g.sort, g.id) FROM t_order_part_group g
                WHERE g.order_product_id = p.id) AS group_types
         FROM t_finished_item i
         LEFT JOIN t_order_product p ON p.id = i.order_product_id
        WHERE i.doc_id = ?${owner === null ? '' : ` AND ${this.ownedDocSql('i.doc_id')}`}
        ORDER BY i.sort ASC, i.id ASC`,
      owner === null ? [id] : [id, owner],
    );
    if (!raw.length) throw new BadRequestException('该单据没有明细，无法打印入库单');

    // 车间是 assembly_workshop 字典值，纸面要印中文；服务端转一次，
    // 页面与 PDF 走同一个值（前端纸面组件因此不必再引字典）
    // 车间与表面处理（纸面「颜色」格，见 colorTextOf）一次取齐
    const label = dictLabeler(await loadDictLabels(this.dataSource, ['assembly_workshop', 'surface_type']));

    /*
     * 纸面「车间：」——**单头填了用单头，没填则回溯装配批次**（2026-08-14 使用部门反馈：
     * 入库单的 workTeam 是选填的，不填就印出一张车间空白的单子）。
     *
     * 装配车间的事实源在**批次级** `t_assembly_batch.workshop`（§5.6：订单环节不安排车间），
     * 所以这里按本单涉及的订单产品行去聚合；一单可能来自多个车间，去重后并列
     * （与装配列表、订单跟踪台账的「装配车间」列同一个 GROUP_CONCAT 口径）。
     * 未排产/批次没填车间时聚合为空，纸面留白由仓管手写——回溯不到就不硬造。
     */
    const productIds = [...new Set(raw.map((r) => Number(r.order_product_id)).filter((v) => v > 0))];
    let workshopLabel = label('assembly_workshop', doc.workTeam);
    if (!workshopLabel && productIds.length) {
      const asm: Array<{ workshops: string | null }> = await this.dataSource.query(
        `SELECT GROUP_CONCAT(DISTINCT NULLIF(workshop, '') ORDER BY workshop SEPARATOR ',') AS workshops
           FROM t_assembly_batch
          WHERE order_product_id IN (${productIds.map(() => '?').join(',')})`,
        productIds,
      );
      workshopLabel = String(asm[0]?.workshops ?? '')
        .split(',')
        .filter(Boolean)
        .map((v) => label('assembly_workshop', v))
        .join('、');
    }

    const thickness = await this.loadThicknessByProduct(productIds);
    const rows = buildInboundRows(raw, (v) => label('surface_type', v), (pid) => thickness.get(pid) ?? '');
    const totals = sumByUnit(rows);

    return {
      docId: doc.id,
      /**
       * 纸面「入库单号」——**直接印系统单号**（如 FGI260814-0001），不加 NO 前缀，
       * 不像送货单那样派生成日期形态：入库单是内部凭证，印原号才能直接回查到单据。
       */
      docNo: doc.docNo,
      docDate: doc.docDate,
      bizType: doc.bizType,
      status: doc.status,
      /** 纸面单头的「车间：」——单头值优先，为空时回溯自装配批次（见上方注释） */
      workshopLabel,
      remark: doc.remark ?? '',
      /** 签名栏「制单」= 开这张入库单的人；主管、质检系统无对应字段，留空手签 */
      creatorName: doc.creatorName ?? '',
      rows,
      /** 分单位合计：纸面暂不印合计行（模板没有这一行），保留供日后加行时直接取用 */
      totals,
      unitConsistent: totals.length <= 1,
      unitLabel: totals.length === 1 ? totals[0].unitLabel : null,
    };
  }

  /**
   * 单据导出及打印共用：订单产品各部件组料厚按组序（sort, id）去重后用「/」并列。
   * 外/中/内轨料厚常不同，只取一个会漏；与台账 joinGroupField 同一写法（按组序、去重、「/」）。
   * 在 JS 里去重而不是 GROUP_CONCAT(DISTINCT … ORDER BY sort)：后者无法按非去重列排序。
   */
  private async loadThicknessByProduct(productIds: number[], manager?: EntityManager): Promise<Map<number, string>> {
    const map = new Map<number, string>();
    const ids = [...new Set(productIds.filter((id) => Number.isInteger(id) && id > 0))];
    if (!ids.length) return map;
    const rows: Array<{ pid: number; t: string | null }> = await (manager ?? this.dataSource).query(
      `SELECT order_product_id AS pid, TRIM(material_thickness) AS t
         FROM t_order_part_group
        WHERE order_product_id IN (${ids.map(() => '?').join(',')})
        ORDER BY order_product_id, sort, id`,
      ids,
    );
    const seen = new Map<number, string[]>();
    for (const r of rows) {
      const t = String(r.t ?? '').trim();
      if (!t) continue;
      const list = seen.get(Number(r.pid)) ?? [];
      if (!list.includes(t)) list.push(t);
      seen.set(Number(r.pid), list);
    }
    seen.forEach((list, pid) => map.set(pid, list.join('/')));
    return map;
  }

  /** 成品库存（只读结存查询）：余额行 + 订单侧展示信息 */
  async findBalance(query: QueryBalanceDto, user: CurrentUserPayload) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const where: string[] = ['1 = 1'];
    const params: Array<string | number> = [];
    const owner = orderOwnerId(user);
    if (owner !== null) {
      where.push('o.creator_id = ?');
      params.push(owner);
    }

    // 默认只看有结存；零结存行是历史痕迹，日常不看
    if (query.onlyInStock !== false) where.push('b.quantity <> 0');
    if (query.orderProductId) {
      where.push('b.order_product_id = ?');
      params.push(query.orderProductId);
    }
    if (query.side != null) {
      where.push('b.side = ?');
      params.push(query.side);
    }
    if (query.surfaceType) {
      where.push('b.surface_type = ?');
      params.push(query.surfaceType);
    }
    if (query.keyword) {
      where.push(`(b.item_no LIKE ? OR b.product_name LIKE ? OR b.product_model LIKE ?
                   OR o.order_no LIKE ? OR o.customer_name LIKE ? OR o.production_no LIKE ? OR ${orderCustomerCodeSql()} LIKE ?)`);
      const kw = `%${query.keyword}%`;
      params.push(kw, kw, kw, kw, kw, kw, kw);
    }

    const fromSql = `
        FROM t_finished_balance b
        LEFT JOIN t_order o         ON o.id = b.order_id
        LEFT JOIN t_order_product p ON p.id = b.order_product_id
       WHERE ${where.join(' AND ')}`;

    const countRows: Array<{ cnt: number | string }> = await this.dataSource.query(
      `SELECT COUNT(*) AS cnt ${fromSql}`,
      params,
    );
    const rows: any[] = await this.dataSource.query(
      `SELECT b.*, o.order_no AS orderNo, o.customer_name AS customerName,
              o.production_no AS productionNo
       ${fromSql}
       ORDER BY b.item_no ASC, b.id DESC
       LIMIT ? OFFSET ?`,
      [...params, pageSize, (page - 1) * pageSize],
    );
    const productSnapshots = await this.productSnapshot.load(
      null,
      rows.map((r) => Number(r.order_product_id)),
      { includeCancelledOrder: true },
    );

    return {
      list: rows.map((r) => {
        const snapshot = productSnapshots.get(Number(r.order_product_id));
        return {
          id: Number(r.id),
          orderId: Number(r.order_id),
          orderProductId: Number(r.order_product_id),
          orderNo: r.orderNo ?? null,
          customerName: r.customerName ?? null,
          productionNo: r.productionNo ?? null,
          itemNo: r.item_no,
          // 成品库存只展示订单产品名称原值；历史余额快照仅在订单产品已不存在时兜底。
          productName: snapshot?.productName ?? r.product_name,
          groupTypes: snapshot?.groupTypes ?? [],
          productModel: r.product_model,
          productType: r.product_type,
          groupType: r.group_type,
          railSection: r.rail_section,
          dimensionMm: Number(r.dimension_mm) || 0,
          dimensionText: r.dimension_text,
          surfaceType: r.surface_type,
          color: r.color,
          side: r.side,
          batchNo: r.batch_no,
          quantity: Number(r.quantity) || 0,
        };
      }),
      total: Number(countRows?.[0]?.cnt ?? 0),
      page,
      pageSize,
    };
  }

  /**
   * 可出入库的**产品行**选项（2026-08-10 由部件组升级——入库对象是装配产出的整套滑轨）：
   * - 入库（inbound）附「可入库量」= Σ已完成装配 − Σ已入库（§4.4 闸门口径）；
   * - 出库（sale_outbound）附当前结存，供选行时看清能发多少。
   */
  async findGroupOptions(query: QueryStockGroupOptionDto, user: CurrentUserPayload) {
    // 选择器没有分页：未显式传 limit 时必须返回完整结果。此前默认截断 200、页面再显式
    // 传 500，会因卡口产品展开左右两行而出现“筛选后 532 行、清空后反而 527 行”的假象。
    // limit 仅保留给批量导入等明确需要保护上限的内部调用。
    const limit = query.limit == null
      ? undefined
      : Math.min(Math.max(query.limit, 1), 500);
    const rows = await this.loadGroupOptionCandidates(query, orderOwnerId(user), limit);
    if (!rows.length) return [];

    const productIds = rows.map((r) => Number(r.productId));
    const snaps = await this.productSnapshot.load(null, productIds);

    // 每个产品按其卡口口径展开 side，附额度/结存
    const keys: Array<{ orderProductId: number; side: string }> = [];
    rows.forEach((r) => {
      const socket = hasSocket(r.productType);
      const snap = snaps.get(Number(r.productId));
      productSideQtyRows(socket, Number(r.qtyPcs) || 0, snap?.productSide)
        .forEach(({ side }) => keys.push({ orderProductId: Number(r.productId), side }));
    });
    const [quota, balances, outbound] = await Promise.all([
      loadInboundQuota(this.dataSource.manager, keys),
      this.loadBalanceMap(this.dataSource.manager, keys),
      this.loadOutboundMap(this.dataSource.manager, keys),
    ]);

    const options = rows.map((r) => {
      const pid = Number(r.productId);
      const socket = hasSocket(r.productType);
      const snap = snaps.get(pid);
      const groupTypes = String(r.groupTypes ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
      const railSection = snap?.railSection ?? r.railSection ?? null;
      // 成品按产品行记录总支数；卡口产品的订单应发数按左右展开后，
      // 才能与出库明细的 (产品行, 边别) 锚点一一对应。
      const sideQtyRows = productSideQtyRows(
        socket,
        snap?.qtyPcs ?? (Number(r.qtyPcs) || 0),
        snap?.productSide,
      );
      const orderedQtyBySide = new Map(
        sideQtyRows.map((row) => [row.side, row.qty] as [string, number]),
      );
      const sides = sideQtyRows.map(({ side }) => {
        const q = quota.get(quotaKey(pid, side));
        const orderedQty = orderedQtyBySide.get(side) ?? 0;
        const outboundQty = outbound.get(quotaKey(pid, side)) ?? 0;
        return {
          side,
          sideLabel: sideLabel(side),
          assembledQty: q?.assembledQty ?? 0,
          inboundQty: q?.inboundQty ?? 0,
          /** 可入库量（入库时的硬上限） */
          quota: q?.quota ?? 0,
          /** 当前结存（出库时的硬上限） */
          stockQty: balances.get(quotaKey(pid, side))?.quantity ?? 0,
          /** 订单应发数（支，卡口已按左/右边别拆分） */
          orderedQty,
          /** 累计销售出库数（支，已确认销售出库与对应红字冲销自然抵扣） */
          outboundQty,
          /** 发货欠数（支），允许为负数以如实反映超发 */
          deliveryOwed: orderedQty - outboundQty,
        };
      });
      return {
        orderProductId: pid,
        orderId: Number(r.orderId),
        orderNo: r.orderNo ?? null,
        customerName: r.customerName ?? null,
        productionNo: r.productionNo ?? null,
        itemNo: r.itemNo ?? null,
        productModel: snap?.productModel ?? r.productModel ?? null,
        productName: snap?.productName ?? null,
        productSide: snap?.productSide ?? '',
        productType: r.productType ?? null,
        groupTypes,
        railSection,
        dimensionText: snap?.dimensionText ?? null,
        surfaceType: r.surfaceType ?? null,
        color: r.color ?? null,
        qtyPcs: Number(r.qtyPcs) || 0,
        socket,
        sides,
        // 只给本地选择器使用，不参与建单 payload；产品级型号由快照服务补进索引。
        searchText: query.includeSearchText
          ? `${r.keywordText ?? ''}|${snap?.productModel ?? r.productModel ?? ''}|${productGroupTypeLabel(groupTypes, railSection)}`
          : undefined,
      };
    });
    return this.customerDisplay.attachDeliveryCustomerNames(options);
  }

  /**
   * 客户、产品型号、产品类型、表面处理、颜色下拉项来自当前范围内的全部产品行，不能从最多
   * 500 条的选择结果反推，否则较早订单中仍然有效的条件会从下拉框消失。
   */
  async findGroupFilterOptions(
    query: QueryStockGroupOptionDto,
    user: CurrentUserPayload,
  ): Promise<StockGroupFilterOptions> {
    const owner = orderOwnerId(user);
    const dropdownQuery = {
      onlyOpening: query.onlyOpening,
      deliveryFrom: query.deliveryFrom,
      deliveryTo: query.deliveryTo,
      customerName: query.customerName,
      productModel: query.productModel,
      productType: query.productType,
      surfaceType: query.surfaceType,
      color: query.color,
    };
    // 选项按「客户 → 产品型号 → 产品类型 → 表面处理 → 颜色」单向级联，只受上级条件约束。
    // 前端切换上级时会清空下级，因此下级旧值不能反过来压缩上级选项，否则会出现
    // 准备切换型号时只能看到当前表面处理/颜色所对应型号的假死现象。
    const [customerRows, modelRows, productTypeRows, surfaceRows, colorRows] = await Promise.all([
      this.loadGroupOptionCandidates({
        onlyOpening: dropdownQuery.onlyOpening,
        deliveryFrom: dropdownQuery.deliveryFrom,
        deliveryTo: dropdownQuery.deliveryTo,
      }, owner),
      this.loadGroupOptionCandidates({
        onlyOpening: dropdownQuery.onlyOpening,
        deliveryFrom: dropdownQuery.deliveryFrom,
        deliveryTo: dropdownQuery.deliveryTo,
        customerName: dropdownQuery.customerName,
      }, owner),
      this.loadGroupOptionCandidates({
        onlyOpening: dropdownQuery.onlyOpening,
        deliveryFrom: dropdownQuery.deliveryFrom,
        deliveryTo: dropdownQuery.deliveryTo,
        customerName: dropdownQuery.customerName,
        productModel: dropdownQuery.productModel,
      }, owner),
      this.loadGroupOptionCandidates({
        onlyOpening: dropdownQuery.onlyOpening,
        deliveryFrom: dropdownQuery.deliveryFrom,
        deliveryTo: dropdownQuery.deliveryTo,
        customerName: dropdownQuery.customerName,
        productModel: dropdownQuery.productModel,
        productType: dropdownQuery.productType,
      }, owner),
      this.loadGroupOptionCandidates({
        onlyOpening: dropdownQuery.onlyOpening,
        deliveryFrom: dropdownQuery.deliveryFrom,
        deliveryTo: dropdownQuery.deliveryTo,
        customerName: dropdownQuery.customerName,
        productModel: dropdownQuery.productModel,
        productType: dropdownQuery.productType,
        surfaceType: dropdownQuery.surfaceType,
      }, owner),
    ]);
    const distinct = (values: Array<unknown>) =>
      [...new Set(values.map((value) => String(value ?? '').trim()).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, 'zh-CN'));
    return {
      customerNames: distinct(customerRows.map((row) => row.customerName)),
      productModels: distinct(modelRows.map((row) => row.productModel)),
      productTypes: distinct(productTypeRows.flatMap((row) =>
        String(row.productType ?? '').split(',').map((value) => value.trim()).filter(Boolean),
      )),
      surfaceTypes: distinct(surfaceRows.map((row) => row.surfaceType)),
      colors: distinct(colorRows.map((row) => row.color)),
    };
  }

  /**
   * 产品选择器的共同数据源。独立条件及关键词都在 LIMIT 前完成；产品型号由共享包
   * 按产品行实时推导，不能拿某一个部件组的型号代替，因此在应用层精确过滤后再截断。
   */
  private async loadGroupOptionCandidates(
    query: QueryStockGroupOptionDto,
    ownerId: number | null,
    limit?: number,
  ): Promise<any[]> {
    const owner = orderOwnerFilter(ownerId);
    const params: Array<string | number> = [ORDER_STATUS.CANCELLED, ...owner.params];
    let where = ` WHERE o.status <> ?${owner.sql}`;
    // 期初录入页传 onlyOpening=true：期初只能挂「期初补录」订单，
    // 挂正常订单等于绕过装配闸门凭空加库存（服务端另有硬校验，见 buildOpeningItems）
    if (query.onlyOpening) where += ' AND o.is_opening = 1';
    if (query.deliveryFrom) {
      where += ' AND p.delivery_date >= ?';
      params.push(query.deliveryFrom);
    }
    if (query.deliveryTo) {
      where += ' AND p.delivery_date <= ?';
      params.push(query.deliveryTo);
    }
    const addLikeFilter = (column: string, value?: string) => {
      const normalized = value?.trim();
      if (!normalized) return;
      where += ` AND ${column} LIKE ?`;
      params.push(`%${normalized}%`);
    };
    const addExactFilter = (column: string, value?: string) => {
      const normalized = value?.trim();
      if (!normalized) return;
      where += ` AND ${column} = ?`;
      params.push(normalized);
    };
    addLikeFilter('o.order_no', query.orderNo);
    addExactFilter('o.customer_name', query.customerName);
    addLikeFilter('o.production_no', query.productionNo);
    const productType = query.productType?.trim();
    if (productType) {
      where += ' AND FIND_IN_SET(?, p.product_type) > 0';
      params.push(productType);
    }
    addExactFilter('p.surface_type', query.surfaceType);
    addExactFilter('p.color', query.color);

    const keyword = query.keyword?.trim();
    // 关键词必须能命中最终展示的产品型号，而该型号由共享函数在应用层实时推导，
    // 不能先在 SQL 中把候选行筛掉。需要搜索时把关联文本一并带回，推导型号后再匹配。
    const needKeywordText = Boolean(keyword || query.includeSearchText);
    const keywordTextSelect = needKeywordText
      ? `, CONCAT_WS('|',
          o.order_no, o.po_no, o.customer_name, o.production_no,
          p.material_code, p.item_no, p.product_name,
          p.product_type, p.rail_section, p.dimension_raw, CAST(p.dimension_mm AS CHAR),
          p.surface_type, p.color, p.sheet_material,
          group_summary.groupSearchText, part_summary.partSearchText
        ) AS keywordText`
      : `, '' AS keywordText`;
    const partSummaryJoin = needKeywordText
      ? `LEFT JOIN (
           SELECT product_id,
                  GROUP_CONCAT(DISTINCT part_type) AS partTypes,
                  GROUP_CONCAT(CONCAT_WS('|', part_type, side, cycle_code, remark) SEPARATOR '|') AS partSearchText
             FROM t_order_part
            GROUP BY product_id
         ) part_summary ON part_summary.product_id = p.id`
      : '';
    const groupSearchTextSelect = needKeywordText
      ? `, GROUP_CONCAT(CONCAT_WS('|', product_model, group_type, drawing_no,
           drawing_version, material_thickness, remark) SEPARATOR '|') AS groupSearchText`
      : '';

    // 产品型号和关键词都要在应用层过滤；有任一条件时不能提前 LIMIT。
    const productModel = query.productModel?.trim();
    const sqlLimit = limit && !productModel && !keyword ? ' LIMIT ?' : '';
    if (sqlLimit) params.push(limit!);

    const rows: any[] = await this.dataSource.query(
      `SELECT p.id AS productId, p.order_id AS orderId, p.qty_pcs AS qtyPcs,
              o.order_no AS orderNo, o.customer_name AS customerName,
              o.production_no AS productionNo, p.item_no AS itemNo, p.product_type AS productType,
              p.rail_section AS railSection, p.is_split AS isSplit,
              group_summary.groupTypes AS groupTypes,
              ${needKeywordText ? 'part_summary.partTypes AS partTypes,' : "'' AS partTypes,"}
              p.dimension_raw AS dimensionRaw,
              p.dimension_unit AS dimensionUnit, p.dimension_mm AS dimensionMm,
              p.surface_type AS surfaceType, p.color AS color
              ${keywordTextSelect}
         FROM t_order_product p
         JOIN t_order o ON o.id = p.order_id
         LEFT JOIN (
           SELECT order_product_id,
                  GROUP_CONCAT(group_type ORDER BY sort, id) AS groupTypes
                  ${groupSearchTextSelect}
             FROM t_order_part_group
            GROUP BY order_product_id
         ) group_summary ON group_summary.order_product_id = p.id
         ${partSummaryJoin}
         ${where}
        ORDER BY p.id DESC${sqlLimit}`,
      params,
    );
    const dict = needKeywordText
      ? await loadDictLabels(this.dataSource, [
        'surface_type', 'product_type', 'rail_section', 'part_group_type', 'part_type',
      ])
      : new Map<string, string>();
    const label = dictLabeler(dict);
    const withModel = rows.map((row) => ({
      ...row,
      productModel: productLevelModel(
        row.itemNo ?? '',
        row.productType ?? '',
        Number(row.isSplit) || 0,
        String(row.groupTypes ?? '').split(',').filter(Boolean),
        row.railSection ?? null,
      ),
      keywordText: needKeywordText
        ? [
          row.keywordText,
          label('surface_type', row.surfaceType),
          ...String(row.productType ?? '').split(',').map((value) => label('product_type', value.trim())),
          label('rail_section', row.railSection),
          productGroupTypeLabel(
            String(row.groupTypes ?? '').split(',').filter(Boolean),
            row.railSection ?? null,
          ),
          ...String(row.groupTypes ?? '').split(',').map((value) => label('part_group_type', value.trim())),
          ...String(row.partTypes ?? '').split(',').map((value) => label('part_type', value.trim())),
        ].filter(Boolean).join('|')
        : '',
    }));
    const modelFiltered = productModel
      ? withModel.filter((row) => row.productModel === productModel)
      : withModel;
    const normalizedKeyword = keyword?.toLocaleLowerCase('zh-CN');
    const filtered = normalizedKeyword
      ? modelFiltered.filter((row) =>
        `${row.keywordText ?? ''}|${row.productModel ?? ''}`
          .toLocaleLowerCase('zh-CN')
          .includes(normalizedKeyword),
      )
      : modelFiltered;
    return limit ? filtered.slice(0, limit) : filtered;
  }

  /* ==================== 成品库存导入 / 导出 ==================== */

  /** 按列表口径筛选明细。在同一读取快照中分批取数，再逐行写入 Excel。 */
  async exportExcel(query: QueryFinishedDocDto, user: CurrentUserPayload, path: string, signal?: AbortSignal): Promise<void> {
    const { colorFieldEnabled, customerNameHidden, dimensionViewUnit, inchToMm } =
      await this.systemConfig.getFeatureFlags();
    const label = dictLabeler(await loadDictLabels(this.dataSource, ['surface_type', 'assembly_workshop']));

    /** 选项表取中文：状态是数值、业务类型是字符串，故这里不用只收字符串的 excel.util#labelOf */
    const optionLabel = (opts: Array<{ label: string; value: any }>, v: any): string =>
      opts.find((o) => o.value === v)?.label ?? String(v ?? '');

    const customerHeader = customerNameHidden ? '客户代码' : '客户';
    const dimHeader = dimensionViewUnit === DIMENSION_UNIT.INCH ? '规格(寸)' : '规格(mm)';
    // 「颜色」停用时整列不输出（§5.7）。
    const colorColumns: FinishedExportColumn[] = colorFieldEnabled
      ? [{ header: '颜色', pick: (r) => r.item.color || '' }]
      : [];
    const columns: FinishedExportColumn[] = [
      { header: '单据日期', pick: (r) => String(r.doc.docDate ?? '').slice(0, 10) },
      { header: '单号', pick: (r) => r.doc.docNo },
      { header: '业务类型', pick: (r) => optionLabel(FINISHED_BIZ_TYPE_OPTIONS, r.doc.bizType) },
      { header: customerHeader, pick: (r) => r.customerLabel },
      { header: '客户PO#', pick: (r) => r.trace?.poNo ?? '' },
      { header: '生产单号', pick: (r) => r.item.productionNo || '' },
      { header: '产品代码', pick: (r) => sanitizeItemCode(r.item.itemNo) },
      { header: '产品名称', pick: (r) => r.item.productName || '', alignLeft: true },
      { header: '组类型', pick: (r) => productGroupTypeLabel(r.item.groupTypes, r.item.railSection) },
      // 规格跟随「系统配置 → 单位换算」的默认查看单位，与台账/总计划导出同口径
      { header: dimHeader, pick: (r) => formatDimensionView(r.item.dimensionMm, dimensionViewUnit, inchToMm) },
      { header: '表面处理', pick: (r) => label('surface_type', r.item.surfaceType) },
      ...colorColumns,
      { header: '边别', pick: (r) => sideLabel(r.item.side) },
      { header: '数量(支)', pick: (r) => r.item.quantity },
      { header: '方向', pick: (r) => (r.doc.direction === STOCK_DIRECTION.IN ? '入库' : '出库') },
      { header: '状态', pick: (r) => optionLabel(FINISHED_DOC_STATUS_OPTIONS, r.doc.status) },
      { header: '已冲销(支)', pick: (r) => r.reversed },
      { header: '料厚', pick: (r) => r.item.materialThickness ?? '' },
      { header: '批次号', pick: (r) => r.item.batchNo || '' },
      { header: '车间', pick: (r) => label('assembly_workshop', r.doc.workTeam) },
      { header: '实际收发时间', pick: (r) => r.trace?.occurredAt?.slice(0, 19) ?? '' },
      { header: '订单号', pick: (r) => r.item.orderNo || '' },
      { header: '制单人', pick: (r) => r.doc.creatorName || '' },
      { header: '制单时间', pick: (r) => dateTimeText(r.doc.createdAt) },
      { header: '订单产品行ID', pick: (r) => r.item.orderProductId || '' },
      { header: '出入库明细行ID', pick: (r) => r.item.id },
      { header: '被冲原单号', pick: (r) => r.trace?.originDocNo ?? '' },
      { header: '被冲原明细行ID', pick: (r) => r.item.originItemId ?? '' },
      { header: '明细备注', pick: (r) => r.item.remark || '', alignLeft: true },
      { header: '单据备注', pick: (r) => r.doc.remark || '', alignLeft: true },
    ];
    const headers = columns.map((column) => column.header);
    const centered = new Set(columns.flatMap((column, index) => column.alignLeft ? [] : [index + 1]));
    const owner = orderOwnerId(user);
    const filters = await this.buildItemFilters(query, inchToMm);
    const sheets = await this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      const base = this.buildLineQuery(query, owner, manager, filters).andWhere('i.id IS NOT NULL');
      const stage = (name: string, docQuery: SelectQueryBuilder<FinishedDoc>, direction?: number) => stageFinishedExportSheets(
        dirname(path), name, direction, headers,
        this.exportRecordBatches(docQuery, manager, columns, customerNameHidden, signal), signal,
      );
      if (query.exportMode !== 'split') return stage('成品出入库记录', base);
      const inbound = base.clone().andWhere('d.direction = :inboundDirection', { inboundDirection: STOCK_DIRECTION.IN });
      const outbound = base.clone().andWhere('d.direction <> :inboundDirection', { inboundDirection: STOCK_DIRECTION.IN });
      return [
        ...await stage('入库记录', inbound, STOCK_DIRECTION.IN),
        ...await stage('出库记录', outbound, STOCK_DIRECTION.OUT),
      ];
    });
    if (!sheets.length) {
      throw new BadRequestException('当前筛选条件下没有出入库记录可导出，请调整筛选条件后重试');
    }
    await writeFinishedExportWorkbook(path, sheets, headers, centered, signal);
  }

  private async *exportRecordBatches(
    base: SelectQueryBuilder<FinishedDoc>, manager: EntityManager,
    columns: FinishedExportColumn[], customerNameHidden: boolean, signal?: AbortSignal,
  ): AsyncGenerator<FinishedExportRow[]> {
    let beforeId: number | undefined;
    while (true) {
      signal?.throwIfAborted();
      const page = base.clone().select('d.id', 'docId').distinct().limit(FINISHED_EXPORT_BATCH_SIZE);
      if (beforeId !== undefined) page.andWhere('d.id < :beforeId', { beforeId });
      const docIds = (await page.getRawMany<{ docId: number }>()).map(({ docId }) => docId);
      if (!docIds.length) return;
      beforeId = docIds[docIds.length - 1];
      const refs = await base.clone().andWhere('d.id IN (:...docIds)', { docIds })
        .select('i.id', 'itemId').addOrderBy('i.sort', 'ASC').addOrderBy('i.id', 'ASC')
        .getRawMany<{ itemId: number }>();
      const docs = await manager.getRepository(FinishedDoc).findBy({ id: In(docIds) });
      const docsById = new Map(docs.map((doc) => [doc.id, doc]));
      const items = await this.enrichListItems(await manager.getRepository(FinishedItem)
        .findBy({ id: In(refs.map(({ itemId }) => itemId)) }), manager);
      const itemsById = new Map(items.map((item) => [item.id, item]));
      const ids = items.map((item) => item.id);
      const [reversed, trace, customer] = await Promise.all([
        this.loadReversedQty(ids, manager),
        ids.length ? this.loadExportTrace(ids, manager) : [],
        this.customerDisplay.formatter(items, false, customerNameHidden, manager),
      ]);
      const traceByItem = new Map(trace.map((entry): [number, FinishedExportTrace] => [Number(entry.itemId), entry]));
      yield refs.map(({ itemId }) => {
        const item = itemsById.get(itemId)!;
        const doc = docsById.get(item.docId)!;
        const reversedQty = reversed.get(item.id) ?? 0;
        const row = { doc, item, reversed: reversedQty, customerLabel: customer.label(item), trace: traceByItem.get(item.id) };
        return {
          values: columns.map((column) => column.pick(row)), quantity: item.quantity,
          reversed: reversedQty, direction: doc.direction, confirmed: doc.status === FINISHED_DOC_STATUS.CONFIRMED,
        };
      });
      if (docIds.length < FINISHED_EXPORT_BATCH_SIZE) return;
    }
  }

  /** 只按已筛选出的明细补充订单、被冲单与实物库存事件。 */
  private loadExportTrace(itemIds: number[], manager: EntityManager): Promise<FinishedExportTrace[]> {
    return manager.query(
      `SELECT i.id AS itemId, o.po_no AS poNo, origin.doc_no AS originDocNo,
              DATE_FORMAT(e.occurred_at, ?) AS occurredAt
         FROM t_finished_item i
         JOIN t_finished_doc d ON d.id = i.doc_id
         LEFT JOIN t_finished_doc origin ON origin.id = d.origin_doc_id
         LEFT JOIN t_order_product p ON p.id = i.order_product_id
         LEFT JOIN t_order o ON o.id = COALESCE(p.order_id, i.order_id)
         LEFT JOIN t_inventory_event e ON e.ledger = 'finished' AND e.source_ref = CONCAT('item:', i.id)
        WHERE i.id IN (?)`,
      [SQL_TIME_FORMAT, itemIds],
    );
  }

  async exportBalance(query: QueryBalanceDto, user: CurrentUserPayload): Promise<Buffer> {
    const all = await this.findBalance({ ...query, page: 1, pageSize: EXPORT_ROW_LIMIT + 1 }, user);
    // 空结果一律拒绝，不给一张只有表头的空表——拿去对账最危险（§4.3）
    if (!all.list.length) {
      throw new BadRequestException('当前筛选条件下没有库存数据可导出，请调整筛选条件后重试');
    }
    if (all.list.length > EXPORT_ROW_LIMIT) {
      throw new BadRequestException(
        `当前筛选结果 ${all.total} 行，超过单次导出上限 ${EXPORT_ROW_LIMIT} 行，请缩小筛选范围后重试`,
      );
    }

    const { colorFieldEnabled } = await this.systemConfig.getFeatureFlags();
    const label = dictLabeler(await loadDictLabels(this.dataSource, ['surface_type']));

    const customer = await this.customerDisplay.formatter(all.list);
    const customerHeader = customer.hidden ? '客户代码' : '客户';
    type Row = (typeof all.list)[number];
    // 列序对齐页面，便于与屏幕上的表并排核对
    const columns: Array<{ header: string; pick: (r: Row) => string | number; center?: boolean }> = [
      { header: '产品代码', pick: (r) => sanitizeItemCode(r.itemNo), center: true },
      { header: '产品名称', pick: (r) => r.productName || '' },
      { header: '规格', pick: (r) => r.dimensionText || '', center: true },
      { header: '表面处理', pick: (r) => label('surface_type', r.surfaceType), center: true },
      // 「颜色」停用时整列不输出——页面也不显示，导出留一列空值只是噪音（§5.7）
      ...(colorFieldEnabled
        ? [{ header: '颜色', pick: (r: Row) => r.color || '', center: true }]
        : []),
      { header: '边别', pick: (r) => sideLabel(r.side), center: true },
      { header: '订单号', pick: (r) => r.orderNo || '' },
      { header: '生产单号', pick: (r) => r.productionNo || '' },
      { header: customerHeader, pick: (r) => customer.label(r) },
      { header: '批次', pick: (r) => r.batchNo || '', center: true },
      { header: '结存(支)', pick: (r) => r.quantity, center: true },
    ];

    const wb = createWorkbook();
    const ws = wb.addWorksheet('成品库存');
    ws.columns = columns.map((c) => ({ header: c.header }));
    all.list.forEach((r) => ws.addRow(columns.map((c) => c.pick(r))));

    // 汇总行**按表头名定位**：颜色列随开关增减，位置写死必错位（§5.7）
    const totalRow: Array<string | number> = new Array(columns.length).fill('');
    const put = (header: string, v: string | number) => {
      const i = columns.findIndex((c) => c.header === header);
      if (i >= 0) totalRow[i] = v;
    };
    put('产品代码', '合计');
    put('结存(支)', all.list.reduce((s, r) => s + (r.quantity || 0), 0));
    ws.addRow(totalRow);

    // styleSheet 必须在写完所有数据行之后调用——自动列宽要量全部单元格
    styleSheet(ws, {
      centerColumns: columns.map((c, i) => (c.center ? i + 1 : 0)).filter(Boolean),
    });

    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  /**
   * 成品库存导入模板：**预填所有可录期初的产品行**，只留「期初数量」空着让人填。
   *
   * 之所以不是一张空表：库存行锚定 `(订单产品行, 边别)`，让人手抄订单号 + 型号再由
   * 服务端反查，同订单同货号多行时根本分不清是哪一行；预填的「产品行ID」是唯一可靠的
   * 定位键。上线搬账时对着手工账逐行填数量即可，也不必再回系统查订单号。
   */
  async buildBalanceImportTemplate(user: CurrentUserPayload): Promise<Buffer> {
    // 与期初录入页的「添加产品」选择器同源：期初只能挂「期初补录」订单
    const options = await this.findGroupOptions({ onlyOpening: true, limit: 500 }, user);
    const customer = await this.customerDisplay.formatter(options);

    const wb = createWorkbook();
    const ws = wb.addWorksheet('成品库存导入');
    ws.columns = [
      { header: '产品行ID*' },
      { header: '订单号' },
      { header: customer.hidden ? '客户代码' : '客户' },
      { header: '生产单号' },
      { header: '产品代码' },
      { header: '产品名称' },
      { header: '规格' },
      { header: '边别' },
      { header: '订单数(支)' },
      { header: '期初数量*' },
      { header: '批次' },
      { header: '备注' },
    ];
    options.forEach((o) => {
      // 含卡口的产品按左右分行——库存本就分边别记账
      o.sides.forEach((s) => {
        ws.addRow([
          o.orderProductId,
          o.orderNo || '',
          customer.label(o),
          o.productionNo || '',
          o.itemNo || '',
          o.productName || '',
          o.dimensionText || '',
          sideLabel(s.side),
          o.qtyPcs || 0,
          '', // 期初数量：留空由人填
          '',
          '',
        ]);
      });
    });
    styleSheet(ws, { centerColumns: [1, 5, 7, 8, 9, 10, 11] });

    addTipsSheet(wb, [
      ['这张表是做什么的', '把**上线前手工账上的成品库存**批量搬进系统。表里已按「期初补录」订单预填好可录的产品行，你只需要在**期初数量**列填数——没有库存的行留空或删掉即可。'],
      ['产品行ID', '**必填，请勿修改**。它是系统定位库存挂在哪个订单产品上的唯一依据，改了就会导错订单。若要新增系统里没有的行，请先到「订单管理」补录订单并打开「期初补录」开关，再重新下载模板。'],
      ['订单号', '**核对用，请勿修改**。导入时会与产品行ID 反查出的订单号比对，对不上直接报错——这样即使 ID 列被误改（比如排序时只排了一列），也不会静默导到别的订单上。'],
      ['期初数量', '必填，**大于 0 的整数**，单位是**支**（1 套 = 2 支）。留空的行会被跳过，不会导入。'],
      ['边别', '含卡口的产品已按 左 / 右 拆成两行，请分别填数量；不含卡口的行边别是空的，**不要自己填**。'],
      ['批次', '选填。同一产品行 + 边别下按批次分开记账；不分批次就留空。同一份文件里「产品行ID + 边别 + 批次」不能重复，重复请自行合并数量。'],
      ['导入会产生什么', '生成**一张 FGO 期初单并立即生效**，库存随之增加。这张单在「物料管理 → 成品出入库」里可查、录错可**红字冲销**——库存不会被凭空改写，每一笔都有据可查。'],
      ['为什么只能挂「期初补录」订单', '期初**豁免装配闸门**（上线前的存量没有装配过程）。若允许挂到正常订单上，就等于绕过「已装配 − 已入库」凭空加库存。正常订单的成品请走「成品出入库 → 成品入库」，先完成装配再入库。'],
      ['导入规则', '整批校验通过才写入；任一行有问题会列出逐行原因并**整批回滚**，不会导入一半。修正后重新上传即可，不会重复计数。'],
    ]);

    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  /**
   * 批量导入成品库存。
   *
   * ⚠️ **不直接写 `t_finished_balance`**（§5.6 核心不变式：确认是唯一驱动余额的入口）。
   * 导入的行汇成一张 FGO 期初单，走 `createOpeningBalance` 由单据驱动余额——
   * 库存有单可查、录错可红字冲销。直写余额表会让库存与单据流水对不上，
   * 而余额表本身没有审计字段，届时谁也说不清那个数是怎么来的。
   *
   * 校验分两段：这里**逐行收集**全部问题一次性回给用户（Excel 导入的错通常是成片的，
   * 一次报一条要来回十几趟）；`buildOpeningItems` 的服务端硬校验仍然生效，是兜底。
   */
  async importBalanceFromExcel(
    buffer: Buffer,
    opts: { docDate?: string; remark?: string; createRequestId: string },
    user: CurrentUserPayload,
  ) {
    const ws = await loadFirstSheet(buffer);
    const sideByLabel = new Map(SIDE_OPTIONS.map((o) => [o.label, o.value]));

    /** 先把表读成结构化行，产品行ID 汇总后一次性查快照 */
    const raw: Array<{
      rowNo: number;
      productId: number;
      orderNoText: string;
      sideText: string;
      batchNo: string;
      qtyText: string;
      remark: string;
    }> = [];
    const errors: string[] = [];
    // 兼容已下载的旧模板：旧版只有「产品型号」，新版拆成「产品代码 + 产品名称」。
    const hasProductNameColumn = cellString(ws.getRow(1).getCell(6)).replace(/[*＊\s]/g, '') === '产品名称';
    const sideColumn = hasProductNameColumn ? 8 : 7;
    const qtyColumn = hasProductNameColumn ? 10 : 9;
    const batchColumn = hasProductNameColumn ? 11 : 10;
    const remarkColumn = hasProductNameColumn ? 12 : 11;

    ws.eachRow((row, idx) => {
      if (idx === 1) return; // 表头
      const idText = cellString(row.getCell(1));
      const orderNoText = cellString(row.getCell(2));
      const sideText = cellString(row.getCell(sideColumn));
      const qtyText = cellString(row.getCell(qtyColumn));
      const batchNo = cellString(row.getCell(batchColumn));
      const remark = cellString(row.getCell(remarkColumn));

      // 模板是预填的：没填数量的行就是「这行没库存」，跳过而不是报错
      if (!qtyText) return;
      if (!idText && !orderNoText) return;

      const at = `第 ${idx} 行`;
      const productId = Number(idText);
      if (!idText) {
        errors.push(`${at}：产品行ID 必填（请勿删除模板的第一列）`);
        return;
      }
      if (!Number.isInteger(productId) || productId <= 0) {
        errors.push(`${at}：产品行ID「${idText}」不是有效的编号，请勿修改该列`);
        return;
      }
      raw.push({ rowNo: idx, productId, orderNoText, sideText, batchNo, qtyText, remark });
    });

    if (!raw.length && !errors.length) {
      throw new BadRequestException(
        'Excel 中没有填了「期初数量」的行。请在模板的「期初数量」列填上数量后再导入',
      );
    }

    const snapshots = await this.productSnapshot.load(
      null,
      raw.map((r) => r.productId),
      { orderOwnerId: orderOwnerId(user) },
    );

    const seen = new Map<string, number>();
    const items: Array<{
      orderProductId: number;
      side: string;
      batchNo: string;
      quantity: number;
      remark?: string;
    }> = [];

    for (const r of raw) {
      const at = `第 ${r.rowNo} 行`;
      const rowErrors: string[] = [];
      const snap = snapshots.get(r.productId);

      if (!snap) {
        errors.push(`${at}：产品行ID ${r.productId} 不存在或所属订单已作废，请重新下载模板`);
        continue;
      }
      // 订单号交叉核对：ID 列被误改（如只对一列排序）时不至于静默导到别的订单上
      if (r.orderNoText && snap.orderNo && r.orderNoText !== snap.orderNo) {
        errors.push(
          `${at}：订单号「${r.orderNoText}」与产品行ID ${r.productId} 实际所属的订单`
            + `「${snap.orderNo}」不一致，请重新下载模板，不要改动前两列`,
        );
        continue;
      }
      if (snap.orderIsOpening !== 1) {
        errors.push(
          `${at}：订单「${snap.orderNo ?? ''}」不是期初补录单，不能录期初。`
            + '正常订单的成品请走「成品出入库 → 成品入库」（需先完成装配）；'
            + '若这确实是上线前的历史订单，请到订单管理把它的「期初补录」开关打开',
        );
        continue;
      }

      // 边别：含卡口必须分左右，不含卡口必须留空（与建单同一口径）
      let side = '';
      if (r.sideText) {
        const hit = sideByLabel.get(r.sideText)
          ?? (SIDE_OPTIONS.some((o) => o.value === r.sideText) ? r.sideText : undefined);
        if (!hit) rowErrors.push(`边别「${r.sideText}」无效，只能是 左 / 右`);
        else side = hit;
      }
      const socket = hasSocket(snap.productType);
      if (!rowErrors.length && !isValidSide(side, socket, snap.productSide)) {
        rowErrors.push(
          socket
            ? snap.productSide
              ? `产品「${snap.productModel ?? ''}」是${sideLabel(snap.productSide)}边产品，只能填写${sideLabel(snap.productSide)}边`
              : `产品「${snap.productModel ?? ''}」含卡口，必须按 左 / 右 分行填写`
            : `产品「${snap.productModel ?? ''}」不含卡口，边别必须留空`,
        );
      }

      const quantity = Number(r.qtyText);
      if (!Number.isInteger(quantity) || quantity <= 0) {
        rowErrors.push(`期初数量「${r.qtyText}」必须是大于 0 的整数`);
      }

      const key = `p${r.productId}#${side}#${r.batchNo}`;
      const dup = seen.get(key);
      if (dup) {
        rowErrors.push(
          `与第 ${dup} 行重复（同一产品行 + 边别 + 批次），请合并成一行填写`,
        );
      }

      if (rowErrors.length) {
        errors.push(`${at}：${rowErrors.join('；')}`);
        continue;
      }
      seen.set(key, r.rowNo);
      items.push({
        orderProductId: r.productId,
        side,
        batchNo: r.batchNo,
        quantity,
        remark: r.remark || undefined,
      });
    }

    if (errors.length) throw importRejected(errors, raw.length);
    if (!items.length) throw new BadRequestException('Excel 中没有可导入的数据行');

    // 汇成一张期初单：整批一个事务，全有全无（部分成功后用户改完重提会重复加库存）
    const res = await this.createOpeningBalance(
      {
        createRequestId: opts.createRequestId,
        docDate: opts.docDate || businessToday(),
        remark: opts.remark || '成品库存批量导入',
        items,
      } as OpeningFinishedDto,
      user,
    );
    return { total: items.length, ...res };
  }

  /* ==================== 建单 / 编辑 ==================== */

  async shutdownStatus() {
    return { frozen: (await this.inventory.frozenShutdownId(this.dataSource.manager)) !== null };
  }

  /** 建草稿单；单号事务内采番，明细快照由服务端读取落库 */
  async create(dto: CreateFinishedDocDto, user: CurrentUserPayload) {
    if (dto.bizType !== FINISHED_BIZ_TYPE.OPENING_BALANCE) {
      assertBusinessDateNotFuture(dto.docDate, '单据日期');
    }
    const { createRequestId, ...payload } = dto;
    const owner = orderOwnerId(user);
    return this.idempotency.execute({
      scope: 'finished-stock:create',
      requestId: createRequestId,
      user,
      payload,
      isolation: 'READ COMMITTED',
      work: async (mgr) => {
      await this.orderReferenceLock.lockByProductIds(
        mgr,
        dto.items.map((item) => item.orderProductId),
      );
      const docNo = await this.numberGenerator.generate(prefixOf(dto.bizType), mgr);
      const doc = await mgr.getRepository(FinishedDoc).save(
        mgr.getRepository(FinishedDoc).create({
          docNo,
          bizType: dto.bizType,
          direction: directionOf(dto.bizType),
          docDate: dto.docDate,
          workTeam: dto.workTeam ?? null,
          // 机台号已停用录入（2026-08-13）：新单恒空，历史列保留
          machineNo: null,
          originDocId: null,
          status: FINISHED_DOC_STATUS.DRAFT,
          remark: dto.remark ?? null,
          ...auditOnCreate(user),
        }),
      );
      await this.writeItems(mgr, doc.id, dto.items, dto.bizType, owner);
      return { id: doc.id, docNo };
      },
      authorizeReplay: (mgr, result) => this.assertDocScope(mgr, result.id, owner),
    });
  }

  /**
   * 成品期初录入（设计文档 §4.8，供 opening 模块调用——§6 要求「内部走 finished-stock 通道」）。
   *
   * 与普通建单的差异：**建单后同事务立即确认并驱动余额**，不留草稿。
   * 期初录入页本身就是"确认"的语义，让用户录完再去出入库列表点一次确认纯属多余；
   * 单据仍在成品出入库列表可见、可红字冲销纠错，追溯性与纠错路径都没丢。
   *
   * 明细**必须挂订单产品行**（2026-08-11）：已完结订单剩下的成品改由
   * 「物料管理 → 呆滞品管理」承载，不再走这条通道。
   *
   * 期初豁免装配闸门（§4.5——期初是上线前存量，没有装配过程），但结存不得为负的
   * 通用约束仍然生效（期初是入向，正常不会触发）。
   */
  async createOpeningBalance(dto: OpeningFinishedDto, user: CurrentUserPayload) {
    if (!dto.items?.length) throw new BadRequestException('至少需要一条期初明细');
    assertBusinessDateNotFuture(dto.docDate, '期初日期');
    const { createRequestId, ...payload } = dto;
    const owner = orderOwnerId(user);
    return this.idempotency.execute({
      scope: 'opening:finished',
      requestId: createRequestId,
      user,
      payload,
      isolation: 'READ COMMITTED',
      work: async (mgr) => {
      await this.orderReferenceLock.lockByProductIds(
        mgr,
        dto.items.map((item) => item.orderProductId),
      );
      const docNo = await this.numberGenerator.generate(
        prefixOf(FINISHED_BIZ_TYPE.OPENING_BALANCE),
        mgr,
      );
      const doc = await mgr.getRepository(FinishedDoc).save(
        mgr.getRepository(FinishedDoc).create({
          docNo,
          bizType: FINISHED_BIZ_TYPE.OPENING_BALANCE,
          direction: directionOf(FINISHED_BIZ_TYPE.OPENING_BALANCE),
          docDate: dto.docDate,
          workTeam: null,
          machineNo: null,
          originDocId: null,
          // 期初直接生效，不经草稿
          status: FINISHED_DOC_STATUS.CONFIRMED,
          remark: dto.remark ?? '期初录入',
          ...auditOnCreate(user),
        }),
      );

      const rows = await this.buildOpeningItems(mgr, doc.id, dto.items, owner);
      const saved = await mgr.getRepository(FinishedItem).save(rows);
      await this.applyItemsToBalance(mgr, doc, saved, user);

      // 期初会抬高完成数，若某订单因此交清则自动完结（§3.1）
      const sync = await syncOrderFinishState(mgr, this.orderIdsOf(saved), user);
      return { id: doc.id, docNo, itemCount: saved.length, ...sync };
      },
      authorizeReplay: (mgr, result) => this.assertDocScope(mgr, result.id, owner),
    });
  }

  /** 期初明细落库：快照一律从订单侧读，客户端传值不采信 */
  private async buildOpeningItems(
    mgr: EntityManager,
    docId: number,
    items: OpeningFinishedDto['items'],
    owner: number | null,
  ): Promise<FinishedItem[]> {
    const productIds = items.map((it) => Number(it.orderProductId) || 0);
    const snapshots = await this.productSnapshot.load(mgr, productIds, {
      // 期初补录的历史订单可能已完结，但不会是作废；作废订单仍不允许挂
      orderOwnerId: owner,
    });

    const seen = new Set<string>();
    return items.map((it, i) => {
      const productId = Number(it.orderProductId) || 0;
      const batchNo = (it.batchNo ?? '').trim();

      const snap = snapshots.get(productId);
      if (!snap) {
        throw new BadRequestException(`第 ${i + 1} 行：订单产品不存在或订单已作废`);
      }
      /**
       * **期初只能挂「期初补录」订单**（2026-08-11 补的闸门）。
       *
       * 期初豁免装配闸门（§4.5），若允许挂到正常订单上，就等于绕过
       * 「Σ已完成装配 − Σ已入库」凭空给该订单加完成数与库存——正常订单的货
       * 必须走装配再入库。前端选择器已按 is_opening 过滤，这里是服务端硬闸门。
       */
      if (snap.orderIsOpening !== 1) {
        throw new BadRequestException(
          `第 ${i + 1} 行：订单「${snap.orderNo ?? ''}」不是期初补录单，不能录期初。`
            + '正常订单的成品请走「成品出入库 → 成品入库」（需先完成装配）；'
            + '若这确实是上线前的历史订单，请到订单管理把它的「期初补录」开关打开',
        );
      }
      const side = this.assertSide(it.side, snap, i);
      const key = `p${productId}#${side}#${batchNo}`;
      if (seen.has(key)) {
        throw new BadRequestException(
          `第 ${i + 1} 行：「${snap.productModel ?? ''}${side ? ` ${sideLabel(side)}边` : ''}」重复，请合并数量`,
        );
      }
      seen.add(key);
      return mgr.getRepository(FinishedItem).create({
        docId,
        orderId: snap.orderId,
        orderProductId: snap.orderProductId,
        orderNo: snap.orderNo,
        customerName: snap.customerName,
        productionNo: snap.productionNo,
        itemNo: snap.itemNo,
        productName: snap.productName,
        productModel: snap.productModel,
        productType: snap.productType,
        // 挂订单的成品是整套滑轨，没有组的概念，故不落组类型
        groupType: null,
        railSection: snap.railSection,
        dimensionText: snap.dimensionText,
        dimensionMm: snap.dimensionMm,
        surfaceType: snap.surfaceType,
        color: snap.color,
        side,
        batchNo,
        quantity: it.quantity,
        originItemId: null,
        remark: it.remark ?? null,
        sort: i,
      });
    });
  }

  /*
   * 草稿的编辑 / 作废 / 确认只许创建人与出入库主管角色（受数据范围约束，管理员与超级管理员均不例外）——
   * RecordOwnershipService；2026-09-26 使用方选定「确认」也在此列。红字冲销是新开一张单，不受此限。
   */

  /** 编辑：仅草稿可改（已确认单禁改禁删，只能红字冲销，§7.1）；明细整体重建 */
  async update(id: number, dto: UpdateFinishedDocDto, user: CurrentUserPayload) {
    return this.dataSource.transaction('READ COMMITTED', async (mgr) => {
      const doc = await this.lockDoc(mgr, id, orderOwnerId(user));
      this.assertDraft(doc, '编辑');
      await this.ownership.assertCanModify('finished', doc, user, '编辑');
      if (doc.bizType !== dto.bizType) {
        throw new BadRequestException('单据业务类型不可更改；如需更换请作废后重新建单');
      }
      if (doc.bizType !== FINISHED_BIZ_TYPE.OPENING_BALANCE) {
        assertBusinessDateNotFuture(dto.docDate, '单据日期');
      }
      // 与新建单据共用订单行锁。若等待期间试单已清理，随后读取快照时会拒绝该明细。
      await this.orderReferenceLock.lockByProductIds(mgr, dto.items.map((item) => item.orderProductId));
      await mgr.getRepository(FinishedDoc).update(id, {
        docDate: dto.docDate,
        workTeam: dto.workTeam ?? null,
        // 机台号已停用录入：编辑**不触碰**该列——历史草稿上的旧值保留，不被洗成 null
        remark: dto.remark ?? null,
        ...auditOnUpdate(user),
      });
      await mgr.getRepository(FinishedItem).delete({ docId: id });
      await this.writeItems(mgr, id, dto.items, dto.bizType, orderOwnerId(user));
      return { id };
    });
  }

  /** 作废：仅草稿（已确认单只能红字冲销，§3.3） */
  async cancel(id: number, user: CurrentUserPayload) {
    return this.dataSource.transaction(async (mgr) => {
      const doc = await this.lockDoc(mgr, id, orderOwnerId(user));
      if (doc.status === FINISHED_DOC_STATUS.CANCELLED) {
        throw new BadRequestException('单据已作废');
      }
      this.assertDraft(doc, '作废');
      await this.ownership.assertCanModify('finished', doc, user, '作废');
      await mgr.getRepository(FinishedDoc).update(id, {
        status: FINISHED_DOC_STATUS.CANCELLED,
        ...auditOnUpdate(user),
      });
      return { id, status: FINISHED_DOC_STATUS.CANCELLED };
    });
  }

  /** 删除草稿或作废单时，已有库存流水、冲销或盘点凭证引用的单据需保留。 */
  async remove(id: number, user: CurrentUserPayload) {
    return this.dataSource.transaction('READ COMMITTED', async (mgr) => {
      const doc = await this.lockDoc(mgr, id, orderOwnerId(user));
      if (doc.status !== FINISHED_DOC_STATUS.DRAFT && doc.status !== FINISHED_DOC_STATUS.CANCELLED) {
        throw new BadRequestException('仅可删除草稿或已作废的出入库单');
      }
      await this.ownership.assertCanModify('finished', doc, user, '删除');
      if (doc.originDocId !== null || doc.bizType === FINISHED_BIZ_TYPE.REVERSAL ||
          doc.bizType === FINISHED_BIZ_TYPE.STOCKTAKE_GAIN || doc.bizType === FINISHED_BIZ_TYPE.STOCKTAKE_LOSS) {
        throw new ConflictException('红字冲销或盘点调整单需保留追溯记录');
      }

      const [reference] = await mgr.query(
        `SELECT 1 WHERE EXISTS (SELECT 1 FROM t_finished_doc WHERE origin_doc_id = ?)
          OR EXISTS (
            SELECT 1 FROM t_finished_item i WHERE i.doc_id = ? AND (
              i.origin_item_id IS NOT NULL
              OR EXISTS (SELECT 1 FROM t_finished_item r WHERE r.origin_item_id = i.id)
              OR EXISTS (SELECT 1 FROM t_inventory_event e WHERE e.ledger = 'finished' AND e.source_ref = CONCAT('item:', i.id))
              OR EXISTS (SELECT 1 FROM t_stocktake_posting p WHERE p.ledger = 'finished' AND p.source_ref = CONCAT('item:', i.id))
            )
          )
          OR EXISTS (SELECT 1 FROM t_stocktake_posting p WHERE p.ledger = 'finished' AND p.event_ref = ?)`,
        [id, id, `doc:${id}`],
      );
      if (reference) throw new ConflictException('该单据已有库存流水或关联凭证，无法删除');

      await mgr.getRepository(FinishedItem).delete({ docId: id });
      await mgr.getRepository(FinishedDoc).delete(id);
      return { id, docNo: doc.docNo };
    });
  }

  /* ==================== 确认（闸门 + 结存） ==================== */

  /**
   * 确认单据：草稿 → 已确认，并驱动余额增减。
   *
   * 同一事务内依次做三件事，任一失败整笔回滚：
   * 1. **装配入库闸门**（仅 biz_type='inbound'）：按 (产品行, side) 校验
   *    `本次入库量 ≤ 可入库量`，口径复用 assembly-quota.util（§4.5 / §7.13）。
   *    期初与红字豁免——期初是存量补录、红字是对已确认单的抵扣，均无装配过程。
   * 2. **余额行锁**：对涉及的余额行 `SELECT ... FOR UPDATE`，防并发超扣（§7.8）。
   * 3. **结存不得为负**：出库与「红字冲销入库单」都会减库存，减到负数一律拒绝（§7.2）。
   */
  async confirmPreview(id: number, user: CurrentUserPayload, dto: ConfirmFinishedDocDto) {
    const actual = dto.occurredAt ? inventorySecond(dto.occurredAt) : undefined;
    const owner = orderOwnerId(user);
    const doc = await this.mustGet(id, owner);
    this.assertDraft(doc, '预览');
    await this.ownership.assertCanModify('finished', doc, user, '确认');
    const items = await this.loadVisibleItems([id], owner, false);
    if (owner !== null && !items.length) throw new NotFoundException('单据不存在');
    return this.late.preview(this.dataSource.manager, 'finished', this.movements(doc, items, actual));
  }

  async confirm(id: number, user: CurrentUserPayload, dto: ConfirmFinishedDocDto = {}) {
    const actual = dto.occurredAt ? inventorySecond(dto.occurredAt) : undefined;
    const owner = orderOwnerId(user);
    const work = async (mgr: EntityManager) => {
      await this.inventory.lock(mgr, ['finished'], Boolean(actual));
      const doc = await this.lockDoc(mgr, id, owner);
      this.assertDraft(doc, '确认');
      if (!actual && doc.bizType !== FINISHED_BIZ_TYPE.OPENING_BALANCE) {
        throw new BadRequestException('请填写成品实际收发时间');
      }
      await this.ownership.assertCanModify('finished', doc, user, '确认');

      const itemRepo = mgr.getRepository(FinishedItem);
      let items = await itemRepo.find({ where: { docId: id }, order: { id: 'ASC' } });
      if (!items.length) throw new BadRequestException('单据没有明细，不能确认');

      if (doc.bizType === FINISHED_BIZ_TYPE.SALE_OUTBOUND) {
        // 确认前锁定订单再读取明细，覆盖草稿保存后订单客户被更正的情况。
        await this.orderReferenceLock.lockByProductIds(mgr, items.map((item) => item.orderProductId));
        items = await itemRepo.find({ where: { docId: id }, order: { id: 'ASC' } });
        await this.assertSingleDeliveryCustomer(mgr, items);
      }

      const movements = this.movements(doc, items, actual);
      const preview = this.late.authorize(await this.late.preview(mgr, 'finished', movements), dto.lateVersion, user);
      await this.applyLateCorrections(mgr, doc, items, preview.corrections.filter((row) => row.delta > 0), user);
      await this.applyItemsToBalance(mgr, doc, items, user, { occurredAt: actual });
      await this.applyLateCorrections(mgr, doc, items, preview.corrections.filter((row) => row.delta < 0), user);

      await mgr.getRepository(FinishedDoc).update(id, {
        status: FINISHED_DOC_STATUS.CONFIRMED,
        ...auditOnUpdate(user),
      });

      // 出库量变了 → 发货欠数变了 → 订单可能该完结（§3.1）。同事务内同步，
      // 保证库存与订单状态一起成立或一起回滚
      const sync = await syncOrderFinishState(mgr, this.orderIdsOf(items), user);
      return { id, status: FINISHED_DOC_STATUS.CONFIRMED, ...sync };
    };
    return dto.requestId
      ? this.idempotency.execute({ scope: 'finished-stock:confirm', requestId: dto.requestId, user,
        payload: { id, actual, version: dto.lateVersion }, isolation: 'READ COMMITTED',
        authorizeReplay: (mgr) => this.assertDocScope(mgr, id, owner), work })
      : this.dataSource.transaction('READ COMMITTED', work);
  }

  private movements(doc: FinishedDoc, items: FinishedItem[], actual?: string) {
    if (!actual || doc.bizType === FINISHED_BIZ_TYPE.OPENING_BALANCE) return [];
    return items.map((item) => ({ stockKey: finishedInventoryKey(item.orderProductId, item.side, item.batchNo),
      occurredAt: actual, delta: doc.direction * item.quantity }));
  }

  private async applyLateCorrections(
    mgr: EntityManager, doc: FinishedDoc, items: FinishedItem[], corrections: LateCorrection[], user: CurrentUserPayload,
  ) {
    for (const correction of corrections) {
      const original = items.find((item) => finishedInventoryKey(item.orderProductId, item.side, item.batchNo) === correction.stockKey);
      if (!original) throw new BadRequestException('补单库存行已变化，请重新预览');
      const [result] = await this.postStocktakeAdjustment(mgr, correction.taskId, user, [{
        orderProductId: original.orderProductId, side: original.side, batchNo: original.batchNo,
        delta: correction.delta, reason: `单据 ${doc.docNo} 的盘点更正`,
      }]);
      await this.late.record(mgr, 'finished', correction, result.sourceRef, `doc:${doc.id}`, user);
    }
  }

  async previewReverse(id: number, dto: ReverseFinishedDocDto, user: CurrentUserPayload) {
    const mgr = this.dataSource.manager;
    const owner = orderOwnerId(user);
    const origin = owner === null ? await this.docRepo.findOneBy({ id }) : await this.mustGet(id, owner);
    if (!origin || origin.status !== FINISHED_DOC_STATUS.CONFIRMED) throw new BadRequestException('请选择已确认单据');
    const items = await this.loadVisibleItems([id], owner, false);
    if (owner !== null && !items.length) throw new NotFoundException('单据不存在');
    const plan = await this.reversalItems(mgr, items, dto);
    const events = await this.reversalEvents(mgr, items, plan, -origin.direction);
    return this.late.preview(mgr, 'finished', events.movements);
  }

  private async reversalItems(
    mgr: EntityManager, items: FinishedItem[], dto: ReverseFinishedDocDto,
  ) {
    const reversed = await this.loadReversedQty(items.map((item) => item.id), mgr);
    return (dto.items?.length ? dto.items : items.map((item) => ({
      originItemId: item.id, quantity: item.quantity - (reversed.get(item.id) ?? 0),
    }))).filter((item) => item.quantity > 0).sort((a, b) => a.originItemId - b.originItemId);
  }

  private async reversalEvents(
    mgr: EntityManager, items: FinishedItem[], plan: Array<{ originItemId: number; quantity: number }>, direction: number,
  ) {
    const refs = plan.map((row) => `item:${row.originItemId}`);
    const byRef = new Map<string, { occurredAt: string | null; effectiveAt: string; physicalDelta: number }>();
    if (refs.length) {
      const originals = await mgr.query(
        `SELECT source_ref AS sourceRef, DATE_FORMAT(occurred_at, ?) AS occurredAt,
          DATE_FORMAT(effective_at, ?) AS effectiveAt, physical_delta AS physicalDelta FROM t_inventory_event
         WHERE ledger = 'finished' AND source_ref IN (?)`,
        [SQL_TIME_FORMAT, SQL_TIME_FORMAT, refs],
      );
      for (const event of originals) byRef.set(event.sourceRef, event);
    }
    const movements = plan.flatMap((row) => {
      const event = byRef.get(`item:${row.originItemId}`);
      const original = items.find((item) => item.id === row.originItemId);
      if (!original || !event?.physicalDelta || !event.occurredAt) return [];
      return [{
        stockKey: finishedInventoryKey(original.orderProductId, original.side, original.batchNo),
        occurredAt: event.occurredAt, delta: direction * row.quantity,
      }];
    });
    return { byRef, movements };
  }

  /**
   * 红字冲销：对已确认单生成方向相反的 FGR 单并**自动确认**，原单保持不变（§3.3 / §7.1）。
   * 支持按行部分冲销；每行冲销量 ≤ 原行数量 − 该行已冲销量。红字单本身不可再冲销。
   */
  async reverse(id: number, dto: ReverseFinishedDocDto, user: CurrentUserPayload) {
    assertBusinessToday(dto.docDate, '冲销单日期');
    const { createRequestId, ...reversePayload } = dto;
    const owner = orderOwnerId(user);
    return this.idempotency.execute({
      scope: 'finished-stock:reverse',
      requestId: createRequestId,
      user,
      payload: { originDocId: id, ...reversePayload },
      isolation: 'READ COMMITTED',
      authorizeReplay: (mgr) => this.assertDocScope(mgr, id, owner),
      work: async (mgr) => {
      await this.inventory.lock(mgr, ['finished'], true);
      const origin = await this.lockDoc(mgr, id, owner);
      if ([FINISHED_BIZ_TYPE.STOCKTAKE_GAIN, FINISHED_BIZ_TYPE.STOCKTAKE_LOSS].some((type) => type === origin.bizType)) {
        throw new BadRequestException('盘点调整单请在库存盘点中按原行冲销');
      }
      if (origin.status !== FINISHED_DOC_STATUS.CONFIRMED) {
        throw new BadRequestException('仅「已确认」的单据可以红字冲销');
      }
      if (origin.bizType === FINISHED_BIZ_TYPE.REVERSAL) {
        throw new BadRequestException('红字冲销单本身不能再冲销；如需恢复请重新建单');
      }

      const originItems = await mgr.getRepository(FinishedItem).find({ where: { docId: id } });
      if (!originItems.length) throw new BadRequestException('原单没有明细，无法冲销');
      const originMap = new Map(originItems.map((it) => [it.id, it]));
      const reversed = await this.loadReversedQty(
        originItems.map((it) => it.id),
        mgr,
      );

      const plan = await this.reversalItems(mgr, originItems, dto);
      if (!plan.length) throw new BadRequestException('该单已全部冲销，没有可冲销的数量');

      if (new Set(plan.map((row) => row.originItemId)).size !== plan.length) {
        throw new BadRequestException('同一原单明细只能选择一次');
      }
      for (const row of plan) {
        const src = originMap.get(row.originItemId);
        if (!src) throw new BadRequestException(`明细行 ${row.originItemId} 不属于本单据`);
        const left = (src.quantity || 0) - (reversed.get(src.id) ?? 0);
        if (row.quantity > left) {
          throw new BadRequestException(
            `产品「${src.productModel ?? ''}」${src.side ? `（${sideLabel(src.side)}边）` : ''}` +
              `本次冲销 ${row.quantity} 支超过可冲销余量 ${left} 支（原单 ${src.quantity} 支、已冲销 ${reversed.get(src.id) ?? 0} 支）`,
          );
        }
      }

      const docNo = await this.numberGenerator.generate(prefixOf(FINISHED_BIZ_TYPE.REVERSAL), mgr);
      const redDoc = await mgr.getRepository(FinishedDoc).save(
        mgr.getRepository(FinishedDoc).create({
          docNo,
          bizType: FINISHED_BIZ_TYPE.REVERSAL,
          // 方向与被冲原单相反，聚合时 direction×quantity 自然抵扣
          direction: -origin.direction,
          docDate: dto.docDate,
          workTeam: null,
          machineNo: null,
          originDocId: origin.id,
          status: FINISHED_DOC_STATUS.CONFIRMED,
          remark: `冲销 ${origin.docNo}：${dto.reason}`,
          ...auditOnCreate(user),
        }),
      );

      const redItems = plan.map((row, i) => {
        const src = originMap.get(row.originItemId) as FinishedItem;
        return mgr.getRepository(FinishedItem).create({
          ...this.copySnapshot(src),
          docId: redDoc.id,
          quantity: row.quantity,
          originItemId: src.id,
          remark: dto.reason,
          sort: i,
        });
      });
      const saved = await mgr.getRepository(FinishedItem).save(redItems);

      // 红字单建后立即生效：驱动余额（红字豁免装配闸门，但结存仍不得为负）
      const events = await this.reversalEvents(mgr, originItems, plan, redDoc.direction);
      const preview = this.late.authorize(await this.late.preview(mgr, 'finished', events.movements), dto.lateVersion, user);
      await this.applyLateCorrections(mgr, redDoc, saved, preview.corrections.filter((row) => row.delta > 0), user);
      await this.applyItemsToBalance(mgr, redDoc, saved, user, { originalEvents: events.byRef });
      await this.applyLateCorrections(mgr, redDoc, saved, preview.corrections.filter((row) => row.delta < 0), user);

      // 冲销出库单会让发货欠数回正 → 已完结订单需自动重开（§3.1）
      const sync = await syncOrderFinishState(mgr, this.orderIdsOf(saved), user);
      return { id: redDoc.id, docNo, originDocId: origin.id, ...sync };
      },
    });
  }

  /** 明细涉及的订单 ID（去重，跳过不挂订单的纯属性行） */
  private orderIdsOf(items: FinishedItem[]): number[] {
    return [...new Set(items.map((it) => it.orderId).filter((v) => v > 0))];
  }

  /* ==================== 内部：余额与闸门 ==================== */

  /**
   * 把一张单的明细应用到余额上。
   * 闸门 → 锁余额 → 增减 → 负数拦截，全部在调用方给定的事务内完成。
   */
  private async applyItemsToBalance(
    mgr: EntityManager,
    doc: FinishedDoc,
    items: FinishedItem[],
    user: CurrentUserPayload,
    movement: {
      stocktakeId?: number;
      occurredAt?: string;
      originalEvents?: Map<string, { occurredAt: string | null; effectiveAt: string; physicalDelta: number }>;
    } = {},
  ) {
    void user;
    await this.inventory.lock(mgr, ['finished']);
    await this.inventory.assertWritable(mgr, 'finished',
      items.map((item) => finishedInventoryKey(item.orderProductId, item.side, item.batchNo)), movement.stocktakeId);
    // 同一单内同键明细先合并，避免逐行判定时漏算本单内的累计影响
    const merged = new Map<string, { item: FinishedItem; qty: number }>();
    items.forEach((it) => {
      const key = this.balanceKey(it.orderProductId, it.side, it.batchNo);
      const prev = merged.get(key);
      if (prev) prev.qty += it.quantity || 0;
      else merged.set(key, { item: it, qty: it.quantity || 0 });
    });

    // 1) 装配入库闸门：仅生产入库校验；期初与红字豁免（§4.5）
    if (doc.bizType === FINISHED_BIZ_TYPE.INBOUND) {
      const byProductSide = new Map<
        string,
        { productId: number; side: string; qty: number; item: FinishedItem }
      >();
      merged.forEach(({ item, qty }) => {
        if (item.orderProductId <= 0) return;
        const k = quotaKey(item.orderProductId, item.side);
        const cur = byProductSide.get(k);
        if (cur) cur.qty += qty;
        else byProductSide.set(k, { productId: item.orderProductId, side: item.side, qty, item });
      });
      if (byProductSide.size) {
        // 所有产品行（含分体单部件行如内轨）一律受闸门约束
        // ——原「免装配剔除」已于 2026-08-13 按使用部门反馈取消（内轨也要装配自身小零件）
        const gated = [...byProductSide.values()];
        const quota = await loadInboundQuota(
          mgr,
          gated.map((v) => ({ orderProductId: v.productId, side: v.side })),
          { lock: true },
        );
        for (const v of gated) {
          const q = quota.get(quotaKey(v.productId, v.side));
          const allowed = q?.quota ?? 0;
          if (v.qty > allowed) {
            const st = v.side ? `（${sideLabel(v.side)}边）` : '';
            throw new BadRequestException(
              `产品「${v.item.productModel ?? ''}」${st}本次入库 ${v.qty} 支，` +
                `超过可入库量 ${allowed} 支（已完成装配 ${q?.assembledQty ?? 0} 支、已入库 ${q?.inboundQty ?? 0} 支）；` +
                `请先在装配管理补录已完成的装配批次`,
            );
          }
        }
      }
    }

    // 2) 锁余额行 → 3) 增减 → 负数拦截
    // 多行单据统一按余额键加锁，避免两张单按相反明细顺序确认时形成交叉等待。
    const balanceRows = [...merged.entries()].sort(([a], [b]) => a.localeCompare(b));
    for (const [, { item, qty }] of balanceRows) {
      const delta = doc.direction * qty;
      const balance = await this.lockOrCreateBalance(mgr, item);
      const next = (balance.quantity || 0) + delta;
      if (next < 0) {
        const st = item.side ? `（${sideLabel(item.side)}边）` : '';
        throw new BadRequestException(
          `产品「${item.productModel ?? ''}」${st}当前结存 ${balance.quantity} 支，` +
            `本次需扣减 ${qty} 支，结存不足`,
        );
      }
      await mgr.getRepository(FinishedBalance).update(balance.id, { quantity: next });
    }
    for (const item of items) {
      const delta = doc.direction * item.quantity;
      const original = item.originItemId ? movement.originalEvents?.get(`item:${item.originItemId}`) : undefined;
      const occurredAt = movement.occurredAt ?? original?.occurredAt;
      await this.inventory.append(mgr, {
        ledger: 'finished', stockKey: finishedInventoryKey(item.orderProductId, item.side, item.batchNo),
        sourceRef: `item:${item.id}`, unit: 'piece', bookDelta: delta,
        physicalDelta: movement.occurredAt || original?.physicalDelta ? delta : 0,
        effectiveAt: original?.effectiveAt ?? movement.occurredAt, occurredAt,
      });
    }
  }

  /** 确认盘点库存调整时沿用成品单据及余额事务。 */
  async postStocktakeAdjustment(
    mgr: EntityManager,
    stocktakeId: number,
    user: CurrentUserPayload,
    rows: Array<{ orderProductId: number; side: string; batchNo: string; delta: number; reason: string; originItemId?: number }>,
  ) {
    await this.inventory.lock(mgr, ['finished']);
    await this.orderReferenceLock.lockByProductIds(mgr, rows.map((row) => row.orderProductId));
    const results: Array<{ row: typeof rows[number]; sourceRef: string }> = [];
    const groups = new Map<string, typeof rows>();
    for (const row of rows) {
      const key = row.originItemId ? `reverse:${await this.originDocIdOf(mgr, row.originItemId)}` : String(Math.sign(row.delta));
      const group = groups.get(key) ?? [];
      group.push(row);
      groups.set(key, group);
    }
    for (const [key, group] of groups) {
      const direction = Math.sign(group[0].delta);
      const originDocId = key.startsWith('reverse:') ? Number(key.slice(8)) : null;
      const bizType = originDocId ? FINISHED_BIZ_TYPE.REVERSAL :
        direction > 0 ? FINISHED_BIZ_TYPE.STOCKTAKE_GAIN : FINISHED_BIZ_TYPE.STOCKTAKE_LOSS;
      const repo = mgr.getRepository(FinishedDoc);
      const doc = await repo.save(repo.create({
        docNo: await this.numberGenerator.generate(prefixOf(bizType), mgr),
        bizType, direction, docDate: businessToday(), status: FINISHED_DOC_STATUS.CONFIRMED,
        originDocId, remark: `库存盘点 #${stocktakeId}`, ...auditOnCreate(user),
      }));
      await this.writeItems(mgr, doc.id, group.map((row) => ({
        ...row, quantity: Math.abs(row.delta), remark: row.reason,
      })), bizType);
      const itemRepo = mgr.getRepository(FinishedItem);
      const items = await itemRepo.find({ where: { docId: doc.id }, order: { sort: 'ASC' } });
      if (originDocId) {
        for (const [index, item] of items.entries()) {
          item.originItemId = group[index].originItemId ?? null;
        }
        await itemRepo.save(items);
      }
      await this.applyItemsToBalance(mgr, doc, items, user, { stocktakeId });
      items.forEach((item, index) => results.push({ row: group[index], sourceRef: `item:${item.id}` }));
    }
    return results;
  }

  private async originDocIdOf(mgr: EntityManager, itemId: number) {
    const item = await mgr.getRepository(FinishedItem).findOneBy({ id: itemId });
    if (!item) throw new BadRequestException('原盘点调整明细不存在');
    return item.docId;
  }

  /**
   * 取余额行并加行锁；不存在则先建一行 0 结存再锁（唯一键兜底并发重复插入）。
   * `attr_key` 恒为空串——余额行现在一律挂订单产品行（不挂订单的纯属性行已下线，
   * 见 t_finished_balance 实体注释），它只是仍留在 uk_balance 里的历史成分。
   */
  private async lockOrCreateBalance(mgr: EntityManager, item: FinishedItem): Promise<FinishedBalance> {
    const attrKey = '';
    const where = {
      orderProductId: item.orderProductId,
      side: item.side ?? '',
      batchNo: item.batchNo ?? '',
      attrKey,
    };
    const find = async () =>
      mgr
        .getRepository(FinishedBalance)
        .createQueryBuilder('b')
        .setLock('pessimistic_write')
        .where(
          'b.orderProductId = :p AND b.side = :s AND b.batchNo = :b AND b.attrKey = :a',
          { p: where.orderProductId, s: where.side, b: where.batchNo, a: attrKey },
        )
        .getOne();

    const existing = await find();
    if (existing) return existing;

    try {
      await mgr.getRepository(FinishedBalance).insert({
        orderId: item.orderId,
        orderProductId: item.orderProductId,
        itemNo: item.itemNo ?? '',
        productName: item.productName ?? '',
        productModel: item.productModel ?? '',
        productType: item.productType ?? '',
        groupType: item.groupType ?? '',
        railSection: item.railSection ?? '',
        dimensionMm: item.dimensionMm ?? 0,
        dimensionText: item.dimensionText ?? '',
        surfaceType: item.surfaceType ?? '',
        color: item.color ?? '',
        side: where.side,
        batchNo: where.batchNo,
        attrKey,
        quantity: 0,
      });
    } catch {
      // 并发下另一事务已插入同键行，忽略后重取（唯一键保证只会有一行）
    }
    const created = await find();
    if (!created) throw new BadRequestException('库存余额行创建失败，请重试');
    return created;
  }

  private balanceKey(productId: number, side: string, batchNo: string): string {
    return `${productId}#${side ?? ''}#${batchNo ?? ''}`;
  }

  /** 各原明细行已被红字冲销的数量合计 */
  private async loadReversedQty(itemIds: number[], mgr?: EntityManager) {
    const map = new Map<number, number>();
    const ids = itemIds.filter((v) => Number.isInteger(v) && v > 0);
    if (!ids.length) return map;
    const runner = mgr ?? this.dataSource;
    const rows: any[] = await runner.query(
      `SELECT i.origin_item_id AS oid, SUM(i.quantity) AS qty
         FROM t_finished_item i
         JOIN t_finished_doc d ON d.id = i.doc_id
        WHERE i.origin_item_id IN (${ids.map(() => '?').join(',')})
          AND d.status = ? AND d.biz_type = ?
        GROUP BY i.origin_item_id`,
      [...ids, FINISHED_DOC_STATUS.CONFIRMED, FINISHED_BIZ_TYPE.REVERSAL],
    );
    rows.forEach((r) => map.set(Number(r.oid), Number(r.qty) || 0));
    return map;
  }

  /** 按 (产品行, side) 取余额（batch 默认空串），供选项接口展示当前结存 */
  private async loadBalanceMap(
    mgr: EntityManager,
    keys: Array<{ orderProductId: number; side: string }>,
  ) {
    const map = new Map<string, { quantity: number }>();
    const ids = [...new Set(keys.map((k) => k.orderProductId))].filter((v) => v > 0);
    if (!ids.length) return map;
    const rows: any[] = await mgr.query(
      `SELECT order_product_id AS pid, side, SUM(quantity) AS qty
         FROM t_finished_balance
        WHERE order_product_id IN (${ids.map(() => '?').join(',')})
        GROUP BY order_product_id, side`,
      ids,
    );
    rows.forEach((r) =>
      map.set(quotaKey(Number(r.pid), r.side ?? ''), { quantity: Number(r.qty) || 0 }),
    );
    return map;
  }

  /**
   * 按 (订单产品行, 边别) 取累计销售出库数。
   *
   * 必须复用订单台账的 OUTBOUND_FAMILY_SQL：已确认销售出库记正数，
   * 冲销该销售出库的红字单按相反 direction 自然抵扣，避免选择器的
   * 发货欠数与订单跟踪台账分叉。
   */
  private async loadOutboundMap(
    mgr: EntityManager,
    keys: Array<{ orderProductId: number; side: string }>,
  ) {
    const map = new Map<string, number>();
    const ids = [...new Set(keys.map((k) => k.orderProductId))].filter((v) => v > 0);
    if (!ids.length) return map;
    const rows: any[] = await mgr.query(
      `SELECT fi.order_product_id AS pid, fi.side AS side,
              SUM(-fd.direction * fi.quantity) AS qty
         FROM t_finished_item fi
         JOIN t_finished_doc  fd ON fd.id = fi.doc_id
         LEFT JOIN t_finished_doc fo ON fo.id = fd.origin_doc_id
        WHERE fi.order_product_id IN (${ids.map(() => '?').join(',')})
          AND fd.status = ?
          AND ${OUTBOUND_FAMILY_SQL}
        GROUP BY fi.order_product_id, fi.side`,
      [...ids, FINISHED_DOC_STATUS.CONFIRMED, ...OUTBOUND_FAMILY_PARAMS],
    );
    rows.forEach((r) =>
      map.set(quotaKey(Number(r.pid), r.side ?? ''), Number(r.qty) || 0),
    );
    return map;
  }

  /* ==================== 内部：明细落库 ==================== */

  private async assertSingleDeliveryCustomer(mgr: EntityManager, rows: readonly CustomerReference[]) {
    const recipients = await this.customerDisplay.deliveryRecipients(rows, mgr);
    const conflict = await this.customerDisplay.describeDeliveryConflict(recipients);
    if (conflict) {
      throw new BadRequestException(
        `一张销售出库单只能选择同一客户的产品；当前包含 ${conflict.labels}`,
      );
    }
  }

  private async writeItems(
    mgr: EntityManager,
    docId: number,
    items: CreateFinishedDocDto['items'],
    bizType: string,
    owner: number | null = null,
  ) {
    const productIds = items.map((it) => it.orderProductId);
    const snapshots = await this.productSnapshot.load(mgr, productIds, { orderOwnerId: owner });

    // 一张销售出库单就是一次实际送货、对应一张客户送货单；客户抬头、地址和
    // 纸型都只能有一个。由服务端解析订单关联的收货方。
    if (bizType === FINISHED_BIZ_TYPE.SALE_OUTBOUND) {
      await this.assertSingleDeliveryCustomer(mgr, [...snapshots.values()]);
    }

    const seen = new Set<string>();
    const rows = items.map((it, i) => {
      const snap = snapshots.get(it.orderProductId);
      if (!snap) {
        throw new BadRequestException(`第 ${i + 1} 行明细：订单产品不存在或订单已作废`);
      }
      const side = this.assertSide(it.side, snap, i);
      const batchNo = (it.batchNo ?? '').trim();
      const key = `${it.orderProductId}#${side}#${batchNo}`;
      if (seen.has(key)) {
        throw new BadRequestException(
          `第 ${i + 1} 行明细：同一单据内「${snap.productModel ?? ''}${side ? ` ${sideLabel(side)}边` : ''}」重复，请合并数量`,
        );
      }
      seen.add(key);

      return mgr.getRepository(FinishedItem).create({
        docId,
        orderId: snap.orderId,
        orderProductId: snap.orderProductId,
        orderNo: snap.orderNo,
        customerName: snap.customerName,
        productionNo: snap.productionNo,
        itemNo: snap.itemNo,
        productName: snap.productName,
        productModel: snap.productModel,
        productType: snap.productType,
        // 挂订单的成品是整套滑轨，没有组的概念
        groupType: null,
        railSection: snap.railSection,
        dimensionText: snap.dimensionText,
        dimensionMm: snap.dimensionMm,
        surfaceType: snap.surfaceType,
        color: snap.color,
        side,
        batchNo,
        quantity: it.quantity,
        originItemId: null,
        remark: it.remark ?? null,
        sort: it.sort ?? i,
      });
    });
    await mgr.getRepository(FinishedItem).save(rows);
  }

  /** 红字明细复制原行的锚点与快照（只换数量、来源与备注） */
  private copySnapshot(src: FinishedItem) {
    return {
      orderId: src.orderId,
      orderProductId: src.orderProductId,
      orderNo: src.orderNo,
      customerName: src.customerName,
      productionNo: src.productionNo,
      itemNo: src.itemNo,
      productName: src.productName,
      productModel: src.productModel,
      productType: src.productType,
      groupType: src.groupType,
      railSection: src.railSection,
      dimensionText: src.dimensionText,
      dimensionMm: src.dimensionMm,
      surfaceType: src.surfaceType,
      color: src.color,
      side: src.side,
      batchNo: src.batchNo,
    };
  }

  private assertSide(side: string | undefined, snap: ProductSnapshot, index: number): string {
    const v = (side ?? '').trim();
    const socket = hasSocket(snap.productType);
    if (!isValidSide(v, socket, snap.productSide)) {
      throw new BadRequestException(
        socket
          ? snap.productSide
            ? `第 ${index + 1} 行明细：产品「${snap.productModel ?? ''}」是${sideLabel(snap.productSide)}边产品，只能录入${sideLabel(snap.productSide)}边`
            : `第 ${index + 1} 行明细：产品「${snap.productModel ?? ''}」含卡口，必须按左/右分行录入`
          : `第 ${index + 1} 行明细：产品「${snap.productModel ?? ''}」不含卡口，不能指定边别`,
      );
    }
    return v;
  }

  private assertDraft(doc: FinishedDoc, action: string) {
    if (doc.status === FINISHED_DOC_STATUS.CONFIRMED) {
      throw new BadRequestException(
        `单据 ${doc.docNo} 已确认，不能${action}；已确认单据只能通过「红字冲销」更正`,
      );
    }
    if (doc.status !== FINISHED_DOC_STATUS.DRAFT) {
      throw new BadRequestException(`单据 ${doc.docNo} 当前状态不允许${action}`);
    }
  }

  private async mustGet(id: number, owner: number | null): Promise<FinishedDoc> {
    const query = this.docRepo.createQueryBuilder('d').where('d.id = :id', { id });
    if (owner !== null) query.andWhere(this.ownedDocSql('d.id', ':owner'), { owner });
    const doc = await query.getOne();
    if (!doc) throw new NotFoundException('单据不存在');
    return doc;
  }

  /** 混合订单单据不能按行裁剪，以免把不完整的凭证当成整单。 */
  private ownedDocSql(docIdSql: string, parameter = '?') {
    return `EXISTS (SELECT 1 FROM t_finished_item scope_item WHERE scope_item.doc_id = ${docIdSql})
      AND NOT EXISTS (SELECT 1 FROM t_finished_item scope_item
                       WHERE scope_item.doc_id = ${docIdSql}
                         AND NOT ${ownedOrderSql('scope_item.order_id', parameter)})`;
  }

  private async loadVisibleItems(docIds: number[], owner: number | null, bySort = true, manager?: EntityManager) {
    const query = (manager?.getRepository(FinishedItem) ?? this.itemRepo).createQueryBuilder('i')
      .where('i.docId IN (:...docIds)', { docIds });
    if (owner !== null) query.andWhere(this.ownedDocSql('i.doc_id', ':owner'), { owner });
    if (bySort) query.orderBy('i.sort', 'ASC');
    return query.addOrderBy('i.id', 'ASC').getMany();
  }

  private async lockDoc(mgr: EntityManager, id: number, owner: number | null): Promise<FinishedDoc> {
    const doc = await mgr
      .getRepository(FinishedDoc)
      .createQueryBuilder('doc')
      .setLock('pessimistic_write')
      .where('doc.id = :id', { id })
      .getOne();
    if (!doc) throw new NotFoundException('单据不存在');
    if (owner !== null) await this.assertDocScope(mgr, id, owner);
    return doc;
  }

  private async assertDocScope(mgr: EntityManager, id: number, owner: number | null) {
    // 重放请求前先确认单据仍存在，避免返回已经删除的单据。
    const query = mgr.getRepository(FinishedDoc).createQueryBuilder('d')
      .select('d.id').where('d.id = :id', { id });
    if (owner !== null) query.andWhere(this.ownedDocSql('d.id', ':owner'), { owner });
    if (!await query.getRawOne()) throw new NotFoundException('单据不存在');
  }
}
