import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ROUND_LIMIT, advanceSeries, appendShot, completePractice, currentSeries, deleteRound, deleteSeries,
  emptyPractice, findSeries, newPracticeWithTarget, removeShot, replaceShot, resumePractice, roundShots, startRound, applyConditions, isRoundFull,
  preparePracticeConditionsCorrection,
} from '../src/practice.ts';
import type { Practice } from '../src/practice.ts';
import { DEFAULT_CONDITIONS, MAX_SERIES_ARROWS } from '../src/conditions.ts';
import { scoreOutline, historyOutlineSegments } from '../src/score-appearance.ts';

import { DEFAULT_LENS_SHAFT_GUIDE, DEFAULT_PREFERENCES } from '../src/preferences.ts';
import { DEFAULT_PRACTICE_UI, practiceUiSettings, withPracticeDisplay } from '../src/practice-ui-settings.ts';
import { isDiary } from '../src/persistence.ts';
import { progressConditionKey } from '../src/progress-scoring.ts';

const nine = { point: { x: .17, y: 0 }, points: 9, code: '9' };
const ten = { point: { x: 0, y: 0 }, points: 10, code: '10' };
const miss = { point: null, points: 0, code: 'M' };
const savedAt = '2026-11-11T10:00:00.000Z';

test('series target keeps the default without history and uses the existing arrow capacities', () => {
  const practice = emptyPractice();
  assert.equal(newPracticeWithTarget(practice, undefined), practice);
  const shortRound = applyConditions(practice, DEFAULT_CONDITIONS, { unit: 'arrows', limit: 2 });
  const targeted = newPracticeWithTarget(shortRound, 6);
  assert.equal(currentSeries(targeted)!.series.initialTargetCount, 2);
  assert.deepEqual(currentSeries(targeted)!.series.shots, []);
  assert.equal(isDiary({ version: 1, entries: [{ id: 'targeted', startedAt: savedAt, practice: targeted }] }), true);
  const unlimited = applyConditions(practice, DEFAULT_CONDITIONS, { unit: 'unlimited', limit: null });
  assert.equal(currentSeries(newPracticeWithTarget(unlimited, MAX_SERIES_ARROWS + 1))!.series.initialTargetCount,
    MAX_SERIES_ARROWS);
});

test('resuming a training keeps its original target and actual shots', () => {
  const first = newPracticeWithTarget(emptyPractice(), 6);
  assert.equal(newPracticeWithTarget(resumePractice(first), 8), first);
  const active = appendShot(first, miss);
  const resumed = resumePractice(completePractice(active, savedAt));
  assert.equal(newPracticeWithTarget(resumed, 8), resumed);
  assert.equal(resumed.rounds[0].series[0].initialTargetCount, 6);
  assert.deepEqual(resumed.rounds[0].series[0].shots, [miss]);
  assert.equal(currentSeries(advanceSeries(active))!.series.initialTargetCount, undefined);
  const legacy = appendShot(emptyPractice(), ten);
  assert.equal(newPracticeWithTarget(legacy, 8), legacy);
});

test('history groups adjacent score colors and preserves their proportions', () => {
  const shots = [7, 8, 9, 10, 10].map(points => ({ ...nine, points }));
  const segments = historyOutlineSegments(shots, true);
  assert.deepEqual(segments.map(({score, share}) => [score, share]), [[7,.4],[9,.2],[10,.4]]);
  assert.equal(segments[1].color, segments[2].color);
  assert.deepEqual(historyOutlineSegments(shots, false), []);
});

test('a ten has a separate outline color alongside nines', () => {
  const paint = scoreOutline([nine, nine, nine, ten], true);
  assert.match(paint ?? '', /outline-nine\) 0% 75%.*outline-ten\) 75% 100%/);
  assert.equal(scoreOutline([ten], true), 'conic-gradient(var(--score-outline-ten) 0% 100%)');
  assert.equal(scoreOutline([ten], false), undefined);
});

