import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_TARGET } from '../src/target.ts';
import { localFrameUrl } from '../src/vision/adapter.ts';
import { originalToPreview, previewToPaper } from '../src/vision/geometry.ts';
import { isVisionResult } from '../src/vision/contracts.ts';
import type { VisionContext, VisionEvent } from '../src/vision/contracts.ts';
import { createNativeVision } from '../src/vision/native-vision.ts';
import type { NativeVisionBridge } from '../src/vision/native-vision.ts';
import { createDraft, draftMarks, editDraft, mergeScan, needsReview, reviewShot } from '../src/vision/review.ts';
import { initialScanProgress, receiveVisionEvent, shouldFinishScan } from '../src/vision/scan.ts';
import { cam05Capture, nativeAxisCapture, nativeCapture, sampleCache, sampleSession } from './vision-native-sample.ts';

const origin = 'https://localhost';
const nextSession = 'c0efd8e2-fcc6-4ecd-b022-0808bdf7ac44';
const context: VisionContext = { schemaVersion: 1, sessionId: sampleSession, spec: DEFAULT_TARGET,
  expectedCount: 3, capacity: 6, numberedCount: 0 };
const envelope = { schemaVersion: 1, sessionId: sampleSession };
const defaultPlatform = { available: () => true, convertFileSrc: (path: string) => `${origin}/_capacitor_file_${path.slice(7)}`, origin: () => origin };

test('CAM-05 resolution is optional and its tier follows the delivered crop even when negotiation differs', () => {
  const sample = cam05Capture();
  const frame = sample.observations[0];
  assert.ok(isVisionResult(sample, sampleSession));
  const resolution = { boundAnalysis: { width: 1280, height: 960 }, boundPreview: null,
    fallback: false, cropTier: 'up-to-640', lumaSharpness: 12.5 };
  const valid = (info: unknown, image = frame.image) => isVisionResult({ ...sample, observations: [
    { ...frame, image, cam05: { ...frame.cam05, resolution: info } },
  ] }, sampleSession);
  assert.ok(valid(resolution));
  for (const patch of [{ boundAnalysis: { width: 0, height: 960 } }, { boundPreview: 'invalid' },
    { cropTier: '1280-plus' }, { fallback: 1 }, { lumaSharpness: Infinity }]) {
    assert.equal(valid({ ...resolution, ...patch }), false);
  }
  const image = { ...frame.image, width: 1280, height: 960, crop: { x: 128, y: 0, width: 704, height: 1280 } };
  assert.ok(valid({ ...resolution, cropTier: '1280-plus' }, image));
  assert.ok(valid({ ...resolution, cropTier: '641-1279' }, { ...image, crop: { ...image.crop, height: 1200 } }));
  assert.equal(valid({ ...resolution, cropTier: '1280-plus' }, { ...image, width: 640, height: 480 }), false);
});

test('CAM-05 registration refusal remains a valid result with an explicit reason and no invented points', () => {
  const sample = cam05Capture(sampleSession, '1', true);
  const observation = sample.observations[0];
  const result = { ...sample, observations: [{ ...observation, registrationVersion: 0,
    image: { ...observation.image, originalToPaper: null }, calibration: { quality: 'unregistered' as const, uncertaintyRadius: null },
    cam05: { ...observation.cam05!, scoringEligible: false, status: 'unregistered' as const, mode: null, reason: 'no_supported_arc_model' } }] };
  assert.equal(isVisionResult(result, sampleSession), true);
  assert.deepEqual(draftMarks(createDraft(result, DEFAULT_TARGET)), []);
  assert.equal(isVisionResult({ ...result, observations: [{ ...result.observations[0], cam05: { ...result.observations[0].cam05, reason: '/private/path' } }] }, sampleSession), false);
});

function bridge(overrides: Partial<NativeVisionBridge> = {}) {
  let emit: (value: unknown) => void = () => {};
  const calls: string[] = [];
  const plugin: NativeVisionBridge = {
    async capabilities() { calls.push('capabilities'); return { schemaVersion: 1, available: true }; },
    async addListener(_name, listener) { emit = listener; return { async remove() { calls.push('remove'); } }; },
    async start({ sessionId }) { calls.push(`start:${sessionId}`); },
    async finish({ sessionId }) { calls.push(`finish:${sessionId}`); return nativeCapture(sessionId); },
    async cancel({ sessionId }) { calls.push(`cancel:${sessionId}`); },
    async release({ sessionId }) { calls.push(`release:${sessionId}`); },
    ...overrides,
  };
  return { plugin, calls, emit: (event: unknown) => emit(event), listener: () => emit };
}

