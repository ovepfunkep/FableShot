import type { Conditions } from './conditions.ts';
import { calculateCompositeScore, conditionsKey } from './composite-scoring.ts';
import { importantNotesForSeries } from './diary-notes.ts';
import type { DiaryNote } from './diary-notes.ts';
import { BOW_CATEGORIES } from './equipment.ts';
import { hitCentroid, hitGeometry, knownHitPoints, maximumSpread } from './hit-map.ts';
import { confirmedExerciseRanks, exerciseRank, personalBestExerciseCandidates } from './exercise-rank.ts';
import { sameRankConditions } from './sport-ranks.ts';
import type { RankCategory, RankEvaluation } from './sport-ranks.ts';
import { calculateProgress } from './progress-scoring.ts';
import { isLocalDate } from './import-source.ts';
import type { DiaryEntry } from './persistence.ts';
import type { TrainingPreferences } from './preferences.ts';
import type { Series } from './practice.ts';
import { progressConditionKey } from './progress-scoring.ts';
import { statisticVisible } from './statistics-visibility.ts';
import { acceptsDiameter, getTargetProfile } from './target.ts';
import { isGroupTraining, matchesTrainingConditions, trainingConditionOptions } from './diary-history.ts';
import type { ParticipationFilter } from './diary-history.ts';

export const TIMELINE_VISIBLE_DAYS = 30;
const DAY = 86_400_000;
export const TIMELINE_METRICS = [
  { key: 'average', feature: 'average', label: 'Средний балл', unit: '/ 10' },
  { key: 'rms', feature: 'grouping', label: 'Кучность RMS', unit: 'мм' },
  { key: 'spread', feature: 'grouping', label: 'Разброс', unit: 'мм' },
  { key: 'shift', feature: 'offset', label: 'Смещение', unit: 'мм' },
  { key: 'rank', feature: 'norms', label: 'Норматив', unit: '' },
  { key: 'tenShare', feature: 'zone_trend', label: 'Доля десяток', unit: '%' },
  { key: 'goldShare', feature: 'zone_trend', label: 'Доля 10+9', unit: '%' },
  { key: 'xShare', feature: 'zone_trend', label: 'Доля X', unit: '%' },
  { key: 'missShare', feature: 'zone_trend', label: 'Доля промахов', unit: '%' },
  { key: 'cg3', feature: 'general_score', label: 'Общие очки CG3', unit: '%' },
  { key: 'stability', feature: 'stability', label: 'Стабильность', unit: '%' },
  { key: 'progress', feature: 'progress_score', label: 'Прогресс к своей базе', unit: '%' },
] as const;
export type TimelineMetric = typeof TIMELINE_METRICS[number]['key'];
export type TimelinePoint = {
  id: string; sessionId: string; title: string; date: string; day: number; x: number;
  values: Record<TimelineMetric, number | null>; arrows: number;
  geometry: { rmsMm: number; shiftMm: number; known: number } | null;
  comparisonKey?: string;
  rank?: RankEvaluation;
  importantNotes?: DiaryNote[];
};
export type TimelineGroup = { key: string; label: string; comparable: boolean; points: TimelinePoint[] };
export type ProgressPeriod = 0 | 7 | 30 | 90 | 365 | -1;
export type ProgressFilters = { period: ProgressPeriod; from: string; to: string; sessionIds: readonly string[] | null;
  periodOffset?: number;
  conditionKey: string | null; equipmentId: string | null; distance?: string; bow?: string;
  participation?: ParticipationFilter; tournament?: 'linked' | 'ordinary' };
export const DEFAULT_PROGRESS_FILTERS: ProgressFilters = { period: 0, from: '', to: '', sessionIds: null, conditionKey: null, equipmentId: null };

export function localToday(): string {
  const date = new Date();
  return `${date.getFullYear().toString().padStart(4, '0')}-${(date.getMonth() + 1).toString().padStart(2, '0')}-${date.getDate().toString().padStart(2, '0')}`;
}

