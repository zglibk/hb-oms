import request from '@/utils/request';
import { downloadFile, downloadXlsx } from '@/utils/download';
import type { PageResult } from './customer';
import type { FinishedStockColumnKey } from '@hb-oms/shared';

/** 出入库明细行（锚定订单**产品行** + 边别） */
export interface FinishedItemRow {
  id: number;
  docId: number;
  orderId: number;
  orderProductId: number;
  orderNo: string | null;
  customerName: string | null;
  customerCode?: string | null;
  legacyCustomerCode?: string | null;
  deliveryCustomerName?: string;
  productionNo: string | null;
  itemNo: string | null;
  productName: string | null;
  /** 订单产品的部件组构成，按配置顺序返回。 */
  groupTypes: string[];
  productModel: string | null;
  productType: string | null;
  /** 部件组类型：挂订单的成品是整套滑轨故恒为 null，仅纯属性期初行可能有值 */
  groupType: string | null;
  railSection: string | null;
  dimensionText: string | null;
  dimensionMm: number | null;
  /** 订单部件组料厚，按组序去重后并列。 */
  materialThickness?: string | null;
  surfaceType: string | null;
  color: string | null;
  /** 边别：含卡口 left/right，其余 '' */
  side: string;
  batchNo: string;
  /** 数量恒为正，方向看单头 direction */
  quantity: number;
  originItemId: number | null;
  remark: string | null;
  sort: number;
  /** 详情附带：已被红字冲销数量 / 可再冲销余量 */
  reversedQty?: number;
  reversibleQty?: number;
}

/** 出入库单据头 */
export interface FinishedDocRow {
  id: number;
  docNo: string;
  bizType: string;
  /** 1入库 -1出库 */
  direction: number;
  docDate: string;
  /** 车间（字典 assembly_workshop 值；2026-08-13 前是自由文本班组名，历史值原样返回） */
  workTeam: string | null;
  /** 机台号已停用录入，仅历史单据有值 */
  machineNo: string | null;
  originDocId: number | null;
  status: number;
  remark: string | null;
  creatorName: string | null;
  updaterName: string | null;
  createdAt: string;
  updatedAt: string;
  items?: FinishedItemRow[];
  itemCount?: number;
  totalQty?: number;
  /** 当前用户能否编辑 / 作废 / 确认草稿：只有创建人与出入库主管角色（列表与详情带出） */
  canModify?: boolean;
  /** 谁能改（提示文案，仅详情带出），如「创建人（张三）或计划经理」 */
  editors?: string;
}

export interface FinishedDocLine {
  doc: FinishedDocRow;
  item: FinishedItemRow | null;
}

/** 库存余额行（锚定订单**产品行** + 边别 + 批次；不挂订单的纯属性行锚点为 0） */
export interface BalanceRow {
  id: number;
  orderId: number;
  orderProductId: number;
  orderNo: string | null;
  customerName: string | null;
  customerCode?: string | null;
  productionNo: string | null;
  itemNo: string;
  productName: string;
  /** 订单产品的部件组构成，按配置顺序返回。 */
  groupTypes: string[];
  productModel: string;
  productType: string;
  groupType: string;
  railSection: string;
  dimensionMm: number;
  dimensionText: string;
  surfaceType: string;
  color: string;
  side: string;
  batchNo: string;
  quantity: number;
}

/** 产品行的某个边别：入库看 quota、出库看 stockQty */
export interface StockSideInfo {
  side: string;
  sideLabel: string;
  assembledQty: number;
  inboundQty: number;
  /** 可入库量（入库硬上限） */
  quota: number;
  /** 当前结存（出库硬上限） */
  stockQty: number;
  /** 订单应发数（支；卡口产品已按左/右边别拆分） */
  orderedQty: number;
  /** 累计销售出库数（支；已确认销售出库与对应红字冲销自然抵扣） */
  outboundQty: number;
  /** 发货欠数（支；允许为负数以反映超发） */
  deliveryOwed: number;
}