test('native bridge checks platform and schema before exposing camera access', async () => {
  const mocked = bridge();
  const unsupported = createNativeVision(mocked.plugin, { ...defaultPlatform, available: () => false });
  assert.deepEqual(await unsupported.capabilities(), { available: false });
  await assert.rejects(unsupported.start(context, () => assert.fail()));
  assert.deepEqual(mocked.calls, []);
  const wrongVersion = bridge({ async capabilities() { return { schemaVersion: 2, available: true }; } });
  assert.deepEqual(await createNativeVision(wrongVersion.plugin, defaultPlatform).capabilities(), { available: false });
  assert.deepEqual(await createNativeVision(mocked.plugin, defaultPlatform).capabilities(), { available: true, source: 'camera' });
});

test('only a current and ordered native finish request reaches review, once per attempt', async () => {
  const mocked = bridge();
  const adapter = createNativeVision(mocked.plugin, defaultPlatform);
  const events: VisionEvent[] = [];
  await adapter.start(context, event => events.push(event));
  const delayed = mocked.listener();
  mocked.emit({ ...envelope, kind: 'status', status: 'scanning', sequence: 2 });
  mocked.emit({ ...envelope, kind: 'finish-request', sequence: 1 });
  mocked.emit({ ...envelope, kind: 'finish-request', schemaVersion: 2, sequence: 3 });
  mocked.emit({ ...envelope, kind: 'finish-request', sessionId: nextSession, sequence: 3 });
  mocked.emit({ ...envelope, kind: 'finish-request', sequence: 3 });
  mocked.emit({ ...envelope, kind: 'finish-request', sequence: 4 });
  assert.deepEqual(events.map(event => event.kind), ['status', 'finish-request']);
  const progress = events.reduce((before, event) => receiveVisionEvent(before, sampleSession, event, 3), initialScanProgress);
  assert.equal(progress.sequence, 3);
  assert.equal(shouldFinishScan(progress), false);
  const pending = adapter.finish(sampleSession);
  assert.equal(adapter.finish(sampleSession), pending);
  const result = await pending;
  assert.equal(result.frames[0].url, `${origin}/_capacitor_file_${sampleCache}/${sampleSession}/capture.jpg`);
  assert.deepEqual(result.observations[0].image, nativeCapture().observations[0].image);
  assert.equal(mocked.calls.filter(call => call === `finish:${sampleSession}`).length, 1);
  await adapter.start({ ...context, sessionId: nextSession, previousSessionId: sampleSession }, event => events.push(event));
  delayed({ ...envelope, kind: 'aborted', reason: 'closed', sequence: 5 });
  mocked.emit({ ...envelope, kind: 'finish-request', sequence: 1 });
  assert.equal(events.length, 2);
  await adapter.cancel(nextSession);
  await adapter.release(sampleSession);
  assert.ok(mocked.calls.includes(`release:${sampleSession}`));
});

test('native permission denial and close terminate one session and suppress late data', async () => {
  for (const reason of ['permission-denied', 'closed', 'background', 'camera-unavailable', 'camera-error',
    'analysis-error', 'analysis-cancelled'] as const) {
    const mocked = bridge();
    const adapter = createNativeVision(mocked.plugin, defaultPlatform);
    const events: VisionEvent[] = [];
    await adapter.start(context, event => events.push(event));
    mocked.emit({ ...envelope, kind: 'aborted', reason: 'other', sequence: 1 });
    mocked.emit({ ...envelope, kind: 'aborted', reason, sequence: 1 });
    mocked.emit({ ...envelope, kind: 'finish-request', sequence: 2 });
    assert.deepEqual(events, [{ ...envelope, kind: 'aborted', reason, sequence: 1 }]);
    assert.equal(receiveVisionEvent(initialScanProgress, sampleSession, events[0], 3).status, 'unavailable');
    await assert.rejects(adapter.finish(sampleSession));
    await adapter.cancel(sampleSession);
    await adapter.cancel(sampleSession);
    await assert.rejects(adapter.finish(sampleSession));
    assert.ok(!mocked.calls.some(call => call.startsWith('finish:')));
  }
});

