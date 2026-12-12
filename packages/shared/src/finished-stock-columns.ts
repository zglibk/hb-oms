/** 成品出入库列表可设置的字段，按表格默认列序排列。 */
export const FINISHED_STOCK_COLUMN_LABELS = {
  serial: '序号',
  docDate: '单据日期',
  bizType: '业务类型',
  docNo: '单号',
  productionNo: '生产单号',
  productName: '产品名称',
  groupType: '组类型',
  dimension: '规格',
  surfaceType: '表面处理',
  side: '边别',
  unit: '单位',
  quantity: '数量',
  direction: '方向',
  itemNo: '产品代码',
  customer: '客户',
  status: '状态',
  workTeam: '车间',
  creator: '制单人',
  itemCount: '单据明细数',
  totalQty: '单据合计(支)',
  itemRemark: '明细备注',
  docRemark: '单据备注',
} as const;

export type FinishedStockColumnKey = keyof typeof FINISHED_STOCK_COLUMN_LABELS;
export const FINISHED_STOCK_COLUMN_KEYS = Object.keys(FINISHED_STOCK_COLUMN_LABELS) as FinishedStockColumnKey[];
