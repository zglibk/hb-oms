<template>
  <div class="cleanup-tab">
    <el-card shadow="never" class="cleanup-card">
      <template #header>
        <div class="cleanup-card-heading">
          <span class="cleanup-card-icon" aria-hidden="true"><IconEraser /></span>
          <h2 class="cleanup-title">系统上线试单数据清理</h2>
        </div>
      </template>
      <el-alert
        class="cleanup-warning"
        type="warning"
        :closable="false"
        show-icon
        title="仅用于系统上线试单。清理会永久删除数据，执行前请逐单核对预览。"
      />

      <el-tabs v-model="cleanupMethod" class="cleanup-method-tabs">
        <el-tab-pane label="按日期范围清理" name="date" class="cleanup-method" :disabled="busy && cleanupMethod !== 'date'">
          <div class="cleanup-workspace">
            <el-form class="cleanup-form" label-position="top" size="default" @submit.prevent>
              <div class="cleanup-date-fields">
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
              </div>
              <div class="cleanup-method-buttons">
                <el-button
                  type="primary"
                  :icon="IconListSearch"
                  :loading="loading && !isProductionSelection && mode === MODE.STRICT"
                  :disabled="!dateRange || busy"
                  @click="startPreview(MODE.STRICT)"
                >
                  严格预览
                </el-button>
                <el-button
                  :icon="IconSitemap"
                  :loading="loading && !isProductionSelection && mode === MODE.CASCADE_REFERENCES"
                  :disabled="!dateRange || busy"
                  @click="startPreview(MODE.CASCADE_REFERENCES)"
                >
                  预览日期级联清理
                </el-button>
              </div>
            </el-form>
            <aside class="cleanup-guidance">
              <h3>清理规则</h3>
              <dl>
                <div><dt>日期范围</dt><dd>按订单创建日期查询，包含北京时间的开始日和结束日。</dd></div>
                <div><dt>严格预览</dt><dd>发现关联冲突时阻止清理。能确定冲突范围时，可跳过冲突订单链后重新预览。</dd></div>
                <div><dt>级联清理</dt><dd>清理试单及其下游记录。关联链涉及范围外订单时，保留整条链。</dd></div>
              </dl>
            </aside>
          </div>
        </el-tab-pane>

        <el-tab-pane label="按生产单号清理" name="productionNo" class="cleanup-method" :disabled="busy && cleanupMethod !== 'productionNo'">
          <div class="cleanup-workspace">
            <el-form class="cleanup-form" label-position="top" size="default" @submit.prevent="startProductionPreview">
              <div>
                <el-form-item label="生产单号">
                  <ProductionNoTextarea
                    ref="productionNoInput"
                    v-model="productionNoText"
                    type="textarea"
                    :autosize="{ minRows: 3, maxRows: 6 }"
                    placeholder="输入或粘贴完整生产单号，支持一行一个"
                    aria-describedby="cleanup-production-tip"
                    :disabled="busy"
                  />
                </el-form-item>
                <p id="cleanup-production-tip" class="cleanup-production-tip" :class="{ 'is-error': !!productionNoError }" aria-live="polite">
                  {{ productionNoError || `已识别 ${productionNos.length} 个生产单号` }}
                </p>
              </div>
              <div class="cleanup-method-buttons">
                <el-button
                  type="primary" native-type="submit" :icon="IconListSearch" :loading="loading && isProductionSelection"
                  :disabled="!productionNos.length || !!productionNoError || busy"
                >
                  预览单号清理
                </el-button>
                <el-button native-type="button" :icon="IconEraser" :disabled="!productionNoText || busy" @click="clearProductionNoInput">
                  清空单号
                </el-button>
              </div>
            </el-form>
            <aside class="cleanup-guidance">
              <h3>清理规则</h3>
              <dl>
                <div><dt>精确匹配</dt><dd>按完整生产单号匹配，区分大小写，重复单号只匹配一次。</dd></div>
                <div><dt>批量输入</dt><dd>可用空格、换行、逗号、顿号、分号或竖线分隔。单号本身含分隔符时，用英文双引号包住。</dd></div>
                <div><dt>关联记录</dt><dd>共用成品单据只清理已核实的试单明细及对应红字，保留范围外明细和仍有明细的单头。明细归属或红字关系无法核实时，保留该关联链。</dd></div>
              </dl>
            </aside>
          </div>
        </el-tab-pane>
      </el-tabs>

      <el-alert v-if="error && !previewVisible" :title="error" type="error" :closable="false" show-icon />

      <el-dialog
        v-model="previewVisible"
        :title="previewTitle"
        class="business-cleanup-preview-dialog"
        width="min(720px, 100%)"
        append-to-body
        align-center
        :close-on-press-escape="!cleaning && !exporting"
        :show-close="!cleaning && !exporting"
        :before-close="beforePreviewClose"
      >
        <template #header="{ titleId }">
          <div class="cleanup-preview-title">
            <span class="cleanup-preview-title-icon" aria-hidden="true"><IconListSearch /></span>
            <h2 :id="titleId">{{ previewTitle }}</h2>
          </div>
        </template>
        <div class="cleanup-preview-controls">
          <div v-if="activeSelection" class="preview-selection">
            <span v-if="'productionNos' in activeSelection" class="preview-production-count">
              查询生产单号 <strong>{{ activeSelection.productionNos.length }}</strong> 个
            </span>
            <template v-else>
              <span class="preview-selection-label">创建日期</span>
              <span class="preview-selection-value">{{ selectionLabel(activeSelection) }}</span>
            </template>
          </div>
          <dl v-if="preview" class="preview-totals" aria-label="订单数量">
            <div><dt>命中订单</dt><dd>{{ preview.matchedOrderCount }}</dd></div>
            <template v-if="isPartial && preview.matchedOrderCount">
              <div :class="{ 'preview-total-cleanup': preview.deletableOrderCount > 0 }">
                <dt>本次清理</dt><dd>{{ preview.deletableOrderCount }}</dd>
              </div>
              <div :class="{ 'preview-total-retained': preview.skippedOrderCount > 0 }">
                <dt>本次保留</dt><dd>{{ preview.skippedOrderCount }}</dd>
              </div>
            </template>
          </dl>
          <el-alert v-if="error" class="cleanup-notice" :title="error" type="error" :closable="false" show-icon />
          <details
            v-if="unmatchedProductionNos.length"
            class="cleanup-unmatched-notice"
            :class="{ 'is-warning': !!preview?.matchedOrderCount }"
          >
            <summary>{{ unmatchedProductionNos.length }} 个生产单号未匹配到订单</summary>
            <p class="cleanup-unmatched">{{ unmatchedProductionNos.join('、') }}</p>
          </details>
          <el-alert v-if="expired" class="cleanup-notice" type="warning" :closable="false" show-icon title="预览已失效，请重新预览。" />
          <div v-else-if="preview?.conflictCount" class="preview-conflict">
            <el-alert class="cleanup-notice" :type="preview.previewToken ? 'warning' : 'error'" :closable="false" show-icon :title="conflictStatus" />
            <el-link v-if="conflictHref" :href="conflictHref" target="_blank" rel="noopener noreferrer" type="primary">
              查看冲突明细
            </el-link>
            <el-button v-if="!isPartial && !preview.unbounded" :disabled="busy" @click="startPreview(MODE.SKIP_CONFLICTS, activeSelection)">
              跳过冲突订单链并重新预览
            </el-button>
          </div>
          <p v-if="preview?.sharedFinishedDocCount" class="preview-shared-count">
            仅清理试单明细的单据 <strong>{{ preview.sharedFinishedDocCount }}</strong> 张
          </p>
          <div v-if="preview?.matchedOrderCount" class="preview-breakdown" role="group" :aria-label="isPartial ? '预计删除记录' : '命中及关联记录'">
            <div v-for="group in countGroups" :key="group.label" class="preview-breakdown-group">
              <div class="count-title">{{ group.label }}</div>
              <dl>
                <div v-for="[key, label] in group.items" :key="key">
                  <dt>{{ label }}</dt><dd>{{ preview.counts[key] }}</dd>
                </div>
              </dl>
            </div>
          </div>
        </div>
        <div v-if="preview?.matchedOrderCount || loading" v-loading="loading" class="cleanup-order-table">
          <div v-if="preview?.matchedOrderCount" class="preview-table-heading">
            <h3>订单明细</h3>
            <div class="preview-table-actions">
              <el-radio-group
                v-if="isPartial && (mode !== MODE.CASCADE_REFERENCES || preview.skippedOrderCount > 0)"
                :model-value="orderScope" :disabled="busy || expired" aria-label="订单清单" @change="selectScope"
              >
                <el-radio-button :value="SCOPE.DELETABLE">本次清理</el-radio-button>
                <el-radio-button :value="SCOPE.SKIPPED">本次保留</el-radio-button>
              </el-radio-group>
              <el-button
                v-if="isProductionSelection && preview.ledgerExportToken && canExportLedger"
                type="primary"
                :icon="Download"
                :disabled="busy || expired" :loading="exporting"
                @click="exportPreviewLedger"
              >
                导出台账
              </el-button>
            </div>
          </div>
          <AppTable
            v-if="preview?.matchedOrderCount"
            ref="previewTable"
            :data="preview.orders" row-key="id" size="small" max-height="min(34dvh, 280px)"
            :serial-width="48" :page="page" :page-size="pageSize" aria-label="订单明细" empty-text="此清单没有订单"
          >
            <el-table-column prop="orderNo" label="订单号" min-width="122" show-overflow-tooltip />
            <el-table-column prop="productionNo" label="生产单号" min-width="132" class-name="preview-production-column" show-overflow-tooltip />
            <el-table-column prop="customerName" :label="customerNameHidden ? '客户代码' : '客户'" min-width="120" show-overflow-tooltip>
              <template #default="{ row }">{{ displayCustomer(row) || '—' }}</template>
            </el-table-column>
            <el-table-column prop="createdAt" label="创建时间" width="154" class-name="preview-date-column" show-overflow-tooltip />
          </AppTable>
        </div>
        <p v-else-if="preview && !unmatchedProductionNos.length" class="cleanup-preview-empty">所选范围内没有订单。</p>

        <template #footer>
          <div class="cleanup-preview-footer">
            <div v-if="preview && preview.total > pageSizes[0]" class="cleanup-preview-pagination" :inert="busy || expired">
              <AppPagination
                v-model:page="page"
                v-model:size="pageSize"
                :page-sizes="pageSizes"
                :total="preview.total"
                :layout="isMobile ? 'prev, pager, next' : 'total, sizes, prev, pager, next, jumper'"
                :pager-count="isMobile ? 5 : 7"
                @change="loadPreviewFromTop"
              />
            </div>
            <div class="cleanup-preview-actions">
              <el-button class="cleanup-preview-dismiss" :disabled="cleaning || exporting" @click="resetCleanupPreview">关闭</el-button>
              <el-button
                v-if="(expired || error) && activeSelection"
                type="primary" :loading="loading" :disabled="busy"
                @click="startPreview(mode, activeSelection)"
              >
                重新预览
              </el-button>
              <el-form
                v-if="!expired && preview?.previewToken"
                class="cleanup-confirm-form form-inline-mobile"
                :label-position="isMobile ? 'top' : 'right'"
                @submit.prevent
              >
                <el-form-item label="确认口令" class="cleanup-confirm-field">
                  <el-input v-model="confirm" placeholder="请输入「清理」" autocomplete="off" :disabled="busy" />
                </el-form-item>
                <el-button type="danger" :loading="cleaning" :disabled="busy || confirm !== '清理'" @click="executeCleanup">
                  执行清理
                </el-button>
              </el-form>
            </div>
          </div>
        </template>
      </el-dialog>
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
import { useExcelExport } from '@/composables/useExcelExport';
import { useResponsive } from '@/composables/useResponsive';
import { useTableViewport } from '@/composables/useTableViewport';
import { useBusinessCleanupDraftStore } from '@/stores/business-cleanup';
import { useUserStore } from '@/stores/user';
import { computed, onBeforeUnmount, onDeactivated, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useRouter } from 'vue-router';
import { isAxiosError } from 'axios';
import { ElInput as ProductionNoTextarea, ElMessageBox, type InputInstance } from 'element-plus';
import { Download } from '@element-plus/icons-vue';
import { IconEraser, IconListSearch, IconSitemap } from '@tabler/icons-vue';
import {
  BUSINESS_CLEANUP_MODE as MODE, BUSINESS_CLEANUP_ORDER_SCOPE as SCOPE,
  BUSINESS_CLEANUP_PRODUCTION_NO_MAX_LENGTH, cleanupProductionNosLabel, splitCleanupProductionNos,
  type BusinessCleanupMode, type BusinessCleanupOrderScope,
} from '@hb-oms/shared';
import {
  cleanupBusinessData, previewBusinessCleanup,
  type CleanupCounts, type CleanupPreview, type CleanupResult, type CleanupSelection,
} from '@/api/system';
import { datePickerDay, disableFutureBusinessDate } from '@/utils/date';
import { countCleanupLedgerExport, downloadCleanupLedger } from '@/api/ledger';

