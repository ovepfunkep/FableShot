import { getTargetProfile, isOnTargetInput, markTargetPoint, scorePoint, spotPoint, targetInput } from '../target.ts';
import type { Point, Shot, TargetSpec } from '../target.ts';
import { supportsScore06Profile } from './contracts.ts';
import type { Cam05ScoreRange, FrameObservation, PaperRegion, Track, VisionResult } from './contracts.ts';

export type FrameReference = { sessionId: string; frameId: string };
export type RejectedPrediction = { sessionId: string; trackId: string };
export type DraftFrame = FrameReference & { observation: FrameObservation; url: string };
export type DraftMark = {
  id: string;
  point: Point | null;
  region: PaperRegion | null;
  uncertaintyRadius: number | null;
  frame: FrameReference | null;
  state: Track['state'] | 'confirmed';
  prediction?: { sessionId: string; track: Track };
  requiresConfirmation?: boolean;
  scoreRange?: Cam05ScoreRange;
  ringOffsetMm?: number;
  additional?: true;
  positionUncertain?: true;
  confirmedScore?: number;
  checkX?: true;
  confirmedX?: boolean;
  reviewOrigin?: 'photo' | 'target' | 'miss';
  miss: boolean;
  number?: number;
};
type Edit = { mark: DraftMark; deleted?: true };
type History = { selected: string | null } & (
  { kind: 'mark'; id: string; before?: Edit } | { kind: 'order'; first: string; second: string }
);
export type ReviewDraft = {
  sessionId: string;
  proposals: ReadonlyMap<string, DraftMark>;
  edits: ReadonlyMap<string, Edit>;
  order: readonly string[];
  frames: readonly DraftFrame[];
  selected: string | null;
  history: readonly History[];
  nextId: number;
};

const machineId = (id: string) => `track:${id}`;
export const sameFrame = (a: FrameReference, b: FrameReference) => a.sessionId === b.sessionId && a.frameId === b.frameId;
export function draftMarks(draft: ReviewDraft): DraftMark[] {
  return draft.order.flatMap(id => {
    const edit = draft.edits.get(id);
    const mark = edit?.mark ?? draft.proposals.get(id);
    return mark && !edit?.deleted ? [mark] : [];
  });
}

export function rejectedPredictions(draft: ReviewDraft): RejectedPrediction[] {
  return [...draft.edits.values()].flatMap(edit => edit.deleted && edit.mark.prediction
    ? [{ sessionId: edit.mark.prediction.sessionId, trackId: edit.mark.prediction.track.id }] : []);
}

export function reviewShot(mark: DraftMark, spec: TargetSpec): Shot | null {
  if (mark.requiresConfirmation && mark.state !== 'confirmed') return null;
  const local = !mark.miss && mark.point ? targetInput(mark.point, getTargetProfile(spec.profileId)!) : null;
  const geometric = mark.miss ? { point: null, points: 0, code: 'M' } : local && markTargetPoint(local.point, spec);
  if (!geometric) return null;
  const measured = local && mark.ringOffsetMm
    ? scorePoint({ x: paperRadius(local.point, mark.ringOffsetMm), y: 0 }, spec) : geometric;
  const chosen = mark.confirmedScore ?? measured.points;
  if (mark.confirmedScore !== undefined && (!mark.scoreRange || !Number.isInteger(chosen) ||
      chosen < mark.scoreRange[0] || chosen > mark.scoreRange[1])) return null;
  const code = chosen === 0 ? 'M' : chosen === 10 && (mark.confirmedX ?? (measured.code === 'X')) ? 'X' : String(chosen);
  if (chosen && (!local || !geometric.point || !getTargetProfile(spec.profileId)?.zones.some(zone => zone.code === code))) return null;
  const shot: Shot = { points: chosen, code, point: chosen && local ? local.point : null };
  if (local?.spot !== undefined) shot.spot = local.spot;
  if (!chosen && local && !geometric.points) shot.missPoint = local.point;
  if (mark.number !== undefined) shot.physicalArrowNumber = mark.number;
  return shot;
}

export function localPoint(point: Point, spec: TargetSpec) {
  return targetInput(point, getTargetProfile(spec.profileId)!).point;
}

// A local colour boundary can move on torn paper. The marker stays on the
// measured shaft contact, only its scoring radius changes.
function paperRadius(point: Point, ringOffsetMm: number) {
  return Math.max(0, Math.hypot(point.x, point.y) - ringOffsetMm / 200);
}

