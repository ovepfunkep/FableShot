import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_TARGET, spotPoint, TARGET_PROFILES } from '../src/target.ts';
import { isVisionResult, supportsScore06Profile } from '../src/vision/contracts.ts';
import { diagnosticReview, observationCopy } from '../src/vision/diagnostics.ts';
import { createDraft, draftMarks, editDraft, needsReview, reviewShot } from '../src/vision/review.ts';
import { paperToPreview, previewToPaper } from '../src/vision/geometry.ts';
import type { Score06Detail, VisionResult } from '../src/vision/contracts.ts';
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

test('a backstop contact needs confirmation and keeps its coordinates only on the photo', () => {
  const result = ringsCapture(), spec = DEFAULT_TARGET;
  const observation = result.observations[0];
  const contact = { uncertaintyMm: 5, positionUncertain: true, nearby: false, score: 0, range: [0, 0] as const };
  const scan = (y: number, detail: Score06Detail = contact) =>
    createDraft({ ...result, observations: [{ ...observation, score06: { ...observation.score06,
      proposals: [{ x: 0, y }], details: [detail] } }] }, spec);
  const draft = scan(1.16);
  const [mark] = draftMarks(draft);
  assert.deepEqual(mark.point, { x: 0, y: 1.16 });
  assert.equal(reviewShot(mark, spec), null);
  const confirmed = editDraft(draft, { type: 'confirm', id: mark.id }, spec);
  assert.deepEqual(reviewShot(draftMarks(confirmed)[0], spec), { code: 'M', points: 0, point: null });
  const [saved] = diagnosticReview(draftMarks(confirmed), spec, draft.frames.map(frame => frame.observation));
  assert.equal(saved.label, 'accepted-prediction');
  assert.equal(saved.coordinateSource, 'prediction');
  const fixed = editDraft(draft, { type: 'move', id: mark.id, point: { x: 0, y: .15 } }, spec);
  assert.equal(reviewShot(draftMarks(fixed)[0], spec)?.points, 9);
  assert.equal(draftMarks(scan(1.3))[0].miss, true);
  assert.equal(draftMarks(scan(1.1))[0].miss, false);
  for (const invalid of [scan(1.31), scan(1.16, observation.score06.details[1]), scan(1.16, { ...contact, positionUncertain: false })]) {
    assert.equal(draftMarks(invalid)[0].point, null);
    assert.equal(editDraft(invalid, { type: 'confirm', id: mark.id }, spec), invalid);
  }
});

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

test('Score06 follows the full training catalogue and validates diameters', () => {
  for (const profile of TARGET_PROFILES) {
    for (const diameterMm of [...profile.diameters, ...profile.archiveDiameters ?? []]) {
      assert.ok(supportsScore06Profile({ ...DEFAULT_TARGET, profileId: profile.id, diameterMm }));
    }
  }
  assert.ok(supportsScore06Profile({ ...DEFAULT_TARGET, profileId: 'practice-full-10-v1', diameterMm: 535 }));
  for (const patch of [{ profileId: 'unknown' }, { diameterMm: 500 }, { shaftDiameterMm: .9 },
    { shaftDiameterMm: 21 }, { shaftDiameterMm: NaN }]) {
    assert.equal(supportsScore06Profile({ ...DEFAULT_TARGET, ...patch }), false);
  }
  const sample = ringsCapture();
  const inner = { ...DEFAULT_TARGET, profileId: 'wa-indoor-inner-v1' };
  const full = { ...DEFAULT_TARGET, diameterMm: 600 };
  sample.observations[0].score06.proposals[0] = { x: .114, y: 0 };
  for (const [spec, grade] of [[DEFAULT_TARGET, 10], [inner, 9], [full, 9]] as const) {
    assert.deepEqual(draftMarks(createDraft(sample, spec))[0].scoreRange, [grade, grade]);
  }
});

