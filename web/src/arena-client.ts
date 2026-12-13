import type { RoomMembership } from './room-signing.ts';
import { invitationRoomId } from './room-signing.ts';
import type { Series } from './arena.ts';
import { check } from './arena-scoring.ts';
import { checkCategory, checkSeries, nonblank } from './arena-qualification.ts';
import { advertisedArena, arenaOperation, checkSubmission, fingerprint, sameScope } from './arena-room.ts';
import type { ArenaCommand, ArenaReply, ArenaScope, ArenaView } from './arena-room.ts';

export type ArenaTransport = {
  snapshot: (invitation: string) => Promise<unknown>;
  send: (member: RoomMembership, operation: object) => Promise<unknown>;
};
type Pending = Extract<ArenaCommand, { op: 'series' }>;
type Cache = { schema: 1; view: ArenaView | null; pending: Pending[] };

function course(view: ArenaView) {
  // A read model is never restored as an authoritative arena.
  return { arenaId: view.arenaId, categoryId: view.categoryId, organizerId: 'read-only',
    mode: 'qualification' as const, bow: view.bow, rounds: view.rounds };
}

function checkView(view: ArenaView, scope: ArenaScope, minimum: number) {
  check(view && view.arenaId === scope.arenaId && view.categoryId === scope.categoryId &&
    Number.isSafeInteger(view.version) && view.version >= minimum && nonblank(view.name) &&
    ['registration', 'qualification', 'seeded', 'matches', 'finalized'].includes(view.phase) &&
    ['combined', 'duels', 'qualification'].includes(view.mode) && Array.isArray(view.rounds) &&
    Array.isArray(view.participants) && Array.isArray(view.standings) && Array.isArray(view.ownSeries) &&
    Array.isArray(view.matches) && Array.isArray(view.places), 'Invalid or stale Arena snapshot');
  const ids = new Set(view.participants.map(p => p.id));
  const scores = (pair: unknown) => pair === null || Array.isArray(pair) && pair.length === 2 &&
    pair.every(n => Number.isSafeInteger(n) && n >= 0);
  check(ids.size === view.participants.length && view.participants.every(p => nonblank(p.id) && nonblank(p.name)) &&
    (view.ownId === null || ids.has(view.ownId)) &&
    view.standings.length === (view.mode === 'duels' ? 0 : ids.size) &&
    new Set(view.standings.map(r => r.id)).size === view.standings.length &&
    view.standings.every(r => ids.has(r.id) && (r.status === 'confirmed'
      ? r.place !== null && Number.isSafeInteger(r.place) && r.place > 0 && Number.isSafeInteger(r.total)
      : r.place === null && ['incomplete', 'unconfirmed', 'DNS', 'DNF', 'withdrawn'].includes(r.status))) &&
    view.matches.every(m => nonblank(m.id) && scores(m.sets) && scores(m.totals) &&
      Array.isArray(m.players) && m.players.length === 2 && m.players.every((id: string | null) => id === null || ids.has(id)) &&
      (m.winner === null || m.players.includes(m.winner))) &&
    view.places.every(p => ids.has(p.id) && Number.isSafeInteger(p.place) && p.place > 0), 'Invalid Arena table');
  if (view.mode === 'duels') check(!view.rounds.length && !view.ownSeries.length, 'Unexpected qualification');
  else checkCategory(course(view));
  for (const item of view.ownSeries) {
    check(item.participantId === view.ownId, 'Unexpected private series');
    checkSeries(course(view), item);
  }
}

export function sameSlot(a: Series, b: Series) {
  return a.participantId === b.participantId && a.round === b.round && a.series === b.series;
}

