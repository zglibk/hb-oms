import { STOCKTAKE_DIFFERENCE_REPORTS, type CustomerDisplayFields, type StocktakeExportLayout, type StocktakeLedger, type StocktakePolicy } from '@hb-oms/shared';
import request from '@/utils/request';
import { downloadXlsx } from '@/utils/download';
import type { PageResult } from './customer';

export type CountStage = 'initial' | 'recount';
export type StocktakeRegisterKind = 'pending' | 'unassigned';

export interface StocktakeRegisterFilters {
  itemNo?: string;
  productName?: string;
  batchNo?: string;
  docNo?: string;
  keyword?: string;
  sourceClue?: string;
  side?: string;
  dimensionMm?: number;
  adjustedFrom?: string;
  adjustedTo?: string;
  createdFrom?: string;
  createdTo?: string;
  balance?: 'positive' | 'zero';
}

export interface StocktakeSource extends CustomerDisplayFields {
  id: number;
  itemNo: string;
  productName: string;
  side: string;
  batchNo?: string;
  partType?: string;
  orderNo?: string;
  productionNo?: string;
  materialThickness?: string;
  railSection?: string;
  productType?: string;
  productPart?: string;
  source?: string;
  dimensionMm: number;
}
export interface StocktakeCount {
  id: string;
  lineId: number;
  roundNo: number;
  stage: CountStage;
  location: string;
  qty: number;
  countedAt: string;
  operatorName: string;
}
export interface StocktakeRegisterRow {
  id: number;
  taskId: number;
  docNo: string;
  source: StocktakeSource;
  qty: number;
  balanceQty?: number;
  postedAt: string | null;
  createdAt?: string;
  reason: string | null;
}
interface CountsResult {
  book: number;
  actual: number;
  delta: number;
  needsRefresh: boolean;
}
export interface StocktakePosting {
  id: string;
  action: 'post' | 'reverse' | 'correct';
  sourceRef: string;
  ledger: string;
  delta: number;
  postingDate: string;
}
export interface StocktakeLine {
  id: number;
  source: StocktakeSource;
  sourceId: number | null;
  unit: string;
  version: number;
  initialCounts: StocktakeCount[];
  recounts: StocktakeCount[];
  initial?: CountsResult;
  final?: CountsResult;
  comparisonBookQty?: number;
  finalDelta: number | null;
  needsRefresh?: boolean;
  needsRecount: boolean;
  recountComplete: boolean;
  reason: string | null;
  disposition: string | null;
  linkedLineId: number | null;
  postings: StocktakePosting[];
  movements?: Array<{ id: string; sourceRef: string; bookDelta: number; physicalDelta: number; occurredAt?: string; postedAt: string }>;
}
export interface StocktakeTask {
  id: number;
  docNo: string;
  ledger: StocktakeLedger;
  state: 'draft' | 'count' | 'review' | 'posted' | 'cancelled';
  fullScope: number;
  policy: StocktakePolicy | null;
  shutdownId: number | null;
  shutdown?: { resumedAt: string | null; resumedByName: string | null; closedAt: string | null; closedByName: string | null } | null;
  createdAt: string;
  cutoffAt: string | null;
  postedAt: string | null;
  creatorId: number;
  creatorName: string;
  remark: string;
  countedCount: number;
  lineCount: number;
  deletable: number;
}
export interface StocktakeSettings {
  movementPolicy: StocktakePolicy;
  separateRecount: boolean;
}
export interface StocktakeShutdown {
  id: number;
  reason: string;
  startedAt: string;
  startedByName: string;
  deletedTaskCount: number;
  resumedAt: string | null;
  resumedByName: string | null;
  tasks: Pick<StocktakeTask, 'id' | 'docNo' | 'ledger' | 'state'>[];
}
export interface FoundStock {
  itemNo: string;
  productName: string;
  batchNo?: string;
  source?: string;
  side?: string;
  dimensionMm?: number;
  originLineId?: number;
  originUnassignedId?: number;
}
export interface CountInput {
  lineId: number;
  version: number;
  location: string;
  qty: number;
  countedAt: string;
  sameSecond?: 'before' | 'after';
}
interface StocktakePreview {
  requiresMovementCheck: boolean;
  version: string;
  errors: Array<{ lineId: number; message: string }>;
  rows: Array<{ id: number; source: StocktakeSource; unit: string; delta: number | null; book: number; actual: number | null; disposition: string | null; posted: boolean }>;
}

const base = '/api/stocktake';

