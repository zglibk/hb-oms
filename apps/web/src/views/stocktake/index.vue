<template>
  <div ref="pageRoot" class="page page--table-viewport stocktake-page">
    <el-tabs :model-value="activeTab" class="stocktake-tabs table-viewport-tabs" @update:model-value="selectTab">
      <el-tab-pane v-for="(label, tab) in stocktakeTabs" :key="tab" :name="tab" :label="label" class="page page--table-viewport">
        <template v-if="tab === activeTab">
          <el-card shadow="never" class="filter-card">
            <el-form inline class="filter-bar stocktake-filters" size="small" @submit.prevent="search">
              <el-form-item label="盘点单号">
                <el-input v-model="query.docNo" class="filter-doc-no" maxlength="32" placeholder="输入完整或部分单号"
                  @input="scheduleTextSearch" />
              </el-form-item>
              <el-form-item label="台账">
                <el-select v-model="query.ledger" clearable placeholder="全部" class="filter-select" @change="search">
                  <el-option v-for="(label, value) in STOCKTAKE_LEDGER_LABEL" :key="value" :label="label" :value="value" />
                </el-select>
              </el-form-item>
              <el-form-item label="范围">
                <el-select v-model="query.fullScope" clearable placeholder="全部" class="filter-select" @change="search">
                  <el-option :label="tab === 'daily' ? '全盘' : '停产全盘'" :value="true" />
                  <el-option v-if="tab === 'daily'" label="抽盘" :value="false" />
                </el-select>
              </el-form-item>
              <el-form-item label="状态">
                <el-select v-model="query.state" clearable placeholder="全部" class="filter-select" @change="search">
                  <el-option v-for="(label, value) in STOCKTAKE_STATE_LABEL" :key="value" :label="label" :value="value" />
                </el-select>
              </el-form-item>
              <el-form-item label="建单日期">
                <el-date-picker v-model="query.dateRange" class="stocktake-date-range" type="daterange"
                  value-format="YYYY-MM-DD" start-placeholder="开始日期" end-placeholder="结束日期" @change="search" />
              </el-form-item>
              <el-form-item label="关键词">
                <el-input v-model="query.keyword" class="filter-keyword" maxlength="128" placeholder="单号、创建人或备注"
                  :title="STOCKTAKE_KEYWORD_HINT" @input="scheduleTextSearch" @paste="pasteStocktakeKeywords" />
              </el-form-item>
              <el-form-item>
                <el-button type="primary" :icon="Search" native-type="submit">查询</el-button>
                <el-button :icon="RefreshLeft" @click="reset">重置</el-button>
              </el-form-item>
            </el-form>
          </el-card>

          <el-card shadow="never" class="table-viewport-card">
            <div class="stocktake-toolbar">
              <el-button v-if="tab === 'daily'" size="small" type="primary" :icon="Plus"
                v-permission="'stocktake:manage'" @click="createVisible = true">新建盘点</el-button>
              <el-button v-else-if="canShutdown && !shutdown" size="small" type="warning" plain :icon="Lock"
                :disabled="shutdown === undefined || loading || busy" @click="openShutdown">开始停产盘点</el-button>
              <el-button size="small" :icon="FolderOpened" @click="openRegister('pending')">待归属成品</el-button>
              <el-button size="small" :icon="Box" @click="openRegister('unassigned')">无订单成品库存</el-button>
              <div class="stocktake-toolbar-help">
                <StocktakeHelpButton :section="tab === 'shutdown' ? 'stocktake-shutdown' : 'ch4-8'" />
              </div>
            </div>
            <el-alert v-if="shutdown && tab === 'daily'" class="stocktake-freeze-notice" type="warning" show-icon :closable="false">
              <template #title>
                <div class="freeze-notice-content">
                  <span>{{ shutdown.resumedAt ? '已恢复收发和装配，停产盘点批次待结案。' : '停产盘点进行中，库存收发和装配登记已暂停。' }}</span>
                  <el-button size="small" type="primary" link @click="selectTab('shutdown')">查看停产批次</el-button>
                </div>
              </template>
            </el-alert>
            <section v-if="shutdown && tab === 'shutdown'" class="stocktake-shutdown" aria-label="进行中的停产盘点">
              <div class="shutdown-heading">
                <div class="shutdown-summary">
                  <strong>停产盘点 · 批次 {{ shutdown.id }}</strong>
                  <el-tag size="small" :type="shutdown.resumedAt ? 'info' : 'warning'">{{ shutdown.resumedAt ? '已复工，待结案' : '现场清点中 · 已冻结' }}</el-tag>
                  <span>{{ shutdown.startedByName }} · {{ clock(shutdown.startedAt) }}</span>
                  <span v-if="shutdown.resumedAt">复工：{{ shutdown.resumedByName }} · {{ clock(shutdown.resumedAt) }}</span>
                </div>
                <el-button v-if="canShutdown && !shutdown.resumedAt && !canFinishShutdown" size="small" type="primary"
                  :icon="Unlock" :loading="busy" @click="resumeShutdown">恢复收发和装配</el-button>
                <el-tooltip v-else-if="canShutdown" :disabled="canFinishShutdown" content="三个台账的盘点单全部完成或取消后可结案" placement="top">
                  <span><el-button size="small" type="primary" :icon="DocumentChecked" :disabled="!canFinishShutdown" :loading="busy"
                    @click="finishShutdown">{{ shutdown.resumedAt ? '盘点结案' : '复工并结案' }}</el-button></span>
                </el-tooltip>
              </div>
              <p>{{ shutdown.reason }}</p>
              <ul class="shutdown-tasks">
                <li v-if="shutdown.deletedTaskCount">已删除 {{ shutdown.deletedTaskCount }} 张未录数的已取消盘点单</li>
                <li v-for="item in shutdown.tasks" :key="item.id">
                  <el-button size="small" link type="primary" @click="openTask(item.id)">
                    {{ STOCKTAKE_LEDGER_LABEL[item.ledger] }} · {{ item.docNo }}
                  </el-button>
                  <el-tag size="small" :type="item.state === 'cancelled' ? 'info' : item.state === 'posted' ? 'success' : 'warning'">
                    {{ STOCKTAKE_STATE_LABEL[item.state] }}
                  </el-tag>
                </li>
              </ul>
            </section>
            <AppTable ref="table" viewport :data="tasks" v-loading="loading" row-key="id" border :serial-width="46"
              :page="query.page" :page-size="query.pageSize" empty-text="暂无符合条件的盘点单">
              <el-table-column prop="docNo" label="盘点单号" width="118" show-overflow-tooltip />
              <el-table-column label="台账" width="74"><template #default="{ row }">{{ STOCKTAKE_LEDGER_LABEL[taskOf(row).ledger] }}</template></el-table-column>
              <el-table-column label="范围" width="78"><template #default="{ row }">{{ row.shutdownId ? '停产全盘' : row.fullScope ? '全盘' : '抽盘' }}</template></el-table-column>
              <el-table-column label="已盘 / 总行数" width="100"><template #default="{ row }">{{ row.countedCount }} / {{ row.lineCount }}</template></el-table-column>
              <el-table-column label="建单时间" width="142" show-overflow-tooltip>
                <template #default="{ row }">{{ clock(row.createdAt) }}</template>
              </el-table-column>
              <el-table-column :label="STOCKTAKE_CUTOFF_LABEL" width="142" show-overflow-tooltip>
                <template #header>
                  <el-tooltip
                    content="开始盘点时记录账面库存的时间，用于核对账面数和实盘数"
                    placement="top"
                    :trigger="['hover', 'focus']"
                  >
                    <span class="stocktake-time-heading" tabindex="0">{{ STOCKTAKE_CUTOFF_LABEL }}</span>
                  </el-tooltip>
                </template>
                <template #default="{ row }">{{ clock(row.cutoffAt) }}</template>
              </el-table-column>
              <el-table-column label="状态" width="82"><template #default="{ row }"><el-tag size="small">{{ STOCKTAKE_STATE_LABEL[taskOf(row).state] }}</el-tag></template></el-table-column>
              <el-table-column prop="creatorName" label="创建人" width="96" show-overflow-tooltip />
              <el-table-column prop="remark" label="备注" min-width="112" class-name="col-left stocktake-list-remark"
                label-class-name="stocktake-list-remark" show-overflow-tooltip />
              <el-table-column label="操作" :width="actionsWidth" :fixed="isMobile ? false : 'right'" class-name="stocktake-list-actions"
                label-class-name="stocktake-list-actions">
                <template #default="{ row }">
                  <div class="stocktake-action-buttons">
                    <AppActions>
                      <el-button v-if="row.state === 'count' && canCount" size="small" link type="primary" :icon="EditPen"
                        @click="openTask(row.id)">录入初盘</el-button>
                      <el-button v-else-if="row.state === 'review' && (canRecount || canManage || canPost)" size="small" link type="primary" :icon="Operation"
                        @click="openTask(row.id)">差异处理</el-button>
                      <el-button v-else size="small" link type="primary" :icon="View" @click="openTask(row.id)">查看</el-button>
                      <el-button v-if="row.state === 'draft' && canManage" size="small" link type="primary" :icon="VideoPlay" :disabled="!!shutdown"
                        @click="openTask(row.id, { action: 'start', state: row.state })">开始盘点</el-button>
                      <el-button v-if="row.state === 'review' && canPost" size="small" link type="primary" :icon="View"
                        @click="openTask(row.id, { action: 'preview', state: row.state })">预览库存调整</el-button>
                      <el-button v-if="row.state === 'count' && canCount" size="small" link type="primary" :icon="DocumentChecked"
                        :disabled="busy || Number(row.countedCount) < Number(row.lineCount)"
                        @click="submitInitial(row)">提交初盘</el-button>
                      <el-button v-if="(row.state === 'count' && canCount) || (row.state === 'review' && canRecount)" size="small" link :icon="Upload"
                        @click="openTask(row.id, { action: 'import', state: row.state })">导入{{ row.state === 'count' ? '初盘' : '复盘' }}</el-button>
                      <el-button v-if="canExport && (row.state === 'count' || row.state === 'review')" size="small" link :icon="Printer"
                        :disabled="exporting || !Number(row.lineCount)" @click="downloadFieldSheet(row)">下载现场盘点清单</el-button>
                      <el-button v-if="Number(row.lineCount) > 0 && canExport" size="small" link :icon="Download" :disabled="exporting"
                        @click="exportTask(row.id)">{{ row.state === 'count' ? '下载初盘记录' : '导出盘点结果' }}</el-button>
                      <el-button v-if="row.state !== 'posted' && row.state !== 'cancelled' && canManage" size="small" link type="danger" :icon="CircleClose"
                        :disabled="busy" @click="cancelTask(row)">取消盘点</el-button>
                      <el-button v-if="canDeleteTask(row)" size="small" link type="danger" :icon="Delete" :disabled="busy"
                        @click="deleteTask(row)">{{ row.state === 'draft' ? '删除草稿' : '删除' }}</el-button>
                      <template v-if="canExport" #more="{ open }">
                        <StocktakeDifferenceDownload v-for="(_, layout) in STOCKTAKE_DIFFERENCE_REPORTS" :key="layout"
                          :layout="layout" :id="row.id" :state="row.state" :open="open" :disabled="exporting" in-menu />
                      </template>
                    </AppActions>
                  </div>
                </template>
              </el-table-column>
            </AppTable>
            <AppPagination v-model:page="query.page" v-model:size="query.pageSize" :total="query.total" :disabled="loading" @change="loadFromTop" />
          </el-card>
        </template>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="createVisible" title="新建盘点" width="min(460px, 94vw)">
      <el-form label-width="80px">
        <el-form-item label="台账">
          <el-select v-model="createForm.ledger">
            <el-option v-for="(label, value) in STOCKTAKE_LEDGER_LABEL" :key="value" :label="label" :value="value" />
          </el-select>
        </el-form-item>
        <el-form-item label="范围">
          <el-radio-group v-model="createForm.fullScope">
            <el-radio :value="true">
              <span>全盘</span>
              <StocktakeOptionHelp label="全盘" content="开始盘点时，系统自动纳入所选台账中所有有结存的库存行。" />
            </el-radio>
            <el-radio :value="false">
              <span>抽盘</span>
              <StocktakeOptionHelp label="抽盘" content="点击「开始盘点」后，手动勾选要清点的库存行，也可勾选需要核实的零结存行。" />
            </el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="备注"><el-input v-model="createForm.remark" maxlength="255" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button :icon="Close" @click="createVisible = false">取消</el-button>
        <el-button type="primary" :icon="DocumentAdd" :loading="busy" @click="createTask">创建草稿</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="shutdownVisible" title="开始停产盘点" width="min(520px, 94vw)">
      <el-alert class="shutdown-dialog-notice" type="warning" :closable="false"
        title="同时开始成品、部件和呆滞品全盘，暂停库存收发、调整和装配登记。现场清点完成即可复工，剩余记录可在复工后补录。" />
      <el-form label-position="top" class="shutdown-form" @submit.prevent="startShutdown">
        <el-form-item label="停产盘点原因" required>
          <el-input v-model="shutdownReason" type="textarea" :rows="2" maxlength="255" placeholder="填写本次停产盘点的原因" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :icon="Close" :disabled="busy" @click="shutdownVisible = false">取消</el-button>
        <el-button type="primary" :icon="Lock" :loading="busy" :disabled="!shutdownReason.trim() || !!shutdown" @click="startShutdown">开始停产盘点</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessageBox, type TabPaneName } from 'element-plus';
