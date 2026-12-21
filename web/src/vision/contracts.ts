import type { Point, TargetSpec, TargetSpot } from '../target.ts';
import { acceptsDiameter, getTargetProfile } from '../target.ts';
import { inverse, uprightSize } from './geometry.ts';

export const VISION_SCHEMA_VERSION = 1;
export type Homography = readonly [number, number, number, number, number, number, number, number, number];
export type PixelSegment = readonly [Point, Point];
export type PaperRegion = readonly Point[]; // Ordered vertices in nominal paper coordinates.
export type Contact = { point: Point | null; region: PaperRegion | null; uncertaintyRadius: number | null };
export type Cam05ScoreRange = readonly [number, number];
export type Cam05Evidence = {
  state: 'visible' | 'crossing' | 'bundle' | 'uncertain';
  contact: Point | null; // Original raster edges, only for a visible contact.
  region: readonly Point[] | null; // Original raster edges.
  scoreRange: Cam05ScoreRange | null;
  scoreBasis: string | null;
};
export type Cam05Frame = { frameId: string; requestId: string; test: boolean; score06?: true };
export const SCORE06_ENGINE = 'score06-paper/1';
export function supportsScore06Profile(spec: TargetSpec) {
  const profile = getTargetProfile(spec.profileId);
  return !!profile && acceptsDiameter(profile, spec.diameterMm) &&
    Number.isFinite(spec.shaftDiameterMm) && spec.shaftDiameterMm >= 1 && spec.shaftDiameterMm <= 20;
}

// New observations carry the selected profile's numeric scores. Re-grade the
// measured local contact in the draft, including observations from older builds.
export type Score06Detail = {
  spot?: TargetSpot;
  uncertaintyMm: number;
  ringOffsetMm?: number;
  positionUncertain: boolean;
  nearby: boolean;
  score: number;
  range: Cam05ScoreRange;
};
export type Score06Observation = {
  requestId: string;
  status: 'ok' | 'check_manually' | 'registration_failed';
  manualReview: true;
  proposals: readonly Point[]; // Paper coordinates in units of one radius, Y down.
  pending: readonly Point[];
  registration?: 'rings' | 'outer_rings' | 'verified_rings' | 'classic' | 'spot' | 'six' | 'triple';
  balanced?: boolean;
  damageAdjusted?: boolean;
  details?: readonly Score06Detail[];
  pendingDetails?: readonly Score06Detail[];
  /** Optional explicit decisions from the single-frame recognizer. */
  scoreRanges?: readonly Cam05ScoreRange[];
  additional?: readonly { point: Point; score: number }[];
};
type StreamSize = { width: number; height: number };
export type Cam05Resolution = {
  boundAnalysis: StreamSize | null;
  boundPreview: StreamSize | null;
  fallback: boolean;
  cropTier: 'up-to-640' | '641-1279' | '1280-plus';
  lumaSharpness: number;
};
type Cam05Observation = Omit<Cam05Frame, 'frameId'> & {
  scoringEligible: boolean;
  status?: 'ok' | 'unregistered';
  reason?: string | null;
  mode?: 'original' | 'ridge' | null;
  bgrSha256?: string;
  pngBytes?: number;
  resolution?: Cam05Resolution;
  unassigned: readonly { id: string; point: Point; scoreRange: Cam05ScoreRange | null }[];
};
export type FrameGeometry = {
  width: number;
  height: number;
  orientation: 0 | 90 | 180 | 270; // Clockwise from the original raster.
  crop: { x: number; y: number; width: number; height: number }; // Pixels after rotation.
  spotMatrices?: readonly Homography[]; // Upright order, each maps sensor edges to one local face.
  originalToPaper: Homography | null; // Row-major, original raster pixel edges to paper.
};
export type Candidate = Contact & {
  id: string;
  axis: PixelSegment;
  edgeSupport: readonly PixelSegment[];
  ending: 'visible-contact' | 'interrupted' | 'unknown';
  occlusion: 'clear' | 'occluded' | 'unknown';
  cam05?: Cam05Evidence;
};
export type FrameObservation = {
  schemaVersion: typeof VISION_SCHEMA_VERSION;
  engineVersion: string;
  sessionId: string;
  frameId: string;
  registrationVersion: number;
  timestamp: number; // Monotonic milliseconds in the attempt.
  image: FrameGeometry;
  calibration: { quality: 'usable' | 'unreliable' | 'unregistered'; uncertaintyRadius: number | null };
  candidates: readonly Candidate[];
  timingsMs: Readonly<Record<string, number>>;
  cam05?: Cam05Observation;
  score06?: Score06Observation;
};
export type ObservationRef = { frameId: string; candidateId: string };
export type Track = Contact & {
  id: string;
  observations: readonly ObservationRef[];
  bestFrameId: string;
  state: 'provisional' | 'stable' | 'conflict';
};
export type ReviewFrame = { frameId: string; url: string }; // Local upright, cropped review raster.
export type VisionResult = {
  schemaVersion: typeof VISION_SCHEMA_VERSION;
  sessionId: string;
  observations: readonly FrameObservation[];
  frames: readonly ReviewFrame[];
  tracks: readonly Track[];
};
export type VisionContext = {
  schemaVersion: typeof VISION_SCHEMA_VERSION;
  sessionId: string;
  spec: TargetSpec;
  expectedCount: number;
  capacity: number;
  numberedCount: number;
  previousSessionId?: string;
};
export type VisionProgress = {
  kind: 'progress';
  sessionId: string;
  sequence: number;
  stable: number;
  conflicts: number;
  proposals: number;
  registrationFresh: boolean;
  independentViews: number;
  verifiedOnAdditionalView: boolean;
  trackSetId: string;
};
export type VisionEvent = VisionProgress |
  { kind: 'status'; sessionId: string; sequence: number; status: 'starting' | 'scanning' | 'unavailable' } |
  { kind: 'finish-request'; schemaVersion: typeof VISION_SCHEMA_VERSION; sessionId: string; sequence: number; cam05?: Cam05Frame } |
  { kind: 'aborted'; schemaVersion: typeof VISION_SCHEMA_VERSION; sessionId: string; sequence: number; reason: VisionAbortReason };
