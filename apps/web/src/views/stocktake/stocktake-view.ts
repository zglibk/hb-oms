import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { cancelStocktake, deleteStocktake, exportStocktake, stocktakeExportCount, type StocktakeRegisterKind, type StocktakeSource, type StocktakeTask } from '@/api/stocktake';
import { useExcelExport } from '@/composables/useExcelExport';
import { formatProductTypes, railSectionLabel, sideLabel } from '@/constants/dict';
import { useUserStore } from '@/stores/user';
import { useTagsStore } from '@/stores/tags';
import { formatDateTime } from '@/utils/date';
import { dullStockProductPartLabel } from '@hb-oms/shared';

export type StocktakeShortcut = {
  action: 'start' | 'import' | 'preview';
  state: StocktakeTask['state'];
} | {
  action: 'associate';
  state: 'count';
  kind: StocktakeRegisterKind;
  recordId: number;
};

export function stocktakeRegisterRoute(kind: StocktakeRegisterKind) {
  return kind === 'pending' ? 'StocktakePendingProducts' : 'StocktakeUnassignedProducts';
}

export const unitOf = (unit: string) => unit === 'set' ? '套' : '支';
export const clock = (value?: string | null) => value ? formatDateTime(value.slice(0, 19)) : '—';
export const stocktakeDimension = (mm: number) => mm ? `${mm} mm` : '';
export const STOCKTAKE_KEYWORD_HINT = '多个关键词可用空格、逗号、顿号、分号、竖线或换行分隔';

export function pasteStocktakeKeywords(event: ClipboardEvent) {
  const input = event.target;
  const text = event.clipboardData?.getData('text/plain');
  if (!(input instanceof HTMLInputElement) || !text || !/[\r\n\t]/.test(text)) return;
  const normalized = text.replace(/[\r\n\t]+/g, ' ');
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  const available = input.maxLength < 0 ? normalized.length : Math.max(0, input.maxLength - input.value.length + end - start);
  event.preventDefault();
  input.setRangeText(normalized.slice(0, available), start, end, 'end');
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

export function sourceLabel(source: StocktakeSource) {
  return [
    source.productionNo || source.orderNo, source.customerName, source.productPart ? dullStockProductPartLabel(source.productPart) : '',
    source.batchNo, sideLabel(source.side),
    stocktakeDimension(source.dimensionMm), source.materialThickness,
    source.railSection ? railSectionLabel(source.railSection) : '',
    source.productType ? formatProductTypes(source.productType) : '', source.source,
  ].filter(Boolean).join(' / ') || '—';
}

export function useStocktakeTaskActions(reload: () => Promise<void>, onDelete: (id: number) => void | Promise<void>) {
  const userStore = useUserStore();
  const tags = useTagsStore();
  const router = useRouter();
  const canManage = computed(() => userStore.hasPermission('stocktake:manage'));
  const busy = ref(false);
  const { exporting, exportWithConfirm } = useExcelExport();

  function canDeleteTask(target: StocktakeTask) {
    return canManage.value && target.creatorId === userStore.userInfo?.id && target.deletable === 1;
  }

  async function perform(action: () => Promise<unknown>, finished?: () => void | Promise<void>) {
    if (busy.value) return;
    busy.value = true;
    try {
      await action();
      await finished?.();
      await reload();
      ElMessage.success('操作成功');
    } finally {
      busy.value = false;
    }
  }

  async function cancelTask(target: StocktakeTask) {
    try {
      const message = target.shutdownId
        ? `确认取消盘点单 ${target.docNo}？复工与结案由停产盘点批次统一办理。`
        : `确认取消盘点单 ${target.docNo} 并释放盘点范围？`;
      await ElMessageBox.confirm(message, '取消盘点', { type: 'warning' });
    } catch { return; }
    await perform(() => cancelStocktake(target.id));
  }

  async function deleteTask(target: StocktakeTask) {
    const draft = target.state === 'draft';
    const message = draft ? `删除盘点草稿 ${target.docNo} 后无法恢复。确认删除？`
      : `确认删除已取消的盘点单 ${target.docNo}？该单从未录入计数，删除后单据及其账面库存快照无法恢复。`;
    try {
      await ElMessageBox.confirm(message, draft ? '删除草稿' : '删除盘点单', {
        type: 'warning', confirmButtonText: '删除',
      });
    } catch { return; }
    await perform(() => deleteStocktake(target.id), async () => {
      const { path } = router.resolve({ name: 'StocktakeDetail' });
      const tab = tags.visitedTabs.find(item => item.path === path);
      if (tab && Number(router.resolve(tab.fullPath).query.id) === target.id) tags.removeTab(path);
      await onDelete(target.id);
    });
  }

  async function exportTask(id: number) {
    await exportWithConfirm({
      name: '盘点',
      getCount: async () => (await stocktakeExportCount(id)).total,
      run: () => exportStocktake(id),
    });
  }

  async function downloadFieldSheet(task: StocktakeTask) {
    const stage = task.state === 'count' ? 'initial' : 'recount';
    await exportWithConfirm({
      name: '现场盘点清单',
      getCount: async () => (await stocktakeExportCount(task.id, stage, 'field-sheet')).total,
      scopeText: n => `下载${stage === 'initial' ? '本单全部初盘明细' : '本单差异行各位置'}的现场盘点清单，共 <b>${n}</b> 行`,
      scopeHint: '清单已设置为 A4 横向打印，供现场手写实盘数量和时间。',
      emptyMessage: stage === 'initial' ? '此单没有可打印的盘点明细' : '此单没有需要复盘的差异行',
      run: () => exportStocktake(task.id, stage, 'field-sheet'),
    });
  }

  return { busy, canManage, canDeleteTask, perform, cancelTask, deleteTask, exporting, exportTask, downloadFieldSheet };
}
