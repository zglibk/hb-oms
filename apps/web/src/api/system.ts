import request, { tokenStore } from '@/utils/request';
import { downloadPostedFile } from '@/utils/download';
import type { BusinessCleanupConflictRow, BusinessCleanupMode, BusinessCleanupOrderScope } from '@hb-oms/shared';

// ===== 用户 =====
export const getUserList = (params: any) =>
  request.get('/api/system/user', { params });
export const getUserDetail = (id: number) =>
  request.get(`/api/system/user/${id}`);
export const createUser = (data: any) => request.post('/api/system/user', data);
export const updateUser = (id: number, data: any) =>
  request.put(`/api/system/user/${id}`, data);
export const assignUserRoles = (id: number, roleIds: number[]) =>
  request.post(`/api/system/user/${id}/roles`, { roleIds });
export const resetUserPassword = (id: number, password: string) =>
  request.post(`/api/system/user/${id}/reset-password`, { password });
export const toggleUserStatus = (id: number, status: number) =>
  request.post(`/api/system/user/${id}/status/${status}`);
export const unlockUser = (id: number) =>
  request.post(`/api/system/user/${id}/unlock`);
export const deleteUsers = (ids: number[]) =>
  request.delete('/api/system/user', { data: { ids } });

// ===== 角色 =====
export const getRoleList = () => request.get<any, any[]>('/api/system/role');
export const createRole = (data: any) => request.post('/api/system/role', data);
export const updateRole = (id: number, data: any) =>
  request.put(`/api/system/role/${id}`, data);
export const deleteRole = (id: number) =>
  request.delete(`/api/system/role/${id}`);
export const getRolePermissions = (id: number) =>
  request.get<any, number[]>(`/api/system/role/${id}/permissions`);
export const assignRolePermissions = (id: number, permissionIds: number[]) =>
  request.post(`/api/system/role/${id}/permissions`, { permissionIds });

// ===== 菜单/权限 =====
export const getMenuTree = () =>
  request.get<any, any[]>('/api/system/menu/tree');
export const createMenu = (data: any) => request.post('/api/system/menu', data);
export const updateMenu = (id: number, data: any) =>
  request.put(`/api/system/menu/${id}`, data);
export const deleteMenu = (id: number) =>
  request.delete(`/api/system/menu/${id}`);

// ===== 字典 =====
export const getDictList = (dictType?: string) =>
  request.get<any, any[]>('/api/system/dict', { params: { dictType } });
export const getDictTypes = () =>
  request.get<any, string[]>('/api/system/dict/types');
export const getDictByType = (type: string) =>
  request.get<any, any[]>(`/api/system/dict/type/${type}`);
export const createDict = (data: any) => request.post('/api/system/dict', data);
export const updateDict = (id: number, data: any) =>
  request.put(`/api/system/dict/${id}`, data);
export const deleteDict = (id: number) =>
  request.delete(`/api/system/dict/${id}`);

// 字典批量导入/导出
export interface DictImportResult {
  total: number;
  success: number;
  failed: number;
  aborted: boolean;
  errors: { row: number; message: string }[];
}

/** 下载字典导入模板，触发浏览器下载 */
export async function downloadDictTemplate(): Promise<void> {
  const resp: any = await request.get('/api/system/dict/template', {
    responseType: 'blob',
    __raw: true,
  } as any);
  const blob: Blob = resp.data ?? resp;
  const disposition: string | undefined = resp.headers?.['content-disposition'];
  let filename = '字典导入模板.xlsx';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition || '');
  if (star?.[1]) {
    try {
      filename = decodeURIComponent(star[1]);
    } catch {
      /* ignore */
    }
  }
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.URL.revokeObjectURL(url);
}

/** 上传 xlsx 批量导入字典 */
export const importDict = (file: File) => {
  const fd = new FormData();
  fd.append('file', file);
  return request.post<any, DictImportResult>('/api/system/dict/import', fd);
};

