import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONDITIONS } from '../src/conditions.ts';
import { isDiary } from '../src/persistence.ts';
import type { Diary } from '../src/persistence.ts';
import { appendShot, applyConditions, currentSeries, emptyPractice, findSeries } from '../src/practice.ts';
import { visionSnapshot } from '../src/vision/commit.ts';
import { commitDeferredVisionDraft, dropVisionDraft, storeVisionDraft, validVisionDrafts } from '../src/vision/deferred.ts';
import type { StoredVisionDraft } from '../src/vision/deferred.ts';
import type { DraftMark } from '../src/vision/review.ts';
import { nativeCapture } from './vision-native-sample.ts';

const mark: DraftMark = { id: 'hit', point: { x: .15, y: 0 }, frame: null, region: null, uncertaintyRadius: null, state: 'confirmed', miss: false };
const miss = { point: null, points: 0, code: 'M' };
function setup(limit = 6) {
  const practice = applyConditions(emptyPractice(), DEFAULT_CONDITIONS, { unit: 'arrows', limit });
  const diary: Diary = { version: 1, entries: [{ id: 'entry', startedAt: '2026-12-01T10:00:00Z', practice }] };
  const capture = nativeCapture();
  const draft: StoredVisionDraft = { snapshot: visionSnapshot(diary, diary.entries[0])!, capturedAt: 1796120000000,
    result: { ...capture, frames: capture.frames.map(frame => ({ ...frame, url: 'data:image/png;base64,iVBORw0KGgo=' })) },
    marks: [mark], rejected: [] };
  return { diary, draft };
}

test('defer persists the original raster without recording scores and reserves a fresh series', () => {
  const { diary, draft } = setup();
  const stored = storeVisionDraft(diary, draft);
  const reopened = JSON.parse(JSON.stringify(stored));
  assert.ok(isDiary(reopened));
  assert.equal(currentSeries(reopened.entries[0].practice)?.series.id, draft.snapshot.seriesId + 1);
  assert.deepEqual(findSeries(reopened.entries[0].practice, draft.snapshot.seriesId)?.series.shots, []);
  assert.deepEqual(reopened.entries[0].visionDrafts, [draft]);
  assert.equal(validVisionDrafts([{ ...draft, result: { ...draft.result, frames: draft.result.frames.map(f =>
    ({ ...f, url: 'https://example.test/a.jpg' })) } }]), false);
});

test('resuming a persisted draft does not overwrite the next series and is idempotent', async () => {
  const { diary, draft } = setup();
  let stored = storeVisionDraft(diary, draft);
  stored = { ...stored, entries: [{ ...stored.entries[0], practice: appendShot(stored.entries[0].practice, miss) }] };
  const nextId = currentSeries(stored.entries[0].practice)!.series.id;
  const write: Parameters<typeof commitDeferredVisionDraft>[2] = async edit => { stored = edit(stored); return true; };
  const save = () => commitDeferredVisionDraft(draft, [mark], write, () => stored, () => true);
  assert.equal(await save(), 'saved');
  assert.equal(await save(), 'conflict');
  assert.equal(currentSeries(stored.entries[0].practice)?.series.id, nextId);
  assert.deepEqual(currentSeries(stored.entries[0].practice)?.series.shots, [miss]);
  assert.equal(findSeries(stored.entries[0].practice, draft.snapshot.seriesId)?.series.shots.length, 1);
  assert.deepEqual(stored.entries[0].visionDrafts, []);
});

test('deferred scanned scores are saved descending; ties keep their original points and later manual shots stay intact', async () => {
  const { diary, draft } = setup();
  const marks: DraftMark[] = [
    { ...mark, id: 'low', point: { x: .25, y: 0 } },
    { ...mark, id: 'high', point: { x: 0, y: 0 } },
    { ...mark, id: 'equal', point: { x: 0, y: .25 } },
  ];
  const capture = { ...draft, marks };
  let stored = storeVisionDraft(diary, capture);
  stored = { ...stored, entries: [{ ...stored.entries[0], practice: appendShot(stored.entries[0].practice, miss) }] };
  const write: Parameters<typeof commitDeferredVisionDraft>[2] = async edit => { stored = edit(stored); return true; };
  assert.equal(await commitDeferredVisionDraft(capture, marks, write, () => stored, () => true), 'saved');
  const shots = findSeries(stored.entries[0].practice, draft.snapshot.seriesId)!.series.shots;
  assert.deepEqual(shots.map(s => s.points), [10, 8, 8]);
  assert.deepEqual(shots.map(s => s.point), [marks[1].point, marks[0].point, marks[2].point]);
  assert.deepEqual(currentSeries(stored.entries[0].practice)?.series.shots, [miss]);
});

