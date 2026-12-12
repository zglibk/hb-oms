import { BadRequestException, Injectable } from '@nestjs/common';
import {
  DULL_STOCK_PRODUCT_PART_OPTIONS, PART_TYPE_OPTIONS, PRODUCT_TYPE_OPTIONS, RAIL_SECTION_OPTIONS, SIDE_OPTIONS, STOCKTAKE_MAX_SCOPE_ROWS,
  UNLINKED_CUSTOMER_CODE, type StocktakeLedger,
} from '@hb-oms/shared';
import { EntityManager } from 'typeorm';
import { CustomerDisplayService, orderCustomerCodeSql } from '../../common/services/customer-display.service';
import { ProductSnapshotService } from '../../common/services/product-snapshot.service';
import { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { batchInventoryKey, finishedInventoryKey, InventoryEventsService, InventoryLedger, partInventoryKey } from '../../common/services/inventory-events.service';
import { FinishedStockService } from '../finished-stock/finished-stock.service';
import { PartStockService } from '../part-stock/part-stock.service';
import { DullStockService } from '../dull-stock/dull-stock.service';
import { splitSearchKeywords, keywordContainsSql } from '../../common/utils/keyword-search.util';

export interface StockIdentity {
  id: number;
  stockKey: string;
  qty: number;
  unit: string;
  itemNo: string;
  productName: string;
  side: string;
  dimensionMm: number;
  batchNo?: string;
  orderProductId?: number;
  orderNo?: string;
  productionNo?: string;
  customerName?: string;
  partType?: string;
  railSection?: string;
  productType?: string;
  materialThickness?: string;
  productPart?: string;
  source?: string;
}

const CANDIDATES = {
  finished: {
    table: 't_finished_balance',
    qty: 'quantity',
    select: `id, quantity AS qty, 'piece' AS unit, item_no AS itemNo, product_name AS productName,
      order_product_id AS orderProductId, side, batch_no AS batchNo, dimension_mm AS dimensionMm`,
    filter: 'order_product_id > 0',
    key: (row: StockIdentity) => finishedInventoryKey(row.orderProductId!, row.side, row.batchNo!),
  },
  part: {
    table: 't_part_balance',
    qty: 'quantity',
    select: `id, quantity AS qty, 'piece' AS unit, item_no AS itemNo, '' AS productName, side,
      part_type AS partType, rail_section AS railSection, product_type AS productType,
      material_thickness AS materialThickness, dimension_mm AS dimensionMm`,
    filter: '1 = 1',
    key: (row: StockIdentity) => partInventoryKey({
      ...row, partType: row.partType!, railSection: row.railSection!,
      productType: row.productType!, materialThickness: row.materialThickness!,
    }),
  },
  dull: {
    table: 't_dull_stock',
    qty: 'balance_qty',
    select: `id, balance_qty AS qty, unit, item_no AS itemNo, product_name AS productName, product_part AS productPart, side,
      dimension_mm AS dimensionMm, production_no AS source`,
    filter: '1 = 1',
    key: (row: StockIdentity) => batchInventoryKey(row.id),
  },
};

interface CandidateFilters {
  ids?: number[];
  onlyPositive?: boolean;
  onlyNonZero?: boolean;
  keyword?: string;
  keywords?: string;
  productName?: string;
  productionNo?: string;
  orderNo?: string;
  customerName?: string;
  customerCode?: string;
  batchNo?: string;
  side?: string;
  dimensionMm?: number;
  partType?: string;
  materialThickness?: string;
  railSection?: string;
  productType?: string;
}

const customerCodeForDisplay = `COALESCE(${orderCustomerCodeSql()}, IF(NULLIF(TRIM(o.customer_name), '') IS NULL, '', ?))`;

function orderMatches(table: string, predicate: string) {
  return `EXISTS (
    SELECT 1 FROM t_order_product p JOIN t_order o ON o.id = p.order_id
    WHERE p.id = ${table}.order_product_id AND (${predicate})
  )`;
}

function appendCandidateKeywords(
  ledger: StocktakeLedger, terms: string[], useCustomerCode: boolean, conditions: string[], params: unknown[],
) {
  const columns = ['item_no', 'side', "CONCAT(NULLIF(dimension_mm, 0), 'mm')"];
  const labels: Array<[typeof SIDE_OPTIONS, string]> = [[SIDE_OPTIONS, 'side = ?']];
  if (ledger === 'part') {
    columns.push('part_type', 'rail_section', 'product_type', 'material_thickness');
    labels.push(
      [PART_TYPE_OPTIONS, 'part_type = ?'],
      [RAIL_SECTION_OPTIONS, 'rail_section = ?'],
      [PRODUCT_TYPE_OPTIONS, 'FIND_IN_SET(?, product_type) > 0'],
    );
  } else {
    columns.push('product_name', ledger === 'finished' ? 'batch_no' : 'production_no');
    if (ledger === 'dull') {
      columns.push('product_part');
      labels.push([DULL_STOCK_PRODUCT_PART_OPTIONS, 'product_part = ?']);
    }
  }
  const textMatches = columns.map((column) => keywordContainsSql(column));
  const orderColumns = ['o.production_no', 'o.order_no', useCustomerCode ? customerCodeForDisplay : 'o.customer_name'];
  const orderMatch = orderMatches(CANDIDATES[ledger].table, orderColumns.map((column) => keywordContainsSql(column)).join(' OR '));

  for (const term of terms) {
    const matches = [...textMatches];
    params.push(...columns.map(() => term));
    // 同时匹配表格上的中文标签与字段代码。
    for (const [options, predicate] of labels) {
      for (const { label, value } of options) {
        if (!label.includes(term)) continue;
        matches.push(predicate);
        params.push(value);
      }
    }
    if (ledger === 'finished') {
      matches.push(orderMatch);
      params.push(...orderColumns.map(() => term));
      if (useCustomerCode) params.push(UNLINKED_CUSTOMER_CODE);
    }
    conditions.push(`(${matches.join(' OR ')})`);
  }
}

async function candidateWhere(ledger: StocktakeLedger, filters: CandidateFilters, customers: CustomerDisplayService) {
  const { filter, qty, table } = CANDIDATES[ledger];
  const conditions = [filter];
  const params: unknown[] = [];
  if (filters.ids?.length) {
    conditions.push('id IN (?)');
    params.push(filters.ids);
  }
  if (filters.onlyPositive) conditions.push(`${qty} > 0`);
  else if (filters.onlyNonZero) conditions.push(`${qty} <> 0`);
  if (filters.keyword?.trim()) {
    conditions.push('item_no LIKE ?');
    params.push(`%${filters.keyword.trim()}%`);
  }
  const batchNo = filters.batchNo?.trim();
  if (batchNo) {
    if (ledger !== 'finished') throw new BadRequestException('仅成品库存支持按批次筛选');
    conditions.push('batch_no = ?');
    params.push(batchNo);
  }
  if (filters.side === 'none') {
    conditions.push("COALESCE(side, '') NOT IN ('left', 'right')");
  } else if (filters.side) {
    conditions.push('side = ?');
    params.push(filters.side);
  }
  if (filters.dimensionMm !== undefined) {
    conditions.push('dimension_mm = ?');
    params.push(filters.dimensionMm);
  }
  if (ledger === 'part') {
    for (const [column, value] of [
      ['part_type', filters.partType], ['material_thickness', filters.materialThickness], ['rail_section', filters.railSection],
    ] as const) {
      if (!value?.trim()) continue;
      conditions.push(`${column} = ?`);
      params.push(value.trim());
    }
    if (filters.productType) {
      conditions.push('FIND_IN_SET(?, product_type) > 0');
      params.push(filters.productType);
    }
  } else if (filters.productName?.trim()) {
    conditions.push(keywordContainsSql('product_name'));
    params.push(filters.productName.trim());
  }
  if (ledger === 'dull' && filters.productionNo?.trim()) {
    conditions.push(keywordContainsSql('production_no'));
    params.push(filters.productionNo.trim());
  }
  if (ledger === 'finished') {
    // 这里只根据订单字段判断是否命中，候选行的展示快照仍由 ProductSnapshotService 补齐。
    const orderConditions: string[] = [];
    for (const [column, value] of [
      ['o.production_no', filters.productionNo], ['o.order_no', filters.orderNo], ['o.customer_name', filters.customerName],
    ] as const) {
      if (!value?.trim()) continue;
      orderConditions.push(keywordContainsSql(column));
      params.push(value.trim());
    }
    if (filters.customerCode?.trim()) {
      orderConditions.push(`BINARY ${customerCodeForDisplay} = BINARY ?`);
      params.push(UNLINKED_CUSTOMER_CODE, filters.customerCode.trim());
    }
    if (orderConditions.length) {
      conditions.push(orderMatches(table, orderConditions.join(' AND ')));
    }
  }
  const terms = splitSearchKeywords(filters.keywords);
  if (terms.length) {
    const useCustomerCode = ledger === 'finished' && await customers.hidden();
    appendCandidateKeywords(ledger, terms, useCustomerCode, conditions, params);
  }
  return { where: conditions.join(' AND '), params };
}

export interface StocktakeAdjustment {
  lineId: number;
  source: StockIdentity;
  delta: number;
  reason: string;
  targetLedger: InventoryLedger;
  sourceRef?: string;
}

@Injectable()
export class StocktakeStockService {
  constructor(
    private readonly finished: FinishedStockService,
    private readonly part: PartStockService,
    private readonly dull: DullStockService,
    private readonly inventory: InventoryEventsService,
    private readonly products: ProductSnapshotService,
    private readonly customers: CustomerDisplayService,
  ) {}

  async candidates(
    manager: EntityManager, ledger: StocktakeLedger,
    options: CandidateFilters & { page?: number; pageSize?: number } = {},
  ) {
    const config = CANDIDATES[ledger];
    const { where, params } = await candidateWhere(ledger, options, this.customers);
    const sql = `SELECT ${config.select} FROM ${config.table} WHERE ${where} ORDER BY id`;
    const [count] = options.pageSize
      ? await manager.query(`SELECT COUNT(*) AS total FROM ${config.table} WHERE ${where}`, params)
      : [undefined];
    const rows: StockIdentity[] = options.pageSize
      ? await manager.query(sql + ' LIMIT ? OFFSET ?', [...params, options.pageSize, ((options.page ?? 1) - 1) * options.pageSize])
      : await manager.query(sql, params);
    const snapshots = ledger === 'finished' && rows.length
      ? await this.products.load(manager, rows.map((row) => row.orderProductId!), { includeCancelledOrder: true })
      : new Map();
    const list = rows.map((row) => {
      const snap = row.orderProductId ? snapshots.get(row.orderProductId) : undefined;
      return { ...row, orderNo: snap?.orderNo, productionNo: snap?.productionNo, customerName: snap?.customerName,
        stockKey: config.key(row) };
    });
    return { list, total: Number(count?.total ?? rows.length) };
  }

  async candidateIds(manager: EntityManager, ledger: StocktakeLedger, filters: Omit<CandidateFilters, 'ids' | 'onlyPositive'>) {
    const { where, params } = await candidateWhere(ledger, filters, this.customers);
    const rows: Array<{ id: number }> = await manager.query(
      `SELECT id FROM ${CANDIDATES[ledger].table} WHERE ${where} ORDER BY id LIMIT ?`,
      [...params, STOCKTAKE_MAX_SCOPE_ROWS + 1],
    );
    if (rows.length > STOCKTAKE_MAX_SCOPE_ROWS) {
      throw new BadRequestException(`一次抽盘最多选择 ${STOCKTAKE_MAX_SCOPE_ROWS} 行，请缩小查询范围`);
    }
    return rows.map(({ id }) => id);
  }

  async apply(
    manager: EntityManager, user: CurrentUserPayload, taskId: number, rows: StocktakeAdjustment[], reversing = false,
  ) {
    const refs = new Map<number, string>();
    const finished = rows.filter((row) => row.targetLedger === 'finished');
    if (finished.length) {
      const batch = finished.map((row) => ({
        orderProductId: row.source.orderProductId!, side: row.source.side, batchNo: row.source.batchNo ?? '',
        delta: row.delta, reason: row.reason,
        originItemId: reversing ? Number(row.sourceRef?.split(':')[1]) : undefined,
      }));
      const written = await this.finished.postStocktakeAdjustment(manager, taskId, user, batch);
      for (const entry of written) refs.set(finished[batch.findIndex((row) => row === entry.row)].lineId, entry.sourceRef);
    }

    for (const row of rows) {
      if (row.targetLedger === 'part') {
        const dim = row.source;
        const result = await this.part.adjustInTx(manager, {
          itemNo: dim.itemNo, partType: dim.partType!, side: dim.side, railSection: dim.railSection!,
          productType: dim.productType!, materialThickness: dim.materialThickness!,
          dimensionMm: dim.dimensionMm, delta: row.delta, reason: row.reason,
        }, user, { id: taskId, reverse: reversing });
        refs.set(row.lineId, `flow:${result.flowId}`);
      } else if (row.targetLedger === 'dull') {
        const id = row.sourceRef?.startsWith('batch:') ? Number(row.sourceRef.split(':')[1]) : row.source.id;
        const result = await this.dull.postStocktakeAdjustment(
          manager, user, taskId, row.delta, row.reason, id || null, row.source,
        );
        refs.set(row.lineId, `batch:${result.dullId}:${result.sourceRef}`);
      } else if (row.targetLedger === 'unassigned') {
        refs.set(row.lineId, await this.applyUnassigned(manager, taskId, row, reversing));
      }
    }
    return refs;
  }

  private async applyUnassigned(manager: EntityManager, taskId: number, row: StocktakeAdjustment, reversing: boolean) {
    await this.inventory.assertWritable(manager, 'unassigned', [], taskId);
    let id: number;
    if (reversing) {
      id = Number(row.sourceRef?.split(':')[1]);
      const result = await manager.query(
        'UPDATE t_unassigned_finished_stock SET balance_qty = balance_qty + ? WHERE id = ? AND balance_qty + ? >= 0',
        [row.delta, id, row.delta],
      );
      if (!result.affectedRows) throw new BadRequestException('无订单成品结存不足，无法冲销');
    } else {
      const result = await manager.query(
        'INSERT INTO t_unassigned_finished_stock (origin_line_id, stock_snapshot, balance_qty) VALUES (?, ?, ?)',
        [row.lineId, JSON.stringify(row.source), row.delta],
      );
      id = Number(result.insertId);
    }
    await this.inventory.append(manager, {
      ledger: 'unassigned', stockKey: batchInventoryKey(id), sourceRef: `${reversing ? 'reverse' : 'gain'}:${row.lineId}`,
      unit: 'piece', bookDelta: row.delta, physicalDelta: 0,
    });
    return `batch:${id}`;
  }
}
