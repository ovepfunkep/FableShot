import assert from 'node:assert/strict';
import { test } from 'node:test';
import { elapsedTrainingTime, finishTrainingTime, formatTrainingTime, isTrainingTime, recordTrainingShot,
  resetEmptyTrainingTime, startTrainingTime, stopTrainingTime } from '../src/training-time.ts';
import { appendShot, currentSeries, emptyPractice, removeShot } from '../src/practice.ts';
import { isDiary } from '../src/persistence.ts';
import type { DiaryEntry } from '../src/persistence.ts';
import type { Shot } from '../src/target.ts';

const opened = '2026-12-05T09:00:00.000Z';
const first = '2026-12-07T01:00:00.000Z';
const second = '2026-12-08T02:00:00.000Z';
const miss: Shot = { points: 0, code: 'M', point: null };
const draft = (): DiaryEntry => ({ id: 'timed', createdAt: opened, startedAt: opened, practice: emptyPractice() });
const append = (entry: DiaryEntry, at: string) => recordTrainingShot(entry, appendShot(entry.practice, miss), Date.parse(at));

test('first shot starts at the time of input after 40 hours, with timing stored only on the entry', () => {
  const timed = append(draft(), first);
  assert.equal(timed.createdAt, opened);
  assert.equal(timed.startedAt, first);
  assert.equal(timed.trainingTime!.endedAt, first);
  assert.equal(elapsedTrainingTime(timed.trainingTime!, Date.parse(first) + 60_000), 0);
  assert.equal(Object.hasOwn(currentSeries(timed.practice)!.series.shots[0], 'timing'), false);
  assert.equal(isDiary({ version: 1, entries: [timed] }), true);
  assert.equal(isTrainingTime({ ...timed.trainingTime, endedAt: 'bad' }, true), false);
  const empty = resetEmptyTrainingTime({ ...timed,
    practice: removeShot(timed.practice, currentSeries(timed.practice)!.series.id, 0) });
  assert.equal(empty.trainingTime, undefined);
  assert.equal(append(empty, second).startedAt, second);
});

test('each shot updates the end, but pausing and later finishing do not add time after the last shot', () => {
  let timed = append(draft(), first);
  timed = { ...timed, trainingTime: stopTrainingTime(timed.trainingTime!, Date.parse(first) + 60_000) };
  timed = { ...timed, trainingTime: startTrainingTime(Date.parse(second) - 30_000, timed.trainingTime) };
  timed = append(timed, second);
  assert.equal(timed.startedAt, first);
  assert.equal(timed.trainingTime!.endedAt, second);
  const finish = Date.parse(second) + 3_600_000;
  assert.equal(elapsedTrainingTime(timed.trainingTime!, finish), 90_000);
  const saved = finishTrainingTime(timed.trainingTime!, finish);
  assert.equal(saved.closedMs, 90_000);
  assert.equal(saved.endedAt, second);
  assert.equal(saved.activeSinceMs, null);
  assert.equal(isTrainingTime(saved, false), true);
});

test('already recorded arrows without a timer preserve the previous start when more arrows are added', () => {
  const legacy = { ...draft(), practice: appendShot(draft().practice, miss) };
  const entry = append(legacy, second);
  assert.equal(entry.startedAt, opened);
  assert.equal(entry.trainingTime?.endedAt, second);
  assert.equal(entry.trainingTime?.partial, true);
});

test('resuming counts the new interval and excludes the gap after completion', () => {
  const first = stopTrainingTime(startTrainingTime(1000), 61_000);
  const resumed = startTrainingTime(3_600_000, first, true);
  assert.equal(elapsedTrainingTime(resumed, 3_720_000), 180_000);
  const complete = stopTrainingTime(resumed, 3_720_000);
  assert.equal(complete.partial, false);
  assert.equal(formatTrainingTime(complete.closedMs!), '3 мин');
  assert.equal(isTrainingTime(complete, false), true);
  assert.equal(isTrainingTime(resumed, false), false);
});

test('resuming an older entry and a reversed clock preserve only measured intervals', () => {
  const resumed = startTrainingTime(2000, undefined, true);
  assert.deepEqual(stopTrainingTime(resumed, 1000), { closedMs: null, activeSinceMs: null, partial: true });
  assert.equal(stopTrainingTime(resumed, 12_000).closedMs, 10_000);
});