const { displayCustomer, customerNameHidden } = useCustomerDisplay();
const { isMobile } = useResponsive();
const { exporting, exportWithConfirm } = useExcelExport();
const router = useRouter();
const userStore = useUserStore();
const canExportLedger = computed(() => userStore.hasPermission('ledger:export'));

const countGroups: Array<{ label: string; items: Array<[keyof CleanupCounts, string]> }> = [
  { label: '订单结构', items: [['orders', '订单'], ['products', '产品行'], ['partGroups', '部件组'], ['parts', '部件行']] },
  { label: '生产过程', items: [['outsourceParts', '外发回厂记录'], ['assemblyBatches', '装配批次']] },
  { label: '成品记录', items: [['finishedDocs', '成品单据'], ['finishedItems', '成品明细'], ['finishedBalances', '成品余额']] },
];
const { cleanupMethod, dateFrom, dateTo, productionNoText } = storeToRefs(useBusinessCleanupDraftStore());
const productionNoInput = ref<InputInstance>();
const parsedProductionNos = computed(() => splitCleanupProductionNos(productionNoText.value));
const productionNos = computed(() => parsedProductionNos.value ?? []);
const productionNoError = computed(() => {
  if (!parsedProductionNos.value) return '请检查分隔符和引号，含分隔符的单号请用英文双引号包住。';
  if (productionNos.value.some((value) => Array.from(value).length > BUSINESS_CLEANUP_PRODUCTION_NO_MAX_LENGTH)) {
    return '每个单号最多 64 个字符，请检查分隔符。';
  }
  return '';
});
const dateRange = computed(() => {
  const start = dateFrom.value;
  const end = dateTo.value;
  return start && end && start <= end ? { dateFrom: start, dateTo: end } : null;
});
const preview = ref<CleanupPreview | null>(null);
const previewVisible = ref(false);
const unmatchedProductionNos = computed(() => preview.value?.unmatchedProductionNos ?? []);
const activeSelection = ref<CleanupSelection | null>(null);
const isProductionSelection = computed(() => activeSelection.value !== null && 'productionNos' in activeSelection.value);
const previewTitle = computed(() => isProductionSelection.value ? '生产单号清理预览' : '日期范围清理预览');
const result = ref<CleanupResult | null>(null);
const mode = ref<BusinessCleanupMode>(MODE.STRICT);
const isPartial = computed(() => mode.value === MODE.SKIP_CONFLICTS || mode.value === MODE.CASCADE_REFERENCES);
const orderScope = ref<BusinessCleanupOrderScope>(SCOPE.MATCHED);
const loading = ref(false);
const cleaning = ref(false);
const busy = computed(() => loading.value || cleaning.value || exporting.value);
const error = ref('');
const confirm = ref('');
const expired = ref(false);
const page = ref(1);
const pageSizes = [10, 20, 50];
const pageSize = ref(pageSizes[0]);
const { table: previewTable, loadFromTop: loadPreviewFromTop } = useTableViewport(loadPreview);
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
let previewRequestId = 0;
let disposed = false;

