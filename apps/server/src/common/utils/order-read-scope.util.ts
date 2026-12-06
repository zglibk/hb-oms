import { NotFoundException } from '@nestjs/common';
import { isSystemAdministrator } from '@hb-oms/shared';
import type { DataSource, EntityManager } from 'typeorm';
import type { CurrentUserPayload } from '../decorators/current-user.decorator';

/** 跟单员按订单创建账号隔离；业务经理与系统管理角色保有全量查看范围。 */
export function orderOwnerId(user: CurrentUserPayload): number | null {
  if (!user.roleCodes.includes('DOC_OPR') || user.roleCodes.includes('BUS_MGR') ||
    isSystemAdministrator(user.username, user.roleCodes)) return null;
  return user.id;
}

/** 已连接订单主表的参数化 SQL 条件。别名只由服务端查询指定。 */
export function orderOwnerFilter(ownerId: number | null, alias = 'o') {
  return ownerId === null
    ? { sql: '', params: [] }
    : { sql: ` AND ${alias}.creator_id = ?`, params: [ownerId] };
}

/** 按下游记录的订单 ID 查归属；缺失订单或空创建人均不可见。 */
export function ownedOrderSql(orderIdSql: string, parameter = '?') {
  return `EXISTS (SELECT 1 FROM t_order owned_order
                   WHERE owned_order.id = ${orderIdSql} AND owned_order.creator_id = ${parameter})`;
}

export function orderRefFilter(ownerId: number | null, orderIdSql: string) {
  return ownerId === null
    ? { sql: '', params: [] }
    : { sql: ` AND ${ownedOrderSql(orderIdSql)}`, params: [ownerId] };
}

export async function assertOrderProductVisible(
  runner: DataSource | EntityManager,
  productId: number,
  ownerId: number | null,
) {
  if (ownerId === null) return;
  const rows = await runner.query(
    `SELECT 1 FROM t_order_product p WHERE p.id = ? AND ${ownedOrderSql('p.order_id')}`,
    [productId, ownerId],
  );
  if (!rows.length) throw new NotFoundException('订单产品不存在');
}
