import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CONDITIONS } from '../src/conditions.ts';
import { DIARY_KEY, loadDiary, saveDiary } from '../src/persistence.ts';
import type { Diary } from '../src/persistence.ts';
import { advanceSeries, appendShot, appendShotBatch, applyConditions, currentSeries, emptyPractice } from '../src/practice.ts';
import { DEFAULT_PREFERENCES, valid } from '../src/preferences.ts';
import { DEFAULT_TARGET, markTargetPoint, scorePoint } from '../src/target.ts';
import type { Point } from '../src/target.ts';
import { localFrameUrl } from '../src/vision/adapter.ts';
import { commitVisionReview, visionSnapshot } from '../src/vision/commit.ts';
import { isFrameObservation, isVisionResult } from '../src/vision/contracts.ts';
import type { FrameGeometry, VisionContext, VisionEvent } from '../src/vision/contracts.ts';
import { contain, inverse, paperToPreview, previewToPaper, project } from '../src/vision/geometry.ts';
import { createReplayAdapter, replayResult } from '../src/vision/replay.ts';
import { createDraft, draftMarks, editDraft, mergeScan, needsReview, reviewShot } from '../src/vision/review.ts';
import { initialScanProgress, receiveVisionEvent, shouldFinishScan } from '../src/vision/scan.ts';

const spec = DEFAULT_TARGET;
const context: VisionContext = { schemaVersion: 1, sessionId: 'scan-1', spec, expectedCount: 3, capacity: 6, numberedCount: 6 };
const original = () => createDraft(replayResult(context), spec);
const proposed = () => draftMarks(original());
const scores = (draft: ReturnType<typeof original>) => draftMarks(draft).map(mark => reviewShot(mark, spec)?.points);
const miss = { point: null, points: 0, code: 'M' };

function closePoint(point: Point | null, expected: Point) {
  assert.ok(point);
  assert.ok(Math.hypot(point.x - expected.x, point.y - expected.y) < 1e-10);
}

test('projection round trips an asymmetric crop with each rotation and viewport letterboxing', () => {
  const homography = [.005, .0003, -1.2, -.0004, .004, -.8, .0002, -.0003, 1] as const;
  for (const orientation of [0, 90, 180, 270] as const) {
    const frame: FrameGeometry = { width: 640, height: 480, orientation,
      crop: { x: 25, y: 17, width: 405, height: 389 }, originalToPaper: homography };
    const input = { x: 302, y: 239 };
    const paper = project(homography, input)!;
    for (const size of [{ width: 320, height: 580 }, { width: 420, height: 241 }]) {
      const rect = contain(frame.crop, size);
      const preview = paperToPreview(frame, rect, paper);
      assert.ok(preview);
      closePoint(previewToPaper(frame, rect, preview), paper);
      assert.equal(previewToPaper(frame, rect, { x: rect.x - 1, y: rect.y }), null);
      assert.equal(previewToPaper({ ...frame, originalToPaper: null }, rect, preview), null);
    }
    closePoint(project(inverse(homography)!, paper), input);
  }
  const turned = replayResult(context).observations[1].image;
  const nativeSize = { x: 0, y: 0, width: turned.crop.width, height: turned.crop.height };
  closePoint(paperToPreview(turned, nativeSize, { x: -.24, y: 0 }), { x: 212, y: 220 });
});

test('versioned fixture validates sessions, registration, links and candidate identity', () => {
  const result = replayResult(context);
  assert.ok(isVisionResult(result, context.sessionId));
  assert.equal(isVisionResult(result, 'old'), false);
  assert.equal(isVisionResult({ ...result, schemaVersion: 2 }, context.sessionId), false);
  const frame = result.observations[0];
  assert.equal(isFrameObservation({ ...frame, candidates: [frame.candidates[0], frame.candidates[0]] }), false);
  assert.equal(isFrameObservation({ ...frame, image: { ...frame.image, originalToPaper: Array(9).fill(0) } }), false);
  const tracks = result.tracks.map(track => ({ ...track, observations: result.tracks[0].observations }));
  assert.equal(isVisionResult({ ...result, tracks }, context.sessionId), false);
  assert.equal(localFrameUrl('https://outside.invalid/frame.jpg', { available: true, source: 'camera' }, 'https://app.test'), null);
  assert.equal(localFrameUrl('/frames/local.jpg', { available: true, source: 'camera' }, 'https://app.test'), null);
});

test('line cutting uses 400 mm and a 6 mm shaft without moving the centre', () => {
  const mark = proposed()[0];
  assert.deepEqual(mark.point, { x: .110, y: 0 });
  assert.equal(scorePoint(mark.point!, spec, false).points, 9);
  assert.deepEqual(reviewShot(mark, spec), { point: mark.point, points: 10, code: '10' });
  assert.equal(reviewShot({ ...mark, point: { x: .116, y: 0 } }, spec)?.points, 9);
  assert.equal(needsReview({ ...mark, uncertaintyRadius: .006 }, spec), true);
  assert.equal(needsReview({ ...mark, point: null, region: [{ x: 0, y: 0 }, { x: .1, y: 0 }, { x: .1, y: .1 }] }, spec), true);
  assert.equal(needsReview({ ...mark, point: { x: 1.05, y: 0 } }, spec), true);
  assert.equal(needsReview(mark, spec), false);
});

