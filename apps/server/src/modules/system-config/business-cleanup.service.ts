import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { FINISHED_BIZ_TYPE, FINISHED_DOC_STATUS } from '@hb-oms/shared';
import {
  assertBusinessDateNotFuture, assertNotBefore, shiftBusinessDate,
} from '../../common/utils/date-range.util';
import {
  BusinessCleanupRangeDto, ExecuteBusinessCleanupDto, PreviewBusinessCleanupDto,
} from './dto/business-cleanup.dto';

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
type OrderRow = Entry & {
  orderNo: string;
  productionNo: string | null;
  customerName: string;
  createdAt: string;
};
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
type CleanupPlan = {
  orders: OrderRow[];
  rows: Record<CleanupKind, Entry[]>;
  counts: CleanupCounts;
  conflicts: string[];
  digest: string;
};

const CLEANUP_KINDS = Object.keys(CLEANUP_TABLES) as CleanupKind[];
const SQL_BATCH_SIZE = 500;
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const STALE_PREVIEW = '清理范围内的数据已变化，请重新预览';

function* sqlBatches(ids: Iterable<number>) {
  let batch: number[] = [];
  for (const id of ids) {
    batch.push(id);
    if (batch.length === SQL_BATCH_SIZE) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length) yield batch;
}

@Injectable()
export class BusinessCleanupService {
  constructor(private readonly dataSource: DataSource, private readonly config: ConfigService) {}

  async preview(dto: PreviewBusinessCleanupDto, userId: number) {
    const range = this.dateBounds(dto);
    const previous = dto.previewToken ? this.verifyToken(dto, userId, dto.previewToken) : null;
    const plan = await this.dataSource.transaction('REPEATABLE READ', (manager) =>
      this.loadPlan(manager, range),
    );
    if (previous && previous.digest !== plan.digest) throw new ConflictException(STALE_PREVIEW);
    const expiresAt = previous?.expiresAt ?? Date.now() + PREVIEW_TTL_MS;
    const canExecute = plan.orders.length > 0 && plan.conflicts.length === 0;
    const offset = (dto.page - 1) * dto.pageSize;
    return {
      orders: plan.orders.slice(offset, offset + dto.pageSize).map((row) => ({
        id: row.id,
        orderNo: row.orderNo,
        productionNo: row.productionNo,
        customerName: row.customerName,
        createdAt: row.createdAt,
      })),
      counts: plan.counts,
      conflicts: plan.conflicts,
      previewToken: canExecute ? this.signToken(dto, userId, plan.digest, expiresAt) : null,
      expiresAt: canExecute ? expiresAt : null,
    };
  }

