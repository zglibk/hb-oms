export const BUSINESS_CLEANUP_MODE = {
  STRICT: 'strict',
  SKIP_CONFLICTS: 'skip-conflicts',
} as const;

export type BusinessCleanupMode = (typeof BUSINESS_CLEANUP_MODE)[keyof typeof BUSINESS_CLEANUP_MODE];

export const BUSINESS_CLEANUP_ORDER_SCOPE = {
  MATCHED: 'matched',
  DELETABLE: 'deletable',
  SKIPPED: 'skipped',
} as const;

export type BusinessCleanupOrderScope = (typeof BUSINESS_CLEANUP_ORDER_SCOPE)[keyof typeof BUSINESS_CLEANUP_ORDER_SCOPE];

export interface BusinessCleanupConflictOrder {
  orderNo: string;
  productionNo: string | null;
  customerId: number | null;
  customerName: string;
  customerCode?: string | null;
  createdAt: string;
}

export interface BusinessCleanupConflictRow {
  category: string;
  orderNo: string;
  docNo: string;
  originDocNo: string;
  outsideOrderNo: string;
  reason: string;
  retainedOrder: BusinessCleanupConflictOrder | null;
  outsideOrder: BusinessCleanupConflictOrder | null;
}