test('correcting saved conditions keeps the series and rescoring uses the new shaft geometry', () => {
  const old = completePractice(appendShot(appendShot(emptyPractice(), { point: { x: .113, y: 0 }, points: 10, code: '10' }), miss), savedAt);
  const corrected = preparePracticeConditionsCorrection(old, { distanceMeters: 30, targetDiameterMm: 600 });
  assert.equal(corrected.practice.savedAt, savedAt);
  assert.equal(corrected.practice.nextId, old.nextId);
  const [rescored, preservedMiss] = currentSeries(corrected.practice)!.series.shots;
  assert.equal(rescored.points, 9);
  assert.deepEqual(rescored.point, { x: .113, y: 0 });
  assert.equal(rescored.originalMark?.points, 10);
  assert.deepEqual(preservedMiss, miss);
  assert.deepEqual(corrected.preview, { before: 10, after: 9, preservedScores: 1 });
  const patch = { targetProfileId: 'wa-indoor-triple-outer-v1' };
  assert.throws(() => preparePracticeConditionsCorrection(old, patch), /сопоставление попаданий/);
  const seriesId = currentSeries(old)!.series.id;
  const triple = preparePracticeConditionsCorrection(old, patch, { [`spot-${seriesId}-0`]: '3' });
  assert.equal(currentSeries(triple.practice)!.series.shots[0].spot, 2);
  const single = preparePracticeConditionsCorrection(triple.practice, { targetProfileId: DEFAULT_CONDITIONS.targetProfileId }, { 'merge-spots': 'Перенести' });
  assert.equal(currentSeries(single.practice)!.series.shots[0].spot, undefined);
  assert.equal(currentSeries(single.practice)!.series.shots[0].originalMark?.profileId, DEFAULT_CONDITIONS.targetProfileId);
});

test('physical numbers are unique in one series, reusable in the next and checked against the saved set', () => {
  const conditions = { ...DEFAULT_CONDITIONS, equipment: {
    id: 'kit', name: 'Комплект', bow: { name: 'Лук', category: null },
    arrows: { id: 'shafts', name: 'Стрелы', diameterMm: null, numberedCount: 6 },
  } };
  const practice = applyConditions(emptyPractice(), conditions);
  const seriesId = currentSeries(practice)!.series.id;
  const first = appendShot(practice, { ...ten, physicalArrowNumber: 4 });
  assert.throws(() => appendShot(first, { ...miss, physicalArrowNumber: 4 }), /уже записан/);
  assert.throws(() => replaceShot(first, seriesId, 0, { ...ten, physicalArrowNumber: 7 }), /отсутствует/);
  const off = applyConditions(first, conditions, undefined, false);
  assert.equal(off.numberedArrows, false);
  assert.equal(off.rounds, first.rounds);
  const next = appendShot(advanceSeries(off), { ...miss, physicalArrowNumber: 4 });
  const edited = replaceShot(completePractice(next, savedAt), seriesId, 0, { ...ten, physicalArrowNumber: 5 });
  assert.equal(edited.rounds[0].series[0].shots[0].physicalArrowNumber, 5);
  assert.equal(edited.rounds[0].series[1].shots[0].physicalArrowNumber, 4);
});

function appendMany(practice: Practice, count: number): Practice {
  return Array.from({ length: count }, () => nine).reduce(appendShot, practice);
}

test('series may exceed three arrows and a round advances only after the next action', () => {
  const first = appendMany(emptyPractice(), 4);
  const next = advanceSeries(first);
  assert.equal(next.rounds.length, 1);
  assert.equal(next.rounds[0].series[0].shots.length, 4);
  assert.equal(advanceSeries(next), next);
  const almostFull = appendMany(next, ROUND_LIMIT - 5);
  const full = appendShot(almostFull, miss);
  assert.equal(roundShots(full.rounds[0]).length, ROUND_LIMIT);
  assert.equal(full.rounds.length, 1);
  assert.equal(currentSeries(full)?.series.shots.at(-1), miss);
  assert.equal(appendShot(full, nine), full);

  const advanced = advanceSeries(full);
  assert.equal(advanced.rounds.length, 2);
  assert.equal(advanced.rounds[0], full.rounds[0]);
  assert.deepEqual(currentSeries(advanced)?.series.shots, []);
});

test('manual next round removes the empty tail and cannot create empty rounds repeatedly', () => {
  const withShots = appendShot(emptyPractice(), nine);
  const emptyTail = advanceSeries(withShots);
  const next = startRound(emptyTail);
  assert.equal(next.rounds.length, 2);
  assert.deepEqual(next.rounds[0], withShots.rounds[0]);
  assert.equal(next.rounds[1].series.length, 1);
  assert.notEqual(currentSeries(next)?.series.id, currentSeries(emptyTail)?.series.id);
  assert.equal(startRound(next), next);
  assert.equal(startRound(withShots).rounds[0], withShots.rounds[0]);
});

