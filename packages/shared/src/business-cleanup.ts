export const BUSINESS_CLEANUP_MODE = {
  STRICT: 'strict',
  SKIP_CONFLICTS: 'skip-conflicts',
  CASCADE_REFERENCES: 'cascade-references',
} as const;

export type BusinessCleanupMode = (typeof BUSINESS_CLEANUP_MODE)[keyof typeof BUSINESS_CLEANUP_MODE];

export const BUSINESS_CLEANUP_ORDER_SCOPE = {
  MATCHED: 'matched',
  DELETABLE: 'deletable',
  SKIPPED: 'skipped',
} as const;

export type BusinessCleanupOrderScope = (typeof BUSINESS_CLEANUP_ORDER_SCOPE)[keyof typeof BUSINESS_CLEANUP_ORDER_SCOPE];

export const BUSINESS_CLEANUP_PRODUCTION_NO_MAX_LENGTH = 64;

/** 分隔符也可能是单号的一部分，双引号包裹时按完整单号读取。 */
export function splitCleanupProductionNos(text: string): string[] | null {
  const separators = /[\s,，、;；|｜]+/y;
  const token = /(?:"((?:[^"]|"")*)"|([^"\s,，、;；|｜]+))(?=[\s,，、;；|｜]|$)/y;
  const numbers = new Set<string>();
  let cursor = 0;
  while (cursor < text.length) {
    separators.lastIndex = cursor;
    if (separators.test(text)) {
      cursor = separators.lastIndex;
      continue;
    }
    token.lastIndex = cursor;
    const match = token.exec(text);
    if (!match) return null;
    const value = match[1]?.replace(/""/g, '"').trim() ?? match[2];
    if (!value) return null;
    numbers.add(value);
    cursor = token.lastIndex;
  }
  return [...numbers];
}

export function cleanupProductionNosLabel(numbers: readonly string[]): string {
  const shown = numbers.slice(0, 3).join('、');
  return `生产单号 ${shown}${numbers.length > 3 ? ` 等 ${numbers.length} 个` : ''}`;
}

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