const conflictStatus = computed(() => {
  const current = preview.value;
  if (!current) return '';
  const summary = `发现 ${current.conflictCount} 条关联冲突`;
  if (current.unbounded) return `${summary}，无法确认冲突边界，本批无法清理。`;
  if (mode.value === MODE.CASCADE_REFERENCES) {
    if (isProductionSelection.value) {
      if (!current.deletableOrderCount) return `${summary}，无法核实共用链的明细归属，本批保留。`;
      const impact = current.sharedFinishedDocCount
        ? '共用单据按归属清理试单明细。'
        : '可清理命中试单及已核实的关联记录。';
      const retained = current.skippedOrderCount ? `另有 ${current.skippedOrderCount} 张命中订单的关联链予以保留。` : '';
      return `${summary}。${impact}${retained}`;
    }
    if (!current.deletableOrderCount) return `${summary}，关联链包含范围外订单或无法安全圈定，本批保留。`;
    return `${summary}，级联清理可核实的试单关联记录；关联到范围外订单的订单链会保留。`;
  }
  if (!isPartial.value) return `${summary}，严格模式下本批无法清理。`;
  if (!current.deletableOrderCount) return `${summary}，所有命中订单均需保留。`;
  return `${summary}，本次保留 ${current.skippedOrderCount} 张关联订单。`;
});
const conflictHref = computed(() => {
  const selection = activeSelection.value;
  const token = preview.value?.reportToken;
  if (!selection || !token || expired.value || busy.value) return '';
  if ('productionNos' in selection) {
    // 单号随只读凭证放在片段里，长列表也不会进入请求地址。
    const bytes = new TextEncoder().encode(JSON.stringify(selection.productionNos));
    const encoded = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return router.resolve({
      name: 'BusinessCleanupConflicts',
      query: { mode: mode.value },
      hash: `#${token}~${encoded}`,
    }).href;
  }
  return router.resolve({
    name: 'BusinessCleanupConflicts', query: { ...selection, mode: mode.value }, hash: `#${token}`,
  }).href;
});
const resultTitle = computed(() => {
  const current = result.value;
  if (!current) return '';
  const selection = activeSelection.value ? `（${selectionLabel(activeSelection.value)}）` : '';
  return `清理完成${selection}，删除 ${current.counts.orders} 张试单，保留 ${current.skippedOrderCount} 张命中订单。`
    + (current.sharedFinishedDocCount ? `另有 ${current.sharedFinishedDocCount} 张共用成品单据仅删除了试单明细。` : '');
});

