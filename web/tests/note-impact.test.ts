import assert from 'node:assert/strict';
import { test } from 'node:test';
import { conditionsKey } from '../src/composite-scoring.ts';
import type { Conditions } from '../src/conditions.ts';
import type { DiaryNote } from '../src/diary-notes.ts';
import { buildNoteImpact, compareNoteImpact, noteImpactDelta } from '../src/note-impact.ts';
import type { DiaryEntry } from '../src/persistence.ts';
import { emptyPractice } from '../src/practice.ts';
import type { Series } from '../src/practice.ts';
import { DEFAULT_PROGRESS_FILTERS, filterProgressEntries, summarizeProgress } from '../src/progress-timeline.ts';
import { progressConditionKey } from '../src/progress-scoring.ts';

const conditions: Conditions = { distanceMeters: 18, targetDiameterMm: 400, targetProfileId: 'wa-indoor-outer-v1',
  equipment: { id: 'kit', name: 'Kit', bow: { name: 'Bow', category: 'recurve' }, arrows: { name: 'Arrows', diameterMm: 6 } } };
const far = { ...conditions, distanceMeters: 30 };
const key = progressConditionKey(conditions)!;
const note = (id = 'event', scope: Partial<DiaryNote> = {}): DiaryNote => ({
  id, localDate: '2026-12-01', body: 'Замечание', tags: [], place: '', feeling: '', conditions: '',
  createdAtMs: 2000, updatedAtMs: 3000, important: true, ...scope,
});
const series = (id: number, scores: number[], setup = conditions, coordinates: number[] = []): Series => ({
  id, conditions: setup, plannedCount: scores.length, shots: scores.map((points, index) => ({
    points, code: points ? String(points) : 'M', point: coordinates[index] === undefined ? null : { x: coordinates[index], y: 0 },
  })),
});
function entry(id: string, day: number, rows: Series[], notes: DiaryNote[] = []): DiaryEntry {
  const date = `2026-11-${String(day).padStart(2, '0')}`;
  return { id, startedAt: `${date}T10:00:00Z`, localDate: date, notes,
    practice: { ...emptyPractice(), savedAt: `${date}T11:00:00Z`, nextId: 300, rounds: [{ id: 1, series: rows }] } };
}
const close = (actual: number | null, expected: number) => assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9);

test('training boundary uses the linked entry and scores every selected arrow, including misses', () => {
  const entries = [
    entry('a', 1, [series(2, [0])]), entry('b', 2, [series(2, [9, 9, 9])]),
    entry('boundary', 3, [series(2, [1])], [note()]),
    entry('c', 4, [series(2, [10, 10])]), entry('d', 5, [series(2, [8])]),
  ];
  const model = buildNoteImpact(entries, entries);
  const impact = compareNoteImpact(model, model.events[0], key, 3, false)!;
  assert.equal(impact.ambiguous, false);
  assert.equal(impact.before.trainings, 2);
  assert.equal(impact.before.arrows, 4);
  assert.equal(impact.after.arrows, 3);
  close(impact.before.values.average, 27 / 4);
  close(impact.after.values.average, 28 / 3);
  close(impact.before.values.goldShare, 75);
  close(noteImpactDelta('goldShare', impact.before.values.goldShare, impact.after.values.goldShare)!.value, 200 / 3 - 75);
  assert.equal(impact.after.values.rms, null);
  assert.equal(impact.after.values.shift, null);
  assert.equal(impact.after.known, 0);
});

test('RMS uses measured arrows within each training and shift weights known centers without cancellation', () => {
  const entries = [
    entry('a', 1, [series(2, [9, 9, 9], conditions, [-.1, -.1, -.1])]),
    entry('b', 2, [series(2, [9, 9, 9, 9], conditions, [.1, .1, .2, .2])]),
    entry('missing', 3, [series(2, [9, 9])]),
    entry('event', 4, [series(2, [9])], [note()]),
    entry('after', 5, [series(2, [9], conditions, [.02])]),
  ];
  const model = buildNoteImpact(entries, entries);
  const { before, after } = compareNoteImpact(model, model.events[0], key, 'all', false)!;
  assert.equal(before.arrows, 9);
  assert.equal(before.rmsKnown, 7);
  close(before.values.rms, Math.sqrt(4 * 10 ** 2 / 7));
  close(before.values.shift, (3 * 20 + 4 * 30) / 7);
  const [geometry] = summarizeProgress(entries.slice(0, 3)).geometry;
  close(before.values.rms, geometry.withinRms!);
  close(before.values.shift, geometry.meanShift!);
  assert.equal(after.rmsKnown, 0);
  assert.equal(after.values.rms, null);
  close(after.values.shift, 4);
  assert.equal(noteImpactDelta('shift', before.values.shift, after.values.shift)?.tone, 'positive');
  assert.equal(noteImpactDelta('rms', 5, 5)?.tone, 'neutral');
});

