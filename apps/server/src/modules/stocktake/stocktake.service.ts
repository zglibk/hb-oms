import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { STOCKTAKE_LEDGER, STOCKTAKE_POLICY, STOCKTAKE_STATE, normalizeStocktakeLocation as normalizeLocation, type StocktakeLedger, type StocktakePolicy } from '@hb-oms/shared';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { IdempotencyService } from '../../common/services/idempotency.service';
import { InventoryEventsService, inventorySecond, SQL_TIME_FORMAT, STOCKTAKE_SHUTDOWN_LOCKS, type InventoryLedger } from '../../common/services/inventory-events.service';
import { auditDisplayName } from '../../common/utils/audit.util';
import { assertNotBefore, businessToday } from '../../common/utils/date-range.util';
import {
  CreateStocktakeDto, CreateStocktakeFoundDto, PostStocktakeDto, QueryStocktakeCandidatesDto, QueryStocktakeDto, QueryStocktakeRegisterDto,
  ReverseStocktakeDto, SaveStocktakeCountsDto, StartStocktakeDto, StartStocktakeShutdownDto, UpdateStocktakeLineDto, UpdateStocktakeSettingsDto,
} from './dto/stocktake.dto';
import { evaluateCounts, latestCounts, RecordedCount, StocktakeEvent } from './stocktake-count.util';
import { splitSearchKeywords, keywordContainsSql as textMatch } from '../../common/utils/keyword-search.util';
import { StockIdentity, StocktakeAdjustment, StocktakeStockService } from './stocktake-stock.service';
import { NumberGeneratorService } from '../../common/services/number-generator.service';

interface Task {
  id: number;
  docNo: string;
  ledger: StocktakeLedger;
  state: string;
  fullScope: number;
  policy: StocktakePolicy;
  separateRecount: number;
  shutdownId: number | null;
  cutoffAt: string | null;
  postedAt: string | null;
  creatorId: number;
  deletable: number;
  remark: string;
}

interface Line {
  id: number;
  stockKey: string;
  sourceId: number | null;
  source: StockIdentity;
  unit: string;
  bookQty: number;
  basisAt: string;
  basisEventId: string;
  version: number;
  roundNo: number;
  reason: string | null;
  disposition: string | null;
  linkedLineId: number | null;
  finalDelta: number | null;
  postedBookQty: number | null;
  postedActualQty: number | null;
}

interface Posting {
  id: string;
  lineId: number;
  ledger: InventoryLedger;
  sourceRef: string;
  action: string;
  delta: number;
  postingDate: string;
}

// 当前轮次的已盘行数只用于显示进度。删除资格必须检查所有轮次，包括录入为 0 的位置。
const DELETABLE = `s.posted_at IS NULL AND (s.state = 'cancelled' OR (s.state = 'draft' AND s.cutoff_at IS NULL))
  AND NOT EXISTS (SELECT 1 FROM t_stocktake_line l WHERE l.stocktake_id = s.id AND (
    s.state = 'draft' OR l.final_delta IS NOT NULL
    OR EXISTS (SELECT 1 FROM t_stocktake_count c WHERE c.line_id = l.id)
    OR EXISTS (SELECT 1 FROM t_stocktake_posting p WHERE p.line_id = l.id)
    OR EXISTS (SELECT 1 FROM t_unassigned_finished_stock u WHERE u.origin_line_id = l.id)
    OR EXISTS (SELECT 1 FROM t_stocktake_line child WHERE child.linked_line_id = l.id AND child.stocktake_id <> s.id)
  ))`;
const TASK_COLUMNS = `s.id, s.doc_no AS docNo, s.ledger, s.state, s.full_scope AS fullScope, (${DELETABLE}) AS deletable,
  s.movement_policy AS policy, s.separate_recount AS separateRecount, s.shutdown_id AS shutdownId, s.remark,
  s.creator_id AS creatorId, s.creator_name AS creatorName,
  DATE_FORMAT(s.created_at, '${SQL_TIME_FORMAT}') AS createdAt,
  DATE_FORMAT(s.cutoff_at, '${SQL_TIME_FORMAT}') AS cutoffAt,
  DATE_FORMAT(s.posted_at, '${SQL_TIME_FORMAT}') AS postedAt`;

const LINE_COLUMNS = `l.id, l.stock_key AS stockKey, l.source_id AS sourceId, l.source_snapshot AS source,
  l.unit, l.book_qty AS bookQty, DATE_FORMAT(l.basis_at, '${SQL_TIME_FORMAT}') AS basisAt,
  CAST(l.basis_event_id AS CHAR) AS basisEventId, l.version, l.round_no AS roundNo, l.reason, l.disposition,
  l.linked_line_id AS linkedLineId, l.final_delta AS finalDelta,
  l.posted_book_qty AS postedBookQty, l.posted_actual_qty AS postedActualQty`;

const POST_COLUMNS = `CAST(p.id AS CHAR) AS id, p.line_id AS lineId, p.ledger, p.source_ref AS sourceRef,
  p.action, p.delta, DATE_FORMAT(p.posting_date, '%Y-%m-%d') AS postingDate`;

const REGISTER_QUERIES = {
  pending: {
    key: 'l.id',
    snapshot: 'l.source_snapshot',
    columns: 'l.final_delta AS qty',
    from: 'FROM t_stocktake_line l JOIN t_stocktake s ON s.id = l.stocktake_id',
    where: `s.state = 'posted' AND l.disposition = 'pending' AND l.final_delta > 0
      AND NOT EXISTS (
        SELECT 1 FROM t_stocktake_line child JOIN t_stocktake task ON task.id = child.stocktake_id
        WHERE JSON_UNQUOTE(JSON_EXTRACT(child.source_snapshot, '$.originLineId')) = CAST(l.id AS CHAR)
          AND task.state = 'posted' AND child.disposition <> 'pending'
          AND (child.disposition = 'linked' OR NOT EXISTS (
            SELECT 1 FROM t_stocktake_posting reversal WHERE reversal.line_id = child.id AND reversal.action = 'reverse'
          ))
      )`,
  },
  unassigned: {
    key: 'u.id',
    snapshot: 'u.stock_snapshot',
    columns: `u.balance_qty AS balanceQty, l.final_delta AS qty, DATE_FORMAT(u.created_at, '${SQL_TIME_FORMAT}') AS createdAt`,
    from: `FROM t_unassigned_finished_stock u JOIN t_stocktake_line l ON l.id = u.origin_line_id
      JOIN t_stocktake s ON s.id = l.stocktake_id`,
    where: '1 = 1',
  },
};