/** 可出入库的**产品行**选项（2026-08-10 由部件组升级——入库对象是装配产出的整套滑轨） */
export interface StockGroupOption {
  orderProductId: number;
  orderId: number;
  orderNo: string | null;
  customerName: string | null;
  customerCode?: string | null;
  legacyCustomerCode?: string | null;
  deliveryCustomerName?: string;
  productionNo: string | null;
  itemNo: string | null;
  productModel: string | null;
  /** 产品名称（同货号拆多行时的辅助区分） */
  productName: string | null;
  /** 产品自身边别：left/right 为单边 SKU，空串为左右成对。 */
  productSide: string;
  productType: string | null;
  /** 订单产品配置的部件组类型，顺序与订单表单一致。 */
  groupTypes: string[];
  /** 轨道节数；产品级组类型展示据此判断是否覆盖整品。 */
  railSection: string | null;
  dimensionText: string | null;
  surfaceType: string | null;
  color: string | null;
  /** 产品支数（订单数口径） */
  qtyPcs: number;
  socket: boolean;
  sides: StockSideInfo[];
  /** 选择器本地全局搜索索引；仅展示候选时使用，不提交到业务单据。 */
  searchText?: string;
}

/** 选择器中由当前可选订单产品全量去重得到的下拉项 */
export interface StockGroupFilterOptions {
  customerNames: string[];
  productModels: string[];
  /** 单值产品类型；组合类型拆开去重，筛选时按包含匹配 */
  productTypes: string[];
  surfaceTypes: string[];
  colors: string[];
}

export interface FinishedDocQuery {
  page?: number;
  pageSize?: number;
  keyword?: string;
  productionNo?: string;
  productName?: string;
  groupType?: string;
  dimensionMm?: number;
  dimensionInch?: number;
  bizType?: string;
  direction?: number;
  status?: number;
  dateFrom?: string;
  dateTo?: string;
}

export type FinishedDocExportMode = 'combined' | 'split';
export interface FinishedDocExportQuery extends FinishedDocQuery {
  exportMode: FinishedDocExportMode;
}

export interface FinishedItemPayload {
  orderProductId: number;
  side?: string;
  batchNo?: string;
  quantity: number;
  remark?: string;
  sort?: number;
}

export interface FinishedDocPayload {
  bizType: string;
  docDate: string;
  /** 车间（字典 assembly_workshop 值）；机台号已停用录入，payload 不再携带 */
  workTeam?: string;
  remark?: string;
  items: FinishedItemPayload[];
}

export type CreateFinishedDocPayload = FinishedDocPayload & { createRequestId: string };

export interface ReversePayload {
  lateVersion?: string;
  createRequestId: string;
  docDate: string;
  reason: string;
  /** 不传 = 整单按剩余可冲量全额冲销 */
  items?: Array<{ originItemId: number; quantity: number }>;
}

export const getFinishedDocList = (params: FinishedDocQuery) =>
  request.get<any, PageResult<FinishedDocRow>>('/api/finished-stock', { params });

export const getFinishedDocLines = (params: FinishedDocQuery) =>
  request.get<any, PageResult<FinishedDocLine> & { itemTotal: number }>('/api/finished-stock/lines', { params });

interface FinishedStockColumnPreferences {
  hiddenColumns: FinishedStockColumnKey[] | null;
}

export const getFinishedStockColumnPreferences = () =>
  request.get<unknown, FinishedStockColumnPreferences>('/api/finished-stock/column-preferences');

export const saveFinishedStockColumnPreferences = (hiddenColumns: FinishedStockColumnKey[], onlyIfUnset = false) =>
  request.put<unknown, FinishedStockColumnPreferences>('/api/finished-stock/column-preferences', { hiddenColumns, onlyIfUnset });

export const getFinishedShutdownStatus = () =>
  request.get<unknown, { frozen: boolean }>('/api/finished-stock/shutdown-status', { __silent: true } as any);

export const getFinishedDocDetail = (id: number) =>
  request.get<any, FinishedDocRow & { totalQty: number }>(`/api/finished-stock/${id}`);

/**
 * 导出当前筛选的出入库记录：**一行一条明细**（单头字段冗余到每行），
 * 便于按产品/客户筛选透视。服务端分批导出全部命中单据，空结果会拒绝。
 */
