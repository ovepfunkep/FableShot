import { ARENA_CAPABILITY, bracket, qualification } from './arena.ts';
import type { Arena, Series } from './arena.ts';
import { check } from './arena-scoring.ts';
import { checkSeries, nonblank } from './arena-qualification.ts';
import { verifyRoomRequest } from './room-signing.ts';
import type { RoomFrame } from './room-signing.ts';

export type ArenaScope = { roomId: string; arenaId: string; categoryId: string };
export type RoomEntrant = { entryId: string; name: string };
export type ArenaCommand = { eventId: string } & (
  | { op: 'read' }
  | { op: 'join'; name: string }
  | { op: 'series'; item: Series }
);

export function fingerprint(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

export function sameScope(a: ArenaScope, b: ArenaScope) {
  return a.roomId === b.roomId && a.arenaId === b.arenaId && a.categoryId === b.categoryId;
}

export function advertisedArena(snapshot: unknown, roomId: string): ArenaScope {
  const value = snapshot as { arenaV1?: boolean; arena?: ArenaScope } | null;
  const scope = value?.arena;
  check(value?.[ARENA_CAPABILITY] === true && scope && scope.roomId === roomId &&
    fingerprint(roomId) && nonblank(scope.arenaId) && nonblank(scope.categoryId),
    'Комната не поддерживает обмен результатами или турнир не открыт.');
  return { roomId, arenaId: scope.arenaId, categoryId: scope.categoryId };
}

// Only use the native host's own participants table (signed join), never training
// series, names as identifiers, or a peer's claim to be the organizer.
export function roomRoster(snapshot: unknown): RoomEntrant[] {
  const members = (snapshot as { participants?: unknown })?.participants;
  if (!Array.isArray(members)) return [];
  return members.filter(p => fingerprint(p?.entryId)).map(({ entryId, displayName }) => ({
    entryId, name: nonblank(displayName) ? displayName.trim().slice(0, 60) : 'Участник',
  }));
}

export function arenaOperation(scope: ArenaScope, command: ArenaCommand) {
  const { op, eventId } = command;
  return { action: ARENA_CAPABILITY, schema: 1, arenaId: scope.arenaId, categoryId: scope.categoryId, op, eventId,
    ...(op === 'join' && { name: command.name }), ...(op === 'series' && { item: command.item }) };
}

function exact(value: object, keys: string[]) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k)), 'Invalid Arena fields');
}

export function checkSubmission(state: Pick<Arena, 'config'>, item: Series) {
  exact(item, ['participantId', 'round', 'series', 'revision', 'conditions', 'arrows']);
  exact(item.conditions, ['distanceMeters', 'targetProfileId', 'targetDiameterMm']);
  check(nonblank(item.participantId) && checkSeries(state.config, item).complete, 'Incomplete Arena series');
}

export async function decodeArenaRequest(scope: ArenaScope, frame: RoomFrame) {
  exact(frame, ['payload', 'signature', 'publicKey']);
  check(typeof frame.payload === 'string' && frame.payload.length <= 64_000, 'Invalid Arena frame');
  const { entryId, data } = await verifyRoomRequest(scope.roomId, frame);
  const fields = ['roomId', 'entryId', 'action', 'schema', 'arenaId', 'categoryId', 'eventId', 'op'];
  check(data.action === ARENA_CAPABILITY && data.schema === 1 && sameScope(scope, data) &&
    nonblank(data.eventId) && data.eventId.length <= 128, 'Invalid Arena scope');
  check(['read', 'join', 'series'].includes(data.op), 'Unsupported Arena command');
  exact(data, data.op === 'read' ? fields : [...fields, data.op === 'join' ? 'name' : 'item']);
  if (data.op === 'join') check(nonblank(data.name) && data.name.length <= 60 && data.name === data.name.trim(),
    'Invalid entrant name');
  return { entryId, command: data as ArenaCommand };
}

// No audit, room credentials, fingerprints, private rulings or other members' drafts.
export function arenaView(state: Arena, name: string, entryId: string) {
  const { arenaId, categoryId, mode, bow, rounds } = state.config;
  const own = state.participants.find(p => p.entryId === entryId);
  return {
    name, version: state.version, phase: state.phase, arenaId, categoryId, mode, bow, rounds,
    participants: state.participants.map(({ id, name }) => ({ id, name })),
    standings: qualification(state).map(({ id, place, status, total, tens, nines }) => ({
      id, place, status, ...(place !== null && { total, tens, nines }),
    })),
    matches: bracket(state).matches.map(({ id, players, winner, status, record }) => ({
      id, players, winner, status, totals: record?.score.totals ?? null, sets: record?.score.setPoints ?? null,
    })),
    places: state.result?.places ?? [],
    ownId: own?.id ?? null,
    ownSeries: state.series.filter(s => s.participantId === own?.id),
  };
}
export type ArenaView = ReturnType<typeof arenaView>;
export type ArenaStatus = 'snapshot' | 'requested' | 'accepted' | 'stale' | 'conflict' | 'locked' | 'unbound';
export type ArenaReply = ArenaScope & {
  schema: 1; entryId: string; eventId: string; view: ArenaView; status: ArenaStatus;
  revision?: number; acceptedVersion?: number;
};
