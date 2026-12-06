<!--
  汇总卡（统计卡）—— 台账页与首页看板共用。

  版式：左图标(宽 1) + 右上下(高 数字 2 / 标签 1)，数字与图标同色。
  六个色系（slate/blue/green/teal/amber/red）用半透明底 + 主色图标数字，
  深色模式下底色自动叠加变深，保持可读。

  图标走默认插槽名 `icon`，由调用方决定用哪个 el-icon，组件不感知业务。
  传 `linkText` 才渲染右下角文字按钮并派发 `link` 事件；不传则只显示标签。
-->
<template>
  <div class="sum-card" :class="`sum-card--${color}`">
    <div class="sum-card__icon"><slot name="icon" /></div>
    <div class="sum-card__body">
      <div class="sum-card__value" :title="String(value)">{{ displayValue }}</div>
      <div class="sum-card__label-row">
        <span class="sum-card__label">{{ label }}</span>
        <button v-if="linkText" class="sum-card__link" @click="emit('link')">{{ linkText }}</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';

export type StatCardColor = 'slate' | 'blue' | 'green' | 'teal' | 'amber' | 'red';

const props = withDefaults(
  defineProps<{
    /** 主数字 */
    value: number | string;
    /** 数字下方标签 */
    label: string;
    /** 色系 */
    color?: StatCardColor;
    /** 右下角文字按钮文案（如「详情>」）；不传则不渲染按钮 */
    linkText?: string;
  }>(),
  { color: 'slate', linkText: '' },
);

const emit = defineEmits<{ (e: 'link'): void }>();

/** 数值加千分位；非有限数字保持原样，避免把业务文案误格式化 */
const displayValue = computed(() => {
  if (typeof props.value === 'number' && Number.isFinite(props.value)) {
    return props.value.toLocaleString('zh-CN');
  }
  if (typeof props.value === 'string' && /^-?\d+(\.\d+)?$/.test(props.value.trim())) {
    const n = Number(props.value);
    if (Number.isFinite(n)) return n.toLocaleString('zh-CN');
  }
  return props.value;
});
</script>

<script lang="ts">
export default { name: 'AppStatCard' };
</script>