test('sequential review, corrections, add, delete, miss, rescan, and undo are draft-only', () => {
  let draft = original();
  const [a, b, c] = draftMarks(draft);
  assert.deepEqual(scores(draft), [10, 9, 8]);
  draft = editDraft(draft, { type: 'reorder', id: a.id, direction: 1 }, spec);
  assert.deepEqual(scores(draft), [9, 10, 8]);
  draft = editDraft(draft, { type: 'undo' }, spec);
  draft = editDraft(draft, { type: 'confirm', id: a.id }, spec);
  assert.equal(draft.selected, b.id);
  draft = editDraft(draft, { type: 'move', id: c.id, point: { x: -.2, y: 0 } }, spec);
  assert.deepEqual(scores(draft), [10, 9, 9]);
  draft = editDraft(draft, { type: 'delete', id: b.id }, spec);
  draft = editDraft(draft, { type: 'add', point: { x: .35, y: 0 }, frame: c.frame }, spec);
  draft = editDraft(draft, { type: 'add', point: null, frame: null }, spec);
  assert.deepEqual(scores(draft), [10, 9, 7, 0]);
  assert.deepEqual(reviewShot(draftMarks(draft).at(-1)!, spec), miss);
  const incoming = replayResult({ ...context, sessionId: 'scan-2', previousSessionId: context.sessionId });
  assert.equal(mergeScan(draft, incoming, 'old', spec), draft);
  draft = mergeScan(draft, incoming, incoming.sessionId, spec);
  assert.deepEqual(scores(draft), [10, 9, 7, 0]);
  assert.equal(draftMarks(draft)[1].frame?.sessionId, context.sessionId);
  assert.equal(draftMarks(draft)[1].prediction?.track.point?.x, -.24);
  for (let i = 0; i < 3; i++) draft = editDraft(draft, { type: 'undo' }, spec);
  assert.deepEqual(scores(draft), [10, 9, 9]);
  assert.equal(draftMarks(draft)[1].frame?.sessionId, incoming.sessionId);
  draft = editDraft(draft, { type: 'undo' }, spec);
  assert.equal(draftMarks(draft)[2].state, 'conflict');
  assert.equal(draftMarks(draft)[2].frame?.sessionId, incoming.sessionId);
  assert.equal(mergeScan(draft, incoming, incoming.sessionId, spec), draft);
});

test('deterministic replay supports immediate manual finish, ordered events and opt-in auto-finish', async () => {
  assert.equal(DEFAULT_PREFERENCES.visionExperiment, undefined);
  assert.equal(valid({ ...DEFAULT_PREFERENCES, visionExperiment: true }), true);
  assert.equal(valid({ ...DEFAULT_PREFERENCES, visionExperiment: 'on' }), false);
  const pending = new Set<() => void>();
  const replay = createReplayAdapter(run => {
    pending.add(run);
    return () => { pending.delete(run); };
  });
  const events: VisionEvent[] = [];
  await replay.start(context, event => events.push(event));
  const result = await replay.finish(context.sessionId);
  assert.deepEqual(result, replayResult(context));
  assert.equal(pending.size, 0);
  assert.deepEqual(events, []);
  await assert.rejects(replay.finish(context.sessionId));
  await replay.release(context.sessionId);
  await replay.start(context, event => events.push(event));
  for (const run of pending) run();
  let progress = initialScanProgress;
  for (const event of events.slice(0, -1)) {
    progress = receiveVisionEvent(progress, context.sessionId, event, 3);
    assert.equal(shouldFinishScan(progress, true), false);
  }
  const next = events.at(-1)!;
  assert.equal(receiveVisionEvent(progress, 'stale', next, 3), progress);
  assert.equal(receiveVisionEvent(progress, context.sessionId, events[0], 3), progress);
  assert.equal(shouldFinishScan(receiveVisionEvent(progress, context.sessionId, next, 2), true), false);
  progress = receiveVisionEvent(progress, context.sessionId, next, 3);
  assert.equal(shouldFinishScan(progress, true), true);
  assert.equal(shouldFinishScan(progress), false);
  assert.ok(next.kind === 'progress');
  assert.equal(shouldFinishScan(receiveVisionEvent(progress, context.sessionId,
    { ...next, sequence: next.sequence + 1, registrationFresh: false }, 3), true), false);
  await replay.cancel(context.sessionId);
  await replay.release(context.sessionId);
  assert.equal(pending.size, 0);
});

function blank(practice = emptyPractice()): Diary {
  return { version: 1, entries: [{ id: 'individual', startedAt: '2026-12-08T00:00:00Z', practice }] };
}

