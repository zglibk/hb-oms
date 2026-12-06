<template>
  <div class="page stocktake-register-page">
    <el-card shadow="never" class="filter-card">
      <header class="register-heading">
        <el-button size="small" :icon="Back" @click="goBack">{{ fromTaskId ? '返回盘点单' : '返回库存盘点' }}</el-button>
        <h1>{{ title }}</h1>
      </header>
      <el-form inline class="filter-bar register-main-filters" size="small" @submit.prevent="search">
        <el-form-item v-for="field in mainTextFields" :key="field.key" :label="field.label"
          :class="{ 'register-wide-filter': field.key === 'keyword' }">
          <el-input v-model="draft[field.key]" maxlength="128" :placeholder="field.placeholder"
            :title="field.key === 'keyword' ? STOCKTAKE_KEYWORD_HINT : undefined"
            @paste="field.key === 'keyword' && pasteStocktakeKeywords($event)" />
        </el-form-item>
        <el-form-item class="register-wide-filter filter-actions">
          <el-button type="primary" :icon="Search" native-type="submit">查询</el-button>
          <el-button :icon="RefreshLeft" @click="reset">重置</el-button>
          <FilterMoreToggle v-model="showMore" :count="moreCount" />
        </el-form-item>
      </el-form>
      <Transition name="filter-more-fade">
        <el-form v-show="showMore" inline class="filter-bar filter-more" size="small" @submit.prevent="search">
          <el-form-item label="来源线索">
            <el-input v-model="draft.sourceClue" maxlength="128"
              placeholder="输入来源线索" @keyup.enter="search" />
          </el-form-item>
          <el-form-item label="边别">
            <el-select v-model="draft.side" clearable placeholder="全部">
              <el-option v-for="option in SIDE_OPTIONS" :key="option.value" :label="option.label" :value="option.value" />
              <el-option label="未标注" value="none" />
            </el-select>
          </el-form-item>
          <el-form-item label="规格(mm)">
            <el-input-number v-model="draft.dimensionMm" :controls="false"
              :min="1" :max="Number.MAX_SAFE_INTEGER" :precision="0" placeholder="输入毫米数" @keyup.enter="search" />
          </el-form-item>
          <el-form-item label="库存调整日期" class="register-wide-filter">
            <el-date-picker v-model="adjustedRange" type="daterange"
              value-format="YYYY-MM-DD" start-placeholder="开始日期" end-placeholder="结束日期" />
          </el-form-item>
          <el-form-item v-if="!isPending" label="建档日期" class="register-wide-filter">
            <el-date-picker v-model="createdRange" type="daterange"
              value-format="YYYY-MM-DD" start-placeholder="开始日期" end-placeholder="结束日期" />
          </el-form-item>
          <el-form-item v-if="!isPending" label="结存">
            <el-select v-model="draft.balance" clearable placeholder="全部">
              <el-option label="有结存" value="positive" />
              <el-option label="零结存" value="zero" />
            </el-select>
          </el-form-item>
        </el-form>
      </Transition>
    </el-card>

    <el-card shadow="never">
      <el-alert v-if="loadFailed" type="error" :closable="false" show-icon class="register-error">
        <template #title>未能加载成品记录</template>
        <el-button size="small" link type="primary" :icon="Refresh" @click="load">重新加载</el-button>
      </el-alert>
      <AppTable :data="rows" v-loading="loading" row-key="id" border :serial-width="46"
        :page="query.page" :page-size="query.pageSize" :empty-text="isPending ? '暂无待归属记录' : '暂无无订单成品记录'">
        <el-table-column prop="docNo" label="来源盘点单" width="125" show-overflow-tooltip />
        <el-table-column prop="source.itemNo" label="产品代码" width="140" class-name="col-left" show-overflow-tooltip />
        <el-table-column prop="source.productName" label="产品名称" min-width="150" class-name="col-left" show-overflow-tooltip />
        <el-table-column prop="source.batchNo" label="批次" min-width="100" class-name="col-left" show-overflow-tooltip />
        <el-table-column label="边别" width="52">
          <template #default="{ row }">{{ sideLabel(row.source.side) || '—' }}</template>
        </el-table-column>
        <el-table-column :label="dimensionLabel" width="96" show-overflow-tooltip>
          <template #header><AppDimensionToggle :label="dimensionLabel" @toggle="toggleDimensionUnit" /></template>
          <template #default="{ row }">{{ dimensionText(row.source.dimensionMm || null) }}</template>
        </el-table-column>
        <el-table-column prop="qty" :label="isPending ? '盘盈（支）' : '纳入（支）'" width="90" show-overflow-tooltip />
        <el-table-column v-if="!isPending" prop="balanceQty" label="结存（支）" width="90" show-overflow-tooltip />
        <el-table-column prop="source.source" label="来源线索" min-width="120" class-name="col-left" show-overflow-tooltip />
        <el-table-column prop="reason" label="差异原因" min-width="120" class-name="col-left" show-overflow-tooltip />
        <el-table-column label="库存调整时间" width="154">
          <template #default="{ row }">{{ clock(row.postedAt) }}</template>
        </el-table-column>
        <el-table-column v-if="!isPending" label="建档时间" width="154">
          <template #default="{ row }">{{ clock(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column label="操作" :width="canAssociate ? 144 : 78" :fixed="isMobile ? false : 'right'"
          class-name="register-actions" label-class-name="register-actions">
          <template #default="{ row }">
            <el-button size="small" link type="primary" :icon="Document" @click="openSource(row.taskId)">来源</el-button>
            <el-button v-if="canAssociate" size="small" link type="primary" :icon="Link"
              :disabled="!isPending && (row.balanceQty ?? 0) <= 0" @click="associate(row)">关联录入</el-button>
          </template>
        </el-table-column>
      </AppTable>
      <AppPagination v-model:page="query.page" v-model:size="query.pageSize" :total="total" @change="applyQuery" />
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Back, Document, Link, Refresh, RefreshLeft, Search } from '@element-plus/icons-vue';
import { SIDE_OPTIONS, sideLabel } from '@hb-oms/shared';
import { listStocktakeRegister, type StocktakeRegisterFilters, type StocktakeRegisterKind, type StocktakeRegisterRow } from '@/api/stocktake';
import AppDimensionToggle from '@/components/AppDimensionToggle.vue';
import AppPagination from '@/components/AppPagination.vue';
import AppTable from '@/components/AppTable.vue';
import FilterMoreToggle from '@/components/FilterMoreToggle.vue';
import { useDimensionView } from '@/composables/useDimensionView';
import { useResponsive } from '@/composables/useResponsive';
import { useUserStore } from '@/stores/user';
import { clock, pasteStocktakeKeywords, STOCKTAKE_KEYWORD_HINT, stocktakeRegisterRoute, type StocktakeShortcut } from './stocktake-view';

