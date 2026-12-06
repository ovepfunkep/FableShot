import { hitCentroid } from './hit-map.ts';
import type { Practice, Series } from './practice.ts';
import { acceptsDiameter, getTargetProfile } from './target.ts';
import type { Point } from './target.ts';

export type FatigueBreak = { seriesId: number; interrupted: boolean };
type SeriesGeometry = { known: number; rmsMm: number; center: Point; key: string };
type WindowGeometry = { seriesCount: number; known: number; rmsMm: number; center: Point };

export type FatigueComparison = {
  seriesId: number;
  base: WindowGeometry;
  recent: WindowGeometry;
  shiftMm: number;
  relativeChangePercent: number | null;
};

type UnavailableReason = 'no-closed-series' | 'interrupted-series' | 'incomparable-conditions'
  | 'insufficient-coordinates' | 'insufficient-recent-window' | 'insufficient-baseline';
export type FatigueAssessment =
  | { status: 'unavailable'; seriesId: number | null; reason: UnavailableReason }
  | { status: 'no-signal'; comparison: FatigueComparison; reason: 'near-zero-baseline' | 'below-threshold' | 'inconsistent-increase' }
  | { status: 'signal'; comparison: FatigueComparison };

export function fatigueWarningsEnabled(preferences: { animations: boolean } & { fatigueWarnings?: boolean }): boolean {
  return preferences.fatigueWarnings !== false;
}

