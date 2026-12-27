import { zipSync, strToU8 } from 'fflate';
import { localFrameUrl } from './adapter.ts';
import type { VisionResult, FrameObservation, Track, Cam05Resolution, Score06Detail } from './contracts.ts';
import type { VisionSnapshot } from './commit.ts';
import type { DraftMark, RejectedPrediction } from './review.ts';
import type { Diary } from '../persistence.ts';
import { targetSpecForConditions } from '../conditions.ts';
import { markTargetPoint, spotPoint } from '../target.ts';
import { reviewShot } from './review.ts';

export const DIAGNOSTIC_LIMITS = { bytes: 150 * 1024 * 1024, caseBytes: 6 * 1024 * 1024,
  frameBytes: 1400 * 1024, pngFrameBytes: 5 * 1024 * 1024, frames: 4, cases: 500, days: 14 } as const;
const KEY = 'app.fableshot.vision-diagnostics.consent.v1';
const DB = 'fableshot-vision-diagnostics-v1';
const STORE = 'cases';

type Consent = { enabled: boolean; token: string };
type CaptureLink = { caseId: string; token: string };
// Preserve the legacy IndexedDB JPEG shape; CAM-05 stores its exact lossless raster.
type SavedFrame = { frameId: string; jpeg: Blob; png?: never } | { frameId: string; png: Blob; jpeg?: never };
const frameBlob = (frame: SavedFrame) => frame.png ?? frame.jpeg;
const frameExtension = (frame: SavedFrame) => frame.png ? 'png' : 'jpg';
type AttemptData = { sessionId: string; expectedCount: number; observations: FrameObservation[]; tracks: Track[];
  predictions?: { trackId: string; points: number | null; code: string | null }[];
  frames: SavedFrame[]; missingFrames: number; frameError?: 'size_limit' | 'invalid_png' | 'read_failed' };
type ReviewData = { markId: string; point: DraftMark['point']; miss: boolean; frame: DraftMark['frame'];
  prediction: { sessionId: string; trackId: string } | null;
  score06Proposal?: { sessionId: string; frameId: string; index: number };
  label: 'accepted-prediction' | 'user-corrected' | 'user-added';
  points: number | null; code: string | null;
  coordinateSource?: 'prediction' | 'photo' | 'target' | 'miss' | 'unspecified' };
// The diary link is stored only in local IndexedDB, never in the diagnostic export.
export type DiagnosticSeriesLink = Pick<VisionSnapshot, 'entryId' | 'roundId' | 'seriesId'> & { token: string };
export type DiagnosticActualSeries = { source: 'diary'; status: 'recorded' | 'empty' | 'removed';
  shots: { points: number; code: string; point?: DraftMark['point']; spot?: 0 | 1 | 2 }[]; count: number; total: number; target: VisionSnapshot['spec'] | null };
export type DiagnosticCase = { id: string; createdAt: number; revision?: string; spec: VisionSnapshot['spec']; attempts: AttemptData[];
  discardedAttempts: number; review: ReviewData[] | null; bytes: number;
  localSeries?: DiagnosticSeriesLink; actualSeries?: DiagnosticActualSeries | null;
  reviewStatus?: 'committed' | 'abandoned'; rejectedPredictions?: RejectedPrediction[] };
const links = new WeakMap<VisionSnapshot, CaptureLink>();
let tail: Promise<unknown> = Promise.resolve();
let failure = '';
const frameErrors = {
  size_limit: 'Кадр превышает лимит диагностики. В ZIP остались только данные анализа этого кадра.',
  invalid_png: 'PNG повреждён или не соответствует размеру кадра. Повторить анализ этого кадра по ZIP нельзя.',
  read_failed: 'Не удалось сохранить часть диагностических кадров.',
};
class DiagnosticLimitError extends Error {}

export function diagnosticConsent(): Consent {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (raw?.enabled === true && typeof raw.token === 'string') return { enabled: true, token: raw.token };
  } catch { /* fail closed */ }
  return { enabled: false, token: '' };
}

