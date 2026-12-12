import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { getFinishedShutdownStatus } from '@/api/finished-stock';

const notices = {
  open: '',
  frozen: '停产盘点正在现场清点，成品入库和销售出库可保存草稿。盘点发起人在「库存盘点」点击「恢复收发和装配」后，可确认单据或办理红字冲销。',
  unavailable: '暂时无法核实停产盘点状态，请稍后重试。',
};
type FreezeState = keyof typeof notices;

/** 页面重新显示、现场状态轮询及操作前复核共用同一次在途请求。 */
export function useFinishedStockFreeze() {
  const state = ref<FreezeState>();
  const notice = computed(() => state.value ? notices[state.value] : '');
  let timer: number | undefined;
  let pending: Promise<FreezeState | undefined> | undefined;

  function check(): Promise<FreezeState | undefined> {
    if (pending) return pending;
    const request = getFinishedShutdownStatus()
      .then(({ frozen }): FreezeState => {
        if (typeof frozen !== 'boolean') return 'unavailable';
        return frozen ? 'frozen' : 'open';
      })
      .catch(() => 'unavailable' as const)
      .then((result) => {
        if (pending !== request) return;
        state.value = result;
        return result;
      })
      .finally(() => {
        if (pending === request) pending = undefined;
      });
    pending = request;
    return request;
  }

  async function ensureWritable(): Promise<boolean> {
    const result = await check();
    if (result && notices[result]) ElMessage.warning(notices[result]);
    return result === 'open';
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
    state.value = undefined;
    document.removeEventListener('visibilitychange', refreshVisible);
    window.removeEventListener('focus', refreshVisible);
  }
  onMounted(start);
  onActivated(start);
  onDeactivated(stop);
  onUnmounted(stop);
  return { notice, ensureWritable };
}