export function paperScoreRange(point: Point, spec: TargetSpec, uncertaintyMm = 5, ringOffsetMm = 0): readonly [number, number] {
  const radius = paperRadius(localPoint(point, spec), ringOffsetMm);
  const delta = uncertaintyMm / 200;
  return [scorePoint({ x: radius + delta, y: 0 }, spec).points,
    scorePoint({ x: Math.max(0, radius - delta), y: 0 }, spec).points];
}

export function needsReview(mark: DraftMark, spec: TargetSpec): boolean {
  const shot = reviewShot(mark, spec);
  if (!shot) return true;
  if (mark.state === 'confirmed') return false;
  if (shot.points === 0 || mark.state !== 'stable' || !mark.point || mark.uncertaintyRadius === null) return true;
  const local = localPoint(mark.point, spec);
  const distance = Math.hypot(local.x, local.y);
  const radius = mark.region?.reduce((radius, point) =>
    Math.max(radius, Math.hypot(point.x - mark.point!.x, point.y - mark.point!.y)), mark.uncertaintyRadius) ?? mark.uncertaintyRadius;
  const minimum = Math.max(0, distance - radius);
  const maximum = distance + radius;
  if (!Number.isFinite(maximum)) return true;
  return scorePoint({ x: minimum, y: 0 }, spec).code !== scorePoint({ x: maximum, y: 0 }, spec).code;
}

function firstMark(draft: ReviewDraft, spec: TargetSpec) {
  const marks = draftMarks(draft);
  return (marks.find(mark => needsReview(mark, spec)) ??
    marks.find(mark => mark.state !== 'confirmed') ?? marks[0])?.id ?? null;
}

export function createDraft(result: VisionResult, spec: TargetSpec): ReviewDraft {
  return mergeScan({ sessionId: '', proposals: new Map(), edits: new Map(), order: [], frames: [],
    selected: null, history: [], nextId: 1 }, result, result.sessionId, spec);
}

