import test from 'node:test';
import assert from 'node:assert/strict';
import { isVisionEvent, isVisionResult } from '../../../web/src/vision/contracts.ts';
import { createNativeVision } from '../../../web/src/vision/native-vision.ts';
import { paperToPreview, previewToPaper } from '../../../web/src/vision/geometry.ts';
import { createDraft, draftMarks, editDraft, mergeScan, needsReview, paperScoreRange, reviewShot } from '../../../web/src/vision/review.ts';
import { commitVisionReview } from '../../../web/src/vision/commit.ts';
import { DEFAULT_TARGET } from '../../../web/src/target.ts';

const sessionId = '12345678-0000-0000-0000-000000000001';
const frameId = 'capture-7';
const spec = { ...DEFAULT_TARGET, profileId: 'wa-indoor-outer-v1', diameterMm: 400, shaftDiameterMm: 6 };
const mark = { x: 23 / 200, y: 0 };
const weak = { x: -.4, y: .25 };
const frozen = { frameId, requestId: '7', test: false, score06: true };
const event = { schemaVersion: 1, sessionId, sequence: 1, kind: 'finish-request', cam05: frozen };

function result(status = 'ok') {
  const failed = status === 'registration_failed';
  return { schemaVersion: 1, sessionId, tracks: [],
    frames: [{ frameId, url: `file:///data/cache/fableshot-vision/${sessionId}/capture.png` }],
    observations: [{ schemaVersion: 1, sessionId, frameId, engineVersion: 'score06-paper/1',
      registrationVersion: failed ? 0 : 1, timestamp: 2, timingsMs: { total: 3 }, candidates: [],
      image: { width: 500, height: 500, orientation: 0, crop: { x: 0, y: 0, width: 500, height: 500 },
        originalToPaper: failed ? null : [.005, 0, -1.2525, 0, .005, -1.2525, 0, 0, 1] },
      calibration: { quality: failed ? 'unregistered' : 'usable', uncertaintyRadius: failed ? null : .025 },
      score06: { requestId: '7', manualReview: true, status, proposals: status === 'ok' ? [mark] : [], pending: failed ? [] : [weak] },
    }] };
}

test('single frozen frame, registered points and pixel-centre convention', () => {
  const value = result();
  assert.ok(isVisionEvent(event, sessionId));
  assert.ok(isVisionResult(value, sessionId));
  const { image } = value.observations[0];
  const pos = paperToPreview(image, image.crop, mark);
  assert.ok(Math.abs(pos.x - 273.5) < 1e-10 && Math.abs(pos.y - 250.5) < 1e-10);
  assert.ok(Math.abs(previewToPaper(image, image.crop, pos).x - mark.x) < 1e-10);
});

test('reject inconsistent envelopes before review', () => {
  for (const change of [
    (o) => o.score06.manualReview = false,
    (o) => o.score06.pending = [mark],
    (o) => o.score06.proposals = [{ x: Infinity, y: 0 }],
    (o) => o.score06.status = 'check_manually',
    (o) => o.score06.requestId = '8',
    (o) => o.score06 = undefined,
    (o) => o.image.originalToPaper = Array(9).fill(0),
    (o) => o.calibration.quality = 'unreliable',
    (o) => o.cam05 = {},
    (o, v) => v.observations.push({ ...o, frameId: 'capture-8', score06: { ...o.score06, requestId: '8' } }),
    (o, v) => v.tracks.push({ id: 'foreign' }),
  ]) {
    const value = result();
    change(value.observations[0], value);
    assert.equal(isVisionResult(value, sessionId), false);
  }
  assert.equal(isVisionEvent({ ...event, cam05: { ...frozen, test: true } }, sessionId), false);
});

test('pending, empty and failed registration never create a zero shot or write', async () => {
  for (const status of ['check_manually', 'registration_failed']) {
    const value = result(status);
    assert.ok(isVisionResult(value, sessionId));
    const draft = createDraft(value, spec);
    assert.deepEqual(draftMarks(draft), []);
    assert.equal(await commitVisionReview({ spec, capacity: 3 }, [], assert.fail, assert.fail, assert.fail), 'invalid');
    const manual = editDraft(draft, { type: 'add', point: mark, frame: null }, spec);
    assert.equal(reviewShot(draftMarks(manual)[0], spec).points, 10);
  }
});

