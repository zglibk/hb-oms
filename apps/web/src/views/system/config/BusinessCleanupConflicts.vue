<template>
  <main class="cleanup-report">
    <el-card shadow="never" v-loading="loading">
      <template #header>
        <div class="report-header">
          <div>
            <h1>试单清理冲突明细</h1>
            <p v-if="query">{{ selectionLabel(query) }}</p>
          </div>
          <div v-if="total && !error" class="report-export">
            <el-select v-if="batchCount > 1" v-model="batch" aria-label="导出批次" :disabled="exporting">
              <el-option v-for="number in batchCount" :key="number" :value="number" :label="batchLabel(number)" />
            </el-select>
            <el-button type="primary" :loading="exporting" :disabled="loading" @click="exportReport">下载 Excel</el-button>
          </div>
        </div>
      </template>

      <el-alert v-if="error" type="error" :closable="false" show-icon :title="error">
        请回到原标签页重新预览。
      </el-alert>
      <template v-else-if="total">
        <AppTable :data="rows" :page="page" :page-size="pageSize" aria-label="冲突明细清单">
          <el-table-column label="类型" prop="category" min-width="100" show-overflow-tooltip />
          <el-table-column label="单据号" prop="docNo" min-width="128" show-overflow-tooltip />
          <el-table-column label="关联原单" prop="originDocNo" min-width="128" show-overflow-tooltip />
          <el-table-column v-for="group in orderGroups" :key="group.detail" :label="group.label">
            <el-table-column label="订单号" :prop="group.number" min-width="122" show-overflow-tooltip>
              <template #default="{ row }">{{ row[group.number] || '—' }}</template>
            </el-table-column>
            <el-table-column label="生产单号" min-width="106" show-overflow-tooltip>
              <template #default="{ row }">{{ row[group.detail]?.productionNo || '—' }}</template>
            </el-table-column>
            <el-table-column :label="customerNameHidden ? '客户代码' : '客户'" min-width="110" show-overflow-tooltip>
              <template #default="{ row }">{{ row[group.detail] ? displayCustomer(row[group.detail]) || '—' : '—' }}</template>
            </el-table-column>
            <el-table-column label="创建时间" min-width="153" show-overflow-tooltip>
              <template #default="{ row }">{{ row[group.detail]?.createdAt || '—' }}</template>
            </el-table-column>
          </el-table-column>
          <el-table-column label="原因" prop="reason" min-width="220" align="left" show-overflow-tooltip />
        </AppTable>
        <div :inert="loading">
          <AppPagination v-model:page="page" v-model:size="pageSize" :total="total" @change="loadReport" />
        </div>
      </template>
    </el-card>
  </main>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import {
  BUSINESS_CLEANUP_MODE, cleanupProductionNosLabel, EXPORT_ROW_LIMIT, type BusinessCleanupConflictRow, type BusinessCleanupMode,
} from '@hb-oms/shared';
import { downloadCleanupConflicts, getCleanupConflicts, type CleanupReportQuery, type CleanupSelection } from '@/api/system';
import { useCustomerDisplay } from '@/composables/useCustomerDisplay';
import { useExcelExport } from '@/composables/useExcelExport';

const route = useRoute();
const orderGroups = [
  { label: '保留订单', number: 'orderNo', detail: 'retainedOrder' },
  { label: '范围外订单', number: 'outsideOrderNo', detail: 'outsideOrder' },
] as const;

const query = computed<CleanupReportQuery | null>(() => {
  const { dateFrom, dateTo, productionNo, mode } = route.query;
  const fragment = route.hash.slice(1);
  const separator = fragment.indexOf('~');
  const reportToken = separator < 0 ? fragment : fragment.slice(0, separator);
  const modes: string[] = Object.values(BUSINESS_CLEANUP_MODE);
  if (!reportToken || typeof mode !== 'string' || !modes.includes(mode)) return null;
  if (separator >= 0) {
    try {
      const encoded = fragment.slice(separator + 1).replace(/-/g, '+').replace(/_/g, '/');
      const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
      const values: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (Array.isArray(values) && values.length && values.every((value) => typeof value === 'string' && value.trim())) {
        return { productionNos: values, mode: mode as BusinessCleanupMode, reportToken };
      }
    } catch {
      return null;
    }
    return null;
  }
  const selection: CleanupSelection | null = typeof productionNo === 'string' && productionNo.trim()
    ? { productionNos: [productionNo] }
    : typeof dateFrom === 'string' && typeof dateTo === 'string' ? { dateFrom, dateTo } : null;
  return selection ? { ...selection, mode: mode as BusinessCleanupMode, reportToken } : null;
});

function selectionLabel(selection: CleanupSelection) {
  return 'productionNos' in selection
    ? cleanupProductionNosLabel(selection.productionNos)
    : `订单创建日期 ${selection.dateFrom} 至 ${selection.dateTo}（北京时间）`;
}

const rows = ref<BusinessCleanupConflictRow[]>([]);
const { customerNameHidden, displayCustomer } = useCustomerDisplay();
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const batch = ref(1);
const batchCount = computed(() => Math.ceil(total.value / EXPORT_ROW_LIMIT));
const loading = ref(false);
const error = ref('');
const { exporting, exportWithConfirm } = useExcelExport();

function batchLabel(number: number) {
  const first = (number - 1) * EXPORT_ROW_LIMIT + 1;
  return `第 ${first}–${Math.min(number * EXPORT_ROW_LIMIT, total.value)} 条`;
}

async function loadReport() {
  const params = query.value;
  if (!params) {
    error.value = '缺少冲突清单凭证';
    return;
  }
  loading.value = true;
  error.value = '';
  try {
    const result = await getCleanupConflicts({ ...params, page: page.value, pageSize: pageSize.value });
    if (query.value !== params) return;
    rows.value = result.list;
    total.value = result.total;
  } catch (err) {
    if (query.value === params) error.value = err instanceof Error ? err.message : '冲突明细加载失败';
  } finally {
    if (query.value === params) loading.value = false;
  }
}

function exportReport() {
  const params = query.value;
  const currentBatch = batch.value;
  if (!params) return;
  void exportWithConfirm({
    name: '冲突明细',
    getCount: async () => {
      try {
        const result = await getCleanupConflicts({ ...params, page: 1, pageSize: 1 });
        return Math.max(0, Math.min(EXPORT_ROW_LIMIT, result.total - (currentBatch - 1) * EXPORT_ROW_LIMIT));
      } catch (err) {
        if (query.value === params) error.value = err instanceof Error ? err.message : '冲突明细预检失败';
        throw err;
      }
    },
    scopeText: (count) => `导出冲突清单${batchCount.value > 1 ? `第 ${currentBatch} 批` : ''}的 ${count} 条记录`,
    run: () => downloadCleanupConflicts({ ...params, batch: currentBatch }),
  });
}

watch(query, () => {
  rows.value = [];
  total.value = 0;
  page.value = 1;
  batch.value = 1;
  loading.value = false;
  void loadReport();
}, { immediate: true });
</script>

<style scoped lang="scss">
.cleanup-report {
  min-height: 100dvh;
  padding: clamp(12px, 3vw, 32px);
  background: var(--el-bg-color-page);
}

.report-header, .report-export {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.report-header {
  justify-content: space-between;

  h1 { margin: 0; font-size: 18px; }
  p { margin: 6px 0 0; color: var(--el-text-color-secondary); font-size: 13px; }
}

.report-export :deep(.el-select) { width: 168px; }
</style>