export function mergeScan(draft: ReviewDraft, result: VisionResult, expectedSessionId: string, spec: TargetSpec,
  previousFrameSessions = Infinity): ReviewDraft {
  if (result.sessionId !== expectedSessionId || result.sessionId === draft.sessionId) return draft;
  const { sessionId } = result;
  const frames = result.frames.map(frame => ({ ...frame, sessionId,
    observation: result.observations.find(observation => observation.frameId === frame.frameId)! }));
  const entries = result.tracks.map(track => {
    const id = machineId(track.id);
    const observation = frames.find(frame => frame.frameId === track.bestFrameId)?.observation;
    const radius = track.uncertaintyRadius;
    const calibrationRadius = observation?.calibration.uncertaintyRadius;
    const state = draft.edits.size && !draft.order.includes(id) ? 'conflict' : track.state;
    return [id, {
      id, point: observation?.calibration.quality === 'usable' && track.point && isOnTargetInput(track.point, spec) ? track.point : null,
      region: observation?.calibration.quality === 'usable' ? track.region : null,
      requiresConfirmation: observation?.engineVersion === 'wa-frontal-nv21-v1' || !!observation?.cam05,
      uncertaintyRadius: radius === null || calibrationRadius == null ? null : Math.max(radius, calibrationRadius),
      state, frame: { sessionId, frameId: track.bestFrameId }, prediction: { sessionId, track }, miss: false,
    }] as const;
  });
  const proposals = new Map<string, DraftMark>(entries);
  for (const { frameId, observation } of frames) {
    if (!observation.score06 || !supportsScore06Profile(spec)) continue;
    const profile = getTargetProfile(spec.profileId)!;
    const layout = observation.score06.registration;
    const expected = profile.vertical ? 'triple' : profile.zones.at(-1)!.outerRadius === .5 ? 'spot' :
      profile.zones.at(-1)!.outerRadius === .6 ? 'six' : 'full';
    if ((layout === 'spot' || layout === 'six' || layout === 'triple' ? layout : 'full') !== expected) continue;
    observation.score06.proposals.forEach((local, index) => {
      const id = machineId(`${sessionId}/${frameId}/paper-${index}`);
      const detail = observation.score06!.details?.[index];
      const point = spotPoint(local, detail?.spot);
      const valid = isOnTargetInput(local, spec) && targetInput(point, profile).spot === detail?.spot;
      const radius = paperRadius(local, detail?.ringOffsetMm ?? 0);
      const delta = (detail?.uncertaintyMm ?? 5) / 200;
      const checkX = scorePoint({ x: Math.max(0, radius - delta), y: 0 }, spec).code === 'X' &&
        scorePoint({ x: radius + delta, y: 0 }, spec).code !== 'X';
      const scoreRange = observation.score06!.scoreRanges?.[index] ??
        paperScoreRange(point, spec, detail?.uncertaintyMm, detail?.ringOffsetMm);
      // Score06 also checks the backstop to 1.3 radii on full faces. Keep the
      // contact for photo review only. The diary cannot plot it in the miss ring.
      const backstop = !valid && expected === 'full' && detail?.spot === undefined &&
        Math.hypot(local.x, local.y) <= 1.3 + 1e-9 && detail?.positionUncertain === true &&
        detail.score === 0 && detail.range[1] === 0 && scoreRange[1] === 0;
      // Definite scores may be committed only after the session-level review guards pass.
      const extra = !!observation.score06!.scoreRanges && scoreRange[0] === 0 && scoreRange[1] > 1;
      const certain = !checkX && !detail?.positionUncertain && valid && !!markTargetPoint(local, spec)?.point && scoreRange[0] === scoreRange[1] && scoreRange[0] > 0;
      proposals.set(id, { id, point: valid || backstop ? point : null,
        frame: { sessionId, frameId }, region: null,
        uncertaintyRadius: detail ? detail.uncertaintyMm / 200 : observation.calibration.uncertaintyRadius,
        ...(checkX && { checkX: true as const }),
        ...(detail?.positionUncertain && { positionUncertain: true as const }),
        ...(detail?.ringOffsetMm && { ringOffsetMm: detail.ringOffsetMm }),
        state: certain ? 'confirmed' : 'provisional', requiresConfirmation: true, miss: backstop, scoreRange: extra ? [scoreRange[1], scoreRange[1]] : scoreRange,
        ...(extra && { additional: true as const }), ...(certain && { confirmedScore: scoreRange[0] }) });
    });
    observation.score06.additional?.forEach(({ point, score }, index) => {
      if (!markTargetPoint(point, spec)?.point) return;
      const id = machineId(`${sessionId}/${frameId}/additional-${index}`);
      proposals.set(id, { id, point, frame: { sessionId, frameId }, region: null,
        uncertaintyRadius: observation.calibration.uncertaintyRadius, state: 'provisional',
        requiresConfirmation: true, miss: false, scoreRange: [score, score], additional: true });
    });
  }
  const newOrder = [...proposals.keys()].filter(id => !draft.order.includes(id));
  const previous = [...new Set(draft.frames.map(frame => frame.sessionId))];
  const keep = new Set(previous.slice(Math.max(0, previous.length - previousFrameSessions)));
  const merged: ReviewDraft = { ...draft, sessionId, proposals, frames: [...draft.frames.filter(frame => keep.has(frame.sessionId)), ...frames],
    order: [...draft.order.filter(id => proposals.has(id) || draft.edits.has(id)), ...newOrder] };
  const selected = draftMarks(merged).some(mark => mark.id === draft.selected) ? draft.selected : firstMark(merged, spec);
  return { ...merged, selected };
}

export type ReviewAction =
  | { type: 'select'; id: string }
  | { type: 'confirm' | 'delete' | 'miss'; id: string }
  | { type: 'score'; id: string; score: number; x?: boolean }
  | { type: 'move'; id: string; point: Point; frame?: FrameReference; origin?: 'photo' | 'target' }
  | { type: 'number'; id: string; value: number | undefined; uniqueWithin?: ReadonlySet<string> }
  | { type: 'reorder'; id: string; direction: -1 | 1 }
  | { type: 'add'; point: Point | null; frame: FrameReference | null }
  | { type: 'undo' };

function swap(order: readonly string[], first: string, second: string): readonly string[] {
  if (!order.includes(first) || !order.includes(second)) return order;
  return order.map(id => id === first ? second : id === second ? first : id);
}