function tripleCapture(): VisionResult {
  const sample = ringsCapture();
  const observation = sample.observations[0];
  const spotMatrices = [114, 320, 516].map(y => [0,-1,240, 1,0,-y, 0,0,160] as const);
  return { ...sample, observations: [{ ...observation, image: { ...observation.image, spotMatrices },
    score06: { ...observation.score06, registration: 'triple', pending: [], pendingDetails: [],
      proposals: [0,1,2].map(() => ({ x: .066, y: 0 })),
      details: ([0,1,2] as const).map(spot => ({ spot, score: 10, range: [10,10],
        positionUncertain: false, uncertaintyMm: 5, nearby: false })) } }] };
}

test('equal local contacts on different spots survive rotation, editing and undo', () => {
  const result = tripleCapture(), spec = { ...DEFAULT_TARGET, profileId: 'wa-indoor-triple-x-v1' };
  assert.ok(isVisionResult(result, result.sessionId));
  const frame = result.observations[0];
  assert.deepEqual(observationCopy(frame).score06, frame.score06);
  const draft = createDraft(result, spec), marks = draftMarks(draft);
  assert.equal(marks.length, 3);
  assert.equal(draftMarks(createDraft(result, DEFAULT_TARGET)).length, 0);
  const rect = { x: 0, y: 0, width: 440, height: 580 };
  for (const [i, mark] of marks.entries()) {
    assert.equal(mark.checkX, true);
    assert.ok(needsReview(mark, spec));
    const pixel = paperToPreview(frame.image, rect, mark.point!)!;
    assert.equal(pixel.y, [84,290,486][i]);
    const back = previewToPaper(frame.image, rect, pixel)!;
    assert.ok(Math.hypot(back.x-mark.point!.x, back.y-mark.point!.y) < 1e-8);
    const checked = editDraft(draft, { type: 'score', id: mark.id, score: 10, x: i === 0 }, spec);
    const shot = reviewShot(draftMarks(checked)[i], spec)!;
    assert.equal(shot.spot, i);
    assert.equal(shot.code, i === 0 ? 'X' : '10');
    assert.deepEqual(shot.point, { x: .066, y: 0 });
  }
  const moved = editDraft(draft, { type: 'move', id: marks[0].id, point: spotPoint({ x: .25, y: 0 }, 2) }, spec);
  const shot = reviewShot(draftMarks(moved)[0], spec)!;
  assert.equal(shot.spot, 2);
  assert.equal(shot.code, '8');
  assert.deepEqual(draftMarks(editDraft(moved, { type: 'undo' }, spec)), marks);
});

test('rejects missing calibration, wrong spot identity and impossible grades on a reduced face', () => {
  for (const broken of [undefined, [], [[1]], Array(3).fill(Array(9).fill(0))]) {
    const result = tripleCapture();
    Object.assign(result.observations[0].image, { spotMatrices: broken });
    assert.equal(isVisionResult(result, result.sessionId), false);
  }
  for (const spot of [undefined, -1, 1, 3]) {
    const result = tripleCapture();
    Object.assign(result.observations[0].score06!.details![0], { spot });
    assert.equal(isVisionResult(result, result.sessionId), false);
  }
  const result = tripleCapture(), spec = { ...DEFAULT_TARGET, profileId: 'wa-indoor-triple-outer-v1' };
  Object.assign(result.observations[0].score06!.proposals[0], { x: .51 });
  Object.assign(result.observations[0].score06!.details![0], { score: 6, range: [0,6] });
  assert.ok(isVisionResult(result, result.sessionId));
  const draft = createDraft(result, spec), first = draftMarks(draft)[0];
  assert.deepEqual(first.scoreRange, [0,6]);
  assert.equal(first.additional, undefined);
  assert.equal(editDraft(draft, { type: 'score', id: first.id, score: 4 }, spec), draft);
  const miss = editDraft(draft, { type: 'score', id: first.id, score: 0 }, spec);
  assert.deepEqual(reviewShot(draftMarks(miss)[0], spec), { spot: 0, code: 'M', points: 0, point: null });
});
