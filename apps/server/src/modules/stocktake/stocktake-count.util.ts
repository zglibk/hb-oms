import { STOCKTAKE_POLICY, type StocktakePolicy } from '@hb-oms/shared';

export interface RecordedCount {
  id: string;
  lineId: number;
  roundNo: number;
  stage: 'initial' | 'recount';
  location: string;
  qty: number;
  countedAt: string;
  operatorId: number;
  operatorName: string;
}

export interface StocktakeEvent {
  id: string;
  stockKey: string;
  sourceRef: string;
  bookDelta: number;
  physicalDelta: number;
  effectiveAt: string;
  occurredAt: string | null;
  postedAt: string;
}

export interface CountBasis {
  bookQty: number;
  basisAt: string;
  basisEventId: string;
}

export function normalizeLocation(location: string) {
  return location.trim().normalize('NFKC').toLowerCase();
}

export function latestCounts(counts: RecordedCount[]) {
  return [...new Map(counts.map((count) => [normalizeLocation(count.location), count])).values()];
}

/** 同秒点数由现场确认先后关系，微秒仅表达顺序。 */
export function compareMovementToCount(movement: string, count: string) {
  const seconds = movement.slice(0, 19).localeCompare(count.slice(0, 19));
  if (seconds) return seconds;
  if (count.endsWith('.000001')) return 1;
  if (count.endsWith('.999999')) return -1;
  return 0;
}

export function evaluateCounts(
  policy: StocktakePolicy, line: CountBasis, counts: RecordedCount[], events: StocktakeEvent[],
) {
  const live = events.filter((event) => BigInt(event.id) > BigInt(line.basisEventId));
  const times = counts.map((count) => count.countedAt).sort();
  const first = times[0];
  const last = times.at(-1);
  const observed = counts.reduce((total, count) => total + count.qty, 0);
  let book = line.bookQty;
  let actual = observed;
  let needsRefresh = policy === STOCKTAKE_POLICY.RECOUNT && live.length > 0;
  if (policy === STOCKTAKE_POLICY.CUTOFF) {
    for (const event of live) {
      if (event.effectiveAt <= line.basisAt) book += event.bookDelta;
    }
    if (first && last) {
      for (const event of events) {
        const time = event.occurredAt;
        if (!time || !event.physicalDelta || time <= line.basisAt) continue;
        const toFirst = compareMovementToCount(time, first);
        const toLast = compareMovementToCount(time, last);
        if (toFirst >= 0 && toLast <= 0) {
          needsRefresh = true;
        } else if (toFirst < 0) {
          actual -= event.physicalDelta;
        }
      }
    }
  }
  return { book, actual, delta: actual - book, needsRefresh };
}