onBeforeUnmount(() => {
  disposed = true;
  clearTimeout(expiryTimer);
});
onDeactivated(resetCleanupPreview);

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

function resetCleanupPreview() {
  previewVisible.value = false;
  previewRequestId += 1;
  loading.value = false;
  clearPreview();
  activeSelection.value = null;
  mode.value = MODE.STRICT;
  orderScope.value = SCOPE.MATCHED;
  error.value = '';
  result.value = null;
}

function beforePreviewClose(done: () => void) {
  if (cleaning.value || exporting.value) return;
  resetCleanupPreview();
  done();
}

watch([cleanupMethod, dateFrom, dateTo, productionNoText], resetCleanupPreview);

function startPreview(nextMode: BusinessCleanupMode, selection: CleanupSelection | null = dateRange.value) {
  if (!selection || busy.value) return;
  activeSelection.value = selection;
  mode.value = nextMode;
  orderScope.value = nextMode === MODE.STRICT ? SCOPE.MATCHED : SCOPE.DELETABLE;
  page.value = 1;
  clearPreview();
  void loadPreview();
}

function startProductionPreview() {
  if (!productionNos.value.length || productionNoError.value || busy.value) return;
  startPreview(MODE.CASCADE_REFERENCES, { productionNos: productionNos.value });
}

