import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { EntityManager } from 'typeorm';
import { StocktakeLedger } from '@hb-oms/shared';

export type InventoryLedger = StocktakeLedger | 'unassigned';
type InventoryLock = InventoryLedger | 'assembly';
export const STOCKTAKE_SHUTDOWN_LOCKS = ['assembly', 'dull', 'finished', 'part', 'unassigned'] as const;
export const SQL_TIME_FORMAT = '%Y-%m-%d %H:%i:%s.%f';

function key(fields: Array<string | number>): string {
  const canonical = fields.map((value) => typeof value === 'number' ? value :
    value.trim().normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase());
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function finishedInventoryKey(productId: number, side: string, batch: string): string {
  return key([productId, side || '', batch || '']);
}

export function partInventoryKey(row: {
  partType: string; side: string; itemNo: string; railSection: string;
  productType: string; materialThickness: string; dimensionMm: number;
}): string {
  return key([row.partType, row.side, row.itemNo, row.railSection, row.productType, row.materialThickness, row.dimensionMm]);
}

export function batchInventoryKey(id: number): string {
  return key([id]);
}

export function inventorySecond(value: string): string {
  const wallTime = value.trim().replace('T', ' ');
  const date = new Date(wallTime.replace(' ', 'T') + '+08:00');
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(wallTime)
    || !Number.isFinite(date.getTime())
    || new Date(date.getTime() + 28_800_000).toISOString().slice(0, 19).replace('T', ' ') !== wallTime
    || date.getTime() >= Math.floor(Date.now() / 1000) * 1000 + 1000) {
    throw new BadRequestException('实际时间须使用北京时间，精确到秒，且不能晚于当前时间');
  }
  return wallTime;
}

export interface InventoryEventInput {
  ledger: InventoryLedger;
  stockKey: string;
  sourceRef: string;
  unit: string;
  bookDelta: number;
  physicalDelta: number;
  effectiveAt?: string;
  occurredAt?: string | null;
}

@Injectable()
export class InventoryEventsService {
  async lock(manager: EntityManager, ledgers: readonly InventoryLock[], exclusive = false) {
    for (const ledger of [...new Set(ledgers)].sort()) {
      const rows = await manager.query(
        'SELECT ledger FROM t_stocktake_guard WHERE ledger = ? ' + (exclusive ? 'FOR UPDATE' : 'FOR SHARE'),
        [ledger],
      );
      if (!rows.length) throw new ConflictException('库存盘点表尚未初始化，请先执行数据库迁移');
    }
  }

  async now(manager: EntityManager): Promise<string> {
    const [row] = await manager.query('SELECT DATE_FORMAT(NOW(6), ?) AS currentTime', [SQL_TIME_FORMAT]);
    return row.currentTime;
  }

  async frozenShutdownId(manager: EntityManager, ownTaskId?: number): Promise<number | null> {
    const [active] = await manager.query(
      `SELECT h.id FROM t_stocktake_shutdown h WHERE h.active_slot = 1 AND h.resumed_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM t_stocktake s WHERE s.id = ? AND s.shutdown_id = h.id) FOR SHARE`,
      [ownTaskId ?? 0],
    );
    return active ? Number(active.id) : null;
  }

  async assertNoShutdown(manager: EntityManager, ownTaskId?: number) {
    const id = await this.frozenShutdownId(manager, ownTaskId);
    if (id !== null) throw new ConflictException(`停产盘点（批次 ${id}）正在现场清点，请在恢复收发和装配后再操作`);
  }

  async assertWritable(
    manager: EntityManager, ledger: InventoryLedger, keys: string[], ownTaskId?: number,
  ) {
    await this.assertNoShutdown(manager, ownTaskId);
    const filter = keys.length ? 'OR l.stock_key IN (?)' : '';
    const [frozen] = await manager.query(
      `SELECT s.doc_no AS docNo FROM t_stocktake s
       LEFT JOIN t_stocktake_line l ON l.stocktake_id = s.id
       WHERE s.ledger = ? AND s.id <> ? AND s.state IN ('count', 'review')
         AND s.movement_policy = 'freeze' AND (s.full_scope = 1 ${filter}) LIMIT 1`,
      keys.length ? [ledger, ownTaskId ?? 0, keys] : [ledger, ownTaskId ?? 0],
    );
    if (frozen) throw new ConflictException(`库存正在盘点（${frozen.docNo}），请在确认库存调整或取消盘点后再操作`);
  }

  async append(manager: EntityManager, event: InventoryEventInput): Promise<string> {
    const result = await manager.query(
      `INSERT INTO t_inventory_event
         (ledger, stock_key, source_ref, unit, book_delta, physical_delta, effective_at, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, NOW(6)), ?)`,
      [event.ledger, event.stockKey, event.sourceRef, event.unit, event.bookDelta, event.physicalDelta,
        event.effectiveAt ?? null, event.occurredAt ?? null],
    );
    return String(result.insertId);
  }
}
