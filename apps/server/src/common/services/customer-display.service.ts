import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { customerDisplayOf, UNLINKED_CUSTOMER_CODE, type CustomerDisplayFields } from '@hb-oms/shared';
import { SystemConfigService } from '../../modules/system-config/system-config.service';

export interface CustomerReference extends CustomerDisplayFields {
  customerId?: number | null;
  orderId?: number | null;
  orderNo?: string | null;
  orderProductId?: number | null;
}

type CustomerRecord = {
  id: number;
  customerCode: string;
  customerName: string;
  contactPhone: string | null;
  deliveryAddress: string | null;
  deliveryTemplate: string | null;
};

type OrderCustomer = { id: number; orderNo: string; customerId: number | null };

/** 查询条件和 SQL 聚合使用与客户展示相同的识别优先级。调用方提供固定的订单别名。 */
export function orderCustomerCodeSql(alias = 'o'): string {
  return `(CASE WHEN ${alias}.customer_id > 0
    THEN (SELECT c.customer_code FROM t_customer c WHERE c.id = ${alias}.customer_id)
    ELSE (SELECT IF(COUNT(*) = 1, MIN(c.customer_code), NULL)
            FROM t_customer c
           WHERE c.customer_name = NULLIF(TRIM(${alias}.customer_name), '')
             AND BINARY TRIM(c.customer_name) = BINARY TRIM(${alias}.customer_name))
    END)`;
}

const CUSTOMER_FIELDS = `id, customer_code AS customerCode, customer_name AS customerName,
  contact_phone AS contactPhone, delivery_address AS deliveryAddress, delivery_template AS deliveryTemplate`;

@Injectable()
export class CustomerDisplayService {
  constructor(private readonly dataSource: DataSource, private readonly config: SystemConfigService) {}

  async hidden(): Promise<boolean> {
    return (await this.config.getFeatureFlags()).customerNameHidden;
  }

  /** 按订单锚点补齐历史流水的客户ID，再批量查档案。名称只在未关联且唯一时使用。 */
  async resolve(rows: readonly CustomerReference[]): Promise<Map<CustomerReference, CustomerRecord>> {
    const unanchored = rows.filter((row) => !row.customerId && !row.customerCode);
    const orderIds = this.keys(unanchored, (row) => row.orderId);
    const orderNos = this.keys(unanchored, (row) => row.orderNo);
    const productIds = this.keys(unanchored.filter((row) => !row.orderId && !row.orderNo), (row) => row.orderProductId);
    const [ordersById, ordersByNo, products] = await Promise.all([
      this.queryIn<OrderCustomer>('SELECT id, order_no AS orderNo, customer_id AS customerId FROM t_order WHERE id', orderIds),
      this.queryIn<OrderCustomer>('SELECT id, order_no AS orderNo, customer_id AS customerId FROM t_order WHERE order_no', orderNos),
      this.queryIn<{ productId: number; customerId: number | null }>(
        `SELECT p.id AS productId, o.customer_id AS customerId
           FROM t_order_product p JOIN t_order o ON o.id = p.order_id WHERE p.id`,
        productIds,
      ),
    ]);
    const byOrderId = new Map(ordersById.map((row) => [row.id, row.customerId]));
    const byOrderNo = new Map(ordersByNo.map((row) => [row.orderNo, row.customerId]));
    const byProduct = new Map(products.map((row) => [row.productId, row.customerId]));
    const idOf = (row: CustomerReference) => row.customerId
      || (row.orderId ? byOrderId.get(row.orderId) : undefined)
      || (row.orderNo ? byOrderNo.get(row.orderNo) : undefined)
      || (row.orderProductId ? byProduct.get(row.orderProductId) : undefined);
    const needLookup = rows.filter((row) => !row.customerCode);
    const [customersById, customersByName] = await Promise.all([
      this.queryIn<CustomerRecord>(`SELECT ${CUSTOMER_FIELDS} FROM t_customer WHERE id`, this.keys(needLookup, idOf)),
      this.queryIn<CustomerRecord>(
        `SELECT ${CUSTOMER_FIELDS} FROM t_customer WHERE customer_name`,
        this.keys(needLookup.filter((row) => !idOf(row)), (row) => row.customerName?.trim()),
      ),
    ]);
    const byCustomerId = new Map(customersById.map((row) => [row.id, row]));
    const byName = new Map<string, CustomerRecord | null>();
    for (const customer of new Map(customersByName.map((row) => [row.id, row])).values()) {
      const name = customer.customerName.trim();
      byName.set(name, byName.has(name) ? null : customer);
    }
    const resolved = new Map<CustomerReference, CustomerRecord>();
    for (const row of needLookup) {
      const id = idOf(row);
      const customer = id ? byCustomerId.get(id) : byName.get(row.customerName?.trim() || '');
      if (customer) resolved.set(row, customer);
    }
    return resolved;
  }

  /** 为响应中的客户字段附上独立的代码，名称仍用于编辑、历史记录及双列展示。 */
  async attach<T>(data: T): Promise<T> {
    const rows: CustomerReference[] = [];
    const seen = new Set<object>();
    const visit = (value: unknown) => {
      if (!value || typeof value !== 'object' || value instanceof Date || ArrayBuffer.isView(value) || seen.has(value)) return;
      seen.add(value);
      if ('customerName' in value) rows.push(value as CustomerReference);
      Object.values(value).forEach(visit);
    };
    visit(data);
    const resolved = await this.resolve(rows);
    for (const row of rows) {
      if (!row.customerCode) row.customerCode = resolved.get(row)?.customerCode ?? null;
    }
    return data;
  }

  async formatter(rows: readonly CustomerReference[], fallbackToName = false, hidden?: boolean) {
    const useCode = hidden ?? await this.hidden();
    const resolved = useCode ? await this.resolve(rows) : null;
    return {
      hidden: useCode,
      label: (row: CustomerReference) => customerDisplayOf({
        customerName: row.customerName,
        customerCode: row.customerCode || resolved?.get(row)?.customerCode,
      }, useCode, fallbackToName),
    };
  }

  async importResolver(codes: string[]) {
    const distinct = [...new Set(codes.filter((code) => code && code !== UNLINKED_CUSTOMER_CODE))];
    const customers = await this.queryIn<CustomerRecord>(`SELECT ${CUSTOMER_FIELDS} FROM t_customer WHERE customer_code`, distinct);
    const byCode = new Map(customers.map((customer) => [customer.customerCode, customer]));
    return (code: string, previous?: CustomerReference) => {
      if (!code) return { customerId: null, customerName: null };
      if (code === UNLINKED_CUSTOMER_CODE && previous) {
        return { customerId: previous.customerId ?? null, customerName: previous.customerName ?? null };
      }
      const customer = byCode.get(code);
      if (!customer) throw new BadRequestException(`请填写可识别的客户代码（${code}）`);
      return { customerId: customer.id, customerName: customer.customerName };
    };
  }

  private keys<T extends string | number>(
    rows: readonly CustomerReference[],
    keyOf: (row: CustomerReference) => T | null | undefined,
  ): T[] {
    return [...new Set(rows.map(keyOf).filter((value): value is T => Boolean(value)))];
  }

  private async queryIn<T>(prefix: string, keys: Array<number | string>): Promise<T[]> {
    const result: T[] = [];
    for (let offset = 0; offset < keys.length; offset += 500) {
      const batch: T[] = await this.dataSource.query(`${prefix} IN (?)`, [keys.slice(offset, offset + 500)]);
      result.push(...batch);
    }
    return result;
  }
}
