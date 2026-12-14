import { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { assertOrderProductVisible, orderOwnerId } from '../../common/utils/order-read-scope.util';
import { CustomerDisplayService, orderCustomerCodeSql } from '../../common/services/customer-display.service';
import { orderManagementKeywordColumns } from './order-management-filter.util';
import { UNLINKED_CUSTOMER_CODE } from '@hb-oms/shared';
import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import * as ExcelJS from 'exceljs';
import {
  type LedgerSortField,
  DIMENSION_UNIT,
  EXPORT_ROW_LIMIT,
  FINISHED_DOC_STATUS,
  LEDGER_QUANTITY_HEADERS,
  ORDER_STATUS,
  formatDimension,
  formatDimensionView,
  formatProductModel,
  formatProductTypes,
  hasSocket,
  ledgerOrderUnitLabel,
  needsOutsource,
  partGroupLabel,
  partGroupSideQtyRows,
  productLevelModel,
  railSectionLabel,
  UNIT_OPTIONS,
  sanitizeItemCode,
} from '@hb-oms/shared';
import { ExportLedgerDto, QueryLedgerDto } from './dto/ledger.dto';
import { QueryOrderDto } from './dto/order.dto';
// 单据族 SQL 与参数是台账与订单自动完结共用的欠数口径，唯一事实源在 order-owed.util
import {
  INBOUND_FAMILY_PARAMS,
  INBOUND_FAMILY_SQL,
  OUTBOUND_FAMILY_PARAMS,
  OUTBOUND_FAMILY_SQL,
} from './order-owed.util';
import { SystemConfigService } from '../system-config/system-config.service';
import type { BusinessCleanupLedgerScope } from '../system-config/business-cleanup.service';
import { dictLabeler, loadDictLabels } from '../../common/utils/dict-label.util';
import { businessDate, businessToday } from '../../common/utils/date-range.util';
import { createWorkbook } from '../../common/utils/excel.util';
import { exportProductSide, exportRecordSide } from '../../common/utils/reconciliation-export.util';
import { styleLedgerExportSheet } from './order-ledger-export.style';

/**
 * ===== 订单跟踪台账：本系统的核心产出（设计文档 §5.1）=====
 *
 * 按**订单产品行**一行，围绕订单逐行呈现四个数：
 *   订单数 / 完成数 / 库存数 / 双欠数（成品欠数、发货欠数）
 *
 * **全部实时聚合，不落任何冗余列**（§4.2）——冗余列一旦与单据不同步就是对账灾难，
 * 这里宁可每次算。红字单方向与原单相反，聚合时按 `direction × quantity` 求和即自然抵扣。
 *
 * ⚠️ 与入库闸门的口径差异（**故意不同，勿"统一"**）：
 *   - 台账「完成数」**包含期初**（opening_balance）——期初是上线前已完成的存量，
 *     业务上确实"已完成"，不计进去台账就对不上手工账；
 *   - 闸门「已入库量」**排除期初**（assembly-quota.util.ts）——期初没有装配过程，
 *     计进去会让该产品额度永久为负、挡死后续正常入库。
 *   两者服务于不同问题，各自正确。
 */

/**
 * 单次导出行数上限。超过就拒绝——静默截断出去的表用户不会知道少了行，
 * 拿去对账比不给更糟。
 *
 * 取自共享包：前端导出前要拿同一个数做预检，两端各写一份迟早漂移
 * （本文件原先自带一份 5000 的副本，2026-08-12 收敛）。
 */
const EXPORT_MAX_ROWS = EXPORT_ROW_LIMIT;
type LedgerRows = Awaited<ReturnType<OrderLedgerService['findLedger']>>;
type ReadScopedLedger = (read: (scope: BusinessCleanupLedgerScope) => Promise<LedgerRows>) => Promise<LedgerRows>;

/** 总计划复用台账聚合，关键字与 PO# 使用订单管理的口径。 */
type LedgerReadQuery = QueryLedgerDto & { orderManagement?: Pick<QueryOrderDto, 'keyword' | 'poNo'> };

/**
 * 取台账行下各部件组的某个字段，去重后按组序用「/」并列。
 *
 * 生产图号、版本和料厚等组级字段在产品行上可能有多个值，汇总到主行时并列展示。
 * 按组序（sort/id 正序，见 attachPartGroups 的 ORDER BY）而非台账排序，
 * 保证得到「外轨/中轨/内轨」这种与订单表单一致的顺序。
 *
 * 导出供产品汇总（product-summary.service）拼「料厚签名」复用，禁止复制第二份；
 * 泛型化是因为那边 Tab2 的组数组只有 groupType/materialThickness 两个字段。
 */
export function joinGroupField<G>(
  row: { partGroups: G[] },
  pick: (g: G) => string | null,
): string {
  const seen: string[] = [];
  row.partGroups.forEach((g) => {
    const v = (pick(g) ?? '').trim();
    if (v && !seen.includes(v)) seen.push(v);
  });
  return seen.join('/');
}

/**
 * 台账展开行：部件组明细。
 * 四数在产品级（主行），组级只剩「工艺属性 + 外发回厂进度」——外发仍锚部件组，
 * 这正是展开行存在的意义。
 */
export interface LedgerPartGroup {
  orderPartGroupId: number;
  groupType: string | null;
  productModel: string | null;
  /** 生产图号（组级，内部技术图纸号） */
  drawingNo: string | null;
  drawingVersion: string | null;
  materialThickness: string | null;
  /** 组支数（组间是互补部件，各组默认都等于产品支数，非数量拆分） */
  qtyPcs: number;
  /** 该组外发已回货数量（支） */
  returnedQty: number;
  /** 该组外发欠数 = 组支数 − 已回货；不需要表面处理时为 null（不适用） */
  outsourceOwed: number | null;
  /** 卡口外轨、内轨按左右展示进度；中轨及非卡口部件组为一条通用进度。 */
  sideProgress: LedgerPartSideProgress[];
}

export interface LedgerPartSideProgress {
  side: string;
  qtyPcs: number;
  returnedQty: number;
  /** 历史未分边流水无法归到左/右，欠数显示待核而非猜测。 */
  outsourceOwed: number | null;
  legacyUnassigned?: boolean;
}

export interface LedgerRow {
  orderProductId: number;
  orderId: number;
  /** 下单日期 */
  orderDate: string | null;
  salesman: string | null;
  merchandiser: string | null;
  customerName: string | null;
  /** 生产单号：业务侧编号，如 HRE5409-4 */
  productionNo: string | null;
  /** 系统订单号：与订单管理列表一致，如 ORD260930-0020 */
  orderNo: string | null;
  /** 客户采购单号（订单级） */
  poNo: string | null;
  materialCode: string | null;
  itemNo: string | null;
  /** 客户来图图号（产品级） */
  customerDrawingNo: string | null;
  /** 订单录入的产品名称原文；手工台账「产品名称」直接取本字段 */
  productName: string | null;
  /** 产品型号：整品行 = 货号 + 类型中文组合 + 「滑轨」；分体行后缀由组构成推导（外中轨/内轨…） */
  productModel: string | null;
  productType: string | null;
  /** 产品自身边别：left/right 为单边 SKU，空串为左右成对。 */
  productSide: string;
  railSection: string | null;
  /** 分体出货：0整品 1分体（该行按部件组构成分体包装出货，不组装成整品） */
  isSplit: number;
  dimensionMm: number | null;
  dimensionText: string | null;
  /** 订单数量与单位（原始录入口径，展示用） */
  orderQty: number;
  unit: string | null;
  surfaceType: string | null;
  color: string | null;
  /** 该产品各装配批次的车间（去重）；车间已下沉批次级，多批可分在不同车间 */
  assemblyWorkshops: string[];
  /** 部件组明细（展开行）：工艺属性 + 各组外发回厂进度 */
  partGroups: LedgerPartGroup[];
  /** 按部件组顺序去重并列的料厚。 */
  materialThickness: string;
  deliveryDate: string | null;
  isExport: number;
  exportCountry: string | null;
  socket: boolean;
  /** ===== 四数 ===== */
  /** 订单数（支，组支数口径） */
  qtyPcs: number;
  /** 完成数：Σ已确认入库（含期初）− Σ对应红字 */
  inQty: number;
  /** 出库数：Σ已确认销售出库 − Σ对应红字 */
  outQty: number;
  /** 库存数：该组当前结存合计 */
  stockQty: number;
  /**
   * 成品欠数 = 订单数 − 完成数，可为负（超产）。
   * 展示名 2026-08-11 由「生产欠数」改为「成品欠数」——欠的是成品，与「发货欠数」成对；
   * 字段名按 CLAUDE.md 的命名稳定性约定**保持 `productionOwed` 不变**（只改展示名）。
   */
  productionOwed: number;
  /** 发货欠数 = 订单数 − 出库数，可为负（超发）；手工表「成品结存」即此口径 */
  deliveryOwed: number;
  /** 外发已回货数量（该产品下各部件组之和） */
  returnedQty: number;
  /**
   * 外发欠数 = **应外发量 − 已回货量**，即"还有多少支零件在加工厂没回来"。
   *
   * ⚠️ 应外发量是 **Σ部件组支数**，不是产品订单数——外发锚部件组，一个三节轨产品
   * 20 支会拆成 外轨/中轨/内轨 三组各 20 支，实际要送出去 60 支零件。拿产品订单数
   * 去减各组回货合计（20 − 60）只会得到 −40 这种没有意义的负数。
   *
   * 不需要表面处理的产品（`surface_type = none`）为 **null**——它压根不走外发，
   * 显示 0 会和"已全部回厂"混淆，界面与导出一律留空。
   */
  outsourceOwed: number | null;
  /** 装配完成量（actual_date 非空的批次合计）；分体行同样要装配，一律出数字 */
  assembledQty: number;
  /** 最近一次已完成装配批次的实际完成日 */
  lastAssemblyCompletedDate: string | null;
  /** 装配未完成量 = 订单数 − 装配完成量，可为负（超装配） */
  assemblyPendingQty: number;
  /** 最早未完成装配批次的计划完成日 */
  nextAssemblyPlanDate: string | null;
  /** 最近一次已确认销售出库的单据日期（红字冲销本身不作为出货时间） */
  lastOutboundDate: string | null;
  /** 最近一次已确认入库方向单据日期（含期初；红字冲销本身不作为入库时间） */
  lastInboundDate: string | null;
  /** 是否逾期：交期已过且仍欠发货 */
  overdue: boolean;
}

/** SQL 表达式只来自服务端白名单；NULL 始终置后，产品行 ID 保证分页稳定。 */
const LEDGER_SORT_SQL: Record<LedgerSortField, string> = {
  orderDate: 'o.order_date',
  deliveryDate: 'p.delivery_date',
  customerName: 'o.customer_name',
  productionNo: "COALESCE(NULLIF(o.production_no, ''), o.order_no)",
  itemNo: "NULLIF(p.item_no, '')",
  productName: "NULLIF(p.product_name, '')",
  materialCode: "NULLIF(p.material_code, '')",
  dimensionMm: 'p.dimension_mm',
  orderQty: 'p.order_qty',
  returnedQty: 'IFNULL(ret.return_qty, 0)',
  assembledQty: 'IFNULL(asm.done_qty, 0)',
  qtyPcs: 'p.qty_pcs',
  inQty: 'IFNULL(fin.in_qty, 0)',
  productionOwed: '(p.qty_pcs - IFNULL(fin.in_qty, 0))',
  outQty: 'IFNULL(fin.out_qty, 0)',
  deliveryOwed: '(p.qty_pcs - IFNULL(fin.out_qty, 0))',
  stockQty: 'IFNULL(bal.qty, 0)',
};

@Injectable()
export class OrderLedgerService {
  constructor(
    private readonly customerDisplay: CustomerDisplayService,
    private readonly dataSource: DataSource,
    // 导出文件由服务端生成，前端的字段显隐管不到，故导出列要自己读一次开关
    private readonly systemConfig: SystemConfigService,
  ) {}

  async findLedger(
    query: LedgerReadQuery, user: CurrentUserPayload, owner = orderOwnerId(user), scope?: BusinessCleanupLedgerScope,
  ) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const manager = scope?.manager ?? this.dataSource.manager;

    const where: string[] = ['o.status <> ?'];
    const params: Array<string | number | number[]> = [ORDER_STATUS.CANCELLED];
    if (owner !== null) {
      where.push('o.creator_id = ?');
      params.push(owner);
    }
    if (scope) {
      where.push('p.order_id IN (?)');
      params.push(scope.orderIds);
    }

    if (query.orderProductId) {
      where.push('p.id = ?');
      params.push(query.orderProductId);
    }
    const management = query.orderManagement;
    if (management?.keyword) {
      const { order, product } = orderManagementKeywordColumns('p');
      const columns = [...order, ...product];
      where.push(`(${columns.map((column) => `${column} LIKE ?`).join(' OR ')})`);
      params.push(...columns.map(() => `%${management.keyword}%`));
    } else if (query.keyword) {
      // 生产图号在部件组上（展开行才显示），但要能搜到——故用 EXISTS 下钻匹配
      where.push(`(o.order_no LIKE ? OR o.customer_name LIKE ? OR o.production_no LIKE ? OR ${orderCustomerCodeSql()} LIKE ?
                   OR p.item_no LIKE ? OR p.product_name LIKE ? OR p.material_code LIKE ?
                   OR EXISTS (SELECT 1 FROM t_order_part_group g2
                               WHERE g2.order_product_id = p.id
                                 AND (g2.product_model LIKE ? OR g2.drawing_no LIKE ?)))`);
      const kw = `%${query.keyword}%`;
      params.push(kw, kw, kw, kw, kw, kw, kw, kw, kw);
    }
    if (management?.poNo) {
      where.push('o.po_no = ?');
      params.push(management.poNo);
    }
    if (query.customerCode) {
      where.push(`BINARY ${orderCustomerCodeSql()} = BINARY ?`);
      params.push(query.customerCode);
    } else if (query.customerName) {
      where.push('o.customer_name = ?');
      params.push(query.customerName);
    }
    if (query.salesman) {
      where.push('o.salesman = ?');
      params.push(query.salesman);
    }
    if (query.merchandiser) {
      where.push('o.merchandiser = ?');
      params.push(query.merchandiser);
    }
    if (query.deliveryFrom) {
      where.push('p.delivery_date >= ?');
      params.push(query.deliveryFrom);
    }
    if (query.deliveryTo) {
      where.push('p.delivery_date <= ?');
      params.push(query.deliveryTo);
    }
    if (query.orderDateFrom) {
      where.push('o.order_date >= ?');
      params.push(query.orderDateFrom);
    }
    if (query.orderDateTo) {
      where.push('o.order_date <= ?');
      params.push(query.orderDateTo);
    }
    if (query.surfaceType) {
      where.push('p.surface_type = ?');
      params.push(query.surfaceType);
    }
    if (query.assemblyWorkshop) {
      // 车间已下沉批次级（订单环节不再安排装配车间），按批次实际车间匹配
      where.push(`EXISTS (SELECT 1 FROM t_assembly_batch b
                           WHERE b.order_product_id = p.id AND b.workshop = ?)`);
      params.push(query.assemblyWorkshop);
    }
    if (query.isExport != null) {
      where.push('p.is_export = ?');
      params.push(query.isExport);
    }
    if (query.orderStatus != null) {
      where.push('o.status = ?');
      params.push(query.orderStatus);
    }
    // 产品类型多选组合按**包含匹配**：组合串是字典序逗号拼接，单值命中即入选
    if (query.productType) {
      where.push('FIND_IN_SET(?, p.product_type)');
      params.push(query.productType);
    }
    if (query.railSection) {
      where.push('p.rail_section = ?');
      params.push(query.railSection);
    }
    if (query.customerDrawingNo) {
      where.push('p.customer_drawing_no LIKE ?');
      params.push(`%${query.customerDrawingNo}%`);
    }
    if (query.drawingNo) {
      where.push(`EXISTS (SELECT 1 FROM t_order_part_group g3
                           WHERE g3.order_product_id = p.id AND g3.drawing_no LIKE ?)`);
      params.push(`%${query.drawingNo}%`);
    }

    // 聚合派生表放在 JOIN 里，筛选条件才能引用其列。
    // 主行粒度＝**订单产品行**：成品出入库与装配都锚产品行，四数自然在产品级；
    // 部件组沦为展开明细（图号/版本/料厚/外发回货），另行按需查询。
    const fromSql = `
        FROM t_order_product p
        JOIN t_order o ON o.id = p.order_id
        LEFT JOIN (
              SELECT fi.order_product_id AS pid,
                     SUM(CASE WHEN ${INBOUND_FAMILY_SQL}  THEN fd.direction * fi.quantity ELSE 0 END) AS in_qty,
                     MAX(CASE WHEN ${INBOUND_FAMILY_SQL} AND fd.direction > 0
                              THEN fd.doc_date END) AS last_in_date,
                     SUM(CASE WHEN ${OUTBOUND_FAMILY_SQL} THEN -fd.direction * fi.quantity ELSE 0 END) AS out_qty,
                     MAX(CASE WHEN ${OUTBOUND_FAMILY_SQL} AND fd.direction < 0
                              THEN fd.doc_date END) AS last_out_date
                FROM t_finished_item fi
                JOIN t_finished_doc  fd ON fd.id = fi.doc_id
                LEFT JOIN t_finished_doc fo ON fo.id = fd.origin_doc_id
               WHERE fd.status = ? AND fi.order_product_id > 0
               GROUP BY fi.order_product_id
             ) fin ON fin.pid = p.id
        LEFT JOIN (
              SELECT order_product_id AS pid, SUM(quantity) AS qty
                FROM t_finished_balance
               WHERE order_product_id > 0
               GROUP BY order_product_id
             ) bal ON bal.pid = p.id
        LEFT JOIN (
              -- 外发仍锚**部件组**（部件分开送去表面处理），故按产品行下的组求和
              SELECT g.order_product_id AS pid, SUM(op.return_qty) AS return_qty
                FROM t_outsource_part op
                JOIN t_order_part_group g ON g.id = op.order_part_group_id
               GROUP BY g.order_product_id
             ) ret ON ret.pid = p.id
        LEFT JOIN (
              SELECT order_product_id AS pid,
                     SUM(CASE WHEN actual_date IS NOT NULL THEN qty ELSE 0 END) AS done_qty,
                     MAX(CASE WHEN actual_date IS NOT NULL THEN actual_date END) AS last_completed_date,
                     MIN(CASE WHEN actual_date IS NULL THEN plan_date END)      AS next_plan_date,
                     -- 装配车间已下沉批次级，一个产品多批可分在不同车间，聚合成去重列表展示
                     GROUP_CONCAT(DISTINCT NULLIF(workshop, '') ORDER BY workshop SEPARATOR ',') AS workshops
                FROM t_assembly_batch
               GROUP BY order_product_id
             ) asm ON asm.pid = p.id
       WHERE ${where.join(' AND ')}`;

    // 派生表参数在 WHERE 参数之前（SQL 里 JOIN 先于 WHERE 出现）。
    // 外发已无单据与状态可言（只剩回厂流水），故不再需要排除作废单的参数。
    const joinParams: Array<string | number> = [
      ...INBOUND_FAMILY_PARAMS,
      ...INBOUND_FAMILY_PARAMS,
      ...OUTBOUND_FAMILY_PARAMS,
      ...OUTBOUND_FAMILY_PARAMS,
      FINISHED_DOC_STATUS.CONFIRMED,
    ];

    // 欠数、逾期、是否有成品进出：依赖派生表聚合结果，统一叠加到外层条件。
    const having: string[] = [];
    if (query.onlyOwed) {
      having.push(
        '(p.qty_pcs - IFNULL(fin.in_qty, 0) > 0 OR p.qty_pcs - IFNULL(fin.out_qty, 0) > 0)',
      );
    }
    if (query.onlyOverdue) {
      having.push('(p.delivery_date IS NOT NULL AND p.delivery_date < CURDATE() AND p.qty_pcs - IFNULL(fin.out_qty, 0) > 0)');
    }
    if (query.hasFinishedInbound) {
      having.push('IFNULL(fin.in_qty, 0) <> 0');
    }
    if (query.hasFinishedOutbound) {
      having.push('IFNULL(fin.out_qty, 0) <> 0');
    }
    const havingSql = having.length ? ` AND ${having.join(' AND ')}` : '';

    const allParams = [...joinParams, ...params];

    const countRows: Array<{ cnt: number | string }> = await manager.query(
      `SELECT COUNT(*) AS cnt ${fromSql}${havingSql}`,
      allParams,
    );
    const total = Number(countRows?.[0]?.cnt ?? 0);

    let sortExpression = query.sortBy && Object.prototype.hasOwnProperty.call(LEDGER_SORT_SQL, query.sortBy)
      ? LEDGER_SORT_SQL[query.sortBy] : LEDGER_SORT_SQL.orderDate;
    if (query.sortBy === 'customerName' && await this.customerDisplay.hidden()) {
      sortExpression = `COALESCE(${orderCustomerCodeSql()}, IF(TRIM(o.customer_name) = '', '', '${UNLINKED_CUSTOMER_CODE}'))`;
    }
    const sortDirection = query.sortOrder === 'asc' ? 'ASC' : 'DESC';

    const rows: any[] = await manager.query(
      `SELECT p.id AS orderProductId, p.order_id AS orderId, p.qty_pcs AS qtyPcs,
              o.order_no AS orderNo, o.order_date AS orderDate, o.customer_name AS customerName,
              o.salesman AS salesman, o.merchandiser AS merchandiser,
              o.production_no AS productionNo, o.po_no AS poNo,
              p.material_code AS materialCode, p.item_no AS itemNo,
              p.product_name AS productName, p.customer_drawing_no AS customerDrawingNo,
              p.product_type AS productType, p.product_side AS productSide,
              p.rail_section AS railSection, p.is_split AS isSplit,
              p.dimension_raw AS dimensionRaw, p.dimension_unit AS dimensionUnit,
              p.dimension_mm AS dimensionMm, p.order_qty AS orderQty, p.unit AS unit,
              p.surface_type AS surfaceType, p.color AS color,
              asm.workshops AS workshops, p.delivery_date AS deliveryDate,
              p.is_export AS isExport, p.export_country AS exportCountry,
              IFNULL(fin.in_qty, 0)     AS inQty,
              IFNULL(fin.out_qty, 0)    AS outQty,
              IFNULL(bal.qty, 0)        AS stockQty,
              IFNULL(ret.return_qty, 0) AS returnedQty,
              IFNULL(asm.done_qty, 0)   AS assembledQty,
              asm.last_completed_date   AS lastAssemblyCompletedDate,
              asm.next_plan_date        AS nextAssemblyPlanDate,
              fin.last_in_date          AS lastInboundDate,
              fin.last_out_date         AS lastOutboundDate
       ${fromSql}${havingSql}
       ORDER BY (${sortExpression} IS NULL), ${sortExpression} ${sortDirection}, p.id DESC
       LIMIT ? OFFSET ?`,
      [...allParams, pageSize, (page - 1) * pageSize],
    );

    const today = businessToday();
    const list: LedgerRow[] = rows.map((r) => {
      const qtyPcs = Number(r.qtyPcs) || 0;
      const inQty = Number(r.inQty) || 0;
      const outQty = Number(r.outQty) || 0;
      const assembledQty = Number(r.assembledQty) || 0;
      const deliveryDate = this.dateText(r.deliveryDate);
      const deliveryOwed = qtyPcs - outQty;
      return {
        orderProductId: Number(r.orderProductId),
        orderId: Number(r.orderId),
        orderDate: this.dateText(r.orderDate),
        salesman: r.salesman ?? null,
        merchandiser: r.merchandiser ?? null,
        customerName: r.customerName ?? null,
        productionNo: r.productionNo ?? null,
        orderNo: r.orderNo ?? null,
        poNo: r.poNo ?? null,
        materialCode: r.materialCode ?? null,
        itemNo: r.itemNo ?? null,
        customerDrawingNo: r.customerDrawingNo ?? null,
        productName: r.productName ?? null,
        // 产品级型号：整品行 = 货号 + 类型中文组合 + 「滑轨」；
        // 分体行后缀由组构成推导，组数据在 attachPartGroups 里才有，先给整品拼法、随后覆盖
        productModel: formatProductModel(r.itemNo ?? '', r.productType ?? ''),
        productType: r.productType ?? null,
        productSide: r.productSide ?? '',
        railSection: r.railSection ?? null,
        isSplit: Number(r.isSplit) || 0,
        dimensionMm: r.dimensionMm == null ? null : Number(r.dimensionMm),
        dimensionText: formatDimension(r.dimensionRaw, r.dimensionUnit, r.dimensionMm) || null,
        orderQty: Number(r.orderQty) || 0,
        unit: r.unit ?? null,
        surfaceType: r.surfaceType ?? null,
        color: r.color ?? null,
        assemblyWorkshops: this.splitList(r.workshops),
        // 部件组明细随主行一起返回（组数有限，一次查完免得每展开一行再打一次接口）
        partGroups: [] as LedgerPartGroup[],
        materialThickness: '',
        deliveryDate,
        isExport: Number(r.isExport) || 0,
        exportCountry: r.exportCountry ?? null,
        socket: hasSocket(r.productType),
        qtyPcs,
        inQty,
        outQty,
        stockQty: Number(r.stockQty) || 0,
        productionOwed: qtyPcs - inQty,
        deliveryOwed,
        returnedQty: Number(r.returnedQty) || 0,
        // 应外发量要按部件组累加，故留到 attachPartGroups 里填
        outsourceOwed: null,
        assembledQty,
        lastAssemblyCompletedDate: this.dateText(r.lastAssemblyCompletedDate),
        assemblyPendingQty: qtyPcs - assembledQty,
        nextAssemblyPlanDate: this.dateText(r.nextAssemblyPlanDate),
        lastInboundDate: this.dateText(r.lastInboundDate),
        lastOutboundDate: this.dateText(r.lastOutboundDate),
        overdue: !!deliveryDate && deliveryDate < today && deliveryOwed > 0,
      };
    });

    // 部件组明细：只查当前页这些产品行的组，一次查完（一页 20 行 × 三组＝60 行，很轻）
    await this.attachPartGroups(list, manager);

    // 汇总卡：当前筛选结果的整体口径（不受分页影响，故单独聚合）
    const sumRows: any[] = await manager.query(
      // 注意：rows 是 MySQL 8 保留字（窗口函数），列别名必须避开
      `SELECT COUNT(*) AS rowCnt,
              SUM(p.qty_pcs) AS totalQty,
              SUM(IFNULL(fin.in_qty, 0)) AS totalIn,
              SUM(IFNULL(fin.out_qty, 0)) AS totalOut,
              SUM(IFNULL(bal.qty, 0)) AS totalStock
       ${fromSql}${havingSql}`,
      allParams,
    );
    const s = sumRows?.[0] ?? {};
    const totalQty = Number(s.totalQty) || 0;
    const totalIn = Number(s.totalIn) || 0;
    const totalOut = Number(s.totalOut) || 0;

    return {
      list,
      total,
      page,
      pageSize,
      summary: {
        rows: Number(s.rowCnt) || 0,
        totalQty,
        totalIn,
        totalOut,
        totalStock: Number(s.totalStock) || 0,
        totalProductionOwed: totalQty - totalIn,
        totalDeliveryOwed: totalQty - totalOut,
      },
    };
  }

  /**
   * 给台账主行挂上部件组明细（展开行用）。
   *
   * 随列表一起返回而不是另开接口：组数有限（一个产品最多 5 组），一页 20 行也就
   * 60~100 行，一次 IN 查询就够；每展开一行打一次接口反而更慢、还要在前端做缓存。
   * 组级唯一还需实时聚合的只有**外发已回货**（外发仍锚部件组）。
   */
  private async attachPartGroups(list: LedgerRow[], manager: EntityManager) {
    const productIds = [...new Set(list.map((r) => r.orderProductId))].filter((v) => v > 0);
    if (!productIds.length) return;

    const rows: any[] = await manager.query(
      `SELECT g.id AS groupId, g.order_product_id AS pid, g.group_type AS groupType,
              g.product_model AS productModel, g.drawing_no AS drawingNo,
              g.drawing_version AS drawingVersion, g.material_thickness AS materialThickness,
              g.qty_pcs AS qtyPcs,
              IFNULL(ret.return_qty, 0) AS returnedQty
         FROM t_order_part_group g
         LEFT JOIN (
               SELECT order_part_group_id AS gid, SUM(return_qty) AS return_qty
                 FROM t_outsource_part
                GROUP BY order_part_group_id
              ) ret ON ret.gid = g.id
        WHERE g.order_product_id IN (${productIds.map(() => '?').join(',')})
        ORDER BY g.sort ASC, g.id ASC`,
      productIds,
    );

    const groupIds = rows.map((row) => Number(row.groupId)).filter((id) => id > 0);
    const returnSideRows: any[] = groupIds.length
      ? await manager.query(
        `SELECT order_part_group_id AS groupId, side, SUM(return_qty) AS returnedQty
           FROM t_outsource_part
          WHERE order_part_group_id IN (${groupIds.map(() => '?').join(',')})
          GROUP BY order_part_group_id, side`,
        groupIds,
      )
      : [];
    const returnedBySide = new Map<string, number>();
    returnSideRows.forEach((row) => {
      returnedBySide.set(
        `${Number(row.groupId)}|${row.side ?? ''}`,
        Number(row.returnedQty) || 0,
      );
    });

    const byProduct = new Map<number, Array<Omit<LedgerPartGroup, 'outsourceOwed' | 'sideProgress'>>>();
    rows.forEach((r) => {
      const pid = Number(r.pid);
      const arr = byProduct.get(pid) ?? [];
      arr.push({
        orderPartGroupId: Number(r.groupId),
        groupType: r.groupType ?? null,
        productModel: r.productModel ?? null,
        drawingNo: r.drawingNo ?? null,
        drawingVersion: r.drawingVersion ?? null,
        materialThickness: r.materialThickness ?? null,
        qtyPcs: Number(r.qtyPcs) || 0,
        returnedQty: Number(r.returnedQty) || 0,
      });
      byProduct.set(pid, arr);
    });
    list.forEach((r) => {
      // 不外发的产品（表面处理=无）欠数不适用，组级与产品级一律 null，界面与导出留空
      const outsourced = needsOutsource(r.surfaceType);
      const groups = byProduct.get(r.orderProductId) ?? [];
      r.partGroups = groups.map((g) => ({
        ...g,
        outsourceOwed: outsourced ? g.qtyPcs - g.returnedQty : null,
        sideProgress: (() => {
          const targets = partGroupSideQtyRows(
            g.groupType,
            r.socket,
            g.qtyPcs,
            r.productSide,
          );
          const hasSides = targets.some((target) => target.side);
          const legacyReturnedQty = returnedBySide.get(`${g.orderPartGroupId}|`) ?? 0;
          const progress: LedgerPartSideProgress[] = targets.map((target) => {
            const returnedQty = target.side
              ? (returnedBySide.get(`${g.orderPartGroupId}|${target.side}`) ?? 0)
              : g.returnedQty;
            return {
              side: target.side,
              qtyPcs: target.qty,
              returnedQty,
              outsourceOwed: !outsourced
                ? null
                : target.side && legacyReturnedQty > 0
                  ? null
                  : target.qty - returnedQty,
            };
          });
          if (hasSides && legacyReturnedQty > 0) {
            progress.push({
              side: '',
              qtyPcs: 0,
              returnedQty: legacyReturnedQty,
              outsourceOwed: null,
              legacyUnassigned: true,
            });
          }
          return progress;
        })(),
      }));
      r.materialThickness = joinGroupField(r, (g) => g.materialThickness);
      // 应外发量 = Σ组支数（一个三节轨产品要送出去的是三个部件，不是一套产品）
      r.outsourceOwed = outsourced
        ? groups.reduce((s, g) => s + g.qtyPcs, 0) - r.returnedQty
        : null;
      // 分体行：型号后缀由组构成推导（外中轨/内轨…）。装配两列不再特判——
      // 分体行（含内轨等单部件行）同样要装配自身小零件，与整品行一样出数字
      if (r.isSplit) {
        const groupTypes = groups.map((g) => g.groupType);
        r.productModel = productLevelModel(r.itemNo, r.productType, 1, groupTypes, r.railSection);
      }
    });
  }

  /**
   * 台账行内展开明细（设计文档 §5.1）：该**产品行**的三条流水。
   *
   * 只读、按需加载——台账一页 15~100 行，若随列表一起返回，三张流水表要多查三遍
   * 全量数据，而用户实际只会展开其中一两行。故独立接口，展开时才查。
   * （部件组的工艺属性与外发回货合计已随主行返回，这里查的是逐笔流水。）
   *
   * 口径与台账主表保持一致：
   *   - 成品与装配锚**产品行**；
   *   - 外发仍锚**部件组**，故按该产品下的所有组反查（外发本就是分部件送出去的）；
   *   - 成品流水只取**已确认**单据（草稿/已作废不算数，与四数聚合同口径）；
   *   - 装配批次全取，用 actual_date 是否为空区分计划中/已完成。
   */
  async findRowDetail(orderProductId: number, user: CurrentUserPayload) {
    await assertOrderProductVisible(this.dataSource, orderProductId, orderOwnerId(user));
    const [finished, outsource, assembly] = await Promise.all([
      this.dataSource.query(
        `SELECT fd.doc_no AS docNo, fd.biz_type AS bizType, fd.direction AS direction,
                fd.doc_date AS docDate, fi.side AS side, fi.quantity AS quantity,
                fd.creator_name AS creatorName, fi.remark AS remark,
                fo.doc_no AS originDocNo
           FROM t_finished_item fi
           JOIN t_finished_doc fd ON fd.id = fi.doc_id
           LEFT JOIN t_finished_doc fo ON fo.id = fd.origin_doc_id
          WHERE fi.order_product_id = ? AND fd.status = ?
          ORDER BY fd.doc_date ASC, fd.id ASC`,
        [orderProductId, FINISHED_DOC_STATUS.CONFIRMED],
      ),
      this.dataSource.query(
        `SELECT op.id, op.side AS side, op.back_date AS backDate, op.processor_name AS processorName,
                op.surface_type AS surfaceType, op.color AS color,
                op.return_weight AS returnWeight, op.unit_weight AS unitWeight,
                op.return_qty AS returnQty, op.remark, op.creator_name AS creatorName,
                g.group_type AS groupType, p.product_type AS productType,
                p.product_side AS productSide
           FROM t_outsource_part op
           JOIN t_order_part_group g ON g.id = op.order_part_group_id
           JOIN t_order_product p ON p.id = g.order_product_id
          WHERE g.order_product_id = ?
          ORDER BY op.back_date ASC, op.id ASC`,
        [orderProductId],
      ),
      this.dataSource.query(
        `SELECT id, side, workshop, plan_start_date AS planStartDate, plan_date AS planDate,
                actual_date AS actualDate, qty, remark, creator_name AS creatorName
           FROM t_assembly_batch
          WHERE order_product_id = ?
          ORDER BY id ASC`,
        [orderProductId],
      ),
    ]);

    return {
      finished: finished.map((r: any) => ({
        docNo: r.docNo ?? null,
        bizType: r.bizType ?? null,
        /** 1入 −1出；数量恒为正，方向由此表达 */
        direction: Number(r.direction) || 0,
        docDate: this.dateText(r.docDate),
        side: r.side ?? '',
        quantity: Number(r.quantity) || 0,
        /** 红字单被冲的原单号，非红字为 null */
        originDocNo: r.originDocNo ?? null,
        creatorName: r.creatorName ?? null,
        remark: r.remark ?? null,
      })),
      outsource: outsource.map((r: any) => ({
        id: Number(r.id),
        // 外发锚部件组，故流水要标明是哪个部件回的厂
        groupType: r.groupType ?? null,
        side: r.side ?? '',
        legacyUnassigned:
          !r.side && partGroupSideQtyRows(
            r.groupType,
            hasSocket(r.productType),
            1,
            r.productSide,
          ).some((item) => item.side),
        backDate: this.dateText(r.backDate),
        processorName: r.processorName ?? null,
        surfaceType: r.surfaceType ?? null,
        color: r.color ?? null,
        returnWeight: Number(r.returnWeight) || 0,
        unitWeight: Number(r.unitWeight) || 0,
        returnQty: Number(r.returnQty) || 0,
        remark: r.remark ?? null,
        creatorName: r.creatorName ?? null,
      })),
      assembly: assembly.map((r: any) => ({
        id: Number(r.id),
        side: r.side ?? '',
        workshop: r.workshop ?? null,
        planStartDate: this.dateText(r.planStartDate),
        planDate: this.dateText(r.planDate),
        actualDate: this.dateText(r.actualDate),
        qty: Number(r.qty) || 0,
        /** 派生状态：实际完成日为空=计划中，非空=已完成（不读 status 列，防脏数据） */
        completed: !!r.actualDate,
        creatorName: r.creatorName ?? null,
        remark: r.remark ?? null,
      })),
    };
  }

  /**
   * 导出 Excel（设计文档 §5.1）：列序对齐台账页，便于过渡期与手工表并行对账。
   *
   * **直接复用 findLedger**，不为导出另写一份聚合 SQL——两份 SQL 迟早分叉，
   * 届时"页面显示 100、导出成 98"这种问题最难查。筛选、四数、汇总、装配车间
   * 聚合全部继承台账口径，页面看到什么就导出什么。
   *
   * 超上限**拒绝而不是静默截断**：截断出去的表用户不会知道少了行，拿去对账
   * 反而比不给更糟。
   */
  async exportExcel(
    { dimensionViewUnit, ...query }: ExportLedgerDto, user: CurrentUserPayload, readScoped?: ReadScopedLedger,
  ): Promise<Buffer> {
    const read = (scope?: BusinessCleanupLedgerScope) => this.findLedger({
      ...query,
      page: 1,
      pageSize: EXPORT_MAX_ROWS,
    }, user, undefined, scope);
    const { list, total, summary } = readScoped ? await readScoped(read) : await read();
    if (!total) {
      throw new BadRequestException('当前筛选条件下没有台账数据，未生成导出文件');
    }
    if (total > EXPORT_MAX_ROWS) {
      throw new BadRequestException(
        `当前筛选结果 ${total} 行，超过单次导出上限 ${EXPORT_MAX_ROWS} 行；` +
          (readScoped ? '请减少本次查询的生产单号后重试' : '请先按客户 / 交期区间 / 只看有欠数等条件缩小范围再导出'),
      );
    }

    // 表面处理与装配车间落库的是字典值（如 spray / assembly_2），导出必须转中文
    const dict = await loadDictLabels(
      this.dataSource,
      ['surface_type', 'assembly_workshop', 'product_type'],
    );
    const label = dictLabeler(dict);
    const customer = await this.customerDisplay.formatter(list);
    const customerHeader = customer.hidden ? '客户代码' : '客户';
    const {
      colorFieldEnabled,
      customerDrawingNoEnabled,
      inchToMm,
      dimensionViewUnit: defaultDimensionViewUnit,
    } = await this.systemConfig.getFeatureFlags();
    const mmHeader = '规格(mm)';
    const inchHeader = '规格(寸)';
    const detailInInches = (dimensionViewUnit ?? defaultDimensionViewUnit) === DIMENSION_UNIT.INCH;
    const detailDimHeader = detailInInches ? inchHeader : mmHeader;

    const workbook = createWorkbook();
    const main = workbook.addWorksheet('订单跟踪台账');
    const detail = workbook.addWorksheet('部件组明细');
    const qtyHeaders = LEDGER_QUANTITY_HEADERS;
    const mainSections: Array<string | { title: string; headers: string[] }> = [
      '序号', '下单日期', '跟单员', customerHeader, '生产单号', '产品代码', '产品名称', '轨道节数', '产品部件',
      '料厚', '边别', '产品类型', mmHeader, inchHeader, '表面处理', qtyHeaders.orderQty, '单位', '订单交期', qtyHeaders.returnedQty,
      { title: '组装', headers: ['车间', qtyHeaders.assembledQty, '预计完成时间'] },
      qtyHeaders.qtyPcs,
      {
        title: '成品仓库进销存',
        headers: [qtyHeaders.inQty, '入库时间', qtyHeaders.productionOwed, qtyHeaders.outQty, '出货时间', qtyHeaders.deliveryOwed, qtyHeaders.stockQty],
      },
      '状态',
    ];
    const mainHeaders = mainSections.flatMap((section) => typeof section === 'string' ? [section] : section.headers);
    main.columns = mainHeaders.map((key) => ({ key }));
    let column = 1;
    for (const section of mainSections) {
      if (typeof section === 'string') {
        main.getCell(1, column).value = section;
        main.mergeCells(1, column, 2, column);
        column += 1;
        continue;
      }
      main.getCell(1, column).value = section.title;
      main.mergeCells(1, column, 1, column + section.headers.length - 1);
      for (const header of section.headers) {
        main.getCell(2, column).value = header;
        column += 1;
      }
    }

    const detailHeaders = [
      '主表序号', '生产单号', '产品代码', '产品名称', '产品边别', '组类型', '部件边别',
      '部件数量(支)', '已回货(支)', '外发欠数(支)', '生产图号', '版本', '料厚',
      customerHeader, '客户PO#', '系统订单号', '订单产品行ID', '部件组ID', '产品类型', detailDimHeader, '表面处理',
      ...(colorFieldEnabled ? ['颜色'] : []), ...(customerDrawingNoEnabled ? ['客户图号'] : []),
      '业务员', '客户物料编码', '最近实际完成',
    ];
    detail.columns = detailHeaders.map((header) => ({ key: header, header }));

    for (const [index, r] of list.entries()) {
      const seq = index + 1;
      const productionNo = r.productionNo || r.orderNo || '—';
      const productCode = r.itemNo || r.materialCode || '—';
      const productName = r.productName || r.productModel || '—';
      const productSide = r.socket ? exportProductSide(true, r.productSide) || r.productSide : '—';
      const mmDimension = formatDimensionView(r.dimensionMm, DIMENSION_UNIT.MM) || '—';
      const inchDimension = formatDimensionView(r.dimensionMm, DIMENSION_UNIT.INCH, inchToMm) || '—';
      const surface = label('surface_type', r.surfaceType) || '—';
      const customerLabel = customer.label(r) || '—';
      main.addRow({
        序号: seq,
        下单日期: r.orderDate || '—',
        跟单员: r.merchandiser || '—',
        [customerHeader]: customerLabel,
        生产单号: productionNo,
        产品代码: productCode,
        产品名称: productName,
        轨道节数: railSectionLabel(r.railSection) || '—',
        产品部件: r.partGroups.map((group) => partGroupLabel(group.groupType)).filter(Boolean).join('/') || '—',
        料厚: r.materialThickness || '—',
        边别: productSide,
        产品类型: formatProductTypes(r.productType) || '—',
        [mmHeader]: mmDimension,
        [inchHeader]: inchDimension,
        表面处理: surface,
        [qtyHeaders.orderQty]: r.orderQty,
        单位: ledgerOrderUnitLabel(r.unit),
        订单交期: r.deliveryDate || '—',
        [qtyHeaders.returnedQty]: r.outsourceOwed == null ? '—' : r.returnedQty,
        车间: r.assemblyWorkshops.map((w) => label('assembly_workshop', w)).join('/') || '—',
        [qtyHeaders.assembledQty]: r.assembledQty,
        预计完成时间: r.nextAssemblyPlanDate || '—',
        [qtyHeaders.qtyPcs]: r.qtyPcs,
        [qtyHeaders.inQty]: r.inQty,
        入库时间: r.lastInboundDate || '—',
        [qtyHeaders.productionOwed]: r.productionOwed,
        [qtyHeaders.outQty]: r.outQty,
        出货时间: r.lastOutboundDate || '—',
        [qtyHeaders.deliveryOwed]: r.deliveryOwed,
        [qtyHeaders.stockQty]: r.stockQty,
        状态: r.overdue ? '逾期' : r.deliveryOwed <= 0 ? '已交清' : '跟进中',
      });

      const productType = this.splitList(r.productType).map((value) => label('product_type', value)).join('/');
      for (const group of r.partGroups) {
        const canTrackOutsource = group.outsourceOwed != null;
        for (const side of group.sideProgress) {
          detail.addRow({
            主表序号: seq,
            生产单号: productionNo,
            产品代码: productCode,
            产品名称: productName,
            产品边别: productSide,
            组类型: partGroupLabel(group.groupType),
            部件边别: exportRecordSide(!!side.legacyUnassigned, side.side),
            '部件数量(支)': side.legacyUnassigned ? null : side.qtyPcs,
            '已回货(支)': canTrackOutsource || side.returnedQty > 0 ? side.returnedQty : null,
            '外发欠数(支)': side.outsourceOwed ?? (canTrackOutsource && !side.legacyUnassigned ? '待核' : null),
            生产图号: group.drawingNo,
            版本: group.drawingVersion,
            料厚: group.materialThickness,
            [customerHeader]: customerLabel,
            '客户PO#': r.poNo,
            系统订单号: r.orderNo,
            订单产品行ID: r.orderProductId,
            部件组ID: group.orderPartGroupId,
            产品类型: productType,
            [detailDimHeader]: detailInInches ? inchDimension : mmDimension,
            表面处理: surface,
            ...(colorFieldEnabled ? { 颜色: r.color } : {}),
            ...(customerDrawingNoEnabled ? { 客户图号: r.customerDrawingNo } : {}),
            业务员: r.salesman,
            客户物料编码: r.materialCode,
            最近实际完成: r.lastAssemblyCompletedDate,
          });
        }
      }
    }

    const totalRow = main.addRow({
      下单日期: '合计',
      [customerHeader]: `${summary.rows} 个订单产品`,
      [qtyHeaders.qtyPcs]: summary.totalQty,
      [qtyHeaders.inQty]: summary.totalIn,
      [qtyHeaders.productionOwed]: summary.totalProductionOwed,
      [qtyHeaders.outQty]: summary.totalOut,
      [qtyHeaders.deliveryOwed]: summary.totalDeliveryOwed,
      [qtyHeaders.stockQty]: summary.totalStock,
    });
    detail.autoFilter = { from: { row: 1, column: 1 }, to: { row: detail.rowCount, column: detailHeaders.length } };
    styleLedgerExportSheet(main, mainHeaders, 2, totalRow);
    styleLedgerExportSheet(detail, detailHeaders, 1);

    const footer = main.getCell(totalRow.number + 2, 1);
    footer.value = `导出时间：${businessToday()} | 订单产品：${list.length} 行 | 部件明细：${detail.rowCount - 1} 行`;
    footer.font = { ...main.getCell(1, 1).font, bold: false, italic: true, color: { argb: 'FF595959' } };
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }

  private findTotalPlan(query: QueryOrderDto, user: CurrentUserPayload, owner: number | null, pageSize: number) {
    // 台账口径本就排除作废单；按作废筛选再导出只会得到空文件，不如直说
    if (query.status === ORDER_STATUS.CANCELLED) {
      throw new BadRequestException('已作废订单不纳入总计划，请改选其他状态后再导出');
    }

    return this.findLedger({
      orderManagement: { keyword: query.keyword, poNo: query.poNo },
      orderStatus: query.status,
      orderDateFrom: query.dateFrom,
      orderDateTo: query.dateTo,
      // 订单列表的业务员/跟单员筛选同样透传，保证「列表看到的」与「导出的」是同一批订单
      salesman: query.salesman,
      merchandiser: query.merchandiser,
      // 「更多」里的产品级条件同样透传：导出按产品行铺开，只导出满足条件的那些产品行
      customerDrawingNo: query.customerDrawingNo,
      drawingNo: query.drawingNo,
      productType: query.productType,
      railSection: query.railSection,
      surfaceType: query.surfaceType,
      deliveryFrom: query.deliveryFrom,
      deliveryTo: query.deliveryTo,
      page: 1,
      pageSize,
    }, user, owner);
  }

  async countTotalPlan(query: QueryOrderDto, user: CurrentUserPayload, owner: number | null) {
    return (await this.findTotalPlan(query, user, owner, 1)).total;
  }

  /** 总计划按订单产品行导出。数量及部件组信息复用台账聚合。 */
  async exportTotalPlan(query: QueryOrderDto, user: CurrentUserPayload, owner: number | null): Promise<Buffer> {
    const { list, total } = await this.findTotalPlan(query, user, owner, EXPORT_MAX_ROWS);
    if (!total) {
      throw new BadRequestException('当前筛选条件下没有订单数据，未生成导出文件');
    }
    if (total > EXPORT_MAX_ROWS) {
      throw new BadRequestException(
        `当前筛选结果 ${total} 个产品行，超过单次导出上限 ${EXPORT_MAX_ROWS}；` +
          '请先按关键字 / 状态 / 下单日期区间缩小范围再导出',
      );
    }

    // 1) findLedger 现在**直接返回产品级行**（2026-08-10 台账主行升级），
    //    原先「按 orderProductId 分桶再汇总四数」的整段逻辑随之删除——
    //    行本身就是产品级，组级字段（组类型/图号/版本/料厚）改从行内 partGroups 取，
    //    由 joinGroupField 按组序去重并列，与台账导出同一处理方式。
    const planRows = list;
    const customer = await this.customerDisplay.formatter(planRows);
    const customerHeader = customer.hidden ? '客户代码' : '客户';
    const productIds = planRows.map((r) => r.orderProductId);
    const extraRows: any[] = await this.dataSource.query(
      `SELECT p.id            AS productId,
              p.product_name  AS productName,
              p.product_requirement AS productRequirement,
              p.sheet_material AS sheetMaterial,
              p.is_new_order  AS isNewOrder,
              p.remark        AS remark,
              o.status        AS orderStatus
         FROM t_order_product p
         JOIN t_order o ON o.id = p.order_id
        WHERE p.id IN (${productIds.map(() => '?').join(',')})`,
      productIds,
    );
    const extraMap = new Map<number, any>(
      extraRows.map((r) => [Number(r.productId), r]),
    );

    const dict = await loadDictLabels(this.dataSource, [
      'surface_type', 'assembly_workshop', 'product_type', 'rail_section', 'part_group_type',
    ]);
    const label = dictLabeler(dict);
    /** 多值（逗号串或数组）逐个转中文，用 / 并列 */
    const labels = (type: string, vs: string[] | string | null) => {
      const arr = Array.isArray(vs) ? vs : this.splitList(vs);
      return arr.map((v) => label(type, v)).filter(Boolean).join('/');
    };
    const unitLabel = (v: string | null) =>
      UNIT_OPTIONS.find((o) => o.value === v)?.label ?? (v ?? '');
    const statusText = (s: number) =>
      s === ORDER_STATUS.FINISHED ? '已完结' : s === ORDER_STATUS.CANCELLED ? '已作废' : '进行中';
    // 业务字段开关：停用的字段整列不输出（同台账导出）
    const {
      colorFieldEnabled: colorEnabled,
      customerDrawingNoEnabled: cdnEnabled,
      productRequirementEnabled: reqEnabled,
      inchToMm,
      dimensionViewUnit,
    } = await this.systemConfig.getFeatureFlags();
    // 规格列跟随「默认查看单位」（同台账导出口径）
    const dimHeader = dimensionViewUnit === DIMENSION_UNIT.INCH ? '规格(寸)' : '规格(mm)';

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('总计划');
    const columns: Array<{ header: string; width: number }> = [
      { header: '下单日期', width: 12 },
      { header: '业务员', width: 10 },
      { header: '跟单员', width: 10 },
      { header: customerHeader, width: 20 },
      { header: '订单编号', width: 16 },
      { header: 'PO#', width: 14 },
      { header: '产品代码', width: 10 },
      { header: '产品编码', width: 14 },
      { header: '产品名称', width: 16 },
      ...(cdnEnabled ? [{ header: '客户图号', width: 14 }] : []),
      { header: '产品类型', width: 12 },
      { header: '产品类别', width: 10 },
      // 位置贴表单语义：节数（产品类别）之后、规格之前
      ...(reqEnabled ? [{ header: '产品要求描述', width: 20 }] : []),
      { header: '部件组', width: 12 },
      { header: '产品边别', width: 12 },
      { header: dimHeader, width: 12 },
      { header: '订单数量', width: 10 },
      { header: '单位', width: 7 },
      { header: '订单数(支)', width: 11 },
      { header: '表面处理', width: 11 },
      ...(colorEnabled ? [{ header: '颜色', width: 10 }] : []),
      { header: '材质', width: 10 },
      { header: '生产图号', width: 16 },
      { header: '版本', width: 8 },
      { header: '料厚', width: 14 },
      { header: '外发已回货', width: 11 },
      { header: '装配车间', width: 12 },
      { header: '装配完成', width: 10 },
      { header: '成品入库', width: 10 },
      { header: '成品欠数', width: 10 },
      { header: '成品出货', width: 10 },
      { header: '发货欠数', width: 10 },
      { header: '库存数', width: 10 },
      { header: '订单交期', width: 12 },
      { header: '是否新单', width: 10 },
      { header: '出口国家', width: 12 },
      { header: '订单状态', width: 10 },
      { header: '交付情况', width: 10 },
      { header: '备注', width: 20 },
    ];
    ws.columns = columns.map((c) => ({ header: c.header, width: c.width }));
    const head = ws.getRow(1);
    head.font = { bold: true };
    head.alignment = { vertical: 'middle', horizontal: 'center' };
    head.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF3FA' } };
    });
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };

    let sumQtyPcs = 0, sumIn = 0, sumOut = 0, sumStock = 0;
    planRows.forEach((r) => {
      // 行本身即产品级，产品/订单侧字段直接取 r（原先要从分桶的首行 first 取）
      const f = r;
      const ex = extraMap.get(f.orderProductId) ?? {};
      const productionOwed = r.qtyPcs - r.inQty;
      const deliveryOwed = r.qtyPcs - r.outQty;
      sumQtyPcs += r.qtyPcs;
      sumIn += r.inQty;
      sumOut += r.outQty;
      sumStock += r.stockQty;
      ws.addRow([
        f.orderDate ?? '',
        f.salesman ?? '',
        f.merchandiser ?? '',
        customer.label(f),
        f.productionNo || f.orderNo || '',
        f.poNo ?? '',
        sanitizeItemCode(f.itemNo),
        f.materialCode ?? '',
        ex.productName ?? '',
        ...(cdnEnabled ? [f.customerDrawingNo ?? ''] : []),
        labels('product_type', f.productType),
        label('rail_section', f.railSection),
        ...(reqEnabled ? [ex.productRequirement ?? ''] : []),
        labels('part_group_type', r.partGroups.map((g) => g.groupType ?? '').filter(Boolean)),
        exportProductSide(r.socket, r.productSide),
        formatDimensionView(f.dimensionMm, dimensionViewUnit, inchToMm) || f.dimensionText || '',
        f.orderQty,
        unitLabel(f.unit),
        r.qtyPcs,
        label('surface_type', f.surfaceType),
        ...(colorEnabled ? [f.color ?? ''] : []),
        ex.sheetMaterial ?? '',
        joinGroupField(r, (g) => g.drawingNo),
        joinGroupField(r, (g) => g.drawingVersion),
        joinGroupField(r, (g) => g.materialThickness),
        r.returnedQty,
        labels('assembly_workshop', r.assemblyWorkshops),
        r.assembledQty,
        r.inQty,
        productionOwed,
        r.outQty,
        deliveryOwed,
        r.stockQty,
        f.deliveryDate ?? '',
        Number(ex.isNewOrder) === 1 ? '是' : '否',
        f.isExport ? (f.exportCountry ?? '出口') : '',
        statusText(Number(ex.orderStatus)),
        r.overdue ? '逾期' : deliveryOwed <= 0 ? '已交清' : '跟进中',
        ex.remark ?? '',
      ]);
    });

    // 汇总行：口径与上面逐行一致（合计四数）。按表头名定位而不是数手写的空串
    // ——列数会随「颜色」开关变化，位置写死必错位。
    const cells: Array<string | number> = new Array(columns.length).fill('');
    const put = (header: string, v: string | number) => {
      const i = columns.findIndex((c) => c.header === header);
      if (i >= 0) cells[i] = v;
    };
    cells[0] = '合计';
    put(customerHeader, `${planRows.length} 个产品`);
    put('订单数(支)', sumQtyPcs);
    put('成品入库', sumIn);
    put('成品欠数', sumQtyPcs - sumIn);
    put('成品出货', sumOut);
    put('发货欠数', sumQtyPcs - sumOut);
    put('库存数', sumStock);
    const totalRow = ws.addRow(cells);
    totalRow.font = { bold: true };
    totalRow.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5F7FA' } };
    });

    const today = businessToday();
    ws.getCell(`A${ws.rowCount + 2}`).value =
      `导出时间：${today} | 产品行数：${planRows.length} | 部件组行数：${list.length}`;
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  /** GROUP_CONCAT 结果 → 去空字符串数组（无批次时 NULL，返回空数组） */
  private splitList(v: any): string[] {
    if (!v) return [];
    return String(v)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  private dateText(v: any): string | null {
    if (!v) return null;
    if (v instanceof Date) return businessDate(v);
    return String(v).slice(0, 10);
  }
}