function clearProductionNoInput() {
  productionNoText.value = '';
  productionNoInput.value?.focus();
}

function selectionLabel(selection: CleanupSelection) {
  return 'productionNos' in selection
    ? cleanupProductionNosLabel(selection.productionNos)
    : `${selection.dateFrom} 至 ${selection.dateTo}（北京时间）`;
}

function selectScope(scope: unknown) {
  if (busy.value || expired.value || (scope !== SCOPE.DELETABLE && scope !== SCOPE.SKIPPED)) return;
  orderScope.value = scope;
  page.value = 1;
  void loadPreviewFromTop();
}

async function loadPreview() {
  const selection = activeSelection.value;
  if (!selection || busy.value || expired.value) return;
  const requestId = ++previewRequestId;
  loading.value = true;
  error.value = '';
  result.value = null;
  try {
    const response = await previewBusinessCleanup({
      ...selection, mode: mode.value, orderScope: orderScope.value, page: page.value, pageSize: pageSize.value,
      previewToken: preview.value?.previewToken ?? undefined,
      reportToken: preview.value?.previewToken ? undefined : preview.value?.reportToken ?? undefined,
    });
    if (disposed || requestId !== previewRequestId) return;
    preview.value = response;
    previewVisible.value = true;
    clearTimeout(expiryTimer);
    expired.value = false;
    if (response.expiresAt) {
      expiryTimer = setTimeout(() => {
        expired.value = true;
        confirm.value = '';
      }, Math.max(0, response.expiresAt - Date.now()));
    }
  } catch (err: unknown) {
    if (disposed || requestId !== previewRequestId) return;
    clearPreview();
    error.value = err instanceof Error ? err.message : '预览失败，请重试';
  } finally {
    if (requestId === previewRequestId) loading.value = false;
  }
}