import {
  Box, CircleClose, Close, Delete, DocumentAdd, DocumentChecked, Download, EditPen, FolderOpened, Printer,
  Lock, Operation, Plus, RefreshLeft, Search, Unlock, Upload, VideoPlay, View,
} from '@element-plus/icons-vue';
import { STOCKTAKE_CUTOFF_LABEL, STOCKTAKE_DIFFERENCE_REPORTS, STOCKTAKE_LEDGER_LABEL, STOCKTAKE_STATE_LABEL, type StocktakeLedger } from '@hb-oms/shared';
import {
  createStocktake, finishStocktakeShutdown, getCurrentStocktakeShutdown, listStocktakes, resumeStocktakeShutdown, startStocktakeShutdown,
  submitStocktakeInitial, type StocktakeRegisterKind, type StocktakeShutdown, type StocktakeTask,
} from '@/api/stocktake';
import AppActions from '@/components/AppActions.vue';
import StocktakeDifferenceDownload from './StocktakeDifferenceDownload.vue';
import AppTable from '@/components/AppTable.vue';
import AppPagination from '@/components/AppPagination.vue';
import { useDebouncedSearch } from '@/composables/useDebouncedSearch';
import { useTableViewport } from '@/composables/useTableViewport';
import { useResponsive } from '@/composables/useResponsive';
import { useUserStore } from '@/stores/user';
import { newCreateRequestId } from '@/utils/idempotency';
import StocktakeHelpButton from './StocktakeHelpButton.vue';
import StocktakeOptionHelp from './StocktakeOptionHelp.vue';
import {
  clock, pasteStocktakeKeywords, STOCKTAKE_KEYWORD_HINT, stocktakeRegisterRoute, useStocktakeTaskActions, type StocktakeShortcut,
} from './stocktake-view';