  async execute(dto: ExecuteBusinessCleanupDto, userId: number) {
    const range = this.dateBounds(dto);
    const token = this.verifyToken(dto, userId, dto.previewToken);
    const preview = await this.dataSource.transaction('REPEATABLE READ', (manager) =>
      this.loadPlan(manager, range),
    );
    this.assertExecutable(preview, token.digest);

    try {
      return await this.dataSource.transaction('REPEATABLE READ', async (manager) => {
        // 正常成品写入先锁单头。以相同顺序锁住已预览的单头，再锁订单日期范围和插入间隙。
        const docIds = preview.rows.finishedDocs.map((row) => row.id);
        const docs = await this.readBy<DocumentRow>(manager, 't_finished_doc', [['id', docIds]], true);
        const orders = await this.loadOrders(manager, range, true);
        const plan = await this.loadPlan(manager, range, orders);
        if (docs.length !== plan.rows.finishedDocs.length ||
            docs.some((doc, index) => doc.id !== plan.rows.finishedDocs[index].id)) {
          throw new ConflictException(STALE_PREVIEW);
        }
        this.assertExecutable(plan, token.digest);
        this.assertNotExpired(token.expiresAt);

        const counts = { ...plan.counts };
        for (const kind of CLEANUP_KINDS) {
          counts[kind] = 0;
          for (const batch of sqlBatches(plan.rows[kind].map((row) => row.id))) {
            const result: { affectedRows: number } = await manager.query(
              `DELETE FROM ${CLEANUP_TABLES[kind]} WHERE id IN (?)`, [batch],
            );
            if (result.affectedRows !== batch.length) throw new ConflictException(STALE_PREVIEW);
            counts[kind] += result.affectedRows;
          }
        }
        return { counts };
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'ER_LOCK_DEADLOCK' || code === 'ER_LOCK_WAIT_TIMEOUT') {
        throw new ConflictException('有业务记录正在更新，本次清理已取消，请重新预览');
      }
      throw error;
    }
  }

  private dateBounds({ dateFrom, dateTo }: BusinessCleanupRangeDto): DateBounds {
    if (dateFrom < '1000-01-01') throw new BadRequestException('开始日期超出可查询范围');
    assertNotBefore(dateFrom, dateTo, '结束日期不能早于开始日期');
    assertBusinessDateNotFuture(dateTo, '结束日期');
    return [`${dateFrom} 00:00:00`, `${shiftBusinessDate(dateTo, 1)} 00:00:00`];
  }

  private signToken(range: BusinessCleanupRangeDto, userId: number, digest: string, expiresAt: number) {
    const signature = createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET'))
      .update(JSON.stringify(['oms-business-cleanup', userId, range.dateFrom, range.dateTo, digest, expiresAt]))
      .digest('hex');
    return `${expiresAt}.${digest}.${signature}`;
  }

  private verifyToken(range: BusinessCleanupRangeDto, userId: number, token: string) {
    const [expiry, digest] = token.split('.');
    const expiresAt = Number(expiry);
    const expected = this.signToken(range, userId, digest, expiresAt);
    const received = Buffer.from(token);
    const signed = Buffer.from(expected);
    if (signed.length !== received.length || !timingSafeEqual(signed, received)) {
      throw new BadRequestException('清理预览凭证与当前账号或日期范围不符，请重新预览');
    }
    this.assertNotExpired(expiresAt);
    return { digest, expiresAt };
  }

  private assertNotExpired(expiresAt: number) {
    if (expiresAt <= Date.now()) throw new ConflictException('清理预览已过期，请重新预览');
  }

  private assertExecutable(plan: CleanupPlan, digest: string) {
    if (plan.digest !== digest) throw new ConflictException(STALE_PREVIEW);
    if (plan.conflicts.length) throw new ConflictException('存在关联冲突，请重新预览并核对单据');
    if (!plan.orders.length) throw new BadRequestException('当前日期范围没有可清理的订单');
  }

  private loadOrders(manager: EntityManager, range: DateBounds, lock = false): Promise<OrderRow[]> {
    return manager.query(
      `SELECT id, order_no AS orderNo, production_no AS productionNo, customer_name AS customerName,
              DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
              SHA2(JSON_ARRAY(create_request_id, po_no, customer_id, order_date, salesman, merchandiser,
                   order_source, attachment_ids, status, is_opening, remark, other_req, creator_id,
                   creator_name, updated_by, updater_name, updated_at), 256) AS orderHash
         FROM t_order FORCE INDEX (idx_order_created_at)
        WHERE created_at >= ? AND created_at < ?
        ORDER BY created_at, id${lock ? ' FOR UPDATE' : ''}`,
      range,
    );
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

  private async loadPlan(manager: EntityManager, range: DateBounds, lockedOrders?: OrderRow[]): Promise<CleanupPlan> {
    const orders = lockedOrders ?? await this.loadOrders(manager, range);
    const orderIds = orders.map((order) => order.id);
    const products = await this.readBy<OrderReference>(manager, 't_order_product', [['order_id', orderIds]]);
    const productOrders = new Map(products.map((row) => [row.id, row.order_id]));
    const productKeys: Array<[string, Iterable<number>]> = [
      ['order_id', orderIds], ['order_product_id', productOrders.keys()],
    ];
    const partGroups = await this.readBy<ProductReference>(manager, 't_order_part_group', productKeys);
    const groupsById = new Map(partGroups.map((group) => [group.id, group]));
    const parts = await this.readBy<PartRow>(manager, 't_order_part', [
      ['part_group_id', groupsById.keys()], ['product_id', productOrders.keys()],
    ]);
    // 外发和装配可独立修改已有行，执行复核时连同行一起锁定。
    const outsourceParts = await this.readBy<OutsourceRow>(manager, 't_outsource_part', [
      ['order_id', orderIds], ['order_part_group_id', groupsById.keys()],
    ], Boolean(lockedOrders));
    const assemblyBatches = await this.readBy<ProductReference>(
      manager, 't_assembly_batch', productKeys, Boolean(lockedOrders),
    );
    const finishedBalances = await this.readBy<ProductReference>(manager, 't_finished_balance', productKeys);
    const seedItems = await this.readBy<ItemRow>(manager, 't_finished_item', productKeys);
    const belongs = (row: ProductReference) => productOrders.get(row.order_product_id) === row.order_id;
    const groupMatches = (groupId: number, productId: number, orderId: number) => {
      const group = groupsById.get(groupId);
      return group?.order_product_id === productId && group.order_id === orderId;
    };
    const conflicts = new Set<string>();
    if (partGroups.some((group) => !belongs(group)) ||
        parts.some((part) => !groupMatches(part.part_group_id, part.product_id, part.order_id))) {
      conflicts.add('订单部件的所属订单或产品行不一致');
    }
    if (outsourceParts.some((row) => !groupMatches(row.order_part_group_id, row.order_product_id, row.order_id))) {
      conflicts.add('外发回厂记录的部件组归属不一致');
    }
    if (assemblyBatches.some((row) => !belongs(row))) conflicts.add('装配批次的订单产品归属不一致');
    if (finishedBalances.some((row) => !belongs(row))) conflicts.add('成品余额的订单产品归属不一致');

    const { finishedDocs, finishedItems } = await this.loadFinishedChain(manager, seedItems, belongs, conflicts);
    const rows = {
      orders, products, partGroups, parts, outsourceParts, assemblyBatches,
      finishedBalances, finishedItems, finishedDocs,
    };
    const counts = Object.fromEntries(CLEANUP_KINDS.map((kind) => [kind, rows[kind].length])) as CleanupCounts;
    const hash = createHash('sha256');
    for (const kind of CLEANUP_KINDS) {
      hash.update(`${kind}\n`);
      for (const row of rows[kind]) hash.update(`${JSON.stringify(row)}\n`);
    }
    const conflictList = [...conflicts].sort();
    hash.update(JSON.stringify(conflictList));
    return { orders, rows, counts, conflicts: conflictList, digest: hash.digest('hex') };
  }

  private async loadFinishedChain(
    manager: EntityManager,
    seeds: ItemRow[],
    belongs: (row: ItemRow) => boolean,
    conflicts: Set<string>,
  ) {
    const seedDocIds = new Set(seeds.map((item) => item.doc_id));
    const seedDocs = await this.readBy<DocumentRow>(manager, 't_finished_doc', [['id', seedDocIds]]);
    const relatedIds = new Set(seedDocIds);
    for (const doc of seedDocs) {
      if (doc.origin_doc_id) relatedIds.add(doc.origin_doc_id);
    }
    const finishedDocs = await this.readBy<DocumentRow>(manager, 't_finished_doc', [
      ['id', relatedIds], ['origin_doc_id', relatedIds],
    ]);
    const docsById = new Map(finishedDocs.map((doc) => [doc.id, doc]));
    for (const docId of seedDocIds) {
      if (!docsById.has(docId)) conflicts.add(`成品单据 ID ${docId} 缺失，无法核实明细归属`);
    }
    const finishedItems = await this.readBy<ItemRow>(manager, 't_finished_item', [['doc_id', docsById.keys()]]);
    const itemsById = new Map(finishedItems.map((item) => [item.id, item]));
    const docsWithItems = new Set(finishedItems.map((item) => item.doc_id));
    const reversalsByHeader = await this.readBy<DocumentRow>(
      manager, 't_finished_doc', [['origin_doc_id', docsById.keys()]],
    );
    for (const doc of reversalsByHeader) {
      if (!docsById.has(doc.id)) conflicts.add(`单据 ${doc.doc_no} 的红字冲销链无法核实`);
    }
    const reversalsByItem = await this.readBy<ItemRow>(
      manager, 't_finished_item', [['origin_item_id', itemsById.keys()]],
    );
    const unexpectedIds = new Set(reversalsByItem.filter((row) => !docsById.has(row.doc_id)).map((row) => row.doc_id));
    const unexpectedDocs = await this.readBy<DocumentRow>(manager, 't_finished_doc', [['id', unexpectedIds]]);
    const unexpectedNos = new Map(unexpectedDocs.map((doc) => [doc.id, doc.doc_no]));
    for (const id of unexpectedIds) conflicts.add(`单据 ${unexpectedNos.get(id) ?? `ID ${id}`} 的红字明细归属无法核实`);

    for (const doc of finishedDocs) {
      if (!docsWithItems.has(doc.id)) conflicts.add(`单据 ${doc.doc_no} 没有可核实的明细`);
      if (doc.biz_type === FINISHED_BIZ_TYPE.REVERSAL) {
        const origin = doc.origin_doc_id ? docsById.get(doc.origin_doc_id) : undefined;
        if (!origin || origin.biz_type === FINISHED_BIZ_TYPE.REVERSAL ||
            origin.status !== FINISHED_DOC_STATUS.CONFIRMED || doc.status !== FINISHED_DOC_STATUS.CONFIRMED ||
            origin.direction !== -doc.direction) {
          conflicts.add(`单据 ${doc.doc_no} 的红字原单无法核实`);
        }
      } else if (doc.origin_doc_id || !Object.values(FINISHED_BIZ_TYPE).some((type) => type === doc.biz_type)) {
        conflicts.add(`单据 ${doc.doc_no} 的单据类型或原单归属异常`);
      }
    }
    for (const item of finishedItems) {
      const doc = docsById.get(item.doc_id)!;
      if (!belongs(item)) conflicts.add(`单据 ${doc.doc_no} 包含范围外订单或无法核实归属的明细`);
      if (doc.biz_type === FINISHED_BIZ_TYPE.REVERSAL) {
        const origin = item.origin_item_id ? itemsById.get(item.origin_item_id) : undefined;
        if (!origin || origin.doc_id !== doc.origin_doc_id || origin.order_product_id !== item.order_product_id ||
            origin.order_id !== item.order_id || origin.side !== item.side || origin.batch_no !== item.batch_no) {
          conflicts.add(`单据 ${doc.doc_no} 的红字明细与原单不一致`);
        }
      } else if (item.origin_item_id) {
        conflicts.add(`单据 ${doc.doc_no} 的原明细归属异常`);
      }
    }
    return { finishedDocs, finishedItems };
  }
}