export const downloadFinishedDocExport = (params: FinishedDocExportQuery) =>
  downloadXlsx(
    '/api/finished-stock/export',
    params,
    params.exportMode === 'split' ? '成品出入库记录-按方向分表.xlsx' : '成品出入库记录.xlsx',
    { timeout: 0 },
  );

export interface StockBalanceQuery {
  page?: number;
  pageSize?: number;
  keyword?: string;
  orderProductId?: number;
  side?: string;
  surfaceType?: string;
  onlyInStock?: boolean;
}

export const getStockBalance = (params: StockBalanceQuery) =>
  request.get<any, PageResult<BalanceRow>>('/api/finished-stock/balance', { params });

/** 导出当前筛选的成品库存（服务端按筛选全量导出，超 5000 行会拒绝） */
export const downloadStockBalanceExport = (params: StockBalanceQuery) =>
  downloadXlsx('/api/finished-stock/balance/export', params, '成品库存.xlsx');

/** 下载导入模板：已预填可录期初的产品行，只需填「期初数量」列 */
export const downloadStockBalanceTemplate = () =>
  downloadXlsx('/api/finished-stock/balance/import-template', undefined, '成品库存导入模板.xlsx');

/**
 * 批量导入成品库存。
 *
 * 落地成**一张 FGO 期初单并立即生效**，由单据驱动余额——库存不会被直接改写
 * （§5.6：确认是唯一驱动余额的入口）。整批全有全无：任一行有问题会整批回滚，
 * 逐行原因经 err.errors 回传，err.failedCount / err.totalCount 给出计数。
 */
export const importStockBalance = (
  file: File,
  docDate: string,
  createRequestId: string,
  remark?: string,
) => {
  const fd = new FormData();
  fd.append('file', file);
  fd.append('docDate', docDate);
  fd.append('createRequestId', createRequestId);
  if (remark) fd.append('remark', remark);
  return request.post<any, { total: number; docNo: string; itemCount: number } & FinishSyncResult>(
    '/api/finished-stock/balance/import',
    fd,
    { headers: { 'Content-Type': 'multipart/form-data' } },
  );
};

/**
 * 可出入库的订单产品行选项（成品出入库建单 + 期初录入共用）。
 * `onlyOpening`：期初录入页传 true，只列「期初补录」订单——期初豁免装配闸门，
 * 挂到正常订单上等于绕过闸门凭空加库存（服务端另有硬校验）。
 */
export const getStockGroupOptions = (params: {
  keyword?: string;
  orderNo?: string;
  customerName?: string;
  productionNo?: string;
  productModel?: string;
  /** 单值包含匹配：如 self_lock 可命中 standard,self_lock */
  productType?: string;
  surfaceType?: string;
  color?: string;
  deliveryFrom?: string;
  deliveryTo?: string;
  bizType?: string;
  limit?: number;
  onlyOpening?: boolean;
  /** 返回本地筛选所需的完整搜索文本；普通额度查询无需携带。 */
  includeSearchText?: boolean;
}) => request.get<any, StockGroupOption[]>('/api/finished-stock/group-options', { params });

/** 产品选择器的级联去重下拉项；各字段只由它之前的上级下拉条件收窄 */
export const getStockGroupFilterOptions = (params: {
  customerName?: string;
  productModel?: string;
  productType?: string;
  surfaceType?: string;
  color?: string;
  deliveryFrom?: string;
  deliveryTo?: string;
  onlyOpening?: boolean;
} = {}) =>
  request.get<any, StockGroupFilterOptions>('/api/finished-stock/group-filter-options', { params });

export const createFinishedDoc = (data: CreateFinishedDocPayload) =>
  request.post<any, { id: number; docNo: string }>('/api/finished-stock', data);

export const updateFinishedDoc = (id: number, data: FinishedDocPayload) =>
  request.put(`/api/finished-stock/${id}`, data);

/** 确认/冲销后订单状态的自动同步结果（§3.1：发货欠数 ≤ 0 自动完结，回正自动重开） */
export interface FinishSyncResult {
  /** 本次被自动完结的订单号 */
  finished?: string[];
  /** 本次被自动重开的订单号 */
  reopened?: string[];
}

