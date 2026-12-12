import { defineStore } from 'pinia';

interface BusinessCleanupDraft {
  cleanupMethod: 'date' | 'productionNo';
  dateFrom: string | null;
  dateTo: string | null;
  productionNoText: string;
}

/** 保留本次登录的清理输入，预览和确认状态由页面管理。 */
export const useBusinessCleanupDraftStore = defineStore('businessCleanupDraft', {
  state: (): BusinessCleanupDraft => ({
    cleanupMethod: 'date',
    dateFrom: null,
    dateTo: null,
    productionNoText: '',
  }),
});