test('a disputed proposal needs an explicit score before saving', async () => {
  const draft = createDraft(result(), spec);
  const marks = draftMarks(draft);
  assert.equal(marks.length, 1);
  const [m] = marks;
  assert.equal(m.state, 'provisional');
  assert.ok(needsReview(m, spec));
  assert.equal(reviewShot(m, spec), null);
  assert.equal(await commitVisionReview({ spec, capacity: 3 }, marks, assert.fail, assert.fail, assert.fail), 'invalid');
  const unresolved = editDraft(draft, { type: 'confirm', id: m.id }, spec);
  assert.equal(reviewShot(draftMarks(unresolved)[0], spec), null);
  const confirmed = editDraft(draft, { type: 'score', id: m.id, score: 10 }, spec);
  assert.equal(reviewShot(draftMarks(confirmed)[0], spec).points, 10);
  assert.ok(needsReview(draftMarks(editDraft(confirmed, { type: 'undo' }, spec))[0], spec));
  const moved = editDraft(draft, { type: 'move', id: m.id, point: { x: .15, y: 0 } }, spec);
  assert.equal(reviewShot(draftMarks(moved)[0], spec).points, 9);
  assert.deepEqual(draftMarks(editDraft(draft, { type: 'delete', id: m.id }, spec)), []);
  const retry = result('registration_failed');
  retry.sessionId = retry.observations[0].sessionId = 'retry';
  assert.deepEqual(draftMarks(mergeScan(moved, retry, 'retry', spec)), draftMarks(moved));
});

test('an additional mark is optional and cannot become a recorded zero by declining', () => {
  const value = result();
  value.observations[0].score06.additional = [{ point: { x: .25, y: 0 }, score: 8 }];
  assert.ok(isVisionResult(value, sessionId));
  const draft = createDraft(value, spec);
  const extra = draftMarks(draft).find(m => m.additional);
  assert.ok(extra && needsReview(extra, spec));
  assert.equal(reviewShot(extra, spec), null);
  const accepted = editDraft(draft, { type: 'confirm', id: extra.id }, spec);
  assert.equal(reviewShot(draftMarks(accepted).find(m => m.additional), spec).points, 8);
  const declined = editDraft(draft, { type: 'delete', id: extra.id }, spec);
  assert.deepEqual(draftMarks(declined), draftMarks(draft).filter(m => !m.additional));
});

test('score.py line touch, ±5 mm ambiguity and configured diameter', () => {
  assert.deepEqual(paperScoreRange(mark, spec), [9, 10]);
  assert.deepEqual(paperScoreRange({ x: 0, y: 0 }, spec), [10, 10]);
  const boundary = { x: 18.5 / 200, y: 0 };
  assert.deepEqual(paperScoreRange(boundary, spec), [9, 10]);
  assert.deepEqual(paperScoreRange(boundary, { ...spec, shaftDiameterMm: 8 }), [10, 10]);
  const confirmed = { ...draftMarks(createDraft(result(), spec))[0], state: 'confirmed', point: { x: .1175, y: 0 } };
  assert.equal(reviewShot(confirmed, spec).points, 9);
  assert.equal(reviewShot(confirmed, { ...spec, shaftDiameterMm: 8 }).points, 10);
});

async function finish(profile, capture = frozen, response = result()) {
  let emit;
  const adapter = createNativeVision({
    async addListener(name, fn) { emit = fn; return { async remove() {} }; },
    async start() { emit({ ...event, cam05: capture }); },
    async finish() { return response; },
  }, { available: () => true, origin: () => 'https://localhost',
    convertFileSrc: path => path.replace('file://', 'https://localhost/_capacitor_file_') });
  await adapter.start({ schemaVersion: 1, sessionId, spec: profile, capacity: 3, expectedCount: 3, numberedCount: 0 }, () => {});
  return adapter.finish(sessionId);
}

test('adapter binds the local PNG to profile, engine and request', async () => {
  assert.deepEqual(draftMarks(createDraft(result(), { ...spec, profileId: 'unknown' })), []);
  assert.deepEqual(draftMarks(createDraft(result(), { ...spec, diameterMm: 600 })), []);
  assert.ok((await finish(spec)).frames[0].url.startsWith('https://localhost/_capacitor_file_/'));
  await assert.rejects(finish({ ...spec, diameterMm: 600 }));
  await assert.rejects(finish({ ...spec, profileId: 'unknown' }));
  await assert.rejects(finish({ ...spec, shaftDiameterMm: 0 }));
  await assert.rejects(finish(spec, { ...frozen, score06: undefined }));
  await assert.rejects(finish(spec, { ...frozen, frameId: 'capture-8', requestId: '8' }));
  const remote = result();
  remote.frames[0].url = 'https://invalid.example/capture.png';
  await assert.rejects(finish(spec, frozen, remote));
});