export function setDiagnosticConsent(enabled: boolean) {
  localStorage.setItem(KEY, JSON.stringify({ enabled, token: crypto.randomUUID() }));
}
function permitted(link: CaptureLink) {
  const consent = diagnosticConsent();
  return consent.enabled && consent.token === link.token;
}
function serial<T>(work: () => Promise<T>): Promise<T> {
  const job = tail.then(work);
  tail = job.catch(() => {});
  return job;
}
function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Хранилище диагностики недоступно.'));
    request.onblocked = () => reject(new Error('Хранилище диагностики занято.'));
  });
}
async function updateCases<T>(update: (cases: DiagnosticCase[]) => { next: DiagnosticCase[]; value: T }): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const request = store.getAll();
      let value: T;
      let limitError: DiagnosticLimitError | undefined;
      request.onsuccess = () => {
        try {
          const previous = request.result as DiagnosticCase[];
          const result = update(previous);
          value = result.value;
          const keep = new Set(result.next.map(item => item.id));
          const old = new Map(previous.map(item => [item.id, item]));
          previous.forEach(item => { if (!keep.has(item.id)) store.delete(item.id); });
          // Each write invalidates any older export snapshot of the same series.
          result.next.forEach(item => { if (old.get(item.id) !== item) store.put({ ...item, revision: crypto.randomUUID() }); });
        } catch (error) {
          if (error instanceof DiagnosticLimitError) limitError = error;
          tx.abort();
        }
      };
      tx.oncomplete = () => resolve(value);
      tx.onerror = tx.onabort = () => reject(limitError ?? new Error('Не удалось изменить хранилище диагностики.'));
    });
  } finally { db.close(); }
}

function describeAttempt(attempt: AttemptData) {
  const { frames, ...metadata } = attempt;
  return { ...metadata, frames: frames.map(frame => ({ frameId: frame.frameId, ...(frame.png ? { pngBytes: frame.png.size } : { jpegBytes: frame.jpeg.size }) })) };
}
function caseMetadata(item: DiagnosticCase) {
  return { id: item.id, date: new Date(item.createdAt).toISOString().slice(0, 10), target: item.spec,
    discardedAttempts: item.discardedAttempts, review: item.review,
    ...(item.reviewStatus ? { reviewStatus: item.reviewStatus } : {}),
    ...(item.rejectedPredictions ? { rejectedPredictions: item.rejectedPredictions.map(({sessionId, trackId}) => ({sessionId, trackId})) } : {}),
    ...(item.actualSeries !== undefined ? { actualSeries: item.actualSeries } : {}),
    attempts: item.attempts.map(describeAttempt) };
}
function measured(item: DiagnosticCase): DiagnosticCase {
  const bytes = strToU8(JSON.stringify(caseMetadata(item))).length +
    item.attempts.reduce((sum, attempt) => sum + attempt.frames.reduce((n, frame) => n + frameBlob(frame).size, 0), 0);
  return { ...item, bytes };
}
// Apply the same budget when adding review metadata as when appending a capture.
// If the newest attempt alone cannot fit, abort the update and keep the previous case.
export function fitDiagnosticCase(input: DiagnosticCase): DiagnosticCase {
  let item = measured(input);
  while (item.bytes > DIAGNOSTIC_LIMITS.caseBytes || item.attempts.length > DIAGNOSTIC_LIMITS.frames ||
      item.attempts.reduce((n, a) => n + a.frames.length, 0) > DIAGNOSTIC_LIMITS.frames) {
    if (item.attempts.length <= 1) throw new DiagnosticLimitError('Серия превысила лимит диагностики 6 МБ. Последнее изменение не сохранено в ZIP.');
    item = measured({ ...item, attempts: item.attempts.slice(1), discardedAttempts: item.discardedAttempts + 1 });
  }
  return item;
}
export function retainDiagnosticCases(cases: readonly DiagnosticCase[], now = Date.now()): DiagnosticCase[] {
  const kept: DiagnosticCase[] = [];
  let bytes = 0;
  for (const item of [...cases].sort((a, b) => b.createdAt - a.createdAt)) {
    if (item.createdAt < now - DIAGNOSTIC_LIMITS.days * 86400000 || item.bytes > DIAGNOSTIC_LIMITS.caseBytes ||
        bytes + item.bytes > DIAGNOSTIC_LIMITS.bytes || kept.length >= DIAGNOSTIC_LIMITS.cases) continue;
    kept.push(item);
    bytes += item.bytes;
  }
  return kept.sort((a, b) => a.createdAt - b.createdAt);
}

