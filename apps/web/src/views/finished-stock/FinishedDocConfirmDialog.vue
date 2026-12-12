<template>
  <el-dialog
    v-model="visible" :title="title" class="finished-doc-confirm-dialog" width="min(420px, 94vw)" align-center append-to-body
    :close-on-press-escape="!busy" :show-close="!busy" @closed="emit('closed')"
  >
    <template #header="{ titleId, titleClass }">
      <div class="confirmation-heading">
        <el-icon class="confirmation-heading-icon" aria-hidden="true"><component :is="isOutbound ? Upload : Download" /></el-icon>
        <div class="confirmation-heading-text">
          <h2 :id="titleId" :class="titleClass">{{ title }}</h2>
          <p class="confirmation-doc">单号 <strong>{{ doc.docNo }}</strong></p>
        </div>
      </div>
    </template>
    <template v-if="review">
      <dl class="confirmation-summary">
        <dt>实际{{ movementLabel }}时间</dt>
        <dd><strong>{{ review.payload.occurredAt }}</strong><span>北京时间</span></dd>
      </dl>
      <ul v-if="review.rows.length" class="confirmation-corrections" aria-label="盘点净更正明细">
        <li v-for="item in review.rows" :key="item.lineId">
          {{ item.docNo }} 第 {{ item.lineId }} 行，盘点净更正 {{ item.delta }} 支
        </li>
      </ul>
    </template>
    <el-form v-else label-position="top" @submit.prevent="nextStep">
      <el-form-item class="confirmation-field" :label="`实际${movementLabel}日期和时间`" required for="finished-confirm-time" :error="timeError">
        <el-date-picker
          id="finished-confirm-time" v-model="occurredAtInput" type="datetime"
          format="YYYY-MM-DD HH:mm:ss" value-format="YYYY-MM-DD HH:mm:ss"
          :disabled-date="disableFutureBusinessDate" :automatic-dropdown="false"
          :clearable="false" :disabled="busy" aria-describedby="finished-confirm-hint"
          style="width: 100%" @change="timeError = ''"
        />
      </el-form-item>
      <p id="finished-confirm-hint" class="confirmation-hint">默认填入当前系统时间，请改为实际{{ movementLabel }}日期和时间。</p>
    </el-form>
    <el-alert v-if="apiError" :title="apiError" type="error" show-icon :closable="false" class="confirmation-error" />
    <template #footer>
      <div class="confirmation-actions">
        <el-button :disabled="busy" @click="visible = false">取消</el-button>
        <template v-if="review">
          <el-button :disabled="busy" :icon="ArrowLeft" @click="editTime">返回修改</el-button>
          <el-button type="primary" :icon="Check" :loading="busy" @click="submitConfirmation">确定</el-button>
        </template>
        <el-button v-else type="primary" :icon="ArrowRight" :loading="busy" @click="nextStep">下一步</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { isAxiosError } from 'axios';
import { ArrowLeft, ArrowRight, Check, Download, Upload } from '@element-plus/icons-vue';
import {
  confirmFinishedDoc, previewFinishedConfirmation,
  type FinishedConfirmation, type FinishedDocRow, type FinishSyncResult, type LateMovementPreview,
} from '@/api/finished-stock';
import { FINISHED_BIZ_TYPE, FINISHED_BIZ_TYPE_OPTIONS, labelOf } from '@/constants/dict';
import { disableFutureBusinessDate, formatDateTime, parseBusinessDateTime } from '@/utils/date';
import { newCreateRequestId } from '@/utils/idempotency';

const props = defineProps<{ doc: FinishedDocRow }>();
const emit = defineEmits<{ closed: []; confirmed: [result: FinishSyncResult] }>();

const visible = ref(true);
const occurredAtInput = ref(formatDateTime(new Date()));
const timeError = ref('');
const apiError = ref('');
const busy = ref(false);
const review = ref<{ payload: FinishedConfirmation; rows: LateMovementPreview['rows'] }>();

const isOutbound = computed(() => props.doc.bizType === FINISHED_BIZ_TYPE.SALE_OUTBOUND);
const movementLabel = computed(() => isOutbound.value ? '出库' : '入库');
const title = computed(() => review.value?.rows.length
  ? '确认补单与盘点更正'
  : `确认${labelOf(FINISHED_BIZ_TYPE_OPTIONS, props.doc.bizType)}`);