test('cancellation unblocks a pending start and rejects an in-flight finish from a stale attempt', async () => {
  let started!: () => void;
  const pendingStart = new Promise<void>(resolve => { started = resolve; });
  let exported!: (result: unknown) => void;
  const pendingFinish = new Promise(resolve => { exported = resolve; });
  const mocked = bridge({ start: ({ sessionId }) => sessionId === sampleSession ? pendingStart : Promise.resolve(), finish: () => pendingFinish });
  const adapter = createNativeVision(mocked.plugin, defaultPlatform);
  const start = adapter.start(context, () => assert.fail('stale event'));
  await Promise.resolve();
  const cancelled = assert.rejects(start);
  await adapter.cancel(sampleSession);
  await cancelled;
  await adapter.start({ ...context, sessionId: nextSession }, () => assert.fail('stale event'));
  started();
  const finish = adapter.finish(nextSession);
  await Promise.resolve();
  const cancelledFinish = assert.rejects(finish);
  await adapter.cancel(nextSession);
  await cancelledFinish;
  exported(nativeCapture(nextSession));
  assert.equal(mocked.calls.filter(call => call === `cancel:${sampleSession}`).length, 2);
  assert.equal(mocked.calls.filter(call => call === 'remove').length, 2);
});

test('a late native listener is removed without opening a cancelled session', async () => {
  let attach!: (listener: { remove(): Promise<void> }) => void;
  const mocked = bridge({ addListener: () => new Promise(resolve => { attach = resolve; }) });
  const adapter = createNativeVision(mocked.plugin, defaultPlatform);
  const started = assert.rejects(adapter.start(context, () => assert.fail('stale event')));
  await adapter.cancel(sampleSession);
  await started;
  attach({ async remove() { mocked.calls.push('removed-late'); } });
  await Promise.resolve();
  assert.deepEqual(mocked.calls, ['removed-late']);
});

test('frame URLs must point to the current session cache and convert to the exact local WebView route', async () => {
  for (const url of [
    'https://localhost/capture.jpg', 'data:image/svg+xml,<svg/>', `file://host${sampleCache}/${sampleSession}/capture.jpg`,
    `file://${sampleCache}/${nextSession}/capture.jpg`, `file://${sampleCache}/../fableshot-vision/${sampleSession}/capture.jpg`,
    `file://${sampleCache}/${sampleSession}/capture.jpg?query`,
  ]) {
    const result = { ...nativeCapture(), frames: [{ frameId: 'capture', url }] };
    const mocked = bridge({ async finish() { return result; } });
    const adapter = createNativeVision(mocked.plugin, defaultPlatform);
    await adapter.start(context, () => {});
    await assert.rejects(adapter.finish(sampleSession), /недоступен локально/);
  }
  for (const convertFileSrc of [() => 'https://outside.test/_capacitor_file_/capture.jpg', () => `${origin}/_capacitor_file_/capture.jpg`]) {
    const adapter = createNativeVision(bridge().plugin, { ...defaultPlatform, convertFileSrc });
    await adapter.start(context, () => {});
    await assert.rejects(adapter.finish(sampleSession), /недоступен локально/);
  }
  assert.equal(localFrameUrl(`blob:${origin}/frame`, { available: true, source: 'camera' }, origin), null);
});

test('zero proposals take manual marks and rescans bound native frame history without changing points', async () => {
  const empty = { ...nativeCapture(), frames: [], observations: [] };
  const adapter = createNativeVision(bridge({ async finish() { return empty; } }).plugin, defaultPlatform);
  await adapter.start(context, () => {});
  assert.deepEqual(await adapter.finish(sampleSession), empty);
  let draft = createDraft(nativeCapture(), DEFAULT_TARGET);
  assert.deepEqual(draftMarks(draft), []);
  const point = { x: .2, y: .2 };
  draft = editDraft(draft, { type: 'add', point, frame: null }, DEFAULT_TARGET);
  draft = mergeScan(draft, nativeCapture(nextSession), nextSession, DEFAULT_TARGET, 1);
  const third = '44d2c797-143f-4924-83d6-e5b61dc794ec';
  draft = mergeScan(draft, nativeCapture(third), third, DEFAULT_TARGET, 1);
  assert.deepEqual(draft.frames.map(frame => frame.sessionId), [nextSession, third]);
  assert.deepEqual(draftMarks(draft).map(mark => mark.point), [point]);
});