test('series use round order across sessions, exclude the boundary, and stop at the next matching event', () => {
  const entries = [
    entry('before', 1, [series(2, [7])]),
    entry('event', 2, [series(80, [8]), series(4, [1]), series(10, [9]), series(2, [10])], [
      note('first', { seriesId: 4, conditionKey: conditionsKey(conditions) }),
      note('next', { seriesId: 2 }), note('deleted', { seriesId: 10, deletedAtMs: 0 }),
      note('missing', { seriesId: 200 }),
    ]),
    entry('after', 3, [series(2, [10])]),
  ];
  const model = buildNoteImpact(entries, entries);
  const selected = model.events.find(event => event.note.id === 'first')!;
  const full = compareNoteImpact(model, selected, key, 'all', false)!;
  assert.deepEqual(full.before.points.map(point => point.values.average), [7, 8]);
  assert.deepEqual(full.after.points.map(point => point.values.average), [9, 10, 10]);
  assert.equal(full.after.trainings, 2);
  const bounded = compareNoteImpact(model, selected, key, 'all', true)!;
  assert.deepEqual(bounded.after.points.map(point => point.values.average), [9]);
  assert.equal(model.events.some(event => event.note.id === 'deleted'), false);
  const missing = model.events.find(event => event.note.id === 'missing')!;
  assert.equal(missing.unavailable, 'missing-series');
  assert.equal(compareNoteImpact(model, missing, key, 'all', false), null);
});

test('mixed conditions require a cohort and filtering cannot recover excluded samples or boundaries', () => {
  const entries = [
    entry('far', 1, [series(2, [10], far)]),
    entry('before', 2, [series(2, [7])]),
    entry('event', 3, [series(2, [1]), series(5, [1], far)], [note(), note('far-only', { seriesId: 5 })]),
    entry('after', 4, [series(2, [9])]),
    { ...entry('trash', 5, [series(2, [10])], [note('trash')]), deletedAt: '2026-11-06T00:00:00Z' },
  ];
  const all = buildNoteImpact(entries, entries);
  const event = all.events.find(item => item.note.id === 'event')!;
  assert.equal(event.conditions.length, 2);
  assert.equal(compareNoteImpact(all, event, '', 5, false), null);
  const scoped = filterProgressEntries(entries, { ...DEFAULT_PROGRESS_FILTERS, distance: '18', sessionIds: ['before', 'event', 'trash'] }, '2026-12-01');
  const model = buildNoteImpact(scoped, entries, [note('standalone')]);
  assert.deepEqual(model.events.map(item => item.note.id), ['standalone', 'event']);
  const selected = model.events[1];
  assert.equal(selected.conditions.length, 1);
  const impact = compareNoteImpact(model, selected, key, 5, false)!;
  assert.equal(impact.before.arrows, 1);
  assert.equal(impact.after.values.average, null);
  assert.equal(model.events[0].unavailable, 'standalone');
});

test('nearest samples are selected without ID ordering and overlapping or same-day date-only sessions are ambiguous', () => {
  const rows = [series(2, [9])];
  const center = entry('center', 10, rows, [note()]);
  const entries = [center, ...[5, 4, 3, 2, 1].map(day => entry(`before-${day}`, day, rows)), entry('after', 11, rows)];
  const model = buildNoteImpact(entries, entries);
  const impact = compareNoteImpact(model, model.events[0], key, 3, false)!;
  assert.deepEqual(impact.before.points.map(point => point.date), ['2026-11-03', '2026-11-04', '2026-11-05']);
  const uncertain = { ...entry('aaa', 10, rows), startedAt: '2026-11-10' };
  const overlapping = buildNoteImpact([...entries, uncertain], entries);
  assert.equal(compareNoteImpact(overlapping, overlapping.events[0], key, 3, false)?.ambiguous, true);
});