defineOptions({ name: 'StocktakeList' });
const route = useRoute();
const router = useRouter();
const userStore = useUserStore();
const { isMobile } = useResponsive();
const canCount = computed(() => userStore.hasPermission('stocktake:count'));
const canRecount = computed(() => userStore.hasPermission('stocktake:recount'));
const canPost = computed(() => userStore.hasPermission('stocktake:post'));
const canExport = computed(() => userStore.hasPermission('stocktake:export'));
const canShutdown = computed(() => userStore.hasPermission('stocktake:shutdown'));
const shutdown = ref<StocktakeShutdown | null>();
const shutdownVisible = ref(false);
const shutdownReason = ref('');
let shutdownRequestId = '';
const canFinishShutdown = computed(() => !!shutdown.value && shutdown.value.tasks.length + shutdown.value.deletedTaskCount === 3
  && shutdown.value.tasks.every(({ state }) => state === 'posted' || state === 'cancelled'));
const stocktakeTabs = { daily: '日常盘点', shutdown: '停产盘点' } as const;
const activeTab = ref<keyof typeof stocktakeTabs>('daily');
const views = reactive({ daily: newListState(), shutdown: newListState() });
const query = computed(() => views[activeTab.value]);
const tasks = computed(() => query.value.tasks);
const loading = ref(false);
const pageRoot = ref<HTMLElement>();
const minActionsWidth = 64;
const actionsWidth = ref(minActionsWidth);
const createVisible = ref(false);
const createForm = reactive({ ledger: 'finished' as StocktakeLedger, fullScope: true, remark: '' });
const { busy, canManage, canDeleteTask, perform, cancelTask, deleteTask, exporting, exportTask, downloadFieldSheet }
  = useStocktakeTaskActions(load, (id) => {
    if (query.value.page > 1 && tasks.value.length === 1 && tasks.value[0].id === id) query.value.page--;
  });