export type VisionAbortReason = 'closed' | 'permission-denied' | 'background' | 'camera-unavailable' | 'camera-error' |
  'analysis-error' | 'analysis-cancelled';
export type VisionCapabilities = { available: false } | { available: true; source: 'camera' | 'replay' };
export interface VisionAdapter {
  capabilities(): Promise<VisionCapabilities>;
  start(context: VisionContext, emit: (event: VisionEvent) => void): Promise<void>;
  finish(sessionId: string): Promise<VisionResult>;
  cancel(sessionId: string): Promise<void>;
  release(sessionId: string): Promise<void>;
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const nonnegative = (value: unknown): value is number => finite(value) && value >= 0;
const integer = (value: unknown): value is number => nonnegative(value) && Number.isSafeInteger(value);
const uncertainty = (value: unknown) => value === null || nonnegative(value);
const point = (value: unknown): value is Point => record(value) && finite(value.x) && finite(value.y);
const segment = (value: unknown): value is PixelSegment => Array.isArray(value) && value.length === 2 && point(value[0]) && point(value[1]);
const unique = (values: readonly string[]) => new Set(values).size === values.length;
const region = (value: unknown) => value === null ||
  Array.isArray(value) && value.length >= 3 && Array.from(value).every(point);
const contact = (value: Record<string, unknown>) => (value.point === null || point(value.point)) &&
  region(value.region) && uncertainty(value.uncertaintyRadius);
const requestId = (value: unknown): value is string => typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value);
const scoreRange = (value: unknown) => value === null || Array.isArray(value) && value.length === 2 &&
  integer(value[0]) && integer(value[1]) && value[0] <= value[1] && value[1] <= 10;

function isCam05Evidence(value: unknown) {
  if (!record(value) || !region(value.region) || !scoreRange(value.scoreRange) ||
      (value.scoreBasis !== null && !id(value.scoreBasis))) return false;
  if (value.state === 'visible') return value.contact === null || point(value.contact);
  if (value.contact !== null) return false;
  if (value.state === 'crossing') return value.scoreBasis === 'occlusion_location';
  return (value.state === 'bundle' || value.state === 'uncertain') && value.region === null && value.scoreRange === null;
}

function isStreamSize(value: unknown) {
  return value === null || record(value) && integer(value.width) && value.width > 0 && integer(value.height) && value.height > 0;
}

