export const STOCKTAKE_LEDGER = {
  FINISHED: 'finished',
  PART: 'part',
  DULL: 'dull',
} as const;

export const STOCKTAKE_LEDGER_LABEL = {
  finished: '成品库存',
  part: '部件台账',
  dull: '呆滞品',
} as const;

export type StocktakeLedger = keyof typeof STOCKTAKE_LEDGER_LABEL;

export const STOCKTAKE_MAX_SCOPE_ROWS = 5000;
export function normalizeStocktakeLocation(location: string) {
  return location.trim().normalize('NFKC').toLowerCase().trim();
}
export const STOCKTAKE_CUTOFF_LABEL = '账面库存截止时间';

export const STOCKTAKE_POLICY = {
  FREEZE: 'freeze',
  RECOUNT: 'recount',
  CUTOFF: 'cutoff',
} as const;

export const STOCKTAKE_POLICY_LABEL = {
  freeze: '按盘点范围冻结',
  recount: '允许收发，变动行重盘',
  cutoff: `允许收发，按${STOCKTAKE_CUTOFF_LABEL}对账`,
} as const;

export type StocktakePolicy = keyof typeof STOCKTAKE_POLICY_LABEL;

export const STOCKTAKE_STATE = {
  DRAFT: 'draft',
  COUNT: 'count',
  REVIEW: 'review',
  POSTED: 'posted',
  CANCELLED: 'cancelled',
} as const;

export const STOCKTAKE_STATE_LABEL = {
  draft: '草稿',
  count: '初盘',
  review: '差异处理',
  posted: '已完成',
  cancelled: '已取消',
} as const;

export const STOCKTAKE_DIFFERENCE_REPORTS = {
  'review-differences': { state: 'review', title: '待核对差异清单' },
  'confirmed-differences': { state: 'posted', title: '盘盈盘亏清单' },
} as const;
export type StocktakeDifferenceLayout = keyof typeof STOCKTAKE_DIFFERENCE_REPORTS;
export type StocktakeExportLayout = 'field-sheet' | StocktakeDifferenceLayout;

export function isStocktakeDifference(state: 'review' | 'posted', row: {
  initialCounts: readonly unknown[]; final?: { delta: number }; finalDelta?: number | null;
}): boolean {
  if (state === 'posted') return row.finalDelta != null && row.finalDelta !== 0;
  return row.initialCounts.length > 0 && row.final != null && row.final.delta !== 0;
}

const DISPOSITION_LABELS: Readonly<Record<string, string>> = {
  pending: '待归属', dull: '纳入呆滞品', unassigned: '纳入无订单成品', linked: '并入订单行', registered: '已关联无订单批次',
};
export function stocktakeDispositionLabel(value: string | null): string {
  return DISPOSITION_LABELS[value ?? ''] ?? '';
}

export function isUnstartedStocktake(task: { state: string; cutoffAt: string | null; postedAt: string | null }): boolean {
  return (task.state === STOCKTAKE_STATE.DRAFT || task.state === STOCKTAKE_STATE.CANCELLED)
    && task.cutoffAt === null && task.postedAt === null;
}
