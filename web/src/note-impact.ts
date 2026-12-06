import { conditionsKey } from './composite-scoring.ts';
import type { DiaryNote } from './diary-notes.ts';
import { hitGeometry } from './hit-map.ts';
import type { DiaryEntry } from './persistence.ts';
import type { Series } from './practice.ts';
import { progressConditionKey } from './progress-scoring.ts';
import { conditionLabel, timelineDate, timelineStability } from './progress-timeline.ts';
import { acceptsDiameter, getTargetProfile } from './target.ts';

export const NOTE_IMPACT_METRICS = ['average', 'goldShare', 'rms', 'shift', 'stability'] as const;
export type NoteImpactMetric = typeof NOTE_IMPACT_METRICS[number];
export type NoteImpactWindow = 3 | 5 | 10 | 'all';
type Values = Record<NoteImpactMetric, number | null>;
type Position = { entryId: string; time: readonly [number, number] | null; index: number | null };
type ScopedSeries = { series: Series; position: Position; label: string };
export type NoteImpactEvent = {
  id: string;
  note: DiaryNote;
  position: Position | null;
  scope: 'series' | 'training';
  date: string | null;
  context: string;
  conditions: { key: string; label: string }[];
  unavailable: 'standalone' | 'missing-series' | 'conditions' | null;
};
type Session = { position: Position; date: string | null; context: string; series: ScopedSeries[] };
type Sample = { id: string; position: Position; date: string | null; label: string; series: Series[] };
type Candidate = { sample: Sample; certain: boolean };
export type NoteImpactPoint = {
  id: string; date: string | null; label: string; values: Values;
  arrows: number; score: number; gold: number; known: number; rmsKnown: number;
};
type Side = {
  points: NoteImpactPoint[]; trainings: number; arrows: number; known: number; rmsKnown: number; values: Values;
};

