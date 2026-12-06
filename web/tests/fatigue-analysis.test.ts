import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { assessFatigue, fatigueAfterSeriesClose, fatigueStartEndMetrics, fatigueWarningsEnabled } from '../src/fatigue-analysis.ts';
import { createFatigueSessionStore, createFatigueStorageAdapter } from '../src/fatigue-session.ts';
import { createAppStorage, FATIGUE_DATA_KEY } from '../src/app-storage.ts';
import { fatigueIllustrationUrl } from '../src/fatigue-illustration.ts';
import { createHash } from 'node:crypto';
import type { Conditions } from '../src/conditions.ts';
import { advanceSeries, appendShot, currentSeries, emptyPractice } from '../src/practice.ts';
import type { Practice, Series } from '../src/practice.ts';

const conditions: Conditions = { distanceMeters: 18, targetDiameterMm: 400, targetProfileId: 'wa-indoor-outer-v1', equipment: null };
const three = (rms: number, center = 0, score = 9) => [-1, 0, 1].map(offset => ({
  point: { x: (center + offset * rms * Math.sqrt(1.5)) / 200, y: 0 }, points: score, code: String(score),
}));
const stable = Array.from({ length: 6 }, () => 10);
const worse = [...stable, 24, 24, 24, 24];

function practice(spread: number[], seriesLength = 3): Practice {
  const series: Series[] = spread.map((rms, index) => ({
    id: index + 2, conditions: { ...conditions }, plannedCount: seriesLength,
    shots: Array.from({ length: seriesLength / 3 }, () => three(rms)).flat(),
  }));
  return { rounds: [{ id: 1, series }], savedAt: '2026-01-01T00:00:00Z', nextId: series.length + 2,
    roundRule: { unit: 'unlimited', limit: null } };
}

function live(spread = worse) {
  const before = practice(spread);
  before.savedAt = null;
  const closingId = before.rounds[0].series.at(-1)!.id;
  const after = structuredClone(before);
  after.rounds[0].series.push({ id: after.nextId++, conditions, shots: [] });
  return { before, after, closingId };
}

test('stable, improving, and changing scores with unchanged geometry give no signal', () => {
  assert.equal(assessFatigue(practice([...stable, 10, 10, 10, 10])).status, 'no-signal');
  assert.equal(assessFatigue(practice([...stable, 9, 8, 7, 6])).status, 'no-signal');
  const training = practice([...stable, 10, 10, 10, 10]);
  for (const end of training.rounds[0].series.slice(-4)) end.shots = three(10, 0, 5);
  assert.equal(assessFatigue(training).status, 'no-signal');
});

test('sustained deterioration with identical scores produces real window metrics', () => {
  const result = assessFatigue(practice(worse));
  assert.equal(result.status, 'signal');
  if (result.status !== 'signal') return;
  const { base, recent, relativeChangePercent, shiftMm, seriesId } = result.comparison;
  assert.deepEqual([base.seriesCount, base.known, recent.seriesCount, recent.known, seriesId], [6, 18, 4, 12, 11]);
  assert.ok(Math.abs(base.rmsMm - 10) < 1e-8 && Math.abs(recent.rmsMm - 24) < 1e-8);
  assert.ok(Math.abs(relativeChangePercent! - 140) < 1e-8);
  assert.equal(shiftMm, 0);
});

test('recent outlier and ordinary baseline variability do not trigger', () => {
  assert.deepEqual(assessFatigue(practice([...stable, 10, 10, 10, 80])).status, 'no-signal');
  assert.deepEqual(assessFatigue(practice([7, 10, 20, 20, 30, 34, 40, 40, 40, 40])).status, 'no-signal');
});

test('center shift is reported separately and never raises a signal on its own', () => {
  const training = practice([...stable, 10, 10, 10, 10]);
  for (const end of training.rounds[0].series.slice(-4)) end.shots = three(10, 60);
  assert.equal(assessFatigue(training).status, 'no-signal');
  const [comparison] = fatigueStartEndMetrics(training);
  assert.ok(Math.abs(comparison.shiftMm - 60) < 1e-8);
  assert.ok(Math.abs(comparison.base.rmsMm - comparison.recent.rmsMm) < 1e-8);
});

