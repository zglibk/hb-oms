<template>
  <div class="page page--table-viewport">
    <el-card shadow="never" class="filter-card finished-stock-filter-card">
      <el-form label-position="top" class="finished-stock-query" aria-label="成品出入库查询" @submit.prevent="runKeywordSearch">
        <el-form-item label="生产单号" class="query-production-no">
          <el-input
            v-model="query.productionNo" maxlength="64" placeholder="模糊匹配"
            @input="scheduleKeywordSearch" @keyup.enter="runKeywordSearch"
          />
        </el-form-item>
        <el-form-item label="产品名称" class="query-product-name">
          <el-input
            v-model="query.productName" maxlength="128" placeholder="模糊匹配"
            @input="scheduleKeywordSearch" @keyup.enter="runKeywordSearch"
          />
        </el-form-item>
        <el-form-item label="组类型">
          <el-select v-model="query.groupType" clearable placeholder="全部" @change="runKeywordSearch">
            <el-option v-for="o in PRODUCT_GROUP_TYPE_OPTIONS" :key="o.value" :label="o.label" :value="o.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="产品规格" class="query-dimension">
          <el-input-number
            class="dimension-filter"
            :model-value="query.dimensionValue" :controls="false" :max="2147483647"
            :min="query.dimensionUnit === DIMENSION_UNIT.MM ? 1 : 0.01"
            :precision="query.dimensionUnit === DIMENSION_UNIT.MM ? 0 : undefined"
            placeholder="全部"
            @update:model-value="updateDimensionFilter" @keyup.enter="runKeywordSearch"
          >
            <template #suffix>
              <select v-model="query.dimensionUnit" class="dimension-filter-unit" aria-label="产品规格单位" @change="runKeywordSearch">
                <option :value="DIMENSION_UNIT.MM">mm</option>
                <option :value="DIMENSION_UNIT.INCH">英寸</option>
              </select>
            </template>
          </el-input-number>
        </el-form-item>
        <el-form-item label="业务类型">
          <el-select v-model="query.bizType" clearable placeholder="全部" @change="runKeywordSearch">
            <el-option v-for="o in FINISHED_BIZ_TYPE_OPTIONS" :key="o.value" :label="o.label" :value="o.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="query.status" clearable placeholder="全部" @change="runKeywordSearch">
            <el-option v-for="o in FINISHED_DOC_STATUS" :key="o.value" :label="o.label" :value="o.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="单据日期" class="query-date">
          <el-date-picker
            v-model="dateRange" type="daterange" value-format="YYYY-MM-DD"
            start-placeholder="开始" end-placeholder="结束" :single-panel="isMobile"
            popper-class="finished-stock-date-popper" @change="runKeywordSearch"
          />
        </el-form-item>
        <el-form-item label="关键字" class="query-keyword">
          <el-input
            v-model="query.keyword" maxlength="255" placeholder="多个词用空格或逗号分隔"
            @input="scheduleKeywordSearch" @keyup.enter="runKeywordSearch"
          />
        </el-form-item>
        <div class="query-actions">
          <el-button type="primary" :icon="Search" @click="runKeywordSearch">查询</el-button>
          <el-button :icon="RefreshLeft" @click="resetFilters">重置</el-button>
        </div>
      </el-form>
    </el-card>

    <el-card shadow="never" class="table-viewport-card">
      <el-alert v-if="notice" :title="notice" type="warning" show-icon :closable="false" class="freeze-notice" />
      <div class="toolbar">
        <el-button size="small" v-permission="'finished-stock:create'" type="primary" :icon="Download" @click="openCreate('inbound')">
          成品入库
        </el-button>
        <el-button size="small" v-permission="'finished-stock:create'" type="warning" :icon="Upload" @click="openCreate('sale_outbound')">
          销售出库
        </el-button>
        <el-dropdown
          v-permission="'finished-stock:export'"
          trigger="click"
          popper-class="finished-export-popper"
          :disabled="exporting"
          @command="onExport"
        >
          <el-button size="small" plain :icon="Document" :loading="exporting">
            导出记录<el-icon class="el-icon--right"><ArrowDown /></el-icon>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="combined">
                <span class="export-option__badge">单表</span>
                <span class="export-option__text">
                  <strong>合并到一个工作表</strong>
                  <small>入库、出库记录连续排列，便于统一筛选</small>
                </span>
              </el-dropdown-item>
              <el-dropdown-item command="split">
                <span class="export-option__badge export-option__badge--split">分表</span>
                <span class="export-option__text">
                  <strong>按出入方向分开</strong>
                  <small>生成“入库记录”和“出库记录”工作表</small>
                </span>
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <span class="tip">
          入库受<b>装配闸门</b>约束：可入库量 = 已完成装配 − 已入库；已确认单据只能红字冲销，不能修改。
        </span>
      </div>

      <app-table
        ref="table"
        viewport
        :data="list"
        v-loading="loading"
        border
        stripe
        :page="query.page"
        :page-size="query.pageSize"
        row-key="id"
      >
        <el-table-column type="expand" width="36" fixed="left">
          <template #default="{ row }">
            <div class="app-table-detail">
              <table class="app-table-detail__table">
                <thead>
                  <tr>
                    <th scope="col">序号</th><th scope="col">单据日期</th><th scope="col">业务类型</th>
                    <th scope="col">单号</th><th scope="col">生产单号</th><th scope="col">产品名称</th>
                    <th scope="col">组类型</th><th scope="col">规格</th><th scope="col">表面处理</th>
                    <th scope="col">边别</th><th scope="col">单位</th><th scope="col">数量</th><th scope="col">备注</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(it, index) in row.items" :key="it.id">
                    <td class="app-table-detail__center">{{ index + 1 }}</td>
                    <td class="app-table-detail__center">{{ dateText(row.docDate) }}</td>
                    <td class="app-table-detail__center">{{ labelOf(FINISHED_BIZ_TYPE_OPTIONS, row.bizType) }}</td>
                    <td>{{ row.docNo }}</td>
                    <td>{{ it.productionNo || '—' }}</td>
                    <td>{{ it.productName || '—' }}</td>
                    <td class="app-table-detail__center">{{ groupTypeText(it) }}</td>
                    <td class="app-table-detail__center">{{ it.dimensionText || '—' }}</td>
                    <td class="app-table-detail__center">{{ surfaceLabel(it.surfaceType) }}</td>
                    <td class="app-table-detail__center">{{ sideLabel(it.side) || '—' }}</td>
                    <td class="app-table-detail__center">支</td>
                    <td class="app-table-detail__center">{{ it.quantity }}</td>
                    <td class="app-table-detail__ellipsis" :title="it.remark || ''">{{ it.remark || '—' }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="单号" width="140" fixed="left">
          <template #default="{ row }">
            {{ row.docNo }}<audit-info mode="inline" :row="row" />
          </template>
        </el-table-column>
        <!-- 生产单号取自明细快照：一张单可以跨多张订单，故去重后并列（明细见展开行） -->
        <el-table-column label="生产单号" width="130" show-overflow-tooltip>
          <template #default="{ row }">{{ productionNos(row) }}</template>
        </el-table-column>
        <el-table-column label="业务类型" width="90" align="center">
          <template #default="{ row }">
            <el-tag
              size="small"
              :type="row.bizType === FINISHED_BIZ_TYPE.SALE_OUTBOUND
                ? 'danger'
                : tagTypeOf(FINISHED_BIZ_TYPE_OPTIONS, row.bizType)"
            >
              {{ labelOf(FINISHED_BIZ_TYPE_OPTIONS, row.bizType) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="方向" width="70" align="center">
          <template #default="{ row }">
            <el-tag
              size="small"
              :type="row.direction === STOCK_DIRECTION_VALUE.IN ? 'success' : 'danger'"
            >
              {{ row.direction === STOCK_DIRECTION_VALUE.IN ? '入库' : '出库' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="单据日期" width="105" align="center">
          <template #default="{ row }">{{ dateText(row.docDate) }}</template>
        </el-table-column>
        <el-table-column label="明细" width="60" align="center">
          <template #default="{ row }">{{ row.itemCount ?? 0 }}</template>
        </el-table-column>
        <el-table-column label="数量(支)" width="90" align="center">
          <template #default="{ row }">{{ row.totalQty ?? 0 }}</template>
        </el-table-column>
        <!-- 展示名 2026-08-13 由「班组/机台」改为「车间」（机台号停用录入）；
             workTeam 现存字典值，历史自由文本班组名回落原样显示 -->
        <el-table-column label="车间" width="70" align="center">
          <template #default="{ row }">{{ workshopLabel(row.workTeam) }}</template>
        </el-table-column>
        <el-table-column label="制单人" prop="creatorName" width="75" align="center">
          <template #default="{ row }">
            <color-tag v-if="row.creatorName" :seed="row.creatorName">{{ row.creatorName }}</color-tag>
            <span v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="75" align="center">
          <template #default="{ row }">
            <el-tag size="small" :type="tagTypeOf(FINISHED_DOC_STATUS, row.status)">
              {{ labelOf(FINISHED_DOC_STATUS, row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="备注" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">{{ row.remark || '—' }}</template>
        </el-table-column>
        <el-table-column label="操作" width="170" fixed="right">
          <template #default="{ row }">
            <app-actions>
              <!-- 草稿的编辑 / 确认 / 作废只许制单人与出入库主管角色（服务端另有硬校验） -->
              <el-button
                v-if="row.status === FINISHED_DOC_STATUS_VALUE.DRAFT"
                size="small" v-permission.disable="'finished-stock:update'" link type="primary" :icon="Edit"
                :disabled="actingId !== null || row.canModify === false" :title="row.canModify === false ? NOT_OWNER_TIP : undefined"
                @click="openEdit(row)"
              >编辑</el-button>
              <el-button
                v-if="row.status === FINISHED_DOC_STATUS_VALUE.DRAFT"
                size="small" v-permission.disable="'finished-stock:confirm'" link type="success" :icon="CircleCheck"
                :disabled="blocked || actingId !== null || row.canModify === false" :title="row.canModify === false ? NOT_OWNER_TIP : undefined"
                :loading="actingId === row.id" @click="onConfirm(row)"
              >确认</el-button>
              <el-button
                v-if="row.status === FINISHED_DOC_STATUS_VALUE.DRAFT"
                size="small" v-permission.disable="'finished-stock:cancel'" link type="danger" :icon="Delete"
                :disabled="actingId !== null || row.canModify === false" :title="row.canModify === false ? NOT_OWNER_TIP : undefined"
                :loading="actingId === row.id" @click="onCancel(row)"
              >作废</el-button>
              <el-button
                v-if="canReverse(row)"
                size="small" v-permission.disable="'finished-stock:reverse'" link type="warning" :icon="RefreshLeft"
                :disabled="blocked || actingId !== null"
                :loading="actingId === row.id" @click="onReverse(row)"
              >红字冲销</el-button>
              <!-- 送货单：只有销售出库单才是对客户的发货动作（入库/期初/红字都不是），
                   已作废单不给打；服务端另有同样的守卫 -->
              <el-button
                v-if="row.bizType === FINISHED_BIZ_TYPE.SALE_OUTBOUND"
                size="small" v-permission.disable="'finished-stock:print'" link type="primary" :icon="Printer"
                :disabled="row.status === FINISHED_DOC_STATUS_VALUE.CANCELLED"
                title="只打印本张销售出库单中已选择的本次发货明细"
                @click="openDeliveryNote(row)"
              >送货单</el-button>
              <!-- 入库单：交仓库收货签字的内部凭证，只有生产入库单才是车间的入库动作
                   （期初是上线前存量补录、红字是冲销更正）；与上面的送货单按钮互斥 -->
              <el-button
                v-if="row.bizType === FINISHED_BIZ_TYPE.INBOUND"
                size="small" v-permission.disable="'finished-stock:print'" link type="primary" :icon="Printer"
                :disabled="row.status === FINISHED_DOC_STATUS_VALUE.CANCELLED"
                @click="openInboundNote(row)"
              >入库单</el-button>
            </app-actions>
          </template>
        </el-table-column>
      </app-table>
      <app-pagination class="pager" :total="total" v-model:page="query.page" v-model:size="query.pageSize" @change="loadFromTop" />
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { onActivated, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Search, Edit, Delete, CircleCheck, RefreshLeft, Download, Upload, Printer, Document, ArrowDown } from '@element-plus/icons-vue';
import {
  getFinishedDocList,
  downloadFinishedDocExport,
  confirmFinishedDoc,
  previewFinishedConfirmation,
  cancelFinishedDoc,
  reverseFinishedDoc,
  previewFinishedReversal,
  type FinishedDocRow,
  type FinishedDocExportMode,
  type FinishSyncResult,
} from '@/api/finished-stock';
import {
  DIMENSION_UNIT,
  FINISHED_DOC_STATUS,
  FINISHED_DOC_STATUS_VALUE,
  FINISHED_BIZ_TYPE,
  FINISHED_BIZ_TYPE_OPTIONS,
  PRODUCT_GROUP_TYPE_OPTIONS,
  STOCK_DIRECTION_VALUE,
  labelOf,
  tagTypeOf,
  productGroupTypeLabel,
  sideLabel,
} from '@/constants/dict';
import AppTable from '@/components/AppTable.vue';
import AppPagination from '@/components/AppPagination.vue';
import AppActions from '@/components/AppActions.vue';
import ColorTag from '@/components/ColorTag.vue';
import { useDefaultDateRange } from '@/composables/useDefaultDateRange';
import { loadDict } from '@/composables/useDict';
import { useDebouncedSearch } from '@/composables/useDebouncedSearch';
import { useResponsive } from '@/composables/useResponsive';
import { useTableViewport } from '@/composables/useTableViewport';
import { useExcelExport } from '@/composables/useExcelExport';
import { businessToday, formatBusinessDate, formatDateTime } from '@/utils/date';
import { newCreateRequestId } from '@/utils/idempotency';
import { useFinishedStockFreeze } from './useFinishedStockFreeze';

const { blocked, notice, check } = useFinishedStockFreeze();
const { isMobile } = useResponsive();

function groupTypeText(row: { groupTypes: string[]; railSection: string | null }): string {
  return productGroupTypeLabel(row.groupTypes, row.railSection) || '—';
}

/** 车间字典（assembly_workshop）；历史 workTeam 是自由文本班组名，查不到就回落原值 */
/** 不是自己制的草稿：只有制单人与出入库主管角色能编辑 / 确认 / 作废 */
const NOT_OWNER_TIP = '只有制单人或主管角色（如计划经理）可以编辑、确认、作废这张草稿';
const workshopDict = ref<Array<{ label: string; value: string }>>([]);
loadDict('assembly_workshop').then((rows: any[]) => {
  workshopDict.value = rows.map((r) => ({ label: r.dictLabel, value: r.dictValue }));
});
function workshopLabel(v: string | null): string {
  if (!v) return '—';
  return workshopDict.value.find((o) => o.value === v)?.label ?? v;
}

/**
 * 表面处理字典（surface_type）：展开行要出中文，`electrophoresis` 这类英文码等于没显示。
 * 取不到标签时回原值——字典项被停用后至少还认得出原始码（同导出侧口径）。
 */
const surfaceDict = ref<Array<{ label: string; value: string }>>([]);
loadDict('surface_type').then((rows: any[]) => {
  surfaceDict.value = rows.map((r) => ({ label: r.dictLabel, value: r.dictValue }));
});
function surfaceLabel(v: string | null): string {
  if (!v) return '—';
  return surfaceDict.value.find((o) => o.value === v)?.label ?? v;
}

const { defaultRecentDateRange } = useDefaultDateRange();

const router = useRouter();
const loading = ref(false);
const list = ref<FinishedDocRow[]>([]);
const total = ref(0);
const actingId = ref<number | null>(null);
let listRequest = 0;
const reverseRequestIds = new Map<number, string>();
const query = reactive({
  page: 1,
  pageSize: 20,
  keyword: '',
  productionNo: '',
  productName: '',
  groupType: undefined as string | undefined,
  dimensionValue: null as number | null,
  dimensionUnit: DIMENSION_UNIT.MM as typeof DIMENSION_UNIT[keyof typeof DIMENSION_UNIT],
  bizType: undefined as string | undefined,
  status: undefined as number | undefined,
});
const dateRange = ref<[string, string] | null>(defaultRecentDateRange());

/** 列表、导出预检、实际导出共用筛选条件。 */
const queryFilters = () => ({
  keyword: query.keyword,
  productionNo: query.productionNo.trim() || undefined,
  productName: query.productName.trim() || undefined,
  groupType: query.groupType || undefined,
  dimensionMm: query.dimensionUnit === DIMENSION_UNIT.MM && query.dimensionValue !== null
    ? Math.round(query.dimensionValue) : undefined,
  dimensionInch: query.dimensionUnit === DIMENSION_UNIT.INCH ? query.dimensionValue ?? undefined : undefined,
  bizType: query.bizType,
  status: query.status,
  dateFrom: dateRange.value?.[0],
  dateTo: dateRange.value?.[1],
});

async function load() {
  const requestId = ++listRequest;
  loading.value = true;
  try {
    const res = await getFinishedDocList({
      ...queryFilters(),
      page: query.page,
      pageSize: query.pageSize,
    });
    if (requestId !== listRequest) return;
    list.value = res.list;
    total.value = res.total;
  } finally {
    if (requestId === listRequest) loading.value = false;
  }
}
/* ===== 导出（预检 → 确认 → 下载，走公共封装，别再自己写确认框） ===== */
const { exporting, exportWithConfirm } = useExcelExport();
function onExport(command: string | number | object) {
  const filters = queryFilters();
  const exportMode: FinishedDocExportMode = command === 'split' ? 'split' : 'combined';
  const modeText = exportMode === 'split'
    ? '按实际出入方向分为“入库记录 / 出库记录”两个工作表'
    : '将入库、出库记录合并到一个工作表';
  return exportWithConfirm({
    name: '出入库',
    rowLimit: null,
    // 条数**每次实查**：用户改了筛选没点查询时，页面上的 total 还是上一次的数
    getCount: async () => (await getFinishedDocList({ ...filters, page: 1, pageSize: 1 })).total,
    scopeText: (n) => `按当前筛选条件导出 <b>${n}</b> 张单据的全部明细（一行一条明细），并${modeText}`,
    run: () => downloadFinishedDocExport({ ...filters, exportMode }),
  });
}

const { table, loadFromTop } = useTableViewport(load);
function reload() {
  query.page = 1;
  loadFromTop();
}
const { schedule: scheduleKeywordSearch, flush: runKeywordSearch } = useDebouncedSearch(reload);
function updateDimensionFilter(value: number | null | undefined) {
  const dimension = value ?? null;
  if (query.dimensionValue === dimension) return;
  query.dimensionValue = dimension;
  scheduleKeywordSearch(dimension);
}
function resetFilters() {
  Object.assign(query, {
    page: 1,
    keyword: '',
    productionNo: '',
    productName: '',
    groupType: undefined,
    dimensionValue: null,
    dimensionUnit: DIMENSION_UNIT.MM,
    bizType: undefined,
    status: undefined,
  });
  dateRange.value = defaultRecentDateRange();
  runKeywordSearch();
}
load();
onActivated(load);

function openCreate(bizType: string) {
  router.push({ name: 'FinishedStockForm', query: { bizType } });
}
function openEdit(row: FinishedDocRow) {
  router.push({ name: 'FinishedStockForm', query: { id: row.id } });
}

/**
 * 送货单在**新标签页**打开（同生产任务单）：单据是拿去打印随货发出的，
 * 开新页签能留住列表的筛选与滚动位置，打完直接关掉。
 * 用 router.resolve 拿 href 而不是手拼路径——生产 SPA base 是 `/oms/admin/`。
 */
function openDeliveryNote(row: FinishedDocRow) {
  const { href } = router.resolve({ path: '/finished-stock/delivery-note', query: { id: row.id } });
  window.open(href, '_blank');
}

/** 入库单同上（交仓库收货签字的内部凭证，只有生产入库单有） */
function openInboundNote(row: FinishedDocRow) {
  const { href } = router.resolve({ path: '/finished-stock/inbound-note', query: { id: row.id } });
  window.open(href, '_blank');
}

/** 已确认且非红字单才可冲销（红字单不可再冲销，§7.1） */
function canReverse(row: FinishedDocRow): boolean {
  return row.status === FINISHED_DOC_STATUS_VALUE.CONFIRMED
    && row.bizType !== FINISHED_BIZ_TYPE.REVERSAL
    && row.bizType !== FINISHED_BIZ_TYPE.STOCKTAKE_GAIN && row.bizType !== FINISHED_BIZ_TYPE.STOCKTAKE_LOSS;
}

async function onConfirm(row: FinishedDocRow) {
  if (actingId.value !== null) return;
  actingId.value = row.id;
  try {
    if (!await check()) return;
    let occurredAt: string;
    try {
      const time = formatDateTime(new Date()).slice(11);
      const answer = await ElMessageBox.prompt(
        '请输入实物收发的北京时间，精确到秒。',
        `确认单据「${row.docNo}」`,
        {
          inputValue: `${row.docDate} ${row.docDate === businessToday() ? time : ''}`,
          inputPattern: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
          inputErrorMessage: '时间格式为 YYYY-MM-DD HH:mm:ss',
          confirmButtonText: '下一步',
        },
      );
      occurredAt = answer.value;
    } catch { return; }
    const payload = { occurredAt, requestId: newCreateRequestId() };
    const late = await previewFinishedConfirmation(row.id, payload);
    const bizLabel = labelOf(FINISHED_BIZ_TYPE_OPTIONS, row.bizType);
    try {
      await ElMessageBox.confirm(
        late.rows.length
          ? late.rows.map((item) => `${item.docNo} 第 ${item.lineId} 行，盘点净更正 ${item.delta} 支`).join('\n')
          : `确认按 ${occurredAt} 登记这笔${bizLabel}？`,
        late.rows.length ? '确认补单与盘点更正' : `确认${bizLabel}`,
        { type: 'warning', customClass: 'stocktake-late-confirm' },
      );
    } catch { return; }
    const res = await confirmFinishedDoc(row.id, { ...payload, lateVersion: late.version });
    ElMessage.success('已确认');
    notifyOrderSync(res);
    load();
  } finally {
    actingId.value = null;
  }
}

/**
 * 订单状态自动变更提示（§3.1）：发货欠数交清会自动完结、回正会自动重开。
 * 这是确认/冲销的**副作用**，不提示的话用户会以为订单状态被人偷改了。
 */
function notifyOrderSync(res?: FinishSyncResult) {
  if (res?.finished?.length) {
    ElMessage.success(`订单 ${res.finished.join('、')} 已交清，自动完结`);
  }
  if (res?.reopened?.length) {
    ElMessage.warning(`订单 ${res.reopened.join('、')} 发货欠数回正，已自动重开`);
  }
}

async function onCancel(row: FinishedDocRow) {
  if (actingId.value !== null) return;
  actingId.value = row.id;
  try {
    await ElMessageBox.confirm(`确定作废单据「${row.docNo}」吗？仅草稿可作废。`, '作废单据', {
      type: 'warning', confirmButtonText: '作废', confirmButtonClass: 'el-button--danger',
    });
    await cancelFinishedDoc(row.id);
    ElMessage.success('已作废');
    load();
  } finally {
    actingId.value = null;
  }
}

async function onReverse(row: FinishedDocRow) {
  if (actingId.value !== null) return;
  actingId.value = row.id;
  try {
    if (!await check()) return;
    const { value } = await ElMessageBox.prompt(
      `将为「${row.docNo}」生成方向相反的红字冲销单并立即生效，原单保持不变。请填写冲销原因。`,
      '红字冲销',
      {
        inputPlaceholder: '如：数量录错、客户退货',
        inputValidator: (v: string) => (v && v.trim() ? true : '冲销原因必填'),
        type: 'warning',
      },
    );
    const createRequestId = reverseRequestIds.get(row.id) ?? newCreateRequestId();
    reverseRequestIds.set(row.id, createRequestId);
    const payload = { createRequestId, docDate: businessToday(), reason: String(value).trim() };
    const late = await previewFinishedReversal(row.id, payload);
    if (late.rows.length) {
      try {
        await ElMessageBox.confirm(late.rows.map((item) => `${item.docNo} 第 ${item.lineId} 行，盘点净更正 ${item.delta} 支`).join('\n'),
          '确认冲销与盘点更正', { type: 'warning' });
      } catch { return; }
    }
    const res = await reverseFinishedDoc(row.id, { ...payload, lateVersion: late.version });
    reverseRequestIds.delete(row.id);
    ElMessage.success(`已生成红字单 ${res.docNo}`);
    notifyOrderSync(res);
    load();
  } finally {
    actingId.value = null;
  }
}

function dateText(v: string | null): string {
  return formatBusinessDate(v) || '—';
}

/**
 * 单据头的生产单号：由明细快照去重并列。
 * 单头本身不存生产单号（一张单可以跨多张订单，存单头就得二选一），
 * 明细里每行都带订单侧快照，去重后并列即可；不挂订单的纯属性期初行没有此号，跳过。
 */
function productionNos(row: FinishedDocRow): string {
  const vs = [...new Set((row.items ?? []).map((it) => it.productionNo).filter(Boolean))];
  return vs.length ? vs.join('/') : '—';
}
</script>

<script lang="ts">
export default { name: 'FinishedStockList' };
</script>

<style scoped lang="scss">
.finished-stock-filter-card :deep(.el-card__body) {
  container: finished-stock-filters / inline-size;
}

.finished-stock-query {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--hb-space-sm) var(--hb-space-md);

  :deep(.el-form-item) { min-width: 0; margin: 0; flex-direction: column; align-items: stretch; }
  :deep(.el-form-item__label) { height: auto; margin-bottom: 4px; padding: 0; line-height: 1.25; }
  :deep(.el-form-item__content) { width: 100%; }
  :deep(.el-input-number) { width: 100%; }
  :deep(.el-range-editor) { flex: 1; min-width: 0; }
}

.query-date, .query-keyword, .query-actions { grid-column: 1 / -1; }
.query-actions {
  display: flex;
  align-self: end;
  justify-content: flex-end;
  gap: var(--hb-space-sm);

  :deep(.el-button) { height: var(--el-component-size-small); margin: 0; }
}

@container finished-stock-filters (min-width: 640px) {
  .finished-stock-query { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .query-date, .query-keyword, .query-actions { grid-column: auto; }
}

@container finished-stock-filters (min-width: 900px) {
  .finished-stock-query { grid-template-columns: repeat(12, minmax(0, 1fr)); }
  .finished-stock-query > * { grid-column: span 2; }
  .finished-stock-query > :is(.query-production-no, .query-dimension, .query-date, .query-keyword) { grid-column: span 3; }
  .finished-stock-query > .query-product-name { grid-column: span 4; }
}

@container finished-stock-filters (min-width: 1180px) {
  .finished-stock-query {
    grid-template-columns:
      minmax(96px, 1fr) minmax(118px, 1.35fr) minmax(80px, .75fr) minmax(90px, .8fr)
      minmax(92px, .8fr) minmax(75px, .65fr) minmax(210px, 1.6fr) minmax(156px, 1.5fr) auto;
  }
  .finished-stock-query > .el-form-item, .finished-stock-query > .query-actions { grid-column: auto; }
}

// 手机单月面板的默认宽度为 322px，给更窄的屏幕留出弹层边距。
:global(.finished-stock-date-popper .el-date-range-picker.single-panel) { width: min(322px, calc(100vw - 16px)); }
:global(.finished-stock-date-popper .single-panel .el-picker-panel__body) { min-width: 0; }
:global(.finished-stock-date-popper .single-panel .el-picker-panel__content) { width: auto; }

.dimension-filter :deep(.el-input .el-input__wrapper) { padding-inline: 6px; }
.dimension-filter :deep(.el-input .el-input__wrapper:focus-within) {
  box-shadow: 0 0 0 1px var(--el-input-focus-border-color) inset;
}
.dimension-filter .dimension-filter-unit {
  border: 0;
  margin-inline-start: 4px;
  padding: 0;
  background: transparent;
  color: var(--el-text-color-regular);
  font: inherit;
  cursor: pointer;

  &:focus-visible { outline: none; }
}
.freeze-notice { --el-alert-title-font-size: 12px; margin-bottom: var(--hb-space-md); }
.toolbar {
  display: flex; align-items: center; gap: 8px; margin-bottom: 12px; flex-wrap: wrap;
  .tip { margin-left: auto; font-size: 12px; color: var(--el-text-color-secondary); }
  .tip b { color: var(--el-text-color-primary); }
}
.pager { margin-top: 12px; }
.export-option__badge {
  flex: none;
  padding: 3px 6px;
  border-radius: 4px;
  background: var(--el-color-primary-light-8);
  color: var(--el-color-primary);
  font-size: 12px;
  font-weight: 600;
}
.export-option__badge--split {
  background: var(--el-color-success-light-8);
  color: var(--el-color-success);
}
.export-option__text {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
  strong { color: var(--el-text-color-primary); font-size: 13px; font-weight: 600; }
  small { color: var(--el-text-color-secondary); font-size: 12px; }
}
:global(.finished-export-popper.el-popper) {
  border-color: var(--el-border-color);
  box-shadow: 0 8px 24px rgb(0 0 0 / 18%);
}
:global(.finished-export-popper .el-dropdown-menu) {
  min-width: 310px;
  padding: 6px;
}
:global(.finished-export-popper .el-dropdown-menu__item) {
  height: auto;
  padding: 9px 10px;
  border-radius: 5px;
  line-height: 1.2;
  gap: 10px;
}
:global(.finished-export-popper .el-dropdown-menu__item + .el-dropdown-menu__item) {
  margin-top: 4px;
}
</style>