function isCam05Resolution(value: unknown, image: FrameGeometry) {
  const edge = Math.max(image.crop.width, image.crop.height);
  return record(value) && isStreamSize(value.boundAnalysis) && isStreamSize(value.boundPreview) &&
    typeof value.fallback === 'boolean' && nonnegative(value.lumaSharpness) &&
    value.cropTier === (edge <= 640 ? 'up-to-640' : edge < 1280 ? '641-1279' : '1280-plus');
}

function isCam05Observation(value: Record<string, unknown>, candidates: Candidate[], image: FrameGeometry) {
  const { cam05, engineVersion, frameId, calibration } = value;
  if (cam05 === undefined) return engineVersion !== 'cam05-test-only/1.0.0' && engineVersion !== 'cam05-reference/1.0.0' &&
    candidates.every(candidate => candidate.cam05 === undefined);
  return record(cam05) && requestId(cam05.requestId) && frameId === `capture-${cam05.requestId}` &&
    typeof cam05.test === 'boolean' &&
    engineVersion === (cam05.test ? 'cam05-test-only/1.0.0' : 'cam05-reference/1.0.0') &&
    typeof cam05.scoringEligible === 'boolean' && record(calibration) &&
    (!cam05.scoringEligible || calibration.quality === 'usable') &&
    (cam05.status === undefined || cam05.status === 'ok' ||
      cam05.status === 'unregistered' && calibration.quality === 'unregistered' && cam05.mode == null &&
      candidates.length === 0 && Array.isArray(cam05.unassigned) && cam05.unassigned.length === 0) &&
    (cam05.bgrSha256 === undefined || typeof cam05.bgrSha256 === 'string' && /^[a-f0-9]{64}$/.test(cam05.bgrSha256)) &&
    (cam05.pngBytes === undefined || integer(cam05.pngBytes) && cam05.pngBytes > 0) &&
    (cam05.resolution === undefined || isCam05Resolution(cam05.resolution, image)) &&
    (cam05.reason === undefined || cam05.reason === null || typeof cam05.reason === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(cam05.reason)) &&
    (cam05.mode === undefined || cam05.mode === null || cam05.mode === 'original' || cam05.mode === 'ridge') &&
    Array.isArray(cam05.unassigned) &&
    Array.from(cam05.unassigned).every(item => record(item) && id(item.id) && point(item.point) && scoreRange(item.scoreRange)) &&
    unique([...candidates.map(candidate => candidate.id), ...cam05.unassigned.map(item => item.id)]) &&
    candidates.every(candidate => isCam05Evidence(candidate.cam05) &&
      (candidate.point === null || !!(cam05.scoringEligible && candidate.cam05?.state === 'visible' && candidate.cam05.contact)));
}

// Shaft contacts allow 5 mm plus at most 4 mm from a partially visible divider.
function paperDetails(items: unknown, length: number, registration: unknown) {
  return Array.isArray(items) && items.length === length && Array.from(items).every(item =>
    record(item) && finite(item.uncertaintyMm) && item.uncertaintyMm >= 0 && item.uncertaintyMm <= 9 &&
    (item.ringOffsetMm === undefined || (finite(item.ringOffsetMm) && Math.abs(item.ringOffsetMm) <= 4)) &&
    typeof item.positionUncertain === 'boolean' && typeof item.nearby === 'boolean' &&
    (registration === 'triple' ? integer(item.spot) && item.spot >= 0 && item.spot <= 2 : item.spot === undefined) &&
    integer(item.score) && Array.isArray(item.range) && scoreRange(item.range) &&
    (item.range[1] - item.range[0] <= 1 || item.range[0] === 0 &&
      (registration === 'six' && item.range[1] === 5 || (registration === 'spot' || registration === 'triple') && item.range[1] === 6)) && item.range[0] <= item.score && item.score <= item.range[1]);
}