/** 导出字典为 Excel（可按类型筛选，或按 ids 导出勾选记录），触发浏览器下载 */
export async function exportDictList(
  dictType?: string,
  ids?: number[],
): Promise<void> {
  const params: any = { dictType };
  if (ids && ids.length) params.ids = ids.join(',');
  const resp: any = await request.get('/api/system/dict/export', {
    params,
    responseType: 'blob',
    __raw: true,
  } as any);
  const blob: Blob = resp.data ?? resp;
  const disposition: string | undefined = resp.headers?.['content-disposition'];
  let filename = '数据字典.xlsx';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition || '');
  if (star?.[1]) {
    try {
      filename = decodeURIComponent(star[1]);
    } catch {
      /* ignore */
    }
  }
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.URL.revokeObjectURL(url);
}

// ===== 部门 =====
export const getDeptList = () => request.get<any, any[]>('/api/system/dept');

/* ===== 部门信息（基础数据）===== */
export interface DeptNode {
  id: number;
  deptCode: string;
  deptName: string;
  /** 部门人事编码（员工编号第 5-7 位，如 005）；空=该部门不参与员工编码 */
  hrCode: string | null;
  parentId: number;
  sort: number;
  leader: string | null;
  phone: string | null;
  status: number;
  children: DeptNode[];
  /**
   * 前端标注的层级（1 起，公司=1、部门=2、班组=3…），**接口不返回**。
   * el-table 树形插槽不给节点深度，而部门图标要按层级取，故取到树后自行标注。
   */
  _level?: number;
}
export const getDeptTree = () => request.get<any, DeptNode[]>('/api/system/dept/tree');
export const createDept = (data: Partial<DeptNode>) => request.post('/api/system/dept', data);
export const updateDept = (id: number, data: Partial<DeptNode>) =>
  request.put(`/api/system/dept/${id}`, data);
export const deleteDept = (id: number) => request.delete(`/api/system/dept/${id}`);

// ===== 日志 =====
export const getLogList = (params: any) =>
  request.get('/api/system/log', { params });
export const getLogModules = () =>
  request.get<any, string[]>('/api/system/log/modules');
export const getLogActions = (module?: string) =>
  request.get<any, string[]>('/api/system/log/actions', {
    params: module ? { module } : {},
  });
export const deleteLogs = (ids: number[]) =>
  request.delete('/api/system/log', { data: { ids } });

// ===== 物料主数据 =====
export const getMaterialByCode = (code: string) =>
  request.get<any, any>('/api/system/material/by-code', { params: { code } });
export const getMaterialItemNumbers = () =>
  request.get<any, string[]>('/api/system/material/item-nos');
export const getMaterialList = (params: any) =>
  request.get<any, { list: any[]; total: number; page: number; pageSize: number }>(
    '/api/system/material',
    { params },
  );
export const createMaterial = (data: any) =>
  request.post('/api/system/material', data);
export const updateMaterial = (id: number, data: any) =>
  request.put(`/api/system/material/${id}`, data);
export const deleteMaterial = (id: number) =>
  request.delete(`/api/system/material/${id}`);

// ===== 物料批量导入 =====
export interface MaterialImportResult {
  total: number;
  success: number;
  failed: number;
  errors: { row: number; materialCode: string; message: string }[];
}

/** 下载物料批量导入模板（带样式的 xlsx），触发浏览器下载 */
export async function downloadMaterialTemplate(): Promise<void> {
  const resp: any = await request.get('/api/system/material/template', {
    responseType: 'blob',
    __raw: true,
  } as any);
  const blob: Blob = resp.data ?? resp;
  const disposition: string | undefined = resp.headers?.['content-disposition'];
  let filename = '物料导入模板.xlsx';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition || '');
  if (star?.[1]) {
    try {
      filename = decodeURIComponent(star[1]);
    } catch {
      /* ignore */
    }
  }
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.URL.revokeObjectURL(url);
}

/** 上传 xlsx 批量导入物料 */
export const importMaterial = (file: File) => {
  const fd = new FormData();
  fd.append('file', file);
  return request.post<any, MaterialImportResult>(
    '/api/system/material/import',
    fd,
  );
};

