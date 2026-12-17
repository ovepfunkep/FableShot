import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync, strFromU8 } from 'fflate';
import { diagnosticActualSeries, diagnosticParts, diagnosticPredictions, diagnosticReview, diagnosticZip, fitDiagnosticCase, retainDiagnosticCases, DIAGNOSTIC_LIMITS, diagnosticConsent, copyDiagnosticFrame, observationCopy } from '../src/vision/diagnostics.ts';
import type { DiagnosticCase } from '../src/vision/diagnostics.ts';
import type { Diary } from '../src/persistence.ts';
import { emptyPractice, currentSeries } from '../src/practice.ts';
import { rejectedPredictions, createDraft, editDraft } from '../src/vision/review.ts';
import type { DraftMark } from '../src/vision/review.ts';
import { nativeAxisCapture, cam05Capture, sampleSession, sampleCache } from './vision-native-sample.ts';

const now = 1800000000000;
const spec = { profileId: 'wa-indoor-outer-v1', diameterMm: 400, shaftDiameterMm: 6 };
const data = (id: string, bytes: number, createdAt = now): DiagnosticCase => ({
  id, createdAt, spec, attempts: [], review: null, discardedAttempts: 0, bytes,
});
test('diagnostic consent fails closed when storage is unavailable', () => {
  assert.equal(diagnosticConsent().enabled, false);
});
test('diagnostics retain bounded recent cases and partition archives within native transfer size', () => {
  const cases = Array.from({ length: 40 }, (_, i) => data(String(i), DIAGNOSTIC_LIMITS.caseBytes, now - i));
  cases.push(data('expired', 100, now - 15 * 86400000), data('too-big', DIAGNOSTIC_LIMITS.caseBytes + 1));
  const retained = retainDiagnosticCases(cases, now);
  assert.equal(retained.length, 25);
  assert.equal(retained.at(-1)?.id, '0');
  assert.ok(retained.reduce((n, item) => n + item.bytes, 0) <= DIAGNOSTIC_LIMITS.bytes);
  const parts = diagnosticParts(retained);
  assert.equal(parts.flat().length, retained.length);
  assert.ok(parts.every(part => part.reduce((n, item) => n + item.bytes + 8192, 0) <= DIAGNOSTIC_LIMITS.zipBytes));
});
test('accepted machine points, corrected points and manually added points are distinguished', () => {
  const capture = nativeAxisCapture();
  const track = { ...capture.tracks[0], point: { x: .1, y: .1 } };
  const base: DraftMark = { id: 'track', point: track.point, region: null, uncertaintyRadius: null,
    frame: { sessionId: capture.sessionId, frameId: 'capture' }, state: 'confirmed', prediction: { sessionId: capture.sessionId, track }, miss: false, number: 7 };
  const reviews = diagnosticReview([base, { ...base, id: 'corrected', point: { x: .2, y: .2 } }, { ...base, id: 'manual', prediction: undefined }], spec);
  assert.deepEqual(reviews.map(r => r.label), ['accepted-prediction','user-corrected','user-added']);
  assert.ok(reviews.every(r => !Object.hasOwn(r, 'number')));
});
test('zip preserves original observation and user review without local file paths', async () => {
  const capture = nativeAxisCapture();
  const item: DiagnosticCase = { ...data('case', 1000), attempts: [{ sessionId: capture.sessionId, expectedCount: 3,
    observations: [...capture.observations], tracks: [...capture.tracks],
    frames: [{ frameId: 'capture', jpeg: new Blob([new Uint8Array([255,216,255,217])], { type: 'image/jpeg' }) }], missingFrames: 0 }] };
  const archive = unzipSync(await diagnosticZip([item], 1, 1));
  const metadata = JSON.parse(strFromU8(archive['cases/case/case.json']));
  assert.equal(metadata.attempts[0].observations[0].engineVersion, capture.observations[0].engineVersion);
  assert.equal(metadata.attempts[0].frames[0].jpegBytes, 4);
  assert.equal(metadata.review, null);
  assert.ok(!JSON.stringify(metadata).includes('file://'));
  assert.ok(Object.keys(archive).some(path => path.endsWith('/capture.jpg')));
  assert.equal(JSON.parse(strFromU8(archive['manifest.json'])).schemaVersion, 1);
});

