<template>
  <div class="cleanup-tab">
    <el-alert
      class="cleanup-warning"
      type="warning"
      :closable="false"
      show-icon
      title="仅用于上线试单。清理将永久删除命中订单及关联业务记录，请先逐单核对。"
    />
    <el-card shadow="never">
      <template #header>
        <strong>清理业务测试数据</strong>
      </template>
      <p class="cleanup-hint">
        日期按订单在系统中的实际创建时间计算，包含起止两天（北京时间）。操作日志、文件、系统配置、主数据和独立库存台账会保留。
      </p>

      <el-form label-position="top" @submit.prevent>
        <div class="cleanup-actions">
          <el-form-item label="开始日期" class="cleanup-date-field" required>
            <el-date-picker
              v-model="dateFrom"
              type="date"
              value-format="YYYY-MM-DD"
              placeholder="请选择开始日期"
              :disabled-date="disableStartDate"
              :disabled="busy"
            />
          </el-form-item>
          <el-form-item label="结束日期" class="cleanup-date-field" required>
            <el-date-picker
              v-model="dateTo"
              type="date"
              value-format="YYYY-MM-DD"
              placeholder="请选择结束日期"
              :disabled-date="disableEndDate"
              :disabled="busy"
            />
          </el-form-item>
          <el-form-item>
            <el-button type="primary" :loading="loading" :disabled="!dateRange || cleaning" @click="startPreview(MODE.STRICT)">
              预览清理范围
            </el-button>
          </el-form-item>
        </div>
      </el-form>

      <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />

      <section v-if="preview && preview.matchedOrderCount" class="cleanup-preview" v-loading="loading" aria-label="清理预览">
        <div class="preview-heading">
          <div>
            <h3>清理预览</h3>
            <p v-if="dateRange">{{ dateRange.dateFrom }} 至 {{ dateRange.dateTo }}（北京时间）</p>
          </div>
          <div class="preview-totals">
            <span>命中订单 <strong>{{ preview.matchedOrderCount }}</strong></span>
            <template v-if="isPartial">
              <span>本次清理 <strong>{{ preview.deletableOrderCount }}</strong></span>
              <span>本次保留 <strong>{{ preview.skippedOrderCount }}</strong></span>
            </template>
          </div>
        </div>
        <el-alert v-if="expired" class="cleanup-notice" type="warning" :closable="false" show-icon title="预览已过期，请重新预览。" />
        <div v-else-if="preview.conflictCount" class="preview-conflict">
          <el-alert class="cleanup-notice" :type="preview.previewToken ? 'warning' : 'error'" :closable="false" show-icon :title="conflictStatus" />
          <el-link v-if="conflictHref" :href="conflictHref" target="_blank" rel="noopener noreferrer" type="primary">
            查看冲突明细
          </el-link>
          <el-button v-if="!isPartial && !preview.unbounded" :disabled="busy" @click="startPreview(MODE.SKIP_CONFLICTS)">
            跳过冲突订单链并重新预览
          </el-button>
        </div>
        <el-alert v-else class="cleanup-notice" type="success" :closable="false" show-icon title="未发现关联冲突，请核对待清理订单。" />

        <div class="cleanup-groups" :aria-label="isPartial ? '预计删除记录' : '命中及关联记录'">
          <div v-for="group in countGroups" :key="group.label" class="count-group">
            <div class="count-title">{{ group.label }}</div>
            <dl>
              <div v-for="[key, label] in group.items" :key="key">
                <dt>{{ label }}</dt><dd>{{ preview.counts[key] }}</dd>
              </div>
            </dl>
          </div>
        </div>
        <el-radio-group v-if="isPartial" :model-value="orderScope" :disabled="busy || expired" aria-label="订单清单" @change="selectScope">
          <el-radio-button :value="SCOPE.DELETABLE">本次清理</el-radio-button>
          <el-radio-button :value="SCOPE.SKIPPED">本次保留</el-radio-button>
        </el-radio-group>
        <AppTable :data="preview.orders" row-key="id" size="small" :page="page" :page-size="pageSize" empty-text="此清单没有订单">
          <el-table-column prop="orderNo" label="订单号" min-width="150" show-overflow-tooltip />
          <el-table-column prop="productionNo" label="生产单号" min-width="145" show-overflow-tooltip />
          <el-table-column prop="customerName" :label="customerNameHidden ? '客户代码' : '客户'" min-width="165" show-overflow-tooltip>
            <template #default="{ row }">{{ displayCustomer(row) || '—' }}</template>
          </el-table-column>
          <el-table-column prop="createdAt" label="创建时间" min-width="160" show-overflow-tooltip />
        </AppTable>
        <div v-if="preview.total" :inert="busy || expired">
          <AppPagination
            v-model:page="page"
            v-model:size="pageSize"
            :page-sizes="[10, 20, 50]"
            :total="preview.total"
            layout="total, sizes, prev, pager, next"
            @change="loadPreview()"
          />
        </div>
        <el-form v-if="!expired && preview.previewToken" label-position="top" @submit.prevent>
          <div class="cleanup-actions">
            <el-form-item label="确认口令">
              <el-input v-model="confirm" placeholder="请输入「清理」" autocomplete="off" :disabled="busy" />
            </el-form-item>
            <el-form-item>
              <el-button type="danger" :loading="cleaning" :disabled="busy || confirm !== '清理'" @click="executeCleanup">
                执行清理
              </el-button>
            </el-form-item>
          </div>
        </el-form>
      </section>
      <el-alert v-else-if="preview" title="所选创建日期范围内没有订单" type="info" :closable="false" show-icon />
      <template v-if="result">
        <el-alert class="cleanup-notice" :title="resultTitle" type="success" :closable="false" show-icon aria-live="polite" />
        <div class="cleanup-groups result-counts" aria-label="实际删除记录">
          <div v-for="group in countGroups" :key="group.label" class="count-group">
            <div class="count-title">{{ group.label }}</div>
            <dl>
              <div v-for="[key, label] in group.items" :key="key">
                <dt>{{ label }}</dt><dd>{{ result.counts[key] }}</dd>
              </div>
            </dl>
          </div>
        </div>
      </template>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { useCustomerDisplay } from '@/composables/useCustomerDisplay';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessageBox } from 'element-plus';