function timestamp(value: string | null): number | null {
  if (!value || !/T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

// Imported dates can have placeholder times. Day-only bounds use whole local days.
function timeBounds(entry: DiaryEntry, date: string | null): Position['time'] {
  if (!date) return null;
  const nativeTimes = !entry.source && !entry.nativeArchiveSession;
  const start = nativeTimes ? timestamp(entry.startedAt) : null;
  const end = nativeTimes ? timestamp(entry.practice.savedAt) : null;
  if (start !== null && end !== null) {
    return start <= end ? [start, end] : null;
  }
  const first = new Date(`${date}T00:00:00`);
  if (end !== null && end < first.getTime()) return null;
  const last = new Date(end ?? first.getTime());
  last.setHours(0, 0, 0, 0);
  last.setDate(last.getDate() + 1);
  return [first.getTime(), last.getTime() - 1];
}

function compare(a: Position, b: Position): -1 | 0 | 1 | null {
  if (a.entryId === b.entryId) {
    if (a.index === b.index) return 0;
    if (a.index === null || b.index === null) return null;
    return a.index < b.index ? -1 : 1;
  }
  if (!a.time || !b.time) return null;
  if (a.time[1] < b.time[0]) return -1;
  if (b.time[1] < a.time[0]) return 1;
  return null;
}

function activeImportant(note: DiaryNote): boolean {
  return note.important === true && note.deletedAtMs == null;
}

/** Original rounds identify the boundary and its display number. Samples come only from the filtered projection. */
export function buildNoteImpact(entries: readonly DiaryEntry[], originals: readonly DiaryEntry[], standalone: readonly DiaryNote[] = []) {
  const originalsById = new Map(originals.map(entry => [entry.id, entry]));
  const sessions: Session[] = [];
  const events: NoteImpactEvent[] = [];
  for (const entry of entries) {
    const original = originalsById.get(entry.id) ?? entry;
    if (entry.deletedAt || original.deletedAt || entry.practice.savedAt === null) continue;
    const date = timelineDate(original);
    const position: Position = { entryId: entry.id, time: timeBounds(original, date), index: null };
    const context = entry.title || 'Тренировка';
    const structure = new Map<number, { index: number; label: string }>();
    let index = 0;
    original.practice.rounds.forEach((round, roundIndex) => round.series.forEach((series, seriesIndex) => {
      structure.set(series.id, { index: index++, label: `Раунд ${roundIndex + 1} · серия ${seriesIndex + 1}` });
    }));
    const series = entry.practice.rounds.flatMap(round => round.series.flatMap(item => {
      const location = structure.get(item.id);
      return location && item.shots.length ? [{ series: item, position: { ...position, index: location.index }, label: location.label }] : [];
    }));
    if (!series.length) continue;
    sessions.push({ position, date, context, series });
    for (const note of entry.notes ?? []) {
      if (!activeImportant(note)) continue;
      const seriesBound = note.seriesId !== undefined;
      const matching = series.filter(({ series }) => (!seriesBound || series.id === note.seriesId) &&
        (note.conditionKey === undefined || conditionsKey(series.conditions) === note.conditionKey));
      const location = seriesBound ? matching[0] : undefined;
      const missingSeries = seriesBound && !structure.has(note.seriesId!);
      if (!matching.length && !missingSeries) continue;
      const conditions = new Map<string, string>();
      for (const { series } of matching) {
        const key = progressConditionKey(series.conditions);
        if (key !== null) conditions.set(key, conditionLabel(series.conditions));
      }
      events.push({
        id: JSON.stringify([entry.id, note.id, note.seriesId ?? null, note.conditionKey ?? null]),
        note, scope: seriesBound ? 'series' : 'training',
        position: seriesBound ? location?.position ?? null : position, date,
        context: [context, location?.label ?? (note.conditionKey === undefined ? null : 'Заметка к условиям')].filter(Boolean).join(' · '),
        conditions: [...conditions].map(([key, label]) => ({ key, label })),
        unavailable: missingSeries ? 'missing-series' : conditions.size ? null : 'conditions',
      });
    }
  }
  for (const note of standalone.filter(activeImportant)) {
    events.push({ id: JSON.stringify([null, note.id]), note, scope: 'training', position: null,
      date: note.localDate, context: 'Самостоятельная заметка', conditions: [], unavailable: 'standalone' });
  }
  events.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  return { sessions, events };
}

function measure(sample: Sample): NoteImpactPoint {
  const shots = sample.series.flatMap(series => series.shots);
  const { targetProfileId, targetDiameterMm } = sample.series[0].conditions;
  const profile = getTargetProfile(targetProfileId);
  const geometry = profile && acceptsDiameter(profile, targetDiameterMm) ? hitGeometry(shots, targetDiameterMm) : null;
  const arrows = shots.length;
  const score = shots.reduce((sum, shot) => sum + shot.points, 0);
  const gold = shots.filter(shot => shot.points >= 9).length;
  return {
    id: sample.id, date: sample.date, label: sample.label,
    arrows, score, gold, known: geometry?.known ?? 0, rmsKnown: geometry?.rmsMm == null ? 0 : geometry.known,
    values: { average: score / arrows, goldShare: 100 * gold / arrows, rms: geometry?.rmsMm ?? null,
      shift: geometry?.shiftMm ?? null, stability: sample.position.index === null ? timelineStability(sample.series) : null },
  };
}

function aggregate(samples: Sample[]): Side {
  const points = samples.map(measure);
  const sum = (get: (point: NoteImpactPoint) => number) => points.reduce((total, point) => total + get(point), 0);
  const arrows = sum(point => point.arrows);
  const known = sum(point => point.known);
  const rmsKnown = sum(point => point.rmsKnown);
  const measuredStability = points.filter(point => point.values.stability !== null);
  return {
    points, trainings: new Set(samples.map(sample => sample.position.entryId)).size, arrows, known, rmsKnown,
    values: {
      average: arrows ? sum(point => point.score) / arrows : null,
      goldShare: arrows ? 100 * sum(point => point.gold) / arrows : null,
      rms: rmsKnown ? Math.sqrt(sum(point => point.rmsKnown * (point.values.rms ?? 0) ** 2) / rmsKnown) : null,
      shift: known ? sum(point => point.known * (point.values.shift ?? 0)) / known : null,
      stability: measuredStability.length ? sum(point => point.values.stability ?? 0) / measuredStability.length : null,
    },
  };
}

function selectWindow(candidates: Candidate[], window: NoteImpactWindow, closer: -1 | 1): Sample[] | null {
  const byTime = (a: Candidate, b: Candidate) => {
    const left = a.sample.position, right = b.sample.position;
    return left.entryId === right.entryId ? (left.index ?? 0) - (right.index ?? 0)
      : (left.time?.[0] ?? 0) - (right.time?.[0] ?? 0);
  };
  // Start times only guide iteration. Every selected pair must have a proven order.
  candidates.sort(byTime);
  const nearest = closer === 1 ? candidates.reverse() : candidates;
  const selected: Sample[] = [];
  for (const { sample, certain } of nearest) {
    if (window !== 'all') {
      if (selected.length >= window && selected.every(other => compare(other.position, sample.position) === closer)) continue;
      if (!certain || selected.length >= window) {
        let count = 0;
        for (const other of nearest) {
          if (other.certain && compare(other.sample.position, sample.position) === closer && ++count === window) break;
        }
        if (count === window) continue;
      }
    }
    if (!certain || selected.length && compare(selected.at(-1)!.position, sample.position) !== closer) return null;
    selected.push(sample);
  }
  return closer === 1 ? selected.reverse() : selected;
}

export function compareNoteImpact(
  model: ReturnType<typeof buildNoteImpact>, event: NoteImpactEvent, key: string, window: NoteImpactWindow, stopAtNext: boolean,
) {
  if (!event.position || event.unavailable || !event.conditions.some(condition => condition.key === key)) return null;
  const boundary = event.position;
  const seriesScope = event.scope === 'series';
  const cutoffs = stopAtNext ? model.events.flatMap(other => {
    const position = other.position;
    if (!position || other.unavailable || !other.conditions.some(condition => condition.key === key) ||
      (!seriesScope && position.entryId === boundary.entryId)) return [];
    const later = compare(position, boundary);
    return later === 1 || later === null ? [{ position, later }] : [];
  }) : [];
  const before: Candidate[] = [], after: Candidate[] = [];
  for (const session of model.sessions) {
    const matching = session.series.filter(({ series }) => progressConditionKey(series.conditions) === key);
    if (!matching.length || (!seriesScope && session.position.entryId === boundary.entryId)) continue;
    const samples: Sample[] = seriesScope
      ? matching.map(item => ({ id: JSON.stringify([session.position.entryId, item.series.id, key]),
        position: item.position, date: session.date, label: `${session.context} · ${item.label}`, series: [item.series] }))
      : [{ id: JSON.stringify([session.position.entryId, null, key]),
        position: session.position, date: session.date, label: session.context, series: matching.map(item => item.series) }];
    for (const sample of samples) {
      const relation = compare(sample.position, boundary);
      if (relation === -1 || relation === null) before.push({ sample, certain: relation === -1 });
      if (relation === -1 || relation === 0) continue;
      let eligible: boolean | null = true;
      for (const { position, later } of cutoffs) {
        const toCutoff = !seriesScope && sample.position.entryId === position.entryId
          ? 0 : compare(sample.position, position);
        if (toCutoff === -1) continue;
        if (later === 1 && toCutoff !== null) {
          eligible = false;
          break;
        }
        eligible = null;
      }
      if (eligible !== false) after.push({ sample, certain: relation === 1 && eligible === true });
    }
  }
  const selectedBefore = selectWindow(before, window, 1);
  const selectedAfter = selectWindow(after, window, -1);
  const ambiguous = selectedBefore === null || selectedAfter === null;
  return { ambiguous, hasPossibleCutoff: cutoffs.length > 0,
    before: aggregate(ambiguous ? [] : selectedBefore), after: aggregate(ambiguous ? [] : selectedAfter) };
}

export function noteImpactDelta(metric: NoteImpactMetric, before: number | null, after: number | null) {
  if (before === null || after === null) return null;
  const difference = after - before;
  const value = Math.abs(difference) < 1e-9 ? 0 : difference;
  const direction = value * (metric === 'rms' || metric === 'shift' ? -1 : 1);
  return { value, tone: direction === 0 ? 'neutral' : direction > 0 ? 'positive' : 'negative' } as const;
}
