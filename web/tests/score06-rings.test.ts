import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_TARGET } from '../src/target.ts';
import { isVisionResult } from '../src/vision/contracts.ts';
import { observationCopy } from '../src/vision/diagnostics.ts';
import { createDraft, draftMarks, editDraft, needsReview, reviewShot } from '../src/vision/review.ts';
import { cam05Capture } from './vision-native-sample.ts';

function ringsCapture() {
  const capture = cam05Capture(undefined, '42');
  const certain = { uncertaintyMm: 0, positionUncertain: false, nearby: false, score: 9, range: [9, 9] as const };
  const paper = { requestId: '42', manualReview: true as const, status: 'ok' as const,
    registration: 'outer_rings' as const, balanced: true, damageAdjusted: true,
    proposals: [{ x: 23.5 / 200, y: 0 }, { x: 0, y: .16 }, { x: 0, y: .215 }], pending: [{ x: -.25, y: 0 }],
    details: [certain, { ...certain, uncertaintyMm: 3.5, positionUncertain: true },
      { ...certain, uncertaintyMm: 5, nearby: true, range: [8, 9] as const }],
    pendingDetails: [{ ...certain, uncertaintyMm: 5, score: 8, range: [8, 8] as const }] };
  return { ...capture, tracks: [], observations: [{ ...capture.observations[0], cam05: undefined, candidates: [],
    engineVersion: 'score06-paper/1', calibration: { quality: 'usable' as const, uncertaintyRadius: .025 }, score06: paper }] };
}

test('rings keeps location and grade uncertainty separate, including adjacent marks', () => {
  const result = ringsCapture(), spec = DEFAULT_TARGET;
  assert.ok(isVisionResult(result, result.sessionId));
  const draft = createDraft(result, spec);
  const marks = draftMarks(draft);
  assert.equal(marks.length, 3);
  assert.deepEqual(marks.map(m => m.uncertaintyRadius), [0, 3.5 / 200, .025]);
  assert.deepEqual(marks.map(m => m.scoreRange), [[9, 9], [9, 9], [8, 9]]);
  assert.deepEqual(marks.map(m => needsReview(m, spec)), [false, true, true]);
  assert.equal(reviewShot(marks[1], spec), null);
  assert.equal(marks[2].additional, undefined);
  const checked = editDraft(draft, { type: 'confirm', id: marks[1].id }, spec);
  assert.equal(reviewShot(draftMarks(checked)[1], spec)?.points, 9);
  assert.equal(editDraft(checked, { type: 'confirm', id: marks[2].id }, spec), checked);
  const choice = editDraft(checked, { type: 'score', id: marks[2].id, score: 8 }, spec);
  assert.equal(reviewShot(draftMarks(choice)[2], spec)?.points, 8);
  const moved = editDraft(draft, { type: 'move', id: marks[1].id, point: { x: 0, y: 0 } }, spec);
  assert.equal(draftMarks(moved)[1].positionUncertain, undefined);
  assert.equal(reviewShot(draftMarks(moved)[1], spec)?.points, 10);
  assert.equal(draftMarks(editDraft(moved, { type: 'undo' }, spec))[1].positionUncertain, true);
  const wider = { ...spec, shaftDiameterMm: 8 };
  assert.deepEqual(draftMarks(createDraft(result, wider))[0].scoreRange, [10, 10]);
});

test('a displaced ring affects the suggested grade and range, never the shaft position or a manual edit', () => {
  const result = ringsCapture(), spec = DEFAULT_TARGET;
  const observation = result.observations[0], paper = observation.score06;
  const point = { x: 42 / 200, y: 0 };
  paper.proposals[2] = point;
  Object.assign(paper.details[2], { ringOffsetMm: -2, uncertaintyMm: 3.5, score: 8 });
  assert.ok(isVisionResult(result, result.sessionId));
  assert.equal(observationCopy(observation).score06!.details![2].ringOffsetMm, -2);
  const draft = createDraft(result, spec), mark = draftMarks(draft)[2];
  assert.equal(reviewShot(mark, spec), null);
  assert.deepEqual(mark.scoreRange, [8, 9]);
  assert.equal(reviewShot({ ...mark, state: 'confirmed' }, spec)?.points, 8);
  const wide = { ...spec, shaftDiameterMm: 9 };
  const wider = draftMarks(createDraft(result, wide))[2];
  assert.equal(reviewShot({ ...wider, state: 'confirmed' }, wide)?.points, 9);
  const selected = editDraft(draft, { type: 'score', id: mark.id, score: 9 }, spec);
  assert.equal(reviewShot(draftMarks(selected)[2], spec)?.points, 9);
  const moved = editDraft(draft, { type: 'move', id: mark.id, point }, spec);
  assert.equal(reviewShot(draftMarks(moved)[2], spec)?.points, 9);
  assert.deepEqual(mark.point, point);
  Object.assign(paper.details[2], { ringOffsetMm: 3, uncertaintyMm: 3.5, score: 9, range: [9, 9] });
  assert.deepEqual(draftMarks(createDraft(result, spec))[2].scoreRange, [9, 9]);
});

test('rejects mismatched per-point evidence before creating a draft', () => {
  const result = ringsCapture();
  const paper = result.observations[0].score06;
  for (const patch of [{ details: [] }, { pendingDetails: [] }, { registration: 'unknown' },
    { scoreRanges: paper.details.map(d => d.range) }, { damageAdjusted: 1 },
    ...[{ uncertaintyMm: NaN }, { uncertaintyMm: -1 }, { ringOffsetMm: NaN }, { ringOffsetMm: -4.1 },
      { ringOffsetMm: 5 }, { positionUncertain: 0 }, { range: [7, 9] }, { score: 11 }]
      .map(change => ({ details: paper.details.map(d => ({ ...d, ...change })) }))]) {
    assert.equal(isVisionResult({ ...result, observations: [{ ...result.observations[0], score06: { ...paper, ...patch } }] }, result.sessionId), false);
  }
});

test('a short printed arc can widen a shaft question, with an upper bound of nine mm', () => {
  const result = ringsCapture();
  const paper = result.observations[0].score06;
  for (const uncertaintyMm of [6.375, 9]) {
    Object.assign(paper.details[2], { uncertaintyMm, nearby: false });
    assert.ok(isVisionResult(result, result.sessionId));
    const mark = draftMarks(createDraft(result, DEFAULT_TARGET))[2];
    assert.deepEqual(mark.scoreRange, [8, 9]);
    assert.ok(needsReview(mark, DEFAULT_TARGET));
    assert.equal(observationCopy(result.observations[0]).score06!.details![2].uncertaintyMm, uncertaintyMm);
  }
  Object.assign(paper.details[2], { uncertaintyMm: 9.01 });
  assert.equal(isVisionResult(result, result.sessionId), false);
});