function isScore06Observation(value: Record<string, unknown>, image: FrameGeometry) {
  const { score06, calibration, candidates, engineVersion } = value;
  if (score06 === undefined) return !image.spotMatrices && engineVersion !== SCORE06_ENGINE;
  if (engineVersion !== SCORE06_ENGINE || value.cam05 !== undefined || !record(score06) ||
      !requestId(score06.requestId) || value.frameId !== `capture-${score06.requestId}` ||
      !Array.isArray(candidates) || candidates.length || !record(calibration) || score06.manualReview !== true ||
      !Array.isArray(score06.proposals) || !Array.isArray(score06.pending)) return false;
  if (score06.details !== undefined || score06.pendingDetails !== undefined || score06.registration !== undefined ||
      score06.balanced !== undefined || score06.damageAdjusted !== undefined) {
    if (!['rings', 'outer_rings', 'verified_rings', 'classic', 'spot', 'six', 'triple'].some(name => name === score06.registration) ||
        typeof score06.balanced !== 'boolean' || typeof score06.damageAdjusted !== 'boolean' ||
        !paperDetails(score06.details, score06.proposals.length, score06.registration) ||
        !paperDetails(score06.pendingDetails, score06.pending.length, score06.registration) ||
        score06.scoreRanges !== undefined || score06.additional !== undefined) return false;
  }
  if (score06.scoreRanges !== undefined && (!Array.isArray(score06.scoreRanges) ||
      score06.scoreRanges.length !== score06.proposals.length ||
      !score06.scoreRanges.every(range => Array.isArray(range) && scoreRange(range) && (range[1] - range[0] <= 1 || range[0] === 0)))) return false;
  if (score06.additional !== undefined && (!Array.isArray(score06.additional) || score06.additional.length > 12 ||
      !score06.additional.every(item => record(item) && point(item.point) && integer(item.score) && item.score >= 1 && item.score <= 10))) return false;
  const points = [...score06.proposals, ...score06.pending];
  const triple = score06.registration === 'triple';
  if (!!image.spotMatrices !== triple) return false;
  const details = triple ? [...score06.details as Score06Detail[], ...score06.pendingDetails as Score06Detail[]] : [];
  if (!points.every(point) || !unique(points.map((p, i) => JSON.stringify([details[i]?.spot, p.x, p.y])))) return false;
  if (score06.status === 'registration_failed') return !points.length && !(score06.additional as unknown[] | undefined)?.length && calibration.quality === 'unregistered' &&
    image.originalToPaper === null && calibration.uncertaintyRadius === null;
  return calibration.quality === 'usable' && calibration.uncertaintyRadius === 5 / 200 &&
    score06.status === (score06.proposals.length ? 'ok' : 'check_manually');
}

function isGeometry(value: unknown): value is FrameGeometry {
  if (!record(value) || !integer(value.width) || value.width === 0 || !integer(value.height) || value.height === 0 ||
    (value.orientation !== 0 && value.orientation !== 90 && value.orientation !== 180 && value.orientation !== 270)) return false;
  const { crop, originalToPaper, spotMatrices } = value;
  const usable = (m: unknown) => Array.isArray(m) && m.length === 9 && Array.from(m).every(finite) &&
    inverse(m as unknown as Homography) !== null;
  if (spotMatrices !== undefined && (!Array.isArray(spotMatrices) || spotMatrices.length !== 3 ||
      !Array.from(spotMatrices).every(usable) || !usable(originalToPaper))) return false;
  if (!record(crop) || !integer(crop.x) || !integer(crop.y) || !integer(crop.width) || crop.width === 0 ||
    !integer(crop.height) || crop.height === 0) return false;
  const size = uprightSize(value as unknown as FrameGeometry);
  return crop.x + crop.width <= size.width && crop.y + crop.height <= size.height &&
    (originalToPaper === null || usable(originalToPaper));
}

export function isFrameObservation(value: unknown): value is FrameObservation {
  if (!record(value) || value.schemaVersion !== VISION_SCHEMA_VERSION || !id(value.engineVersion) ||
    !id(value.sessionId) || !id(value.frameId) || !integer(value.registrationVersion) ||
    !nonnegative(value.timestamp) || !isGeometry(value.image)) return false;
  const { calibration, candidates, timingsMs } = value;
  return record(calibration) && uncertainty(calibration.uncertaintyRadius) &&
    (calibration.quality === 'usable' || calibration.quality === 'unreliable' || calibration.quality === 'unregistered') &&
    (calibration.quality === 'usable' ? value.image.originalToPaper !== null :
      calibration.quality !== 'unregistered' || value.image.originalToPaper === null) &&
    Array.isArray(candidates) && Array.from(candidates).every(candidate => record(candidate) && id(candidate.id) &&
      contact(candidate) && segment(candidate.axis) && Array.isArray(candidate.edgeSupport) &&
      Array.from(candidate.edgeSupport).every(segment) &&
      (candidate.ending === 'visible-contact' || candidate.ending === 'interrupted' || candidate.ending === 'unknown') &&
      (candidate.occlusion === 'clear' || candidate.occlusion === 'occluded' || candidate.occlusion === 'unknown')) &&
    unique(candidates.map(candidate => candidate.id)) && isCam05Observation(value, candidates, value.image) &&
    isScore06Observation(value, value.image) &&
    record(timingsMs) && Object.values(timingsMs).every(nonnegative);
}