import {
  BUSINESS_CLEANUP_MODE as MODE, BUSINESS_CLEANUP_ORDER_SCOPE as SCOPE,
  type BusinessCleanupMode, type BusinessCleanupOrderScope,
} from '@hb-oms/shared';
import {
  cleanupBusinessData, previewBusinessCleanup,
  type CleanupCounts, type CleanupPreview, type CleanupResult,
} from '@/api/system';
import { datePickerDay, disableFutureBusinessDate } from '@/utils/date';

const { displayCustomer, customerNameHidden } = useCustomerDisplay();
const router = useRouter();

const countGroups: Array<{ label: string; items: Array<[keyof CleanupCounts, string]> }> = [
  { label: '订单结构', items: [['orders', '订单'], ['products', '产品行'], ['partGroups', '部件组'], ['parts', '部件行']] },
  { label: '生产过程', items: [['outsourceParts', '外发回厂记录'], ['assemblyBatches', '装配批次']] },
  { label: '成品记录', items: [['finishedDocs', '成品单据'], ['finishedItems', '成品明细'], ['finishedBalances', '成品余额']] },
];
const dateFrom = ref<string | null>(null);
const dateTo = ref<string | null>(null);
const dateRange = computed(() => {
  const start = dateFrom.value;
  const end = dateTo.value;
  return start && end && start <= end ? { dateFrom: start, dateTo: end } : null;
});
const preview = ref<CleanupPreview | null>(null);
const result = ref<CleanupResult | null>(null);
const mode = ref<BusinessCleanupMode>(MODE.STRICT);
const isPartial = computed(() => mode.value === MODE.SKIP_CONFLICTS);
const orderScope = ref<BusinessCleanupOrderScope>(SCOPE.MATCHED);
const loading = ref(false);
const cleaning = ref(false);
const busy = computed(() => loading.value || cleaning.value);
const error = ref('');
const confirm = ref('');
const expired = ref(false);
const page = ref(1);
const pageSize = ref(10);
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
let disposed = false;

const conflictStatus = computed(() => {
  const current = preview.value;
  if (!current) return '';
  const summary = `发现 ${current.conflictCount} 条关联冲突`;
  if (current.unbounded) return `${summary}，无法确认冲突边界，本批无法清理。`;
  if (!isPartial.value) return `${summary}，严格模式下本批无法清理。`;
  if (!current.deletableOrderCount) return `${summary}，所有命中订单均需保留。`;
  return `${summary}，本次保留 ${current.skippedOrderCount} 张关联订单。`;
});
const conflictHref = computed(() => {
  const range = dateRange.value;
  const token = preview.value?.reportToken;
  if (!range || !token || expired.value || busy.value) return '';
  return router.resolve({
    name: 'BusinessCleanupConflicts', query: { ...range, mode: mode.value }, hash: `#${token}`,
  }).href;
});
const resultTitle = computed(() => result.value
  ? `清理完成，删除 ${result.value.counts.orders} 张订单，保留 ${result.value.skippedOrderCount} 张冲突订单。`
  : '');

onBeforeUnmount(() => {
  disposed = true;
  clearTimeout(expiryTimer);
});

function clearPreview() {
  preview.value = null;
  confirm.value = '';
  expired.value = false;
  clearTimeout(expiryTimer);
}

function disableStartDate(value: Date) {
  return disableFutureBusinessDate(value) || Boolean(dateTo.value && datePickerDay(value) > dateTo.value);
}

function disableEndDate(value: Date) {
  return disableFutureBusinessDate(value) || Boolean(dateFrom.value && datePickerDay(value) < dateFrom.value);
}

watch([dateFrom, dateTo], () => {
  clearPreview();
  mode.value = MODE.STRICT;
  orderScope.value = SCOPE.MATCHED;
  error.value = '';
  result.value = null;
});