test('CAM-05 diagnostics accept exact local PNG bytes and retain registration evidence', async () => {
  // Generated 32 x 32 black RGB image. Digest covers 3072 zero bytes.
  const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAAZSURBVEhL7cExAQAAAMKg9U/tYQ2gAAAAbgwgAAF6/EsuAAAAAElFTkSuQmCC', 'base64'));
  const bgrSha256 = 'e80232b4d18d0bb7e794be263ba937626f383f9917d4b8a737ba893a8f752293';
  const origin = 'https://localhost';
  const url = `${origin}/_capacitor_file_${sampleCache}/${sampleSession}/capture.png`;
  let requests = 0;
  const fetchFrame = async () => { requests++; return new Response(png); };
  const capture = cam05Capture(sampleSession, '1', true);
  const source = capture.observations[0];
  const observation = { ...source, engineVersion: 'cam05-reference/1.0.0', registrationVersion: 0,
    image: { ...source.image, crop: { x: 20, y: 30, width: 32, height: 32 }, originalToPaper: null },
    calibration: { quality: 'unregistered' as const, uncertaintyRadius: null },
    timingsMs: { total: 15, registration: 14, axes: 0, contacts: 0, frameAgeAtFreeze: 90, freezeToPng: 105 },
    cam05: { ...source.cam05!, test: false, scoringEligible: false, status: 'unregistered' as const,
      reason: 'no_supported_arc_model', mode: null, pngBytes: png.length, bgrSha256,
      resolution: { boundAnalysis: { width: 640, height: 480 }, boundPreview: null, fallback: true,
        cropTier: 'up-to-640' as const, lumaSharpness: 0 } } };
  assert.equal(observationCopy(source).cam05?.resolution, undefined);
  const extra = { ...observation.cam05.resolution, path: 'private', boundAnalysis: { width: 640, height: 480, serial: 'private' } };
  const copied = observationCopy({ ...observation, cam05: { ...observation.cam05, resolution: extra } });
  assert.deepEqual(copied.cam05?.resolution, observation.cam05.resolution);
  const frameId = capture.frames[0].frameId;
  const frame = await copyDiagnosticFrame(url, sampleSession, frameId, true, origin, fetchFrame, observation);
  assert.ok(frame?.png);
  assert.deepEqual(new Uint8Array(await frame.png.arrayBuffer()), png);
  assert.equal(await copyDiagnosticFrame(url, sampleSession, frameId, false, origin, fetchFrame), null);
  assert.equal(await copyDiagnosticFrame(url.replace(origin, 'https://elsewhere.test'), sampleSession, frameId, true, origin, fetchFrame), null);
  assert.equal(await copyDiagnosticFrame(url + '?private=1', sampleSession, frameId, true, origin, fetchFrame), null);
  assert.equal(requests, 1);
  assert.equal(await copyDiagnosticFrame(url, sampleSession, frameId, true, origin, async () => new Response(new Uint8Array([255,216,255,217]))), null);
  const errors: string[] = [];
  for (const bad of [png.slice(0, -1), new Uint8Array(DIAGNOSTIC_LIMITS.pngFrameBytes + 1)]) {
    assert.equal(await copyDiagnosticFrame(url, sampleSession, frameId, true, origin, async () => new Response(bad),
      observation, reason => errors.push(reason)), null);
  }
  assert.equal(await copyDiagnosticFrame(url, sampleSession, frameId, true, origin, fetchFrame, source, reason => errors.push(reason)), null);
  assert.deepEqual(errors, ['invalid_png', 'size_limit', 'invalid_png']);
  const item: DiagnosticCase = { ...data('png-case', 1000), attempts: [{ sessionId: sampleSession, expectedCount: 3,
    observations: [copied],
    tracks: [...capture.tracks], frames: [frame], missingFrames: 0 }] };
  const archive = unzipSync(await diagnosticZip([item], 1, 1));
  const metadata = JSON.parse(strFromU8(archive['cases/png-case/case.json']));
  assert.equal(metadata.attempts[0].frames[0].pngBytes, png.length);
  assert.deepEqual(metadata.attempts[0].observations[0], observation);
  const path = Object.keys(archive).find(path => path.endsWith('.png'))!;
  assert.deepEqual(archive[path], png);
});

test('review metadata exceeding the case limit discards only older attempts or fails explicitly', () => {
  const attempt = (sessionId: string, size: number) => ({ sessionId, expectedCount: 3, observations: [], tracks: [],
    frames: [{ frameId: 'capture-1', png: new Blob([new Uint8Array(size)]) }], missingFrames: 0 });
  const item = fitDiagnosticCase({ ...data('oversize', 0), attempts: [
    attempt('older', 1024 * 1024 - 1024), attempt('latest', DIAGNOSTIC_LIMITS.pngFrameBytes),
  ] });
  assert.equal(item.attempts.length, 2);
  const review = [{ markId: 'x'.repeat(2048), point: null, miss: true, frame: null, prediction: null,
    label: 'user-added' as const, points: 0, code: 'M' }];
  const saved = fitDiagnosticCase({ ...item, review });
  assert.equal(saved.discardedAttempts, 1);
  assert.equal(saved.attempts[0].sessionId, 'latest');
  assert.equal(saved.review, review);
  assert.throws(() => fitDiagnosticCase({ ...saved, review: [{ ...review[0], markId: 'x'.repeat(1024 * 1024) }] }), /6 МБ/);
  assert.equal(item.attempts.length, 2);
});

