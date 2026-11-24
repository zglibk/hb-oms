export const UNLINKED_CUSTOMER_CODE = '未关联客户编码';

export interface CustomerDisplayFields {
  customerName?: string | null;
  customerCode?: string | null;
  /** 未关联历史订单的代码原文，仅用于单客户栏展示。 */
  legacyCustomerCode?: string | null;
}

/** 客户名称和代码分别保留，单客户栏按配置取展示值。 */
export function customerDisplayOf(
  customer: CustomerDisplayFields,
  hidden: boolean,
  fallbackToName = false,
): string {
  const { customerName, customerCode, legacyCustomerCode } = customer;
  if (!hidden) return customerName ?? '';
  if (customerCode) return customerCode;
  if (legacyCustomerCode) return legacyCustomerCode;
  if (!customerName?.trim()) return '';
  return fallbackToName ? customerName : UNLINKED_CUSTOMER_CODE;
}