export function progressPeriodRange(filters: ProgressFilters, today = localToday()): { valid: boolean; from: string | null; to: string | null } {
  if (filters.period === 0) return { valid: true, from: null, to: null };
  if (!isLocalDate(today)) return { valid: false, from: null, to: null };
  if (filters.period === -1) return { valid: isLocalDate(filters.from) && isLocalDate(filters.to) && filters.from <= filters.to && filters.to <= today,
    from: filters.from, to: filters.to };
  const offset = filters.periodOffset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) return { valid: false, from: null, to: null };
  const to = shiftLocalDate(today, -offset * filters.period);
  const from = to && shiftLocalDate(to, 1 - filters.period);
  return { valid: from !== null && to !== null, from, to };
}

function dateOnlyDay(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / DAY;
}

function shiftLocalDate(date: string, days: number): string | null {
  const shifted = new Date((dateOnlyDay(date) + days) * DAY);
  if (!Number.isFinite(shifted.getTime())) return null;
  const iso = shifted.toISOString().split('T')[0];
  return isLocalDate(iso) ? iso : null;
}

export function shiftProgressPeriod(filters: ProgressFilters, direction: -1 | 1, today = localToday()): ProgressFilters | null {
  const { valid, from, to } = progressPeriodRange(filters, today);
  if (!valid || !from || !to) return null;
  const length = dateOnlyDay(to) - dateOnlyDay(from) + 1;
  const nextFrom = shiftLocalDate(from, direction * length);
  const nextTo = shiftLocalDate(to, direction * length);
  if (!nextFrom || !nextTo || nextTo > today) return null;
  if (filters.period === -1) return { ...filters, from: nextFrom, to: nextTo };
  return { ...filters, periodOffset: (filters.periodOffset ?? 0) - direction };
}

export function timelineConditionKey(entry: Pick<DiaryEntry, 'id'>, series: Series): string {
  return progressConditionKey(series.conditions) ?? JSON.stringify(['uncompared', entry.id, series.conditions.distanceMeters,
    series.conditions.targetDiameterMm, series.conditions.targetProfileId, series.conditions.equipment?.bow.category ?? null]);
}

/** View projection only. Manual IDs are retained by the caller when the period changes. */
export function filterProgressEntries(entries: readonly DiaryEntry[], filters: ProgressFilters, today = localToday(), tournamentIds?: ReadonlySet<string>): DiaryEntry[] {
  const range = progressPeriodRange(filters, today);
  if (!range.valid) return [];
  const selected = filters.sessionIds === null ? null : new Set(filters.sessionIds);
  return entries.flatMap(entry => {
    if (entry.deletedAt || entry.practice.savedAt === null || selected && !selected.has(entry.id)) return [];
    if (filters.participation && isGroupTraining(entry) !== (filters.participation === 'group')) return [];
    if (filters.tournament && (filters.tournament === 'linked') !== !!tournamentIds?.has(entry.id)) return [];
    const date = timelineDate(entry);
    if (date && date > today) return [];
    if (range.from !== null && (!date || date < range.from || date > range.to!)) return [];
    if (filters.conditionKey === null && filters.equipmentId === null && !filters.distance && !filters.bow) return [entry];
    const rounds = entry.practice.rounds.flatMap(round => {
      const series = round.series.filter(item => item.shots.length && matchesTrainingConditions(item.conditions, filters) &&
        (filters.conditionKey === null || timelineConditionKey(entry, item) === filters.conditionKey) &&
        (filters.equipmentId === null || item.conditions.equipment?.id === filters.equipmentId));
      return series.length ? [{ ...round, series }] : [];
    });
    return rounds.length ? [{ ...entry, practice: { ...entry.practice, rounds } }] : [];
  });
}

export function progressFilterOptions(entries: readonly DiaryEntry[], filters: ProgressFilters, tournamentIds?: ReadonlySet<string>, today = localToday()) {
  const conditions = (field: 'distance' | 'bow') => filterProgressEntries(entries, { ...filters, [field]: '' }, today, tournamentIds)
    .flatMap(entry => entry.practice.rounds.flatMap(round => round.series.filter(series => series.shots.length).map(series => series.conditions)));
  return { distances: trainingConditionOptions(conditions('distance')).distances, bows: trainingConditionOptions(conditions('bow')).bows };
}

/** Evaluate original completed exercises, not a projected practice that may have lost series.
 * A candidate survives only if every scored series of every contributing round remains selected. */