function requestError(error: unknown, fallback: string): string {
  if (isAxiosError<{ message?: string }>(error)) return error.response?.data?.message || fallback;
  return error instanceof Error ? error.message : fallback;
}

async function nextStep() {
  if (busy.value) return;
  apiError.value = '';
  timeError.value = '';
  if (!occurredAtInput.value) {
    timeError.value = `请填写实际${movementLabel.value}日期和时间`;
    return;
  }

  const occurredAt = occurredAtInput.value;
  const instant = parseBusinessDateTime(occurredAt);
  if (formatDateTime(instant) !== occurredAt || instant.getTime() > Date.now()) {
    timeError.value = '请选择有效的日期和时分秒，且不能晚于当前时间';
    return;
  }
  busy.value = true;
  try {
    const payload = { occurredAt, requestId: newCreateRequestId() };
    const result = await previewFinishedConfirmation(props.doc.id, payload);
    review.value = { payload: { ...payload, lateVersion: result.version }, rows: result.rows };
  } catch (error) {
    apiError.value = requestError(error, '无法加载确认预览，请重试');
  } finally {
    busy.value = false;
  }
}

function editTime() {
  review.value = undefined;
  apiError.value = '';
}

async function submitConfirmation() {
  if (busy.value || !review.value) return;
  busy.value = true;
  apiError.value = '';
  try {
    const result = await confirmFinishedDoc(props.doc.id, review.value.payload);
    visible.value = false;
    emit('confirmed', result);
  } catch (error) {
    apiError.value = requestError(error, '确认失败，请重试');
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
:global(.finished-doc-confirm-dialog) {
  --el-dialog-padding-primary: 0;
  --el-dialog-border-radius: 12px;
  overflow: hidden;
}

:global(.finished-doc-confirm-dialog > .el-dialog__header) {
  margin: 0;
  padding: 16px 52px 14px 18px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

:global(.finished-doc-confirm-dialog > .el-dialog__body) {
  padding: 16px 18px;
}

:global(.finished-doc-confirm-dialog > .el-dialog__footer) {
  padding: 12px 18px;
  border-top: 1px solid var(--el-border-color-lighter);
  background: var(--el-fill-color-extra-light);
}

.confirmation-heading {
  display: flex;
  align-items: center;
  gap: var(--hb-space-md);
  padding-inline-end: 24px;
}

.confirmation-heading-icon {
  width: 36px;
  height: 36px;
  flex: none;
  border-radius: 8px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary-dark-2);
  font-size: 19px;
}

.confirmation-heading-text { min-width: 0; }
.confirmation-heading-text h2 { margin: 0; font-size: var(--hb-font-size-medium); font-weight: 650; line-height: 1.4; }
.confirmation-doc { margin: 3px 0 0; color: var(--el-text-color-regular); font-size: var(--hb-font-size-xs); line-height: 1.4; overflow-wrap: anywhere; }
.confirmation-doc strong { margin-inline-start: 3px; font-weight: 600; font-variant-numeric: tabular-nums; }

.confirmation-field { margin-bottom: 0; }
.confirmation-field :deep(.el-form-item__label) { margin-bottom: 6px; font-weight: 600; }
.confirmation-field :deep(.el-form-item__error) { position: static; flex-basis: 100%; line-height: 1.4; }
.confirmation-hint { margin: var(--hb-space-sm) 0 0; color: var(--el-text-color-regular); font-size: var(--hb-font-size-small); line-height: 1.5; }

.confirmation-summary {
  display: grid;
  gap: 5px;
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-extra-light);
}

.confirmation-summary dt { color: var(--el-text-color-regular); font-size: var(--hb-font-size-xs); }
.confirmation-summary dd { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; margin: 0; }
.confirmation-summary strong { color: var(--el-text-color-primary); font-size: var(--hb-font-size-medium); font-variant-numeric: tabular-nums; }
.confirmation-summary span { color: var(--el-text-color-regular); font-size: var(--hb-font-size-xs); }
.confirmation-corrections { max-height: 180px; margin-top: var(--hb-space-md); overflow: auto; padding-inline-start: 20px; }
.confirmation-error { margin-top: var(--hb-space-md); }

.confirmation-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--hb-space-sm); }
.confirmation-actions :deep(.el-button + .el-button) { margin-inline-start: 0; }
.confirmation-actions :deep(.el-button--primary) { min-width: 88px; }
</style>