export function diagnosticReview(marks: readonly DraftMark[], spec: VisionSnapshot['spec'], observations: readonly FrameObservation[] = []): ReviewData[] {
  // Score06 has no legacy tracks. Match its review IDs to the original
  // observation and retain the explicit proposal index instead of inventing a track.
  const paper = new Map(observations.flatMap(o => (o.score06?.proposals ?? []).map((point, index) =>
    [`track:${o.sessionId}/${o.frameId}/paper-${index}` as string, {
      point: spotPoint(point, o.score06?.details?.[index].spot),
      ref: { sessionId: o.sessionId, frameId: o.frameId, index },
    }] as const)));
  return marks.map(mark => {
    const prediction = mark.prediction;
    const proposal = paper.get(mark.id);
    const original = prediction?.track.point ?? proposal?.point;
    // Confirming a backstop miss keeps its measured photo point. An
    // explicit manual miss clears the point and remains a correction.
    const unchanged = !!original && !!mark.point && original.x === mark.point.x && original.y === mark.point.y;
    const shot = reviewShot(mark, spec);
    return { markId: mark.id, point: mark.point && { x: mark.point.x, y: mark.point.y }, miss: mark.miss,
      frame: mark.frame && { sessionId: mark.frame.sessionId, frameId: mark.frame.frameId },
      prediction: prediction ? { sessionId: prediction.sessionId, trackId: prediction.track.id } : null,
      ...(proposal ? { score06Proposal: proposal.ref } : {}),
      label: prediction || proposal ? unchanged ? 'accepted-prediction' : 'user-corrected' : 'user-added',
      points: shot?.points ?? null, code: shot?.code ?? null,
      coordinateSource: mark.reviewOrigin ?? (unchanged ? 'prediction' : 'unspecified') };
  });
}
function paperDetailCopy({ spot, score, range, nearby, positionUncertain, uncertaintyMm, ringOffsetMm }: Score06Detail) {
  return { ...(spot !== undefined && { spot }), score, range: [range[0], range[1]] as const, nearby, positionUncertain, uncertaintyMm,
    ...(ringOffsetMm !== undefined && { ringOffsetMm }) };
}

