import { applyArenaEvent, createArena } from './arena.ts';
import type { Arena, ArenaEvent, Category, OrganizerAction } from './arena.ts';
import { nonblank } from './arena-qualification.ts';

const prefix = 'app.fableshot.arena.v1.';
export type LocalArena = Readonly<{ name: string; created: number; state: Arena }>;
export type LocalAction = OrganizerAction | Pick<Extract<ArenaEvent, { type: 'series' }>, 'type' | 'item'>;

export class ArenaStorageError extends Error {}

// One atomic value per tournament. Keep the reducer checkpoint (including its
// final snapshot) together with the original commands and their receipts.
function encode({ name, created, state }: LocalArena) {
  return JSON.stringify({ schema: 1, name, created, state });
}

function restore(key: string, raw: string): LocalArena {
  const data = JSON.parse(raw) as LocalArena & { schema: number };
  const { name, created, state } = data;
  if (data.schema !== 1 || !nonblank(name) || !Number.isSafeInteger(created) ||
      prefix + state.config.arenaId !== key || !Array.isArray(state.audit) ||
      state.audit.length !== state.version) throw new Error('Invalid Arena record');

  let replay = createArena(state.config);
  for (const { event, version } of state.audit) {
    if (version !== replay.version + 1 || event.actorId !== replay.config.organizerId ||
        (event.type === 'register' && event.entrant.entryId !== undefined)) throw new Error('Invalid local event');
    replay = applyArenaEvent(replay, event);
    if (replay.version !== version) throw new Error('Unexpected retry');
  }
  const restored = Object.freeze({ name, created, state: replay });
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

  async function commit(previous: LocalArena | null, next: LocalArena) {
    const key = prefix + next.state.config.arenaId;
    const before = previous && encode(previous);
    const after = encode(next);
    function write() {
      if (storage.getItem(key) !== before) {
        throw new ArenaStorageError('Запись изменилась или недоступна. Вернись к списку и открой турнир заново.');
      }
      storage.setItem(key, after);
      return next;
    }
    try {
      // Serialize the compare and write between tabs in secure contexts.
      return navigator.locks ? await navigator.locks.request(key, async () => write()) : write();
    } catch (error) {
      if (error instanceof ArenaStorageError) throw error;
      throw new ArenaStorageError('Не удалось сохранить турнир. Проверь доступ к хранилищу и свободное место. Повтори сохранение.');
    }
  }

  function create(name: string, plan: Omit<Category, 'arenaId' | 'categoryId' | 'organizerId'>) {
    if (!nonblank(name)) throw new Error('Missing tournament name');
    const state = createArena({ ...plan, arenaId: crypto.randomUUID(), categoryId: crypto.randomUUID(),
      organizerId: crypto.randomUUID() });
    return commit(null, Object.freeze({ name: name.trim(), created: Date.now(), state }));
  }

  function send(previous: LocalArena, action: LocalAction) {
    const { state } = previous;
    const { arenaId, categoryId, organizerId } = state.config;
    const scope = { arenaId, categoryId, actorId: organizerId, eventId: crypto.randomUUID() };
    if (action.type === 'register' && action.entrant.entryId !== undefined) throw new Error('Local guests only');
    const event: ArenaEvent = action.type === 'series' ? { ...action, ...scope }
      : { ...action, ...scope, expectedVersion: state.version };
    const next = applyArenaEvent(state, event);
    if (next === state) throw new ArenaStorageError('Серия уже изменена. Открой карточку заново.');
    return commit(previous, Object.freeze({ ...previous, state: next }));
  }

  return { list, create, send };
}