/** 导出物料清单为 Excel（遵循当前筛选条件；params.ids 存在时仅导出勾选记录），触发浏览器下载 */
export async function exportMaterialList(params: any): Promise<void> {
  const reqParams: any = { ...params };
  if (Array.isArray(reqParams.ids) && reqParams.ids.length) {
    reqParams.ids = reqParams.ids.join(',');
  } else {
    delete reqParams.ids;
  }
  const resp: any = await request.get('/api/system/material/export', {
    params: reqParams,
    responseType: 'blob',
    __raw: true,
  } as any);
  const blob: Blob = resp.data ?? resp;
  const disposition: string | undefined = resp.headers?.['content-disposition'];
  let filename = '物料清单.xlsx';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition || '');
  if (star?.[1]) {
    try {
      filename = decodeURIComponent(star[1]);
    } catch {
      /* ignore */
    }
  }
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.URL.revokeObjectURL(url);
}

// ===== 系统配置 =====
export interface SystemConfig {
  logoUrl: string | null;
  faviconUrl: string | null;
  companyName: string | null;
  systemName: string | null;
  contactPhone: string | null;
  companyAddress: string | null;
  bankAccount: string | null;
  taxNo: string | null;
  copyrightInfo: string | null;
  loginBgUrl: string | null;
  loginBgSetAsDefault: number;
  /** 「颜色」字段全局启用开关：1启用 0停用 */
  colorFieldEnabled: number;
  /** 「客户图号」字段全局启用开关：1启用 0停用 */
  customerDrawingNoEnabled: number;
  customerNameHidden: number;
  /** 「呆滞品颜色」字段启用开关：1启用 0停用（**独立于** colorFieldEnabled） */
  dullStockColorEnabled: number;
  /** 「产品要求描述」字段启用开关：1启用 0停用（订单产品级的特殊要求文本） */
  productRequirementEnabled: number;
  /** 列表首次进入与重置时是否自动带入默认日期范围 */
  defaultDateFilterEnabled: number;
  /** 英寸换算系数：1 英寸 = N mm（缺省 25，我司口径）；不重算已落库的 mm */
  inchToMm: number;
  /** 规格默认查看单位：mm / inch（列表初始视图及相关导出的规格列） */
  dimensionViewUnit: string;
  /** 送货单全局默认模板编码（客户资料未单独绑定模板时才用它） */
  deliveryTemplateDefault: string;
  /** 自动滚动速度（px/秒），五张列表独立配置。 */
  homeOwedScrollSpeed: number;
  homeOutsourceScrollSpeed: number;
  screenOverdueScrollSpeed: number;
  screenOutsourceScrollSpeed: number;
  changelogScrollSpeed: number;
  /*
   * 业务记录修改主管角色（角色编码逗号分隔）：只许创建人与这些角色修改 / 删除，
   * 管理员与超级管理员均不例外，主管受其角色数据范围约束
   */
  outsourceEditRoles: string;
  assemblyEditRoles: string;
  finishedEditRoles: string;
  /** 审计（单例配置行只有更新侧语义，接口只回不收） */
  updaterName?: string | null;
  updatedAt?: string | null;
}

/**
 * 业务字段开关（仅需登录即可读）：各业务页据此决定字段显隐。
 * 与 PublicSystemConfig 分开——那个是登录页免登读的品牌信息，这个是登录后的业务开关。
 */