function decodeJson<T>(value: string | T): T {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

function appendKeywordConditions(
  keyword: string | undefined, columns: string[], conditions: string[], params: Array<string | number>,
) {
  const terms = splitSearchKeywords(keyword);
  const matchAnyColumn = `(${columns.map((column) => textMatch(column)).join(' OR ')})`;
  // 每个词可以命中任一字段，各词组与其他筛选条件一并取交集。
  for (const term of terms) {
    conditions.push(matchAnyColumn);
    params.push(...columns.map(() => term));
  }
}

@Injectable()
export class StocktakeService {
  constructor(
    private readonly db: DataSource,
    private readonly inventory: InventoryEventsService,
    private readonly stock: StocktakeStockService,
    private readonly numbers: NumberGeneratorService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async list(query: QueryStocktakeDto) {
    const { page, pageSize } = query;
    const clauses = ['1 = 1'];
    const params: Array<string | number> = [];
    if (query.shutdown != null) clauses.push(query.shutdown ? 's.shutdown_id IS NOT NULL' : 's.shutdown_id IS NULL');
    if (query.fullScope != null) {
      clauses.push('s.full_scope = ?');
      params.push(Number(query.fullScope));
    }
    for (const [field, value] of [
      [textMatch('s.doc_no'), query.docNo?.trim()],
      ['s.ledger = ?', query.ledger], ['s.state = ?', query.state],
      ['s.created_at >= ?', query.dateFrom], ['s.created_at < DATE_ADD(?, INTERVAL 1 DAY)', query.dateTo],
    ]) {
      if (value) { clauses.push(field!); params.push(value); }
    }
    appendKeywordConditions(query.keyword, ['s.doc_no', 's.creator_name', 's.remark'], clauses, params);
    const where = clauses.join(' AND ');
    const [count] = await this.db.query(`SELECT COUNT(*) AS total FROM t_stocktake s WHERE ${where}`, params);
    const rows: Array<Task & { lineCount: number | string; countedCount: number | string }> = await this.db.query(
      `SELECT ${TASK_COLUMNS},
        (SELECT COUNT(*) FROM t_stocktake_line l WHERE l.stocktake_id = s.id) AS lineCount,
        (SELECT COUNT(DISTINCT c.line_id) FROM t_stocktake_count c JOIN t_stocktake_line l
          ON l.id = c.line_id AND l.round_no = c.round_no WHERE l.stocktake_id = s.id AND c.stage = 'initial') AS countedCount
       FROM t_stocktake s WHERE ${where} ORDER BY s.id DESC LIMIT ? OFFSET ?`,
      [...params, pageSize, (page - 1) * pageSize],
    );
    const list = rows.map(row => ({
      ...row, deletable: Number(row.deletable), lineCount: Number(row.lineCount), countedCount: Number(row.countedCount),
    }));
    return { list, total: Number(count.total), page, pageSize };
  }

  candidates(query: QueryStocktakeCandidatesDto) {
    return this.stock.candidates(this.db.manager, query.ledger, query);
  }

  candidateIds(query: QueryStocktakeCandidatesDto) {
    return this.stock.candidateIds(this.db.manager, query.ledger, query);
  }

  async settings(manager = this.db.manager) {
    const [row] = await manager.query('SELECT movement_policy AS movementPolicy, separate_recount AS separateRecount FROM t_stocktake_settings WHERE id = 1');
    return { movementPolicy: row.movementPolicy as StocktakePolicy, separateRecount: Boolean(row.separateRecount) };
  }

  async updateSettings(dto: UpdateStocktakeSettingsDto) {
    await this.db.query('UPDATE t_stocktake_settings SET movement_policy = ?, separate_recount = ? WHERE id = 1',
      [dto.movementPolicy, Number(dto.separateRecount)]);
    return this.settings();
  }

  create(dto: CreateStocktakeDto, user: CurrentUserPayload) {
    return this.db.transaction((manager) => this.createTask(manager, dto, user));
  }

  private async createTask(manager: EntityManager, dto: CreateStocktakeDto, user: CurrentUserPayload, shutdownId: number | null = null) {
    const docNo = await this.numbers.generate('STK', manager);
    const result = await manager.query(
      `INSERT INTO t_stocktake (doc_no, ledger, full_scope, remark, creator_id, creator_name, shutdown_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [docNo, dto.ledger, Number(dto.fullScope), dto.remark?.trim() ?? '', user.id, auditDisplayName(user), shutdownId],
    );
    return { id: Number(result.insertId), docNo };
  }

  async currentShutdown() {
    const rows: Array<{
      id: number; reason: string; startedAt: string; startedByName: string; resumedAt: string | null; resumedByName: string | null;
      deletedTaskCount: number; taskId: number | null; docNo: string; ledger: StocktakeLedger; state: string;
    }> = await this.db.query(
      `SELECT h.id, h.reason, h.started_by_name AS startedByName, h.deleted_task_count AS deletedTaskCount,
        DATE_FORMAT(h.started_at, '${SQL_TIME_FORMAT}') AS startedAt,
        DATE_FORMAT(h.resumed_at, '${SQL_TIME_FORMAT}') AS resumedAt, h.resumed_by_name AS resumedByName,
        s.id AS taskId, s.doc_no AS docNo, s.ledger, s.state
       FROM t_stocktake_shutdown h LEFT JOIN t_stocktake s ON s.shutdown_id = h.id
       WHERE h.active_slot = 1 ORDER BY s.id`,
    );
    if (!rows.length) return null;
    const { id, reason, startedAt, startedByName, resumedAt, resumedByName, deletedTaskCount } = rows[0];
    return { id, reason, startedAt, startedByName, resumedAt, resumedByName, deletedTaskCount,
      tasks: rows.flatMap(({ taskId, docNo, ledger, state }) => taskId === null ? [] : [{ id: taskId, docNo, ledger, state }]) };
  }

  async pendingShutdownLedgers(): Promise<StocktakeLedger[]> {
    const rows = await this.db.query(
      `SELECT s.ledger FROM t_stocktake_shutdown h JOIN t_stocktake s ON s.shutdown_id = h.id
       WHERE h.active_slot = 1 AND h.resumed_at IS NOT NULL AND s.state IN ('count','review')`,
    );
    return rows.map((row: { ledger: StocktakeLedger }) => row.ledger);
  }

  private async assertNoOpenShutdown(manager: EntityManager) {
    const [open] = await manager.query('SELECT id FROM t_stocktake_shutdown WHERE active_slot = 1 FOR SHARE');
    if (open) throw new ConflictException(`请先结案停产盘点批次 ${open.id}，再开始新的盘点`);
  }

  startShutdown(dto: StartStocktakeShutdownDto, user: CurrentUserPayload) {
    const reason = dto.reason.trim();
    if (!reason) throw new BadRequestException('请填写停产盘点原因');
    return this.idempotency.execute({
      scope: 'stocktake:shutdown', requestId: dto.requestId, user, payload: { reason }, isolation: 'READ COMMITTED',
      work: async (manager) => {
        await this.inventory.lock(manager, STOCKTAKE_SHUTDOWN_LOCKS, true);
        await this.assertNoOpenShutdown(manager);
        const ledgers = Object.values(STOCKTAKE_LEDGER);
        const [active] = await manager.query(
          `SELECT doc_no AS docNo FROM t_stocktake WHERE ledger IN (?) AND state IN ('count','review') LIMIT 1`, [ledgers],
        );
        if (active) throw new ConflictException(`请先完成或取消盘点单 ${active.docNo}，再开始停产盘点`);
        const cutoff = await this.inventory.now(manager);
        const settings = await this.settings(manager);
        const result = await manager.query(
          'INSERT INTO t_stocktake_shutdown (reason, started_at, started_by, started_by_name) VALUES (?, ?, ?, ?)',
          [reason, cutoff, user.id, auditDisplayName(user)],
        );
        const id = Number(result.insertId);
        for (const ledger of ledgers) {
          const task = await this.createTask(manager, { ledger, fullScope: true, remark: reason }, user, id);
          const { list } = await this.stock.candidates(manager, ledger, { onlyPositive: true });
          await this.captureSnapshot(manager, task.id, ledger, list, cutoff, STOCKTAKE_POLICY.FREEZE, settings.separateRecount);
        }
        return { id };
      },
    });
  }

  endShutdownPhase(id: number, action: 'resume' | 'finish', user: CurrentUserPayload) {
    return this.db.transaction('READ COMMITTED', async (manager) => {
      await this.inventory.lock(manager, STOCKTAKE_SHUTDOWN_LOCKS, true);
      const [shutdown] = await manager.query(
        'SELECT resumed_at AS resumedAt, closed_at AS closedAt, deleted_task_count AS deletedTaskCount FROM t_stocktake_shutdown WHERE id = ? FOR UPDATE', [id],
      );
      if (!shutdown) throw new NotFoundException('停产盘点批次不存在');
      if (shutdown.closedAt || (action === 'resume' && shutdown.resumedAt)) return { id };
      if (action === 'finish') {
        const tasks: { state: string }[] = await manager.query('SELECT state FROM t_stocktake WHERE shutdown_id = ? FOR UPDATE', [id]);
        if (tasks.length + shutdown.deletedTaskCount !== Object.keys(STOCKTAKE_LEDGER).length
          || tasks.some(t => !['posted', 'cancelled'].includes(t.state))) {
          throw new ConflictException('三个台账的盘点单全部完成或取消后才能结案');
        }
      }
      const actor = auditDisplayName(user);
      const now = await this.inventory.now(manager);
      if (!shutdown.resumedAt) {
        await manager.query('UPDATE t_stocktake_shutdown SET resumed_at = ?, resumed_by = ?, resumed_by_name = ? WHERE id = ?',
          [now, user.id, actor, id]);
        // 沿用每行的原始基准、位置计数及行版本，现场清点时下载的模板可继续补录。
        await manager.query(`UPDATE t_stocktake SET movement_policy = ? WHERE shutdown_id = ? AND state IN ('count','review')`,
          [STOCKTAKE_POLICY.CUTOFF, id]);
      }
      if (action === 'finish') {
        await manager.query('UPDATE t_stocktake_shutdown SET closed_at = ?, closed_by = ?, closed_by_name = ? WHERE id = ?',
          [now, user.id, actor, id]);
      }
      return { id };
    });
  }

  async start(id: number, dto: StartStocktakeDto) {
    const head = await this.task(this.db.manager, id);
    return this.db.transaction('READ COMMITTED', async (manager) => {
      await this.inventory.lock(manager, [head.ledger], true);
      const task = await this.task(manager, id, true);
      this.requireState(task, STOCKTAKE_STATE.DRAFT);
      await this.assertNoOpenShutdown(manager);
      const settings = await this.settings(manager);
      const ids = [...new Set(dto.sourceIds ?? [])];
      if (!task.fullScope && !ids.length) throw new BadRequestException('抽盘至少选择一个库存行');
      const { list } = await this.stock.candidates(manager, task.ledger, {
        ids: task.fullScope ? undefined : ids, onlyPositive: Boolean(task.fullScope),
      });
      if (!task.fullScope && list.length !== ids.length) throw new ConflictException('所选库存行已变动，请重新选择');
      const [otherFull] = await manager.query(
        `SELECT doc_no AS docNo FROM t_stocktake WHERE ledger = ? AND state IN ('count','review')
         AND (full_scope = 1 OR ? = 1) LIMIT 1`, [task.ledger, task.fullScope],
      );
      if (otherFull) throw new ConflictException(`盘点范围与 ${otherFull.docNo} 重叠`);
      const keys = list.map((row) => row.stockKey);
      if (keys.length) {
        const [overlap] = await manager.query(
          `SELECT s.doc_no AS docNo FROM t_stocktake_line l JOIN t_stocktake s ON s.id = l.stocktake_id
           WHERE s.ledger = ? AND s.state IN ('count','review') AND l.stock_key IN (?) LIMIT 1`, [task.ledger, keys],
        );
        if (overlap) throw new ConflictException(`盘点范围与 ${overlap.docNo} 重叠`);
      }
      const cutoff = await this.inventory.now(manager);
      await this.captureSnapshot(manager, id, task.ledger, list, cutoff, settings.movementPolicy, settings.separateRecount);
      return { id, lineCount: list.length };
    });
  }

  private async captureSnapshot(
    manager: EntityManager, id: number, ledger: StocktakeLedger, list: StockIdentity[], cutoff: string,
    policy: StocktakePolicy, separateRecount: boolean,
  ) {
    const [basis] = await manager.query('SELECT COALESCE(MAX(id), 0) AS eventId FROM t_inventory_event WHERE ledger = ?', [ledger]);
    for (let i = 0; i < list.length; i += 250) {
      await manager.query(
        `INSERT INTO t_stocktake_line
          (stocktake_id, stock_key, source_id, source_snapshot, unit, book_qty, basis_at, basis_event_id) VALUES ?`,
        [list.slice(i, i + 250).map((row) => [id, row.stockKey, row.id, JSON.stringify(this.snapshot(row)), row.unit, row.qty, cutoff, basis.eventId])],
      );
    }
    await manager.query(
      'UPDATE t_stocktake SET state = ?, movement_policy = ?, separate_recount = ?, cutoff_at = ? WHERE id = ?',
      [STOCKTAKE_STATE.COUNT, policy, Number(separateRecount), cutoff, id],
    );
  }

  async detail(id: number) {
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const task = await this.task(manager, id);
      const [shutdown] = task.shutdownId ? await manager.query(
        `SELECT DATE_FORMAT(resumed_at, '${SQL_TIME_FORMAT}') AS resumedAt, resumed_by_name AS resumedByName,
          DATE_FORMAT(closed_at, '${SQL_TIME_FORMAT}') AS closedAt, closed_by_name AS closedByName
         FROM t_stocktake_shutdown WHERE id = ?`, [task.shutdownId],
      ) : [];
      const rows = await this.evaluate(manager, task);
      return { ...task, shutdown: shutdown ?? null, rows: rows.map(({ events, initialOperatorIds: _operators, ...row }) => {
        if (task.state !== STOCKTAKE_STATE.COUNT) return {
          ...row, movements: events, comparisonBookQty: row.final.book,
          initial: row.initialCounts.length ? row.initial : undefined,
          final: row.initialCounts.length || row.postedActualQty != null ? row.final : undefined,
        };
        const { bookQty: _book, initial: _initial, final: _final, registeredQty: _registeredQty, ...blind } = row;
        return { ...blind, comparisonBookQty: undefined, final: undefined, initial: undefined, needsRecount: false };
      }) };
    });
  }

  async saveCounts(id: number, dto: SaveStocktakeCountsDto, user: CurrentUserPayload) {
    const head = await this.task(this.db.manager, id);
    return this.db.transaction('READ COMMITTED', async (manager) => {
      if (head.policy === STOCKTAKE_POLICY.RECOUNT) await this.inventory.lock(manager, [head.ledger], true);
      const task = await this.task(manager, id, true);
      this.requireState(task, dto.stage === 'initial' ? [STOCKTAKE_STATE.COUNT, STOCKTAKE_STATE.REVIEW] : STOCKTAKE_STATE.REVIEW);
      const existing = await this.evaluate(manager, task);
      const rowMap = new Map(existing.map((line) => [line.id, line]));
      const seen = new Set<string>();
      const lineIds = new Set<number>();
      for (const input of dto.rows) {
        const line = rowMap.get(input.lineId);
        if (!line || line.version !== input.version) throw new ConflictException(`盘点行 ${input.lineId} 已变化，请刷新后重试`);
        if (task.policy === STOCKTAKE_POLICY.RECOUNT && line.needsRefresh) {
          throw new ConflictException(`盘点行 ${line.id} 库存已变动，请重新取数并清点`);
        }
        const location = input.location.trim().normalize('NFKC');
        const key = `${line.id}:${normalizeLocation(location)}`;
        if (!location || seen.has(key)) throw new BadRequestException(`盘点行 ${line.id} 位置为空或重复`);
        seen.add(key);
        const second = inventorySecond(input.countedAt);
        const time = second + (input.sameSecond === 'before' ? '.000001' : input.sameSecond === 'after' ? '.999999' : '');
        if (time < line.basisAt.slice(0, 19)) throw new BadRequestException(`盘点行 ${line.id} 的实盘时间不能早于本轮记录账面库存的时间`);
        if (dto.stage === 'initial' && task.state === STOCKTAKE_STATE.REVIEW && line.recounts.length) {
          throw new ConflictException(`盘点行 ${line.id} 已复盘，请重新取数后更正初盘`);
        }
        if (dto.stage === 'recount') {
          if (!line.initialCounts.some((entry) => normalizeLocation(entry.location) === normalizeLocation(location))) {
            throw new BadRequestException(`位置「${location}」请先登记初盘`);
          }
          if (!line.needsRecount) throw new ConflictException(`盘点行 ${line.id} 当前无需复盘`);
          if (task.separateRecount && line.initialOperatorIds.has(user.id)) {
            throw new ForbiddenException(`盘点行 ${line.id} 须由未参与初盘的人员复盘`);
          }
        }
        await manager.query(
          `INSERT INTO t_stocktake_count
           (line_id, round_no, stage, location, qty, counted_at, operator_id, operator_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [line.id, line.roundNo, dto.stage, location, input.qty, time, user.id, auditDisplayName(user)],
        );
        lineIds.add(line.id);
      }
      if (lineIds.size) await manager.query('UPDATE t_stocktake_line SET version = version + 1 WHERE id IN (?)', [[...lineIds]]);
      return { affected: dto.rows.length };
    });
  }

  async submitInitial(id: number) {
    const head = await this.task(this.db.manager, id);
    return this.db.transaction('READ COMMITTED', async (manager) => {
      if (head.shutdownId || head.policy !== STOCKTAKE_POLICY.FREEZE) await this.inventory.lock(manager, [head.ledger], true);
      const task = await this.task(manager, id, true);
      this.requireState(task, STOCKTAKE_STATE.COUNT);
      const rows = await this.evaluate(manager, task);
      if (rows.some((line) => line.needsRefresh)) throw new ConflictException('还有库存行待重新取数，请先处理并重新清点');
      if (rows.some((line) => !line.initialCounts.length)) throw new BadRequestException('还有库存行未录初盘数量');
      await manager.query('UPDATE t_stocktake SET state = ? WHERE id = ?', [STOCKTAKE_STATE.REVIEW, id]);
      return { id };
    });
  }

  async addFound(id: number, dto: CreateStocktakeFoundDto) {
    if (!dto.itemNo.trim() || !dto.productName.trim()) throw new BadRequestException('请填写产品代码及产品名称');
    return this.db.transaction('READ COMMITTED', async (manager) => {
      const task = await this.task(manager, id, true);
      this.requireState(task, STOCKTAKE_STATE.COUNT);
      if (task.ledger !== 'finished') throw new BadRequestException('账外成品请在成品盘点单登记');
      if (dto.originLineId && dto.originUnassignedId) throw new BadRequestException('请选择一个实物来源');
      if (dto.originUnassignedId) {
        const [batch] = await manager.query(
          'SELECT id FROM t_unassigned_finished_stock WHERE id = ? AND balance_qty > 0', [dto.originUnassignedId],
        );
        if (!batch) throw new BadRequestException('无订单成品批次不存在或已冲销');
        const [already] = await manager.query(
          `SELECT id FROM t_stocktake_line WHERE stocktake_id = ?
           AND CAST(JSON_UNQUOTE(JSON_EXTRACT(source_snapshot, '$.originUnassignedId')) AS UNSIGNED) = ? LIMIT 1`,
          [id, dto.originUnassignedId],
        );
        if (already) throw new ConflictException('本单已登记该无订单成品批次');
      }
      if (dto.originLineId) {
        const [origin] = await manager.query(
          `SELECT l.id FROM t_stocktake_line l JOIN t_stocktake s ON s.id = l.stocktake_id
           WHERE l.id = ? AND l.disposition = 'pending' AND s.state = 'posted' FOR UPDATE`, [dto.originLineId],
        );
        if (!origin) throw new BadRequestException('待归属记录不存在');
        const [existing] = await manager.query(
          `SELECT l.id FROM t_stocktake_line l JOIN t_stocktake s ON s.id = l.stocktake_id
           WHERE JSON_UNQUOTE(JSON_EXTRACT(l.source_snapshot, '$.originLineId')) = CAST(? AS CHAR)
             AND (s.state IN ('count','review') OR s.state = 'posted' AND l.disposition <> 'pending'
               AND NOT EXISTS (SELECT 1 FROM t_stocktake_posting p WHERE p.line_id = l.id AND p.action = 'reverse'))
           LIMIT 1`, [dto.originLineId],
        );
        if (existing) throw new ConflictException('该待归属记录已有关联盘点');
      }
      const stockKey = createHash('sha256').update(randomUUID()).digest('hex');
      const result = await manager.query(
        `INSERT INTO t_stocktake_line
         (stocktake_id, stock_key, source_snapshot, unit, book_qty, basis_at, linked_line_id, disposition)
         VALUES (?, ?, ?, 'piece', 0, ?, ?, ?)`,
        [id, stockKey, JSON.stringify({ ...dto, id: 0, qty: 0, stockKey, unit: 'piece' }), task.cutoffAt, dto.originLineId ?? null, dto.originUnassignedId ? 'registered' : null],
      );
      return { id: Number(result.insertId) };
    });
  }

  updateLine(id: number, lineId: number, dto: UpdateStocktakeLineDto) {
    return this.db.transaction('READ COMMITTED', async (manager) => {
      this.requireState(await this.task(manager, id, true), STOCKTAKE_STATE.REVIEW);
      const [line] = await this.lines(manager, id, lineId);
      if (!line || line.version !== dto.version) throw new ConflictException('差异行已变化，请刷新后重试');
      if (line.disposition === 'registered' && dto.disposition) throw new BadRequestException('已登记的无订单成品按原批次追溯');
      if (line.sourceId && dto.disposition) throw new BadRequestException('已有库存行按原台账调整库存');
      if (dto.disposition === 'linked') {
        const [target] = dto.linkedLineId ? await this.lines(manager, id, dto.linkedLineId) : [];
        if (!target?.sourceId) throw new BadRequestException('请选择当前盘点单的成品库存行');
        if (target.source.itemNo.toLowerCase() !== line.source.itemNo.toLowerCase()
          || (line.source.side && target.source.side !== line.source.side)
          || (line.source.dimensionMm && target.source.dimensionMm !== line.source.dimensionMm)) {
          throw new BadRequestException('关联行的产品代码、边别或规格不匹配');
        }
      }
      const source = line.source as StockIdentity & { originLineId?: number };
      let linkedLineId = line.linkedLineId;
      if (dto.disposition) linkedLineId = dto.disposition === 'linked' ? dto.linkedLineId! : source.originLineId ?? null;
      await manager.query(
        'UPDATE t_stocktake_line SET reason = ?, disposition = ?, linked_line_id = ?, version = version + 1 WHERE id = ?',
        [dto.reason?.trim() ?? line.reason, dto.disposition ?? line.disposition,
          linkedLineId, lineId],
      );
      return { id: lineId };
    });
  }
  async refreshLine(id: number, lineId: number) {
    const head = await this.task(this.db.manager, id);
    return this.db.transaction('READ COMMITTED', async (manager) => {
      await this.inventory.lock(manager, [head.ledger], true);
      const task = await this.task(manager, id, true);
      this.requireState(task, [STOCKTAKE_STATE.COUNT, STOCKTAKE_STATE.REVIEW]);
      const [line] = await this.lines(manager, id, lineId);
      if (!line) throw new NotFoundException('盘点行不存在');
      const basis = task.policy === STOCKTAKE_POLICY.RECOUNT && line.sourceId
        ? (await this.stock.candidates(manager, task.ledger, { ids: [line.sourceId] })).list[0]
        : null;
      if (task.policy === STOCKTAKE_POLICY.RECOUNT && line.sourceId && !basis) {
        throw new ConflictException('原库存行已不存在');
      }
      const [watermark] = await manager.query(
        'SELECT COALESCE(MAX(id), 0) AS eventId FROM t_inventory_event WHERE ledger = ?', [task.ledger],
      );
      await manager.query(
        `UPDATE t_stocktake_line SET book_qty = ?, basis_at = ?, basis_event_id = ?, round_no = round_no + 1,
          reason = NULL, version = version + 1 WHERE id = ?`,
        [basis?.qty ?? line.bookQty, basis ? await this.inventory.now(manager) : line.basisAt,
          basis ? watermark.eventId : line.basisEventId, lineId],
      );
      return { id: lineId };
    });
  }

  async preview(id: number) {
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const task = await this.task(manager, id);
      this.requireState(task, STOCKTAKE_STATE.REVIEW);
      return this.makePreview(await this.evaluate(manager, task), task.policy);
    });
  }

  post(id: number, dto: PostStocktakeDto, user: CurrentUserPayload) {
    return this.idempotency.execute({
      scope: 'stocktake:post', requestId: dto.requestId, user, payload: { id, version: dto.previewVersion, movementsChecked: dto.movementsChecked },
      isolation: 'READ COMMITTED',
      work: async (manager) => {
        await this.inventory.lock(manager, ['finished', 'dull', 'part', 'unassigned'], true);
        const task = await this.task(manager, id, true);
        if (task.state === STOCKTAKE_STATE.POSTED) {
          return { id, postings: await this.postings(manager, id) };
        }
        this.requireState(task, STOCKTAKE_STATE.REVIEW);
        if (task.policy === STOCKTAKE_POLICY.CUTOFF && !dto.movementsChecked) {
          throw new BadRequestException('请核对盘点期间收发及补录单据');
        }
        const rows = await this.evaluate(manager, task);
        const preview = this.makePreview(rows, task.policy);
        if (preview.version !== dto.previewVersion) throw new ConflictException('盘点数据或库存事件已变化，请重新预览');
        if (preview.errors.length) throw new BadRequestException({ message: '请先处理盘点差异', errors: preview.errors });
        const adjustments: StocktakeAdjustment[] = [];
        for (const row of rows) {
          const delta = row.final.delta;
          if (delta && (row.sourceId || row.disposition === 'dull' || row.disposition === 'unassigned')) {
            const targetLedger = row.sourceId ? task.ledger : row.disposition as 'dull' | 'unassigned';
            adjustments.push({ lineId: row.id, source: row.source, delta, reason: row.reason!, targetLedger });
          }
          await manager.query(
            'UPDATE t_stocktake_line SET final_delta = ?, posted_book_qty = ?, posted_actual_qty = ? WHERE id = ?',
            [delta, row.final.book, row.final.actual, row.id],
          );
        }
        const refs = await this.stock.apply(manager, user, id, adjustments);
        await this.writePostings(manager, adjustments, refs, 'post', 'original', user.id);
        await manager.query(
          'UPDATE t_stocktake SET state = ?, posted_at = NOW(6), posted_by = ? WHERE id = ?',
          [STOCKTAKE_STATE.POSTED, user.id, id],
        );
        return { id, postings: await this.postings(manager, id) };
      },
    });
  }

  reverse(id: number, dto: ReverseStocktakeDto, user: CurrentUserPayload) {
    if (!dto.reason.trim()) throw new BadRequestException('请填写冲销原因');
    const lineIds = [...new Set(dto.lineIds)].sort((a, b) => a - b);
    return this.idempotency.execute({
      scope: 'stocktake:reverse', requestId: dto.requestId, user, payload: { id, lineIds, reason: dto.reason },
      isolation: 'READ COMMITTED',
      work: async (manager) => {
        await this.inventory.lock(manager, ['finished', 'dull', 'part', 'unassigned'], true);
        const task = await this.task(manager, id, true);
        this.requireState(task, STOCKTAKE_STATE.POSTED);
        const rows = await this.lines(manager, id);
        const postings = await this.postings(manager, id);
        const adjustments = lineIds.flatMap((lineId) => {
          const line = rows.find((row) => row.id === lineId);
          const related = postings.filter((row) => row.lineId === lineId);
          const original = related.find((row) => row.action === 'post') ?? related.find((row) => row.action === 'correct');
          if (!line || !original) throw new BadRequestException(`盘点行 ${lineId} 没有可冲销凭证`);
          if (related.some((row) => row.action === 'reverse')) return [];
          const current = related.reduce((sum, row) => sum + row.delta, 0);
          if (!current) return [];
          return [{
            lineId, source: line.source, delta: -current, reason: dto.reason.trim(),
            targetLedger: original.ledger, sourceRef: original.ledger === 'finished' && current !== original.delta ? undefined : original.sourceRef,
          }];
        });
        const refs = await this.stock.apply(manager, user, id, adjustments, true);
        await this.writePostings(manager, adjustments, refs, 'reverse', 'original', user.id);
        return { id, postings: await this.postings(manager, id) };
      },
    });
  }

  async cancel(id: number) {
    const head = await this.task(this.db.manager, id);
    return this.db.transaction('READ COMMITTED', async (manager) => {
      await this.inventory.lock(manager, [head.ledger], true);
      const task = await this.task(manager, id, true);
      this.requireState(task, [STOCKTAKE_STATE.DRAFT, STOCKTAKE_STATE.COUNT, STOCKTAKE_STATE.REVIEW]);
      await manager.query('UPDATE t_stocktake SET state = ? WHERE id = ?', [STOCKTAKE_STATE.CANCELLED, id]);
      return { id };
    });
  }

  async removeTask(id: number, userId: number) {
    const head = await this.task(this.db.manager, id);
    return this.db.transaction('READ COMMITTED', async (manager) => {
      await this.inventory.lock(manager, [head.ledger], true);
      const task = await this.task(manager, id, true);
      if (task.creatorId !== userId) throw new ForbiddenException('只能删除自己创建的盘点单');
      if (task.deletable !== 1) throw new ConflictException('仅可删除空草稿，或从未录入计数且无库存调整和关联业务的已取消盘点单');
      if (task.shutdownId) {
        const result = await manager.query(
          'UPDATE t_stocktake_shutdown SET deleted_task_count = deleted_task_count + 1 WHERE id = ? AND deleted_task_count < 3',
          [task.shutdownId],
        );
        if (!result.affectedRows) throw new ConflictException('停产盘点批次记录异常，无法删除');
      }
      await manager.query('DELETE FROM t_stocktake_line WHERE stocktake_id = ?', [id]);
      await manager.query('DELETE FROM t_stocktake WHERE id = ?', [id]);
      return { id, docNo: task.docNo, shutdownId: task.shutdownId };
    });
  }

  async pending() {
    return this.registerRows('pending');
  }

  async unassigned() {
    return this.registerRows('unassigned');
  }

  async register(query: QueryStocktakeRegisterDto) {
    const { kind, page, pageSize, recordId } = query;
    const { key, snapshot, from, where } = REGISTER_QUERIES[kind];
    const conditions = [where];
    const params: Array<string | number> = [];
    const snapshotText = (field: string) => `JSON_UNQUOTE(JSON_EXTRACT(${snapshot}, '$.${field}'))`;
    const textFilters = [
      [snapshotText('itemNo'), query.itemNo],
      [snapshotText('productName'), query.productName],
      [snapshotText('batchNo'), query.batchNo],
      ['s.doc_no', query.docNo],
      [snapshotText('source'), query.sourceClue],
    ] as const;
    if (recordId !== undefined) {
      conditions.push(`${key} = ?`);
      params.push(recordId);
    }
    for (const [column, input] of textFilters) {
      const value = input?.trim();
      if (!value) continue;
      conditions.push(textMatch(column));
      params.push(value);
    }
    appendKeywordConditions(query.keyword, [...textFilters.map(([column]) => column), 'l.reason'], conditions, params);
    if (query.side === 'none') {
      conditions.push(`COALESCE(${snapshotText('side')}, '') NOT IN ('left', 'right')`);
    } else if (query.side) {
      conditions.push(`${snapshotText('side')} = ?`);
      params.push(query.side);
    }
    if (query.dimensionMm !== undefined) {
      conditions.push(`CAST(${snapshotText('dimensionMm')} AS UNSIGNED) = ?`);
      params.push(query.dimensionMm);
    }
    assertNotBefore(query.adjustedFrom, query.adjustedTo, '库存调整结束日期不能早于开始日期');
    const dateFilters: Array<[string, string | undefined]> = [
      ['s.posted_at >= ?', query.adjustedFrom],
      ['s.posted_at < DATE_ADD(?, INTERVAL 1 DAY)', query.adjustedTo],
    ];
    if (kind === 'unassigned') {
      assertNotBefore(query.createdFrom, query.createdTo, '建档结束日期不能早于开始日期');
      dateFilters.push(
        ['u.created_at >= ?', query.createdFrom],
        ['u.created_at < DATE_ADD(?, INTERVAL 1 DAY)', query.createdTo],
      );
      if (query.balance === 'positive') conditions.push('u.balance_qty > 0');
      if (query.balance === 'zero') conditions.push('u.balance_qty = 0');
    }
    for (const [condition, day] of dateFilters) {
      if (!day) continue;
      conditions.push(condition);
      params.push(day);
    }
    const filter = conditions.join(' AND ');
    const [count] = await this.db.query(`SELECT COUNT(*) AS total ${from} WHERE ${filter}`, params);
    const list = await this.registerRows(kind, filter, params, { page, pageSize });
    return { list, total: Number(count.total), page, pageSize };
  }

  private async registerRows(
    kind: QueryStocktakeRegisterDto['kind'], filter?: string, params: Array<string | number> = [],
    pagination?: { page: number; pageSize: number },
  ) {
    const { key, snapshot, columns, from, where } = REGISTER_QUERIES[kind];
    const sql = `SELECT ${key} AS id, l.id AS lineId, s.id AS taskId, s.doc_no AS docNo, ${snapshot} AS source,
      ${columns}, l.reason, DATE_FORMAT(s.posted_at, '${SQL_TIME_FORMAT}') AS postedAt
      ${from} WHERE ${filter ?? where} ORDER BY ${key} DESC`;
    const rows: Array<{ source: StockIdentity | string }> = pagination
      ? await this.db.query(`${sql} LIMIT ? OFFSET ?`, [...params, pagination.pageSize, (pagination.page - 1) * pagination.pageSize])
      : await this.db.query(sql, params);
    return rows.map((row) => ({ ...row, source: decodeJson(row.source) }));
  }

  private snapshot(row: StockIdentity) {
    const { qty: _qty, ...snapshot } = row;
    return snapshot;
  }

  private requireState(task: Task, states: string | string[]) {
    const allowed = Array.isArray(states) ? states : [states];
    if (!allowed.includes(task.state)) throw new ConflictException('当前盘点状态无法执行此操作，请刷新页面');
  }

  private async task(manager: EntityManager, id: number, lock = false): Promise<Task> {
    const [task] = await manager.query(
      `SELECT ${TASK_COLUMNS} FROM t_stocktake s WHERE s.id = ?${lock ? ' FOR UPDATE' : ''}`, [id],
    );
    if (!task) throw new NotFoundException('盘点单不存在');
    return { ...task, deletable: Number(task.deletable) };
  }

  private async lines(manager: EntityManager, id: number, lineId?: number): Promise<Line[]> {
    const rows: Line[] = await manager.query(
      `SELECT ${LINE_COLUMNS} FROM t_stocktake_line l WHERE l.stocktake_id = ?${lineId ? ' AND l.id = ?' : ''} ORDER BY l.id`,
      lineId ? [id, lineId] : [id],
    );
    return rows.map((line) => ({ ...line, source: decodeJson(line.source) }));
  }

  private postings(manager: EntityManager, id: number): Promise<Posting[]> {
    return manager.query(
      `SELECT ${POST_COLUMNS} FROM t_stocktake_posting p JOIN t_stocktake_line l ON l.id = p.line_id
       WHERE l.stocktake_id = ? ORDER BY p.id`, [id],
    );
  }

  private async writePostings(
    manager: EntityManager, rows: StocktakeAdjustment[], refs: Map<number, string>, action: string, eventRef: string, userId: number,
  ) {
    for (const row of rows) {
      await manager.query(
        `INSERT INTO t_stocktake_posting (line_id, action, event_ref, ledger, source_ref, delta, posting_date, operator_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [row.lineId, action, eventRef, row.targetLedger, refs.get(row.lineId), row.delta, businessToday(), userId],
      );
    }
  }
  async countHistory(id: number, lineId: number) {
    await this.task(this.db.manager, id);
    const [line] = await this.lines(this.db.manager, id, lineId);
    if (!line) throw new NotFoundException('盘点行不存在');
    return this.readCounts(this.db.manager, id, lineId);
  }

  private readCounts(manager: EntityManager, id: number, lineId?: number): Promise<RecordedCount[]> {
    return manager.query(
      `SELECT CAST(c.id AS CHAR) AS id, c.line_id AS lineId, c.round_no AS roundNo, c.stage, c.location, c.qty,
        DATE_FORMAT(c.counted_at, '${SQL_TIME_FORMAT}') AS countedAt,
        c.operator_id AS operatorId, c.operator_name AS operatorName
       FROM t_stocktake_count c JOIN t_stocktake_line l ON l.id = c.line_id
       WHERE l.stocktake_id = ? ${lineId ? 'AND l.id = ?' : ''} ORDER BY c.id`, lineId ? [id, lineId] : [id],
    );
  }

  private async evaluate(manager: EntityManager, task: Task) {
    const rows = await this.lines(manager, task.id);
    const counts = await this.readCounts(manager, task.id);
    const referencedBatches = [...new Set(rows.flatMap((line) => {
      const source = line.source as StockIdentity & { originUnassignedId?: number };
      return source.originUnassignedId ? [source.originUnassignedId] : [];
    }))];
    const unassignedRows: Array<{ id: number; balanceQty: number }> = referencedBatches.length ? await manager.query(
      'SELECT id, balance_qty AS balanceQty FROM t_unassigned_finished_stock WHERE id IN (?)', [referencedBatches],
    ) : [];
    const unassignedById = new Map(unassignedRows.map((row) => [row.id, row.balanceQty]));
    const postings = task.state === STOCKTAKE_STATE.POSTED ? await this.postings(manager, task.id) : [];
    const events: StocktakeEvent[] = !task.cutoffAt ? [] : await manager.query(
      `SELECT CAST(e.id AS CHAR) AS id, e.stock_key AS stockKey, e.source_ref AS sourceRef,
        e.book_delta AS bookDelta, e.physical_delta AS physicalDelta,
        DATE_FORMAT(e.effective_at, '${SQL_TIME_FORMAT}') AS effectiveAt,
        DATE_FORMAT(e.occurred_at, '${SQL_TIME_FORMAT}') AS occurredAt,
        DATE_FORMAT(e.posted_at, '${SQL_TIME_FORMAT}') AS postedAt
       FROM t_inventory_event e JOIN t_stocktake_line l ON l.stock_key = e.stock_key
       JOIN t_stocktake s ON s.id = l.stocktake_id
       WHERE l.stocktake_id = ? AND e.ledger = ? AND (e.id > l.basis_event_id OR e.occurred_at > l.basis_at)
         AND (s.posted_at IS NULL OR e.posted_at <= s.posted_at)
       ORDER BY e.id`, [task.id, task.ledger],
    );
    const countsByLine = new Map<number, RecordedCount[]>();
    const eventsByKey = new Map<string, StocktakeEvent[]>();
    for (const count of counts) {
      const group = countsByLine.get(count.lineId) ?? [];
      group.push(count);
      countsByLine.set(count.lineId, group);
    }
    for (const event of events) {
      const group = eventsByKey.get(event.stockKey) ?? [];
      group.push(event);
      eventsByKey.set(event.stockKey, group);
    }
    return rows.map((line) => {
      const lineCounts = (countsByLine.get(line.id) ?? []).filter((count) => count.roundNo === line.roundNo);
      const initialHistory = lineCounts.filter((count) => count.stage === 'initial');
      const initialCounts = latestCounts(initialHistory);
      const initialOperatorIds = new Set(initialHistory.map((count) => count.operatorId));
      const recounts = latestCounts(lineCounts.filter((count) => count.stage === 'recount'));
      const lineEvents = eventsByKey.get(line.stockKey) ?? [];
      const initial = evaluateCounts(task.policy, line, initialCounts, lineEvents);
      const needsRecount = initialCounts.length > 0 && initial.delta !== 0;
      const countedLocations = new Set(recounts.map((count) => normalizeLocation(count.location)));
      const recountComplete = initialCounts.length > 0 && initialCounts.every((count) => countedLocations.has(normalizeLocation(count.location)));
      const evaluated = evaluateCounts(task.policy, line, recountComplete ? recounts : initialCounts, lineEvents);
      const final = line.postedActualQty === null ? evaluated : {
        actual: line.postedActualQty, book: line.postedBookQty!, delta: line.finalDelta!, needsRefresh: false,
      };
      const needsRefresh = final.needsRefresh || initial.needsRefresh && !recountComplete;
      return { ...line, initialCounts, initialOperatorIds, recounts, initial, final, recountComplete, needsRecount, needsRefresh, events: lineEvents,
        registeredQty: unassignedById.get((line.source as StockIdentity & { originUnassignedId?: number }).originUnassignedId ?? 0),
        postings: postings.filter((posting) => posting.lineId === line.id) };
    });
  }

  private makePreview(rows: Awaited<ReturnType<StocktakeService['evaluate']>>, policy: StocktakePolicy) {
    const errors: Array<{ lineId: number; message: string }> = [];
    const byId = new Map(rows.map(row => [row.id, row]));
    const linkedTotals = new Map<number, number>();
    for (const row of rows) {
      if (row.disposition === 'linked' && row.linkedLineId != null) {
        linkedTotals.set(row.linkedLineId, (linkedTotals.get(row.linkedLineId) ?? 0) + row.final.actual);
      }
    }
    for (const row of rows) {
      const prefix = `第 ${row.id} 行「${row.source.itemNo}」`;
      let issue: string | undefined;
      if (!row.initialCounts.length) issue = '未完成初盘';
      else if (row.needsRefresh) issue = '盘点期间库存有变动，请重新取数或复盘';
      else if (row.needsRecount && !row.recountComplete) issue = '未完成各位置复盘';
      else if ([row.final.actual, row.final.book].some(qty => qty < 0 || qty > 2147483647)) issue = '折算数量超出有效范围';
      else if ((row.needsRecount || row.final.delta) && !row.reason?.trim()) issue = '缺少差异原因';
      else if (!row.sourceId && row.final.delta > 0 && !row.disposition) issue = '未选择账外成品去向';
      else if (row.disposition === 'registered' && row.registeredQty !== row.final.actual) {
        issue = '实盘与已登记的无订单成品结存有差异，请核实原批次';
      } else if (row.disposition === 'linked') {
        const target = row.linkedLineId == null ? undefined : byId.get(row.linkedLineId);
        if (!target?.sourceId || target.final.actual < linkedTotals.get(target.id)!) issue = '关联库存行的实盘总数未覆盖并入该行的全部账外数量';
      }
      if (issue) errors.push({ lineId: row.id, message: `${prefix}${issue}` });
    }
    const version = createHash('sha256').update(policy).update(JSON.stringify(rows.map((row) => [
      row.id, row.version, row.final, row.registeredQty, row.events.map((event) => event.id),
    ]))).digest('hex');
    return { version, errors, requiresMovementCheck: policy === STOCKTAKE_POLICY.CUTOFF, rows: rows.map((row) => ({
      id: row.id, source: row.source, unit: row.unit, delta: row.initialCounts.length ? row.final.delta : null,
      book: row.final.book, actual: row.initialCounts.length ? row.final.actual : null, disposition: row.disposition,
      posted: Boolean(row.sourceId || row.disposition === 'dull' || row.disposition === 'unassigned'),
    })) };
  }
}
