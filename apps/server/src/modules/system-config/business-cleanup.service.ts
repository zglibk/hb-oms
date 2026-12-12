import { InventoryEventsService } from '../../common/services/inventory-events.service';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import {
  BUSINESS_CLEANUP_MODE, BUSINESS_CLEANUP_ORDER_SCOPE, BUSINESS_CLEANUP_PRODUCTION_NO_MAX_LENGTH,
  cleanupProductionNosLabel, FINISHED_BIZ_TYPE, FINISHED_DOC_STATUS, isSystemAdministrator,
  type BusinessCleanupConflictOrder, type BusinessCleanupConflictRow, type BusinessCleanupMode,
} from '@hb-oms/shared';
import {
  assertBusinessDateNotFuture, assertNotBefore, shiftBusinessDate,
} from '../../common/utils/date-range.util';
import {
  BusinessCleanupRangeDto, ExecuteBusinessCleanupDto, ExportBusinessCleanupLedgerDto, ExportBusinessCleanupReportDto,
  PreviewBusinessCleanupDto, ReportBusinessCleanupDto,
} from './dto/business-cleanup.dto';
import { createWorkbook, EXPORT_ROW_LIMIT, styleSheet } from '../../common/utils/excel.util';
import { CustomerDisplayService } from '../../common/services/customer-display.service';
import { BusinessCleanupLinks } from './business-cleanup-links';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';

// 顺序用于事务内删除，红字与原单的明细先于单头删除。
const CLEANUP_TABLES = {
  finishedBalances: 't_finished_balance',
  finishedItems: 't_finished_item',
  finishedDocs: 't_finished_doc',
  assemblyBatches: 't_assembly_batch',
  outsourceParts: 't_outsource_part',
  parts: 't_order_part',
  partGroups: 't_order_part_group',
  products: 't_order_product',
  orders: 't_order',
} as const;
type CleanupKind = keyof typeof CLEANUP_TABLES;
type CleanupTable = (typeof CLEANUP_TABLES)[CleanupKind];
type CleanupCounts = Record<CleanupKind, number>;
type Entry = { id: number };
type OrderRow = Entry & BusinessCleanupConflictOrder;
type OrderReference = Entry & { order_id: number };
type ProductReference = OrderReference & { order_product_id: number };
type PartRow = OrderReference & { product_id: number; part_group_id: number };
type OutsourceRow = ProductReference & { order_part_group_id: number };
type DocumentRow = Entry & {
  doc_no: string; biz_type: string; direction: number; origin_doc_id: number | null; status: number;
};
type ItemRow = ProductReference & {
  doc_id: number; origin_item_id: number | null; side: string; batch_no: string;
};
type DateBounds = [string, string];
type CleanupSelection =
  | { kind: 'date'; dateFrom: string; dateTo: string; bounds: DateBounds }
  | { kind: 'productionNos'; productionNos: string[] };
type CleanupRows = Record<CleanupKind, Entry[]>;
type ConflictSummary = Omit<BusinessCleanupConflictRow, 'retainedOrder' | 'outsideOrder'>;
type CleanupFinding = { node: string; row: ConflictSummary };
type CleanupTokenPurpose = 'execute' | 'report' | 'ledger-export';
export type BusinessCleanupLedgerScope = { orderIds: number[]; manager: EntityManager };
type CleanupPlan = {
  orders: OrderRow[];
  deletable: OrderRow[];
  skipped: OrderRow[];
  cascadeDeletable: OrderRow[];
  cascadeSkipped: OrderRow[];
  rows: CleanupRows;
  deletionRows: CleanupRows;
  cascadeRows: CleanupRows;
  sharedFinishedDocCount: number;
  report: ConflictSummary[];
  conflictCount: number;
  unbounded: boolean;
  externalOrderIds: number[];
  externalOrders: OrderRow[];
  digest: string;
};

const CLEANUP_KINDS = Object.keys(CLEANUP_TABLES) as CleanupKind[];
const SQL_BATCH_SIZE = 500;
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const STALE_PREVIEW = '清理范围内的数据已变化，请重新预览';
const MIXED_DOCUMENT = '混合单据';
const ORDER_FIELDS = `id, order_no AS orderNo, production_no AS productionNo, customer_id AS customerId, customer_name AS customerName,
  DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt`;
const orderNode = (id: number) => `order:${id}`;
const productNode = (id: number) => `product:${id}`;
const groupNode = (id: number) => `group:${id}`;
const docNode = (id: number) => `doc:${id}`;
const itemNode = (id: number) => `item:${id}`;
const modeOf = (dto: BusinessCleanupRangeDto) => dto.mode ?? BUSINESS_CLEANUP_MODE.STRICT;

function rowCounts(rows: CleanupRows): CleanupCounts {
  return Object.fromEntries(CLEANUP_KINDS.map((kind) => [kind, rows[kind].length])) as CleanupCounts;
}

function paginate<T>(list: T[], page: number, pageSize: number) {
  const offset = (page - 1) * pageSize;
  return { list: list.slice(offset, offset + pageSize), total: list.length, page, pageSize };
}

/** 台账导出凭证绑定命中订单，台账取数沿用导出时的业务记录。 */
function matchedOrdersDigest(orders: readonly OrderRow[]) {
  return createHash('sha256').update(JSON.stringify(orders.map(({ id, productionNo }) => [id, productionNo]))).digest('hex');
}