export interface FeatureFlags {
  /** 「颜色」字段是否启用（与「表面处理」配套的业务字段，非主题色） */
  colorFieldEnabled: boolean;
  /** 「客户图号」字段是否启用（客户来图图号，非部件组的生产图号） */
  customerDrawingNoEnabled: boolean;
  customerNameHidden: boolean;
  /**
   * 呆滞品管理页的「颜色」是否启用。
   * **独立于 colorFieldEnabled**：呆滞品的表面处理与颜色是配套联动带出的辨货依据，
   * 与订单/外发口径要不要颜色是两回事，故各管各的（见后端实体注释）。
   */
  dullStockColorEnabled: boolean;
  /** 「产品要求描述」字段是否启用（订单产品级的特殊要求文本） */
  productRequirementEnabled: boolean;
  /** 列表首次进入与重置时是否自动带入默认日期范围 */
  defaultDateFilterEnabled: boolean;
  /**
   * 英寸换算系数（1 英寸 = N mm）。**非布尔项**——管理员在系统配置里设定，
   * 缺省 25（我司口径，非国标 25.4）。只影响之后的录入折算与寸视图显示，
   * 已落库的 mm 不重算。
   */
  inchToMm: number;
  /** 规格默认查看单位，用于列表初始视图及相关导出的规格列 */
  dimensionViewUnit: 'mm' | 'inch';
  /**
   * 送货单默认模板编码（**非布尔项**）：客户资料未单独绑定模板时用它。
   * 版式定义在 constants/delivery-note.ts；取到未知编码时打印页回落通用模板。
   */
  deliveryTemplateDefault: string;
  /** 首页两张表、数据大屏两张表、系统更新日志弹窗的自动滚动速度（px/秒）。 */
  homeOwedScrollSpeed: number;
  homeOutsourceScrollSpeed: number;
  screenOverdueScrollSpeed: number;
  screenOutsourceScrollSpeed: number;
  changelogScrollSpeed: number;
}

/** 公开接口返回的脱敏配置（不含银行账号/税号/联系电话/公司地址） */
export interface PublicSystemConfig {
  logoUrl: string | null;
  faviconUrl: string | null;
  companyName: string | null;
  systemName: string | null;
  copyrightInfo: string | null;
  loginBgUrl: string | null;
  loginBgSetAsDefault: number;
}

export type SystemAboutStatus = 'healthy' | 'warning' | 'critical';

export interface SystemAboutInfo {
  checkedAt: string;
  status: SystemAboutStatus;
  brand: {
    systemName: string;
    companyName: string;
    logoUrl: string | null;
    copyrightInfo: string | null;
  };
  release: {
    version: string;
    title: string | null;
    releasedAt: string;
    content: string[];
  } | null;
  service: {
    connected: boolean;
    environment: 'production' | 'development';
    startedAt: string;
    uptimeSeconds: number;
    serverUptimeSeconds: number;
    operatingSystem: string;
    architecture: string;
    nodeMajorVersion: string | null;
  };
  database: {
    connected: boolean;
    responseTimeMs: number | null;
    version: string | null;
  };
  resources: {
    cpu: {
      cores: number;
      load1m: number;
      usedPercent: number;
    };
    memory: {
      totalBytes: number;
      usedBytes: number;
      usedPercent: number;
    };
    disk: {
      totalBytes: number;
      usedBytes: number;
      usedPercent: number;
    } | null;
  };
}

/** 有权限的管理员或超级管理员读取完整配置 */
export const getSystemConfig = () =>
  request.get<any, SystemConfig>('/api/system/config');
/** 有权限的管理员或超级管理员更新配置 */
export const updateSystemConfig = (data: Partial<SystemConfig>) =>
  request.put<unknown, SystemConfig>('/api/system/config', data, { __silent: true } as any);

export interface OrderEditorSettings {
  userId: number | null;
  options: Array<{ id: number; username: string; realName: string }>;
}

export const getOrderEditorSettings = () =>
  request.get<unknown, OrderEditorSettings>('/api/system/config/order-editor');
export const updateOrderEditor = (userId: number | null) =>
  request.put<unknown, Pick<OrderEditorSettings, 'userId'>>('/api/system/config/order-editor', { userId });

/** 公开接口（登录页免登读取） */
export const getPublicSystemConfig = () =>
  request.get<any, PublicSystemConfig>('/api/system/config/public');
/** 业务字段开关（仅需登录，无需菜单权限） */
export const getFeatureFlags = () =>
  request.get<any, FeatureFlags>('/api/system/config/features');
/** 「关于系统」脱敏运行概览（任意已登录账号可读，无需菜单权限）。 */
export const getSystemAbout = () =>
  request.get<any, SystemAboutInfo>('/api/system/about');

/* 审批管理不移植：OMS 无审核流（设计文档决策 #2） */

export interface CleanupDateRange {
  dateFrom: string;
  dateTo: string;
}

