import request from '@/utils/request';
import { downloadFile, downloadXlsx } from '@/utils/download';
import type { DeliveryNote } from './finished-stock';
import type { PageResult } from './customer';

/**
 * 呆滞品档案行（整品或部件类别库存，逐批建档）。
 *
 * 四个数量列一律按本行 `unit` 计（1套=2支）；
 * `结存数 = 期初数 + 入库数 − 出库数`，其中入库数/出库数是流水累计值。
 */
export interface DullStockRow {
  id: number;
  itemNo: string;
  productName: string;
  customerName: string;
  customerId?: number | null;
  customerCode?: string | null;
  productPart: string;
  productionNo: string;
  productModel: string;
  productType: string;
  railSection: string;
  dimensionMm: number;
  dimensionText: string;
  materialThickness: string;
  surfaceType: string;
  color: string;
  side: string;
  /** set 套 / piece 支 */
  unit: string;
  /** 档案建立 / 纳入呆滞品台账的业务日期 */
  filingDate: string;
  openingQty: number;
  inboundQty: number;
  outboundQty: number;
  /** 月份为空时为全生命周期累计；选择月份后为该月流水合计 */
  periodInboundQty?: number;
  periodOutboundQty?: number;
  periodOpeningQty?: number;
  periodClosingQty?: number;
  periodCustomerReturnQty?: number;
  periodCustomerReturnDates?: string;
  periodProductionIssueQty?: number;
  periodProductionIssueDates?: string;
  periodProductionInboundQty?: number;
  periodProductionInboundDates?: string;
  periodShipmentQty?: number;
  periodShipmentDates?: string;
  balanceQty: number;
  remark: string | null;
  creatorName: string | null;
  updaterName: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 库存变动流水行；balanceAfter 由服务端按 id 正序累计推导，不落库 */
export interface DullStockFlowRow {
  id: number;
  dullId: number;
  /** 1 入库 / -1 出库 */
  direction: number;
  flowType: string;
  quantity: number;
  balanceAfter: number;
  flowDate: string;
  reason: string;
  remark: string | null;
  creatorName: string | null;
  createdAt: string;
}

export interface DullStockQuery {
  page?: number;
  pageSize?: number;
  keyword?: string;
  surfaceType?: string;
  side?: string;
  /** 月度台账起止日期（含起止当天）；页面按自然月成对传入 */
  flowDateFrom?: string;
  flowDateTo?: string;
  onlyInStock?: boolean;
}

export interface DullStockSummary {
  rows: number;
  /** 结存合计：各行单位不同，一律折成支再汇总 */
  totalBalancePcs: number;
  /** 当前统计口径下的分类流水合计：月份为空看累计，选择月份看当月；统一折成支 */
  periodInboundPcs: number;
  periodOutboundPcs: number;
  periodOpeningPcs: number;
  periodCustomerReturnPcs: number;
  periodProductionIssuePcs: number;
  periodProductionInboundPcs: number;
  periodShipmentPcs: number;
  periodAdjustmentPcs: number;
}

/** 建档/编辑入参（属性 + 单位 + 建档日期 + 期初数；入库数/出库数不在此列） */
export interface DullStockPayload {
  itemNo: string;
  productName?: string;
  customerName?: string;
  customerId?: number | null;
  productPart?: string;
  productionNo?: string;
  productModel?: string;
  productType?: string;
  railSection?: string;
  dimensionMm?: number;
  dimensionText?: string;
  materialThickness?: string;
  surfaceType?: string;
  color?: string;
  side?: string;
  unit: string;
  filingDate: string;
  openingQty: number;
  remark?: string;
}

/** 登记一笔库存变动（入库数/出库数的唯一写入口） */
export interface DullStockFlowPayload {
  occurredAt?: string;
  lateVersion?: string;
  requestId?: string;
  flowType: string;
  quantity: number;
  flowDate: string;
  reason?: string;
  remark?: string;
}

export const getDullStockList = (params: DullStockQuery) =>
  request.get<any, PageResult<DullStockRow>>('/api/dull-stock', { params });

export const getDullStockSummary = (params: DullStockQuery) =>
  request.get<any, DullStockSummary>('/api/dull-stock/summary', { params });

export const getDullStockFlows = (params: {
  dullId: number;
  page?: number;
  pageSize?: number;
  flowDateFrom?: string;
  flowDateTo?: string;
}) =>
  request.get<any, PageResult<DullStockFlowRow>>('/api/dull-stock/flow', { params });

export const createDullStock = (data: DullStockPayload) =>
  request.post<any, { id: number; balanceQty: number }>('/api/dull-stock', data);

export const updateDullStock = (id: number, data: DullStockPayload) =>
  request.put<any, { id: number; balanceQty: number }>(`/api/dull-stock/${id}`, data);

export const deleteDullStock = (id: number) => request.delete(`/api/dull-stock/${id}`);

export const createDullStockFlow = (id: number, data: DullStockFlowPayload) =>
  request.post<any, { id: number; dullId: number; balanceQty: number }>(
    `/api/dull-stock/${id}/flow`,
    data,
  );

/** 删除录错的流水；服务端同事务回滚累计数 */
export const previewDullStockFlowRemoval = (flowId: number) =>
  request.get<unknown, import('./finished-stock').LateMovementPreview>(`/api/dull-stock/flow/${flowId}/remove-preview`);

export const deleteDullStockFlow = (flowId: number, lateVersion?: string) =>
  request.delete<any, { id: number; dullId: number; balanceQty: number }>(
    `/api/dull-stock/flow/${flowId}`,
    { params: { lateVersion } },
  );

export const getDullStockDeliveryNote = (flowId: number) =>
  request.get<any, DeliveryNote>(`/api/dull-stock/flow/${flowId}/delivery-note`);

export const downloadDullStockDeliveryNotePdf = (
  flowId: number,
  fallbackName: string,
  options?: { profileId?: number; version?: number; templateCode?: string },
) => downloadFile(`/api/dull-stock/flow/${flowId}/delivery-note-pdf`, options, fallbackName);

/** 导出当前筛选结果（服务端按筛选全量导出，超 5000 行会拒绝） */
export const downloadDullStockExport = (params: DullStockQuery) =>
  downloadXlsx('/api/dull-stock/export', params, '呆滞品清单.xlsx');

/** 下载导入模板（只含建档字段；入库数/出库数不可导入） */
export const downloadDullStockTemplate = () =>
  downloadXlsx('/api/dull-stock/import-template', undefined, '呆滞品导入模板.xlsx');

/**
 * 批量导入建档。整批全有全无：任一行有问题会整批回滚，
 * 逐行原因经 err.errors 回传，err.failedCount / err.totalCount 给出计数。
 */
export const importDullStock = (file: File) => {
  const fd = new FormData();
  fd.append('file', file);
  return request.post<any, { total: number; created: number }>('/api/dull-stock/import', fd, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
};

export const previewDullStockFlow = (id: number, data: DullStockFlowPayload) =>
  request.post<unknown, import('./finished-stock').LateMovementPreview>(`/api/dull-stock/${id}/flow-preview`, data);
