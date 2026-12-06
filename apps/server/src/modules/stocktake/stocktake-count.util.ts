import { STOCKTAKE_POLICY, normalizeStocktakeLocation, type StocktakePolicy } from '@hb-oms/shared';
import { compareMovementToCount, countTimeOrderKey } from '../../common/utils/stocktake-time.util';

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

export function latestCounts(counts: RecordedCount[]) {
  return [...new Map(counts.map((count) => [normalizeStocktakeLocation(count.location), count])).values()];
}

export function evaluateCounts(
  policy: StocktakePolicy, line: CountBasis, counts: RecordedCount[], events: StocktakeEvent[],
) {
  const live = events.filter((event) => BigInt(event.id) > BigInt(line.basisEventId));
  const times = counts.map((count) => countTimeOrderKey(count.countedAt)).sort();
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
