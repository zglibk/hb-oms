<template>
  <el-tooltip content="点击切换本表 mm / 寸" placement="top" :trigger="['hover', 'focus']" :trigger-keys="[]">
    <button type="button" class="dim-toggle" :aria-label="`${label}，切换规格单位`" @click="emit('toggle')">
      {{ label }}<el-icon aria-hidden="true"><Switch /></el-icon>
    </button>
  </el-tooltip>
</template>

<script setup lang="ts">
import { Switch } from '@element-plus/icons-vue';

defineProps<{ label: string }>();
const emit = defineEmits<{ toggle: [] }>();
</script>

<style scoped>
.dim-toggle {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  color: inherit;
  cursor: pointer;
}

.dim-toggle .el-icon {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--el-color-primary);
}

.dim-toggle:hover, .dim-toggle:focus-visible {
  color: var(--el-color-primary);
}
</style>
