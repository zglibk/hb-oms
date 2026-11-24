import request from '@/utils/request';

/** 汇总卡四数（设计文档 §5.2） */
export interface DashboardCards {
  /** 进行中订单数 */
  activeOrders: number;
  /** 总成品欠数（支）：逐个产品行取正后求和，超产不冲抵其他产品 */
  productionOwed: number;
  /** 总发货欠数（支）：同上口径 */
  deliveryOwed: number;
  /** 逾期订单数（交期已过且仍欠发货） */
  overdueOrders: number;
}

/** 待办行（**产品行**粒度）：逾期未发货 / 临近交期共用 */
export interface DashboardOwedRow {
  orderProductId: number;
  orderId: number;
  orderNo: string | null;
  customerName: string | null;
  customerCode?: string | null;
  salesman: string | null;
  merchandiser: string | null;
  productionNo: string | null;
  productModel: string | null;
  /** 产品名称（订单产品名称补「滑轨」/ 分体形态；订单没填时回落产品型号） */
  productName: string | null;
  /** 规格（mm 统一口径）；界面按查看单位现算 mm/寸 */
  dimensionMm: number | null;
  deliveryDate: string | null;
  /** 逾期列表＝已逾期天数；临近列表＝距交期天数（今天为 0） */
  days: number;
  qtyPcs: number;
  deliveryOwed: number;
}

/** 近期外发回厂行（原「超期未回齐」——不再登记计划回厂时间后已无超期基准） */
export interface DashboardOutsourceRow {
  id: number;
  /** 关联订单产品行：首页点击后用它精确打开台账详情。 */
  orderProductId: number | null;
  side: string;
  legacyUnassigned: boolean;
  backDate: string | null;
  processorName: string | null;
  surfaceType: string | null;
  color: string | null;
  productModel: string | null;
  /** 产品名称（订单产品名称补「滑轨」/ 分体形态；订单没填时回落产品型号） */
  productName: string | null;
  productionNo: string | null;
  /** 规格（mm，取自订单产品行；本表快照是展示串，换算不了单位） */
  dimensionMm: number | null;
  /** 订单号快照：生产单号为空时的回落显示值（同外发列表口径） */
  orderNo: string | null;
  returnQty: number;
}

/** 三张待办列表的真实总条数（列表被 topLimit 截断，角标用这个而不是 list.length） */
export interface DashboardCounts {
  overdueOrders: number;
  upcomingOrders: number;
  recentOutsource: number;
}

export interface DashboardSummary {
  cards: DashboardCards;
  overdueOrders: DashboardOwedRow[];
  upcomingOrders: DashboardOwedRow[];
  recentOutsource: DashboardOutsourceRow[];
  counts: DashboardCounts;
  /** 列表区截断条数，界面据此提示「仅显示前 N 条」 */
  topLimit: number;
  /** 「临近交期」窗口天数 */
  upcomingDays: number;
}

export interface DeliveryRiskMetric {
  count: number;
  /** 占当前观察窗口订单数的百分比。 */
  rate: number;
  /** 相比紧邻的上一等长下单日期窗口，百分比变化。 */
  changeRate: number;
}

export interface DeliveryRiskSummary {
  /** 自定义日期范围时为 null。 */
  days: 30 | 60 | 90 | null;
  dateFrom: string;
  dateTo: string;
  total: number;
  overdue: DeliveryRiskMetric;
  upcoming: DeliveryRiskMetric;
  normal: DeliveryRiskMetric;
}

export interface DeliveryRiskQuery {
  days?: 30 | 60 | 90;
  dateFrom?: string;
  dateTo?: string;
}

/** 首页看板汇总（登录即可访问，不挂权限点） */
export const getDashboardSummary = () =>
  request.get<any, DashboardSummary>('/api/dashboard/summary');

/** 首页交付风险分布：预设周期或自定义下单日期范围二选一。 */
export const getDeliveryRisk = (params: DeliveryRiskQuery) =>
  request.get<any, DeliveryRiskSummary>('/api/dashboard/delivery-risk', { params });
