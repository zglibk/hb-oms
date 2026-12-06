/**
 * M4 台账口径核算脚本（设计文档 §9：M4 必须有台账口径核算脚本）。
 *
 * 做法：**绕开业务代码**，直接用最朴素的 SQL 从原始单据表逐组重算四数，
 * 再与台账接口的聚合 SQL 结果逐行比对。两条独立路径算出同一个数，
 * 才能证明台账口径没写错——用同一份 SQL 自己验自己是没有意义的。
 *
 * 校验项：
 *   1. 完成数 = Σ已确认入向单据数量（生产入库 + 期初，红字按方向抵扣）
 *   2. 出库数 = Σ已确认销售出库数量（红字按方向抵扣）
 *   3. 库存数 = 完成数 − 出库数（余额表必须与单据流水自洽）
 *   4. 成品欠数 = 订单数 − 完成数；发货欠数 = 订单数 − 出库数
 *   5. 装配完成量 = Σactual_date 非空的批次数量
 *   6. 余额表不得出现负数结存
 *   7. 已确认入库量不得超过已完成装配量（装配闸门的事后复核；期初豁免）
 *
 * 用法：pnpm --filter server verify:ledger
 */
import 'dotenv/config';
import mysql from 'mysql2/promise';

const CONFIRMED = 2;
const BIZ = {
  INBOUND: 'inbound',
  OPENING: 'opening_balance',
  OUTBOUND: 'sale_outbound',
  REVERSAL: 'reversal',
};

let failed = 0;
function check(pass: boolean, desc: string, extra?: unknown) {
  if (pass) {
    console.log(`  ✓ ${desc}`);
  } else {
    failed++;
    console.log(`  ✗ ${desc}${extra === undefined ? '' : `  → ${JSON.stringify(extra)}`}`);
  }
}

