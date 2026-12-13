import { acceptsDiameter, getTargetProfile } from './target.ts';

export type ArenaBow = 'recurve' | 'barebow' | 'compound';
export type ArenaConditions = {
  readonly distanceMeters: number;
  readonly targetProfileId: string;
  readonly targetDiameterMm: number;
};
export type Arrow = 'M' | 'X' | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
export type Pair<T> = readonly [T, T];
export type Side = 0 | 1;

export function check(valid: unknown, message: string): asserts valid {
  if (!valid) throw new Error(message);
}

export function checkConditions(conditions: ArenaConditions) {
  const { distanceMeters, targetProfileId, targetDiameterMm } = conditions;
  const profile = getTargetProfile(targetProfileId);
  check(Number.isFinite(distanceMeters) && distanceMeters > 0 && profile &&
    targetDiameterMm <= 10_000 && acceptsDiameter(profile, targetDiameterMm), 'Invalid arena conditions');
  return profile;
}

export function sameConditions(a: ArenaConditions, b: ArenaConditions) {
  return a.distanceMeters === b.distanceMeters && a.targetProfileId === b.targetProfileId &&
    a.targetDiameterMm === b.targetDiameterMm;
}

export function scoreSeries(conditions: ArenaConditions, arrows: readonly Arrow[], planned: number) {
  const profile = checkConditions(conditions);
  check(Number.isSafeInteger(planned) && planned > 0 && Array.isArray(arrows) && arrows.length <= planned,
    'Invalid series length');
  let total = 0, tens = 0, nines = 0;
  for (const arrow of arrows) {
    if (arrow === 'M') continue;
    check((arrow === 'X' || Number.isInteger(arrow)) && profile.zones.some(zone => zone.code === String(arrow)),
      'Invalid arrow for target');
    const points = arrow === 'X' ? 10 : arrow;
    total += points;
    if (points === 10) tens++;
    if (points === 9) nines++;
  }
  return { total, tens, nines, count: arrows.length, complete: arrows.length === planned };
}

export type DuelCard = {
  readonly ends: readonly Pair<readonly Arrow[]>[];
  readonly shootOff?: Pair<Arrow | null>;
  readonly closest?: { readonly side: Side; readonly reason: string };
};

export type DuelScore = {
  readonly totals: Pair<number>;
  readonly setPoints: Pair<number> | null;
  readonly endTotals: readonly Pair<number>[];
  readonly status: 'incomplete' | 'shoot-off' | 'closest' | 'complete';
  readonly winner: Side | null;
  readonly decidedBy: 'sets' | 'total' | 'shoot-off' | 'closest' | null;
};

function higher([a, b]: Pair<number>): Side | null {
  return a === b ? null : a > b ? 0 : 1;
}

// Partial ends contribute to running arrow totals only. Shoot-off arrows never do.
export function scoreDuel(bow: ArenaBow, conditions: ArenaConditions, card: DuelCard): DuelScore {
  check(['recurve', 'barebow', 'compound'].includes(bow), 'Invalid bow');
  checkConditions(conditions);
  check(Array.isArray(card.ends) && card.ends.length <= 5, 'Invalid number of ends');
  const totals: [number, number] = [0, 0];
  const setPoints: [number, number] | null = bow === 'compound' ? null : [0, 0];
  const endTotals: Pair<number>[] = [];
  let partial = false;
  let winner: Side | null = null;
  for (const end of card.ends) {
    check(!partial && winner === null, 'Unexpected end after incomplete or decided duel');
    check(Array.isArray(end) && end.length === 2, 'Expected two sides');
    const a = scoreSeries(conditions, end[0], 3), b = scoreSeries(conditions, end[1], 3);
    totals[0] += a.total;
    totals[1] += b.total;
    endTotals.push([a.total, b.total]);
    partial = !a.complete || !b.complete;
    if (setPoints && !partial) {
      setPoints[0] += a.total > b.total ? 2 : a.total === b.total ? 1 : 0;
      setPoints[1] += b.total > a.total ? 2 : a.total === b.total ? 1 : 0;
      if (Math.max(...setPoints) >= 6) winner = higher(setPoints);
    }
  }
  const five = !partial && card.ends.length === 5;
  if (!setPoints && five) winner = higher(totals);
  const score = { totals, setPoints, endTotals };
  if (!five || winner !== null) {
    check(card.shootOff === undefined && card.closest === undefined, 'Unexpected shoot-off');
    return winner === null
      ? { ...score, status: 'incomplete', winner, decidedBy: null }
      : { ...score, status: 'complete', winner, decidedBy: setPoints ? 'sets' : 'total' };
  }

  const shots = card.shootOff === undefined ? [null, null] as const : card.shootOff;
  check(Array.isArray(shots) && shots.length === 2, 'Invalid shoot-off');
  const [a, b] = Array.from(shots, arrow => arrow === null ? null : scoreSeries(conditions, [arrow], 1).total);
  if (a === null || b === null || a !== b) {
    check(card.closest === undefined, 'Unexpected closest decision');
    return a === null || b === null
      ? { ...score, status: 'shoot-off', winner: null, decidedBy: null }
      : { ...score, status: 'complete', winner: higher([a, b]), decidedBy: 'shoot-off' };
  }
  if (card.closest === undefined) return { ...score, status: 'closest', winner: null, decidedBy: null };
  const { side, reason } = card.closest;
  check((side === 0 || side === 1) && typeof reason === 'string' && reason.trim(), 'Invalid closest decision');
  return { ...score, status: 'complete', winner: side, decidedBy: 'closest' };
}