function resolutionCopy({ boundAnalysis, boundPreview, fallback, cropTier, lumaSharpness }: Cam05Resolution) {
  const size = (s: Cam05Resolution['boundAnalysis']) => s && { width: s.width, height: s.height };
  return { boundAnalysis: size(boundAnalysis), boundPreview: size(boundPreview), fallback, cropTier, lumaSharpness };
}
export function observationCopy(o: FrameObservation): FrameObservation {
  const { schemaVersion, engineVersion, sessionId, frameId, registrationVersion, timestamp, image, calibration, candidates, timingsMs, cam05, score06 } = o;
  return { schemaVersion, engineVersion, sessionId, frameId, registrationVersion, timestamp, image, calibration,
    candidates: candidates.map(({ id, axis, edgeSupport, ending, occlusion, point, region, uncertaintyRadius, cam05: evidence }) =>
      ({ id, axis, edgeSupport, ending, occlusion, point, region, uncertaintyRadius, ...(evidence ? { cam05: {
        state: evidence.state, contact: evidence.contact, region: evidence.region, scoreRange: evidence.scoreRange, scoreBasis: evidence.scoreBasis,
      } } : {}) })), timingsMs,
    ...(cam05 ? { cam05: { requestId: cam05.requestId, test: cam05.test, scoringEligible: cam05.scoringEligible,
      status: cam05.status, reason: cam05.reason, mode: cam05.mode,
      bgrSha256: cam05.bgrSha256, pngBytes: cam05.pngBytes,
      ...(cam05.resolution ? { resolution: resolutionCopy(cam05.resolution) } : {}),
      unassigned: cam05.unassigned.map(({ id, point, scoreRange }) => ({ id, point, scoreRange })),
    } } : {}),
    ...(score06 ? { score06: { requestId: score06.requestId, status: score06.status, manualReview: true,
      proposals: score06.proposals.map(({ x, y }) => ({ x, y })),
      pending: score06.pending.map(({ x, y }) => ({ x, y })),
      ...(score06.details && { registration: score06.registration, balanced: score06.balanced,
        damageAdjusted: score06.damageAdjusted, details: score06.details.map(paperDetailCopy),
        pendingDetails: score06.pendingDetails?.map(paperDetailCopy) }),
      ...(score06.scoreRanges && { scoreRanges: score06.scoreRanges.map(([low, high]) => [low, high] as const) }),
      ...(score06.additional && { additional: score06.additional.map(({ point: { x, y }, score }) => ({ point: { x, y }, score })) }),
    } } : {}) };
}
function trackCopy(t: Track): Track {
  const { id, observations, bestFrameId, state, point, region, uncertaintyRadius } = t;
  return { id, observations, bestFrameId, state, point, region, uncertaintyRadius };
}
export function beginDiagnosticCapture(snapshot: VisionSnapshot) {
  const consent = diagnosticConsent();
  if (!consent.enabled) { links.delete(snapshot); return; }
  const link = links.get(snapshot);
  if (!link || link.token !== consent.token) links.set(snapshot, { caseId: crypto.randomUUID(), token: consent.token });
}
export async function copyDiagnosticFrame(url: string, sessionId: string, frameId: string, png: boolean, origin: string,
  fetchFrame: typeof fetch = fetch, observation?: FrameObservation,
  report?: (reason: NonNullable<AttemptData['frameError']>) => void): Promise<SavedFrame | null> {
  const local = localFrameUrl(url, { available: true, source: 'camera' }, origin);
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(sessionId) || !local ||
      !new URL(local).pathname.endsWith('/cache/fableshot-vision/' + sessionId + '/capture.' + (png ? 'png' : 'jpg'))) return null;
  try {
    const response = await fetchFrame(local, { redirect: 'error', credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(4000) });
    if (!response.ok) return null;
    const blob = await response.blob();
    const signature = png ? [137, 80, 78, 71, 13, 10, 26, 10] : [255, 216, 255];
    if (blob.size > (png ? DIAGNOSTIC_LIMITS.pngFrameBytes : DIAGNOSTIC_LIMITS.frameBytes)) {
      report?.('size_limit');
      return null;
    }
    const header = new Uint8Array(await blob.slice(0, 33).arrayBuffer());
    if (blob.size <= signature.length || !signature.every((byte, i) => header[i] === byte)) return null;
    if (png) {
      const crop = observation?.image.crop;
      const bytes = observation?.cam05?.pngBytes;
      const view = new DataView(header.buffer);
      const end = new Uint8Array(await blob.slice(-12).arrayBuffer());
      if (blob.size < 57 || view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452 ||
          (crop && (view.getUint32(16) !== crop.width || view.getUint32(20) !== crop.height)) ||
          (bytes !== undefined && blob.size !== bytes) ||
          ![0,0,0,0,73,69,78,68,174,66,96,130].every((byte, i) => end[i] === byte)) {
        report?.('invalid_png');
        return null;
      }
    }
    // Native camera files are generated from the analyzed raster, not imported gallery media.
    return png ? { frameId, png: new Blob([blob], { type: 'image/png' }) }
      : { frameId, jpeg: new Blob([blob], { type: 'image/jpeg' }) };
  } catch { return null; }
}

