<template>
  <div class="line-summary">
    <strong>{{ name }}</strong>
    <dl v-if="code || productPart || productionNo || specification" class="line-summary__details">
      <div v-if="code"><dt>产品代码：</dt><dd>{{ code }}</dd></div>
      <div v-if="productPart"><dt>产品部件：</dt><dd>{{ productPart }}</dd></div>
      <div v-if="productionNo"><dt>生产单号：</dt><dd>{{ productionNo }}</dd></div>
      <div v-if="specification"><dt>规格：</dt><dd>{{ specification }}</dd></div>
    </dl>
  </div>
</template>

<script setup lang="ts">
defineProps<{
  name: string;
  code?: string;
  productPart?: string;
  productionNo?: string;
  specification?: string;
}>();
</script>

<style scoped>
.line-summary {
  padding: 10px 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: var(--el-border-radius-base);
  background: var(--el-fill-color-lighter);
  color: var(--el-text-color-primary);
  overflow-wrap: anywhere;
}
.line-summary strong { font-weight: 600; }
.line-summary__details {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 16px;
  margin: 4px 0 0;
  font-size: var(--hb-font-size-small);
}
.line-summary__details dt, .line-summary__details dd { display: inline; margin: 0; }
.line-summary__details dt { color: var(--el-text-color-secondary); }
</style>