export function progressBestExerciseRanks(entries: readonly DiaryEntry[], scoped: readonly DiaryEntry[], category: RankCategory | null) {
  const best = new Map<string, { entry: DiaryEntry; rank: ReturnType<typeof personalBestExerciseCandidates>[number] }>();
  const selection = new Map(scoped.map(entry => [entry.id, entry]));
  for (const entry of entries) {
    const selected = selection.get(entry.id);
    if (!selected || entry.deletedAt || entry.practice.savedAt === null) continue;
    const completeRounds = new Set(entry.practice.rounds.filter(round => {
      const kept = selected.practice.rounds.find(item => item.id === round.id);
      return !!kept && round.series.every(series => !series.shots.length ||
        kept.series.some(item => item.id === series.id && item.shots.length === series.shots.length));
    }).map(round => round.id));
    for (const rank of personalBestExerciseCandidates(entry.practice, category)) {
      if (!rank.evaluation.result || !rank.coverage.rounds.every(round => completeRounds.has(round.id))) continue;
      const id = rank.evaluation.exercise.id;
      if (!best.has(id) || best.get(id)!.rank.evaluation.points < rank.evaluation.points) best.set(id, { entry, rank });
    }
  }
  return [...best.values()];
}

/** A cohort uses the same scoring geometry, distance and bow class. Geometry
 * from different sessions is decomposed into within-session and centroid drift. */
export function summarizeProgress(entries: readonly DiaryEntry[], preferences: ChartPreferences = {}) {
  const sessions = entries.filter(entry => !entry.deletedAt && entry.practice.savedAt !== null)
    .filter(entry => entry.practice.rounds.some(round => round.series.some(series => series.shots.length)));
  const series = sessions.flatMap(entry => entry.practice.rounds.flatMap(round => round.series.filter(item => item.shots.length)));
  const shots = series.flatMap(item => item.shots);
  const counts = Array<number>(11).fill(0);
  for (const shot of shots) counts[shot.points]++;
  const cohorts = new Map<string, { conditions: Conditions; slices: { entry: DiaryEntry; series: Series[] }[] }>();
  for (const entry of sessions) {
    const groups = new Map<string, Series[]>();
    for (const item of entry.practice.rounds.flatMap(round => round.series)) {
      if (!item.shots.length) continue;
      const key = timelineConditionKey(entry, item);
      const slice = groups.get(key) ?? [];
      slice.push(item); groups.set(key, slice);
    }
    for (const [key, items] of groups) {
      const group = cohorts.get(key) ?? { conditions: items[0].conditions, slices: [] };
      group.slices.push({ entry, series: items }); cohorts.set(key, group);
    }
  }
  const geometry = [...cohorts].map(([key, { conditions, slices }]) => {
    const radius = conditions.targetDiameterMm / 2;
    const profile = getTargetProfile(conditions.targetProfileId);
    const valid = !!profile && acceptsDiameter(profile, conditions.targetDiameterMm);
    const samples = valid ? slices.flatMap(slice => {
      const points = knownHitPoints(slice.series.flatMap(item => item.shots));
      const center = hitCentroid(points);
      if (!center) return [];
      // Offset is defined for any known hit; RMS needs at least three in a session.
      const variance = points.length < 3 ? null :
        points.reduce((sum, p) => sum + ((p.x - center.x) ** 2 + (p.y - center.y) ** 2) * radius ** 2, 0) / points.length;
      return [{ n: points.length, x: center.x * radius, y: center.y * radius, variance }];
    }) : [];
    const rmsSamples = samples.filter(sample => sample.variance !== null);
    const known = rmsSamples.reduce((sum, sample) => sum + sample.n, 0);
    const offsetKnown = samples.reduce((sum, sample) => sum + sample.n, 0);
    const mean = (f: (s: typeof samples[number]) => number) => known ? rmsSamples.reduce((sum, s) => sum + f(s) * s.n, 0) / known : null;
    const offsetMean = (f: (s: typeof samples[number]) => number) => offsetKnown ? samples.reduce((sum, s) => sum + f(s) * s.n, 0) / offsetKnown : null;
    const x = mean(s => s.x), y = mean(s => s.y);
    const offsetX = offsetMean(s => s.x), offsetY = offsetMean(s => s.y);
    const within = mean(s => s.variance!);
    const drift = x === null || y === null ? null : mean(s => (s.x - x) ** 2 + (s.y - y) ** 2);
    const values = slices.map(slice => measurements(slice.entry, slice.series, preferences));
    const averageMetric = (metric: TimelineMetric) => {
      const available = values.filter(item => item.values[metric] !== null);
      return available.length ? available.reduce((sum, item) => sum + item.values[metric]!, 0) / available.length : null;
    };
    return { key, label: conditionLabel(conditions), conditions, sessions: slices.length, measuredSessions: rmsSamples.length, known, offsetSessions: samples.length, offsetKnown,
      arrows: slices.reduce((sum, slice) => sum + slice.series.reduce((n, item) => n + item.shots.length, 0), 0),
      withinRms: within === null ? null : Math.sqrt(within),
      pooledRms: within === null || drift === null ? null : Math.sqrt(within + drift),
      centerDrift: rmsSamples.length < 2 || drift === null ? null : Math.sqrt(drift),
      meanShift: offsetMean(s => Math.hypot(s.x, s.y)),
      netShift: offsetX === null || offsetY === null ? null : Math.hypot(offsetX, offsetY),
      cg3: averageMetric('cg3'), pg1: averageMetric('progress'), stability: averageMetric('stability'),
      ranks: values.flatMap(item => item.rank ? [item.rank] : []),
    };
  });
  return { sessions, series, shots, counts, arrows: shots.length, points: shots.reduce((sum, shot) => sum + shot.points, 0),
    average: shots.length ? shots.reduce((sum, shot) => sum + shot.points, 0) / shots.length : null, geometry };
}