const props = defineProps<{ kind: StocktakeRegisterKind }>();
const route = useRoute();
const router = useRouter();
const userStore = useUserStore();
const { isMobile } = useResponsive();
const { colLabel: dimensionLabel, text: dimensionText, toggle: toggleDimensionUnit } = useDimensionView();
const isPending = computed(() => props.kind === 'pending');
const title = computed(() => isPending.value ? '待归属成品' : '无订单成品库存');
const fromTaskId = computed(() => positiveNumber(route.query.fromTask, 0));
const canAssociate = computed(() => !!fromTaskId.value && userStore.hasPermission('stocktake:count'));
const mainTextFields = [
  { key: 'itemNo', label: '产品代码', placeholder: '输入代码' },
  { key: 'productName', label: '产品名称', placeholder: '输入名称' },
  { key: 'batchNo', label: '批次', placeholder: '输入批次' },
  { key: 'docNo', label: '来源盘点单', placeholder: '输入单号' },
  { key: 'keyword', label: '关键词', placeholder: '跨字段模糊搜索' },
] as const;
const textKeys = [...mainTextFields.map(({ key }) => key), 'sourceClue'] as const;
const draft = reactive<StocktakeRegisterFilters>({});
const adjustedRange = ref<[string, string] | null>(null);
const createdRange = ref<[string, string] | null>(null);
const activeFilters = ref<StocktakeRegisterFilters>({});
const showMore = ref(false);
const moreCount = computed(() => {
  const { sourceClue, side, dimensionMm, adjustedFrom, createdFrom, balance } = activeFilters.value;
  return [sourceClue, side, dimensionMm, adjustedFrom, createdFrom, balance].filter(Boolean).length;
});
const query = reactive({ page: 1, pageSize: 10 });
const rows = ref<StocktakeRegisterRow[]>([]);
const total = ref(0);
const loading = ref(false);
const loadFailed = ref(false);
let currentLoad = 0;