test('condition, format, ID discontinuities and explicit breaks split windows', () => {
  const training = practice(worse);
  for (const end of training.rounds[0].series.slice(-4)) end.conditions.distanceMeters = 30;
  assert.equal(assessFatigue(training).status, 'unavailable');
  const formatChange = practice(worse);
  for (const end of formatChange.rounds[0].series.slice(-4)) {
    end.shots = [...three(24), ...three(24)];
    end.plannedCount = 6;
  }
  assert.equal(assessFatigue(formatChange).status, 'unavailable');
  const removed = practice(worse);
  removed.rounds[0].series.splice(6, 1);
  assert.equal(assessFatigue(removed).status, 'unavailable');
  assert.equal(assessFatigue(practice(worse), [{ seriesId: 8, interrupted: false }]).status, 'unavailable');
  assert.deepEqual(assessFatigue(practice(worse), [{ seriesId: 11, interrupted: true }]),
    { status: 'unavailable', seriesId: 11, reason: 'interrupted-series' });
});

test('changed face profiles and triple layouts split comparisons', () => {
  const training = practice(worse);
  for (const end of training.rounds[0].series.slice(-4)) end.conditions.targetProfileId = 'wa-indoor-full-x-v1';
  assert.equal(assessFatigue(training).status, 'unavailable');
  for (const [index, end] of training.rounds[0].series.entries()) {
    end.conditions.targetProfileId = 'wa-indoor-triple-outer-v1';
    end.shots = end.shots.map((shot, spot) => ({ ...shot, spot: (index < 6 ? spot : 0) as 0 | 1 | 2 }));
  }
  assert.equal(assessFatigue(training).status, 'unavailable');
});

test('six-arrow series stay comparable through a real automatic round advance and a short series starts a new block', async () => {
  const values = new Map<string, string>();
  const store = createFatigueSessionStore({
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  });
  let training = emptyPractice();
  for (const [index, rms] of [10, 10, 10, 10, 10, 10, 24, 24, 24].entries()) {
    const shots = [...three(rms, index < 5 ? 0 : 35), ...three(rms, index < 5 ? 0 : 35)];
    for (const shot of shots.slice(0, index === 8 ? 5 : 6)) training = appendShot(training, shot);
    const closing = currentSeries(training)!.series;
    assert.equal(closing.plannedCount, index === 8 ? 5 : 6);
    const next = advanceSeries(training);
    await store.recordClose('six-arrow', training, next, closing.id, true);
    if (index === 4) {
      assert.equal(next.rounds.length, 2);
      assert.equal(next.rounds[1].id, closing.id + 1);
      assert.equal(currentSeries(next)!.series.id, closing.id + 2);
      assert.deepEqual(currentSeries(next)!.series.conditions, closing.conditions);
    }
    if (index < 7) assert.equal(store.read('six-arrow')?.event, undefined);
    if (index === 7) assert.equal(store.read('six-arrow')?.event?.seriesId, closing.id);
    if (index === 8) assert.deepEqual(assessFatigue(next), {
      status: 'unavailable', seriesId: closing.id, reason: 'insufficient-recent-window',
    });
    training = next;
  }
  assert.ok(values.size);
  const event = store.read('six-arrow')?.event;
  assert.ok(event);
  assert.deepEqual([event.base.seriesCount, event.base.known, event.recent.seriesCount, event.recent.known], [3, 18, 3, 18]);
});

test('five of six known points pass, fewer do not, and pooled RMS uses known-point weights', () => {
  const training = practice([10, 10, 10, 10, 24, 24, 24], 6);
  const [first, , , , , , last] = training.rounds[0].series;
  first.shots[4].point = null;
  last.shots = [...three(30), ...three(30)];
  last.shots[4].point = null;
  const result = assessFatigue(training);
  assert.equal(result.status, 'signal');
  if (result.status === 'signal') {
    assert.deepEqual([result.comparison.base.known, result.comparison.recent.known], [23, 17]);
    const expected = Math.sqrt((12 * 24 ** 2 + 5 * (30 ** 2 * 6 / 5)) / 17);
    assert.ok(Math.abs(result.comparison.recent.rmsMm - expected) < 1e-8);
  }
  last.shots[3].point = null;
  assert.deepEqual(assessFatigue(training), { status: 'unavailable', seriesId: last.id, reason: 'insufficient-coordinates' });
});

test('too few closed series and near-zero baselines fail safely', () => {
  assert.equal(assessFatigue(practice([10, 10, 10])).status, 'unavailable');
  for (const value of [0, .5]) {
    const training = practice([...stable.map(() => value), 24, 24, 24, 24]);
    const result = assessFatigue(training);
    assert.equal(result.status, 'no-signal');
    if (result.status === 'no-signal') assert.equal(result.comparison.relativeChangePercent, null);
  }
});

