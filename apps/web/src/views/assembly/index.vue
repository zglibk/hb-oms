<template>
  <div class="page page--table-viewport">
    <el-card shadow="never" class="filter-card">
      <el-form :inline="true" class="filter-bar" @submit.prevent="runKeywordSearch">
        <el-form-item label="关键字">
          <el-input
            v-model="query.keyword"
            clearable
            placeholder="订单号/客户/生产单号/产品代码/产品名称"
            style="width: 260px"
            @input="scheduleKeywordSearch"
            @keyup.enter="runKeywordSearch"
          />
        </el-form-item>
        <el-form-item label="装配车间">
          <el-select v-model="query.workshop" clearable placeholder="全部" style="width: 120px" @change="runKeywordSearch">
            <el-option v-for="o in workshopDict" :key="o.value" :label="o.label" :value="o.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="交期">
          <el-date-picker
            v-model="deliveryRange"
            type="daterange"
            value-format="YYYY-MM-DD"
            start-placeholder="开始"
            end-placeholder="结束"
            style="width: 240px"
            @change="runKeywordSearch"
          />
        </el-form-item>
        <el-form-item>
          <el-checkbox v-model="query.onlyUnfinished" @change="runKeywordSearch">只看未装完</el-checkbox>
        </el-form-item>
        <el-form-item>
          <el-checkbox v-model="query.onlyOverdue" @change="runKeywordSearch">只看逾期</el-checkbox>
        </el-form-item>
        <el-form-item>
          <el-button size="small" type="primary" :icon="Search" @click="runKeywordSearch">查询</el-button>
          <el-button size="small" :icon="RefreshLeft" @click="resetFilters">重置</el-button>
          <el-button
            size="small" v-permission="'assembly:export'" plain :icon="Download"
            :loading="exporting" @click="onExport"
          >导出</el-button>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="table-viewport-card">
      <div class="tip-bar">
        <el-icon><InfoFilled /></el-icon>
        装配按<b>产品</b>跟踪（装出来的是整套滑轨），一个产品可分多批录入；填了「实际完成时间」即视为该批完成，其数量计入成品入库的可入库量。
      </div>
      <app-table
        ref="table"
        viewport
        :data="list"
        v-loading="loading"
        border
        stripe
        :serial-width="48"
        :page="query.page"
        :page-size="query.pageSize"
        row-key="orderProductId"
      >
        <el-table-column label="订单编号" width="106" fixed="left" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.productionNo || row.orderNo || '—' }}<audit-info mode="inline" :row="row" />
          </template>
        </el-table-column>
        <el-table-column :label="customerNameHidden ? '客户代码' : '客户'" prop="customerName" :min-width="customerNameHidden ? 80 : 106" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ displayCustomer(row) || '—' }}</template>
        </el-table-column>
        <el-table-column label="产品代码" width="76" show-overflow-tooltip>
          <template #default="{ row }">{{ sanitizeItemCode(row.itemNo) || '—' }}</template>
        </el-table-column>
        <el-table-column label="产品名称" min-width="100" prop="productName" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ row.productName || '—' }}</template>
        </el-table-column>
        <el-table-column label="组类型" prop="groupTypeLabel" width="64" align="center" show-overflow-tooltip>
          <template #default="{ row }">{{ row.groupTypeLabel || '—' }}</template>
        </el-table-column>
        <el-table-column label="规格" width="68" align="center" show-overflow-tooltip>
          <template #default="{ row }">{{ row.dimensionText || '—' }}</template>
        </el-table-column>
        <el-table-column label="表面处理" prop="surfaceType" width="76" align="center" show-overflow-tooltip>
          <template #default="{ row }">{{ labelOf(surfaceDict, row.surfaceType) || '—' }}</template>
        </el-table-column>
        <el-table-column label="装配车间" width="76" align="center" show-overflow-tooltip>
          <template #default="{ row }">
            <color-tag v-if="row.assemblyWorkshops?.length" :seed="row.assemblyWorkshops.join(',')">
              {{ dictLabels(workshopDict, row.assemblyWorkshops) }}
            </color-tag>
            <span v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column label="订单数(支)" prop="qtyPcs" width="76" align="center" />
        <el-table-column label="已完成(支)" width="78" align="center">
          <template #default="{ row }">
            <span :class="{ 'num-ok': row.doneQty > 0 }">{{ row.doneQty }}</span>
          </template>
        </el-table-column>
        <el-table-column label="未装配(支)" width="78" align="center">
          <template #default="{ row }">
            <span :class="pendingClass(row)">{{ row.pendingQty }}</span>
          </template>
        </el-table-column>
        <!-- 生产入库不含期初（与入库闸门同口径），故可能小于台账「完成数」；销售出库与台账「成品出货」同口径 -->
        <el-table-column label="生产入库(支)" prop="inboundQty" width="84" align="center" />
        <el-table-column label="销售出库(支)" prop="outboundQty" width="84" align="center" />
        <el-table-column label="批次" width="52" align="center">
          <template #default="{ row }">{{ row.batchCount }}</template>
        </el-table-column>
        <el-table-column label="待完成计划日" width="96" align="center">
          <template #default="{ row }">
            <span :class="{ 'num-overdue': row.overdue }">{{ dateText(row.nextPlanDate) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="交期" width="86" align="center">
          <template #default="{ row }">{{ dateText(row.deliveryDate) }}</template>
        </el-table-column>
        <el-table-column label="装配进度" width="130" align="center">
          <template #default="{ row }">
            <el-tag size="small" :type="progressTag(row).type">{{ progressTag(row).label }}</el-tag>
            <el-tag v-if="row.overdue" size="small" type="danger" class="ml4">逾期</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="86" fixed="right" align="center">
          <template #default="{ row }">
            <app-actions>
              <el-button
                size="small" v-permission.disable="'assembly:create'" link type="primary" :icon="Tools"
                @click="openBatches(row)"
              >录装配</el-button>
            </app-actions>
          </template>
        </el-table-column>
      </app-table>
      <app-pagination class="pager" :total="total" v-model:page="query.page" v-model:size="query.pageSize" @change="loadFromTop" />
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { useCustomerDisplay } from '@/composables/useCustomerDisplay';
import { onActivated, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { Search, Tools, InfoFilled, Download, RefreshLeft } from '@element-plus/icons-vue';
import { getAssemblyList, downloadAssemblyExport, type AssemblyGroupRow } from '@/api/assembly';
import { labelOf, sanitizeItemCode } from '@/constants/dict';
import { loadDict } from '@/composables/useDict';
import { useDebouncedSearch } from '@/composables/useDebouncedSearch';
import { useTableViewport } from '@/composables/useTableViewport';
import { useExcelExport } from '@/composables/useExcelExport';
import AppTable from '@/components/AppTable.vue';
import AppPagination from '@/components/AppPagination.vue';
import AppActions from '@/components/AppActions.vue';
import ColorTag from '@/components/ColorTag.vue';
import { useDefaultDateRange } from '@/composables/useDefaultDateRange';

const { displayCustomer, customerNameHidden } = useCustomerDisplay();

const { defaultDeliveryDateRange } = useDefaultDateRange();

const loading = ref(false);
const list = ref<AssemblyGroupRow[]>([]);
const total = ref(0);
const query = reactive({
  page: 1,
  pageSize: 20,
  keyword: '',
  workshop: undefined as string | undefined,
  onlyUnfinished: true,
  onlyOverdue: false,
});
const deliveryRange = ref<[string, string] | null>(defaultDeliveryDateRange());

const workshopDict = ref<Array<{ label: string; value: string }>>([]);
loadDict('assembly_workshop').then((rows: any[]) => {
  workshopDict.value = rows.map((r) => ({ label: r.dictLabel, value: r.dictValue }));
});
const surfaceDict = ref<Array<{ label: string; value: string }>>([]);
loadDict('surface_type').then((rows) => {
  surfaceDict.value = rows.map((r) => ({ label: r.dictLabel, value: r.dictValue }));
});

async function load() {
  loading.value = true;
  try {
    const res = await getAssemblyList({
      ...query,
      deliveryFrom: deliveryRange.value?.[0],
      deliveryTo: deliveryRange.value?.[1],
    });
    list.value = res.list;
    total.value = res.total;
  } finally {
    loading.value = false;
  }
}
const { table, loadFromTop } = useTableViewport(load);
function reload() {
  query.page = 1;
  loadFromTop();
}
const { schedule: scheduleKeywordSearch, flush: runKeywordSearch } = useDebouncedSearch(reload);
function resetFilters() {
  Object.assign(query, {
    page: 1,
    keyword: '',
    workshop: undefined,
    onlyUnfinished: true,
    onlyOverdue: false,
  });
  deliveryRange.value = defaultDeliveryDateRange();
  runKeywordSearch();
}
load();
onActivated(load);

/* ===== 导出（预检 → 确认 → 下载，统一走 useExcelExport） ===== */
const { exporting, exportWithConfirm } = useExcelExport();
/** 导出参数与列表查询一致（不含分页），预检条数每次按当前筛选实查 */
function exportParams() {
  return {
    keyword: query.keyword,
    workshop: query.workshop,
    onlyUnfinished: query.onlyUnfinished,
    onlyOverdue: query.onlyOverdue,
    deliveryFrom: deliveryRange.value?.[0],
    deliveryTo: deliveryRange.value?.[1],
  };
}
function onExport() {
  return exportWithConfirm({
    name: '装配',
    getCount: async () => (await getAssemblyList({ ...exportParams(), page: 1, pageSize: 1 })).total,
    run: () => downloadAssemblyExport(exportParams()),
  });
}

/* ===== 装配批次子页面（原弹窗，2026-08-13 改版）；返回本页时 onActivated 自动刷新 ===== */
const router = useRouter();
function openBatches(row: AssemblyGroupRow) {
  router.push({ name: 'AssemblyBatches', query: { orderProductId: row.orderProductId } });
}

/* ===== 展示辅助 ===== */
/** 多值字典展示：数组逐个转中文标签后并列（无值显示 —） */
function dictLabels(opts: Array<{ label: string; value: string }>, vs: string[] | null | undefined): string {
  if (!vs?.length) return '—';
  return vs.map((v) => opts.find((o) => o.value === v)?.label ?? v).join('/');
}
function dateText(v: string | null): string {
  return v ? String(v).slice(0, 10) : '—';
}
function pendingClass(row: AssemblyGroupRow) {
  if (row.pendingQty < 0) return 'num-over';
  if (row.pendingQty === 0) return 'num-ok';
  return 'num-pending';
}
/** 产品级装配进度：未开始 / 装配中 / 已装完（超装配单独标注） */
function progressTag(row: AssemblyGroupRow): { label: string; type: string } {
  if (row.doneQty <= 0) return { label: '未开始', type: 'info' };
  if (row.pendingQty > 0) return { label: `装配中 ${row.doneQty}/${row.qtyPcs}`, type: 'warning' };
  if (row.pendingQty < 0) return { label: '已装完(超)', type: 'success' };
  return { label: '已装完', type: 'success' };
}
</script>

<script lang="ts">
export default { name: 'AssemblyList' };
</script>

<style scoped lang="scss">
.tip-bar {
  display: flex; align-items: center; gap: 6px;
  font-size: 12px; color: var(--el-text-color-secondary); margin-bottom: 10px;
  b { color: var(--el-text-color-primary); }
}
.pager { margin-top: 12px; }
.ml4 { margin-left: 4px; }
.num-ok { color: var(--el-color-success); font-weight: 600; }
.num-pending { color: var(--el-color-warning); font-weight: 600; }
.num-over { color: var(--el-color-danger); font-weight: 600; }
.num-overdue { color: var(--el-color-danger); font-weight: 600; }
</style>