export type CleanupSelection = CleanupDateRange | { productionNos: string[] };

export interface CleanupCounts {
  orders: number;
  products: number;
  partGroups: number;
  parts: number;
  outsourceParts: number;
  assemblyBatches: number;
  finishedDocs: number;
  finishedItems: number;
  finishedBalances: number;
}

export interface CleanupPreview {
  orders: Array<{
    id: number;
    orderNo: string;
    productionNo: string | null;
    customerName: string;
    createdAt: string;
  }>;
  total: number;
  page: number;
  pageSize: number;
  counts: CleanupCounts;
  matchedOrderCount: number;
  unmatchedProductionNos: string[];
  deletableOrderCount: number;
  skippedOrderCount: number;
  sharedFinishedDocCount: number;
  conflictCount: number;
  unbounded: boolean;
  previewToken: string | null;
  reportToken: string | null;
  ledgerExportToken: string | null;
  expiresAt: number | null;
}

export const previewBusinessCleanup = (data: CleanupSelection & {
  page: number;
  pageSize: number;
  mode: BusinessCleanupMode;
  orderScope: BusinessCleanupOrderScope;
  previewToken?: string;
  reportToken?: string;
}) => request.post<unknown, CleanupPreview>('/api/system/config/cleanup/preview', data, { __silent: true } as any);

export interface CleanupResult {
  counts: CleanupCounts;
  skippedOrderCount: number;
  sharedFinishedDocCount: number;
  mode: BusinessCleanupMode;
}

export const cleanupBusinessData = (data: CleanupSelection & {
  mode: BusinessCleanupMode; previewToken: string; confirm: string;
}) => request.post<unknown, CleanupResult>('/api/system/config/cleanup', data, { __silent: true } as any);

export type CleanupReportQuery = CleanupSelection & { mode: BusinessCleanupMode; reportToken: string };

export const getCleanupConflicts = (data: CleanupReportQuery & { page: number; pageSize: number }) =>
  request.post<unknown, {
    list: BusinessCleanupConflictRow[]; total: number; page: number; pageSize: number; customerNameHidden: boolean;
  }>(
    '/api/system/config/cleanup/conflicts', data, { __silent: true } as any,
  );

export const downloadCleanupConflicts = (data: CleanupReportQuery & { batch: number }) =>
  downloadPostedFile('/api/system/config/cleanup/conflicts/export', data, '试单清理冲突明细.xlsx');

// ===== 数据库运维（仅内置超级管理员） =====
export type DatabaseOpsAction = 'update-policy' | 'restart-guard' | 'watchdog' | 'local-bind';

export interface DatabaseOpsItemStatus {
  applied: boolean;
  healthy: boolean;
  summary: string;
  details: string[];
}

export interface DatabaseOpsStatus {
  supported: boolean;
  platform: string;
  databaseName: string;
  updatePolicy: DatabaseOpsItemStatus;
  restartGuard: DatabaseOpsItemStatus;
  watchdog: DatabaseOpsItemStatus;
  readiness: DatabaseOpsItemStatus;
  localBind: DatabaseOpsItemStatus & { remoteConnections: number };
  backup: DatabaseOpsItemStatus;
  autoBackup: DatabaseAutoBackupStatus;
  upgrade: DatabaseUpgradeInfo;
}

export interface DatabaseAutoBackupStatus extends DatabaseOpsItemStatus {
  supported: boolean;
  enabled: boolean;
  fullBackupTime: string;
  incrementalIntervalMinutes: number;
  retentionHours: number;
  binaryLogEnabled: boolean;
  fullTimerActive: boolean;
  incrementalTimerActive: boolean;
  nextFullRun: string;
  nextIncrementalRun: string;
  lastFullBackupAt: string;
  lastFullFilename: string;
  lastIncrementalBackupAt: string;
  lastIncrementalFilename: string;
  lastErrorAt: string;
  lastError: string;
  fullBackupCount: number;
  incrementalBackupCount: number;
  storageBytes: number;
}

