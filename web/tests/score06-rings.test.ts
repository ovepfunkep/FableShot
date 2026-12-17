import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_TARGET } from '../src/target.ts';
import { isVisionResult } from '../src/vision/contracts.ts';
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

test('rejects mismatched per-point evidence before creating a draft', () => {
  const result = ringsCapture();
  const paper = result.observations[0].score06;
  for (const patch of [{ details: [] }, { pendingDetails: [] }, { registration: 'unknown' },
    { scoreRanges: paper.details.map(d => d.range) }, { damageAdjusted: 1 },
    ...[{ uncertaintyMm: NaN }, { uncertaintyMm: -1 }, { positionUncertain: 0 }, { range: [7, 9] }, { score: 11 }]
      .map(change => ({ details: paper.details.map(d => ({ ...d, ...change })) }))]) {
    assert.equal(isVisionResult({ ...result, observations: [{ ...result.observations[0], score06: { ...paper, ...patch } }] }, result.sessionId), false);
  }
});