const taskOf = (row: StocktakeTask) => row;

watch([pageRoot, tasks, activeTab], ([page], _, onCleanup) => {
  const groups = page?.querySelectorAll<HTMLElement>('.stocktake-action-buttons');
  if (!groups?.length) {
    actionsWidth.value = minActionsWidth;
    return;
  }
  const measure = () => {
    let widest = 0;
    for (const group of groups) {
      const width = group.getBoundingClientRect().width;
      if (!width || !group.parentElement) continue;
      const { paddingLeft, paddingRight } = getComputedStyle(group.parentElement);
      widest = Math.max(widest, width + parseFloat(paddingLeft) + parseFloat(paddingRight));
    }
    // 页签未激活时按钮宽度为 0，待重新显示后再量。
    if (widest) actionsWidth.value = Math.max(minActionsWidth, Math.ceil(widest) + 4);
  };
  const observer = new ResizeObserver(measure);
  groups.forEach((group) => observer.observe(group));
  onCleanup(() => observer.disconnect());
  measure();
}, { flush: 'post' });

function emptyFilters() {
  return { docNo: '', keyword: '', ledger: '', state: '', fullScope: undefined as boolean | undefined, dateRange: null as [string, string] | null };
}

function newListState() {
  return {
    ...emptyFilters(), page: 1, pageSize: 10,
    tasks: [] as StocktakeTask[], total: 0,
  };
}

