import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Conditions } from '../src/conditions.ts';
import type { DiaryNote } from '../src/diary-notes.ts';
import { homeInsight } from '../src/home-insight.ts';
import type { DiaryEntry } from '../src/persistence.ts';
import { DEFAULT_PREFERENCES } from '../src/preferences.ts';
import { emptyPractice } from '../src/practice.ts';

const today = '2026-12-06';
const conditions: Conditions = { distanceMeters: 18, targetDiameterMm: 400, targetProfileId: 'wa-indoor-outer-v1',
  equipment: { id: 'kit', name: 'Kit', bow: { name: 'Bow', category: 'recurve' }, arrows: { name: 'Arrows', diameterMm: 6 } } };
const note = (id: string, localDate: string, options: Partial<DiaryNote> = {}): DiaryNote => ({
  id, localDate, body: id, tags: [], place: '', feeling: '', conditions: '', createdAtMs: 2000, updatedAtMs: 3000,
  important: true, ...options,
});
function entry(id: string, day: number, points = 8, notes: DiaryNote[] = [], setup = conditions): DiaryEntry {
  const date = '2026-12-' + String(day).padStart(2, '0');
  return { id, startedAt: date + 'T10:00:00Z', localDate: date, notes,
    practice: { ...emptyPractice(), savedAt: date + 'T11:00:00Z', nextId: 300,
      rounds: [{ id: 1, series: [{ id: 2, conditions: setup, plannedCount: 6,
        shots: Array.from({ length: 6 }, () => ({ points, code: String(points), point: null })) }] }] } };
}
test('home selects the latest active important note without fabricated comparisons', () => {
  const notes = [note('latest', '2026-12-05'), note('future', '2026-12-07'), note('deleted', today, { deletedAtMs: 0 }),
    note('ordinary', today, { important: false })];
  const result = homeInsight([], notes, DEFAULT_PREFERENCES, today);
  assert.equal(result.kind, 'note');
  if (result.kind !== 'note') return;
  assert.equal(result.title, 'latest');
  assert.equal(result.change, undefined);
});
test('home ignores deleted, unfinished and future trainings; empty is honest', () => {
  const removed = { ...entry('deleted', 2, 8, [note('deleted', '2026-12-02')]), deletedAt: '2026-12-03T10:00:00Z' };
  const ongoing = entry('ongoing', 3, 8, [note('ongoing', '2026-12-03')]);
  ongoing.practice.savedAt = null;
  const future = entry('future', 7, 8, [note('future', '2026-12-07')]);
  assert.equal(homeInsight([removed, ongoing, future], [], DEFAULT_PREFERENCES, today).kind, 'empty');
});
test('home only reports a record when a comparable earlier result actually improved', () => {
  const first = entry('first', 1, 8);
  const later = entry('later', 3, 9);
  assert.equal(homeInsight([first], [], DEFAULT_PREFERENCES, today).kind, 'empty');
  const result = homeInsight([first, later], [], DEFAULT_PREFERENCES, today);
  assert.equal(result.kind, 'record');
  if (result.kind !== 'record') return;
  assert.equal(result.entryId, 'later');
  assert.equal(result.improvement, 6);
  assert.equal(homeInsight([first, later], [], { ...DEFAULT_PREFERENCES, hideScores: true }, today).kind, 'empty');
  assert.equal(homeInsight([first, entry('far', 3, 9, [], { ...conditions, distanceMeters: 30 })], [], DEFAULT_PREFERENCES, today).kind, 'empty');
});
test('home reuses comparable three-before and three-after note samples', () => {
  const entries = [entry('a', 1), entry('b', 2), entry('c', 3),
    entry('boundary', 4, 8, [note('technique', '2026-12-04')]),
    entry('d', 5, 9), entry('e', 6, 9), entry('f', 7, 9)];
  const result = homeInsight(entries, [], DEFAULT_PREFERENCES, '2026-12-08');
  assert.equal(result.kind, 'note');
  if (result.kind !== 'note') return;
  assert.equal(result.change?.difference, 1);
  assert.equal(result.change?.beforeCount, 3);
  assert.equal(result.change?.afterCount, 3);
  const hidden = homeInsight(entries, [], { ...DEFAULT_PREFERENCES, disabledStatistics: ['average'] }, '2026-12-08');
  if (hidden.kind === 'note') assert.equal(hidden.change, undefined);
});
test('home does not report note effect with insufficient sample or hidden average', () => {
  const entries = [entry('a', 1), entry('boundary', 2, 8, [note('technique', '2026-12-02')]), entry('b', 3, 9)];
  const result = homeInsight(entries, [], DEFAULT_PREFERENCES, today);
  assert.equal(result.kind, 'note');
  if (result.kind === 'note') assert.equal(result.change, undefined);
  const hidden = homeInsight(entries, [], { ...DEFAULT_PREFERENCES, disabledStatistics: ['average'] }, today);
  assert.equal(hidden.kind, 'note');
  if (hidden.kind === 'note') assert.equal(hidden.change, undefined);
});