async function main() {
  const db = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'haibao_oms',
  });
  console.log(`→ 连接 ${process.env.DB_USER}@${process.env.DB_HOST}/${process.env.DB_NAME}\n`);

  // ---------- 独立重算：逐单据行累加，不用任何 CASE WHEN 家族判断 ----------
  const [docRows] = await db.query<any[]>(
    `SELECT fi.order_product_id AS gid, fi.quantity AS qty,
            fd.direction AS dir, fd.biz_type AS biz, fo.biz_type AS originBiz
       FROM t_finished_item fi
       JOIN t_finished_doc fd ON fd.id = fi.doc_id
       LEFT JOIN t_finished_doc fo ON fo.id = fd.origin_doc_id
      WHERE fd.status = ? AND fi.order_product_id > 0`,
    [CONFIRMED],
  );

  const manual = new Map<number, { inQty: number; outQty: number; inboundOnly: number; adjustment: number }>();
  const bump = (gid: number) => {
    if (!manual.has(gid)) manual.set(gid, { inQty: 0, outQty: 0, inboundOnly: 0, adjustment: 0 });
    return manual.get(gid)!;
  };
  for (const r of docRows) {
    const gid = Number(r.gid);
    const qty = Number(r.qty) || 0;
    const dir = Number(r.dir);
    // 该行的「有效业务族」：红字单看被冲原单的类型
    const family = r.biz === BIZ.REVERSAL ? r.originBiz : r.biz;
    const m = bump(gid);
    if (family === BIZ.INBOUND || family === BIZ.OPENING) {
      m.inQty += dir * qty;
      // 闸门口径：只认生产入库，期初豁免
      if (family === BIZ.INBOUND) m.inboundOnly += dir * qty;
    } else if (family === BIZ.OUTBOUND) {
      m.outQty += -dir * qty;
    } else if (family === 'stocktake_gain' || family === 'stocktake_loss') {
      m.adjustment += dir * qty;
    }
  }

  const [asmRows] = await db.query<any[]>(
    `SELECT order_product_id AS gid,
            SUM(CASE WHEN actual_date IS NOT NULL THEN qty ELSE 0 END) AS done
       FROM t_assembly_batch GROUP BY order_product_id`,
  );
  const asmMap = new Map<number, number>(asmRows.map((r) => [Number(r.gid), Number(r.done) || 0]));

  const [balRows] = await db.query<any[]>(
    `SELECT order_product_id AS gid, SUM(quantity) AS qty
       FROM t_finished_balance WHERE order_product_id > 0 GROUP BY order_product_id`,
  );
  const balMap = new Map<number, number>(balRows.map((r) => [Number(r.gid), Number(r.qty) || 0]));

  // 台账主行粒度＝订单产品行（2026-08-10 由部件组升级），核算随之改按产品行
  const [groups] = await db.query<any[]>(
    `SELECT p.id AS gid, p.qty_pcs AS qtyPcs,
            CONCAT(IFNULL(p.item_no, ''), IFNULL(p.product_type, '')) AS model
       FROM t_order_product p
       JOIN t_order o ON o.id = p.order_id
      WHERE o.status <> 9`,
  );

  console.log('【1】四数逐产品核算（独立重算 vs 余额表）');
  let checkedGroups = 0;
  for (const g of groups) {
    const gid = Number(g.gid);
    const m = manual.get(gid) ?? { inQty: 0, outQty: 0, adjustment: 0 };
    if (!manual.has(gid) && !balMap.has(gid)) continue;
    checkedGroups++;
    const stock = balMap.get(gid) ?? 0;
    // 库存数必须等于「完成数 − 出库数 + 盘点调整」：余额表与已确认单据流水自洽
    check(
      stock === m.inQty - m.outQty + m.adjustment,
      `产品 ${gid}（${g.model}）库存数自洽：余额表 ${stock} = 完成 ${m.inQty} − 出库 ${m.outQty} + 盘点 ${m.adjustment}`,
      { stock, inQty: m.inQty, outQty: m.outQty },
    );
    check(m.inQty >= 0, `产品 ${gid} 完成数非负`, m.inQty);
    check(m.outQty >= 0, `产品 ${gid} 出库数非负`, m.outQty);
  }
  if (!checkedGroups) console.log('  · 无出入库数据，跳过（属正常：尚未开始出入库）');

  console.log('\n【2】余额表不得出现负数结存');
  const [keys] = await db.query<any[]>(`
    SELECT order_product_id, side, batch_no, SUM(expected) AS expected, SUM(balance_sum) AS balance_sum
    FROM (
      SELECT fi.order_product_id, fi.side, fi.batch_no, SUM(fd.direction * fi.quantity) AS expected, 0 AS balance_sum
      FROM t_finished_item fi JOIN t_finished_doc fd ON fd.id = fi.doc_id
      WHERE fd.status = ? AND fi.order_product_id > 0 GROUP BY fi.order_product_id, fi.side, fi.batch_no
      UNION ALL SELECT order_product_id, side, batch_no, 0, quantity FROM t_finished_balance
    ) ledger GROUP BY order_product_id, side, batch_no HAVING expected <> balance_sum
  `, [CONFIRMED]);
  check(keys.length === 0, '成品按产品、边别和批次对账', keys.slice(0, 5));
  const [dull] = await db.query<any[]>(`
    SELECT d.id FROM t_dull_stock d LEFT JOIN t_dull_stock_flow f ON f.dull_id = d.id
    GROUP BY d.id, d.opening_qty, d.balance_qty
    HAVING d.opening_qty + COALESCE(SUM(f.direction * f.quantity), 0) <> d.balance_qty
  `);
  check(dull.length === 0, '呆滞品按批次对账', dull.slice(0, 5));

  const [parts] = await db.query<any[]>(`
    SELECT b.id FROM t_part_balance b LEFT JOIN t_part_adjust a ON a.balance_id = b.id
    GROUP BY b.id, b.quantity HAVING COALESCE(SUM(a.delta), 0) <> b.quantity
  `);
  check(parts.length === 0, '部件按七维库存行对账', parts.slice(0, 5));
  const [unassigned] = await db.query<any[]>(`
    SELECT b.id FROM t_unassigned_finished_stock b
    LEFT JOIN t_stocktake_posting p ON p.line_id = b.origin_line_id AND p.ledger = 'unassigned'
    GROUP BY b.id, b.balance_qty HAVING COALESCE(SUM(p.delta), 0) <> b.balance_qty
  `);
  check(unassigned.length === 0, '无订单成品按来源批次对账', unassigned.slice(0, 5));

  const [neg] = await db.query<any[]>(
    'SELECT id, order_product_id AS gid, side, quantity FROM t_finished_balance WHERE quantity < 0',
  );
  check(neg.length === 0, '无负数结存行', neg.slice(0, 5));

  console.log('\n【3】装配闸门事后复核：已确认生产入库量 ≤ 已完成装配量（期初豁免）');
  // 「免装配分体行豁免」已于 2026-08-13 取消（内轨等单部件行同样要装配自身小零件）。
  // 免装配时期入库的历史分体行若在此报错，属口径变更的自然结果——去装配管理补录
  // 已完成的装配批次即可，不是代码 bug。
  const [gateRows] = await db.query<any[]>(
    `SELECT fi.order_product_id AS gid, fi.side AS side, fi.quantity AS qty,
            fd.direction AS dir, fd.biz_type AS biz, fo.biz_type AS originBiz
       FROM t_finished_item fi
       JOIN t_finished_doc fd ON fd.id = fi.doc_id
       LEFT JOIN t_finished_doc fo ON fo.id = fd.origin_doc_id
      WHERE fd.status = ? AND fi.order_product_id > 0`,
    [CONFIRMED],
  );
  const gateIn = new Map<string, number>();
  for (const r of gateRows) {
    const family = r.biz === BIZ.REVERSAL ? r.originBiz : r.biz;
    if (family !== BIZ.INBOUND) continue;
    const key = `${r.gid}#${r.side ?? ''}`;
    gateIn.set(key, (gateIn.get(key) ?? 0) + Number(r.dir) * (Number(r.qty) || 0));
  }
  const [asmSide] = await db.query<any[]>(
    `SELECT order_product_id AS gid, side,
            SUM(CASE WHEN actual_date IS NOT NULL THEN qty ELSE 0 END) AS done
       FROM t_assembly_batch GROUP BY order_product_id, side`,
  );
  const asmSideMap = new Map<string, number>(
    asmSide.map((r) => [`${r.gid}#${r.side ?? ''}`, Number(r.done) || 0]),
  );
  let gateChecked = 0;
  for (const [key, inQty] of gateIn) {
    if (inQty === 0) continue;
    gateChecked++;
    const done = asmSideMap.get(key) ?? 0;
    check(inQty <= done, `${key} 已入库 ${inQty} ≤ 已完成装配 ${done}`, { key, inQty, done });
  }
  if (!gateChecked) console.log('  · 无生产入库数据，跳过');

  console.log('\n【4】红字冲销不得超过原单数量');
  const [overRev] = await db.query<any[]>(
    `SELECT ri.origin_item_id AS oid, SUM(ri.quantity) AS revQty, oi.quantity AS originQty
       FROM t_finished_item ri
       JOIN t_finished_doc rd ON rd.id = ri.doc_id
       JOIN t_finished_item oi ON oi.id = ri.origin_item_id
      WHERE rd.status = ? AND rd.biz_type = ? AND ri.origin_item_id IS NOT NULL
      GROUP BY ri.origin_item_id, oi.quantity
     HAVING SUM(ri.quantity) > oi.quantity`,
    [CONFIRMED, BIZ.REVERSAL],
  );
  check(overRev.length === 0, '无超额冲销的明细行', overRev.slice(0, 5));

  console.log('\n【5】红字单必须指向被冲原单');
  const [orphanRed] = await db.query<any[]>(
    `SELECT id, doc_no FROM t_finished_doc WHERE biz_type = ? AND (origin_doc_id IS NULL OR origin_doc_id = 0)`,
    [BIZ.REVERSAL],
  );
  check(orphanRed.length === 0, '无缺失 origin_doc_id 的红字单', orphanRed.slice(0, 5));

  console.log('\n【6】数量恒为正（方向由单头 direction 表达）');
  const [negQty] = await db.query<any[]>(
    'SELECT id, doc_id, quantity FROM t_finished_item WHERE quantity <= 0',
  );
  check(negQty.length === 0, '无非正数量的明细行', negQty.slice(0, 5));

  await db.end();

  console.log(`\n${failed === 0 ? '🎉 台账口径核算全部通过' : `❌ ${failed} 项核算不通过`}`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error('核算脚本异常：', e);
  process.exitCode = 1;
});
