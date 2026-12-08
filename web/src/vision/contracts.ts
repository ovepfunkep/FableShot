import type { Point, TargetSpec } from '../target.ts';
import { inverse, uprightSize } from './geometry.ts';

export const VISION_SCHEMA_VERSION = 1;
export type Homography = readonly [number, number, number, number, number, number, number, number, number];
export type PixelSegment = readonly [Point, Point];
export type PaperRegion = readonly Point[]; // Ordered vertices in nominal paper coordinates.
export type Contact = { point: Point | null; region: PaperRegion | null; uncertaintyRadius: number | null };
export type FrameGeometry = {
  width: number;
  height: number;
  orientation: 0 | 90 | 180 | 270; // Clockwise from the original raster.
  crop: { x: number; y: number; width: number; height: number }; // Pixels after rotation.
  originalToPaper: Homography | null; // Row-major, original raster pixel edges to paper.
};
export type Candidate = Contact & {
  id: string;
  axis: PixelSegment;
  edgeSupport: readonly PixelSegment[];
  ending: 'visible-contact' | 'interrupted' | 'unknown';
  occlusion: 'clear' | 'occluded' | 'unknown';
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
  { kind: 'finish-request'; schemaVersion: typeof VISION_SCHEMA_VERSION; sessionId: string; sequence: number } |
  { kind: 'aborted'; schemaVersion: typeof VISION_SCHEMA_VERSION; sessionId: string; sequence: number; reason: VisionAbortReason };
export type VisionAbortReason = 'closed' | 'permission-denied' | 'background' | 'camera-unavailable' | 'camera-error';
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
const contact = (value: Record<string, unknown>) => (value.point === null || point(value.point)) &&
  (value.region === null || Array.isArray(value.region) && value.region.length >= 3 && Array.from(value.region).every(point)) &&
  uncertainty(value.uncertaintyRadius);

function isGeometry(value: unknown): value is FrameGeometry {
  if (!record(value) || !integer(value.width) || value.width === 0 || !integer(value.height) || value.height === 0 ||
    (value.orientation !== 0 && value.orientation !== 90 && value.orientation !== 180 && value.orientation !== 270)) return false;
  const { crop, originalToPaper } = value;
  if (!record(crop) || !integer(crop.x) || !integer(crop.y) || !integer(crop.width) || crop.width === 0 ||
    !integer(crop.height) || crop.height === 0) return false;
  const size = uprightSize(value as unknown as FrameGeometry);
  return crop.x + crop.width <= size.width && crop.y + crop.height <= size.height &&
    (originalToPaper === null || Array.isArray(originalToPaper) && originalToPaper.length === 9 &&
      Array.from(originalToPaper).every(finite) && inverse(originalToPaper as unknown as Homography) !== null);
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
    unique(candidates.map(candidate => candidate.id)) && record(timingsMs) && Object.values(timingsMs).every(nonnegative);
}

export function isVisionResult(value: unknown, sessionId: string): value is VisionResult {
  if (!record(value) || value.schemaVersion !== VISION_SCHEMA_VERSION || value.sessionId !== sessionId ||
    !Array.isArray(value.observations) || !Array.isArray(value.frames) || !Array.isArray(value.tracks) ||
    !Array.from(value.observations).every(frame => isFrameObservation(frame) && frame.sessionId === sessionId)) return false;
  const observations = value.observations as FrameObservation[];
  const byFrame = new Map(observations.map(frame => [frame.frameId, new Set(frame.candidates.map(candidate => candidate.id))]));
  const { frames, tracks } = value;
  if (byFrame.size !== observations.length ||
    !Array.from(frames).every(frame => record(frame) && id(frame.frameId) && byFrame.has(frame.frameId) && id(frame.url)) ||
    !unique(frames.map(frame => frame.frameId))) return false;
  const availableFrames = new Set(frames.map(frame => frame.frameId));
  const linked = new Set<string>();
  return Array.from(tracks).every(track => record(track) && id(track.id) && id(track.bestFrameId) &&
    availableFrames.has(track.bestFrameId) && contact(track) &&
    (track.state === 'provisional' || track.state === 'stable' || track.state === 'conflict') &&
    Array.isArray(track.observations) && Array.from(track.observations).every(ref => {
      if (!record(ref) || !id(ref.frameId) || !id(ref.candidateId) || !byFrame.get(ref.frameId)?.has(ref.candidateId)) return false;
      const key = JSON.stringify([ref.frameId, ref.candidateId]);
      if (linked.has(key)) return false;
      linked.add(key);
      return true;
    }) && track.observations.some(ref => ref.frameId === track.bestFrameId)) && unique(tracks.map(track => track.id));
}

export function isVisionEvent(value: unknown, sessionId: string): value is VisionEvent {
  if (!record(value) || value.sessionId !== sessionId || !integer(value.sequence)) return false;
  if (value.kind === 'finish-request') return value.schemaVersion === VISION_SCHEMA_VERSION;
  if (value.kind === 'aborted') return value.schemaVersion === VISION_SCHEMA_VERSION &&
    (value.reason === 'closed' || value.reason === 'permission-denied' || value.reason === 'background' ||
      value.reason === 'camera-unavailable' || value.reason === 'camera-error');
  if (value.kind === 'status') return value.status === 'starting' || value.status === 'scanning' || value.status === 'unavailable';
  return value.kind === 'progress' && integer(value.stable) && integer(value.conflicts) && integer(value.proposals) &&
    value.stable + value.conflicts <= value.proposals && typeof value.registrationFresh === 'boolean' &&
    integer(value.independentViews) && typeof value.verifiedOnAdditionalView === 'boolean' && id(value.trackSetId);
}