export function timelineComparison(group: TimelineGroup, metric: 'average' | 'rms') {
  if (!group.comparable) return null;
  const latest = group.points.at(-1);
  const current = latest?.values[metric];
  if (!latest || current == null) return null;
  const earlier = group.points.filter(point => point.day < latest.day && point.values[metric] !== null).slice(-5);
  if (earlier.length < 3) return null;
  const weight = (point: TimelinePoint) => metric === 'average' ? point.arrows : 1;
  const baseline = earlier.reduce((sum, point) => sum + point.values[metric]! * weight(point), 0) / earlier.reduce((sum, point) => sum + weight(point), 0);
  return { latest, earlier, baseline, current, delta: current - baseline };
}

/** Unknown import dates remain unknown; imported local dates take precedence over noon placeholders. */
export function timelineDate(entry: DiaryEntry): string | null {
  if (entry.localDate === null) return null;
  if (entry.localDate !== undefined) return isLocalDate(entry.localDate) ? entry.localDate : null;
  if (!entry.startedAt || !Number.isFinite(Date.parse(entry.startedAt))) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(entry.startedAt)) return isLocalDate(entry.startedAt) ? entry.startedAt : null;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(entry.startedAt) || !isLocalDate(entry.startedAt.slice(0, 10))) return null;
  const date = new Date(entry.startedAt);
  return `${date.getFullYear().toString().padStart(4, '0')}-${(date.getMonth() + 1).toString().padStart(2, '0')}-${date.getDate().toString().padStart(2, '0')}`;
}
export function conditionLabel(conditions: Conditions): string {
  const bow = BOW_CATEGORIES.find(item => item.value === conditions.equipment?.bow.category)?.label ?? 'Класс лука неизвестен';
  return `${conditions.distanceMeters.toLocaleString('ru-RU')} м · Ø ${(conditions.targetDiameterMm / 10).toLocaleString('ru-RU')} см · ${getTargetProfile(conditions.targetProfileId)?.title ?? 'Мишень неизвестна'} · ${bow}`;
}
function basicMeasurements(shots: readonly Series['shots'][number][]) {
  const share = (count: number) => shots.length ? 100 * count / shots.length : null;
  let points = 0, tens = 0, gold = 0, misses = 0;
  for (const shot of shots) {
    points += shot.points;
    if (shot.points === 10) tens++;
    if (shot.points >= 9) gold++;
    if (shot.points === 0) misses++;
  }
  return { average: shots.length ? points / shots.length : null, tenShare: share(tens), goldShare: share(gold), missShare: share(misses) };
}

type ChartPreferences = Pick<TrainingPreferences, 'maximumSpread' | 'rankCategory'>;