function positiveNumber(value: unknown, fallback: number) {
  if (typeof value !== 'string') return fallback;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function readRange(from: unknown, to: unknown): [string, string] | null {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  return typeof from === 'string' && typeof to === 'string' && day.test(from) && day.test(to) && from <= to
    ? [from, to] : null;
}

function collectFilters(): StocktakeRegisterFilters {
  const filters: StocktakeRegisterFilters = {
    side: draft.side || undefined,
    dimensionMm: draft.dimensionMm || undefined,
    adjustedFrom: adjustedRange.value?.[0],
    adjustedTo: adjustedRange.value?.[1],
  };
  for (const key of textKeys) filters[key] = draft[key]?.trim() || undefined;
  if (!isPending.value) {
    filters.createdFrom = createdRange.value?.[0];
    filters.createdTo = createdRange.value?.[1];
    filters.balance = draft.balance || undefined;
  }
  return filters;
}

watch([() => props.kind, () => route.fullPath], () => {
  if (route.name !== stocktakeRegisterRoute(props.kind)) return;
  for (const key of textKeys) {
    const value = route.query[key];
    draft[key] = typeof value === 'string' ? value.trim().slice(0, 128) : undefined;
  }
  const { side, balance, dimensionMm, adjustedFrom, adjustedTo, createdFrom, createdTo } = route.query;
  draft.side = typeof side === 'string' && (side === 'none' || SIDE_OPTIONS.some(({ value }) => value === side))
    ? side : undefined;
  draft.dimensionMm = positiveNumber(dimensionMm, 0) || undefined;
  draft.balance = !isPending.value && (balance === 'positive' || balance === 'zero') ? balance : undefined;
  adjustedRange.value = readRange(adjustedFrom, adjustedTo);
  createdRange.value = isPending.value ? null : readRange(createdFrom, createdTo);
  activeFilters.value = collectFilters();
  query.page = positiveNumber(route.query.page, 1);
  query.pageSize = Math.min(100, positiveNumber(route.query.pageSize, 10));
  void load();
}, { immediate: true });

async function load() {
  const request = ++currentLoad;
  loading.value = true;
  loadFailed.value = false;
  try {
    const result = await listStocktakeRegister(props.kind, { ...activeFilters.value, ...query });
    if (request !== currentLoad) return;
    rows.value = result.list;
    total.value = result.total;
    const lastPage = Math.max(1, Math.ceil(result.total / query.pageSize));
    if (query.page > lastPage) {
      query.page = lastPage;
      await applyQuery();
    }
  } catch {
    if (request !== currentLoad) return;
    rows.value = [];
    total.value = 0;
    loadFailed.value = true;
  } finally {
    if (request === currentLoad) loading.value = false;
  }
}

function applyQuery() {
  const location = {
    name: stocktakeRegisterRoute(props.kind),
    query: {
      fromTask: fromTaskId.value || undefined,
      ...activeFilters.value,
      page: query.page > 1 ? query.page : undefined,
      pageSize: query.pageSize === 10 ? undefined : query.pageSize,
    },
  };
  return router.resolve(location).fullPath === route.fullPath ? load() : router.replace(location);
}

function search() {
  activeFilters.value = collectFilters();
  query.page = 1;
  return applyQuery();
}

function reset() {
  for (const key of textKeys) draft[key] = undefined;
  draft.side = undefined;
  draft.dimensionMm = undefined;
  draft.balance = undefined;
  adjustedRange.value = null;
  createdRange.value = null;
  return search();
}

function openSource(id: number) {
  return router.push({ name: 'StocktakeDetail', query: { id }, state: { stocktakeShortcut: null } });
}

function goBack() {
  return fromTaskId.value ? openSource(fromTaskId.value) : router.push({
    path: '/stocktake', query: { tab: route.query.tab === 'shutdown' ? 'shutdown' : undefined },
  });
}

function associate(row: StocktakeRegisterRow) {
  if (!canAssociate.value) return;
  const shortcut: StocktakeShortcut = { action: 'associate', state: 'count', kind: props.kind, recordId: row.id };
  return router.push({ name: 'StocktakeDetail', query: { id: fromTaskId.value }, state: { stocktakeShortcut: shortcut } });
}
</script>

<style scoped>
.register-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; margin-bottom: 14px; }
.register-heading h1 { margin: 0; font-size: var(--hb-font-size-large); font-weight: 600; }
.stocktake-register-page .filter-card { container: stocktake-filters / inline-size; }
.stocktake-register-page .filter-bar {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 12px;
}
.stocktake-register-page .filter-bar :deep(.el-form-item) {
  min-width: 0;
  margin: 0;
}
.stocktake-register-page .filter-bar :deep(.el-form-item__content) {
  flex: 1 1 0;
  min-width: 0;
}
.stocktake-register-page .filter-bar :deep(.el-form-item__content > :is(.el-date-editor, .el-input-number)) {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
}
.stocktake-register-page .filter-bar :deep(.el-input-number .el-input__inner) { text-align: left; }
.stocktake-register-page .filter-bar :deep(.filter-actions .el-form-item__content) { flex-wrap: nowrap; }
.stocktake-register-page .filter-bar :deep(.filter-actions .el-button) { min-height: var(--hb-control-size-small); }
.stocktake-register-page .filter-more { margin-top: 12px; }
.register-wide-filter { grid-column: span 2; }
.register-error { margin-bottom: 12px; }
.stocktake-register-page :deep(.register-actions.el-table-fixed-column--right) { border-left: var(--el-table-border); }
.stocktake-register-page :deep(.register-actions .el-button + .el-button) { margin-left: 6px; }