export const listStocktakes = (params: object) => request.get<unknown, PageResult<StocktakeTask>>(base, { params });
export const getStocktake = (id: number) => request.get<unknown, StocktakeTask & { rows: StocktakeLine[] }>(`${base}/${id}`);
export interface StocktakeCandidateFilters {
  ledger: StocktakeLedger;
  keyword?: string;
  keywords?: string;
  onlyNonZero?: boolean;
  productName?: string;
  productionNo?: string;
  orderNo?: string;
  customerName?: string;
  customerCode?: string;
  batchNo?: string;
  side?: string;
  dimensionMm?: number;
  partType?: string;
  materialThickness?: string;
  railSection?: string;
  productType?: string;
}
export const getStocktakeCandidates = (params: StocktakeCandidateFilters & { page?: number; pageSize?: number }) =>
  request.get<unknown, PageResult<StocktakeSource & { qty: number; unit: string }>>(`${base}/candidates`, { params });
export const getStocktakeCandidateIds = (params: StocktakeCandidateFilters) =>
  request.get<unknown, number[]>(`${base}/candidates/ids`, { params });
export const createStocktake = (payload: { ledger: StocktakeLedger; fullScope: boolean; remark: string }) =>
  request.post<unknown, { id: number; docNo: string }>(base, payload);
export const startStocktake = (id: number, sourceIds: number[]) => request.post(`${base}/${id}/start`, { sourceIds });
export const submitStocktakeInitial = (id: number) => request.post(`${base}/${id}/submit-initial`);
export const saveStocktakeCounts = (id: number, stage: CountStage, rows: CountInput[]) =>
  request.post(`${base}/${id}/${stage === 'initial' ? 'count' : 'recount'}`, { stage, rows });
export const refreshStocktakeLine = (id: number, lineId: number) => request.post(`${base}/${id}/lines/${lineId}/refresh`);
export const getStocktakeHistory = (id: number, lineId: number) =>
  request.get<unknown, StocktakeCount[]>(`${base}/${id}/lines/${lineId}/history`);
export const addStocktakeFound = (id: number, payload: FoundStock) => request.post(`${base}/${id}/found`, payload);
export const updateStocktakeLine = (id: number, lineId: number, payload: object) => request.put(`${base}/${id}/lines/${lineId}`, payload);
export const previewStocktake = (id: number) => request.get<unknown, StocktakePreview>(`${base}/${id}/post-preview`);
export const postStocktake = (id: number, version: string, requestId: string, movementsChecked: boolean) =>
  request.post(`${base}/${id}/post`, { previewVersion: version, requestId, movementsChecked });
export const reverseStocktake = (id: number, lineIds: number[], reason: string, requestId: string) =>
  request.post(`${base}/${id}/reverse`, { lineIds, reason, requestId });
export const cancelStocktake = (id: number) => request.post(`${base}/${id}/cancel`);
export const deleteStocktake = (id: number) => request.delete(`${base}/${id}`);
export const getStocktakeSettings = () => request.get<unknown, StocktakeSettings>(`${base}/settings`);
export const saveStocktakeSettings = (payload: StocktakeSettings) => request.put<unknown, StocktakeSettings>(`${base}/settings`, payload);
export const getCurrentStocktakeShutdown = () => request.get<unknown, StocktakeShutdown | null>(`${base}/shutdown/current`);
export const startStocktakeShutdown = (reason: string, requestId: string) =>
  request.post<unknown, { id: number }>(`${base}/shutdown/start`, { reason, requestId });
export const finishStocktakeShutdown = (id: number) => request.post<unknown, { id: number }>(`${base}/shutdown/${id}/finish`);
export const resumeStocktakeShutdown = (id: number) => request.post<unknown, { id: number }>(`${base}/shutdown/${id}/resume`);
export const getPendingShutdownLedgers = () => request.get<unknown, StocktakeLedger[]>(`${base}/shutdown/pending-ledgers`);
export const listStocktakeRegister = (kind: StocktakeRegisterKind, params: StocktakeRegisterFilters & { page?: number; pageSize?: number; recordId?: number }) =>
  request.get<unknown, PageResult<StocktakeRegisterRow>>(`${base}/register`, { params: { ...params, kind } });
export const stocktakeExportCount = (id: number, stage?: CountStage, layout?: StocktakeExportLayout) =>
  request.get<unknown, { total: number }>(`${base}/${id}/export`, { params: { countOnly: true, stage, layout } });
export const exportStocktake = (id: number, stage?: CountStage, layout?: StocktakeExportLayout) => {
  const name = layout === 'field-sheet' ? '现场盘点清单' : layout ? STOCKTAKE_DIFFERENCE_REPORTS[layout].title : '库存盘点';
  return downloadXlsx(`${base}/${id}/export`, { stage, layout }, `${name}.xlsx`);
};
export function importStocktake(id: number, stage: CountStage, file: File) {
  const data = new FormData();
  data.append('file', file);
  return request.post<unknown, { affected: number }>(`${base}/${id}/import-${stage}`, data);
}