/** Descriptive results stay available when bow class or matching conditions are unknown. */
export function buildTrainingHistoryTimeline(entries: readonly DiaryEntry[], preferences: ChartPreferences = {}): TimelineGroup {
  const group: TimelineGroup = { key: 'training-history', label: 'Все тренировки', comparable: false, points: [] };
  for (const entry of entries) {
    if (entry.practice.savedAt === null || entry.deletedAt) continue;
    const date = timelineDate(entry);
    if (!date) continue;
    const series = entry.practice.rounds.flatMap(round => round.series).filter(item => item.shots.length);
    const shots = series.flatMap(item => item.shots);
    if (!shots.length) continue;
    const day = Date.parse(`${date}T00:00:00Z`) / DAY;
    const key = timelineConditionKey(entry, series[0]);
    const comparable = series.every(item => timelineConditionKey(entry, item) === key);
    const measures = comparable ? measurements(entry, series, preferences)
      : { arrows: shots.length, geometry: null, values: { ...basicMeasurements(shots),
        cg3: null, rms: null, xShare: null, spread: null, shift: null, rank: null, stability: null, progress: null } };
    const comparisonKey = comparable ? progressConditionKey(series[0].conditions) ?? undefined : undefined;
    group.points.push({ id: entry.id, sessionId: entry.id, title: entry.title || 'Тренировка', date, day, x: day, comparisonKey, ...measures,
      importantNotes: importantNotesForSeries(entry.notes ?? [], series.map(item => ({ id: item.id, conditionKey: conditionsKey(item.conditions) })), true) });
  }
  sortTimelinePoints(group.points);
  return group;
}

function seriesComposite(series: readonly Series[]) {
  const conditions = series[0].conditions;
  const profile = getTargetProfile(conditions.targetProfileId);
  const verifiedTarget = !!profile && acceptsDiameter(profile, conditions.targetDiameterMm);
  const ends = series.filter(item => {
    const planned = item.plannedCount ?? Math.max(3, item.shots.length);
    return planned >= 1 && item.shots.length === planned;
  }).map((item, index) => ({ id: item.id, number: index + 1, plannedCount: item.plannedCount ?? Math.max(3, item.shots.length), closed: true, shots: item.shots }));
  return calculateCompositeScore(ends, ends.length, profile ? Math.max(...profile.zones.map(zone => zone.points)) : null, verifiedTarget);
}

export function timelineStability(series: readonly Series[]): number | null {
  if (!series.length) return null;
  const stability = seriesComposite(series).stability;
  return stability === undefined ? null : stability * 100;
}

function measurements(entry: DiaryEntry, series: readonly Series[], preferences: ChartPreferences): Pick<TimelinePoint, 'values' | 'arrows' | 'geometry' | 'rank'> {
  const shots = series.flatMap(item => item.shots), conditions = series[0].conditions;
  const profile = getTargetProfile(conditions.targetProfileId);
  const verifiedTarget = !!profile && acceptsDiameter(profile, conditions.targetDiameterMm);
  const measured = verifiedTarget ? hitGeometry(shots, conditions.targetDiameterMm) : null;
  const geometry = measured && measured.rmsMm !== null ? { rmsMm: measured.rmsMm, shiftMm: measured.shiftMm, known: measured.known } : null;
  const composite = seriesComposite(series);
  const share = (matches: (shot: Series['shots'][number]) => boolean) =>
    shots.length ? 100 * shots.filter(matches).length / shots.length : null;
  const xKnown = shots.some(shot => shot.code === 'X') || (verifiedTarget && profile.zones.some(zone => zone.code === 'X'));
  const category = preferences.rankCategory ?? null;
  const overall = confirmedExerciseRanks(entry.practice, category)
    .find(rank => sameRankConditions(rank.conditions, conditions)) ?? exerciseRank(entry.practice, category);
  const rank = overall.conditions && sameRankConditions(overall.conditions, conditions) ? overall.forecast ?? undefined : undefined;
  const baselineId = series[0].progressBaselineId;
  const baseline = baselineId === undefined || series.some(item => item.progressBaselineId !== baselineId)
    ? undefined : entry.practice.progressBaselines?.[baselineId];
  const progress = baseline?.status === 'ready' ? calculateProgress(baseline, series) : null;
  return { arrows: shots.length, geometry, rank, values: {
    ...basicMeasurements(shots), rms: geometry?.rmsMm ?? null,
    spread: verifiedTarget && preferences.maximumSpread ? maximumSpread(shots, conditions.targetDiameterMm) : measured?.rmsMm ?? null,
    shift: measured?.shiftMm ?? null,
    rank: rank?.average ?? null,
    stability: composite.stability === undefined ? null : composite.stability * 100,
    progress: progress?.fullRankAvailable ? progress.relativePercent ?? null : null,
    xShare: xKnown ? share(shot => shot.code === 'X') : null,
    cg3: composite.availability === 'available' ? composite.total ?? null : null,
  } };
}