@container stocktake-filters (width < 720px) {
  .stocktake-register-page .filter-bar :deep(.el-form-item) { display: block; }
  .stocktake-register-page .filter-bar :deep(.el-form-item__label) {
    display: block;
    height: auto;
    padding: 0 0 4px;
    line-height: 1.4;
  }
}

@container stocktake-filters (min-width: 720px) {
  .stocktake-register-page .filter-bar {
    --register-label-width: 64px;
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .stocktake-register-page .filter-more { --register-label-width: 88px; }
  .stocktake-register-page .filter-bar :deep(.el-form-item__label) {
    width: var(--register-label-width);
    justify-content: flex-start;
  }
  .register-main-filters > :nth-child(4) { --register-label-width: 76px; }
  .register-wide-filter { grid-column: auto; }
}

@container stocktake-filters (720px <= width < 900px) {
  .stocktake-register-page .filter-more { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@container stocktake-filters (min-width: 1000px) {
  .stocktake-register-page .register-main-filters {
    grid-template-columns: repeat(4, minmax(0, 1fr)) minmax(0, 1.2fr) max-content;
  }
}

@container stocktake-filters (min-width: 1240px) {
  .stocktake-register-page .filter-bar {
    --register-label-width: 64px;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 0.9fr)
      minmax(0, 1.65fr) minmax(0, 1.5fr) minmax(204px, max-content);
  }
  .stocktake-register-page .filter-bar > :nth-child(4) { --register-label-width: 88px; }
  .stocktake-register-page .filter-more > :nth-child(6) { --register-label-width: 44px; }
}
</style>
