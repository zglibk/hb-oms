<template>
  <el-tooltip :content="unavailableReason" :disabled="!unavailableReason" :trigger="['hover', 'focus']" placement="top">
    <span class="difference-download" :tabindex="unavailableReason ? 0 : undefined">
      <el-button :icon="Download" :link="inMenu" :size="inMenu ? 'small' : undefined"
        :disabled="disabled || checking || exporting || (inMenu && !open) || !!unavailableReason" @click="download">下载{{ report.title }}</el-button>
    </span>
  </el-tooltip>
</template>

<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue';
import { Download } from '@element-plus/icons-vue';
import { STOCKTAKE_DIFFERENCE_REPORTS, type StocktakeDifferenceLayout } from '@hb-oms/shared';
import { exportStocktake, stocktakeExportCount, type StocktakeTask } from '@/api/stocktake';
import { useExcelExport } from '@/composables/useExcelExport';

const props = defineProps<{
  id: number; state: StocktakeTask['state']; layout: StocktakeDifferenceLayout;
  total?: number; inMenu?: boolean; open?: boolean; disabled?: boolean;
}>();
const report = computed(() => STOCKTAKE_DIFFERENCE_REPORTS[props.layout]);
const matchesStage = computed(() => props.state === report.value.state);
const emptyMessage = computed(() => report.value.state === 'posted' ? '本单无盘盈盘亏' : '本单无待核对差异');
const { exporting, exportWithConfirm } = useExcelExport();
const menuCount = ref<number>();
const checking = ref(false);
const available = computed(() => props.total ?? menuCount.value);
const unavailableReason = computed(() => {
  if (props.state === 'cancelled') return '盘点单已取消';
  if (matchesStage.value) return available.value === 0 ? emptyMessage.value : '';
  if (report.value.state === 'posted') return '确认库存调整后，有盘盈或盘亏时可下载';
  if (props.state === 'posted') return '盘点已完成，请查看盘盈盘亏清单';
  return '提交初盘后，有待核对差异时可下载';
});

// 详情直接使用页面数据；列表只在打开当前行的「更多」时取数。
watchEffect((onCleanup) => {
  menuCount.value = undefined;
  checking.value = false;
  if (!matchesStage.value || !props.open || props.total !== undefined) return;
  let active = true;
  onCleanup(() => { active = false; });
  checking.value = true;
  stocktakeExportCount(props.id, undefined, props.layout).then(({ total }) => {
    if (active) menuCount.value = total;
  }).catch(() => { /* 请求错误由拦截器显示，点击下载可重试预检。 */ })
    .finally(() => { if (active) checking.value = false; });
});

async function download() {
  const id = props.id;
  const layout = props.layout;
  const name = report.value.title;
  await exportWithConfirm({
    name,
    emptyMessage: emptyMessage.value,
    getCount: async () => (await stocktakeExportCount(id, undefined, layout)).total,
    scopeText: count => `下载本单的${name}，共 <b>${count}</b> 行`,
    scopeHint: props.state === 'posted' ? '数量取自确认库存调整时的记录，盘盈和盘亏按单位分别汇总。' : '数量为当前核对结果，库存调整尚待确认。',
    run: () => exportStocktake(id, undefined, layout),
  });
}
</script>

<style scoped>
.difference-download { display: inline-flex; }
</style>