test('failed save preserves the draft; deleting it leaves all saved scores alone', async () => {
  const { diary, draft } = setup();
  const stored = storeVisionDraft(diary, draft);
  assert.equal(await commitDeferredVisionDraft(draft, [mark], async edit => {
    assert.equal(edit(stored).entries[0].visionDrafts?.length, 0); return false;
  }, () => stored, () => true), 'failed');
  assert.deepEqual(stored.entries[0].visionDrafts, [draft]);
  const later = { ...stored, entries: [{ ...stored.entries[0], practice: appendShot(stored.entries[0].practice, miss) }] };
  const dropped = dropVisionDraft(later, draft.snapshot.entryId, draft.snapshot.seriesId);
  assert.equal(findSeries(dropped.entries[0].practice, draft.snapshot.seriesId), null);
  assert.deepEqual(currentSeries(dropped.entries[0].practice)?.series.shots, [miss]);
});

test('deferred split inserts its second series before later recorded series, atomically', async () => {
  const { diary, draft } = setup(2);
  const two: DraftMark[] = [{ ...mark, id: 'hit-2' }, { ...mark, id: 'hit-3' }];
  const capture = { ...draft, marks: [mark, ...two], roundMarkIds: ['hit', 'hit-2'] };
  let saved = storeVisionDraft(diary, capture);
  const next = currentSeries(saved.entries[0].practice)!;
  saved = { ...saved, entries: [{ ...saved.entries[0], practice: appendShot(saved.entries[0].practice, miss) }] };
  const write: Parameters<typeof commitDeferredVisionDraft>[2] = async edit => { saved = edit(saved); return true; };
  assert.equal(await commitDeferredVisionDraft(capture, capture.marks, write, () => saved, () => true, undefined,
    new Set(capture.roundMarkIds)), 'saved');
  const [first, second] = saved.entries[0].practice.rounds;
  assert.equal(first.series[0].shots.length, 2);
  assert.equal(second.series.length, 2);
  assert.equal(second.series[0].shots.length, 1);
  assert.equal(second.series[1].id, next.series.id);
  assert.deepEqual(second.series[1].shots, [miss]);
  assert.ok(isDiary(saved));
});

test('subsequent scans reserve deferred slots without adding provisional scores', () => {
  const {diary,draft}=setup(6);
  const stored=storeVisionDraft(diary,draft);
  expectCapacity(stored,3);
  const second={...draft,snapshot:visionSnapshot(stored,stored.entries[0])!};
  const next=storeVisionDraft(stored,second);
  expectCapacity(next,6);
  assert.equal(next.entries[0].practice.rounds.length,2);
  assert.equal(validVisionDrafts([{...draft,marks:[mark,mark]}]),false);
  function expectCapacity(d:Diary,n:number) {
    assert.equal(visionSnapshot(d,d.entries[0])?.capacity,n);
    assert.ok(d.entries[0].practice.rounds.every(r=>r.series.every(s=>!s.shots.length)));
  }
});

test('one deferred photo can reserve two full rounds and still permit another scan', async () => {
  const {diary,draft}=setup(2);
  const capture={...draft,marks:[0,1,2,3].map(i=>({...mark,id:String(i)})),roundMarkIds:['0','1']};
  let stored=storeVisionDraft(diary,capture);
  assert.ok(isDiary(stored));
  assert.equal(visionSnapshot(stored,stored.entries[0])?.capacity,2);
  assert.equal(await commitDeferredVisionDraft(capture,capture.marks,async edit=>{stored=edit(stored);return true;},
    ()=>stored,()=>true,undefined,new Set(capture.roundMarkIds)),'saved');
  assert.deepEqual(stored.entries[0].practice.rounds.map(r=>r.series.map(s=>s.shots.length)),[[2],[2],[0]]);
  assert.ok(isDiary(stored));
});
