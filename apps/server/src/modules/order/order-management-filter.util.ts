import { orderCustomerCodeSql } from '../../common/services/customer-display.service';

/** 订单列表和总计划使用同一组关键字字段。产品字段在当前产品行上匹配。 */
export function orderManagementKeywordColumns(productAlias: 'p' | 'p2') {
  return {
    order: ['o.order_no', 'o.po_no', 'o.production_no', 'o.customer_name', orderCustomerCodeSql()],
    product: [`${productAlias}.item_no`, `${productAlias}.customer_drawing_no`],
  };
}