test('only an explicit live close can raise a notice; disabled, scored edits and open ends do not', () => {
  const { before, after, closingId } = live();
  assert.equal(assessFatigue(before).status, 'unavailable');
  assert.ok(fatigueAfterSeriesClose(before, after, closingId, fatigueWarningsEnabled({ animations: false })));
  assert.equal(fatigueAfterSeriesClose(before, after, closingId, fatigueWarningsEnabled({ animations: true, fatigueWarnings: false })), null);
  const edited = structuredClone(before);
  edited.rounds[0].series[0].shots = three(11);
  assert.equal(fatigueAfterSeriesClose(before, edited, closingId, true), null);
  assert.equal(fatigueAfterSeriesClose(before, after, closingId - 1, true), null);
  assert.equal(fatigueAfterSeriesClose(before, practice(worse), closingId, true), null);
});

test('a session keeps its first snapshot across edits, dismiss and reopen', async () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    async setItem(key: string, value: string) { data.set(key, value); },
  };
  const store = createFatigueSessionStore(storage);
  const { before, after, closingId } = live();
  assert.equal(store.recordClose('local/session', before, after, closingId, false), undefined);
  await store.recordClose('local/session', before, after, closingId, true);
  const recorded = store.read('local/session')?.event;
  assert.ok(recorded);
  const changed = live([...stable, 40, 40, 40, 40]);
  await store.recordClose('local/session', changed.before, changed.after, changed.closingId, true);
  assert.deepEqual(store.read('local/session')?.event, recorded);
  const reopened = createFatigueSessionStore(storage);
  assert.deepEqual(reopened.read('local/session')?.event, recorded);
  assert.equal(reopened.takeEntrance('local/session', true, false), false);
  await reopened.dismiss('local/session');
  const dismissed = createFatigueSessionStore(storage);
  assert.equal(dismissed.read('local/session')?.dismissed, true);
  assert.deepEqual(dismissed.read('local/session')?.event, recorded);
  assert.equal(dismissed.recordClose('local/session', before, after, closingId, true), undefined);
  assert.equal(dismissed.read('other-session')?.dismissed, undefined);
  assert.deepEqual([...data.keys()], ['app.fableshot.fatigue.v1.local%2Fsession']);
});

test('entrance is one-shot and is consumed with motion disabled or reduced', async () => {
  const store = createFatigueSessionStore({ getItem: () => null, setItem: () => {} });
  const { before, after, closingId } = live();
  await store.recordClose('enabled', before, after, closingId, true);
  await store.recordClose('reduced', before, after, closingId, true);
  await store.recordClose('animations-off', before, after, closingId, true);
  assert.equal(store.takeEntrance('enabled', true, false), true);
  assert.equal(store.takeEntrance('enabled', true, false), false);
  assert.equal(store.takeEntrance('reduced', true, true), false);
  assert.equal(store.takeEntrance('reduced', true, false), false);
  assert.equal(store.takeEntrance('animations-off', false, false), false);
  assert.equal(store.takeEntrance('animations-off', true, false), false);
});


test('registered journal record persists and isolates per-entry warnings across reopened stores', async () => {
  const data = new Map<string, string>();
  const source = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
  const make = () => createFatigueSessionStore(createFatigueStorageAdapter(createAppStorage(() => source), FATIGUE_DATA_KEY));
  const store = make();
  const { before, after, closingId } = live();
  await store.recordClose('first', before, after, closingId, true);
  await store.recordClose('second', before, after, closingId, true);
  await store.dismiss('first');
  assert.deepEqual([...data.keys()], [FATIGUE_DATA_KEY]);
  const reopened = make();
  assert.ok(reopened.read('first')?.event);
  assert.equal(reopened.read('first')?.dismissed, true);
  assert.ok(reopened.read('second')?.event);
  assert.equal(reopened.read('second')?.dismissed, undefined);
  assert.equal(reopened.read('third')?.event, undefined);
});

test('approved offline fatigue illustration retains PNG bytes', () => {
  const raw = Buffer.from(fatigueIllustrationUrl.split(',')[1], 'base64');
  assert.equal(createHash('sha256').update(raw).digest('hex'), '5357086c6e54f7abb300671515f5ad12358ead6c38df75814a952009a9ef7426');
});
