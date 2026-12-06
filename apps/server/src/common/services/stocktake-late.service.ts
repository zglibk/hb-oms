import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { isSystemAdministrator } from '@hb-oms/shared';
import { createHash } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { CurrentUserPayload } from '../decorators/current-user.decorator';
import { businessToday } from '../utils/date-range.util';
import { compareMovementToCount } from '../utils/stocktake-time.util';
import { InventoryLedger, SQL_TIME_FORMAT } from './inventory-events.service';

export interface LateMovement {
  stockKey: string;
  occurredAt: string;
  delta: number;
}

export interface LateCorrection {
  lineId: number;
  taskId: number;
  docNo: string;
  stockKey: string;
  delta: number;
  priorDelta: number;
  source: Record<string, unknown>;
}

const checksum = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// 与 countTimeOrderKey 一致：库中的整秒表示顺序待核实，求最早点数和最晚点数前先调整它的排序。
const COUNT_ORDER = `REPLACE(DATE_FORMAT(c.counted_at, '${SQL_TIME_FORMAT}'), '.000000', '.500000')`;

@Injectable()
export class StocktakeLateService {
  async preview(manager: EntityManager, ledger: InventoryLedger, movements: LateMovement[]) {
    const byKey = new Map<string, LateCorrection>();
    const affected = new Map<number, LateCorrection>();
    for (const movement of movements) {
      const candidates: Array<{
        lineId: number; taskId: number; docNo: string; stockKey: string; firstCount: string; lastCount: string;
        currentDelta: number; source: Record<string, unknown>;
      }> = await manager.query(
        `SELECT l.id AS lineId, s.id AS taskId, s.doc_no AS docNo, l.stock_key AS stockKey,
          l.source_snapshot AS source,
          MIN(${COUNT_ORDER}) AS firstCount, MAX(${COUNT_ORDER}) AS lastCount,
          COALESCE((SELECT SUM(p.delta) FROM t_stocktake_posting p WHERE p.line_id = l.id), 0) AS currentDelta
         FROM t_stocktake_line l JOIN t_stocktake s ON s.id = l.stocktake_id
         JOIN t_stocktake_count c ON c.line_id = l.id AND c.round_no = l.round_no
          AND c.stage = IF(EXISTS (SELECT 1 FROM t_stocktake_count rc WHERE rc.line_id = l.id
            AND rc.round_no = l.round_no AND rc.stage = 'recount'), 'recount', 'initial')
          AND NOT EXISTS (SELECT 1 FROM t_stocktake_count newer WHERE newer.line_id = c.line_id
            AND newer.round_no = c.round_no AND newer.stage = c.stage AND newer.location = c.location AND newer.id > c.id)
         WHERE s.ledger = ? AND s.state = 'posted' AND l.stock_key = ?
          AND NOT EXISTS (SELECT 1 FROM t_stocktake_posting p WHERE p.line_id = l.id AND p.action = 'reverse')
         GROUP BY l.id, s.id, s.doc_no, l.stock_key, l.source_snapshot
         HAVING LEFT(lastCount, 19) >= LEFT(?, 19) ORDER BY firstCount, s.id`,
        [ledger, movement.stockKey, movement.occurredAt],
      );
      const checkpoints = candidates.filter(checkpoint => compareMovementToCount(movement.occurredAt, checkpoint.lastCount) <= 0);
      for (const checkpoint of checkpoints) {
        const existing = affected.get(checkpoint.lineId);
        if (!existing) affected.set(checkpoint.lineId, {
          ...checkpoint, priorDelta: Number(checkpoint.currentDelta), delta: 0,
        });
      }
      if (!checkpoints.length) continue;
      const first = checkpoints.find(checkpoint => compareMovementToCount(movement.occurredAt, checkpoint.firstCount) < 0);
      if (!first) {
        throw new BadRequestException(
          `实际收发时间与 ${checkpoints[0].docNo} 的分位置点数时段相交，请核实时间或完成该批的新盘点后重试`,
        );
      }
      // 实盘已覆盖这笔实物变化。第一张有效盘点承担补偿，净额传入后续盘点底账。
      const anchor = affected.get(first.lineId)!;
      anchor.delta -= movement.delta;
      byKey.set(`${first.stockKey}:${first.lineId}`, anchor);
    }
    const rows = [...affected.values()];
    return {
      rows, corrections: [...byKey.values()].filter((row) => row.delta !== 0),
      version: checksum([ledger, movements, rows]),
    };
  }

  authorize<T extends { rows: LateCorrection[]; version: string }>(
    preview: T, version: string | undefined, user: CurrentUserPayload,
  ) {
    if (!preview.rows.length) return preview;
    if (!isSystemAdministrator(user.username, user.roleCodes) && !user.permissions.includes('stocktake:post')) {
      throw new ForbiddenException('该单据影响已完成的盘点，请由具备「确认库存调整」权限的人员核对补单差异');
    }
    if (version !== preview.version) {
      throw new ConflictException({
        message: '该单据影响已完成的盘点，请预览补单净差后确认',
        errors: preview.rows.map((row) => `${row.docNo} 第 ${row.lineId} 行，本次盘点更正 ${row.delta}`),
      });
    }
    return preview;
  }

  async record(
    manager: EntityManager, ledger: InventoryLedger, row: LateCorrection,
    sourceRef: string, eventRef: string, user: CurrentUserPayload,
  ) {
    await manager.query(
      `INSERT INTO t_stocktake_posting (line_id, action, event_ref, ledger, source_ref, delta, posting_date, operator_id)
      VALUES (?, 'correct', ?, ?, ?, ?, ?, ?)`,
      [row.lineId, eventRef, ledger, sourceRef, row.delta, businessToday(), user.id],
    );
  }
}