export function isVisionResult(value: unknown, sessionId: string): value is VisionResult {
  if (!record(value) || value.schemaVersion !== VISION_SCHEMA_VERSION || value.sessionId !== sessionId ||
    !Array.isArray(value.observations) || !Array.isArray(value.frames) || !Array.isArray(value.tracks) ||
    !Array.from(value.observations).every(frame => isFrameObservation(frame) && frame.sessionId === sessionId)) return false;
  const observations = value.observations as FrameObservation[];
  const byFrame = new Map(observations.map(frame => [frame.frameId, new Map(frame.candidates.map(candidate => [candidate.id, candidate]))]));
  const cam05 = observations.find(frame => frame.cam05);
  const { frames, tracks } = value;
  // Paper observations contain no component evidence or externally supplied tracks.
  if (observations.some(frame => frame.score06) &&
      (observations.length !== 1 || frames.length !== 1 || tracks.length !== 0)) return false;
  if (byFrame.size !== observations.length ||
    !Array.from(frames).every(frame => record(frame) && id(frame.frameId) && byFrame.has(frame.frameId) && id(frame.url)) ||
    !unique(frames.map(frame => frame.frameId)) || (cam05 && (observations.length !== 1 || frames.length !== 1))) return false;
  const availableFrames = new Set(frames.map(frame => frame.frameId));
  const linked = new Set<string>();
  return Array.from(tracks).every(track => record(track) && id(track.id) && id(track.bestFrameId) &&
    availableFrames.has(track.bestFrameId) && contact(track) &&
    (track.state === 'provisional' || track.state === 'stable' || track.state === 'conflict') &&
    Array.isArray(track.observations) && Array.from(track.observations).every(ref => {
      if (!record(ref) || !id(ref.frameId) || !id(ref.candidateId)) return false;
      const candidate = byFrame.get(ref.frameId)?.get(ref.candidateId);
      if (!candidate) return false;
      if (cam05 && (track.state !== 'provisional' || (track.observations as unknown[]).length !== 1 ||
          (point(track.point) ? !candidate.point || candidate.point.x !== track.point.x || candidate.point.y !== track.point.y : candidate.point !== null))) return false;
      const key = JSON.stringify([ref.frameId, ref.candidateId]);
      if (linked.has(key)) return false;
      linked.add(key);
      return true;
    }) && track.observations.some(ref => ref.frameId === track.bestFrameId)) && unique(tracks.map(track => track.id));
}

export function isVisionEvent(value: unknown, sessionId: string): value is VisionEvent {
  if (!record(value) || value.sessionId !== sessionId || !integer(value.sequence)) return false;
  if (value.kind === 'finish-request') {
    const { cam05 } = value;
    return value.schemaVersion === VISION_SCHEMA_VERSION && (cam05 === undefined || record(cam05) &&
      requestId(cam05.requestId) && cam05.frameId === `capture-${cam05.requestId}` && typeof cam05.test === 'boolean' &&
      (cam05.score06 === undefined || cam05.score06 === true && !cam05.test));
  }
  if (value.kind === 'aborted') return value.schemaVersion === VISION_SCHEMA_VERSION &&
    (value.reason === 'closed' || value.reason === 'permission-denied' || value.reason === 'background' ||
      value.reason === 'camera-unavailable' || value.reason === 'camera-error' || value.reason === 'analysis-error' ||
      value.reason === 'analysis-cancelled');
  if (value.kind === 'status') return value.status === 'starting' || value.status === 'scanning' || value.status === 'unavailable';
  return value.kind === 'progress' && integer(value.stable) && integer(value.conflicts) && integer(value.proposals) &&
    value.stable + value.conflicts <= value.proposals && typeof value.registrationFresh === 'boolean' &&
    integer(value.independentViews) && typeof value.verifiedOnAdditionalView === 'boolean' && id(value.trackSetId);
}
