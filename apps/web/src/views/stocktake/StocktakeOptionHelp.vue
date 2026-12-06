<template>
  <el-tooltip :content="content" :trigger="['hover', 'focus']" placement="top" :append-to="dialog"
    :popper-options="popperOptions" :popper-style="dialog ? dialogPopperStyle : undefined"
    :popper-class="dialog ? 'stocktake-option-help-dialog-popper' : undefined">
    <el-icon ref="iconRef" class="stocktake-option-help" role="img" tabindex="0" :aria-label="`${label}说明`" @click.stop.prevent>
      <QuestionFilled />
    </el-icon>
  </el-tooltip>
</template>

<script setup lang="ts">
import { computed, ref, type ComponentPublicInstance } from 'vue';
import { QuestionFilled } from '@element-plus/icons-vue';

defineProps<{ label: string; content: string }>();

const iconRef = ref<ComponentPublicInstance>();
const dialog = computed(() => {
  const icon: HTMLElement | undefined = iconRef.value?.$el;
  return icon?.closest<HTMLElement>('.el-dialog') ?? undefined;
});
const dialogPopperStyle = {
  boxSizing: 'border-box',
  maxWidth: 'min(22.5rem, calc(100% - 16px))',
  '--el-popper-bg-color-dark': 'rgb(31 35 41 / 74%)',
  '--el-text-color-primary': 'rgb(31 35 41 / 28%)',
};
const popperOptions = computed(() => {
  const boundary = dialog.value;
  if (!boundary) return undefined;
  return {
    modifiers: [
      { name: 'flip', options: { boundary, padding: 8 } },
      { name: 'preventOverflow', options: { boundary, padding: 8, altAxis: true, tether: false } },
    ],
  };
});
</script>

<style scoped>
.stocktake-option-help {
  margin-left: 2px;
  color: var(--el-color-warning);
  cursor: help;
  vertical-align: middle;
  transform: translateY(-5px);
}

.stocktake-option-help:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
  border-radius: 50%;
}

/* 箭头仅保留提示框边框之外的部分，避免两层半透明背景叠加变深。 */
:global(.stocktake-option-help-dialog-popper[data-popper-placement^='top'] > .el-popper__arrow) {
  clip-path: inset(calc(50% + 1px) -4px -4px);
}

:global(.stocktake-option-help-dialog-popper[data-popper-placement^='bottom'] > .el-popper__arrow) {
  clip-path: inset(-4px -4px calc(50% + 1px));
}
</style>