function exportPreviewLedger() {
  const selection = activeSelection.value;
  const ledgerExportToken = preview.value?.ledgerExportToken;
  if (busy.value || expired.value || !canExportLedger.value || !ledgerExportToken ||
      !selection || !('productionNos' in selection)) return;

  const payload = { productionNos: selection.productionNos, mode: mode.value, ledgerExportToken };
  return exportWithConfirm({
    name: '台账',
    getCount: async () => {
      try {
        return (await countCleanupLedgerExport(payload)).total;
      } catch (err) {
        if (isAxiosError(err) && err.response?.status === 409 && activeSelection.value === selection) {
          expired.value = true;
          confirm.value = '';
        }
        throw err;
      }
    },
    scopeText: (count) => `导出本次查询范围内的 <b>${count}</b> 条台账产品行`,
    scopeHint: '包含本次保留订单的台账记录。Excel 含「订单跟踪台账」和「部件组明细」，已作废订单按台账规则排除。',
    run: async () => {
      if (disposed || activeSelection.value !== selection || expired.value) {
        throw new Error('清理预览已失效，请重新预览后导出');
      }
      await downloadCleanupLedger(payload);
    },
  });
}

async function executeCleanup() {
  const current = preview.value;
  const selection = activeSelection.value;
  if (busy.value || expired.value || !current?.previewToken || !selection || confirm.value !== '清理') return;
  const payload = { ...selection, mode: mode.value, previewToken: current.previewToken, confirm: confirm.value };
  cleaning.value = true;
  try {
    try {
      const sharedImpact = current.sharedFinishedDocCount
        ? `${current.sharedFinishedDocCount} 张共用成品单据仅删除试单明细，保留单头和范围外明细。`
        : '';
      await ElMessageBox.confirm(
        `${selectionLabel(selection)}。本次将永久删除 ${current.deletableOrderCount} 张试单及其关联外发、装配、成品记录和余额。保留 ${current.skippedOrderCount} 张命中订单。${sharedImpact}确认清理吗？`,
        '确认清理试单',
        { type: 'warning', confirmButtonText: '确认清理', cancelButtonText: '取消' },
      );
    } catch {
      return;
    }
    if (disposed || expired.value || preview.value !== current) return;
    error.value = '';
    const response = await cleanupBusinessData(payload);
    if (disposed || preview.value !== current) return;
    clearPreview();
    previewVisible.value = false;
    result.value = response;
  } catch (err: unknown) {
    if (disposed || preview.value !== current) return;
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
  min-width: 0;
}

.cleanup-card {
  width: min(100%, 1120px);
}

.cleanup-card :deep(.el-card__body) {
  display: grid;
  gap: 14px;
}

.cleanup-card-heading {
  display: flex;
  align-items: center;
  gap: 10px;
}

.cleanup-card-icon {
  display: grid;
  flex: none;
  width: 32px;
  height: 32px;
  place-items: center;
  border-radius: 8px;
  background: var(--el-color-warning-light-9);
  color: var(--el-color-warning-dark-2);

  svg { width: 18px; height: 18px; }
}

.cleanup-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.4;
}

