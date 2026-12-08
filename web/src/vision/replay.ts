import { getTargetProfile, zoneColor } from '../target.ts';
import { isVisionResult } from './contracts.ts';
import type { FrameObservation, VisionAdapter, VisionContext, VisionEvent, VisionProgress, VisionResult } from './contracts.ts';
import { paperToPreview } from './geometry.ts';
import sample from './fixtures/replay-v1.json' with { type: 'json' };

function fixtureImage(frame: FrameObservation, profileId: string): string {
  const { width, height } = frame.image.crop;
  const rect = { x: 0, y: 0, width, height };
  const center = paperToPreview(frame.image, rect, { x: 0, y: 0 })!;
  const edge = paperToPreview(frame.image, rect, { x: 1, y: 0 })!;
  const radius = edge.x - center.x;
  const rings = [...getTargetProfile(profileId)!.zones].reverse().map(ring =>
    `<circle cx="${center.x}" cy="${center.y}" r="${radius * ring.outerRadius}" fill="${zoneColor(ring.points)}" stroke="#262821"/>`);
  const shafts = frame.candidates.flatMap(candidate => {
    const point = candidate.point && paperToPreview(frame.image, rect, candidate.point);
    return point ? [`<path d="M${point.x},${point.y} l${candidate.id === 'b' ? -35 : 42},-64" stroke="#202522" stroke-width="4" stroke-linecap="round"/>`] : [];
  });
  return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#d2c8ab"/>${rings.join('')}${shafts.join('')}</svg>`);
}

export function replayResult(context: VisionContext): VisionResult {
  if (!isVisionResult(sample, sample.sessionId)) throw new Error('Несовместимый тестовый сценарий Vision.');
  const fixture: VisionResult = sample;
  const { sessionId } = context;
  const observations = fixture.observations.map(frame => ({ ...frame, sessionId }));
  const tracks = context.previousSessionId ? fixture.tracks.map(track => track.id === 'c' ? {
    ...track, state: 'conflict' as const, point: { x: -.25, y: .02 }, uncertaintyRadius: .03,
  } : track) : fixture.tracks;
  return { ...fixture, sessionId, observations, tracks, frames: observations.map(frame => ({
    frameId: frame.frameId, url: fixtureImage(frame, context.spec.profileId),
  })) };
}

export function replayEvents(context: VisionContext): VisionEvent[] {
  const progress = (sequence: number, patch: Partial<VisionProgress>): VisionProgress => ({
    kind: 'progress', sessionId: context.sessionId, sequence, stable: context.previousSessionId ? 2 : 3,
    conflicts: context.previousSessionId ? 1 : 0, proposals: 3, registrationFresh: true,
    independentViews: 2, verifiedOnAdditionalView: false, trackSetId: 'a+b+c', ...patch,
  });
  return [
    { kind: 'status', sessionId: context.sessionId, sequence: 0, status: 'scanning' },
    progress(1, { registrationFresh: false, independentViews: 0, stable: 0, proposals: 0, conflicts: 0 }),
    progress(2, { stable: 2, proposals: 2, conflicts: 0, independentViews: 1 }),
    progress(3, {}),
    progress(4, {}),
    progress(5, { independentViews: 3, verifiedOnAdditionalView: true }),
  ];
}

type Schedule = (run: () => void, delay: number) => () => void;

/** Explicit developer fixture. All input is synthetic and stays in memory. */
export function createReplayAdapter(schedule: Schedule = (run, delay) => {
  const timer = setTimeout(run, delay);
  return () => clearTimeout(timer);
}): VisionAdapter {
  const sessions = new Map<string, { context: VisionContext; stop: (() => void)[]; phase: 'scanning' | 'finished' | 'cancelled' }>();
  return {
    async capabilities() { return { available: true, source: 'replay' }; },
    async start(context, emit) {
      if (sessions.has(context.sessionId)) throw new Error('Тестовый сеанс уже открыт.');
      const session = { context, stop: [] as (() => void)[], phase: 'scanning' as 'scanning' | 'finished' | 'cancelled' };
      sessions.set(context.sessionId, session);
      session.stop = replayEvents(context).map((event, index) => schedule(() => {
        if (session.phase === 'scanning') emit(event);
      }, index * 440));
    },
    async finish(sessionId) {
      const session = sessions.get(sessionId);
      if (session?.phase !== 'scanning') throw new Error('Тестовый сеанс уже закрыт.');
      session.phase = 'finished';
      session.stop.forEach(stop => stop());
      return replayResult(session.context);
    },
    async cancel(sessionId) {
      const session = sessions.get(sessionId);
      if (session?.phase !== 'scanning') return;
      session.phase = 'cancelled';
      session.stop.forEach(stop => stop());
    },
    async release(sessionId) {
      await this.cancel(sessionId);
      sessions.delete(sessionId);
    },
  };
}
