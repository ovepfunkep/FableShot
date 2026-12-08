import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync, strFromU8 } from 'fflate';
import { diagnosticParts, diagnosticReview, diagnosticZip, retainDiagnosticCases, DIAGNOSTIC_LIMITS, diagnosticConsent } from '../src/vision/diagnostics.ts';
import type { DiagnosticCase } from '../src/vision/diagnostics.ts';
import type { DraftMark } from '../src/vision/review.ts';
import { nativeAxisCapture } from './vision-native-sample.ts';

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
