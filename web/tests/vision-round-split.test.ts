import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CONDITIONS } from '../src/conditions.ts';
import type { Diary } from '../src/persistence.ts';
import { advanceSeries, appendShot, applyConditions, emptyPractice } from '../src/practice.ts';
import { commitVisionReview, visionSnapshot } from '../src/vision/commit.ts';
import type { DraftMark } from '../src/vision/review.ts';

const conditions = { ...DEFAULT_CONDITIONS, equipment: {
  id: 'kit', name: 'Kit', bow: { name: 'Bow', category: null },
  arrows: { id: 'arrows', name: 'Arrows', diameterMm: 6, numberedCount: 6 },
} };
const marks: DraftMark[] = [.05, .25, .45].map((x, i) => ({
  id: String(i), point: { x, y: 0 }, region: null, uncertaintyRadius: null,
  frame: null, state: 'confirmed', miss: false, number: i === 1 ? 2 : 1,
}));
const miss = { point: null, points: 0, code: 'M' };
function diary(): Diary {
  const practice = applyConditions(emptyPractice(), conditions, { unit: 'arrows', limit: 3 });
  return { version: 1, entries: [{ id: 'entry', startedAt: '2026-12-08T00:00:00Z',
    practice: advanceSeries(appendShot(practice, miss)) }] };
}

test('round split explicitly assigns impacts, shares one image and writes both rounds once', async () => {
  let stored = diary();
  let writes = 0;
  const snapshot = visionSnapshot(stored, stored.entries[0])!;
  assert.equal(snapshot.roundSplitSlotCount, 2);
  assert.equal(snapshot.nextRoundCapacity, 3);
  const photo = { seriesId: snapshot.seriesId, capturedAt: 1, jpeg: 'data:image/jpeg;base64,/9j/', liked: false };
  const write: Parameters<typeof commitVisionReview>[2] = async change => {
    const next = change(stored);
    if (stored !== next) writes++;
    stored = next;
    return true;
  };
  const commit = () => commitVisionReview(snapshot, [...marks].reverse(), write, () => stored, () => true, photo, new Set(['1', '2']));
  assert.equal(await commit(), 'saved');
  assert.equal(await commit(), 'conflict');
  assert.equal(writes, 1);
  const { practice, galleryPhotos } = stored.entries[0];
  const [first, second] = practice.rounds;
  assert.deepEqual(first.series.at(-1)?.shots.map(s => s.point?.x), [.25, .45]);
  assert.deepEqual(second.series[0].shots.map(s => s.point?.x), [.05]);
  assert.equal(second.series[0].shots[0].physicalArrowNumber, 1);
  assert.deepEqual(galleryPhotos?.map(p => [p.seriesId, p.jpeg]), [[snapshot.seriesId, photo.jpeg], [second.series[0].id, photo.jpeg]]);
});

test('round split refuses bad IDs, duplicate numbers within a group, and an unsuccessful write', async () => {
  const before = diary();
  const snapshot = visionSnapshot(before, before.entries[0])!;
  for (const ids of [new Set(['0', '2']), new Set(['0', 'missing']), new Set(['0'])]) {
    assert.equal(await commitVisionReview(snapshot, marks, async () => assert.fail('invalid split wrote to the diary'),
      () => before, () => true, undefined, ids), 'invalid');
  }
  assert.equal(await commitVisionReview(snapshot, marks, async change => {
    assert.equal(change(before).entries[0].practice.rounds.length, 2);
    return false;
  }, () => before, () => true, undefined, new Set(['1', '2'])), 'failed');
  assert.equal(before.entries[0].practice.rounds.length, 1);
});


test('series-limited rounds offer a split only for the final series, not unlimited rounds', async () => {
  const before = diary();
  const entry = before.entries[0];
  const finalRound = { ...entry.practice, roundRule: { unit: 'series', limit: 2 } } as const;
  const last = finalRound.rounds[0].series.at(-1)!;
  last.plannedCount = 2;
  let stored: Diary = { ...before, entries: [{ ...entry, practice: finalRound }] };
  const snapshot = visionSnapshot(stored, stored.entries[0])!;
  assert.equal(snapshot.roundSplitSlotCount, 2);
  assert.equal(snapshot.nextRoundCapacity, 12);
  for (const roundRule of [{ unit: 'unlimited', limit: null }, { unit: 'series', limit: 3 }] as const) {
    const changed = { ...stored.entries[0], practice: { ...finalRound, roundRule } };
    assert.equal(visionSnapshot(stored, changed)?.roundSplitSlotCount, undefined);
  }
  assert.equal(await commitVisionReview(snapshot, marks, async change => { stored = change(stored); return true; },
    () => stored, () => true, undefined, new Set(['1', '2'])), 'saved');
  assert.equal(stored.entries[0].practice.rounds.length, 2);
});
