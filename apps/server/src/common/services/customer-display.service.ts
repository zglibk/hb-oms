import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { customerDisplayOf, UNLINKED_CUSTOMER_CODE, type CustomerDisplayFields } from '@hb-oms/shared';
import { Customer } from '../../modules/customer/entities/customer.entity';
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

/** 查询和 SQL 聚合与单客户栏使用相同的识别优先级。别名由调用方固定。 */
export function customerCodeSql(alias: string, historicalOrder = false): string {
  const name = `NULLIF(TRIM(${alias}.customer_name), '')`;
  const nameMatch = `(SELECT CASE COUNT(*)
      WHEN 1 THEN MIN(c.customer_code)
      ${historicalOrder ? `WHEN 0 THEN IF(REGEXP_LIKE(${name}, '[[:Han:]]'), NULL, ${name})` : ''}
    END FROM t_customer c
    WHERE c.customer_name = ${name} AND BINARY TRIM(c.customer_name) = BINARY ${name})`;
  const unlinked = historicalOrder
    ? `COALESCE((SELECT c.customer_code FROM t_customer c
                   WHERE c.customer_code = ${alias}.customer_name
                     AND BINARY c.customer_code = BINARY ${alias}.customer_name), ${nameMatch})`
    : nameMatch;
  return `(CASE WHEN ${alias}.customer_id > 0
    THEN (SELECT c.customer_code FROM t_customer c WHERE c.id = ${alias}.customer_id)
    ELSE ${unlinked}
    END)`;
}

export function orderCustomerCodeSql(alias = 'o'): string {
  return customerCodeSql(alias, true);
}

const CUSTOMER_FIELDS = `id, customer_code AS customerCode, customer_name AS customerName,
  contact_phone AS contactPhone, delivery_address AS deliveryAddress, delivery_template AS deliveryTemplate`;

@Injectable()
export class CustomerDisplayService {
  constructor(private readonly dataSource: DataSource, private readonly config: SystemConfigService) {}

  async hidden(): Promise<boolean> {
    return (await this.config.getFeatureFlags()).customerNameHidden;
  }

  /** 返回已解析的档案，历史展示值不作为档案返回。 */
  async resolve(rows: readonly CustomerReference[]): Promise<Map<CustomerReference, CustomerRecord>> {
    return (await this.lookup(rows)).customers;
  }

  private async lookup(rows: readonly CustomerReference[], manager = this.dataSource.manager) {
    const needLookup = rows.filter((row) => !row.customerCode && !row.legacyCustomerCode);
    const unanchored = needLookup.filter((row) => !row.customerId);
    const orderIds = this.keys(unanchored, (row) => row.orderId);
    const orderNos = this.keys(unanchored, (row) => row.orderNo);
    const [ordersById, ordersByNo] = await Promise.all([
      this.queryIn<OrderCustomer>('SELECT id, order_no AS orderNo, customer_id AS customerId FROM t_order WHERE id', orderIds, manager),
      this.queryIn<OrderCustomer>('SELECT id, order_no AS orderNo, customer_id AS customerId FROM t_order WHERE order_no', orderNos, manager),
    ]);
    const byOrderId = new Map(ordersById.map((row) => [row.id, row]));
    const byOrderNo = new Map(ordersByNo.map((row) => [row.orderNo, row]));
    const orderOf = (row: CustomerReference) =>
      (row.orderId ? byOrderId.get(row.orderId) : undefined)
      ?? (row.orderNo ? byOrderNo.get(row.orderNo) : undefined);
    const productIds = this.keys(unanchored.filter((row) => !orderOf(row)), (row) => row.orderProductId);
    const products = await this.queryIn<OrderCustomer & { productId: number }>(
      `SELECT p.id AS productId, o.id, o.order_no AS orderNo, o.customer_id AS customerId
         FROM t_order_product p JOIN t_order o ON o.id = p.order_id WHERE p.id`,
      productIds,
      manager,
    );
    const byProduct = new Map(products.map((row) => [row.productId, row]));
    const anchorOf = (row: CustomerReference) => orderOf(row)
      ?? (row.orderProductId ? byProduct.get(row.orderProductId) : undefined);
    const idOf = (row: CustomerReference) => row.customerId
      || anchorOf(row)?.customerId;
    const withoutId = needLookup.filter((row) => !idOf(row));
    const [customersById, customersByName, customersByCode] = await Promise.all([
      this.queryIn<CustomerRecord>(`SELECT ${CUSTOMER_FIELDS} FROM t_customer WHERE id`, this.keys(needLookup, idOf), manager),
      this.queryIn<CustomerRecord>(
        `SELECT ${CUSTOMER_FIELDS} FROM t_customer WHERE customer_name`,
        this.keys(withoutId, (row) => row.customerName?.trim()),
        manager,
      ),
      this.queryIn<CustomerRecord>(
        `SELECT ${CUSTOMER_FIELDS} FROM t_customer WHERE customer_code`,
        this.keys(withoutId.filter(anchorOf), (row) => row.customerName),
        manager,
      ),
    ]);
    const byCustomerId = new Map(customersById.map((row) => [row.id, row]));
    const byName = new Map<string, CustomerRecord | null>();
    for (const customer of new Map(customersByName.map((row) => [row.id, row])).values()) {
      const name = customer.customerName.trim();
      byName.set(name, byName.has(name) ? null : customer);
    }
    const byCode = new Map(customersByCode.map((row) => [row.customerCode, row]));
    const customers = new Map<CustomerReference, CustomerRecord>();
    const legacyCodes = new Map<CustomerReference, string>();
    for (const row of needLookup) {
      const id = idOf(row);
      const raw = row.customerName ?? '';
      const name = raw.trim();
      const order = anchorOf(row);
      const customer = id
        ? byCustomerId.get(id)
        : (order ? byCode.get(raw) : undefined) ?? byName.get(name);
      if (customer) customers.set(row, customer);
      else if (!id && order && name && !byName.has(name) && !/\p{Script=Han}/u.test(name)) {
        legacyCodes.set(row, name);
      }
    }
    return { customers, legacyCodes };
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
    const { customers, legacyCodes } = await this.lookup(rows);
    for (const row of rows) {
      if (!row.customerCode) row.customerCode = customers.get(row)?.customerCode ?? null;
      const legacyCode = legacyCodes.get(row);
      if (legacyCode) row.legacyCustomerCode = legacyCode;
    }
    return data;
  }

