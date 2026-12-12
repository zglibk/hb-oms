/** 呆滞品档案可登记整品或独立部件；与订单部件组共用编码，标签按本模块选项固定。 */
export const DULL_STOCK_PRODUCT_PART_OPTIONS: Array<{ label: string; value: string }> = [
  { label: '整品', value: 'whole' },
  { label: '内轨', value: 'inner' },
  { label: '中轨', value: 'middle' },
  { label: '外轨', value: 'outer' },
  { label: '外中轨', value: 'outer_middle' },
  { label: '外内轨', value: 'outer_inner' },
];

export function dullStockProductPartLabel(value: string | null | undefined): string {
  if (!value) return '';
  return DULL_STOCK_PRODUCT_PART_OPTIONS.find((item) => item.value === value)?.label ?? value;
}

/** 呆滞品流水业务类型：方向由类型唯一决定，前后端不得各自维护映射。 */
export const DULL_STOCK_FLOW_TYPE = {
  CUSTOMER_RETURN: 'customer_return',
  PRODUCTION_ISSUE: 'production_issue',
  PRODUCTION_INBOUND: 'production_inbound',
  SHIPMENT: 'shipment',
  STOCKTAKE_GAIN: 'stocktake_gain',
  STOCKTAKE_LOSS: 'stocktake_loss',
} as const;

export type DullStockFlowType =
  (typeof DULL_STOCK_FLOW_TYPE)[keyof typeof DULL_STOCK_FLOW_TYPE];

export const DULL_STOCK_FLOW_TYPE_OPTIONS: Array<{
  value: DullStockFlowType;
  label: string;
  direction: 1 | -1;
}> = [
  { value: DULL_STOCK_FLOW_TYPE.CUSTOMER_RETURN, label: '客户退货', direction: 1 },
  { value: DULL_STOCK_FLOW_TYPE.PRODUCTION_ISSUE, label: '生产领料', direction: -1 },
  { value: DULL_STOCK_FLOW_TYPE.PRODUCTION_INBOUND, label: '生产入库', direction: 1 },
  { value: DULL_STOCK_FLOW_TYPE.SHIPMENT, label: '出货', direction: -1 },
  { value: DULL_STOCK_FLOW_TYPE.STOCKTAKE_GAIN, label: '盘盈调整', direction: 1 },
  { value: DULL_STOCK_FLOW_TYPE.STOCKTAKE_LOSS, label: '盘亏调整', direction: -1 },
];

export function dullStockFlowDirection(type: string): 1 | -1 | 0 {
  return DULL_STOCK_FLOW_TYPE_OPTIONS.find((item) => item.value === type)?.direction ?? 0;
}

export function dullStockFlowTypeLabel(type: string): string {
  return DULL_STOCK_FLOW_TYPE_OPTIONS.find((item) => item.value === type)?.label ?? type;
}