<style scoped lang="scss">
.sum-card {
  --card-color: #64748b;
  --card-bg: rgba(100, 116, 139, 0.1);
  --card-icon-bg: rgba(100, 116, 139, 0.16);
  --card-shadow: 0 5px 16px rgba(100, 116, 139, 0.16), 0 1px 4px rgba(100, 116, 139, 0.1);
  --card-shadow-hover: 0 9px 24px rgba(100, 116, 139, 0.22), 0 2px 6px rgba(100, 116, 139, 0.12);

  flex: 1 1 150px;
  min-width: 165px;
  display: flex;
  align-items: stretch;
  gap: 12px;
  padding: 20px 16px;
  border-radius: 10px;
  background: var(--card-bg);
  border: none;
  box-shadow: var(--card-shadow);
  transition: transform 0.15s, box-shadow 0.15s;

  &:hover {
    transform: translateY(-2px);
    box-shadow: var(--card-shadow-hover);
  }

  /* 左侧图标区：正方形，固定尺寸不随容器拉伸 */
  &__icon {
    width: 48px;
    height: 48px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 24px;
    color: var(--card-color);
    background: var(--card-icon-bg);
    border-radius: 8px;
    align-self: center;
  }

  /* 右侧内容区：占满剩余空间，上下结构 */
  &__body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 4px;
  }

  /* 数字字体全局令牌见 styles/index.scss --hb-stat-num-*（Bahnschrift Light SemiCondensed） */
  &__value {
    font-family: var(--hb-stat-num-font);
    font-size: clamp(22px, 1.65rem, 30px);
    font-weight: var(--hb-stat-num-weight);
    font-stretch: var(--hb-stat-num-stretch);
    font-variation-settings: 'wght' 300, 'wdth' 87.5;
    font-variant-numeric: tabular-nums;
    font-feature-settings: 'tnum' 1;
    letter-spacing: 0.01em;
    line-height: 1.15;
    color: var(--card-color);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* 标签行：左标签 + 右文字按钮，两端对齐 */
  &__label-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    line-height: 1.2;
  }

  &__label {
    font-size: 12px;
    color: var(--el-text-color-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  &__link {
    flex-shrink: 0;
    padding: 0;
    border: none;
    background: transparent;
    font-size: 12px;
    line-height: 1.2;
    color: var(--card-color);
    cursor: pointer;
    opacity: 0.85;
    transition: opacity 0.15s;

    &:hover {
      opacity: 1;
      text-decoration: underline;
    }
  }

  /* 六色系区分 */
  &--slate {
    --card-color: #64748b;
    --card-bg: rgba(100, 116, 139, 0.1);
    --card-icon-bg: rgba(100, 116, 139, 0.16);
    --card-shadow: 0 5px 16px rgba(100, 116, 139, 0.16), 0 1px 4px rgba(100, 116, 139, 0.1);
    --card-shadow-hover: 0 9px 24px rgba(100, 116, 139, 0.22), 0 2px 6px rgba(100, 116, 139, 0.12);
  }
  &--blue {
    --card-color: var(--el-color-primary);
    --card-bg: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
    --card-icon-bg: color-mix(in srgb, var(--el-color-primary) 18%, transparent);
    --card-shadow: 0 5px 16px color-mix(in srgb, var(--el-color-primary) 18%, transparent), 0 1px 4px color-mix(in srgb, var(--el-color-primary) 12%, transparent);
    --card-shadow-hover: 0 9px 24px color-mix(in srgb, var(--el-color-primary) 24%, transparent), 0 2px 6px color-mix(in srgb, var(--el-color-primary) 15%, transparent);
  }
  &--green {
    --card-color: var(--el-color-success);
    --card-bg: rgba(103, 194, 58, 0.1);
    --card-icon-bg: rgba(103, 194, 58, 0.16);
    --card-shadow: 0 5px 16px rgba(103, 194, 58, 0.18), 0 1px 4px rgba(103, 194, 58, 0.11);
    --card-shadow-hover: 0 9px 24px rgba(103, 194, 58, 0.24), 0 2px 6px rgba(103, 194, 58, 0.14);
  }
  &--teal {
    --card-color: #14b8a6;
    --card-bg: rgba(20, 184, 166, 0.1);
    --card-icon-bg: rgba(20, 184, 166, 0.16);
    --card-shadow: 0 5px 16px rgba(20, 184, 166, 0.18), 0 1px 4px rgba(20, 184, 166, 0.11);
    --card-shadow-hover: 0 9px 24px rgba(20, 184, 166, 0.24), 0 2px 6px rgba(20, 184, 166, 0.14);
  }
  &--amber {
    --card-color: var(--el-color-warning);
    --card-bg: rgba(230, 162, 60, 0.1);
    --card-icon-bg: rgba(230, 162, 60, 0.16);
    --card-shadow: 0 5px 16px rgba(230, 162, 60, 0.18), 0 1px 4px rgba(230, 162, 60, 0.11);
    --card-shadow-hover: 0 9px 24px rgba(230, 162, 60, 0.24), 0 2px 6px rgba(230, 162, 60, 0.14);
  }
  &--red {
    --card-color: var(--el-color-danger);
    --card-bg: rgba(245, 108, 108, 0.1);
    --card-icon-bg: rgba(245, 108, 108, 0.16);
    --card-shadow: 0 5px 16px rgba(245, 108, 108, 0.18), 0 1px 4px rgba(245, 108, 108, 0.11);
    --card-shadow-hover: 0 9px 24px rgba(245, 108, 108, 0.24), 0 2px 6px rgba(245, 108, 108, 0.14);
  }
}

/* 矮屏为列表留出更多行，汇总卡仍允许在宽度不够时换行。 */
@media (min-width: 768px) and (max-height: 800px) {
  .table-viewport-summary .sum-card {
    flex-basis: 128px;
    min-width: 128px;
    gap: var(--hb-space-sm);
    padding: var(--hb-space-sm);

    &__icon {
      width: 32px;
      height: 32px;
      font-size: 18px;
    }
  }
}
</style>