export function editDraft(draft: ReviewDraft, action: ReviewAction, spec: TargetSpec): ReviewDraft {
  const marks = draftMarks(draft);
  if (action.type === 'select') {
    return marks.some(mark => mark.id === action.id) ? { ...draft, selected: action.id } : draft;
  }
  if (action.type === 'reorder') {
    const index = marks.findIndex(mark => mark.id === action.id);
    const next = index >= 0 ? marks[index + action.direction] : undefined;
    if (!next) return draft;
    return { ...draft, order: swap(draft.order, action.id, next.id),
      history: [...draft.history, { kind: 'order', first: action.id, second: next.id, selected: draft.selected }] };
  }
  const edits = new Map(draft.edits);
  if (action.type === 'undo') {
    const last = draft.history.at(-1);
    if (!last) return draft;
    if (last.kind === 'mark') {
      if (last.before) edits.set(last.id, last.before);
      else edits.delete(last.id);
    }
    const order = last.kind === 'order' ? swap(draft.order, last.first, last.second) : draft.order;
    const restored = { ...draft, edits, order, history: draft.history.slice(0, -1) };
    const selected = draftMarks(restored).some(mark => mark.id === last.selected) ? last.selected : firstMark(restored, spec);
    return { ...restored, selected };
  }
  const adding = action.type === 'add';
  const id = adding ? `manual:${draft.nextId}` : action.id;
  const original = marks.find(mark => mark.id === id);
  let mark: DraftMark;
  if (adding) {
    if (action.point && !markTargetPoint(localPoint(action.point, spec), spec)) return draft;
    mark = { id, point: action.point, region: null, uncertaintyRadius: null, frame: action.frame,
      state: 'confirmed', miss: action.point === null, reviewOrigin: action.point === null ? 'miss' : action.frame ? 'photo' : 'target' };
  } else {
    if (!original) return draft;
    mark = original;
    if (action.type === 'move') {
      if (!markTargetPoint(localPoint(action.point, spec), spec)) return draft;
      mark = { ...mark, point: action.point, miss: false, state: 'confirmed', frame: action.frame ?? mark.frame, reviewOrigin: action.origin ?? (action.frame ? 'photo' : 'target'), scoreRange: undefined, confirmedScore: undefined, confirmedX: undefined, checkX: undefined, additional: undefined, positionUncertain: undefined, ringOffsetMm: undefined };
    }
    if (action.type === 'miss') mark = { ...mark, point: null, miss: true, state: 'confirmed', reviewOrigin: 'miss', scoreRange: undefined, confirmedScore: undefined, confirmedX: undefined, checkX: undefined, additional: undefined, positionUncertain: undefined, ringOffsetMm: undefined };
    if (action.type === 'confirm') {
      if (!mark.miss && !(mark.point && isOnTargetInput(localPoint(mark.point, spec), spec))) return draft;
      if ((mark.checkX || mark.scoreRange && mark.scoreRange[0] !== mark.scoreRange[1]) && mark.state !== 'confirmed') return draft;
      mark = { ...mark, state: 'confirmed', ...(mark.additional && mark.scoreRange ? { confirmedScore: mark.scoreRange[0] } : {}) };
    }
    if (action.type === 'score') {
      if (!mark.point || (action.score > 0 && !markTargetPoint(localPoint(mark.point, spec), spec)?.point) || mark.additional || !mark.scoreRange || !Number.isInteger(action.score) ||
          (action.x && (!mark.checkX || action.score !== 10)) ||
          (action.score !== 0 && !getTargetProfile(spec.profileId)?.zones.some(zone => zone.points === action.score)) ||
          action.score < mark.scoreRange[0] || action.score > mark.scoreRange[1]) return draft;
      mark = { ...mark, state: 'confirmed', confirmedScore: action.score, ...(mark.checkX && { confirmedX: !!action.x }) };
    }
    if (action.type === 'number') {
      if (action.value !== undefined && marks.some(other => other.id !== id && (!action.uniqueWithin || action.uniqueWithin.has(other.id)) && other.number === action.value)) return draft;
      mark = { ...mark, number: action.value };
    }
  }
  edits.set(id, { mark, ...(action.type === 'delete' ? { deleted: true as const } : {}) });
  const updated: ReviewDraft = { ...draft, edits, order: adding ? [...draft.order, id] : draft.order,
    nextId: draft.nextId + Number(adding),
    history: [...draft.history, { kind: 'mark', id, before: draft.edits.get(id), selected: draft.selected }] };
  const remaining = draftMarks(updated);
  const index = marks.findIndex(mark => mark.id === id);
  const next = [...remaining.slice(action.type === 'delete' ? index : index + 1), ...remaining.slice(0, index + 1)]
    .find(mark => mark.state !== 'confirmed');
  const selected = action.type === 'confirm' || action.type === 'score' || action.type === 'miss' ? next?.id ?? id : action.type === 'delete'
    ? next?.id ?? remaining[Math.min(index, remaining.length - 1)]?.id ?? null : id;
  return { ...updated, selected };
}
