<template>
  <el-form class="settings" label-width="120px" v-loading="loading">
    <el-form-item label="盘中收发">
      <el-radio-group v-model="form.movementPolicy">
        <el-radio v-for="(label, value) in STOCKTAKE_POLICY_LABEL" :key="value" :value="value">
          <span>{{ label }}</span>
          <StocktakeOptionHelp :label="label" :content="MOVEMENT_POLICY_HINTS[value]" />
        </el-radio>
      </el-radio-group>
    </el-form-item>
    <el-form-item label="差异复盘">
      <el-radio-group v-model="form.separateRecount">
        <el-radio :value="false">允许同人复盘</el-radio>
        <el-radio :value="true">要求异人复盘</el-radio>
      </el-radio-group>
    </el-form-item>
    <el-form-item>
      <p class="shutdown-hint">停产盘点从「库存盘点」列表发起，现场清点期间冻结收发和装配。复工后按原{{ STOCKTAKE_CUTOFF_LABEL }}对账，差异复盘沿用发起时的设置。</p>
    </el-form-item>
    <el-form-item>
      <el-button type="primary" :icon="Check" :loading="saving" :disabled="loading" @click="save">保存设置</el-button>
    </el-form-item>
  </el-form>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { Check } from '@element-plus/icons-vue';
import { STOCKTAKE_CUTOFF_LABEL, STOCKTAKE_POLICY_LABEL, type StocktakePolicy } from '@hb-oms/shared';
import { getStocktakeSettings, saveStocktakeSettings, type StocktakeSettings } from '@/api/stocktake';
import StocktakeOptionHelp from './StocktakeOptionHelp.vue';

const MOVEMENT_POLICY_HINTS: Record<StocktakePolicy, string> = {
  freeze: '开始盘点后，盘点范围内暂停库存收发，范围外照常。确认库存调整或取消盘点后解除冻结。',
  recount: '盘点期间可照常收发。某行库存发生变动后，须对该行重新取数并清点。即使收发数量相抵，也要重盘。',
  cutoff: `盘点期间可照常收发。须准确记录实物收发时间和实盘时间，系统将实盘数量折算回${STOCKTAKE_CUTOFF_LABEL}，再与当时记录的账面数量核对。`,
};

const form = reactive<StocktakeSettings>({ movementPolicy: 'freeze', separateRecount: false });
const loading = ref(true);
const saving = ref(false);

onMounted(async () => {
  try {
    Object.assign(form, await getStocktakeSettings());
    loading.value = false;
  } catch {
    loading.value = true;
  }
});

async function save() {
  saving.value = true;
  try {
    Object.assign(form, await saveStocktakeSettings(form));
    ElMessage.success('盘点设置已保存');
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.settings { max-width: 800px; }
.shutdown-hint { margin: 0; color: var(--el-text-color-secondary); font-size: var(--hb-font-size-small); }
</style>