function* sqlBatches<T>(values: Iterable<T>) {
  let batch: T[] = [];
  for (const value of values) {
    batch.push(value);
    if (batch.length === SQL_BATCH_SIZE) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length) yield batch;
}

@Injectable()
export class BusinessCleanupService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly customerDisplay: CustomerDisplayService,
    private readonly inventory: InventoryEventsService,
  ) {}

  async preview(dto: PreviewBusinessCleanupDto, userId: number) {
    const selection = this.selectionOf(dto);
    const mode = modeOf(dto);
    const previous = dto.previewToken
      ? this.verifyToken(dto, userId, dto.previewToken, 'execute')
      : dto.reportToken ? this.verifyToken(dto, userId, dto.reportToken, 'report') : null;
    const plan = await this.dataSource.transaction('REPEATABLE READ', (manager) =>
      this.loadPlan(manager, selection, mode),
    );
    if (previous) this.assertCurrent(plan, previous);
    const expiresAt = previous?.expiresAt ?? Date.now() + PREVIEW_TTL_MS;
    const canExecute = this.canExecute(plan, mode);
    const partial = mode === BUSINESS_CLEANUP_MODE.SKIP_CONFLICTS ||
      mode === BUSINESS_CLEANUP_MODE.CASCADE_REFERENCES;
    const deletable = mode === BUSINESS_CLEANUP_MODE.CASCADE_REFERENCES ? plan.cascadeDeletable : plan.deletable;
    const skipped = mode === BUSINESS_CLEANUP_MODE.CASCADE_REFERENCES ? plan.cascadeSkipped : plan.skipped;
    const scope = partial && dto.orderScope !== BUSINESS_CLEANUP_ORDER_SCOPE.MATCHED
      ? dto.orderScope : BUSINESS_CLEANUP_ORDER_SCOPE.MATCHED;
    const orders = scope === BUSINESS_CLEANUP_ORDER_SCOPE.MATCHED ? plan.orders
      : scope === BUSINESS_CLEANUP_ORDER_SCOPE.DELETABLE ? deletable : skipped;
    const page = paginate(orders, dto.page, dto.pageSize);
    const matchedProductionNos = new Set(plan.orders.map((row) => row.productionNo));
    const ledgerExportToken = selection.kind === 'productionNos' && plan.orders.length
      ? this.signToken(dto, userId, matchedOrdersDigest(plan.orders), expiresAt, 'ledger-export') : null;
    return {
      // 兼容现有预览字段，完整分页与汇总分别按订单清单和删除范围计算。
      orders: page.list.map((row) => ({
        id: row.id,
        orderNo: row.orderNo,
        productionNo: row.productionNo,
        customerName: row.customerName,
        createdAt: row.createdAt,
      })),
      total: page.total, page: page.page, pageSize: page.pageSize,
      counts: rowCounts(this.rowsForMode(plan, mode)),
      sharedFinishedDocCount: plan.sharedFinishedDocCount,
      matchedOrderCount: plan.orders.length,
      unmatchedProductionNos: selection.kind === 'productionNos'
        ? selection.productionNos.filter((value) => !matchedProductionNos.has(value))
        : [],
      deletableOrderCount: canExecute ? deletable.length : 0,
      skippedOrderCount: skipped.length,
      conflictCount: plan.conflictCount,
      ...(dto.mode === undefined ? {
        conflicts: plan.report.filter((row) => !row.orderNo)
          .map((row) => [row.docNo, row.reason, row.outsideOrderNo].filter(Boolean).join(' ')),
      } : {}),
      unbounded: plan.unbounded,
      previewToken: canExecute ? this.signToken(dto, userId, plan.digest, expiresAt, 'execute') : null,
      reportToken: plan.conflictCount ? this.signToken(dto, userId, plan.digest, expiresAt, 'report') : null,
      ledgerExportToken,
      expiresAt: canExecute || plan.conflictCount || ledgerExportToken ? expiresAt : null,
    };
  }

  async withLedgerExportScope<T>(
    dto: ExportBusinessCleanupLedgerDto, user: CurrentUserPayload,
    read: (scope: BusinessCleanupLedgerScope) => Promise<T>,
  ): Promise<T> {
    if (!isSystemAdministrator(user.username, user.roleCodes)) {
      throw new ForbiddenException('仅管理员和内置超级管理员可从清理预览导出台账');
    }
    const selection = this.selectionOf(dto);
    if (selection.kind !== 'productionNos') throw new BadRequestException('请按生产单号预览后导出台账');
    const token = this.verifyToken(dto, user.id, dto.ledgerExportToken, 'ledger-export');
    return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      const orders = await this.loadOrders(manager, selection);
      if (matchedOrdersDigest(orders) !== token.digest) throw new ConflictException(STALE_PREVIEW);
      this.assertNotExpired(token.expiresAt);
      if (!orders.length) throw new BadRequestException('当前生产单号没有命中订单');
      return read({ orderIds: orders.map(({ id }) => id), manager });
    });
  }

  async report(dto: ReportBusinessCleanupDto, userId: number) {
    const plan = await this.readReportPlan(dto, userId);
    const page = paginate(plan.report, dto.page, dto.pageSize);
    return {
      ...page, list: this.withReportOrders(plan, page.list), customerNameHidden: await this.customerDisplay.hidden(),
    };
  }

  async exportReport(dto: ExportBusinessCleanupReportDto, userId: number) {
    const plan = await this.readReportPlan(dto, userId);
    const page = paginate(plan.report, dto.batch, EXPORT_ROW_LIMIT);
    if (!page.list.length) throw new BadRequestException('该批次没有冲突明细');
    const list = this.withReportOrders(plan, page.list);
    const orders = new Set(list.flatMap((row) => [row.retainedOrder, row.outsideOrder])
      .filter((order): order is BusinessCleanupConflictOrder => order !== null));
    const customer = await this.customerDisplay.formatter([...orders]);
    const customerLabel = customer.hidden ? '客户代码' : '客户';
    const orderCells = (order: BusinessCleanupConflictOrder | null) => order
      ? [order.orderNo, order.productionNo ?? '', customer.label(order), order.createdAt]
      : ['', '', '', ''];

    const workbook = createWorkbook();
    const sheet = workbook.addWorksheet('冲突明细');
    const firstIndex = (dto.batch - 1) * EXPORT_ROW_LIMIT;
    sheet.addRow(['清理定位', this.selectionLabel(this.selectionOf(dto))]);
    sheet.addRow(['清单范围', `第 ${firstIndex + 1}–${firstIndex + list.length} 条，共 ${page.total} 条`]);
    const headers = [
      '序号', '类型', '单据号', '关联原单',
      '保留订单号', '保留订单生产单号', `保留订单${customerLabel}`, '保留订单创建时间',
      '范围外订单号', '范围外订单生产单号', `范围外订单${customerLabel}`, '范围外订单创建时间', '原因',
    ];
    sheet.addRow(headers);
    for (const [index, row] of list.entries()) {
      sheet.addRow([firstIndex + index + 1, row.category, row.docNo, row.originDocNo,
        ...orderCells(row.retainedOrder), ...orderCells(row.outsideOrder), row.reason]);
    }
    styleSheet(sheet, { headerRow: 3, centerColumns: [1] });
    const reasonColumn = headers.length;
    sheet.autoFilter = { from: { row: 3, column: 1 }, to: { row: sheet.rowCount, column: reasonColumn } };
    sheet.getColumn(reasonColumn).width = 64;
    for (let index = 4; index <= sheet.rowCount; index += 1) {
      const row = sheet.getRow(index);
      row.getCell(reasonColumn).alignment = { vertical: 'middle', wrapText: true };
      row.height = 34;
    }
    const suffix = page.total > EXPORT_ROW_LIMIT ? `-第${dto.batch}批` : '';
    return {
      buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
      filename: `试单清理冲突明细-${this.selectionFilename(this.selectionOf(dto))}${suffix}.xlsx`,
    };
  }

  private async readReportPlan(dto: ReportBusinessCleanupDto | ExportBusinessCleanupReportDto, userId: number) {
    const selection = this.selectionOf(dto);
    const token = this.verifyToken(dto, userId, dto.reportToken, 'report');
    const plan = await this.dataSource.transaction('REPEATABLE READ', (manager) => this.loadPlan(manager, selection, modeOf(dto)));
    this.assertCurrent(plan, token);
    if (!plan.report.length) throw new BadRequestException('没有可查看的冲突明细');
    return plan;
  }

  private withReportOrders(plan: CleanupPlan, summaries: ConflictSummary[]): BusinessCleanupConflictRow[] {
    const details = new Map<string, BusinessCleanupConflictOrder>();
    for (const { orderNo, productionNo, customerId, customerName, createdAt } of [...plan.orders, ...plan.externalOrders]) {
      details.set(orderNo, { orderNo, productionNo, customerId, customerName, createdAt });
    }
    return summaries.map((row) => ({
      ...row,
      retainedOrder: details.get(row.orderNo) ?? null,
      outsideOrder: details.get(row.outsideOrderNo) ?? null,
    }));
  }

  async execute(dto: ExecuteBusinessCleanupDto, userId: number) {
    const selection = this.selectionOf(dto);
    const mode = modeOf(dto);
    const token = this.verifyToken(dto, userId, dto.previewToken, 'execute');
    const preview = await this.dataSource.transaction('REPEATABLE READ', (manager) =>
      this.loadPlan(manager, selection, mode),
    );
    this.assertExecutable(preview, token, mode);

    try {
      return await this.dataSource.transaction('REPEATABLE READ', async (manager) => {
        await this.inventory.lock(manager, ['finished'], true);
        // 正常成品写入先锁单头。以相同顺序锁住已预览的单头，再锁命中订单和查询范围。
        const docIds = preview.rows.finishedDocs.map((row) => row.id);
        const docs = await this.readBy<DocumentRow>(manager, 't_finished_doc', [['id', docIds]], true);
        const orders = await this.loadOrders(manager, selection, true);
        await this.loadOrderIdentities(manager, preview.externalOrderIds, true);
        const plan = await this.loadPlan(manager, selection, mode, orders);
        if (docs.length !== plan.rows.finishedDocs.length ||
            docs.some((doc, index) => doc.id !== plan.rows.finishedDocs[index].id)) {
          throw new ConflictException(STALE_PREVIEW);
        }
        this.assertExecutable(plan, token, mode);

        const deletionRows = this.rowsForMode(plan, mode);
        const productIds = deletionRows.products.map((row) => row.id);
        if (productIds.length) {
          await this.inventory.assertWritable(manager, 'finished', []);
          const [stocktake] = await manager.query(
            `SELECT s.doc_no AS docNo FROM t_stocktake_line l JOIN t_stocktake s ON s.id = l.stocktake_id
             WHERE s.ledger = 'finished' AND s.state <> 'cancelled'
               AND CAST(JSON_UNQUOTE(JSON_EXTRACT(l.source_snapshot, '$.orderProductId')) AS UNSIGNED) IN (?)
             LIMIT 1`, [productIds],
          );
          if (stocktake) throw new ConflictException(`范围内订单关联盘点单 ${stocktake.docNo}，不能清理`);
        }
        const counts = rowCounts(deletionRows);
        for (const kind of CLEANUP_KINDS) {
          counts[kind] = 0;
          for (const batch of sqlBatches(deletionRows[kind].map((row) => row.id))) {
            const result: { affectedRows: number } = await manager.query(
              `DELETE FROM ${CLEANUP_TABLES[kind]} WHERE id IN (?)`, [batch],
            );
            if (result.affectedRows !== batch.length) throw new ConflictException(STALE_PREVIEW);
            counts[kind] += result.affectedRows;
          }
        }
        return {
          counts,
          sharedFinishedDocCount: plan.sharedFinishedDocCount,
          skippedOrderCount: mode === BUSINESS_CLEANUP_MODE.CASCADE_REFERENCES
            ? plan.cascadeSkipped.length : plan.skipped.length,
          mode,
        };
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'ER_LOCK_DEADLOCK' || code === 'ER_LOCK_WAIT_TIMEOUT') {
        throw new ConflictException('有业务记录正在更新，本次清理已取消，请重新预览');
      }
      throw error;
    }
  }

  private selectionOf(dto: BusinessCleanupRangeDto): CleanupSelection {
    if (dto.productionNo !== undefined || dto.productionNos !== undefined) {
      if (dto.dateFrom !== undefined || dto.dateTo !== undefined) {
        throw new BadRequestException('生产单号与日期范围只能选择一种清理定位');
      }
      if (dto.productionNo !== undefined && dto.productionNos !== undefined) {
        throw new BadRequestException('请只提交一种生产单号参数');
      }
      const values = dto.productionNos !== undefined ? dto.productionNos : [dto.productionNo];
      if (!Array.isArray(values) || !values.length || values.some((value) => typeof value !== 'string' || !value.trim())) {
        throw new BadRequestException('请填写有效的生产单号');
      }
      const productionNos = [...new Set((values as string[]).map((value) => value.trim()))].sort();
      if (productionNos.some((value) => Array.from(value).length > BUSINESS_CLEANUP_PRODUCTION_NO_MAX_LENGTH)) {
        throw new BadRequestException('每个生产单号不能超过 64 个字符');
      }
      return { kind: 'productionNos', productionNos };
    }
    const { dateFrom, dateTo } = dto;
    if (!dateFrom || !dateTo) throw new BadRequestException('请选择日期范围，或填写生产单号');
    if (dateFrom < '1000-01-01') throw new BadRequestException('开始日期超出可查询范围');
    assertNotBefore(dateFrom, dateTo, '结束日期不能早于开始日期');
    assertBusinessDateNotFuture(dateTo, '结束日期');
    return {
      kind: 'date', dateFrom, dateTo,
      bounds: [`${dateFrom} 00:00:00`, `${shiftBusinessDate(dateTo, 1)} 00:00:00`],
    };
  }

  private selectionLabel(selection: CleanupSelection) {
    return selection.kind === 'productionNos'
      ? cleanupProductionNosLabel(selection.productionNos)
      : `订单创建日期 ${selection.dateFrom} 至 ${selection.dateTo}（北京时间）`;
  }

  private selectionFilename(selection: CleanupSelection) {
    if (selection.kind === 'date') return `${selection.dateFrom}至${selection.dateTo}`;
    const first = selection.productionNos[0].replace(/[\\/:*?"<>|]/g, '_');
    const suffix = selection.productionNos.length > 1 ? `等${selection.productionNos.length}个` : '';
    return `生产单号-${first}${suffix}`;
  }

  private rowsForMode(plan: CleanupPlan, mode: BusinessCleanupMode): CleanupRows {
    if (mode === BUSINESS_CLEANUP_MODE.SKIP_CONFLICTS) return plan.deletionRows;
    if (mode === BUSINESS_CLEANUP_MODE.CASCADE_REFERENCES) return plan.cascadeRows;
    return plan.rows;
  }

  private signToken(
    selection: BusinessCleanupRangeDto, userId: number, digest: string, expiresAt: number, purpose: CleanupTokenPurpose,
  ) {
    const normalized = this.selectionOf(selection);
    const signature = createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET'))
      .update(JSON.stringify(['oms-business-cleanup', purpose, userId, modeOf(selection), normalized, digest, expiresAt]))
      .digest('hex');
    return `${expiresAt}.${digest}.${signature}`;
  }

  private verifyToken(range: BusinessCleanupRangeDto, userId: number, token: string, purpose: CleanupTokenPurpose) {
    const [expiry, digest] = token.split('.');
    const expiresAt = Number(expiry);
    const expected = this.signToken(range, userId, digest, expiresAt, purpose);
    const received = Buffer.from(token);
    const signed = Buffer.from(expected);
    if (signed.length !== received.length || !timingSafeEqual(signed, received)) {
      throw new BadRequestException('凭证与当前账号、日期范围、清理模式或用途不符，请重新预览');
    }
    this.assertNotExpired(expiresAt);
    return { digest, expiresAt };
  }

  private assertNotExpired(expiresAt: number) {
    if (expiresAt <= Date.now()) throw new ConflictException('清理预览已过期，请重新预览');
  }

  private assertCurrent(plan: CleanupPlan, token: { digest: string; expiresAt: number }) {
    if (plan.digest !== token.digest) throw new ConflictException(STALE_PREVIEW);
    this.assertNotExpired(token.expiresAt);
  }

  private canExecute(plan: CleanupPlan, mode: BusinessCleanupMode) {
    if (mode === BUSINESS_CLEANUP_MODE.CASCADE_REFERENCES) {
      return !plan.unbounded && plan.cascadeDeletable.length > 0;
    }
    return !plan.unbounded && plan.deletable.length > 0 &&
      (mode === BUSINESS_CLEANUP_MODE.SKIP_CONFLICTS || plan.conflictCount === 0);
  }

  private assertExecutable(plan: CleanupPlan, token: { digest: string; expiresAt: number }, mode: BusinessCleanupMode) {
    this.assertCurrent(plan, token);
    if (this.canExecute(plan, mode)) return;
    if (mode === BUSINESS_CLEANUP_MODE.CASCADE_REFERENCES && plan.unbounded) {
      throw new ConflictException('存在无法核实归属的记录，无法安全级联清理');
    }
    if (plan.conflictCount) throw new ConflictException('存在关联冲突，请重新预览并核对单据');
    throw new BadRequestException('当前清理定位没有可清理的订单');
  }

  private async loadOrders(manager: EntityManager, selection: CleanupSelection, lock = false): Promise<OrderRow[]> {
    const read = (where: string, params: [string, string] | [string[], string[]], indexHint = '') => manager.query<OrderRow[]>(
      `SELECT ${ORDER_FIELDS},
              SHA2(JSON_ARRAY(create_request_id, po_no, customer_id, order_date, salesman, merchandiser,
                   order_source, attachment_ids, status, is_opening, remark, other_req, creator_id,
                   creator_name, updated_by, updater_name, updated_at), 256) AS orderHash
         FROM t_order${indexHint}
        WHERE ${where}
        ORDER BY created_at, id${lock ? ' FOR UPDATE' : ''}`,
      params,
    );
    if (selection.kind === 'date') {
      return read('created_at >= ? AND created_at < ?', selection.bounds, ' FORCE INDEX (idx_order_created_at)');
    }
    const orders: OrderRow[] = [];
    for (const batch of sqlBatches(selection.productionNos)) {
      const rows = await read('production_no IN (?) AND CAST(production_no AS BINARY) IN (?)', [batch, batch]);
      for (const row of rows) orders.push(row);
    }
    return orders.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
  }

  /** 多个从属键分别查询并去重，既走索引，也能发现冗余订单 ID 与业务锚点不一致的历史记录。 */
  private async readBy<T extends Entry>(
    manager: EntityManager,
    table: CleanupTable,
    keys: Array<[string, Iterable<number>]>,
    lock = false,
  ): Promise<T[]> {
    const found = new Map<number, T>();
    for (const [column, ids] of keys) {
      for (const batch of sqlBatches(ids)) {
        const rows: T[] = await manager.query(
          `SELECT * FROM ${table} WHERE ${column} IN (?) ORDER BY id${lock ? ' FOR UPDATE' : ''}`,
          [batch],
        );
        for (const row of rows) found.set(row.id, row);
      }
    }
    return [...found.values()].sort((a, b) => a.id - b.id);
  }

  private async loadOrderIdentities(manager: EntityManager, ids: number[], lock = false): Promise<OrderRow[]> {
    const orders: OrderRow[] = [];
    for (const batch of sqlBatches(ids)) {
      const rows: OrderRow[] = await manager.query(
        `SELECT ${ORDER_FIELDS} FROM t_order WHERE id IN (?) ORDER BY id${lock ? ' FOR UPDATE' : ''}`,
        [batch],
      );
      orders.push(...rows);
    }
    return orders;
  }

  private async loadPlan(
    manager: EntityManager, selection: CleanupSelection, mode: BusinessCleanupMode, lockedOrders?: OrderRow[],
  ): Promise<CleanupPlan> {
    const orders = lockedOrders ?? await this.loadOrders(manager, selection);
    const lock = Boolean(lockedOrders);
    const orderIds = new Set(orders.map((order) => order.id));
    const products = await this.readBy<OrderReference>(manager, 't_order_product', [['order_id', orderIds]], lock);
    const productIds = products.map((row) => row.id);
    const productKeys: Array<[string, Iterable<number>]> = [
      ['order_id', orderIds], ['order_product_id', productIds],
    ];
    const partGroups = await this.readBy<ProductReference>(manager, 't_order_part_group', productKeys, lock);
    const groupIds = partGroups.map((group) => group.id);
    const scopedGroupIds = new Set(groupIds);
    const parts = await this.readBy<PartRow>(manager, 't_order_part', [
      ['order_id', orderIds], ['part_group_id', groupIds], ['product_id', productIds],
    ], lock);
    const outsourceParts = await this.readBy<OutsourceRow>(manager, 't_outsource_part', [
      ...productKeys, ['order_part_group_id', groupIds],
    ], lock);
    const assemblyBatches = await this.readBy<ProductReference>(manager, 't_assembly_batch', productKeys, lock);
    const finishedBalances = await this.readBy<ProductReference>(manager, 't_finished_balance', productKeys, lock);
    const seedItems = await this.readBy<ItemRow>(manager, 't_finished_item', productKeys);

    // 成品写入遵守单头、父订单加锁规则。日期范围锁之后再读成品链快照，发现新增单头时执行方中止。
    const { finishedDocs, finishedItems } = await this.loadFinishedChain(manager, seedItems);
    const rows = {
      orders, products, partGroups, parts, outsourceParts, assemblyBatches, finishedBalances, finishedItems, finishedDocs,
    };

    const extraGroupIds = this.otherIds(groupIds, [
      ...parts.map((row) => row.part_group_id), ...outsourceParts.map((row) => row.order_part_group_id),
    ]);
    const extraGroups = await this.readBy<ProductReference>(
      manager, 't_order_part_group', [['id', extraGroupIds]], lock,
    );
    const groups = [...partGroups, ...extraGroups];
    const productReferences = [...groups, ...outsourceParts, ...assemblyBatches, ...finishedBalances, ...finishedItems];
    const extraProductIds = this.otherIds(productIds, [
      ...parts.map((row) => row.product_id), ...productReferences.map((row) => row.order_product_id),
    ]);
    const extraProducts = await this.readBy<OrderReference>(
      manager, 't_order_product', [['id', extraProductIds]], lock,
    );
    const productsById = new Map([...products, ...extraProducts].map((row) => [row.id, row]));
    const groupsById = new Map(groups.map((row) => [row.id, row]));
    const externalOrderIds = this.otherIds(orderIds, [
      ...extraProducts.map((row) => row.order_id), ...parts.map((row) => row.order_id),
      ...productReferences.map((row) => row.order_id),
    ]);
    const externalOrders = await this.loadOrderIdentities(manager, externalOrderIds);
    const outsideById = new Map(externalOrders.map((row) => [row.id, row.orderNo]));

    const links = new BusinessCleanupLinks();
    const nodes = new Map<Entry, string>();
    const findings = new Map<string, CleanupFinding>();
    function link(row: Entry, node: string, references: string[]) {
      nodes.set(row, node);
      links.link(node, references);
    }
    function flag(node: string, category: string, reason: string, docNo = '', originDocNo = '', outsideOrderNo = '') {
      const row = { category, orderNo: '', docNo, originDocNo, outsideOrderNo, reason };
      findings.set(JSON.stringify([node, row]), { node, row });
    }
    const addOwnership = (row: OrderReference, node: string, productId?: number, groupId?: number) => {
      const references: string[] = [];
      if (row.order_id > 0) references.push(orderNode(row.order_id));
      if (productId && productId > 0) references.push(productNode(productId));
      if (groupId && groupId > 0) references.push(groupNode(groupId));
      link(row, node, references);
    };
    const ownsProduct = (orderId: number, productId: number) =>
      orderId > 0 && productsById.get(productId)?.order_id === orderId;
    const ownsGroup = (orderId: number, productId: number, groupId: number) => {
      const group = groupsById.get(groupId);
      return ownsProduct(orderId, productId) && group?.order_product_id === productId && group.order_id === orderId;
    };
    for (const row of orders) nodes.set(row, orderNode(row.id));
    for (const row of productsById.values()) addOwnership(row, productNode(row.id));
    for (const row of groups) {
      const node = groupNode(row.id);
      addOwnership(row, node, row.order_product_id);
      if (!ownsProduct(row.order_id, row.order_product_id) ||
          (scopedGroupIds.has(row.id) && !orderIds.has(row.order_id))) {
        flag(node, '订单部件归属异常', `部件组 ID ${row.id} 的订单或产品行归属不一致`);
      }
    }
    for (const row of parts) {
      const node = `part:${row.id}`;
      addOwnership(row, node, row.product_id, row.part_group_id);
      if (!ownsGroup(row.order_id, row.product_id, row.part_group_id) || !orderIds.has(row.order_id)) {
        flag(node, '订单部件归属异常', `部件行 ID ${row.id} 的订单、产品或部件组归属不一致`);
      }
    }
    for (const row of outsourceParts) {
      const node = `outsource:${row.id}`;
      addOwnership(row, node, row.order_product_id, row.order_part_group_id);
      if (!ownsGroup(row.order_id, row.order_product_id, row.order_part_group_id) || !orderIds.has(row.order_id)) {
        flag(node, '外发归属异常', `回厂记录 ID ${row.id} 的订单、产品或部件组归属不一致`);
      }
    }
    for (const [kind, label, records] of [
      ['assembly', '装配批次', assemblyBatches], ['balance', '成品余额', finishedBalances],
    ] as const) {
      for (const row of records) {
        const node = `${kind}:${row.id}`;
        addOwnership(row, node, row.order_product_id);
        if (!ownsProduct(row.order_id, row.order_product_id) || !orderIds.has(row.order_id)) {
          flag(node, `${label}归属异常`, `${label} ID ${row.id} 的订单或产品行归属不一致`);
        }
      }
    }

    const docsById = new Map(finishedDocs.map((doc) => [doc.id, doc]));
    const itemsById = new Map(finishedItems.map((item) => [item.id, item]));
    const docsWithItems = new Set(finishedItems.map((item) => item.doc_id));
    const docNo = (id: number) => docsById.get(id)?.doc_no ?? `ID ${id}`;
    const originNo = (doc?: DocumentRow) => doc?.origin_doc_id ? docNo(doc.origin_doc_id) : '';
    for (const doc of finishedDocs) {
      const node = docNode(doc.id);
      link(doc, node, doc.origin_doc_id ? [docNode(doc.origin_doc_id)] : []);
      const origin = docsById.get(doc.origin_doc_id ?? 0);
      if (!docsWithItems.has(doc.id)) {
        flag(node, '单据归属异常', '没有可核实的明细', doc.doc_no, originNo(doc));
      }
      if (doc.biz_type === FINISHED_BIZ_TYPE.REVERSAL) {
        if (!origin || origin.biz_type === FINISHED_BIZ_TYPE.REVERSAL ||
            origin.status !== FINISHED_DOC_STATUS.CONFIRMED || doc.status !== FINISHED_DOC_STATUS.CONFIRMED ||
            origin.direction !== -doc.direction) {
          flag(node, '红字冲销异常', '红字原单、确认状态或出入方向无法核实', doc.doc_no, originNo(doc));
        }
      } else if (doc.origin_doc_id || !Object.values(FINISHED_BIZ_TYPE).some((type) => type === doc.biz_type)) {
        flag(node, '单据归属异常', '单据类型或原单归属异常', doc.doc_no, originNo(doc));
      }
    }
    for (const item of finishedItems) {
      const node = itemNode(item.id);
      addOwnership(item, node, item.order_product_id);
      links.link(node, item.origin_item_id
        ? [docNode(item.doc_id), itemNode(item.origin_item_id)] : [docNode(item.doc_id)]);
      const doc = docsById.get(item.doc_id);
      if (!doc) flag(docNode(item.doc_id), '单据归属异常', '成品单据缺失，无法核实明细归属', docNo(item.doc_id));
      const belongs = ownsProduct(item.order_id, item.order_product_id);
      if (belongs && outsideById.has(item.order_id)) {
        flag(docNode(item.doc_id), MIXED_DOCUMENT, '单据包含范围外订单的成品明细', docNo(item.doc_id),
          originNo(doc), outsideById.get(item.order_id));
      } else if (!belongs || !orderIds.has(item.order_id)) {
        flag(docNode(item.doc_id), '单据归属异常', '包含无法核实订单或产品归属的明细', docNo(item.doc_id), originNo(doc));
      }
      if (doc?.biz_type === FINISHED_BIZ_TYPE.REVERSAL) {
        const origin = itemsById.get(item.origin_item_id ?? 0);
        if (!origin || origin.doc_id !== doc.origin_doc_id || origin.order_product_id !== item.order_product_id ||
            origin.order_id !== item.order_id || origin.side !== item.side || origin.batch_no !== item.batch_no) {
          flag(docNode(item.doc_id), '红字冲销异常', '红字明细与原单不一致', docNo(item.doc_id), originNo(doc));
        }
      } else if (item.origin_item_id) {
        const origin = itemsById.get(item.origin_item_id);
        flag(docNode(item.doc_id), '红字冲销异常', '原单明细引用了其他原明细', docNo(item.doc_id),
          origin ? docNo(origin.doc_id) : originNo(doc));
      }
    }

    const rootsInRange = new Set(orders.map((order) => links.root(orderNode(order.id))));
    const findingsByRoot = new Map<string, ConflictSummary>();
    const directReport = [...findings.values()].sort((a, b) => {
      const label = (finding: CleanupFinding) => JSON.stringify(Object.values(finding.row));
      return label(a).localeCompare(label(b), 'zh-CN');
    });
    for (const finding of directReport) {
      const root = links.root(finding.node);
      if (!findingsByRoot.has(root)) findingsByRoot.set(root, finding.row);
    }
    const unbounded = [...findingsByRoot.keys()].some((root) => !rootsInRange.has(root));
    const skipped = orders.filter((order) => unbounded || findingsByRoot.has(links.root(orderNode(order.id))));
    const deletable = orders.filter((order) => !unbounded && !findingsByRoot.has(links.root(orderNode(order.id))));
    const deletionRoots = new Set(deletable.map((order) => links.root(orderNode(order.id))));
    const deletionRows: CleanupRows = { ...rows };
    for (const kind of CLEANUP_KINDS) {
      deletionRows[kind] = rows[kind].filter((row) => deletionRoots.has(links.root(nodes.get(row)!)));
    }
    // 共用单据可按订单拆分明细。混合链上的其他归属或红字异常会阻止拆分。
    const externalOrderRoots = new Set(externalOrderIds.map((id) => links.root(orderNode(id))));
    const allowSplit = selection.kind === 'productionNos' && mode === BUSINESS_CLEANUP_MODE.CASCADE_REFERENCES;
    const splitBlockers = new Map<string, ConflictSummary>();
    for (const finding of directReport) {
      if (finding.row.category === MIXED_DOCUMENT) continue;
      const root = links.root(finding.node);
      if (!splitBlockers.has(root)) splitBlockers.set(root, finding.row);
    }
    const cascadeDeletable = orders.filter((order) => {
      const root = links.root(orderNode(order.id));
      return !unbounded && (!externalOrderRoots.has(root) || (allowSplit && !splitBlockers.has(root)));
    });
    const cascadeOrderIds = new Set(cascadeDeletable.map((order) => order.id));
    const cascadeSkipped = orders.filter((order) => !cascadeOrderIds.has(order.id));
    const cascadeRoots = new Set(cascadeDeletable.map((order) => links.root(orderNode(order.id))));
    const cascadeRows: CleanupRows = { ...rows };
    for (const kind of CLEANUP_KINDS) {
      if (kind === 'finishedDocs' || kind === 'finishedItems') continue;
      cascadeRows[kind] = rows[kind].filter((row) => cascadeRoots.has(links.root(nodes.get(row)!)));
    }
    const retainedDocIds = new Set<number>();
    const deletedItemDocIds = new Set<number>();
    cascadeRows.finishedItems = finishedItems.filter((item) => {
      const root = links.root(itemNode(item.id));
      if (!cascadeRoots.has(root)) return false;
      if (externalOrderRoots.has(root) && !cascadeOrderIds.has(item.order_id)) {
        retainedDocIds.add(item.doc_id);
        return false;
      }
      deletedItemDocIds.add(item.doc_id);
      return true;
    });
    // 红字已按原单、原明细和所属产品核对，保留的红字仍有对应的原单与原明细。
    cascadeRows.finishedDocs = finishedDocs.filter((doc) =>
      cascadeRoots.has(links.root(docNode(doc.id))) && !retainedDocIds.has(doc.id),
    );
    const sharedFinishedDocCount = [...retainedDocIds].filter((id) => deletedItemDocIds.has(id)).length;
    const sharedDocNumbers = new Set(finishedDocs
      .filter((doc) => retainedDocIds.has(doc.id) && deletedItemDocIds.has(doc.id))
      .map((doc) => doc.doc_no));
    const reportSkipped = mode === BUSINESS_CLEANUP_MODE.CASCADE_REFERENCES ? cascadeSkipped : skipped;
    const report: ConflictSummary[] = [
      ...reportSkipped.map((order) => {
        const root = links.root(orderNode(order.id));
        const finding = (allowSplit ? splitBlockers.get(root) : undefined) ?? findingsByRoot.get(root);
        return {
          category: '保留订单',
          orderNo: order.orderNo,
          docNo: finding?.docNo ?? '',
          originDocNo: finding?.originDocNo ?? '',
          outsideOrderNo: finding?.outsideOrderNo ?? '',
          reason: finding?.reason ?? '无法确定冲突影响边界，本批订单均保留',
        };
      }),
      ...directReport.map(({ row }) => row.category === MIXED_DOCUMENT && sharedDocNumbers.has(row.docNo)
        ? { ...row, reason: '保留单据和范围外明细，仅删除已核实的试单明细' }
        : row),
    ];
    const hash = createHash('sha256');
    for (const kind of CLEANUP_KINDS) {
      hash.update(`${kind}\n`);
      for (const row of rows[kind]) hash.update(`${JSON.stringify(row)}\n`);
    }
    hash.update(JSON.stringify([
      extraGroups, extraProducts, externalOrders, report,
      deletable.map((row) => row.id), cascadeDeletable.map((row) => row.id),
      cascadeRows.finishedDocs.map((row) => row.id), cascadeRows.finishedItems.map((row) => row.id),
    ]));
    return {
      orders, deletable, skipped, cascadeDeletable, cascadeSkipped, rows, deletionRows, cascadeRows,
      report, externalOrderIds, externalOrders, sharedFinishedDocCount,
      unbounded, conflictCount: directReport.length, digest: hash.digest('hex'),
    };
  }

  private otherIds(known: Iterable<number>, references: number[]): number[] {
    const excluded = new Set(known);
    return [...new Set(references.filter((id) => id > 0 && !excluded.has(id)))].sort((a, b) => a - b);
  }

  private async loadFinishedChain(manager: EntityManager, seeds: ItemRow[]) {
    const docs = new Map<number, DocumentRow>();
    const items = new Map(seeds.map((item) => [item.id, item]));
    const visitedDocs = new Set<number>();
    const visitedItems = new Set<number>();
    let pendingDocs = new Set(seeds.map((row) => row.doc_id));
    let pendingItems = new Set(seeds.flatMap((row) => row.origin_item_id ? [row.id, row.origin_item_id] : [row.id]));
    // 单头和明细原单关系双向追查，包含已缺失的锚点 ID，直到没有新的引用。
    while (pendingDocs.size || pendingItems.size) {
      const docIds = [...pendingDocs];
      const itemIds = [...pendingItems];
      docIds.forEach((id) => visitedDocs.add(id));
      itemIds.forEach((id) => visitedItems.add(id));
      pendingDocs = new Set();
      pendingItems = new Set();
      const docsFound = await this.readBy<DocumentRow>(manager, 't_finished_doc', [
        ['id', docIds], ['origin_doc_id', docIds],
      ]);
      const itemsFound = await this.readBy<ItemRow>(manager, 't_finished_item', [
        ['doc_id', docIds], ['id', itemIds], ['origin_item_id', itemIds],
      ]);
      for (const doc of docsFound) {
        docs.set(doc.id, doc);
        if (!visitedDocs.has(doc.id)) pendingDocs.add(doc.id);
        if (doc.origin_doc_id && !visitedDocs.has(doc.origin_doc_id)) pendingDocs.add(doc.origin_doc_id);
      }
      for (const item of itemsFound) {
        items.set(item.id, item);
        if (!visitedDocs.has(item.doc_id)) pendingDocs.add(item.doc_id);
        if (!visitedItems.has(item.id)) pendingItems.add(item.id);
        if (item.origin_item_id && !visitedItems.has(item.origin_item_id)) pendingItems.add(item.origin_item_id);
      }
    }
    return {
      finishedDocs: [...docs.values()].sort((a, b) => a.id - b.id),
      finishedItems: [...items.values()].sort((a, b) => a.id - b.id),
    };
  }
}