/** One point per saved training and condition group. Equipment identities never define comparison. */
export function buildProgressTimeline(entries: readonly DiaryEntry[], preferences: ChartPreferences = {}): TimelineGroup[] {
  const groups = new Map<string, TimelineGroup>();
  for (const entry of entries) {
    if (entry.practice.savedAt === null || entry.deletedAt) continue;
    const date = timelineDate(entry); if (!date) continue;
    const slices = new Map<string, Series[]>();
    for (const series of entry.practice.rounds.flatMap(round => round.series)) {
      if (!series.shots.length) continue;
      // An unknown bow class cannot establish comparability between two trainings.
      const key = timelineConditionKey(entry, series);
      const selected = slices.get(key) ?? []; selected.push(series); slices.set(key, selected);
    }
    for (const [key, series] of slices) {
      let group = groups.get(key);
      if (!group) {
        const comparable = progressConditionKey(series[0].conditions) !== null;
        group = { key, label: conditionLabel(series[0].conditions) + (comparable ? '' : ` · ${date} · ${entry.title || 'Тренировка'}`), comparable, points: [] };
        groups.set(key, group);
      }
      const day = Date.parse(`${date}T00:00:00Z`) / DAY;
      group.points.push({ id: `${entry.id}:${key}`, sessionId: entry.id, title: entry.title ?? 'Тренировка', date, day, x: day,
        ...measurements(entry, series, preferences),
        importantNotes: importantNotesForSeries(entry.notes ?? [], series.map(item => ({ id: item.id, conditionKey: conditionsKey(item.conditions) })), true) });
    }
  }
  for (const group of groups.values()) sortTimelinePoints(group.points);
  return [...groups.values()].sort((a, b) => b.points.at(-1)!.x - a.points.at(-1)!.x || a.label.localeCompare(b.label));
}

function sortTimelinePoints(points: TimelinePoint[]) {
  points.sort((a, b) => a.day - b.day || a.sessionId.localeCompare(b.sessionId));
  let start = 0;
  while (start < points.length) {
    let end = start + 1;
    while (end < points.length && points[end].day === points[start].day) end++;
    for (let index = start; index < end; index++) points[index].x += (index - start + 1) / (end - start + 1);
    start = end;
  }
}
export function availableTimelineMetrics(group: TimelineGroup, preferences: TrainingPreferences): TimelineMetric[] {
  if (!statisticVisible(preferences, 'progress_trend')) return [];
  const showGeometry = statisticVisible(preferences, 'geometry_trend');
  return TIMELINE_METRICS.filter(metric => statisticVisible(preferences, metric.feature) &&
    (showGeometry || (metric.feature !== 'grouping' && metric.feature !== 'offset')) &&
    group.points.some(point => point.values[metric.key] !== null)).map(metric => metric.key);
}
export function timelineViewport(points: readonly TimelinePoint[], requestedEnd?: number | null) {
  let first = Infinity, latest = -Infinity;
  for (const point of points) { first = Math.min(first, point.day); latest = Math.max(latest, point.day); }
  const latestEnd = points.length ? latest + 1 : 0;
  const firstDay = points.length ? Math.min(first, latestEnd - TIMELINE_VISIBLE_DAYS) : -TIMELINE_VISIBLE_DAYS;
  const earliestEnd = firstDay + TIMELINE_VISIBLE_DAYS;
  const end = Math.min(latestEnd, Math.max(earliestEnd, requestedEnd ?? latestEnd));
  return { firstDay, latestEnd, earliestEnd, start: end - TIMELINE_VISIBLE_DAYS, end };
}
export function timelineCeiling(points: readonly TimelinePoint[], metric: TimelineMetric): number {
  if (metric === 'average') return 10;
  if (metric.endsWith('Share') || metric === 'stability') return 100;
  if (metric === 'cg3') return 105;
  return Math.max(10, Math.ceil(points.reduce((maximum, point) => Math.max(maximum, point.values[metric] ?? 0), 0) / 10) * 10);
}
