import { applyArenaEvent, createArena } from './arena.ts';
import type { Arena, ArenaEvent, Category, OrganizerAction } from './arena.ts';
import { isLocalDate } from './import-source.ts';
import { nonblank } from './arena-qualification.ts';
import { check } from './arena-scoring.ts';
import { arenaView, checkSubmission, decodeArenaRequest, fingerprint } from './arena-room.ts';
import type { ArenaCommand, ArenaReply, ArenaScope, ArenaStatus, RoomEntrant } from './arena-room.ts';
import type { RoomFrame } from './room-signing.ts';

const prefix = 'app.fableshot.arena.v1.';
type Binding = Readonly<{ roomId: string; requests: readonly RoomEntrant[] }>;
export type LocalArena = Readonly<{ name: string; created: number; date?: string; state: Arena; room?: Binding }>;
export type LocalAction = OrganizerAction | Pick<Extract<ArenaEvent, { type: 'series' }>, 'type' | 'item'>;

export class ArenaStorageError extends Error {}

// One atomic value per tournament. Keep the reducer checkpoint (including its
// final snapshot) together with the original commands and their receipts.
export function encode({ name, created, state, room, date }: LocalArena) {
  return JSON.stringify({ schema: room ? 2 : 1, name, created, state, room, date });
}

function restore(key: string, raw: string): LocalArena {
  const data = JSON.parse(raw) as LocalArena & { schema: number };
  const { name, created, state, room, date } = data;
  if (date !== undefined && !isLocalDate(date)) throw new Error('Invalid tournament date');
  if (room) {
    check(fingerprint(room.roomId) && Array.isArray(room.requests) && room.requests.length <= 256 &&
      room.requests.every(p => fingerprint(p.entryId) && nonblank(p.name) && p.name.length <= 60) &&
      new Set(room.requests.map(p => p.entryId)).size === room.requests.length, 'Invalid room binding');
  }
  if (data.schema !== (room ? 2 : 1) || !nonblank(name) || !Number.isSafeInteger(created) ||
      prefix + state.config.arenaId !== key || !Array.isArray(state.audit) ||
      state.audit.length !== state.version) throw new Error('Invalid Arena record');

  let replay = createArena(state.config);
  for (const { event, version } of state.audit) {
    check(version === replay.version + 1, 'Invalid local version');
    if (event.type === 'register' && event.entrant.entryId !== undefined) {
      check(room && fingerprint(event.entrant.entryId), 'Invalid linked member');
    }
    if (event.actorId !== replay.config.organizerId) {
      check(room && event.type === 'series' && fingerprint(event.actorId), 'Invalid local event');
      checkSubmission(replay, event.item);
    }
    replay = applyArenaEvent(replay, event);
    if (replay.version !== version) throw new Error('Unexpected retry');
  }
  const restored = Object.freeze({ name, created, ...(date && { date }), state: replay, ...(room && { room }) });
  // This private format is only written by encode. Compare every derived field,
  // including invalidations, pairings and places, before offering a resume.
  if (encode(restored) !== raw) throw new Error('Invalid Arena checkpoint');
  return restored;
}