export interface DatabaseUpgradeInfo {
  supported: boolean;
  runtimeVersion: string;
  packageName: string;
  installedVersion: string;
  candidateVersion: string;
  currentSeries: string;
  candidateSeries: string;
  checkedAt: string;
  repositoryUpdatedAt: string;
  updateAvailable: boolean;
  sameSeries: boolean;
  canUpgrade: boolean;
  reason: string;
}

export interface DatabaseUpgradeJobStart {
  jobId: string;
  upgradeToken: string;
  fromVersion: string;
  targetVersion: string;
  packageName: string;
}

export interface DatabaseUpgradeJobStatus {
  jobId: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'critical';
  stage: string;
  message: string;
  progress: number;
  packageName: string;
  fromVersion: string;
  targetVersion: string;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  runtimeVersion?: string;
  safetyBackupFilename?: string;
}

export interface DatabaseRestoreInspection {
  uploadId: string;
  filename: string;
  fileSize: number;
  databaseName: string;
  backupTime: string;
  dumpCompletedAt: string;
  format: 'signed' | 'legacy';
  signatureVerified: boolean;
  expiresAt: string;
  warnings: string[];
  source: 'upload' | 'server';
  fullBackupTime: string;
  recoveryMode: 'full' | 'latest' | 'time';
  incrementalCount: number;
  chainVerified: boolean;
}

export interface DatabaseServerRecoveryPoint {
  id: string;
  filename: string;
  fullBackupTime: string;
  recoverableUntil: string;
  incrementalCount: number;
  chainStatus: 'complete' | 'full-only' | 'broken';
  chainMessage: string;
  recommended: boolean;
  formatVersion: 1 | 2;
}

export interface DatabaseRestoreJobStart {
  jobId: string;
  restoreToken: string;
  backupTime: string;
  backupFormat: 'signed' | 'legacy';
  originalFilename: string;
}

export interface DatabaseRestoreJobStatus {
  jobId: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'critical';
  stage: string;
  message: string;
  progress: number;
  backupTime: string;
  backupFormat: 'signed' | 'legacy';
  originalFilename: string;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  rollbackSucceeded?: boolean;
}

export const getDatabaseOpsStatus = () =>
  request.get<any, DatabaseOpsStatus>('/api/system/config/database-ops/status');

export const refreshDatabaseUpgradeInfo = () =>
  request.post<any, DatabaseUpgradeInfo>('/api/system/config/database-ops/upgrade/check');

export const startDatabaseUpgrade = (targetVersion: string, confirm: string) =>
  request.post<any, DatabaseUpgradeJobStart>('/api/system/config/database-ops/upgrade/start', {
    targetVersion,
    confirm,
  });

export const applyDatabaseOps = (action: DatabaseOpsAction, enabled: boolean, confirm?: string) =>
  request.post<any, { message: string; restartScheduled?: boolean }>(
    '/api/system/config/database-ops/apply',
    { action, enabled, ...(confirm ? { confirm } : {}) },
  );

export const configureDatabaseAutoBackup = (data: {
  enabled: boolean;
  fullBackupTime: string;
  incrementalIntervalMinutes: number;
}) => request.post<any, { message: string; restartScheduled?: boolean }>(
  '/api/system/config/database-ops/auto-backup/config',
  data,
);

export const runDatabaseAutoBackup = (type: 'full' | 'incremental') =>
  request.post<any, { message: string }>('/api/system/config/database-ops/auto-backup/run', { type });

function backupFilename(disposition: string | null): string {
  const match = /filename\*=UTF-8''([^;]+)/i.exec(disposition || '');
  if (match?.[1]) {
    try { return decodeURIComponent(match[1]); } catch { /* 使用兜底名 */ }
  }
  return `haibao_oms_full_${Date.now()}.hbomsbak`;
}

/**
 * 完整备份直接使用 fetch 流：安全上下文中可写入用户在系统保存框选定的位置，
 * HTTP 环境没有 File System Access API 时回退到浏览器下载。
 */