export interface FinishedConfirmation {
  occurredAt: string;
  lateVersion?: string;
  requestId?: string;
}
export interface LateMovementPreview {
  version: string;
  rows: Array<{ lineId: number; docNo: string; priorDelta: number; delta: number }>;
}

export const previewFinishedConfirmation = (id: number, data: FinishedConfirmation) =>
  request.post<unknown, LateMovementPreview>(`/api/finished-stock/${id}/confirm-preview`, data, { __silent: true } as any);
export const confirmFinishedDoc = (id: number, data: FinishedConfirmation) =>
  request.post<unknown, FinishSyncResult>(`/api/finished-stock/${id}/confirm`, data, { __silent: true } as any);

export const cancelFinishedDoc = (id: number) => request.post(`/api/finished-stock/${id}/cancel`);

export const deleteFinishedDoc = (id: number) =>
  request.delete<unknown, { id: number; docNo: string }>(`/api/finished-stock/${id}`);

export const previewFinishedReversal = (id: number, data: ReversePayload) =>
  request.post<unknown, LateMovementPreview>(`/api/finished-stock/${id}/reverse-preview`, data);

export const reverseFinishedDoc = (id: number, data: ReversePayload) =>
  request.post<any, { id: number; docNo: string } & FinishSyncResult>(
    `/api/finished-stock/${id}/reverse`,
    data,
  );

/* ==================== 送货单打印 ==================== */

/**
 * 送货单一行——**模板无关的全字段行**：服务端把候选字段都给出来，
 * 哪几列上纸面、列叫什么名，由模板注册表 constants/delivery-note.ts 决定。
 */
export interface DeliveryNoteRow {
  seq: number;
  orderProductId: number;
  /** 含卡口产品的边别；非卡口为空 */
  side: string;
  /** 左 / 右；非卡口为空 */
  sideLabel: string;
  /** 采购单编号 / 合同编号 */
  poNo: string;
  /** 物料编码 / 产品编码（客户方编码）——两套模板叫法不同，取的是同一个字段 */
  materialCode: string;
  /**
   * 客户图号：送货单上没有独立列，只作**编码列的回退值**
   * （客户方编码没录时印它，客户拿这两个号都能对上货）。
   */
  customerDrawingNo: string;
  productName: string;
  /** 产品要求描述（耐斯克模板的「品名」栏取它） */
  productRequirement: string;
  /** 产品型号（上面两个都空时的回落值） */
  productModel: string;
  itemNo: string;
  /** 规格：英寸录入 → 17寸；mm 录入 → 425mm */
  specText: string;
  /** 料厚：各部件组料厚按组序去重「/」并列（2026-09-26 起送货单通用版印） */
  materialThickness: string;
  /** 通用送货单「表面处理」格：订单表面处理中文名与颜色用「/」拼接，颜色为空时只印表面处理；受 §5.7 全局颜色开关控制 */
  color: string;
  /** 已按订单单位折算后的数量（奇数支折套会出现 0.5） */
  qty: number;
  /** set / piece */
  unit: string;
  /** 套 / 支 */
  unitLabel: string;
  /** 支数原值（内部口径，对账用） */
  qtyPcs: number;
  /** 海宝内部单号 = 生产单号 */
  productionNo: string;
  orderNo: string;
  remark: string;
}

export interface DeliveryNote {
  docId: number;
  docNo: string;
  /** 纸面「NO:」——由出库单号派生（FGO260814-0001 → 20260814-0001），不采番 */
  deliveryNo: string;
  docDate: string;
  bizType: string;
  status: number;
  /** 单头备注 → 纸面合计行的备注格（车间写「共19托」这类装箱信息） */
  remark: string;
  /** 制单 = 开这张出库单的人 */
  creatorName: string;
  customerName: string;
  customerCode: string;
  customerCodeLabels?: string[];
  customerPhone: string;
  customerAddress: string;
  /** 客户绑定的模板编码；空串 = 取系统配置的全局默认 */
  templateCode: string;
  salesman: string;
  merchandiser: string;
  rows: DeliveryNoteRow[];
  /** 分单位合计（混着套与支时并列，不加成一个数） */
  totals: Array<{ unit: string; unitLabel: string; qty: number }>;
  /** 全单单位是否一致 */
  unitConsistent: boolean;
  /** 一致时的单位中文；不一致为 null（表头退化为「数量」） */
  unitLabel: string | null;
}