test('completion drops the empty tail and resumes in the correct series or round', () => {
  const empty = emptyPractice();
  assert.equal(completePractice(empty, savedAt), empty);
  const withShot = appendShot(empty, nine);
  const emptySeries = advanceSeries(withShot);
  const completed = completePractice(emptySeries, savedAt);
  assert.equal(completed.savedAt, savedAt);
  assert.deepEqual(completed.rounds, withShot.rounds);
  assert.equal(appendShot(completed, miss), completed);
  const resumed = resumePractice(completed);
  assert.equal(resumed.savedAt, null);
  assert.equal(resumed.rounds.length, 1);
  assert.equal(resumed.rounds[0].series.length, 2);
  assert.deepEqual(currentSeries(resumed)?.series.shots, []);

  const full = completePractice(appendMany(emptyPractice(), ROUND_LIMIT), savedAt);
  const resumedFull = resumePractice(full);
  assert.equal(resumedFull.rounds.length, 2);
  assert.equal(resumedFull.rounds[0], full.rounds[0]);
  assert.deepEqual(currentSeries(resumedFull)?.series.shots, []);

  const emptyRound = startRound(withShot);
  assert.deepEqual(completePractice(emptyRound, savedAt).rounds, withShot.rounds);
});

test('editing and deleting in a past round preserves the later round boundary', () => {
  const first = appendMany(emptyPractice(), ROUND_LIMIT);
  const firstSeries = currentSeries(first)!.series.id;
  const active = appendShot(advanceSeries(first), ten);
  const edited = replaceShot(active, firstSeries, 1, miss);
  assert.equal(findSeries(edited, firstSeries)?.series.shots[1], miss);
  assert.equal(roundShots(edited.rounds[0]).length, ROUND_LIMIT);
  const removed = removeShot(edited, firstSeries, 1);
  assert.equal(roundShots(removed.rounds[0]).length, ROUND_LIMIT - 1);
  assert.equal(removed.rounds[1], active.rounds[1]);
  assert.equal(replaceShot(removed, firstSeries, -1, ten), removed);
  assert.equal(removeShot(removed, firstSeries, 1_000), removed);
});

test('deleting the active series or round leaves a fresh place for entry', () => {
  const first = appendShot(emptyPractice(), ten);
  const second = appendShot(advanceSeries(first), miss);
  const current = currentSeries(second)!;
  const afterDelete = deleteSeries(second, current.series.id);
  assert.equal(afterDelete.rounds[0].id, current.round.id);
  assert.equal(afterDelete.rounds[0].series[0], first.rounds[0].series[0]);
  assert.equal(findSeries(afterDelete, current.series.id), null);
  assert.deepEqual(currentSeries(afterDelete)?.series.shots, []);

  const newRound = startRound(second);
  const activeRound = currentSeries(newRound)!.round.id;
  const withoutRound = deleteRound(newRound, activeRound);
  assert.equal(withoutRound.rounds[0], second.rounds[0]);
  assert.notEqual(currentSeries(withoutRound)?.round.id, activeRound);
  assert.deepEqual(currentSeries(withoutRound)?.series.shots, []);
});

test('deleting the only saved hit leaves a new unsaved practice', () => {
  const saved = completePractice(appendShot(emptyPractice(), ten), savedAt);
  const seriesId = currentSeries(saved)!.series.id;
  const removed = removeShot(saved, seriesId, 0);
  assert.equal(removed.savedAt, null);
  assert.equal(findSeries(removed, seriesId), null);
  assert.deepEqual(currentSeries(removed)?.series.shots, []);
});

test('a series-limited round remains editable until explicitly advancing from its last series', () => {
  let practice = applyConditions(emptyPractice(), DEFAULT_CONDITIONS, { unit: 'series', limit: 2 });
  practice = appendShot(practice, ten);
  assert.equal(isRoundFull(practice), false);
  practice = advanceSeries(practice);
  assert.equal(isRoundFull(practice), false);
  practice = appendShot(practice, nine);
  assert.equal(isRoundFull(practice), true);
  practice = appendShot(practice, miss);
  assert.equal(currentSeries(practice)?.series.shots.length, 2);
  const next = advanceSeries(practice);
  assert.equal(next.rounds.length, 2);
  assert.equal(isRoundFull(next), false);
});