.cleanup-warning, .cleanup-notice {
  --el-alert-title-font-size: var(--cleanup-body-font-size);
}

.cleanup-warning :deep(.el-alert__title) {
  color: var(--el-text-color-primary);
}

.cleanup-unmatched-notice {
  padding: 8px 12px;
  border-radius: var(--el-border-radius-base);
  background: var(--el-color-info-light-9);
  color: var(--el-text-color-regular);
  font-size: var(--cleanup-body-font-size);
  line-height: 1.5;

  &.is-warning { background: var(--el-color-warning-light-9); }
  summary { cursor: pointer; }
}

.cleanup-method-tabs {
  min-width: 0;

  > :deep(.el-tabs__header) { margin-bottom: 16px; }
}

.cleanup-method {
  container: cleanup-method / inline-size;
  min-width: 0;
  font-size: var(--cleanup-body-font-size);
  line-height: 1.6;
}

.cleanup-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  align-items: start;
  gap: 18px clamp(18px, 3vw, 32px);
}

.cleanup-form {
  display: grid;
  min-width: 0;
  gap: 14px;

  :deep(.el-form-item) {
    min-width: 0;
    margin-bottom: 0;
  }

  :deep(.el-form-item__label) {
    color: var(--el-text-color-primary);
    font-weight: 600;
  }
}

.cleanup-method-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;

  :deep(.el-button + .el-button) { margin-left: 0; }
}

.cleanup-date-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 148px), 1fr));
  width: min(100%, 380px);
  gap: 10px 12px;
}

.cleanup-date-field :deep(.el-date-editor) {
  width: 100%;
}

.cleanup-guidance {
  padding: 12px 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-extra-light);

  h3 {
    margin: 0 0 8px;
    color: var(--el-text-color-primary);
    font-size: 14px;
    font-weight: 600;
  }

  dl {
    display: grid;
    gap: 8px;
    margin: 0;
  }

  dl > div {
    display: grid;
    grid-template-columns: 4em minmax(0, 1fr);
    gap: 8px;
  }

  dt {
    color: var(--el-text-color-primary);
    font-weight: 600;
  }

  dd {
    margin: 0;
    color: var(--el-text-color-regular);
  }
}

@container cleanup-method (max-width: 650px) {
  .cleanup-workspace { grid-template-columns: minmax(0, 1fr); }
}

.cleanup-production-tip {
  margin: 6px 0 0;
  color: var(--el-text-color-regular);
  font-size: var(--cleanup-body-font-size);

  &.is-error { color: var(--el-color-danger); }
}

.cleanup-unmatched {
  max-height: 144px;
  margin: 4px 0 0;
  overflow: auto;
  overflow-wrap: anywhere;
}

:global(.business-cleanup-preview-dialog) {
  --cleanup-body-font-size: 13px;
  --el-dialog-padding-primary: 18px;
  display: flex;
  flex-direction: column;
  max-height: calc(100dvh - 2 * var(--hb-dialog-edge));
  min-width: 0;
}

:global(.business-cleanup-preview-dialog > .el-dialog__header) {
  flex: none;
  padding-bottom: 12px;
}

:global(.business-cleanup-preview-dialog > .el-dialog__body) {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  max-height: none;
  overflow: auto;
}

:global(.business-cleanup-preview-dialog > .el-dialog__footer) {
  flex: none;
  border-top: 1px solid var(--el-border-color-lighter);
  padding-block: 12px;
}

.cleanup-preview-title {
  display: flex;
  align-items: center;
  gap: 10px;

  h2 {
    margin: 0;
    color: var(--el-text-color-primary);
    font-size: 17px;
    font-weight: 600;
    line-height: 1.4;
  }
}

.cleanup-preview-title-icon {
  display: grid;
  flex: none;
  width: 32px;
  height: 32px;
  place-items: center;
  border-radius: 8px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary-dark-2);

  svg { width: 18px; height: 18px; }
}

.cleanup-preview-controls {
  display: grid;
  flex: none;
  gap: 10px;
  min-width: 0;
}