let listRequest = 0;
const { table, loadFromTop } = useTableViewport(load);
const { schedule, cancel: cancelScheduledSearch } = useDebouncedSearch(loadFromTop);
watch(() => route.path === '/stocktake' ? route.query.tab === 'shutdown' ? 'shutdown' : 'daily' : undefined, (tab) => {
  cancelScheduledSearch();
  if (!tab) return;
  activeTab.value = tab;
  return load();
}, { immediate: true });

function selectTab(tab: TabPaneName) {
  return router.replace({ query: { ...route.query, tab: tab === 'shutdown' ? 'shutdown' : undefined } });
}

async function load() {
  if (route.path !== '/stocktake') return;
  const request = ++listRequest;
  const view = query.value;
  const { page, pageSize, docNo, keyword, ledger, fullScope, state, dateRange } = view;
  loading.value = true;
  try {
    const [result, current] = await Promise.all([listStocktakes({
      page, pageSize, docNo: docNo.trim() || undefined, keyword, fullScope, shutdown: activeTab.value === 'shutdown',
      ledger: ledger || undefined, state: state || undefined, dateFrom: dateRange?.[0], dateTo: dateRange?.[1],
    }), getCurrentStocktakeShutdown().catch(() => undefined)]);
    if (request !== listRequest) return;
    view.tasks = result.list;
    view.total = result.total;
    if (current !== undefined) shutdown.value = current?.id ? current : null;
  } catch {
    if (request !== listRequest) return;
    view.tasks = [];
    view.total = 0;
  } finally {
    if (request === listRequest) loading.value = false;
  }
}
function scheduleTextSearch(value: string) {
  // 输入期间忽略旧请求，换页签后仍从修改条件时的第一页开始。
  listRequest++;
  loading.value = true;
  query.value.page = 1;
  schedule(value);
}
function search() {
  cancelScheduledSearch();
  query.value.page = 1;
  return loadFromTop();
}
function reset() {
  Object.assign(query.value, emptyFilters());
  return search();
}

function openTask(id: number, shortcut?: StocktakeShortcut) {
  const tab = activeTab.value === 'shutdown' ? 'shutdown' : undefined;
  return router.push({ name: 'StocktakeDetail', query: { id, tab }, state: { stocktakeShortcut: shortcut ?? null } });
}

function openRegister(kind: StocktakeRegisterKind) {
  return router.push({ name: stocktakeRegisterRoute(kind), query: { tab: route.query.tab } });
}

function openShutdown() {
  shutdownReason.value = '';
  shutdownRequestId = newCreateRequestId();
  shutdownVisible.value = true;
}

async function startShutdown() {
  const reason = shutdownReason.value.trim();
  if (!reason || shutdown.value) return;
  await perform(() => startStocktakeShutdown(reason, shutdownRequestId), () => {
    shutdownVisible.value = false;
    views.shutdown.page = 1;
  });
}