function orderedKeys(_key: string, value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

function seriesGeometry(series: Series) {
  const { distanceMeters, targetDiameterMm, targetProfileId, equipment } = series.conditions;
  const profile = getTargetProfile(targetProfileId);
  if (!profile || !acceptsDiameter(profile, targetDiameterMm) || !Number.isFinite(distanceMeters) || distanceMeters <= 0) {
    return 'incomparable-conditions' as const;
  }
  const points: Point[] = [];
  const spots = [0, 0, 0];
  for (const { point, missPoint, spot } of series.shots) {
    if (profile.vertical) {
      if (spot !== 0 && spot !== 1 && spot !== 2) return 'incomparable-conditions' as const;
      spots[spot]++;
    }
    if (point && missPoint === undefined && Number.isFinite(point.x) && Number.isFinite(point.y)) points.push(point);
  }
  if (points.length < 3 || points.length * 5 < series.shots.length * 4) return 'insufficient-coordinates' as const;
  const center = hitCentroid(points)!;
  const radiusMm = targetDiameterMm / 2;
  const squaredDistances = points.reduce((sum, point) => sum + (point.x - center.x) ** 2 + (point.y - center.y) ** 2, 0);
  return {
    known: points.length,
    rmsMm: Math.sqrt(squaredDistances / points.length) * radiusMm,
    center: { x: center.x * radiusMm, y: center.y * radiusMm },
    key: JSON.stringify([distanceMeters, targetDiameterMm, targetProfileId, equipment,
      series.plannedCount ?? 3, series.shots.length, spots], orderedKeys),
  } satisfies SeriesGeometry;
}

function* closedSeriesGeometry(practice: Practice, breaks: readonly FatigueBreak[]) {
  const boundaries = new Map(breaks.map(item => [item.seriesId, item.interrupted]));
  const lastRound = practice.rounds.at(-1), active = practice.savedAt === null ? lastRound?.series.at(-1) : undefined;
  let previous: { roundId: number; seriesId: number; key: string | null } | undefined;
  for (const round of practice.rounds) {
    for (const series of round.series) {
      if (series === active) return;
      const geometry = boundaries.get(series.id) ? 'interrupted-series' as const : seriesGeometry(series);
      const key = typeof geometry === 'string' ? null : geometry.key;
      const consecutive = previous && (previous.roundId === round.id
        ? series.id === previous.seriesId + 1
        : round.id === previous.seriesId + 1 && series.id === round.id + 1);
      const reset = boundaries.has(series.id) || !consecutive || key !== previous?.key;
      yield { seriesId: series.id, geometry, reset };
      previous = { roundId: round.id, seriesId: series.id, key };
    }
  }
}

function windowSize(series: readonly SeriesGeometry[], minimumKnown: number, fromEnd = false) {
  let known = 0;
  for (let i = 0; i < series.length; i++) {
    known += series[fromEnd ? series.length - i - 1 : i].known;
    if (i >= 2 && known >= minimumKnown) return i + 1;
  }
  return 0;
}

function windowGeometry(series: readonly SeriesGeometry[]): WindowGeometry {
  let known = 0, squared = 0, x = 0, y = 0;
  for (const item of series) {
    known += item.known;
    squared += item.known * item.rmsMm ** 2;
    x += item.known * item.center.x;
    y += item.known * item.center.y;
  }
  return { seriesCount: series.length, known, rmsMm: Math.sqrt(squared / known), center: { x: x / known, y: y / known } };
}

function compareWindows(seriesId: number, first: readonly SeriesGeometry[], last: readonly SeriesGeometry[]): FatigueComparison {
  const base = windowGeometry(first), recent = windowGeometry(last);
  return {
    seriesId, base, recent,
    shiftMm: Math.hypot(recent.center.x - base.center.x, recent.center.y - base.center.y),
    relativeChangePercent: base.rmsMm <= 1 ? null : (recent.rmsMm / base.rmsMm - 1) * 100,
  };
}

function median(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

function compareSegment(seriesId: number, segment: readonly SeriesGeometry[]) {
  const recentSize = windowSize(segment, 12, true);
  if (!recentSize) return 'insufficient-recent-window' as const;
  const baseSize = windowSize(segment.slice(0, -recentSize), 18);
  if (!baseSize) return 'insufficient-baseline' as const;
  const first = segment.slice(0, baseSize), last = segment.slice(-recentSize);
  return { comparison: compareWindows(seriesId, first, last), first, last };
}

export function assessFatigue(practice: Practice, breaks: readonly FatigueBreak[] = []): FatigueAssessment {
  let seriesId: number | null = null;
  let unavailable: UnavailableReason = 'no-closed-series';
  let segment: SeriesGeometry[] = [];
  for (const end of closedSeriesGeometry(practice, breaks)) {
    seriesId = end.seriesId;
    if (end.reset || typeof end.geometry === 'string') segment = [];
    if (typeof end.geometry === 'string') unavailable = end.geometry;
    else segment.push(end.geometry);
  }
  if (seriesId === null || !segment.length) return { status: 'unavailable', seriesId, reason: unavailable };
  const result = compareSegment(seriesId, segment);
  if (typeof result === 'string') return { status: 'unavailable', seriesId, reason: result };
  const { comparison, first, last } = result;
  if (comparison.relativeChangePercent === null) return { status: 'no-signal', comparison, reason: 'near-zero-baseline' };
  const { base, recent } = comparison;
  if (recent.rmsMm < 1.4 * base.rmsMm || recent.rmsMm - base.rmsMm < 8) {
    return { status: 'no-signal', comparison, reason: 'below-threshold' };
  }
  const center = median(first.map(item => item.rmsMm));
  const mad = median(first.map(item => Math.abs(item.rmsMm - center)));
  const threshold = center + Math.max(4, 3 * 1.4826 * mad);
  const worse = last.filter(item => item.rmsMm >= threshold).length;
  const typicalRecent = median(last.map(item => item.rmsMm));
  return worse >= Math.ceil(2 * last.length / 3) &&
    typicalRecent >= Math.max(1.4 * base.rmsMm, base.rmsMm + 8, center + 8)
    ? { status: 'signal', comparison }
    : { status: 'no-signal', comparison, reason: 'inconsistent-increase' };
}

export function fatigueAfterSeriesClose(before: Practice, after: Practice, seriesId: number,
  enabled: boolean, breaks: readonly FatigueBreak[] = []): FatigueComparison | null {
  const closing = before.rounds.at(-1)?.series.at(-1);
  const next = after.rounds.at(-1)?.series.at(-1);
  if (!enabled || before.savedAt !== null || after.savedAt !== null || closing?.id !== seriesId ||
    !closing.shots.length || !next || next.id === seriesId || next.shots.length) return null;
  const result = assessFatigue(after, breaks);
  return result.status === 'signal' && result.comparison.seriesId === seriesId ? result.comparison : null;
}

/** Comparable start/end metrics for each contiguous block, independent of live events. */
export function fatigueStartEndMetrics(practice: Practice, breaks: readonly FatigueBreak[] = []): FatigueComparison[] {
  const results: FatigueComparison[] = [];
  let segment: SeriesGeometry[] = [];
  let lastId: number | null = null;
  function finishSegment() {
    if (lastId === null) return;
    const result = compareSegment(lastId, segment);
    if (typeof result !== 'string') results.push(result.comparison);
    segment = [];
    lastId = null;
  }
  for (const { seriesId, geometry, reset } of closedSeriesGeometry(practice, breaks)) {
    if (reset || typeof geometry === 'string') finishSegment();
    if (typeof geometry === 'string') continue;
    segment.push(geometry);
    lastId = seriesId;
  }
  finishSegment();
  return results;
}
