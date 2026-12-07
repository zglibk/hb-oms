<template>
  <el-button
    class="stocktake-help-trigger" type="primary" plain :icon="Reading" :size="size"
    aria-haspopup="dialog" @click="visible = true"
  >操作说明</el-button>

  <el-dialog
    v-model="visible" class="stocktake-help-dialog" title="库存盘点操作手册" width="min(920px, calc(100vw - 24px))"
    top="min(5vh, 32px)" append-to-body destroy-on-close
  >
    <template #header="{ titleId, titleClass }">
      <div class="stocktake-help-heading">
        <el-icon aria-hidden="true"><Reading /></el-icon>
        <h2 :id="titleId" :class="titleClass">库存盘点操作手册</h2>
      </div>
    </template>
    <iframe
      ref="manualFrame" :src="embeddedUrl" title="库存盘点操作手册"
      class="stocktake-help-frame"
    />
    <template #footer>
      <div class="stocktake-help-footer">
        <el-link :href="manualUrl" target="_blank" rel="noopener noreferrer">在新标签页打开</el-link>
        <el-button type="primary" size="small" :icon="Back" @click="visible = false">返回操作</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Back, Reading } from '@element-plus/icons-vue';

const props = withDefaults(defineProps<{
  section?: string;
  size?: 'small' | 'default';
}>(), {
  section: 'ch4-8',
  size: 'small',
});

const visible = ref(false);
const manualFrame = ref<HTMLIFrameElement>();
const manualPath = `${import.meta.env.BASE_URL}manual.html`;
const manualUrl = computed(() => `${manualPath}#${props.section}`);
const embeddedUrl = computed(() => `${manualPath}?embed=stocktake#${props.section}`);

function closeFromManual(event: MessageEvent) {
  if (event.origin === window.location.origin
    && event.source === manualFrame.value?.contentWindow && event.data === 'hb-oms:close-stocktake-guide') {
    visible.value = false;
  }
}

watch(visible, (open, _previous, onCleanup) => {
  if (!open) return;
  window.addEventListener('message', closeFromManual);
  onCleanup(() => window.removeEventListener('message', closeFromManual));
});
</script>

<style scoped>
.stocktake-help-trigger {
  --el-button-text-color: var(--el-text-color-primary);
  --el-button-bg-color: var(--el-color-primary-light-8);
  --el-button-border-color: var(--el-color-primary-light-3);
  --el-button-hover-text-color: var(--el-text-color-primary);
  --el-button-hover-bg-color: var(--el-color-primary-light-7);
  --el-button-hover-border-color: var(--el-color-primary);
  --el-button-active-bg-color: var(--el-color-primary-light-6);
  font-weight: 600;
}

.stocktake-help-trigger :deep(.el-icon) { font-size: var(--hb-font-size-medium); }

.stocktake-help-heading {
  display: flex;
  align-items: center;
  gap: var(--hb-space-sm);
}

.stocktake-help-heading .el-icon {
  width: var(--hb-control-size-base);
  height: var(--hb-control-size-base);
  border-radius: var(--el-border-radius-base);
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-size: var(--hb-font-size-medium);
}

.stocktake-help-heading h2 { margin: 0; font-size: var(--hb-font-size-medium); font-weight: 600; }

:global(.stocktake-help-dialog > .el-dialog__body) { max-height: none; }

.stocktake-help-frame {
  display: block;
  width: 100%;
  height: clamp(160px, calc(100dvh - 220px), 680px);
  border: 1px solid var(--el-border-color-lighter);
  border-radius: var(--el-border-radius-base);
}

.stocktake-help-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.stocktake-help-footer .el-link { font-size: var(--hb-font-size-small); }
</style>