async function resumeShutdown() {
  const current = shutdown.value;
  if (!current || current.resumedAt) return;
  try {
    await ElMessageBox.confirm('请确认成品、部件和呆滞品均已完成现场清点，并已留存各位置的数量和实盘时间。确认后立即开放库存收发、调整和装配登记，盘点单可继续补录和复盘。',
      '恢复收发和装配', { type: 'warning', confirmButtonText: '确认复工', cancelButtonText: '返回' });
  } catch { return; }
  await perform(() => resumeStocktakeShutdown(current.id));
}

async function finishShutdown() {
  const current = shutdown.value;
  if (!canFinishShutdown.value || !current) return;
  try {
    await ElMessageBox.confirm(current.resumedAt ? `三个台账均已处理完毕，确认将停产盘点批次 ${current.id} 结案？`
      : `三个台账均已处理完毕，确认恢复收发和装配，并将批次 ${current.id} 结案？`,
      current.resumedAt ? '盘点结案' : '复工并结案', { type: 'warning' });
  } catch { return; }
  await perform(() => finishStocktakeShutdown(current.id));
}

async function createTask() {
  if (busy.value) return;
  busy.value = true;
  try {
    const created = await createStocktake(createForm);
    createVisible.value = false;
    createForm.remark = '';
    await openTask(created.id);
  } finally {
    busy.value = false;
  }
}

async function submitInitial(target: StocktakeTask) {
  try {
    await ElMessageBox.confirm(`提交盘点单 ${target.docNo} 的初盘并进入差异处理？`, '提交初盘', { type: 'warning' });
  } catch { return; }
  await perform(() => submitStocktakeInitial(target.id));
}
</script>

<style scoped>
.stocktake-filters { column-gap: var(--hb-space-md); }
.stocktake-filters :deep(.el-form-item) { margin-right: 0; }
.stocktake-filters .filter-doc-no { width: 142px; }
.stocktake-filters .filter-select { width: 96px; }
.stocktake-filters .filter-keyword { width: 158px; }
.stocktake-page :deep(.stocktake-date-range) {
  box-sizing: border-box;
  flex-grow: 0;
  width: 224px;
  max-width: 100%;
}
@media (max-width: 768px) {
  .stocktake-page .stocktake-filters :deep(.el-form-item__content) {
    flex: 1;
    width: auto;
  }
}
.stocktake-time-heading { display: block; cursor: help; }
/* 固定操作列会覆盖相邻的备注列，分隔线由固定列自身绘制。 */
.stocktake-page :deep(.el-table--border .stocktake-list-remark) { border-right: 0; }
.stocktake-page :deep(.el-table--border .stocktake-list-actions) { border-left: var(--el-table-border); }
.stocktake-action-buttons {
  display: inline-flex;
  width: max-content;
  align-items: center;
  vertical-align: middle;
}
.stocktake-tabs :deep(.el-tabs__header) { margin-bottom: 10px; }
.stocktake-toolbar, .freeze-notice-content {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--hb-space-sm);
}
.stocktake-toolbar { margin-bottom: 12px; }
.stocktake-toolbar :deep(> .el-button) { margin-inline-start: 0; }
.stocktake-toolbar-help { margin-inline-start: auto; }
.stocktake-freeze-notice { margin-bottom: var(--hb-space-md); }
.stocktake-shutdown {
  margin-bottom: var(--hb-space-md);
  padding: var(--hb-space-md);
  border: 1px solid var(--el-color-warning-light-7);
  border-radius: var(--el-border-radius-base);
  background: var(--el-color-warning-light-9);
}
.shutdown-heading, .shutdown-summary, .shutdown-tasks, .shutdown-tasks > li {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
}
.shutdown-heading { justify-content: space-between; }
.shutdown-summary > span:not(.el-tag) { color: var(--el-text-color-secondary); }
.stocktake-shutdown p { margin: 6px 0; overflow-wrap: anywhere; }
.shutdown-tasks { padding: 0; margin: 0; list-style: none; }
.shutdown-tasks > li { gap: 6px; }
.stocktake-freeze-notice,
.shutdown-dialog-notice { --el-alert-title-font-size: 12px; }
.shutdown-form { margin-top: var(--hb-space-md); }
</style>