.cleanup-order-table {
  flex: none;
  min-width: 0;

  &:empty { min-height: 96px; }

  :deep(.el-table) {
    --el-table-header-bg-color: var(--el-fill-color-light);
    --el-table-header-text-color: var(--el-text-color-regular);
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 6px;
  }

  :deep(.el-table__inner-wrapper::before) { display: none; }
  :deep(td.preview-production-column) { font-weight: 600; color: var(--el-text-color-primary); }
  :deep(td.preview-date-column) { font-variant-numeric: tabular-nums; }
}

.cleanup-preview-empty {
  margin: 0;
  color: var(--el-text-color-secondary);
  font-size: var(--cleanup-body-font-size);
}

.cleanup-preview-footer,
.cleanup-preview-actions,
.cleanup-confirm-form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.cleanup-preview-footer { text-align: left; }

.cleanup-preview-pagination { max-width: 100%; }

.cleanup-preview-actions {
  flex: 1 1 100%;
  justify-content: flex-end;

  :deep(.el-button + .el-button) { margin-left: 0; }
}

.cleanup-preview-dismiss { margin-inline-end: auto; }

.cleanup-confirm-form { align-items: flex-end; }

.cleanup-confirm-field {
  margin-bottom: 0;

  :deep(.el-input) { width: 146px; }
}

.preview-selection {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: var(--cleanup-body-font-size);
  line-height: 1.5;
}

.preview-selection-label {
  flex: none;
  color: var(--el-text-color-regular);
}

.preview-selection-value { min-width: 0; overflow-wrap: anywhere; }

.preview-production-count {
  color: var(--el-text-color-regular);
  strong { color: var(--el-text-color-primary); font-variant-numeric: tabular-nums; }
}

.preview-totals {
  display: grid;
  grid-auto-columns: minmax(0, 1fr);
  grid-auto-flow: column;
  margin: 0;
  overflow: hidden;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  font-size: var(--cleanup-body-font-size);

  > div {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 8px;
    padding: 7px 11px;
  }

  > div + div { border-inline-start: 1px solid var(--el-border-color-lighter); }
  dt { color: var(--el-text-color-regular); }
  dd {
    margin: 0;
    color: var(--el-text-color-primary);
    font-size: 19px;
    font-weight: 650;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }

  .preview-total-cleanup {
    background: var(--el-color-primary-light-9);
    dd { color: var(--el-color-primary-dark-2); }
  }

  .preview-total-retained dd { color: var(--el-color-warning-dark-2); }
}

.preview-shared-count {
  margin: 0;
  color: var(--el-text-color-regular);
  font-size: var(--cleanup-body-font-size);
  strong { color: var(--el-text-color-primary); }
}

.preview-breakdown {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  overflow: hidden;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-border-color-lighter);
  font-size: var(--cleanup-body-font-size);
}

.preview-breakdown-group {
  padding: 8px 11px;
  background: var(--el-fill-color-extra-light);

  dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 8px; margin: 5px 0 0; }
  dl > div { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 5px; min-width: 0; }
  dt { color: var(--el-text-color-regular); font-size: 12px; }
  dd { margin: 0; font-weight: 600; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
}

.preview-table-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;

  h3 { margin: 0; color: var(--el-text-color-primary); font-size: 13px; font-weight: 600; }
}

.preview-table-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.preview-conflict {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  font-size: var(--cleanup-body-font-size);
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

@media (max-width: 767.98px) {
  :global(.business-cleanup-preview-dialog) { padding: 0; }
  .cleanup-preview-actions { align-items: flex-end; }
}

@media (max-width: 540px) {
  .preview-breakdown { grid-template-columns: 1fr; }

  .preview-breakdown-group {
    display: grid;
    grid-template-columns: 64px minmax(0, 1fr);
    gap: 6px;

    dl { margin-top: 0; }
  }

  .cleanup-preview-actions { flex-wrap: nowrap; }
  .cleanup-confirm-form { flex: 1; justify-content: flex-end; }
  .cleanup-confirm-field {
    flex: 1 1 120px;
    :deep(.el-input) { width: 100%; }
  }
}
</style>