async function downloadDatabaseBackupFrom(
  endpoint: string,
  fileHandle?: any,
): Promise<{ filename: string; pickedPath: boolean }> {
  const apiBase = String(import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
  const response = await fetch(`${apiBase}${endpoint}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokenStore.get()}`,
        Accept: 'application/octet-stream, application/json',
    },
  });
  if (!response.ok) {
    let message = `完整备份失败（HTTP ${response.status}）`;
    try {
      const body = await response.json();
      message = body?.message || message;
    } catch { /* 非 JSON 错误体 */ }
    throw new Error(message);
  }

  const filename = backupFilename(response.headers.get('content-disposition'));
  if (fileHandle && response.body) {
    const writable = await fileHandle.createWritable();
    try {
      await response.body.pipeTo(writable);
    } catch (error) {
      await writable.abort?.().catch?.(() => undefined);
      throw error;
    }
    return { filename, pickedPath: true };
  }

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
  return { filename, pickedPath: false };
}

export const downloadDatabaseBackup = (fileHandle?: any) =>
  downloadDatabaseBackupFrom('/api/system/config/database-ops/backup', fileHandle);

export const downloadLatestAutomaticFullBackup = (fileHandle?: any) =>
  downloadDatabaseBackupFrom('/api/system/config/database-ops/auto-backup/latest-full', fileHandle);

function databaseOpsApiUrl(path: string): string {
  const apiBase = String(import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
  return `${apiBase}${path}`;
}

async function readDatabaseOpsResponse<T>(response: Response, fallback: string): Promise<T> {
  let body: any;
  try { body = await response.json(); } catch { /* Nginx/网络中断可能返回非 JSON。 */ }
  if (!response.ok) throw new Error(body?.message || `${fallback}（HTTP ${response.status}）`);
  return (body?.data ?? body) as T;
}

export async function inspectDatabaseRestore(file: File): Promise<DatabaseRestoreInspection> {
  const form = new FormData();
  form.append('file', file, file.name);
  const response = await fetch(databaseOpsApiUrl('/api/system/config/database-ops/restore/inspect'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenStore.get()}` },
    body: form,
  });
  return readDatabaseOpsResponse(response, '备份文件预检失败');
}

export const getDatabaseServerRecoveryPoints = () =>
  request.get<any, DatabaseServerRecoveryPoint[]>('/api/system/config/database-ops/restore/server-points');

export const inspectDatabaseServerRecovery = (data: {
  recoveryPointId: string;
  mode: 'latest' | 'time' | 'full';
  targetTime?: string;
}) => request.post<any, DatabaseRestoreInspection>(
  '/api/system/config/database-ops/restore/server-inspect',
  data,
);

export const startDatabaseRestore = (uploadId: string, confirm: string) =>
  request.post<any, DatabaseRestoreJobStart>(
    '/api/system/config/database-ops/restore/start',
    { uploadId, confirm },
  );

export async function getDatabaseRestoreStatus(
  jobId: string,
  restoreToken: string,
): Promise<DatabaseRestoreJobStatus> {
  const response = await fetch(databaseOpsApiUrl(`/api/system/config/database-ops/restore/status/${jobId}`), {
    method: 'GET',
    headers: {
      'X-Restore-Token': restoreToken,
      Accept: 'application/json',
    },
    cache: 'no-store',
  });
  return readDatabaseOpsResponse(response, '恢复进度暂时不可用');
}

export async function getDatabaseUpgradeStatus(
  jobId: string,
  upgradeToken: string,
): Promise<DatabaseUpgradeJobStatus> {
  const response = await fetch(databaseOpsApiUrl(`/api/system/config/database-ops/upgrade/status/${jobId}`), {
    method: 'GET',
    headers: {
      'X-Upgrade-Token': upgradeToken,
      Accept: 'application/json',
    },
    cache: 'no-store',
  });
  return readDatabaseOpsResponse(response, '升级进度暂时不可用');
}

/* 数据大屏免登录访问码（库里只存摘要；明文只在生成当次返回） */
export const getScreenKeyStatus = () =>
  request.get<any, { enabled: boolean }>('/api/system/config/screen-key');
export const regenerateScreenKey = () =>
  request.post<any, { key: string }>('/api/system/config/screen-key');
export const disableScreenKey = () => request.delete('/api/system/config/screen-key');