function startPreview(nextMode: BusinessCleanupMode) {
  if (!dateRange.value || busy.value) return;
  mode.value = nextMode;
  orderScope.value = nextMode === MODE.STRICT ? SCOPE.MATCHED : SCOPE.DELETABLE;
  page.value = 1;
  clearPreview();
  void loadPreview();
}

function selectScope(scope: unknown) {
  if (busy.value || expired.value || (scope !== SCOPE.DELETABLE && scope !== SCOPE.SKIPPED)) return;
  orderScope.value = scope;
  page.value = 1;
  void loadPreview();
}

async function loadPreview() {
  const range = dateRange.value;
  if (!range || busy.value || expired.value) return;
  loading.value = true;
  error.value = '';
  result.value = null;
  try {
    const response = await previewBusinessCleanup({
      ...range, mode: mode.value, orderScope: orderScope.value, page: page.value, pageSize: pageSize.value,
      previewToken: preview.value?.previewToken ?? undefined,
      reportToken: preview.value?.previewToken ? undefined : preview.value?.reportToken ?? undefined,
    });
    if (disposed) return;
    preview.value = response;
    clearTimeout(expiryTimer);
    expired.value = false;
    if (response.expiresAt) {
      expiryTimer = setTimeout(() => {
        expired.value = true;
        confirm.value = '';
      }, Math.max(0, response.expiresAt - Date.now()));
    }
  } catch (err: unknown) {
    clearPreview();
    error.value = err instanceof Error ? err.message : '预览失败，请重试';
  } finally {
    loading.value = false;
  }
}

async function executeCleanup() {
  const current = preview.value;
  const range = dateRange.value;
  if (busy.value || expired.value || !current?.previewToken || !range || confirm.value !== '清理') return;
  const { dateFrom, dateTo } = range;
  const payload = { dateFrom, dateTo, mode: mode.value, previewToken: current.previewToken, confirm: confirm.value };
  cleaning.value = true;
  try {
    try {
      await ElMessageBox.confirm(
        `订单创建日期 ${dateFrom} 至 ${dateTo}。本次将永久删除 ${current.deletableOrderCount} 张订单及关联记录，保留 ${current.skippedOrderCount} 张冲突订单。确认清理吗？`,
        '确认清理试单',
        { type: 'warning', confirmButtonText: '确认清理', cancelButtonText: '取消' },
      );
    } catch {
      return;
    }
    if (disposed || expired.value || preview.value !== current) return;
    error.value = '';
    const response = await cleanupBusinessData(payload);
    clearPreview();
    result.value = response;
  } catch (err: unknown) {
    clearPreview();
    error.value = err instanceof Error ? err.message : '清理失败，请重新预览';
  } finally {
    cleaning.value = false;
  }
}
</script>

<style scoped lang="scss">
.cleanup-tab {
  --cleanup-body-font-size: 13px;
  display: grid;
  gap: 16px;
  min-width: 0;
}

.cleanup-warning, .cleanup-notice {
  --el-alert-title-font-size: var(--cleanup-body-font-size);
}

.cleanup-hint {
  margin: 0 0 12px;
  color: var(--el-text-color-secondary);
  font-size: var(--cleanup-body-font-size);
}

.cleanup-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 0 12px;
}

.cleanup-date-field :deep(.el-date-editor) {
  width: 170px;
}

.cleanup-preview {
  display: grid;
  gap: 14px;
  min-width: 0;
  padding-top: 14px;
  border-top: 1px solid var(--el-border-color-lighter);
}

.preview-heading, .preview-conflict, .preview-totals {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  font-size: var(--cleanup-body-font-size);
}

.preview-heading {
  justify-content: space-between;

  h3 { margin: 0; font-size: 15px; }
  p { margin: 4px 0 0; color: var(--el-text-color-secondary); }
}

.preview-totals {
  gap: 8px 20px;
  color: var(--el-text-color-regular);
  strong { margin-left: 4px; color: var(--el-text-color-primary); font-variant-numeric: tabular-nums; }
}

.preview-conflict {
  align-items: center;
  .cleanup-notice { flex: 1 1 320px; }
  :deep(.el-link) { font-size: var(--cleanup-body-font-size); }
}

.cleanup-groups {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr));
  gap: 10px;
  font-size: var(--cleanup-body-font-size);
}

.count-group {
  padding: 8px 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: var(--el-border-radius-base);

  dl { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 5px 0 0; }
  dl > div { display: flex; align-items: baseline; gap: 6px; }
  dt { color: var(--el-text-color-secondary); }
  dd { margin: 0; font-weight: 600; font-variant-numeric: tabular-nums; }
}

.count-title { font-weight: 600; }

.result-counts { margin-top: 10px; }

@media (max-width: 540px) {
  .cleanup-date-field {
    flex: 1 1 135px;
    min-width: 0;
  }

  .cleanup-date-field :deep(.el-date-editor) {
    width: 100%;
  }
}
</style>