test('a custom arrow limit blocks extra entries while unlimited rounds remain open', () => {
  let limited = applyConditions(emptyPractice(), DEFAULT_CONDITIONS, { unit: 'arrows', limit: 2 });
  limited = appendShot(appendShot(limited, ten), miss);
  assert.equal(isRoundFull(limited), true);
  assert.equal(appendShot(limited, nine), limited);
  let unlimited = applyConditions(emptyPractice(), DEFAULT_CONDITIONS, { unit: 'unlimited', limit: null });
  unlimited = appendMany(unlimited, 35);
  assert.equal(isRoundFull(unlimited), false);
  assert.equal(roundShots(unlimited.rounds[0]).length, 35);
});

test('changing conditions freezes the earlier series snapshot and inherits new conditions in later rounds', () => {
  const base = appendShot(emptyPractice(), nine);
  const original = currentSeries(base)!.series;
  const changedConditions = { ...DEFAULT_CONDITIONS, distanceMeters: 30 };
  const changed = applyConditions(base, changedConditions);
  assert.equal(changed.rounds.length, 1);
  assert.equal(changed.rounds[0].series.length, 2);
  assert.equal(changed.rounds[0].series[0], original);
  assert.deepEqual(original.conditions, DEFAULT_CONDITIONS);
  changedConditions.distanceMeters = 50;
  assert.equal(currentSeries(changed)!.series.conditions.distanceMeters, 30);
  const laterRound = startRound(appendShot(changed, ten));
  assert.equal(currentSeries(laterRound)!.series.conditions.distanceMeters, 30);
  const forbidden = applyConditions(laterRound, DEFAULT_CONDITIONS, { unit: 'arrows', limit: 60 });
  assert.equal(forbidden, laterRound);
});

test('applying new conditions at the arrow boundary opens a round and changing a blank series retains its id', () => {
  const withLimit = applyConditions(emptyPractice(), DEFAULT_CONDITIONS, { unit: 'arrows', limit: 1 });
  const full = appendShot(withLimit, nine);
  const next = applyConditions(full, { ...DEFAULT_CONDITIONS, distanceMeters: 50 });
  assert.equal(next.rounds.length, 2);
  assert.equal(next.rounds[0], full.rounds[0]);
  const id = currentSeries(next)!.series.id;
  const edited = applyConditions(next, { ...DEFAULT_CONDITIONS, distanceMeters: 10 });
  assert.equal(currentSeries(edited)!.series.id, id);
  assert.equal(edited.rounds.length, 2);
  assert.equal(currentSeries(edited)!.series.conditions.distanceMeters, 10);
});

test('practice display overrides legacy defaults and survives persistence without touching shots or condition keys', () => {
  const legacy = { ...DEFAULT_PREFERENCES, hideScores: true, tripleAutoAdvance: true, tripleOrder: [2, 1, 0] as const };
  const practice = appendShot(emptyPractice(), nine);
  assert.deepEqual(practiceUiSettings(practice, legacy, false), {
    hideScores: true, showFocus: false, tripleAutoAdvance: true, tripleOrder: [2, 1, 0],
  });
  const newPractice = withPracticeDisplay(emptyPractice(), { uiSettings: DEFAULT_PRACTICE_UI });
  assert.deepEqual(practiceUiSettings(newPractice, legacy, false), DEFAULT_PRACTICE_UI);

  const changed = withPracticeDisplay(practice, {
    uiSettings: { ...DEFAULT_PRACTICE_UI, hideScores: true, showFocus: false },
    lensShaftGuide: { ...DEFAULT_LENS_SHAFT_GUIDE, enabled: true },
  });
  const series = currentSeries(practice)!.series;
  const edited = currentSeries(changed)!.series;
  assert.equal(changed.rounds, practice.rounds);
  assert.equal(edited.shots[0], nine);
  assert.equal(progressConditionKey(edited.conditions), progressConditionKey(series.conditions));
  const envelope = (practice: unknown) => ({ version: 1, entries: [{ id: 'settings-test', startedAt: savedAt, practice }] });
  const reloaded = JSON.parse(JSON.stringify(envelope(changed)));
  assert(isDiary(reloaded));
  assert.deepEqual(reloaded.entries[0].practice, changed);
  assert(isDiary(envelope(practice)));
  assert(!isDiary(envelope({ ...changed, uiSettings: { ...changed.uiSettings, showFocus: 'off' } })));
  assert(!isDiary(envelope({ ...changed, lensShaftGuide: { ...changed.lensShaftGuide, actualDistanceMeters: 0 } })));
});
