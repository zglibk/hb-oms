<template>
  <div class="cleanup-tab">
    <el-alert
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
          <el-form-item label="订单创建日期">
            <el-date-picker
              v-model="dateRange"
              type="daterange"
              value-format="YYYY-MM-DD"
              start-placeholder="开始日期"
              end-placeholder="结束日期"
              range-separator="至"
              :disabled-date="disableFutureBusinessDate"
              :disabled="busy"
            />
          </el-form-item>
          <el-form-item>
            <el-button type="primary" :loading="loading" :disabled="!dateRange || cleaning" @click="loadPreview(true)">
              预览清理范围
            </el-button>
          </el-form-item>
        </div>
      </el-form>

      <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />

      <section v-if="preview && preview.counts.orders" class="cleanup-preview" v-loading="loading">
        <div class="cleanup-counts" aria-label="预计清理数量">
          <div v-for="[key, label] in countLabels" :key="key">
            <span>{{ label }}</span>
            <strong>{{ preview.counts[key] }}</strong>
          </div>
        </div>
        <el-alert v-if="preview.conflicts.length" type="error" :closable="false" title="发现关联冲突，本批无法清理" show-icon>
          <ul class="cleanup-conflicts">
            <li v-for="conflict in preview.conflicts" :key="conflict">{{ conflict }}</li>
          </ul>
        </el-alert>
        <AppTable :data="preview.orders" row-key="id" size="small" :page="page" :page-size="pageSize">
          <el-table-column prop="orderNo" label="订单号" min-width="145" show-overflow-tooltip />
          <el-table-column prop="productionNo" label="生产单号" min-width="135" show-overflow-tooltip />
          <el-table-column prop="customerName" :label="customerNameHidden ? '客户代码' : '客户'" min-width="135" show-overflow-tooltip>
            <template #default="{ row }">{{ displayCustomer(row) || '—' }}</template>
          </el-table-column>
          <el-table-column prop="createdAt" label="创建时间" min-width="160" show-overflow-tooltip />
        </AppTable>
        <div :inert="busy">
          <AppPagination
            v-model:page="page"
            :size="pageSize"
            :total="preview.counts.orders"
            layout="total, prev, pager, next"
            @change="loadPreview()"
          />
        </div>
        <p v-if="expired" class="cleanup-hint" role="status">预览已过期，请重新预览。</p>
        <el-form v-else-if="preview.previewToken" label-position="top" @submit.prevent>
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
      <el-alert v-if="result" title="清理完成" type="success" :closable="false" show-icon aria-live="polite">
        <div class="cleanup-counts" aria-label="实际清理数量">
          <div v-for="[key, label] in countLabels" :key="key">
            <span>{{ label }}</span>
            <strong>{{ result[key] }}</strong>
          </div>
        </div>
      </el-alert>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { ElMessageBox } from 'element-plus';
import {
  cleanupBusinessData, previewBusinessCleanup,
  type CleanupCounts, type CleanupPreview,
} from '@/api/system';
import { disableFutureBusinessDate } from '@/utils/date';
import { useCustomerDisplay } from '@/composables/useCustomerDisplay';

const { displayCustomer, customerNameHidden } = useCustomerDisplay();

const countLabels: Array<[keyof CleanupCounts, string]> = [
  ['orders', '订单'], ['products', '产品行'], ['partGroups', '部件组'], ['parts', '部件行'],
  ['outsourceParts', '外发回厂记录'], ['assemblyBatches', '装配批次'], ['finishedDocs', '成品单据'],
  ['finishedItems', '成品明细'], ['finishedBalances', '成品余额'],
];
const dateRange = ref<[string, string] | null>(null);
const preview = ref<CleanupPreview | null>(null);
const result = ref<CleanupCounts | null>(null);
const loading = ref(false);
const cleaning = ref(false);
const busy = computed(() => loading.value || cleaning.value);
const error = ref('');
const confirm = ref('');
const expired = ref(false);
const page = ref(1);
const pageSize = 20;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
let disposed = false;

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

watch(dateRange, () => {
  clearPreview();
  error.value = '';
  result.value = null;
});

async function loadPreview(restart = false) {
  if (!dateRange.value || busy.value) return;
  if (restart) {
    page.value = 1;
    clearPreview();
  }
  const [dateFrom, dateTo] = dateRange.value;
  loading.value = true;
  error.value = '';
  result.value = null;
  try {
    const response = await previewBusinessCleanup({
      dateFrom, dateTo, page: page.value, pageSize,
      previewToken: preview.value?.previewToken ?? undefined,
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
  if (busy.value || expired.value || !current?.previewToken || !dateRange.value || confirm.value !== '清理') return;
  const [dateFrom, dateTo] = dateRange.value;
  const payload = { dateFrom, dateTo, previewToken: current.previewToken, confirm: confirm.value };
  cleaning.value = true;
  try {
    try {
      await ElMessageBox.confirm(
        `将永久清理 ${dateFrom} 至 ${dateTo} 创建的 ${current.counts.orders} 张订单及关联记录。确认继续吗？`,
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
    result.value = response.counts;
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
  display: grid;
  gap: 16px;
  max-width: 960px;
}

.cleanup-hint {
  margin: 0 0 12px;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}

.cleanup-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 0 12px;
}

.cleanup-preview {
  display: grid;
  gap: 12px;
}

.cleanup-counts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(125px, 1fr));
  gap: 8px;
  padding: 8px 0;

  > div {
    display: flex;
    gap: 8px;
    align-items: baseline;
    font-size: 13px;
  }
}

.cleanup-conflicts {
  max-height: 180px;
  overflow: auto;
  margin: 4px 0 0;
  padding-left: 18px;
}

@media (max-width: 540px) {
  .cleanup-actions :deep(.el-date-editor) {
    width: min(320px, 100%);
  }
}
</style>