test('rotated native axis stays in source pixels and requires an explicit paper contact', async () => {
  const mocked = bridge({ async finish({ sessionId }) { return nativeAxisCapture(sessionId); } });
  const adapter = createNativeVision(mocked.plugin, defaultPlatform);
  await adapter.start(context, () => {});
  const result = await adapter.finish(sampleSession);
  const { image, candidates } = result.observations[0];
  const rect = { x: 10, y: 20, width: 220, height: 290 };
  const endpoints = candidates[0].axis.map(point => originalToPreview(image, rect, point));
  assert.deepEqual(endpoints, [{ x: 120, y: 165 }, { x: 100, y: 166 }]);
  assert.deepEqual(previewToPaper(image, rect, endpoints[0]!), { x: 0, y: 0 });
  const draft = createDraft(result, DEFAULT_TARGET);
  const [proposal] = draftMarks(draft);
  assert.equal(proposal.point, null);
  assert.deepEqual(draftMarks(editDraft(draft, { type: 'confirm', id: proposal.id }, DEFAULT_TARGET)), [proposal]);
  const corrected = editDraft(draft, { type: 'move', id: proposal.id, point: { x: .1, y: 0 } }, DEFAULT_TARGET);
  const rescanned = mergeScan(corrected, nativeAxisCapture(nextSession), nextSession, DEFAULT_TARGET);
  assert.deepEqual(draftMarks(rescanned).map(mark => [mark.state, mark.point]), [
    ['confirmed', { x: .1, y: 0 }], ['conflict', null],
  ]);
});

test('a native contact is visible for correction and only scores after individual confirmation', async () => {
  const sample = nativeAxisCapture();
  const frame = sample.observations[0];
  const point = { x: -40/180, y: 2/180 };
  const region = [{ x: point.x-.04, y: point.y-.04 }, { x: point.x+.04, y: point.y-.04 },
    { x: point.x+.04, y: point.y+.04 }, { x: point.x-.04, y: point.y+.04 }];
  const contact = { point, region, uncertaintyRadius: Math.hypot(.04, .04) };
  const candidate = { ...frame.candidates[0], ...contact, edgeSupport: [
    [{ x: 319, y: 259 }, { x: 320, y: 279 }], [{ x: 323, y: 259 }, { x: 324, y: 279 }],
  ] };
  const capture = { ...sample, observations: [{ ...frame, candidates: [candidate] }],
    tracks: [{ ...sample.tracks[0], ...contact }] };
  const adapter = createNativeVision(bridge({ async finish() { return capture; } }).plugin, defaultPlatform);
  await adapter.start(context, () => {});
  const draft = createDraft(await adapter.finish(sampleSession), DEFAULT_TARGET);
  const [mark] = draftMarks(draft);
  assert.deepEqual(mark.point, point);
  assert.deepEqual(mark.region, region);
  assert.equal(needsReview(mark, DEFAULT_TARGET), true);
  assert.equal(reviewShot(mark, DEFAULT_TARGET), null);
  const confirmed = editDraft(draft, { type: 'confirm', id: mark.id }, DEFAULT_TARGET);
  assert.ok(reviewShot(draftMarks(confirmed)[0], DEFAULT_TARGET));
  assert.deepEqual(draftMarks(confirmed)[0].frame, mark.frame);
  const outside = createDraft({ ...sample, tracks: [{ ...sample.tracks[0], point: { x: 2, y: 1 } }] }, DEFAULT_TARGET);
  assert.equal(draftMarks(outside)[0].point, null);
});

