<template>
  <div class="page page--table-viewport">
    <el-card shadow="never" class="filter-card finished-stock-filter-card">
      <filter-more-toggle
        v-model="showQueryFilters" :count="appliedFilterCount" class="query-toggle"
        label="展开查询条件" expanded-label="收起查询条件" aria-controls="finished-stock-query"
      />
      <el-form
        v-show="showQueryFilters" id="finished-stock-query" label-position="top"
        class="finished-stock-query form-inline-mobile" aria-label="成品出入库查询" @submit.prevent="runKeywordSearch"
      >
        <div class="query-fields">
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
          <el-form-item label="组类型" class="query-group-type">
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
          <el-form-item label="业务类型" class="query-biz-type">
            <el-select v-model="query.bizType" clearable placeholder="全部" @change="runKeywordSearch">
              <el-option v-for="o in FINISHED_BIZ_TYPE_OPTIONS" :key="o.value" :label="o.label" :value="o.value" />
            </el-select>
          </el-form-item>
          <el-form-item label="状态" class="query-status">
            <el-select v-model="query.status" clearable placeholder="全部" @change="runKeywordSearch">
              <el-option v-for="o in FINISHED_DOC_STATUS" :key="o.value" :label="o.label" :value="o.value" />
            </el-select>
          </el-form-item>
        </div>
        <div class="query-tail">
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
        <div class="toolbar-settings">
          <el-tooltip :content="STOCK_OPERATION_TIP" :trigger="['hover', 'focus', 'click']" placement="top">
            <el-button size="small" type="warning" text circle :icon="QuestionFilled" aria-label="入库与单据操作说明" />
          </el-tooltip>
          <el-button size="small" :icon="SetUp" :loading="columnSettingsLoading" @click="openColumnSettings">显示列设置</el-button>
        </div>
      </div>

      <app-table
        ref="table"
        class="finished-stock-table"
        viewport
        :data="list"
        v-loading="loading"
        border
        stripe
        :serial="!hiddenColumns.has('serial')"
        :serial-width="48"
        :page="query.page"
        :page-size="query.pageSize"
        :row-key="lineKey"
      >
        <el-table-column v-if="!hiddenColumns.has('docDate')" :label="columnLabels.docDate" width="90" align="center">
          <template #default="{ row: { doc } }">{{ dateText(doc.docDate) }}</template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('bizType')" :label="columnLabels.bizType" width="82" align="center">
          <template #default="{ row: { doc } }">
            <el-tag size="small" :type="doc.bizType === FINISHED_BIZ_TYPE.SALE_OUTBOUND ? 'danger' : tagTypeOf(FINISHED_BIZ_TYPE_OPTIONS, doc.bizType)">
              {{ labelOf(FINISHED_BIZ_TYPE_OPTIONS, doc.bizType) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('docNo')" :label="columnLabels.docNo" width="128" show-overflow-tooltip>
          <template #default="{ row: { doc } }">
            {{ doc.docNo }}<audit-info mode="inline" :row="doc" />
          </template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('productionNo')" :label="columnLabels.productionNo" min-width="94" show-overflow-tooltip>
          <template #default="{ row: { item } }">{{ item?.productionNo || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('productName')" :label="columnLabels.productName" min-width="126" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row: { item } }">{{ item?.productName || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('groupType')" :label="columnLabels.groupType" width="64" show-overflow-tooltip>
          <template #default="{ row: { item } }">{{ groupTypeText(item) }}</template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('dimension')" :label="columnLabels.dimension" width="64" show-overflow-tooltip>
          <template #default="{ row: { item } }">{{ item?.dimensionText || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('surfaceType')" :label="columnLabels.surfaceType" min-width="74" show-overflow-tooltip>
          <template #default="{ row: { item } }">{{ surfaceLabel(item?.surfaceType) }}</template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('side')" :label="columnLabels.side" width="44">
          <template #default="{ row: { item } }">{{ item ? sideLabel(item.side) || '—' : '—' }}</template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('unit')" :label="columnLabels.unit" width="44">
          <template #default="{ row: { item } }">{{ item ? '支' : '—' }}</template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('quantity')" :label="columnLabels.quantity" width="68" show-overflow-tooltip>
          <template #default="{ row: { item } }">{{ item?.quantity ?? '—' }}</template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('direction')" :label="columnLabels.direction" width="54" align="center">
          <template #default="{ row: { doc } }">
            <el-tag size="small" :type="doc.direction === STOCK_DIRECTION_VALUE.IN ? 'success' : 'danger'">
              {{ doc.direction === STOCK_DIRECTION_VALUE.IN ? '入库' : '出库' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('itemNo')" :label="columnLabels.itemNo" min-width="76" show-overflow-tooltip>
          <template #default="{ row: { item } }">{{ sanitizeItemCode(item?.itemNo) || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('customer')" :label="customerColumnLabel" min-width="88" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row: { item } }">{{ item ? displayCustomer(item) || '—' : '—' }}</template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('status')" :label="columnLabels.status" width="66" align="center">
          <template #default="{ row: { doc } }">
            <el-tag size="small" :type="tagTypeOf(FINISHED_DOC_STATUS, doc.status)">
              {{ labelOf(FINISHED_DOC_STATUS, doc.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('workTeam')" :label="columnLabels.workTeam" min-width="64" show-overflow-tooltip>
          <template #default="{ row: { doc } }">{{ workshopLabel(doc.workTeam) }}</template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('creator')" :label="columnLabels.creator" width="68" align="center" show-overflow-tooltip>
          <template #default="{ row: { doc } }">
            <color-tag v-if="doc.creatorName" :seed="doc.creatorName">{{ doc.creatorName }}</color-tag>
            <span v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('itemCount')" :label="columnLabels.itemCount" width="82">
          <template #default="{ row: { doc } }">{{ doc.itemCount ?? 0 }}</template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('totalQty')" :label="columnLabels.totalQty" width="90" show-overflow-tooltip>
          <template #default="{ row: { doc } }">{{ doc.totalQty ?? 0 }}</template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('itemRemark')" :label="columnLabels.itemRemark" min-width="116" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row: { item } }">{{ item?.remark || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="!hiddenColumns.has('docRemark')" :label="columnLabels.docRemark" min-width="116" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row: { doc } }">{{ doc.remark || '—' }}</template>
        </el-table-column>
        <el-table-column label="单据操作" width="164" fixed="right">
          <template #default="{ row: { doc: row } }">
            <app-actions>
              <!-- 草稿的编辑、确认、作废和删除沿用制单人与出入库主管的归属规则 -->
              <el-button
                v-if="row.status === FINISHED_DOC_STATUS_VALUE.DRAFT"
                size="small" v-permission.disable="'finished-stock:update'" link type="primary" :icon="Edit"
                :disabled="actingId !== null || row.canModify === false" :title="row.canModify === false ? NOT_OWNER_TIP : undefined"
                @click="openEdit(row)"
              >编辑</el-button>
              <el-button
                v-if="row.status === FINISHED_DOC_STATUS_VALUE.DRAFT"
                size="small" v-permission.disable="'finished-stock:confirm'" link type="success" :icon="CircleCheck"
                :disabled="actingId !== null || row.canModify === false" :title="row.canModify === false ? NOT_OWNER_TIP : undefined"
                :loading="actingId === row.id" @click="onConfirm(row)"
              >确认</el-button>
              <el-button
                v-if="row.status === FINISHED_DOC_STATUS_VALUE.DRAFT"
                size="small" v-permission.disable="'finished-stock:cancel'" link type="warning" :icon="CircleClose"
                :disabled="actingId !== null || row.canModify === false" :title="row.canModify === false ? NOT_OWNER_TIP : undefined"
                :loading="actingId === row.id" @click="onCancel(row)"
              >作废</el-button>
              <el-button
                v-if="row.status === FINISHED_DOC_STATUS_VALUE.DRAFT || row.status === FINISHED_DOC_STATUS_VALUE.CANCELLED"
                size="small" v-permission.disable="'finished-stock:delete'" link type="danger" :icon="Delete"
                :disabled="actingId !== null || row.canModify === false" :title="row.canModify === false ? DELETE_OWNER_TIP : undefined"
                :loading="actingId === row.id" @click="onDeleteDoc(row)"
              >删除</el-button>
              <el-button
                v-if="canReverse(row)"
                size="small" v-permission.disable="'finished-stock:reverse'" link type="warning" :icon="RefreshLeft"
                :disabled="actingId !== null"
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
    <el-dialog
      v-model="columnSettingsOpen" title="显示列设置" class="finished-column-settings-dialog"
      width="min(560px, 94vw)" align-center destroy-on-close append-to-body
      :close-on-press-escape="!columnSettingsSaving" :show-close="!columnSettingsSaving"
    >
      <template #header="{ titleId, titleClass }">
        <div class="column-settings-heading">
          <el-icon class="column-settings-icon" aria-hidden="true"><SetUp /></el-icon>
          <h2 :id="titleId" :class="titleClass">显示列设置</h2>
        </div>
      </template>
      <el-transfer
        v-model="draftVisibleColumns" v-loading="columnSettingsSaving" class="finished-column-transfer" :data="columnOptions"
        :titles="['隐藏列', '显示列']" :button-texts="['移除', '添加']"
        :format="{ noChecked: '${total} 列', hasChecked: '${checked}/${total} 列' }"
        target-order="original" filterable filter-placeholder="搜索字段"
      />
      <p class="column-settings-hint">
        <el-icon aria-hidden="true"><InfoFilled /></el-icon>
        <span>设置随账号同步，Excel 导出字段不受此处设置控制。</span>
      </p>
      <template #footer>
        <div class="column-settings-actions">
          <el-button size="small" link type="primary" :icon="RefreshLeft" :disabled="columnSettingsSaving" @click="draftVisibleColumns = [...defaultVisibleColumns]">恢复默认</el-button>
          <div class="column-settings-submit">
            <el-button size="small" :disabled="columnSettingsSaving" @click="columnSettingsOpen = false">取消</el-button>
            <el-button size="small" type="primary" :icon="Check" :loading="columnSettingsSaving" @click="saveColumnSettings">保存</el-button>
          </div>
        </div>
      </template>
    </el-dialog>
    <FinishedDocConfirmDialog
      v-if="docToConfirm" :doc="docToConfirm" @confirmed="onConfirmed" @closed="closeConfirmation"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onActivated, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Search, Edit, Delete, CircleCheck, CircleClose, RefreshLeft, Download, Upload, Printer, Document, ArrowDown, QuestionFilled, SetUp, InfoFilled, Check } from '@element-plus/icons-vue';
import {
  getFinishedDocList,
  getFinishedDocLines,
  getFinishedStockColumnPreferences,
  saveFinishedStockColumnPreferences,
  downloadFinishedDocExport,
  cancelFinishedDoc,
  deleteFinishedDoc,
  reverseFinishedDoc,
  previewFinishedReversal,
  type FinishedDocRow,
  type FinishedDocLine,
  type FinishedItemRow,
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
import FilterMoreToggle from '@/components/FilterMoreToggle.vue';
import {
  FINISHED_STOCK_COLUMN_KEYS as columnKeys,
  FINISHED_STOCK_COLUMN_LABELS as columnLabels,
  sanitizeItemCode,
  type FinishedStockColumnKey,
} from '@hb-oms/shared';
import { useCustomerDisplay } from '@/composables/useCustomerDisplay';
import { useDefaultDateRange } from '@/composables/useDefaultDateRange';
import { loadDict } from '@/composables/useDict';
import { useDebouncedSearch } from '@/composables/useDebouncedSearch';
import { useResponsive } from '@/composables/useResponsive';
import { useTableViewport } from '@/composables/useTableViewport';
import { useExcelExport } from '@/composables/useExcelExport';
import { businessToday, formatBusinessDate } from '@/utils/date';
import { newCreateRequestId } from '@/utils/idempotency';
import { useUserStore } from '@/stores/user';
import FinishedDocConfirmDialog from './FinishedDocConfirmDialog.vue';
import { useFinishedStockFreeze } from './useFinishedStockFreeze';

const { notice, ensureWritable } = useFinishedStockFreeze();
const { isMobile, isDesktop } = useResponsive();
const { customerNameHidden, displayCustomer } = useCustomerDisplay();
const STOCK_OPERATION_TIP = '入库受装配闸门约束：可入库量 = 已完成装配 − 已入库；已确认单据只能红字冲销，不能修改。';

const defaultHiddenColumns: FinishedStockColumnKey[] = ['docNo', 'itemCount'];
const defaultVisibleColumns = columnKeys.filter((key) => !defaultHiddenColumns.includes(key));
const customerColumnLabel = computed(() => customerNameHidden.value ? '客户代码' : columnLabels.customer);
const columnOptions = computed(() => columnKeys.map((key) => ({
  key,
  label: key === 'customer' ? customerColumnLabel.value : columnLabels[key],
})));

const columnPreferenceKey = `hb_oms_finished_stock_hidden_columns_${useUserStore().userInfo?.id}`;
const columnSettingsOpen = ref(false);
const columnSettingsLoading = ref(false);
const columnSettingsSaving = ref(false);
const hiddenColumns = ref(new Set(defaultHiddenColumns));
const draftVisibleColumns = ref<FinishedStockColumnKey[]>([]);

function readLegacyHiddenColumns() {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(columnPreferenceKey) ?? 'null');
    if (Array.isArray(saved)) {
      const hidden = columnKeys.filter((key) => saved.includes(key));
      if (!saved.length || hidden.length) return hidden;
    }
  } catch {
    // 旧设置无法读取时，只使用账号设置或页面默认列。
  }
  return null;
}

async function refreshColumnSettings() {
  if (columnSettingsLoading.value || columnSettingsSaving.value) return false;
  columnSettingsLoading.value = true;
  try {
    let { hiddenColumns: saved } = await getFinishedStockColumnPreferences();
    if (saved === null) {
      const legacy = readLegacyHiddenColumns();
      if (legacy !== null) {
        const migrated = await saveFinishedStockColumnPreferences(legacy, true);
        saved = migrated.hiddenColumns;
      }
    }
    hiddenColumns.value = new Set(saved ?? defaultHiddenColumns);
    return true;
  } catch {
    // 请求层提示错误，保留当前展示。
    return false;
  } finally {
    columnSettingsLoading.value = false;
  }
}

async function openColumnSettings() {
  if (!await refreshColumnSettings()) return;
  draftVisibleColumns.value = columnKeys.filter((key) => !hiddenColumns.value.has(key));
  columnSettingsOpen.value = true;
}

async function saveColumnSettings() {
  if (columnSettingsSaving.value) return;
  columnSettingsSaving.value = true;
  const visible = new Set(draftVisibleColumns.value);
  const hidden = columnKeys.filter((key) => !visible.has(key));
  try {
    const result = await saveFinishedStockColumnPreferences(hidden);
    hiddenColumns.value = new Set(result.hiddenColumns ?? defaultHiddenColumns);
    columnSettingsOpen.value = false;
  } catch {
    // 请求层提示错误，保留弹窗和本次选择以便重试。
  } finally {
    columnSettingsSaving.value = false;
  }
}

const queryExpansion = ref<boolean>();
const showQueryFilters = computed({
  get: () => queryExpansion.value ?? isDesktop.value,
  set: (expanded: boolean) => { queryExpansion.value = expanded; },
});

function groupTypeText(item: FinishedItemRow | null): string {
  return item ? productGroupTypeLabel(item.groupTypes, item.railSection) || '—' : '—';
}

/** 车间字典（assembly_workshop）；历史 workTeam 是自由文本班组名，查不到就回落原值 */
/** 不是自己制的草稿：只有制单人与出入库主管角色能编辑 / 确认 / 作废 */
const NOT_OWNER_TIP = '只有制单人或主管角色（如计划经理）可以编辑、确认、作废这张草稿';
const DELETE_OWNER_TIP = '只有制单人或主管角色（如计划经理）可以删除这张单据';
const workshopDict = ref<Array<{ label: string; value: string }>>([]);
loadDict('assembly_workshop').then((rows: any[]) => {
  workshopDict.value = rows.map((r) => ({ label: r.dictLabel, value: r.dictValue }));
});
function workshopLabel(v: string | null): string {
  if (!v) return '—';
  return workshopDict.value.find((o) => o.value === v)?.label ?? v;
}

/**
 * 表面处理字典（surface_type）：明细行显示中文，`electrophoresis` 这类英文码等于没显示。
 * 取不到标签时回原值——字典项被停用后至少还认得出原始码（同导出侧口径）。
 */
const surfaceDict = ref<Array<{ label: string; value: string }>>([]);
loadDict('surface_type').then((rows: any[]) => {
  surfaceDict.value = rows.map((r) => ({ label: r.dictLabel, value: r.dictValue }));
});
function surfaceLabel(v: string | null | undefined): string {
  if (!v) return '—';
  return surfaceDict.value.find((o) => o.value === v)?.label ?? v;
}

const { defaultRecentDateRange } = useDefaultDateRange();

const router = useRouter();
const loading = ref(false);
const list = ref<FinishedDocLine[]>([]);
const total = ref(0);
const appliedFilterCount = ref(0);
const actingId = ref<number | null>(null);
const docToConfirm = ref<FinishedDocRow | null>(null);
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
  const filters = queryFilters();
  loading.value = true;
  try {
    const res = await getFinishedDocLines({
      ...filters,
      page: query.page,
      pageSize: query.pageSize,
    });
    if (requestId !== listRequest) return;
    list.value = res.list;
    total.value = res.total;
    // 按列表当前结果计数，日期起止合为一个筛选条件。
    const { dateFrom, dateTo, ...fields } = filters;
    appliedFilterCount.value = Object.values(fields).filter((value) => value !== undefined && String(value).trim()).length
      + Number(Boolean(dateFrom || dateTo));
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
onActivated(() => {
  void load();
  void refreshColumnSettings();
});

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
    if (await ensureWritable()) docToConfirm.value = row;
  } finally {
    if (!docToConfirm.value) actingId.value = null;
  }
}

function closeConfirmation() {
  docToConfirm.value = null;
  actingId.value = null;
}

function onConfirmed(result: FinishSyncResult) {
  ElMessage.success('已确认');
  notifyOrderSync(result);
  void load();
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

async function onDeleteDoc(row: FinishedDocRow) {
  if (actingId.value !== null) return;
  actingId.value = row.id;
  const docKind = row.status === FINISHED_DOC_STATUS_VALUE.DRAFT ? '草稿单据' : '作废单据';
  try {
    const confirmed = await ElMessageBox.confirm(
      `确定永久删除${docKind}「${row.docNo}」及其全部明细吗？`, `删除${docKind}`,
      { type: 'warning', confirmButtonText: '删除', confirmButtonClass: 'el-button--danger' },
    ).catch(() => false);
    if (!confirmed) return;
    await deleteFinishedDoc(row.id);
    ElMessage.success(`${docKind}已删除`);
    await load();
    const lastPage = Math.max(1, Math.ceil(total.value / query.pageSize));
    if (query.page > lastPage) {
      query.page = lastPage;
      await loadFromTop();
    }
  } catch {
    // 请求层提示错误，保留当前查询条件。
  } finally {
    actingId.value = null;
  }
}

async function onReverse(row: FinishedDocRow) {
  if (actingId.value !== null) return;
  actingId.value = row.id;
  try {
    if (!await ensureWritable()) return;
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

function lineKey({ doc, item }: FinishedDocLine): string {
  return item ? `item-${item.id}` : `doc-${doc.id}`;
}
</script>

<script lang="ts">
export default { name: 'FinishedStockList' };
</script>

<style scoped lang="scss">
.finished-stock-filter-card :deep(.el-card__body) { padding-block: var(--hb-space-sm); }
.query-toggle { margin: 0; }

.finished-stock-query,
.query-fields,
.query-tail {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--hb-space-sm) var(--hb-space-md);
}

.finished-stock-query {
  margin-block: var(--hb-space-sm) var(--hb-space-xs);

  :deep(.el-form-item) {
    flex: 1 1 var(--query-basis);
    max-width: var(--query-max);
    min-width: 0;
    margin: 0;
    flex-direction: column;
    align-items: stretch;
  }

  :deep(.el-form-item__label) { height: auto; margin-bottom: 4px; padding: 0; line-height: 1.25; }
  :deep(.el-form-item__content) { width: 100%; }
  :deep(.el-input-number) { width: 100%; }
  :deep(.el-range-editor) { flex: 1; min-width: 0; }
}

.query-fields {
  flex: 1 1 600px;
  min-width: 0;
  max-width: 720px;
}

.query-tail {
  flex: 1 1 498px;
  min-width: 0;
  max-width: 620px;
}

.query-production-no { --query-basis: 98px; --query-max: 128px; }
.query-product-name { --query-basis: 120px; --query-max: 168px; }
.query-group-type { --query-basis: 78px; --query-max: 100px; }
.query-dimension { --query-basis: 90px; --query-max: 106px; }
.query-biz-type { --query-basis: 85px; --query-max: 108px; }
.query-status { --query-basis: 69px; --query-max: 88px; }
.query-date { --query-basis: 200px; --query-max: 240px; }
.query-keyword { --query-basis: 148px; --query-max: 208px; }

.query-actions {
  display: flex;
  flex: none;
  gap: var(--hb-space-sm);
  margin-inline-start: auto;

  :deep(.el-button) { height: var(--el-component-size-small); margin: 0; }
}

@media (max-width: 480px) {
  .query-fields,
  .query-tail {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .query-tail { grid-template-columns: minmax(0, 1fr) auto; }
  .query-date { grid-column: 1 / -1; }
  .finished-stock-query :deep(.el-form-item) { max-width: none; }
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
}
.toolbar-settings {
  display: flex; align-items: center; gap: var(--hb-space-xs); margin-inline-start: auto;
  :deep(.el-button + .el-button) { margin-inline-start: 0; }
}
.finished-stock-table :deep(th.el-table__cell .cell) { padding-inline: 6px; }

:global(.finished-column-settings-dialog) {
  --el-dialog-border-radius: 12px;
  --el-dialog-padding-primary: 0;
  display: flex;
  flex-direction: column;
  max-height: calc(100dvh - 2 * var(--hb-dialog-edge));
  overflow: hidden;
}

:global(.finished-column-settings-dialog > .el-dialog__header) {
  flex: none;
  margin: 0;
  padding: 14px 52px 12px 18px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

:global(.finished-column-settings-dialog > .el-dialog__body) {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 14px 18px;
}

:global(.finished-column-settings-dialog > .el-dialog__footer) {
  flex: none;
  padding: 10px 18px;
  border-top: 1px solid var(--el-border-color-lighter);
  background: var(--el-fill-color-extra-light);
}

.column-settings-heading {
  display: flex;
  align-items: center;
  gap: var(--hb-space-sm);
  padding-inline-end: 24px;

  h2 { font-size: var(--hb-font-size-medium); font-weight: 650; line-height: 1.4; }
}
.column-settings-icon {
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary-dark-2);
  font-size: 18px;
}
.finished-column-transfer {
  --el-transfer-panel-width: auto;
  --el-transfer-panel-body-height: clamp(168px, 34dvh, 234px);
  --el-transfer-panel-header-height: 36px;
  --el-transfer-panel-header-bg-color: var(--el-fill-color-extra-light);
  --el-transfer-border-radius: 7px;
  --el-transfer-filter-height: 28px;
  --el-transfer-item-height: 27px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  gap: var(--hb-space-sm);
  align-items: center;

  :deep(.el-transfer-panel__header) { padding-inline-start: 10px; }
  :deep(.el-transfer-panel__header .el-checkbox__label) { font-size: var(--hb-font-size-base); font-weight: 600; }
  :deep(.el-transfer-panel__header-count) { margin-inline-end: 10px; font-weight: 400; font-variant-numeric: tabular-nums; }
  :deep(.el-transfer-panel__filter) { padding: 7px 9px; }
  :deep(.el-transfer-panel__list.is-filterable) { height: calc(100% - var(--el-transfer-filter-height) - 14px); }
  :deep(.el-transfer-panel__item.el-checkbox) { margin-inline-end: 8px; padding-inline-start: 10px; }
  :deep(.el-transfer-panel__item .el-checkbox__input) { top: 50%; transform: translateY(-50%); }

  :deep(.el-transfer__buttons) { display: grid; gap: var(--hb-space-xs); padding: 0; }
  :deep(.el-transfer__button) {
    --el-button-text-color: var(--el-color-primary-dark-2);
    --el-button-bg-color: var(--el-color-primary-light-9);
    --el-button-border-color: var(--el-color-primary-light-7);
    --el-button-hover-text-color: var(--el-color-primary-dark-2);
    --el-button-hover-bg-color: var(--el-color-primary-light-8);
    --el-button-hover-border-color: var(--el-color-primary-light-5);
    --el-button-disabled-bg-color: var(--el-fill-color-light);
    --el-button-disabled-border-color: var(--el-border-color-lighter);
    --el-button-disabled-text-color: var(--el-text-color-secondary);
    min-width: 62px;
    height: var(--el-component-size-small);
    margin: 0;
    padding-inline: 8px;
  }
  :deep(.el-transfer__button span), :deep(.el-transfer__button .el-icon) { font-size: var(--hb-font-size-small); }
}
.column-settings-hint {
  display: flex;
  align-items: baseline;
  gap: 5px;
  margin-top: var(--hb-space-sm);
  color: var(--el-text-color-regular);
  font-size: var(--hb-font-size-small);
  line-height: 1.5;

  .el-icon { flex: none; }
}
.column-settings-actions {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--hb-space-sm);
}
.column-settings-submit { display: flex; flex-wrap: wrap; gap: var(--hb-space-sm); }
.column-settings-submit :deep(.el-button + .el-button) { margin-inline-start: 0; }
@media (max-width: 560px) {
  .finished-column-transfer {
    --el-transfer-panel-body-height: clamp(148px, 36dvh, 202px);
    grid-template-columns: repeat(2, minmax(0, 1fr));

    :deep(.el-transfer-panel__header) { padding-inline-start: 8px; }
    :deep(.el-transfer-panel__header-count) { margin-inline: 4px 7px; }
    :deep(.el-transfer-panel__filter) { padding-inline: 6px; }
    :deep(.el-transfer-panel__item.el-checkbox) { margin-inline-end: 4px; padding-inline-start: 8px; }
    :deep(.el-transfer__buttons) { grid-area: 2 / 1 / auto / -1; display: flex; justify-content: center; }
  }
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