export function localArenas(storage: Storage = localStorage) {
  function list() {
    const events: LocalArena[] = [];
    const damaged: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const raw = storage.getItem(key);
      if (raw === null) continue;
      try {
        events.push(restore(key, raw));
      } catch {
        // Leave the original bytes in place. Never replace a failed restore
        // with an empty tournament or prevent opening unrelated events.
        damaged.push(key.slice(prefix.length));
      }
    }
    return { events: events.sort((a, b) => b.created - a.created), damaged };
  }

  // Keep the entire read/reduce/write sequence synchronous under the same lock
  // as organizer edits. No network or cryptography while holding the lock.
  async function serialized<T>(arenaId: string, change: () => T) {
    return navigator.locks ? navigator.locks.request(prefix + arenaId, async () => change()) : change();
  }

  function write(previous: LocalArena | null, next: LocalArena) {
    const key = prefix + next.state.config.arenaId;
    const before = previous && encode(previous);
    const after = encode(next);
    try {
      if (storage.getItem(key) !== before) {
        throw new ArenaStorageError('Запись изменилась или недоступна. Вернись к списку и открой турнир заново.');
      }
      storage.setItem(key, after);
      return next;
    } catch (error) {
      if (error instanceof ArenaStorageError) throw error;
      throw new ArenaStorageError('Не удалось сохранить турнир. Проверь доступ к хранилищу и свободное место. Повтори сохранение.');
    }
  }

  function commit(previous: LocalArena | null, next: LocalArena) {
    return serialized(next.state.config.arenaId, () => write(previous, next));
  }

  function setDate(previous: LocalArena, date: string) {
    if (!isLocalDate(date)) throw new ArenaStorageError('Проверь дату турнира.');
    return commit(previous, Object.freeze({ ...previous, date }));
  }

  function remove(previous: LocalArena) {
    const id = previous.state.config.arenaId;
    return serialized(id, () => {
      if (storage.getItem(prefix + id) !== encode(previous)) {
        throw new ArenaStorageError('Турнир изменился. Обнови список перед удалением.');
      }
      storage.removeItem(prefix + id);
    });
  }

  function create(name: string, plan: Omit<Category, 'arenaId' | 'categoryId' | 'organizerId'>, date?: string) {
    if (date !== undefined && !isLocalDate(date)) throw new ArenaStorageError('Проверь дату турнира.');
    if (!nonblank(name)) throw new Error('Missing tournament name');
    const state = createArena({ ...plan, arenaId: crypto.randomUUID(), categoryId: crypto.randomUUID(),
      organizerId: crypto.randomUUID() });
    return commit(null, Object.freeze({ name: name.trim(), created: Date.now(), ...(date && { date }), state }));
  }

  function send(previous: LocalArena, action: LocalAction) {
    if (action.type === 'register' && action.entrant.entryId !== undefined) throw new Error('Local guests only');
    return organize(previous, action, previous.room);
  }

  function organize(previous: LocalArena, action: LocalAction, room?: Binding) {
    const { state } = previous;
    const { arenaId, categoryId, organizerId } = state.config;
    const scope = { arenaId, categoryId, actorId: organizerId, eventId: crypto.randomUUID() };
    const event: ArenaEvent = action.type === 'series' ? { ...action, ...scope }
      : { ...action, ...scope, expectedVersion: state.version };
    const next = applyArenaEvent(state, event);
    if (next === state) throw new ArenaStorageError('Серия уже изменена. Открой карточку заново.');
    return commit(previous, Object.freeze({ ...previous, state: next, ...(room && { room }) }));
  }

  // Local organizer operations only. The room receiver has no dispatch path here.
  function attach(previous: LocalArena, roomId: string) {
    check(fingerprint(roomId) && !previous.room && previous.state.phase === 'registration', 'Invalid room');
    return commit(previous, { ...previous, room: { roomId, requests: [] } });
  }

  function registerMember(previous: LocalArena, roomId: string, member: RoomEntrant) {
    check(fingerprint(roomId) && (!previous.room || previous.room.roomId === roomId) &&
      fingerprint(member.entryId) && nonblank(member.name) && member.name.length <= 60, 'Invalid room member');
    const requests = (previous.room?.requests ?? []).filter(r => r.entryId !== member.entryId);
    return organize(previous, { type: 'register', entrant: {
      id: crypto.randomUUID(), name: member.name, entryId: member.entryId,
    } }, { roomId, requests });
  }

  function read(arenaId: string) {
    const key = prefix + arenaId;
    const raw = storage.getItem(key);
    check(raw !== null, 'Missing Arena');
    return restore(key, raw);
  }

  // The bridge must supply its locally selected scope, never derive it from a packet.
  async function receive(scope: ArenaScope, frame: RoomFrame) {
    const { entryId, command } = await decodeArenaRequest(scope, frame);
    return serialized(scope.arenaId, () => handle(scope, entryId, command));
  }

  function handle(scope: ArenaScope, entryId: string, command: ArenaCommand) {
    let current = read(scope.arenaId);
    const { room, state } = current;
    check(room && room.roomId === scope.roomId && state.config.categoryId === scope.categoryId &&
      entryId !== state.config.organizerId, 'Wrong Arena binding');
    const person = state.participants.find(p => p.entryId === entryId);
    const { eventId } = command;
    function reply(status: ArenaStatus, acceptedVersion?: number): ArenaReply {
      return { schema: 1, roomId: scope.roomId, arenaId: scope.arenaId, categoryId: scope.categoryId,
        entryId, eventId, status, acceptedVersion,
        revision: command.op === 'series' ? command.item.revision : undefined,
        view: arenaView(current.state, current.name, entryId) };
    }
    if (command.op === 'read') return reply('snapshot');
    if (command.op === 'join') {
      if (person) return reply('requested');
      if (state.phase !== 'registration') return reply('locked');
      const old = room.requests.find(r => r.entryId === entryId);
      if (old) return reply(old.name === command.name ? 'requested' : 'conflict');
      check(room.requests.length < 256, 'Registration queue full');
      const requests = [...room.requests, { entryId, name: command.name }];
      current = write(current, { ...current, room: { ...room, requests } });
      return reply('requested');
    }

    const { item } = command;
    checkSubmission(state, item);
    if (!person || person.id !== item.participantId) return reply('unbound');
    const event: ArenaEvent = { type: 'series', actorId: entryId, eventId, item,
      arenaId: scope.arenaId, categoryId: scope.categoryId };
    const receipt = state.audit.find(a => a.event.actorId === entryId && a.event.eventId === eventId);
    if (receipt) {
      // The reducer checks logical equality, even after confirmation/finalization.
      try { applyArenaEvent(state, event); } catch { return reply('conflict'); }
      return reply('accepted', receipt.version);
    }
    if (person.exit || person.confirmedAtVersion || state.phase !== 'qualification') return reply('locked');
    const revision = state.series.find(s => s.participantId === person.id &&
      s.round === item.round && s.series === item.series)?.revision ?? 0;
    if (item.revision < revision) return reply('stale');
    if (item.revision !== revision + 1) return reply('conflict');
    const next = applyArenaEvent(state, event);
    current = write(current, { ...current, state: next });
    return reply('accepted', next.version);
  }

  function advertisement(roomId: string, arenaId: string) {
    const event = read(arenaId);
    check(event.room?.roomId === roomId, 'Wrong Arena binding');
    return { arenaV1: true, arena: { roomId, arenaId, categoryId: event.state.config.categoryId } } as const;
  }

  function importEvent(raw:string) {
    const id=JSON.parse(raw)?.state?.config?.arenaId;
    if(typeof id!=='string' || !id || id.length>512) throw new Error('Проверь идентификатор турнира.');
    const event=restore(prefix+id,raw);
    return serialized(id,()=>write(null,event));
  }
  return { list, create, setDate, remove, send, read, attach, registerMember, advertisement, receive, importEvent };
}