test('ambiguous older and newer results outside a full window do not suppress the comparison', () => {
  const rows = [series(2, [9])];
  const entries = [
    { ...entry('old-a', 1, rows), startedAt: '2026-11-01' },
    entry('old-b', 1, rows),
    ...[4, 5, 6].map(day => entry(`before-${day}`, day, rows)),
    entry('center', 10, rows, [note()]),
    ...[11, 12, 13].map(day => entry(`after-${day}`, day, rows)),
    { ...entry('late-a', 19, rows, [note('late')]), startedAt: '2026-11-19' },
    entry('late-b', 19, rows, [note('later')]),
  ];
  const model = buildNoteImpact(entries, entries);
  const selected = model.events.find(event => event.note.id === 'event')!;
  const nearest = compareNoteImpact(model, selected, key, 3, true)!;
  assert.equal(nearest.ambiguous, false);
  assert.equal(nearest.before.trainings, 3);
  assert.equal(nearest.after.trainings, 3);
  assert.equal(compareNoteImpact(model, selected, key, 'all', false)?.ambiguous, true);
});

test('import placeholders do not order same-day sessions, and a native completion may span days', () => {
  const rows = [series(2, [9])];
  const selected = entry('event', 10, rows, [note()]);
  const imported = { ...entry('import', 10, rows), nativeArchiveSession: 'archive-1', startedAt: '2026-11-10T02:00:00Z' };
  const spanning = { ...entry('spanning', 9, rows), startedAt: '2026-11-09',
    practice: { ...selected.practice, savedAt: '2026-11-10T18:00:00Z' } };
  for (const other of [imported, spanning]) {
    const model = buildNoteImpact([other, selected], [other, selected]);
    assert.equal(compareNoteImpact(model, model.events[0], key, 'all', false)?.ambiguous, true);
  }
});

test('training and series cutoffs use their actual scope on the same day', () => {
  const rows = [series(2, [8]), series(3, [9]), series(4, [10])];
  const first = entry('first', 10, rows, [note('series', { seriesId: 2 }), note('training')]);
  const later = { ...entry('later', 10, rows, [note('cutoff', { seriesId: 3 })]),
    startedAt: '2026-11-10T12:00:00Z', practice: { ...first.practice, savedAt: '2026-11-10T13:00:00Z' } };
  const entries = [entry('earlier', 9, rows), first, later];
  const model = buildNoteImpact(entries, entries);
  const training = model.events.find(event => event.note.id === 'training')!;
  const selectedSeries = model.events.find(event => event.note.id === 'series')!;
  assert.equal(compareNoteImpact(model, training, key, 'all', false)?.after.arrows, 3);
  assert.equal(compareNoteImpact(model, training, key, 'all', true)?.after.arrows, 0);
  assert.equal(compareNoteImpact(model, selectedSeries, key, 'all', true)?.ambiguous, true);
  const laterTraining = { ...later, notes: [note('cutoff-training')] };
  const seriesOnly = buildNoteImpact([entries[0], { ...first, notes: [selectedSeries.note] }, laterTraining], entries);
  assert.equal(compareNoteImpact(seriesOnly, seriesOnly.events.find(event => event.note.id === 'series')!, key, 'all', true)?.ambiguous, true);
});

test('event and sample identities retain original series IDs and compatibility through projections', () => {
  const entries = [entry('entry', 1, [series(7, [10], far), series(6, [9]), series(4, [8])],
    [note('event', { seriesId: 4, conditionKey: conditionsKey(conditions) })])];
  const all = buildNoteImpact(entries, entries);
  const projected = buildNoteImpact(filterProgressEntries(entries, { ...DEFAULT_PROGRESS_FILTERS, distance: '18' }, '2026-11-02'), entries);
  assert.equal(projected.events[0].id, all.events[0].id);
  assert.deepEqual(JSON.parse(projected.events[0].id), ['entry', 'event', 4, conditionsKey(conditions)]);
  assert.match(projected.events[0].context, /серия 3/);
  const impact = compareNoteImpact(projected, projected.events[0], key, 'all', false)!;
  assert.deepEqual(JSON.parse(impact.before.points[0].id), ['entry', 6, key]);
});