test('CAM-05 uses the frozen request ID as a string and accepts the matching PNG once', async () => {
  const capture = cam05Capture();
  const frozen = { frameId: capture.frames[0].frameId, requestId: capture.observations[0].cam05!.requestId, test: true };
  for (const match of [true, false]) {
    let finishes = 0;
    const mocked = bridge({ async finish() { finishes++; return capture; } });
    const adapter = createNativeVision(mocked.plugin, defaultPlatform);
    await adapter.start(context, () => {});
    mocked.emit({ ...envelope, kind: 'finish-request', sequence: 1, cam05: match ? frozen :
      { ...frozen, frameId: 'capture-9007199254740992', requestId: '9007199254740992' } });
    const answer = adapter.finish(sampleSession);
    assert.equal(adapter.finish(sampleSession), answer);
    if (match) assert.match((await answer).frames[0].url, /\/capture\.png$/);
    else await assert.rejects(answer, /зафиксированному кадру/);
    assert.equal(finishes, 1);
  }
});

test('CAM-05 ABI 1 cannot pass a stale 6 mm result into a different shaft setup', async () => {
  const capture = cam05Capture(sampleSession, '7', true);
  const mocked = bridge({ async finish() { return capture; } });
  const adapter = createNativeVision(mocked.plugin, defaultPlatform);
  await adapter.start({ ...context, spec: { ...context.spec, shaftDiameterMm: 7 } }, () => {});
  mocked.emit({ ...envelope, kind: 'finish-request', sequence: 1,
    cam05: { frameId: 'capture-7', requestId: '7', test: true } });
  await assert.rejects(adapter.finish(sampleSession), /6 мм/);
});

test('calibrated CAM-05 without proposals allows manual review and rejects contradictory evidence', () => {
  const capture = cam05Capture(sampleSession, '7', true);
  const frame = capture.observations[0];
  const observation = { ...frame, engineVersion: 'cam05-reference/1.0.0',
    cam05: { ...frame.cam05!, test: false, status: 'ok' as const, reason: null, mode: 'ridge' as const } };
  const result = { ...capture, observations: [observation] };
  assert.ok(isVisionResult(result, sampleSession));
  const draft = createDraft(result, DEFAULT_TARGET);
  assert.deepEqual(draftMarks(draft), []);
  const point = { x: .1, y: .2 };
  assert.deepEqual(draftMarks(editDraft(draft, { type: 'add', point, frame: null }, DEFAULT_TARGET))[0].point, point);
  for (const patch of [{ status: 'unregistered', scoringEligible: false }, { bgrSha256: 'bad' }, { pngBytes: -1 }]) {
    assert.equal(isVisionResult({ ...result, observations: [{ ...observation, cam05: { ...observation.cam05, ...patch } }] }, sampleSession), false);
  }
  assert.equal(isVisionResult({ ...result, observations: [{ ...observation,
    calibration: { quality: 'unreliable', uncertaintyRadius: null } }] }, sampleSession), false);
});

test('CAM-05 exposes an unassigned contact separately and requires a manual point for a hidden contact', () => {
  const capture = cam05Capture();
  assert.ok(isVisionResult(capture, sampleSession));
  assert.ok(isVisionResult(cam05Capture(sampleSession, '1', true), sampleSession));
  const draft = createDraft(capture, DEFAULT_TARGET);
  const [visible, crossing, bundle] = draftMarks(draft);
  assert.equal(draftMarks(draft).length, 3);
  assert.deepEqual([visible.point, crossing.point, bundle.point], [{ x: 0, y: 0 }, null, null]);
  assert.equal(reviewShot(visible, DEFAULT_TARGET), null);
  assert.equal(editDraft(draft, { type: 'confirm', id: crossing.id }, DEFAULT_TARGET), draft);
  const corrected = editDraft(draft, { type: 'move', id: crossing.id, point: { x: .23, y: .1 } }, DEFAULT_TARGET);
  assert.ok(reviewShot(draftMarks(corrected)[1], DEFAULT_TARGET));
  const point = { x: .1, y: .1 };
  assert.equal(isVisionResult({ ...capture, tracks: [capture.tracks[0], { ...capture.tracks[1], point }] }, sampleSession), false);
  assert.equal(isVisionResult({ ...capture, observations: [{ ...capture.observations[0], cam05: undefined }] }, sampleSession), false);
});
