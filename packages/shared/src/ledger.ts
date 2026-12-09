import { UNIT, UNIT_OPTIONS } from './unit';

/** 台账页面和 Excel 主表共用数量表头。原始订单数量逐行显示订单单位。 */
export const LEDGER_QUANTITY_HEADERS = {
  orderQty: '订单数量',
  returnedQty: '外发回厂数(支)',
  assembledQty: '完成数(支)',
  qtyPcs: '订单数(支)',
  inQty: '已入库数(支)',
  productionOwed: '未入库数(支)',
  outQty: '已出货数(支)',
  deliveryOwed: '未出货数(支)',
  stockQty: '库存数量(支)',
} as const;

export function ledgerOrderUnitLabel(unit: string | null | undefined): string {
  const value = unit?.trim() || UNIT.PIECE;
  return UNIT_OPTIONS.find((option) => option.value === value)?.label ?? value;
}

/** 台账支持的排序字段：前后端共用白名单，均在分页前排序。 */
export const LEDGER_SORT_FIELDS = [
  'orderDate',
  'deliveryDate',
  'customerName',
  'productionNo',
  'itemNo',
  'productName',
  'materialCode',
  'dimensionMm',
  'orderQty',
  'returnedQty',
  'assembledQty',
  'qtyPcs',
  'inQty',
  'productionOwed',
  'outQty',
  'deliveryOwed',
  'stockQty',
] as const;

export type LedgerSortField = typeof LEDGER_SORT_FIELDS[number];
export type LedgerSortOrder = 'asc' | 'desc';
