import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue';
import { getFinishedShutdownStatus } from '@/api/finished-stock';

/** 页面重新显示、现场状态轮询及操作前复核共用同一次在途请求。 */
export function useFinishedStockFreeze() {
  const state = ref<'loading' | 'open' | 'frozen' | 'unavailable'>('loading');
  const blocked = computed(() => state.value !== 'open');
  const notice = computed(() => {
    if (state.value === 'frozen') return '停产盘点正在现场清点，成品入库和销售出库可保存草稿。盘点发起人在[库存盘点]页面点击【恢复收发和装配】后，可确认单据或办理红字冲销。';
    if (state.value === 'unavailable') return '暂时无法核实停产盘点状态，请刷新页面重试。';
    return '';
  });
  let timer: number | undefined;
  let pending: Promise<boolean> | undefined;

  function check(): Promise<boolean> {
    if (pending) return pending;
    const request = getFinishedShutdownStatus().then(({ frozen }) => {
      if (pending !== request) return false;
      state.value = frozen ? 'frozen' : 'open';
      return !frozen;
    }).catch(() => {
      if (pending === request) state.value = 'unavailable';
      return false;
    }).finally(() => {
      if (pending === request) pending = undefined;
    });
    pending = request;
    return request;
  }

  function refreshVisible() {
    if (!document.hidden) void check();
  }
  function start() {
    if (timer !== undefined) return;
    refreshVisible();
    timer = window.setInterval(refreshVisible, 30_000);
    document.addEventListener('visibilitychange', refreshVisible);
    window.addEventListener('focus', refreshVisible);
  }
  function stop() {
    window.clearInterval(timer);
    timer = undefined;
    pending = undefined;
    state.value = 'loading';
    document.removeEventListener('visibilitychange', refreshVisible);
    window.removeEventListener('focus', refreshVisible);
  }
  onMounted(start);
  onActivated(start);
  onDeactivated(stop);
  onUnmounted(stop);
  return { blocked, notice, check };
}