  async formatter(rows: readonly CustomerReference[], fallbackToName = false, hidden?: boolean, manager?: EntityManager) {
    const useCode = hidden ?? await this.hidden();
    const resolved = useCode ? await this.lookup(rows, manager) : null;
    return {
      hidden: useCode,
      label: (row: CustomerReference) => customerDisplayOf({
        customerName: row.customerName,
        customerCode: row.customerCode || resolved?.customers.get(row)?.customerCode,
        legacyCustomerCode: row.legacyCustomerCode || resolved?.legacyCodes.get(row),
      }, useCode, fallbackToName),
    };
  }

  /** 出库以档案名称判断收货方，同名多码仍可同单。 */
  async deliveryRecipients(rows: readonly CustomerReference[], manager?: EntityManager) {
    const { customers, legacyCodes } = await this.lookup(rows, manager);
    return rows.map((row) => {
      const customer = customers.get(row);
      return {
        customer,
        name: customer?.customerName.trim() || row.customerName?.trim() || '',
        fields: {
          customerName: row.customerName,
          customerCode: row.customerCode || customer?.customerCode,
          legacyCustomerCode: row.legacyCustomerCode || legacyCodes.get(row),
        },
      };
    });
  }

  async attachDeliveryCustomerNames<T extends CustomerReference>(rows: T[]) {
    const recipients = await this.deliveryRecipients(rows);
    return rows.map((row, index) => Object.assign(row, recipients[index].fields, {
      deliveryCustomerName: recipients[index].name,
    }));
  }

  async describeDeliveryConflict(recipients: ReadonlyArray<{ name: string; fields: CustomerDisplayFields }>) {
    const names = new Set(recipients.map((row) => row.name));
    if (names.size <= 1) return null;
    const hidden = await this.hidden();
    const labels = new Set(recipients.map((row) =>
      (hidden ? customerDisplayOf(row.fields, true) : row.name) || '未填客户',
    ));
    return { count: names.size, labels: [...labels].join('、') };
  }

  /** 可手填的业务表在选择档案时保存可信快照，并与删除客户互斥。 */
  async customerSnapshot(manager: EntityManager, input: CustomerReference, previous?: CustomerReference) {
    const { customerId, customerName } = input;
    if (customerId === undefined && (customerName === undefined || customerName === previous?.customerName)) {
      return { customerId: previous?.customerId ?? null, customerName: previous?.customerName ?? null };
    }
    if (customerId == null) return { customerId: null, customerName: customerName?.trim() || null };
    if (previous?.customerId === customerId && (customerName === undefined || customerName === previous.customerName)) {
      return { customerId, customerName: previous.customerName ?? null };
    }
    const customer = await manager.getRepository(Customer).findOne({
      select: { id: true, customerName: true },
      where: { id: customerId },
      lock: { mode: 'pessimistic_read' },
    });
    if (!customer) throw new BadRequestException('所选客户不存在，请重新选择');
    return { customerId: customer.id, customerName: customer.customerName };
  }

  async importResolver(manager: EntityManager, codes: string[]) {
    const distinct = [...new Set(codes.filter((code) => code && code !== UNLINKED_CUSTOMER_CODE))];
    const customers = await this.queryIn<CustomerRecord>(
      `SELECT ${CUSTOMER_FIELDS} FROM t_customer WHERE customer_code`,
      distinct,
      manager,
      ' ORDER BY id FOR SHARE',
    );
    const byCode = new Map(customers.map((customer) => [customer.customerCode, customer]));
    return (code: string, previous?: CustomerReference) => {
      if (!code) return { customerId: null, customerName: null };
      if (code === UNLINKED_CUSTOMER_CODE && previous) {
        return { customerId: previous.customerId ?? null, customerName: previous.customerName ?? null };
      }
      const customer = byCode.get(code);
      if (!customer) throw new BadRequestException(`请填写可识别的客户代码（${code}）`);
      if (previous?.customerId === customer.id) {
        return { customerId: customer.id, customerName: previous.customerName ?? customer.customerName };
      }
      return { customerId: customer.id, customerName: customer.customerName };
    };
  }

  private keys<T extends string | number>(
    rows: readonly CustomerReference[],
    keyOf: (row: CustomerReference) => T | null | undefined,
  ): T[] {
    return [...new Set(rows.map(keyOf).filter((value): value is T => Boolean(value)))];
  }

  private async queryIn<T>(
    prefix: string,
    keys: Array<number | string>,
    manager = this.dataSource.manager,
    suffix = '',
  ): Promise<T[]> {
    const result: T[] = [];
    for (let offset = 0; offset < keys.length; offset += 500) {
      const batch: T[] = await manager.query(`${prefix} IN (?)${suffix}`, [keys.slice(offset, offset + 500)]);
      result.push(...batch);
    }
    return result;
  }
}