export function arenaClient(member: RoomMembership, scope: ArenaScope, transport: ArenaTransport, storage: Storage = localStorage) {
  check(member.arenaV1 === true && member.roomId === scope.roomId && fingerprint(member.entryId), 'Arena unavailable');
  const key = 'app.fableshot.arena-client.v1.' + JSON.stringify([scope.roomId, scope.arenaId, scope.categoryId, member.entryId]);
  let stale = true;
  function read(): Cache {
    const raw = storage.getItem(key);
    if (raw === null) return { schema: 1, view: null, pending: [] };
    const cache: Cache = JSON.parse(raw);
    check(cache.schema === 1 && Array.isArray(cache.pending), 'Invalid Arena outbox');
    if (cache.view) checkView(cache.view, scope, 0);
    for (const item of cache.pending) {
      check(cache.view && item.op === 'series' && nonblank(item.eventId) &&
        item.item.participantId === cache.view.ownId, 'Invalid queued series');
      checkSubmission({ config: course(cache.view) }, item.item);
    }
    return cache;
  }

  // Never hold the storage lock during a network call. Merge against the latest
  // queue so an acknowledgement cannot erase another tab's newly saved series.
  async function update(change: (cache: Cache) => void) {
    function write() {
      const cache = read();
      change(cache);
      storage.setItem(key, JSON.stringify(cache));
    }
    if (navigator.locks) await navigator.locks.request(key, async () => write());
    else write();
  }

  function enqueue(item: Series) {
    const pending: Pending = { op: 'series', eventId: crypto.randomUUID(), item: structuredClone(item) };
    return update(cache => {
      const view = cache.view;
      check(view && view.phase === 'qualification' && view.ownId === item.participantId &&
        view.standings.some(r => r.id === view.ownId && (r.status === 'incomplete' || r.status === 'unconfirmed')),
      'Card locked');
      checkSubmission({ config: course(view) }, pending.item);
      const old = view.ownSeries.find(s => sameSlot(s, item));
      check(item.revision === (old?.revision ?? 0) + 1 && !cache.pending.some(p => sameSlot(p.item, item)),
        'Refresh before replacing a pending series');
      cache.pending.push(pending);
    });
  }

  async function exchange(command: ArenaCommand) {
    const result = await transport.send(member, arenaOperation(scope, command)) as ArenaReply;
    check(result && result.schema === 1 && sameScope(scope, result) && result.entryId === member.entryId &&
      result.eventId === command.eventId, 'Wrong Arena receipt');
    const { status, view } = result;
    if (command.op === 'series') {
      check(result.revision === command.item.revision &&
        ['accepted', 'stale', 'conflict', 'locked', 'unbound'].includes(status), 'Invalid Arena receipt');
      if (status === 'accepted') {
        const saved = view.ownSeries.find(s => sameSlot(s, command.item));
        check(result.acceptedVersion !== undefined && Number.isSafeInteger(result.acceptedVersion) && result.acceptedVersion > 0 &&
          result.acceptedVersion <= view.version && saved && (saved.revision > command.item.revision ||
            saved.revision === command.item.revision && saved.arrows.join() === command.item.arrows.join()),
        'Unconfirmed Arena revision');
      }
    } else check(command.op === 'read' ? status === 'snapshot' : ['requested', 'locked', 'conflict'].includes(status),
      'Invalid Arena reply');
    await update(cache => {
      checkView(view, scope, cache.view?.version ?? 0);
      if (cache.view?.ownId) check(view.ownId === cache.view.ownId, 'Roster binding changed');
      cache.view = view;
      if (status === 'accepted') cache.pending = cache.pending.filter(p => p.eventId !== command.eventId);
    });
    return status;
  }

  async function sync(joinName?: string) {
    stale = true;
    check(await invitationRoomId(member.invitation) === scope.roomId, 'Wrong invitation');
    const room = advertisedArena(await transport.snapshot(member.invitation), scope.roomId);
    check(sameScope(room, scope), 'Arena changed');
    const status = await exchange(joinName ? { op: 'join', name: joinName.trim(), eventId: crypto.randomUUID() }
      : { op: 'read', eventId: crypto.randomUUID() });
    let issue: string = status === 'locked' || status === 'conflict' ? status : '';
    for (const pending of read().pending) {
      const result = await exchange(pending);
      if (result !== 'accepted' && !issue) issue = result;
    }
    stale = false;
    return issue;
  }
  return {
    sync, enqueue, current: () => ({ ...read(), stale }),
    discard: (eventId: string) => update(cache => {
      cache.pending = cache.pending.filter(p => p.eventId !== eventId);
    }),
  };
}
