<template>
  <el-alert v-if="pending" type="warning" show-icon :closable="false"
    title="停产盘点已复工，本台账的盘点差额待确认。急需核对可用数量时，请结合现场清点记录和复工后的收发流水。" />
</template>

<script setup lang="ts">
import { onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue';
import type { StocktakeLedger } from '@hb-oms/shared';
import { getPendingShutdownLedgers } from '@/api/stocktake';

const props = defineProps<{ ledger: StocktakeLedger }>();
const pending = ref(false);
let timer: number | undefined;
let generation = 0;

async function refresh() {
  if (document.hidden) return;
  const request = ++generation;
  try {
    const ledgers = await getPendingShutdownLedgers();
    if (request === generation) pending.value = ledgers.includes(props.ledger);
  } catch { /* 网络恢复后重试，保留上次的台账提示。 */ }
}

function start() {
  if (timer !== undefined) return;
  void refresh();
  timer = window.setInterval(refresh, 60_000);
  document.addEventListener('visibilitychange', refresh);
}
function stop() {
  ++generation;
  window.clearInterval(timer);
  timer = undefined;
  document.removeEventListener('visibilitychange', refresh);
}
onMounted(start);
onActivated(start);
onDeactivated(stop);
onUnmounted(stop);
</script>