test('a batch of three is rejected as a whole with two slots; partial or unsupported series cannot open', async () => {
  const practice = applyConditions(emptyPractice(), DEFAULT_CONDITIONS, { unit: 'arrows', limit: 3 });
  const partial = appendShot(practice, miss);
  const empty = advanceSeries(partial);
  const diary = blank(empty);
  const snapshot = visionSnapshot(diary, diary.entries[0])!;
  assert.equal(snapshot.capacity, 2);
  assert.equal(appendShotBatch(empty, proposed().map(mark => reviewShot(mark, spec)!)), null);
  assert.equal(await commitVisionReview(snapshot, proposed(), async () => assert.fail('unexpected write'), () => diary, () => true), 'invalid');
  assert.deepEqual(currentSeries(empty)?.series.shots, []);
  const partialDiary = blank(partial);
  assert.equal(visionSnapshot(partialDiary, partialDiary.entries[0]), null);
  assert.deepEqual(currentSeries(partial)?.series.shots, [miss]);
  const group = { ...diary.entries[0], groupRoomName: 'Группа' };
  assert.equal(visionSnapshot(diary, group), null);
  const otherFace = blank(applyConditions(emptyPractice(), { ...DEFAULT_CONDITIONS, targetDiameterMm: 600 }));
  assert.equal(visionSnapshot(otherFace, otherFace.entries[0])?.spec.diameterMm, 600);
});

test('queued saves publish once, ignore no-ops, fail atomically and reject cancelled or stale reviews', async () => {
  let diary = blank();
  const before = diary;
  const snapshot = visionSnapshot(diary, diary.entries[0])!;
  let queue = Promise.resolve();
  let writes = 0;
  let fail = false;
  const write = (change: (diary: Diary) => Diary) => {
    const operation = queue.then(() => {
      const next = change(diary);
      if (next === diary) return true;
      if (fail) return false;
      diary = next;
      writes++;
      return true;
    });
    queue = operation.then(() => {});
    return operation;
  };
  const commit = (active = () => true) => commitVisionReview(snapshot, proposed(), write, () => diary, active);
  assert.equal(await commit(() => false), 'conflict');
  fail = true;
  assert.equal(await commit(), 'failed');
  assert.equal(diary, before);
  fail = false;
  assert.deepEqual(await Promise.all([commit(), commit()]), ['saved', 'conflict']);
  assert.equal(writes, 1);
  const current = currentSeries(diary.entries[0].practice)!;
  assert.equal(current.series.id, snapshot.seriesId);
  assert.equal(diary.entries[0].practice.savedAt, null);
  assert.deepEqual(current.series.shots.map(shot => shot.points), [10, 9, 8]);
  assert.equal(await commitVisionReview(snapshot, proposed(), async change => {
    change(before);
    return true;
  }, () => before, () => true), 'conflict');
  const changed = blank(applyConditions(emptyPractice(), { ...DEFAULT_CONDITIONS, distanceMeters: 20 }));
  diary = changed;
  assert.equal(await commit(), 'conflict');
  assert.equal(diary, changed);
});

test('numbering stays optional and duplicate numbers cannot enter a batch', async () => {
  const diary = blank(applyConditions(emptyPractice(), { ...DEFAULT_CONDITIONS, equipment: {
    id: 'kit', name: 'Комплект', bow: { name: 'Лук', category: null },
    arrows: { id: 'shafts', name: 'Стрелы', diameterMm: 6, numberedCount: 6 },
  } }));
  const snapshot = visionSnapshot(diary, diary.entries[0])!;
  assert.equal(snapshot.numberedCount, 6);
  const [a, b, c] = proposed();
  const draft = editDraft(original(), { type: 'number', id: a.id, value: 3 }, spec);
  assert.equal(editDraft(draft, { type: 'number', id: b.id, value: 3 }, spec), draft);
  assert.equal(await commitVisionReview(snapshot, [{ ...a, state: 'conflict' }],
    async () => assert.fail('unexpected write'), () => diary, () => true), 'invalid');
  assert.equal(await commitVisionReview(snapshot, [{ ...a, number: 3 }, { ...b, number: 3 }],
    async () => assert.fail('unexpected write'), () => diary, () => true), 'invalid');
  let stored = diary;
  assert.equal(await commitVisionReview(snapshot, [{ ...a, number: 3 }, b, { ...c, number: 4 }], async change => {
    stored = change(stored);
    return true;
  }, () => stored, () => true), 'saved');
  assert.deepEqual(currentSeries(stored.entries[0].practice)?.series.shots.map(shot => shot.physicalArrowNumber), [3, undefined, 4]);
});

test('a concurrent journal writer leaves its manual shot intact', async t => {
  const before = blank();
  const records = new Map([[DIARY_KEY, JSON.stringify(before)]]);
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => records.set(key, value),
  } });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  const snapshot = visionSnapshot(before, before.entries[0])!;
  const manual = markTargetPoint({ x: .31, y: 0 }, spec)!;
  const concurrent = blank(appendShot(before.entries[0].practice, manual));
  await saveDiary(concurrent, before);
  const result = await commitVisionReview(snapshot, proposed(), async change => {
    await saveDiary(change(before), before);
    return true;
  }, loadDiary, () => true);
  assert.equal(result, 'failed');
  assert.deepEqual(loadDiary(), concurrent);
});