test('diagnostic actual scores follow the identified diary series, without exporting private links or arrow numbers', async () => {
  const practice = emptyPractice();
  const { round, series } = currentSeries(practice)!;
  const privateLink = { entryId: crypto.randomUUID(), roundId: round.id, seriesId: series.id, token: crypto.randomUUID() };
  const makeDiary = (points: number[]) => ({entries:[{id:privateLink.entryId,practice:{...practice,rounds:[{...round,series:[{...series,
    shots:points.map(p=>({point:{x:.15,y:0},points:p,code:String(p),physicalArrowNumber:7}))}]}]}}]}) as unknown as Diary;
  const first = diagnosticActualSeries(makeDiary([8,8,9]),privateLink);
  const revised = diagnosticActualSeries(makeDiary([9,9,9]),privateLink);
  assert.equal(first.total,25);
  assert.equal(revised.total,27);
  assert.deepEqual(revised.shots,Array.from({length:3},()=>({points:9,code:'9',point:{x:.15,y:0}})));
  assert.equal(diagnosticActualSeries(makeDiary([]),privateLink).status,'empty');
  assert.equal(diagnosticActualSeries({entries:[]} as unknown as Diary,privateLink).status,'removed');
  const item:DiagnosticCase={...data('actual',100), localSeries:privateLink,actualSeries:revised,reviewStatus:'abandoned',
    rejectedPredictions:[{sessionId:sampleSession,trackId:'false-hit'}]};
  const archive=unzipSync(await diagnosticZip([item],1,1));
  const raw=strFromU8(archive['cases/actual/case.json']);
  assert.ok(!raw.includes(privateLink.entryId)&&!raw.includes(privateLink.token)&&!raw.includes('physicalArrowNumber'));
  const parsed=JSON.parse(raw);
  assert.deepEqual(parsed.actualSeries,revised);
  assert.equal(parsed.reviewStatus,'abandoned');
  assert.deepEqual(parsed.rejectedPredictions,item.rejectedPredictions);
});

test('deleting a machine proposal is distinct from a confirmed miss and undo restores the rejection state',()=>{
  const capture=cam05Capture();
  const original=createDraft(capture,spec);
  assert.deepEqual(diagnosticPredictions(capture,spec).map(mark=>mark.points),[10,null,null]);
  const id=original.order[0];
  const deleted=editDraft(original,{type:'delete',id},spec);
  assert.deepEqual(rejectedPredictions(deleted),[{sessionId:capture.sessionId,trackId:capture.tracks[0].id}]);
  assert.deepEqual(rejectedPredictions(editDraft(deleted,{type:'undo'},spec)),[]);
  const miss=editDraft(original,{type:'miss',id},spec);
  assert.deepEqual(rejectedPredictions(miss),[]);
  assert.equal(miss.edits.size,1);
});

test('Score06 diagnostics preserve raw paper observations and distinguish confirmed proposals from manual input', async () => {
  const capture = cam05Capture(sampleSession, '42');
  const source = capture.observations[0];
  const observation = { ...source, engineVersion: 'score06-paper/1', cam05: undefined, candidates: [],
    score06: { requestId: '42', status: 'ok' as const, manualReview: true as const,
      registration: 'rings' as const, balanced: false, damageAdjusted: true,
      details: [false, true].map(positionUncertain => ({ positionUncertain, uncertaintyMm: 3.5,
        nearby: false, score: 8, range: [8, 8] as const })),
      pendingDetails: [{ positionUncertain: false, uncertaintyMm: 5, nearby: false, score: 6, range: [6, 6] as const }],
      proposals: [{ x: .25, y: 0 }, { x: 0, y: .25 }], pending: [{ x: .4, y: .2 }] } };
  const copied = observationCopy(observation);
  assert.deepEqual(copied.score06, observation.score06);
  assert.notEqual(copied.score06!.proposals, observation.score06.proposals);
  assert.notEqual(copied.score06!.details![0].range, observation.score06.details[0].range);
  const mark: DraftMark = { id: `track:${sampleSession}/${source.frameId}/paper-0`, point: { x: .25, y: 0 },
    frame: { sessionId: sampleSession, frameId: source.frameId }, region: null, uncertaintyRadius: .025,
    state: 'confirmed', requiresConfirmation: true, miss: false };
  const review = diagnosticReview([mark, { ...mark, id: `track:${sampleSession}/${source.frameId}/paper-1` },
    { ...mark, id: 'manual:1' }], spec, [copied]);
  assert.deepEqual(review.map(r => r.label), ['accepted-prediction', 'user-corrected', 'user-added']);
  assert.deepEqual(review[0].score06Proposal, { sessionId: sampleSession, frameId: source.frameId, index: 0 });
  assert.equal(review[0].prediction, null);
  const item: DiagnosticCase = { ...data('score06-case', 1000), review, attempts: [{
    sessionId: sampleSession, expectedCount: 3, observations: [copied], tracks: [], frames: [], missingFrames: 1 }] };
  const archive = unzipSync(await diagnosticZip([item], 1, 1));
  assert.deepEqual(JSON.parse(strFromU8(archive['cases/score06-case/case.json'])).attempts[0].observations[0].score06, observation.score06);
});
