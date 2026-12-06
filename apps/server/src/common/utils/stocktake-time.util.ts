/** 标记实盘在同秒收发之前或之后；未明确先后时，排序应位于两个明确标记之间。 */
export function countTimeOrderKey(time: string) {
  return time.endsWith('.000001') || time.endsWith('.999999') ? time : time.slice(0, 19) + '.500000';
}

export function compareMovementToCount(movement: string, count: string) {
  const seconds = movement.slice(0, 19).localeCompare(count.slice(0, 19));
  if (seconds) return seconds;
  if (count.endsWith('.000001')) return 1;
  if (count.endsWith('.999999')) return -1;
  return 0;
}
