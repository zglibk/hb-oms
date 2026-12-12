import { StocktakeLateService, type LateCorrection } from '../../common/services/stocktake-late.service';
import { IdempotencyService } from '../../common/services/idempotency.service';
import { batchInventoryKey, InventoryEventsService, inventorySecond, SQL_TIME_FORMAT } from '../../common/services/inventory-events.service';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { CustomerDisplayService, customerCodeSql } from '../../common/services/customer-display.service';
import {
  DULL_STOCK_FLOW_TYPE,
  DULL_STOCK_PRODUCT_PART_OPTIONS,
  dullStockFlowDirection,
  dullStockProductPartLabel,
  dullStockFlowTypeLabel,
  RAIL_SECTION_OPTIONS,
  SIDE_OPTIONS,
  STOCK_DIRECTION,
  UNIT,
  UNIT_OPTIONS,
  formatProductModel,
  formatProductTypes,
  normalizeProductTypes,
  productModelWithoutItemCode,
  sideLabel,
  toPieces,
} from '@hb-oms/shared';
import {
  EXPORT_ROW_LIMIT,
  addTipsSheet,
  cellString,
  createWorkbook,
  importRejected,
  labelOf,
  loadFirstSheet,
  parseTypeLabels,
  styleSheet,
} from '../../common/utils/excel.util';
import { DullStock } from './entities/dull-stock.entity';
import { DullStockFlow } from './entities/dull-stock-flow.entity';
import {
  CreateDullStockDto,
  CreateDullStockFlowDto,
  QueryDullStockDto,
  QueryDullStockFlowDto,
  UpdateDullStockDto,
} from './dto/dull-stock.dto';
import { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { auditOnCreate, auditOnUpdate, auditDisplayName } from '../../common/utils/audit.util';
import {
  assertBusinessDateNotFuture,
  businessDate,
  businessToday,
} from '../../common/utils/date-range.util';
import { dictLabeler, loadDictLabels } from '../../common/utils/dict-label.util';

/** 单位中文名（用于报错文案） */
function unitLabel(unit: string): string {
  return UNIT_OPTIONS.find((o) => o.value === unit)?.label ?? '支';
}

type DullStockListRow = DullStock & {
  periodInboundQty: number;
  periodOutboundQty: number;
  periodAdjustmentQty: number;
  periodOpeningQty: number;
  periodClosingQty: number;
  periodCustomerReturnQty: number;
  periodCustomerReturnDates: string;
  periodProductionIssueQty: number;
  periodProductionIssueDates: string;
  periodProductionInboundQty: number;
  periodProductionInboundDates: string;
  periodShipmentQty: number;
  periodShipmentDates: string;
};

type FlowDateRange = { from: string; to: string };

/**
 * 呆滞品管理（2026-08-11 由「成品期初（不挂订单）」拆分独立）。
 *
 * **独立台账，与订单跟踪台账四数、成品库存完全不联动**——呆滞品不再归属任何订单，
 * 可按整品或部件类别建档；它的出入库不影响任何订单的欠数，也不进 `/stock-balance`。
 *
 * 四个数：`结存数 = 期初数 + 入库数 − 出库数`。
 * 期初数在建档/编辑时录入；入库数与出库数**只由 `createFlow` / `removeFlow` 驱动**，
 * 任何地方都不得直接写这两列（§4.6「不直接改数无痕」）。
 *
 * 所有改数路径都在事务内先对档案行 `SELECT … FOR UPDATE`，再算新值、判负、落库，
 * 防并发累加丢失；结存为负一律整笔回滚。
 */
@Injectable()
export class DullStockService {
  constructor(
    @InjectRepository(DullStock) private readonly repo: Repository<DullStock>,
    @InjectRepository(DullStockFlow) private readonly flowRepo: Repository<DullStockFlow>,
    private readonly dataSource: DataSource,
    private readonly inventory: InventoryEventsService,
    private readonly late: StocktakeLateService,
    private readonly idempotency: IdempotencyService,
    private readonly customerDisplay: CustomerDisplayService,
  ) {}

  /* ==================== 查询 ==================== */

  async findList(query: QueryDullStockDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const qb = this.repo.createQueryBuilder('d');
    const dateRange = this.flowDateRange(query);

    // 默认全量；用户主动勾选时，月度视图按月末结存、普通视图按当前结存判断。
    if (query.onlyInStock === true) {
      if (dateRange) {
        qb.andWhere(
          `(d.openingQty + COALESCE((
            SELECT SUM(sf.direction * sf.quantity)
              FROM t_dull_stock_flow sf
             WHERE sf.dull_id = d.id AND sf.flow_date <= :stockDateTo
          ), 0)) <> 0`,
          { stockDateTo: dateRange.to },
        );
      } else {
        qb.andWhere('d.balanceQty <> 0');
      }
    }
    if (query.surfaceType) qb.andWhere('d.surfaceType = :st', { st: query.surfaceType });
    if (query.side != null) qb.andWhere('d.side = :sd', { sd: query.side });
    const keyword = query.keyword?.trim();
    if (keyword) {
      const partValues = DULL_STOCK_PRODUCT_PART_OPTIONS
        .filter(({ label }) => label.includes(keyword))
        .map(({ value }) => value);
      qb.andWhere(
        `(d.itemNo LIKE :kw OR d.productName LIKE :kw OR d.productModel LIKE :kw OR d.materialThickness LIKE :kw
          OR d.customerName LIKE :kw OR d.productionNo LIKE :kw OR ${customerCodeSql('d')} LIKE :kw
          ${partValues.length ? 'OR d.productPart IN (:...partValues)' : ''})`,
        { kw: `%${keyword}%`, partValues },
      );
    }
    if (dateRange) {
      // 月度台账不能只列“本月有流水”的货：本月无变动但仍有月初/月末结存的行也必须出现。
      qb.andWhere('d.filingDate <= :flowDateTo', { flowDateTo: dateRange.to });
    }
    qb.orderBy('d.itemNo', 'ASC')
      .addOrderBy('d.id', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [list, total] = await qb.getManyAndCount();
    // 无月份时也按四类业务汇总全生命周期流水，主列表才能保持与手工台账一致；
    // 选择月份后，同一组字段自动切为该月口径。
    const result = await this.attachFlowSummary(list, dateRange);
    return { list: result, total, page, pageSize };
  }

  /**
   * 当前筛选条件下的行数与结存合计（页面汇总用）。
   *
   * 各行单位可能不同（套/支），直接相加没有意义，故一律用共享包 `toPieces`
   * **折成支**再汇总——§5.3「全局数量以支为准」在汇总口径上仍然成立。
   */
  async findSummary(query: QueryDullStockDto) {
    const dateRange = this.flowDateRange(query);
    const all = await this.findList({ ...query, page: 1, pageSize: 100000 });
    return {
      rows: all.total,
      totalBalancePcs: all.list.reduce(
        (s, r) => s + toPieces(dateRange ? r.periodClosingQty : r.balanceQty, r.unit),
        0,
      ),
      periodOpeningPcs: all.list.reduce(
        (s, r) => s + toPieces(r.periodOpeningQty || 0, r.unit),
        0,
      ),
      periodInboundPcs: all.list.reduce(
        (s, r) => s + toPieces(r.periodInboundQty || 0, r.unit),
        0,
      ),
      periodAdjustmentPcs: all.list.reduce((sum, row) => sum + toPieces(row.periodAdjustmentQty, row.unit), 0),
      periodOutboundPcs: all.list.reduce(
        (s, r) => s + toPieces(r.periodOutboundQty || 0, r.unit),
        0,
      ),
      periodCustomerReturnPcs: all.list.reduce(
        (s, r) => s + toPieces(r.periodCustomerReturnQty || 0, r.unit),
        0,
      ),
      periodProductionIssuePcs: all.list.reduce(
        (s, r) => s + toPieces(r.periodProductionIssueQty || 0, r.unit),
        0,
      ),
      periodProductionInboundPcs: all.list.reduce(
        (s, r) => s + toPieces(r.periodProductionInboundQty || 0, r.unit),
        0,
      ),
      periodShipmentPcs: all.list.reduce(
        (s, r) => s + toPieces(r.periodShipmentQty || 0, r.unit),
        0,
      ),
    };
  }

  /** 日期范围必须成对出现，起止日期均包含在统计范围内。 */
  private flowDateRange(query: QueryDullStockDto): FlowDateRange | null {
    const from = query.flowDateFrom;
    const to = query.flowDateTo;
    if (!from && !to) return null;
    if (!from || !to) throw new BadRequestException('出入库开始日期和结束日期必须同时填写');
    if (from > to) throw new BadRequestException('出入库开始日期不能晚于结束日期');
    return { from, to };
  }

  /**
   * 给列表行挂四类流水数量/日期与期末结存。
   * 月份为空时汇总全生命周期，日期保留年份；选择月份后仅汇总当月，日期显示月日。
   */
  private async attachFlowSummary(
    list: DullStock[],
    dateRange: FlowDateRange | null,
  ): Promise<DullStockListRow[]> {
    if (!list.length) return [];
    const effectiveRange = dateRange ?? { from: '1000-01-01', to: '9999-12-31' };
    const dateFormat = dateRange ? '%m-%d' : '%Y-%m-%d';
    const rows = await this.flowRepo
      .createQueryBuilder('f')
      .select('f.dullId', 'dullId')
      .addSelect(
        'SUM(CASE WHEN f.flowDate < :flowDateFrom THEN f.direction * f.quantity ELSE 0 END)',
        'beforeDelta',
      )
      .addSelect(
        'SUM(CASE WHEN f.flowDate >= :flowDateFrom AND f.flowDate <= :flowDateTo AND f.direction = :inDirection AND f.flowType NOT IN (:...adjustmentTypes) THEN f.quantity ELSE 0 END)',
        'periodInboundQty',
      )
      .addSelect(
        'SUM(CASE WHEN f.flowDate >= :flowDateFrom AND f.flowDate <= :flowDateTo AND f.direction = :outDirection AND f.flowType NOT IN (:...adjustmentTypes) THEN f.quantity ELSE 0 END)',
        'periodOutboundQty',
      )
      .addSelect(
        'SUM(CASE WHEN f.flowDate BETWEEN :flowDateFrom AND :flowDateTo AND f.flowType IN (:...adjustmentTypes) THEN f.direction * f.quantity ELSE 0 END)',
        'periodAdjustmentQty',
      )
      .addSelect(
        'SUM(CASE WHEN f.flowDate >= :flowDateFrom AND f.flowDate <= :flowDateTo AND f.flowType = :customerReturn THEN f.quantity ELSE 0 END)',
        'periodCustomerReturnQty',
      )
      .addSelect(
        `GROUP_CONCAT(DISTINCT CASE WHEN f.flowDate >= :flowDateFrom AND f.flowDate <= :flowDateTo AND f.flowType = :customerReturn THEN DATE_FORMAT(f.flowDate, '${dateFormat}') END ORDER BY f.flowDate SEPARATOR '、')`,
        'periodCustomerReturnDates',
      )
      .addSelect(
        'SUM(CASE WHEN f.flowDate >= :flowDateFrom AND f.flowDate <= :flowDateTo AND f.flowType = :productionIssue THEN f.quantity ELSE 0 END)',
        'periodProductionIssueQty',
      )
      .addSelect(
        `GROUP_CONCAT(DISTINCT CASE WHEN f.flowDate >= :flowDateFrom AND f.flowDate <= :flowDateTo AND f.flowType = :productionIssue THEN DATE_FORMAT(f.flowDate, '${dateFormat}') END ORDER BY f.flowDate SEPARATOR '、')`,
        'periodProductionIssueDates',
      )
      .addSelect(
        'SUM(CASE WHEN f.flowDate >= :flowDateFrom AND f.flowDate <= :flowDateTo AND f.flowType = :productionInbound THEN f.quantity ELSE 0 END)',
        'periodProductionInboundQty',
      )
      .addSelect(
        `GROUP_CONCAT(DISTINCT CASE WHEN f.flowDate >= :flowDateFrom AND f.flowDate <= :flowDateTo AND f.flowType = :productionInbound THEN DATE_FORMAT(f.flowDate, '${dateFormat}') END ORDER BY f.flowDate SEPARATOR '、')`,
        'periodProductionInboundDates',
      )
      .addSelect(
        'SUM(CASE WHEN f.flowDate >= :flowDateFrom AND f.flowDate <= :flowDateTo AND f.flowType = :shipment THEN f.quantity ELSE 0 END)',
        'periodShipmentQty',
      )
      .addSelect(
        `GROUP_CONCAT(DISTINCT CASE WHEN f.flowDate >= :flowDateFrom AND f.flowDate <= :flowDateTo AND f.flowType = :shipment THEN DATE_FORMAT(f.flowDate, '${dateFormat}') END ORDER BY f.flowDate SEPARATOR '、')`,
        'periodShipmentDates',
      )
      .where('f.dullId IN (:...ids)', { ids: list.map((row) => row.id) })
      .setParameters({
        flowDateFrom: effectiveRange.from,
        flowDateTo: effectiveRange.to,
        adjustmentTypes: [DULL_STOCK_FLOW_TYPE.STOCKTAKE_GAIN, DULL_STOCK_FLOW_TYPE.STOCKTAKE_LOSS],
        inDirection: STOCK_DIRECTION.IN,
        outDirection: STOCK_DIRECTION.OUT,
        customerReturn: DULL_STOCK_FLOW_TYPE.CUSTOMER_RETURN,
        productionIssue: DULL_STOCK_FLOW_TYPE.PRODUCTION_ISSUE,
        productionInbound: DULL_STOCK_FLOW_TYPE.PRODUCTION_INBOUND,
        shipment: DULL_STOCK_FLOW_TYPE.SHIPMENT,
      })
      .groupBy('f.dullId')
      .getRawMany<Record<string, string>>();
    const byId = new Map(rows.map((row) => [Number(row.dullId), row]));
    return list.map((row) => {
      const period = byId.get(row.id);
      const periodInboundQty = Number(period?.periodInboundQty || 0);
      const periodOutboundQty = Number(period?.periodOutboundQty || 0);
      const periodAdjustmentQty = Number(period?.periodAdjustmentQty || 0);
      const periodOpeningQty = dateRange
        ? (row.openingQty || 0) + Number(period?.beforeDelta || 0)
        : row.openingQty || 0;
      return Object.assign(row, {
        periodOpeningQty,
        periodInboundQty,
        periodOutboundQty,
        periodAdjustmentQty,
        periodClosingQty: periodOpeningQty + periodInboundQty - periodOutboundQty + periodAdjustmentQty,
        periodCustomerReturnQty: Number(period?.periodCustomerReturnQty || 0),
        periodCustomerReturnDates: period?.periodCustomerReturnDates || '',
        periodProductionIssueQty: Number(period?.periodProductionIssueQty || 0),
        periodProductionIssueDates: period?.periodProductionIssueDates || '',
        periodProductionInboundQty: Number(period?.periodProductionInboundQty || 0),
        periodProductionInboundDates: period?.periodProductionInboundDates || '',
        periodShipmentQty: Number(period?.periodShipmentQty || 0),
        periodShipmentDates: period?.periodShipmentDates || '',
      });
    });
  }

  /**
   * 某档案的库存变动流水（最新在前），逐行附「变动后结存」。
   *
   * **变动后结存刻意不落库**：流水允许整条删除，存了快照就会在删掉中间一笔后
   * 让后续所有行的快照集体失真、还得回填。改为在这里按 `id ASC`
   * 从档案期初数累计推导，永远与档案的四个数自洽。
   * 一个档案的流水数以十计，全量取回再推导的开销可以忽略。
   */
  async findFlowList(query: QueryDullStockFlowDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    if (!query.dullId) throw new BadRequestException('请指定要查看流水的呆滞品');
    const doc = await this.mustGet(query.dullId);

    const asc = await this.flowRepo.find({ where: { dullId: doc.id }, order: { id: 'ASC' } });
    let running = doc.openingQty || 0;
    const derived = asc.map((f) => {
      running += f.direction * f.quantity;
      return Object.assign(f, { balanceAfter: running });
    });

    const filtered = derived.filter((flow) => {
      if (query.flowDateFrom && flow.flowDate < query.flowDateFrom) return false;
      if (query.flowDateTo && flow.flowDate > query.flowDateTo) return false;
      return true;
    });
    const list = filtered.reverse();
    return {
      list: list.slice((page - 1) * pageSize, page * pageSize),
      total: list.length,
      page,
      pageSize,
    };
  }

  async findOne(id: number) {
    return this.mustGet(id);
  }

  /** 一笔“出货”流水对应一张送货单；纸型与成品送货单完全复用。 */
  async buildDeliveryNote(flowId: number) {
    const flow = await this.flowRepo.findOne({ where: { id: flowId } });
    if (!flow) throw new NotFoundException('呆滞品流水不存在');
    if (flow.flowType !== DULL_STOCK_FLOW_TYPE.SHIPMENT) {
      throw new BadRequestException('只有“出货”流水可以打印送货单');
    }
    const row = await this.mustGet(flow.dullId);
    const customerName = String(row.customerName ?? '').trim();
    if (!customerName) {
      throw new BadRequestException('该呆滞品未填写客户，无法打印送货单；请先编辑档案补充客户');
    }

    const customer = (await this.customerDisplay.resolve([row])).get(row);
    const surfaceTypeLabel = await this.loadSurfaceTypeLabeler();
    const surface = surfaceTypeLabel(row.surfaceType);
    const surfaceColor = [surface === '无' ? '' : surface, row.color]
      .map((value) => String(value ?? '').trim())
      .filter(Boolean)
      .join('/');
    const unit = row.unit || UNIT.PIECE;
    const unitText = unitLabel(unit);
    const stockSideLabel = sideLabel(row.side);
    const productName = row.productName
      || productModelWithoutItemCode(row.productModel, row.itemNo)
      || row.itemNo
      || '';
    const partLabel = dullStockProductPartLabel(row.productPart);
    const printName = (name: string) => {
      if (!name) return '';
      const partMark = partLabel ? `（${partLabel}）` : '';
      const namedPart = partMark && !name.endsWith(partMark) ? name + partMark : name;
      return stockSideLabel ? `${namedPart}（${stockSideLabel}）` : namedPart;
    };
    const docNo = `DSO${flow.flowDate.replaceAll('-', '')}-${String(flow.id).padStart(4, '0')}`;

    return {
      docId: flow.id,
      docNo,
      deliveryNo: docNo,
      docDate: flow.flowDate,
      bizType: 'dull_stock_shipment',
      status: 1,
      remark: flow.remark ?? flow.reason ?? '',
      creatorName: flow.creatorName ?? '',
      customerId: row.customerId,
      customerName,
      customerCode: customer?.customerCode ?? '',
      customerPhone: customer?.contactPhone ?? '',
      customerAddress: customer?.deliveryAddress ?? '',
      templateCode: customer?.deliveryTemplate?.trim() ?? '',
      salesman: '',
      merchandiser: '',
      rows: [
        {
          seq: 1,
          orderProductId: 0,
          side: row.side || '',
          sideLabel: stockSideLabel,
          poNo: '',
          materialCode: row.itemNo || '',
          customerDrawingNo: '',
          productName: printName(productName),
          productRequirement: '',
          productModel: printName(row.productModel),
          itemNo: row.itemNo || '',
          specText: row.dimensionText || (row.dimensionMm ? `${row.dimensionMm}mm` : ''),
          materialThickness: row.materialThickness || '',
          color: surfaceColor,
          qty: flow.quantity,
          unit,
          unitLabel: unitText,
          qtyPcs: toPieces(flow.quantity, unit),
          productionNo: row.productionNo || '',
          orderNo: '',
          remark: flow.reason || '',
        },
      ],
      totals: [{ unit, unitLabel: unitText, qty: flow.quantity }],
      unitConsistent: true,
      unitLabel: unitText,
    };
  }

  /* ==================== 档案 ==================== */

  async create(dto: CreateDullStockDto, user: CurrentUserPayload) {
    const attrs = this.normalizeAttrs(dto);
    return this.dataSource.transaction(async (mgr) => {
      await this.inventory.lock(mgr, ['dull']);
      await this.inventory.assertWritable(mgr, 'dull', []);
      const repo = mgr.getRepository(DullStock);
      const customer = await this.customerDisplay.customerSnapshot(mgr, dto);
      const row = await repo.save(repo.create({
        ...attrs,
        customerId: customer.customerId,
        customerName: customer.customerName ?? '',
        unit: dto.unit,
        filingDate: dto.filingDate,
        openingQty: dto.openingQty,
        inboundQty: 0,
        outboundQty: 0,
        // 建档时还没有任何流水，结存即期初
        balanceQty: dto.openingQty,
        ...auditOnCreate(user),
      }));
      if (dto.openingQty) {
        await this.inventory.append(mgr, {
          ledger: 'dull', stockKey: batchInventoryKey(row.id), sourceRef: `opening:${row.id}`,
          unit: row.unit, bookDelta: dto.openingQty, physicalDelta: 0,
        });
      }
      return { id: row.id, balanceQty: row.balanceQty };
    });
  }

  /**
   * 编辑档案：属性与期初数可改，入库数/出库数不在此列（它们是流水累计值）。
   * 改了期初数要重算结存并复核不得为负。
   */
  async update(id: number, dto: UpdateDullStockDto, user: CurrentUserPayload) {
    return this.dataSource.transaction(async (mgr) => {
      await this.inventory.lock(mgr, ['dull']);
      const stockKey = batchInventoryKey(id);
      await this.inventory.assertWritable(mgr, 'dull', [stockKey]);
      const row = await this.lockRow(mgr, id);
      const flowCount = await mgr.getRepository(DullStockFlow).count({ where: { dullId: id } });

      // 单位一改，历史流水记的数含义就变了（20 套 ≠ 20 支），故有流水后锁死
      const [reference] = await mgr.query('SELECT id FROM t_stocktake_line WHERE stock_key = ? LIMIT 1', [stockKey]);
      if (dto.unit !== row.unit && (flowCount > 0 || reference)) {
        throw new BadRequestException(
          `该呆滞品已有 ${flowCount} 笔库存变动流水，单位不能再改；` +
            `如需换单位请先删除流水，或另建一条呆滞品记录`,
        );
      }

      const openingDelta = dto.openingQty - row.openingQty;
      const balanceQty = row.balanceQty + openingDelta;
      if (balanceQty < 0) {
        throw new BadRequestException(
          `期初数改为 ${dto.openingQty} 后结存为 ${balanceQty}（入库 ${row.inboundQty}、出库 ${row.outboundQty}），结存不能为负`,
        );
      }

      const customer = await this.customerDisplay.customerSnapshot(mgr, dto, row);
      await mgr.getRepository(DullStock).update(id, {
        ...this.normalizeAttrs(dto),
        customerId: customer.customerId,
        customerName: customer.customerName ?? '',
        unit: dto.unit,
        filingDate: dto.filingDate,
        openingQty: dto.openingQty,
        balanceQty,
        ...auditOnUpdate(user),
      });
      if (openingDelta) {
        await this.inventory.append(mgr, {
          ledger: 'dull', stockKey, sourceRef: `edit:${id}:${await this.inventory.now(mgr)}`,
          unit: row.unit, bookDelta: openingDelta, physicalDelta: 0,
        });
      }
      return { id, balanceQty };
    });
  }

  /**
   * 删除档案：**有库存变动流水时禁止**（照 §5.5「被业务引用后限制删除」）。
   * 直接连流水一起删会让已发生的出入库凭空消失，账对不上还查不出所以然。
   */
  async remove(id: number) {
    return this.dataSource.transaction(async (mgr) => {
    await this.inventory.lock(mgr, ['dull']);
    const stockKey = batchInventoryKey(id);
    await this.inventory.assertWritable(mgr, 'dull', [stockKey]);
    const row = await this.lockRow(mgr, id);
    const [reference] = await mgr.query('SELECT id FROM t_stocktake_line WHERE stock_key = ? LIMIT 1', [stockKey]);
    if (reference) throw new BadRequestException('该档案已被库存盘点引用，无法删除');
    const flowCount = await mgr.getRepository(DullStockFlow).count({ where: { dullId: id } });
    if (flowCount > 0) {
      throw new BadRequestException(
        `呆滞品「${row.itemNo}」已有 ${flowCount} 笔库存变动流水，不能删除；请先在展开行里删除这些流水`,
      );
    }
    await mgr.getRepository(DullStock).delete(id);
    if (row.balanceQty) {
      await this.inventory.append(mgr, {
        ledger: 'dull', stockKey, sourceRef: `delete:${id}`,
        unit: row.unit, bookDelta: -row.balanceQty, physicalDelta: 0,
      });
    }
    return { id };
    });
  }

  /* ==================== 导出 / 导入 ==================== */

  /** 导出当前筛选结果（分类流水口径与页面一致，另保留建档辅助字段） */
  async exportExcel(query: QueryDullStockDto): Promise<Buffer> {
    const all = await this.findList({ ...query, page: 1, pageSize: EXPORT_ROW_LIMIT + 1 });
    if (!all.list.length) {
      throw new BadRequestException('当前筛选条件下没有数据可导出，请调整筛选条件后重试');
    }
    if (all.list.length > EXPORT_ROW_LIMIT) {
      throw new BadRequestException(
        `当前筛选结果 ${all.total} 行，超过单次导出上限 ${EXPORT_ROW_LIMIT} 行，请缩小筛选范围后重试`,
      );
    }

    const wb = createWorkbook();
    const customer = await this.customerDisplay.formatter(all.list, true);
    const surfaceTypeLabel = await this.loadSurfaceTypeLabeler();
    const ws = wb.addWorksheet('呆滞品');
    ws.columns = [
      { header: '产品代码' },
      { header: '产品名称' },
      { header: '客户' },
      { header: '产品部件' },
      { header: '生产单号' },
      { header: '建档日期' },
      { header: '产品类型' },
      { header: '节数' },
      { header: '规格(mm)' },
      { header: '料厚' },
      { header: '表面处理' },
      { header: '颜色' },
      { header: '边别' },
      { header: '单位' },
      { header: query.flowDateFrom ? '月初数' : '期初数' },
      { header: '客户退货数量' },
      { header: '客户退货日期' },
      { header: '生产领料数量' },
      { header: '生产领料日期' },
      { header: '生产入库数量' },
      { header: '生产入库日期' },
      { header: '出货数量' },
      { header: '出货日期' },
      { header: '盘点净调整' },
      { header: query.flowDateFrom ? '月末结存' : '结存数' },
      { header: '备注' },
    ];
    for (const r of all.list as any[]) {
      ws.addRow([
        r.itemNo || '',
        r.productName || '',
        customer.label(r),
        dullStockProductPartLabel(r.productPart),
        r.productionNo || '',
        r.filingDate || '',
        formatProductTypes(r.productType || ''),
        labelOf(RAIL_SECTION_OPTIONS, r.railSection),
        r.dimensionMm || 0,
        r.materialThickness || '',
        surfaceTypeLabel(r.surfaceType),
        r.color || '',
        labelOf(SIDE_OPTIONS, r.side),
        unitLabel(r.unit),
        query.flowDateFrom ? r.periodOpeningQty || 0 : r.openingQty || 0,
        r.periodCustomerReturnQty || 0,
        r.periodCustomerReturnDates || '',
        r.periodProductionIssueQty || 0,
        r.periodProductionIssueDates || '',
        r.periodProductionInboundQty || 0,
        r.periodProductionInboundDates || '',
        r.periodShipmentQty || 0,
        r.periodShipmentDates || '',
        r.periodAdjustmentQty || 0,
        query.flowDateFrom ? r.periodClosingQty || 0 : r.balanceQty || 0,
        r.remark || '',
      ]);
    }
    styleSheet(ws, {
      centerColumns: [4, 5, 8, 9, 10, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24],
    });

    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  /**
   * 导入模板：只含**建档**字段（含期初数），不含入库数/出库数。
   * 那两个数是流水累计值，唯一写入口是「登记库存变动」（§4.6），
   * 模板给列让人填，填了也不会生效，反而误导。
   */
  async buildImportTemplate(): Promise<Buffer> {
    const wb = createWorkbook();
    const ws = wb.addWorksheet('呆滞品导入');
    ws.columns = [
      { header: '产品代码*' },
      { header: '产品名称' },
      { header: '客户' },
      { header: '产品部件' },
      { header: '生产单号' },
      { header: '产品类型' },
      { header: '节数' },
      { header: '规格(mm)' },
      { header: '料厚' },
      { header: '表面处理' },
      { header: '颜色' },
      { header: '边别' },
      { header: '单位*' },
      { header: '建档日期*' },
      { header: '期初数*' },
      { header: '备注' },
    ];
    ws.addRow([
      '53#', '45#缓冲', '海尔', '整品', 'SC2508001', '普通,自锁', '三节轨', 450, '2.00',
      '电泳', '黑色', '', '支', businessToday(), 200, '示例行，导入前请删除',
    ]);
    styleSheet(ws, { centerColumns: [4, 6, 7, 8, 9, 10, 11, 12, 13, 14] });

    addTipsSheet(wb, [
      ['一行 = 一批货', '呆滞品**刻意不设唯一键**：同产品代码同客户先后剩下的几批要各建各的档，所以导入的每一行都会**新建一条记录**，不会合并、不会覆盖。'],
      ['重复导入会怎样', '会**重复建档**。同一份文件不要导入两次；导入失败时整批回滚，可以放心改完重来。'],
      ['产品代码', '必填。'],
      ['产品名称', '选填，填写实际品名；不要填写由产品代码和类型拼成的技术型号。'],
      ['客户 / 生产单号', '均为选填的来源信息。能确认客户 Logo 或原生产单号时如实填写；无法确认时可以留空，不要为了通过校验虚构内容。'],
      ['产品部件', `选填，可填 ${DULL_STOCK_PRODUCT_PART_OPTIONS.map((o) => o.label).join(' / ')}；旧模板没有此列时按空值导入。`],
      ['产品类型', '可多选，用逗号分隔，如「普通,自锁」。'],
      ['节数', `可填 ${RAIL_SECTION_OPTIONS.map((o) => o.label).join(' / ')}，留空表示不区分。`],
      ['料厚', '选填，如 2.00、1.2×1.0×1.2；用于清单辨货和送货单打印。'],
      ['表面处理 / 颜色', '按实物填，如 电泳 / 黑色。这两项是认货的主要依据，建议填全。'],
      ['边别', '产品类型含「卡口」时填 左 / 右；不含卡口请留空。'],
      ['单位', `必填，${UNIT_OPTIONS.map((o) => o.label).join(' / ')}。本行的四个数量都按这个单位计（1 套 = 2 支），页面顶部合计会统一折成支。`],
      ['建档日期', '必填，格式 YYYY-MM-DD；表示这批货建立档案或纳入呆滞品台账的日期，不等同于后续每笔出入库日期。'],
      ['期初数', '必填，不小于 0 的整数，指这批货一开始有多少。'],
      ['库存变动', '**不能导入**：客户退货、生产领料、生产入库、出货都是流水，只能在页面上逐笔「登记库存变动」，这样每一笔进出才有日期和依据。'],
      ['导入规则', '整批校验通过才落库；任一行有问题会列出逐行原因并**整批回滚**，不会导入一半。'],
    ]);

    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  /**
   * 批量导入建档。**整批全有全无**（同一个事务）。
   *
   * 这里的全有全无与部件台账的理由不同：呆滞品每行都是新建，部分成功不会把数加错，
   * 但用户改完坏行重提整批时，成功的那些会**再建一遍**，留下一堆重复档案。
   */
  async importFromExcel(buffer: Buffer, user: CurrentUserPayload) {
    const ws = await loadFirstSheet(buffer);
    // 按表头名读取，兼容旧模板（无「产品部件」列，早期模板还使用「产品型号」列）。
    const headerColumns = new Map<string, number>();
    const header = ws.getRow(1);
    for (let column = 1; column <= header.cellCount; column += 1) {
      const name = cellString(header.getCell(column)).replace(/[*＊\s]/g, '');
      if (name) headerColumns.set(name, column);
    }
    const columnOf = (...names: string[]) => names.map((name) => headerColumns.get(name)).find(Boolean);
    const read = (row: typeof header, ...names: string[]) => {
      const column = columnOf(...names);
      return column ? cellString(row.getCell(column)) : '';
    };
    const readDate = (row: typeof header, ...names: string[]) => {
      const column = columnOf(...names);
      return column ? this.excelDateString(row.getCell(column)) : '';
    };
    if (!columnOf('建档日期')) {
      throw new BadRequestException('导入模板缺少「建档日期」列，请重新下载最新模板后填写');
    }

    const productPartByLabel = new Map(DULL_STOCK_PRODUCT_PART_OPTIONS.map((o) => [o.label, o.value]));
    const productPartValues = new Set(DULL_STOCK_PRODUCT_PART_OPTIONS.map((o) => o.value));
    const sideByLabel = new Map(SIDE_OPTIONS.map((o) => [o.label, o.value]));
    const railByLabel = new Map(RAIL_SECTION_OPTIONS.map((o) => [o.label, o.value]));
    const unitByLabel = new Map(UNIT_OPTIONS.map((o) => [o.label, o.value]));

    const errors: string[] = [];
    const parsed: Array<{ rowNo: number; dto: CreateDullStockDto }> = [];

    ws.eachRow((row, idx) => {
      if (idx === 1) return; // 表头
      const itemNo = read(row, '产品代码', '货号');
      const productName = read(row, '产品名称');
      const customerName = read(row, '客户');
      const productPartText = read(row, '产品部件');
      const productionNo = read(row, '生产单号');
      const productModel = read(row, '产品型号');
      const typeText = read(row, '产品类型');
      const railLabel = read(row, '节数');
      const dimension = read(row, '规格(mm)', '规格');
      const materialThickness = read(row, '料厚');
      const surfaceType = read(row, '表面处理');
      const color = read(row, '颜色');
      const sideLabel = read(row, '边别');
      const unitLabelText = read(row, '单位');
      const filingDate = readDate(row, '建档日期');
      const openingQty = read(row, '期初数');
      const remark = read(row, '备注');
      if (![itemNo, productName, productPartText, productionNo, productModel, customerName, typeText,
        railLabel, dimension, materialThickness, surfaceType, color, sideLabel, unitLabelText,
        filingDate, openingQty, remark].some(Boolean)) return;

      const at = `第 ${idx} 行`;
      const rowErrors: string[] = [];

      if (!itemNo) rowErrors.push('产品代码必填');
      if (!filingDate) rowErrors.push('建档日期必填');
      else if (!this.isValidDate(filingDate)) {
        rowErrors.push(`建档日期「${filingDate}」无效，格式应为 YYYY-MM-DD`);
      }

      let side = '';
      if (sideLabel) {
        const hit = sideByLabel.get(sideLabel);
        if (!hit) rowErrors.push(`边别「${sideLabel}」无效，只能是 左 / 右`);
        else side = hit;
      }

      let productPart = '';
      if (productPartText) {
        const hit = productPartByLabel.get(productPartText)
          ?? (productPartValues.has(productPartText) ? productPartText : undefined);
        if (!hit) {
          rowErrors.push(`产品部件「${productPartText}」无效，只能是 ${DULL_STOCK_PRODUCT_PART_OPTIONS.map((o) => o.label).join(' / ')}`);
        } else productPart = hit;
      }

      let railSection = '';
      if (railLabel) {
        const hit = railByLabel.get(railLabel);
        if (!hit) rowErrors.push(`节数「${railLabel}」无效，只能是 ${RAIL_SECTION_OPTIONS.map((o) => o.label).join(' / ')}`);
        else railSection = hit;
      }

      const { value: productType, invalid } = parseTypeLabels(typeText);
      if (invalid.length) rowErrors.push(`产品类型「${invalid.join('、')}」无效`);

      let dimensionMm = 0;
      if (dimension) {
        const n = Number(dimension);
        if (!Number.isInteger(n) || n < 0) rowErrors.push(`规格「${dimension}」必须是不小于 0 的整数`);
        else dimensionMm = n;
      }

      let unit = UNIT.PIECE as string;
      if (!unitLabelText) rowErrors.push('单位必填');
      else {
        const hit = unitByLabel.get(unitLabelText)
          ?? (UNIT_OPTIONS.some((o) => o.value === unitLabelText) ? unitLabelText : undefined);
        if (!hit) rowErrors.push(`单位「${unitLabelText}」无效，只能是 ${UNIT_OPTIONS.map((o) => o.label).join(' / ')}`);
        else unit = hit;
      }

      let opening = 0;
      if (!openingQty) rowErrors.push('期初数必填');
      else {
        const n = Number(openingQty);
        if (!Number.isInteger(n) || n < 0) rowErrors.push(`期初数「${openingQty}」必须是不小于 0 的整数`);
        else opening = n;
      }

      if (rowErrors.length) {
        errors.push(`${at}：${rowErrors.join('；')}`);
        return;
      }

      parsed.push({
        rowNo: idx,
        dto: {
          itemNo,
          productName: productName || undefined,
          customerName: customerName || undefined,
          productPart: productPart || undefined,
          productionNo: productionNo || undefined,
          productModel: productModel || undefined,
          productType,
          railSection,
          dimensionMm,
          materialThickness: materialThickness || undefined,
          surfaceType: surfaceType || undefined,
          color: color || undefined,
          side,
          unit,
          filingDate,
          openingQty: opening,
          remark: remark || undefined,
        } as CreateDullStockDto,
      });
    });

    if (errors.length) throw importRejected(errors, parsed.length + errors.length);
    if (!parsed.length) throw new BadRequestException('Excel 中没有可导入的数据行');

    return this.dataSource.transaction(async (mgr) => {
      await this.inventory.lock(mgr, ['dull']);
      await this.inventory.assertWritable(mgr, 'dull', []);
      const repo = mgr.getRepository(DullStock);
      let created = 0;
      for (const p of parsed) {
        try {
          const attrs = this.normalizeAttrs(p.dto);
          const row = await repo.save(
            repo.create({
              ...attrs,
              unit: p.dto.unit,
              filingDate: p.dto.filingDate,
              openingQty: p.dto.openingQty,
              inboundQty: 0,
              outboundQty: 0,
              // 建档时还没有任何流水，结存即期初
              balanceQty: p.dto.openingQty,
              ...auditOnCreate(user),
            }),
          );
          if (p.dto.openingQty) {
            await this.inventory.append(mgr, {
              ledger: 'dull', stockKey: batchInventoryKey(row.id), sourceRef: `opening:${row.id}`,
              unit: row.unit, bookDelta: p.dto.openingQty, physicalDelta: 0,
            });
          }
          created += 1;
        } catch (e: any) {
          const why = e?.response?.message ?? e?.message ?? '未知错误';
          throw importRejected([`第 ${p.rowNo} 行：${why}`], parsed.length);
        }
      }
      return { total: parsed.length, created };
    });
  }

  /* ==================== 库存变动流水（入库数/出库数的唯一写入口） ==================== */

  previewFlow(dullId: number, dto: CreateDullStockFlowDto) {
    return this.late.preview(this.dataSource.manager, 'dull', this.movements(dullId, dto));
  }

  private movements(dullId: number, dto: CreateDullStockFlowDto) {
    if (!dto.occurredAt) return [];
    return [{
      stockKey: batchInventoryKey(dullId), occurredAt: inventorySecond(dto.occurredAt),
      delta: dullStockFlowDirection(dto.flowType) * dto.quantity,
    }];
  }

  /** 登记一笔出入库：锁档案行 → 算新结存 → 判负 → 更新累计数 → 落流水 */
  async createFlow(dullId: number, dto: CreateDullStockFlowDto, user: CurrentUserPayload) {
    assertBusinessDateNotFuture(dto.flowDate, '发生日期');
    if (!dto.occurredAt) throw new BadRequestException('请填写呆滞品实物收发时间');
    if (this.isStocktakeFlow(dto.flowType)) throw new BadRequestException('盘盈盘亏请在库存盘点登记');
    const movements = this.movements(dullId, dto);
    const occurredAt = movements[0]?.occurredAt;
    const work = async (mgr: EntityManager) => {
      await this.inventory.lock(mgr, ['dull'], Boolean(occurredAt));
      const stockKey = batchInventoryKey(dullId);
      await this.inventory.assertWritable(mgr, 'dull', [stockKey]);
      const preview = this.late.authorize(await this.late.preview(mgr, 'dull', movements), dto.lateVersion, user);
      const correct = async (correction: LateCorrection, eventRef: string) => {
        const result = await this.postStocktakeAdjustment(
          mgr, user, correction.taskId, correction.delta, '迟到库存流水的盘点更正', dullId,
        );
        await this.late.record(mgr, 'dull', correction, `batch:${dullId}:${result.sourceRef}`, eventRef, user);
      };
      const operationRef = dto.requestId ? `flow-request:${dto.requestId}` : '';
      if (preview.rows.length && !operationRef) throw new BadRequestException('请刷新页面后确认补单');
      for (const correction of preview.corrections.filter((entry) => entry.delta > 0)) await correct(correction, operationRef);
      const row = await this.lockRow(mgr, dullId);
      const direction = dullStockFlowDirection(dto.flowType);
      if (!direction) throw new BadRequestException('流水类型无效');
      const delta = direction * dto.quantity;
      const next = (row.balanceQty || 0) + delta;
      if (next < 0) {
        const u = unitLabel(row.unit);
        throw new BadRequestException(
          `呆滞品「${row.itemNo}」当前结存 ${row.balanceQty} ${u}，本次出库 ${dto.quantity} ${u}，结存不足`,
        );
      }

      const isIn = direction === STOCK_DIRECTION.IN;
      await mgr.getRepository(DullStock).update(dullId, {
        inboundQty: (row.inboundQty || 0) + (isIn ? dto.quantity : 0),
        outboundQty: (row.outboundQty || 0) + (isIn ? 0 : dto.quantity),
        balanceQty: next,
        ...auditOnUpdate(user),
      });

      const flow = await mgr.getRepository(DullStockFlow).save(
        mgr.getRepository(DullStockFlow).create({
          dullId,
          direction,
          flowType: dto.flowType,
          quantity: dto.quantity,
          flowDate: dto.flowDate,
          reason: dto.reason?.trim() || dullStockFlowTypeLabel(dto.flowType),
          remark: dto.remark ?? null,
          creatorId: user.id,
          creatorName: auditDisplayName(user) || null,
        }),
      );
      await this.inventory.append(mgr, {
        ledger: 'dull', stockKey, sourceRef: `flow:${flow.id}`, unit: row.unit,
        bookDelta: delta, physicalDelta: occurredAt ? delta : 0, occurredAt, effectiveAt: occurredAt,
      });
      for (const correction of preview.corrections.filter((entry) => entry.delta < 0)) await correct(correction, operationRef);
      return { id: flow.id, dullId, balanceQty: next + preview.corrections.filter((entry) => entry.delta < 0)
        .reduce((sum, entry) => sum + entry.delta, 0) };
    };
    const { requestId, ...payload } = dto;
    return requestId
      ? this.idempotency.execute({ scope: 'dull-stock:flow', requestId, user, payload: { dullId, ...payload },
        isolation: 'READ COMMITTED', work })
      : this.dataSource.transaction('READ COMMITTED', work);
  }

  /**
   * 删除录错的流水：同事务把这笔对累计数的影响原样回滚。
   *
   * 删入库流水会让结存**减少**，若这批货已经出掉了就会算成负数——那说明删错了对象
   * （该删的是那笔出库），故一律拒绝而不是把结存压到负数。
   */
  async previewRemoveFlow(flowId: number) {
    const flow = await this.flowRepo.findOneBy({ id: flowId });
    if (!flow || this.isStocktakeFlow(flow.flowType)) throw new BadRequestException('请选择可删除的库存变动流水');
    const event = await this.flowEvent(this.dataSource.manager, flowId);
    return this.late.preview(this.dataSource.manager, 'dull', event?.occurredAt && event.physicalDelta
      ? [{ stockKey: batchInventoryKey(flow.dullId), occurredAt: event.occurredAt, delta: -event.physicalDelta }] : []);
  }

  private async flowEvent(manager: EntityManager, flowId: number) {
    const [event] = await manager.query(
      `SELECT DATE_FORMAT(occurred_at, ?) AS occurredAt, DATE_FORMAT(effective_at, ?) AS effectiveAt,
        physical_delta AS physicalDelta FROM t_inventory_event WHERE ledger = ? AND source_ref = ?`,
      [SQL_TIME_FORMAT, SQL_TIME_FORMAT, 'dull', `flow:${flowId}`],
    );
    return event as { occurredAt: string | null; effectiveAt: string; physicalDelta: number } | undefined;
  }

  async removeFlow(flowId: number, user: CurrentUserPayload, lateVersion?: string) {
    return this.dataSource.transaction(async (mgr) => {
      await this.inventory.lock(mgr, ['dull'], true);
      const flow = await mgr.getRepository(DullStockFlow).findOne({ where: { id: flowId }, lock: { mode: 'pessimistic_write' } });
      if (!flow) throw new NotFoundException('库存变动流水不存在');
      if (this.isStocktakeFlow(flow.flowType)) throw new BadRequestException('盘点调整请在原盘点单冲销');
      const stockKey = batchInventoryKey(flow.dullId);
      await this.inventory.assertWritable(mgr, 'dull', [stockKey]);
      const event = await this.flowEvent(mgr, flowId);
      const movements = event?.occurredAt && event.physicalDelta
        ? [{ stockKey, occurredAt: event.occurredAt, delta: -event.physicalDelta }] : [];
      const preview = this.late.authorize(await this.late.preview(mgr, 'dull', movements), lateVersion, user);
      const correct = async (correction: LateCorrection) => {
        const result = await this.postStocktakeAdjustment(
          mgr, user, correction.taskId, correction.delta, '更正呆滞品流水的盘点净差', flow.dullId,
        );
        await this.late.record(mgr, 'dull', correction, `batch:${flow.dullId}:${result.sourceRef}`, `delete-flow:${flowId}`, user);
      };
      for (const correction of preview.corrections.filter((entry) => entry.delta > 0)) await correct(correction);
      const row = await this.lockRow(mgr, flow.dullId);

      // 回滚 = 反向应用这笔流水
      const next = (row.balanceQty || 0) - flow.direction * flow.quantity;
      if (next < 0) {
        const u = unitLabel(row.unit);
        throw new BadRequestException(
          `删除这笔入库 ${flow.quantity} ${u} 后结存为 ${next} ${u}，结存不能为负；` +
            `请先删除其后的出库流水，或改删那笔出库记录`,
        );
      }

      const isIn = flow.direction === STOCK_DIRECTION.IN;
      await mgr.getRepository(DullStock).update(row.id, {
        inboundQty: (row.inboundQty || 0) - (isIn ? flow.quantity : 0),
        outboundQty: (row.outboundQty || 0) - (isIn ? 0 : flow.quantity),
        balanceQty: next,
        ...auditOnUpdate(user),
      });
      await mgr.getRepository(DullStockFlow).delete(flowId);
      await this.inventory.append(mgr, {
        ledger: 'dull', stockKey, sourceRef: `delete-flow:${flowId}`, unit: row.unit,
        bookDelta: -flow.direction * flow.quantity, physicalDelta: -(event?.physicalDelta || 0),
        occurredAt: event?.occurredAt, effectiveAt: event?.effectiveAt,
      });
      const deductions = preview.corrections.filter((entry) => entry.delta < 0);
      for (const correction of deductions) await correct(correction);
      return { id: flowId, dullId: row.id, balanceQty: next + deductions.reduce((sum, entry) => sum + entry.delta, 0) };
    });
  }

  private isStocktakeFlow(type: string) {
    return type === DULL_STOCK_FLOW_TYPE.STOCKTAKE_GAIN || type === DULL_STOCK_FLOW_TYPE.STOCKTAKE_LOSS;
  }

  async postStocktakeAdjustment(
    mgr: EntityManager, user: CurrentUserPayload, stocktakeId: number, delta: number, reason: string,
    dullId: number | null, found?: { itemNo: string; productName: string; side?: string; dimensionMm?: number },
  ) {
    await this.inventory.lock(mgr, ['dull']);
    const date = businessToday();
    if (dullId === null && found) {
      await this.inventory.assertWritable(mgr, 'dull', [], stocktakeId);
      const repo = mgr.getRepository(DullStock);
      const batch = await repo.save(repo.create({
        itemNo: found.itemNo, productName: found.productName, side: found.side ?? '',
        dimensionMm: found.dimensionMm ?? 0, filingDate: date, unit: 'piece',
        openingQty: 0, inboundQty: 0, outboundQty: 0, balanceQty: 0,
        remark: `库存盘点 #${stocktakeId}`, ...auditOnCreate(user),
      }));
      dullId = batch.id;
    }
    if (dullId === null) throw new BadRequestException('缺少呆滞品批次');
    const stockKey = batchInventoryKey(dullId);
    await this.inventory.assertWritable(mgr, 'dull', [stockKey], stocktakeId);
    const row = await this.lockRow(mgr, dullId);
    const balanceQty = row.balanceQty + delta;
    if (balanceQty < 0) throw new BadRequestException(`呆滞品「${row.itemNo}」结存不足`);
    await mgr.getRepository(DullStock).update(dullId, { balanceQty, ...auditOnUpdate(user) });
    const repo = mgr.getRepository(DullStockFlow);
    const flow = await repo.save(repo.create({
      dullId, direction: Math.sign(delta), quantity: Math.abs(delta), flowDate: date, reason,
      flowType: delta > 0 ? DULL_STOCK_FLOW_TYPE.STOCKTAKE_GAIN : DULL_STOCK_FLOW_TYPE.STOCKTAKE_LOSS,
      creatorId: user.id, creatorName: auditDisplayName(user) || null,
    }));
    const sourceRef = `flow:${flow.id}`;
    await this.inventory.append(mgr, {
      ledger: 'dull', stockKey, sourceRef, unit: row.unit, bookDelta: delta, physicalDelta: 0,
    });
    return { sourceRef, dullId };
  }

  /* ==================== 内部 ==================== */

  private async loadSurfaceTypeLabeler() {
    const labelOfSurface = dictLabeler(await loadDictLabels(this.dataSource, ['surface_type']));
    return (value: string | null | undefined) => {
      const label = labelOfSurface('surface_type', value?.trim()).trim();
      return label.toLowerCase() === 'galvanized steel' ? '镀锌钢' : label;
    };
  }

  /** Excel 日期格可能是 Date 或文本，统一转成不含时区含义的 YYYY-MM-DD。 */
  private excelDateString(cell: import('exceljs').Cell): string {
    if (cell.value instanceof Date) {
      return businessDate(cell.value);
    }
    return cellString(cell);
  }

  private isValidDate(value: string): boolean {
    const hit = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!hit) return false;
    const year = Number(hit[1]);
    const month = Number(hit[2]);
    const day = Number(hit[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year
      && date.getUTCMonth() === month - 1
      && date.getUTCDate() === day;
  }

  /**
   * 属性归一：未填的一律落空串 / 0（列均为 NOT NULL DEFAULT ''）。
   * 产品类型组合串必须经共享包规范化，否则「普通,自锁」与「自锁,普通」
   * 在筛选与型号拼接时表现不一致；型号未填则按「货号+类型组合」自动拼。
   */
  private normalizeAttrs(dto: CreateDullStockDto) {
    const itemNo = (dto.itemNo ?? '').trim();
    const productType = normalizeProductTypes(dto.productType ?? '');
    const dimensionMm = Number(dto.dimensionMm) || 0;

    // 客户 / 生产单号只是可选的历史来源信息。部分呆滞品无法确认客户或原生产单号，
    // 两者允许同时为空，禁止为了通过校验逼用户虚构来源。
    const customerName = (dto.customerName ?? '').trim();
    const productionNo = (dto.productionNo ?? '').trim();

    return {
      itemNo,
      productName: (dto.productName ?? '').trim(),
      customerName,
      productPart: (dto.productPart ?? '').trim(),
      productionNo,
      productModel: (dto.productModel ?? '').trim() || formatProductModel(itemNo, productType),
      productType,
      railSection: (dto.railSection ?? '').trim(),
      dimensionMm,
      dimensionText: (dto.dimensionText ?? '').trim() || (dimensionMm ? `${dimensionMm}mm` : ''),
      materialThickness: (dto.materialThickness ?? '').trim(),
      surfaceType: (dto.surfaceType ?? '').trim(),
      color: (dto.color ?? '').trim(),
      side: (dto.side ?? '').trim(),
      remark: dto.remark?.trim() || null,
    };
  }

  /** 取档案行并加行锁（改数路径统一走它，防并发累加丢失） */
  private async lockRow(mgr: EntityManager, id: number): Promise<DullStock> {
    const row = await mgr
      .getRepository(DullStock)
      .createQueryBuilder('d')
      .setLock('pessimistic_write')
      .where('d.id = :id', { id })
      .getOne();
    if (!row) throw new NotFoundException('呆滞品记录不存在');
    return row;
  }

  private async mustGet(id: number): Promise<DullStock> {
    const row = await this.repo.findOne({ where: { id } });
    if (!row) throw new NotFoundException('呆滞品记录不存在');
    return row;
  }
}