/** 送货单取数（只有销售出库单可打；已作废/跨客户会被服务端拒绝） */
export const getDeliveryNote = (id: number) =>
  request.get<any, DeliveryNote>(`/api/finished-stock/${id}/delivery-note`);

/**
 * 《送货单》PDF：服务端用无头浏览器渲染 /finished-stock/delivery-note 打印页出 PDF，
 * 点一下直接下载（不弹打印对话框），同《生产任务单》做法。
 */
export const downloadDeliveryNotePdf = (
  id: number,
  fallbackName: string,
  options?: { profileId?: number; version?: number; templateCode?: string },
) => downloadFile(`/api/finished-stock/${id}/delivery-note-pdf`, options, fallbackName);

/* ==================== 入库单打印 ==================== */

/** 入库单一行（纸面字段候选集，见 §5.6） */
export interface InboundNoteRow {
  seq: number;
  orderProductId: number;
  /** 含卡口产品的边别；非卡口为空 */
  side: string;
  /** 纸面「边别」栏：左 / 右；非卡口为「—」 */
  sideLabel: string;
  /** 纸面「产品名称」栏：产品型号，如 45#自锁外中轨 */
  productModel: string;
  /** 产品类型中文组合（如「普通自锁」），保留给兼容调用方 */
  productTypeText: string;
  /** 纸面「产品代码」栏（2026-09-25 起）：货号 */
  itemNo: string;
  /** 纸面「产品名称」栏（产品代码与规格之间）：订单产品行的产品名称原文 */
  productName: string;
  /** 历史「类别」候选值；2026-10-24 起入库单不再展示该列 */
  categoryText: string;
  /** 纸面「料厚」栏（2026-09-25 新增）：各部件组料厚按组序去重、「/」并列，如「1.2/1.0」 */
  materialThickness: string;
  /** 纸面「规格」栏：英寸录入 → 17寸；mm 录入 → 425mm */
  specText: string;
  /** 纸面「表面处理」格：优先为表面处理中文名，空值时回落颜色；受 §5.7 全局颜色开关控制 */
  color: string;
  /** 卡口单边按支显示；非卡口按订单单位折算 */
  qty: number;
  /** set / piece */
  unit: string;
  /** 套 / 支 */
  unitLabel: string;
  /** 支数原值（内部口径，对账用） */
  qtyPcs: number;
  productionNo: string;
  orderNo: string;
  remark: string;
}

export interface InboundNote {
  docId: number;
  /** 纸面「入库单号」——直接印系统单号（FGI260814-0001），不派生、不加 NO 前缀 */
  docNo: string;
  docDate: string;
  bizType: string;
  status: number;
  /** 纸面单头的「车间：」（服务端已转中文） */
  workshopLabel: string;
  remark: string;
  /** 签名栏「制单」= 开这张入库单的人 */
  creatorName: string;
  rows: InboundNoteRow[];
  /** 分单位合计（纸面暂不印合计行，模板没有这一行） */
  totals: Array<{ unit: string; unitLabel: string; qty: number }>;
  unitConsistent: boolean;
  unitLabel: string | null;
}

/** 入库单取数（只有生产入库单可打；已作废/无明细会被服务端拒绝） */
export const getInboundNote = (id: number) =>
  request.get<any, InboundNote>(`/api/finished-stock/${id}/inbound-note`);

/**
 * 《入库单》PDF：服务端用无头浏览器渲染 /finished-stock/inbound-note 打印页出 PDF，
 * 点一下直接下载（不弹打印对话框），同《送货单》做法。纸面取当前选择的已发布纸型，默认 A4 纵向。
 */
export const downloadInboundNotePdf = (
  id: number,
  fallbackName: string,
  options?: { profileId?: number; version?: number },
) => downloadFile(`/api/finished-stock/${id}/inbound-note-pdf`, options, fallbackName);