export async function collectVisionDiagnostics(snapshot: VisionSnapshot, result: VisionResult, expectedCount: number) {
  const link = links.get(snapshot);
  if (!link || !permitted(link) || result.observations.some(observation => observation.cam05?.test)) return;
  try {
    // Start copying immediately and reserve the write order synchronously. A
    // quick review or diary write cannot overtake the attempt in storage.
    const pending = (async () => {
    if (!permitted(link)) return;
    const frames: SavedFrame[] = [];
    let frameError: AttemptData['frameError'];
    for (const frame of result.frames.slice(0, DIAGNOSTIC_LIMITS.frames)) {
      if (!permitted(link)) return;
      const observation = result.observations.find(item => item.frameId === frame.frameId);
      if (!observation) continue;
      const saved = await copyDiagnosticFrame(frame.url, result.sessionId, frame.frameId, !!(observation.cam05 || observation.score06),
        window.location.origin, fetch, observation, reason => { frameError = reason; });
      if (saved) frames.push(saved);
      else frameError ??= 'read_failed';
    }
    const attempt: AttemptData = { sessionId: result.sessionId, expectedCount,
      observations: result.observations.map(observationCopy), tracks: result.tracks.map(trackCopy),
      predictions: diagnosticPredictions(result, snapshot.spec),
      frames, missingFrames: result.frames.length - frames.length, frameError };
    return attempt;
    })();
    await serial(async () => {
    const attempt = await pending;
    if (!attempt || !permitted(link)) return;
    await updateCases(previous => {
      if (!permitted(link)) return { next: previous, value: undefined };
      const old = previous.find(item => item.id === link.caseId);
      const attempts = [...(old?.attempts ?? []).filter(a => a.sessionId !== attempt.sessionId), attempt];
      const spec = { profileId: snapshot.spec.profileId, diameterMm: snapshot.spec.diameterMm, shaftDiameterMm: snapshot.spec.shaftDiameterMm };
      const item = fitDiagnosticCase({ ...old, id: link.caseId, createdAt: old?.createdAt ?? Date.now(), spec, attempts,
        localSeries: { entryId: snapshot.entryId, roundId: snapshot.roundId, seriesId: snapshot.seriesId, token: link.token },
        actualSeries: old?.actualSeries ?? null, discardedAttempts: old?.discardedAttempts ?? 0, review: old?.review ?? null, bytes: 0 });
      return { next: retainDiagnosticCases([...previous.filter(p => p.id !== item.id), item]), value: undefined };
    });
    });
    failure = '';
  } catch (error) { failure = error instanceof DiagnosticLimitError ? error.message : 'Не удалось сохранить часть диагностических данных.'; }
}
export async function confirmVisionDiagnostics(snapshot: VisionSnapshot, marks: readonly DraftMark[],
  rejected: readonly RejectedPrediction[] = [], status: 'committed' | 'abandoned' = 'committed') {
  const link = links.get(snapshot);
  if (!link || !permitted(link)) return;
  try {
    await serial(() => updateCases(previous => {
      if (!permitted(link)) return { next: previous, value: undefined };
      const next = previous.map(item => item.id === link.caseId ? fitDiagnosticCase({ ...item, review: diagnosticReview(marks.filter(mark => mark.state === 'confirmed'), snapshot.spec, item.attempts.flatMap(a => a.observations)),
        reviewStatus: status, rejectedPredictions: rejected.map(({sessionId, trackId}) => ({sessionId, trackId})) }) : item);
      return { next: retainDiagnosticCases(next), value: undefined };
    }));
  } catch (error) { failure = error instanceof DiagnosticLimitError ? error.message : 'Не удалось сохранить подтверждение диагностики.'; }
}
export function diagnosticPredictions(result: VisionResult, spec: VisionSnapshot['spec']) {
  return result.tracks.map(track => {
    const observation = result.observations.find(item => item.frameId === track.bestFrameId);
    const shot = observation?.calibration.quality === 'usable' && track.point ? markTargetPoint(track.point, spec) : null;
    return { trackId: track.id, points: shot?.points ?? null, code: shot?.code ?? null };
  });
}
export function diagnosticActualSeries(diary: Diary, link: DiagnosticSeriesLink): DiagnosticActualSeries {
  const entry = diary.entries.find(item => item.id === link.entryId && !item.deletedAt);
  const series = entry?.practice.rounds.find(round => round.id === link.roundId)?.series.find(item => item.id === link.seriesId);
  const shots = (series?.shots ?? []).map(({ points, code, point, spot }) => ({ points, code, ...(spot !== undefined && { spot }), point: point ? { x: point.x, y: point.y } : null }));
  const target = series ? targetSpecForConditions(series.conditions) : null;
  return { source: 'diary', status: !series ? 'removed' : shots.length ? 'recorded' : 'empty', shots,
    count: shots.length, total: shots.reduce((sum, shot) => sum + shot.points, 0), target };
}
export async function syncVisionDiary(diary: Diary, before?: Diary) {
  const consent = diagnosticConsent();
  if (!consent.enabled || diary === before || diary.entries === before?.entries) return;
  // Only successful diary writes feed this path. The private key never leaves IndexedDB.
  const oldEntries = new Map(before?.entries.map(entry => [entry.id, entry]) ?? []);
  const currentIds = new Set(diary.entries.map(entry => entry.id));
  const changed = before ? new Set([...diary.entries.filter(entry => oldEntries.get(entry.id) !== entry).map(entry => entry.id),
    ...before.entries.filter(entry => !currentIds.has(entry.id)).map(entry => entry.id)]) : null;
  if (changed && !changed.size) return;
  try {
    await serial(() => updateCases(previous => {
      if (!permitted({ caseId: '', token: consent.token })) return { next: previous, value: undefined };
      const next = previous.map(item => {
        if (!item.localSeries || item.localSeries.token !== consent.token || changed && !changed.has(item.localSeries.entryId)) return item;
        const actualSeries = diagnosticActualSeries(diary, item.localSeries);
        if (JSON.stringify(actualSeries) === JSON.stringify(item.actualSeries)) return item;
        return fitDiagnosticCase({ ...item, actualSeries });
      });
      return { next: retainDiagnosticCases(next), value: undefined };
    }));
  } catch (error) { failure = error instanceof DiagnosticLimitError ? error.message : 'Не удалось сохранить фактическую серию в диагностике.'; }
}
export async function readDiagnosticCases() {
  return serial(() => updateCases(previous => {
    const next = retainDiagnosticCases(previous);
    return { next, value: next };
  }));
}
export async function diagnosticSummary() {
  const cases = await readDiagnosticCases();
  const missing = cases.flatMap(item => item.attempts).reverse().find(attempt => attempt.missingFrames > 0);
  return { cases: cases.length, frames: cases.reduce((n, item) => n + item.attempts.reduce((m, a) => m + a.frames.length, 0), 0),
    bytes: cases.reduce((n, item) => n + item.bytes, 0), parts: cases.length ? 1 : 0,
    error: failure || (missing ? frameErrors[missing.frameError ?? 'read_failed'] : '') };
}
export async function removeExportedDiagnosticCases(exported: readonly DiagnosticCase[]) {
  const versions = new Map(exported.map(item => [item.id, item.revision]));
  return serial(() => updateCases(previous => ({
    next: previous.filter(item => !versions.has(item.id) || versions.get(item.id) !== item.revision),
    value: undefined,
  })));
}
export async function clearVisionDiagnostics() {
  // Rotate consent even if collection is enabled, so an in-flight capture cannot resurrect deleted data.
  setDiagnosticConsent(diagnosticConsent().enabled);
  await serial(() => updateCases(() => ({ next: [], value: undefined })));
  failure = '';
}
export function diagnosticParts(cases: readonly DiagnosticCase[]): DiagnosticCase[][] {
  return cases.length ? [[...cases]] : [];
}
export async function diagnosticZip(cases: readonly DiagnosticCase[], part: number, parts: number): Promise<Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  const safe = (value: string) => encodeURIComponent(value).replace(/\./g, '%2E');
  for (const item of cases) {
    const folder = 'cases/' + safe(item.id);
    files[folder + '/case.json'] = strToU8(JSON.stringify(caseMetadata(item)));
    for (const attempt of item.attempts) {
      for (const frame of attempt.frames) {
        const name = folder + '/' + safe(attempt.sessionId) + '/' + safe(frame.frameId) + '.' + frameExtension(frame);
        files[name] = new Uint8Array(await frameBlob(frame).arrayBuffer());
      }
    }
  }
  files['manifest.json'] = strToU8(JSON.stringify({ schemaVersion: 1, product: 'FableShot Vision',
    part, parts, cases: cases.map(item => item.id),
    truth: 'Predictions are machine estimates. User review may be biased; actualSeries contains current saved diary scores and entered target coordinates (when available), not independently measured contact coordinates. It follows the scanned series even when review was abandoned. Rejected predictions and abandoned reviews are explicit.',
    units: 'Paper coordinates: x right, y down, nominal radius = 1. Images are upright cropped JPEGs (legacy) or exact lossless CAM-05 / Score06 PNGs; observation geometry maps original raster.',
    cam05: 'ABI 1, 400 mm face, 6 mm shaft. Optional bgrSha256 hashes packed BGR8 rows of the upright crop before JNI (NV21, BT.601 limited). frameAgeAtFreeze and freezeToPng are Android durations, separate from core total.',
    resolution: 'image gives delivered pixels and upright crop. Optional cam05.resolution records CameraX bound sizes, explicit bind retry (fallback), crop long edge tier in pixels and sampled mean squared luma Laplacian.',
    score06: 'Raw paper proposals and pending points are distinct. Review links use sessionId, frameId and zero-based proposal index, not legacy tracks. Pending points are not confirmed scores.',
    privacy: 'Local opt-in capture. No diary/account identifiers, physical arrow numbers or file URLs.' }, null, 2));
  return zipSync(files, { level: 0 });
}
