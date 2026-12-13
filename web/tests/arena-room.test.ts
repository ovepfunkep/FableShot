import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createHmac, randomBytes, verify } from 'node:crypto';
import { localArenas } from '../src/arena-local.ts';
import { advertisedArena, arenaOperation, roomRoster } from '../src/arena-room.ts';
import type { ArenaCommand, ArenaScope } from '../src/arena-room.ts';
import { arenaClient } from '../src/arena-client.ts';
import type { ArenaTransport } from '../src/arena-client.ts';
import { createRoomMembership, signRoomRequest, verifyRoomRequest } from '../src/room-signing.ts';
import { seriesAt } from '../src/arena-organizer.ts';
import { bracket } from '../src/arena.ts';
import { exchangeBrowserRoom } from '../src/browser-room-probe.ts';

const storage = process.execArgv.some(arg => arg.startsWith('--localstorage-file')) ? localStorage : sessionStorage;
const invitation = 'FS1:192.168.43.1:2345:' + 'a'.repeat(32);
const target = { distanceMeters: 18, targetProfileId: 'wa-indoor-five-inner-v1', targetDiameterMm: 400 };
const plan = { mode: 'qualification', bow: 'recurve', rounds: [{ ...target, series: 1, arrowsPerSeries: 2 }] } as const;

async function setup() {
  const member = await createRoomMembership(invitation, 'Ира', undefined, { arenaV1: true });
  const other = await createRoomMembership(invitation, 'Ира', undefined, { arenaV1: true });
  const host = localArenas(storage);
  const event = await host.create('Кубок', plan);
  const { arenaId, categoryId } = event.state.config;
  const scope = { arenaId, categoryId, roomId: member.roomId };
  const attached = await host.attach(event, member.roomId);
  const read = () => localArenas(storage).read(arenaId);
  const transport: ArenaTransport = {
    snapshot: async () => host.advertisement(scope.roomId, arenaId),
    send: async (who, operation) => localArenas(storage).receive(scope, await signRoomRequest(who, operation)),
  };
  const receive = async (command: ArenaCommand, who = member, address: ArenaScope = scope) =>
    host.receive(scope, await signRoomRequest(who, arenaOperation(address, command)));
  async function open() {
    const linked = await host.registerMember(attached, scope.roomId, { entryId: member.entryId, name: 'Ира' });
    const guest = await host.send(linked, { type: 'register', entrant: { id: 'guest', name: 'Ира' } });
    const { state } = await host.send(guest, { type: 'open-qualification' });
    return { ...seriesAt(state, state.participants[0].id, 1, 1), arrows: [10, 9] as const };
  }
  return { scope, member, other, read, receive, host, transport, open, attached };
}

test('existing signed join, finish, training tombstone and snapshots stay outside Arena', async () => {
  const { host, scope, member } = await setup();
  const old = await createRoomMembership(invitation);
  assert.equal(old.arenaV1, undefined);
  for (const op of [{ action: 'join', bowCategory: null }, { action: 'finish', revisionTotal: 0 },
    { endId: 1, ordinal: 1, revision: 1, result: null }]) {
    const frame = await signRoomRequest(old, op);
    assert.deepEqual((await verifyRoomRequest(scope.roomId, frame)).data, { roomId: scope.roomId, entryId: old.entryId, ...op });
    await assert.rejects(host.receive(scope, frame));
  }
  assert.deepEqual(roomRoster({ participants: [{ entryId: member.entryId, displayName: 'Ира' }, { entryId: 'bad' }],
    series: [{ entryId: old.entryId }] }), [{ entryId: member.entryId, name: 'Ира' }]);
  for (const snapshot of [null, { tableV2: true }, { arenaV1: 1, arena: scope }, { arenaV1: true }]) {
    assert.throws(() => advertisedArena(snapshot, scope.roomId));
  }
  assert.throws(() => arenaClient(old, scope, { send: assert.fail, snapshot: assert.fail }, storage));
});

test('rejects forgery, wrong room, category, event, schema and organizer or match claims', async () => {
  const { host, scope, member, other, open, read } = await setup();
  const item = await open();
  const op = arenaOperation(scope, { op: 'series', eventId: 'id', item });
  const valid = await signRoomRequest(member, op);
  const before = read();
  for (const frame of [{ ...valid, payload: valid.payload + ' ' }, { ...valid, publicKey: other.publicKey },
    { ...valid, signature: valid.signature.slice(4) }, { ...valid, role: 'organizer' },
    await signRoomRequest({ ...other, entryId: member.entryId }, op),
    await signRoomRequest({ ...member, roomId: '0'.repeat(64) }, op)]) {
    await assert.rejects(host.receive(scope, frame));
  }
  for (const patch of [{ arenaId: 'wrong' }, { categoryId: 'other' }, { schema: 2 }, { action: 'join' },
    { op: 'score' }, { op: 'confirm' }, { actorId: before.state.config.organizerId }, { role: 'organizer' },
    { item: { ...item, actorId: member.entryId } }, { item: { ...item, arrows: ['X', 9] } },
    { item: { ...item, arrows: [10] } }, { item: { ...item, round: 2 } },
    { item: { ...item, conditions: { ...target, distanceMeters: 15 } } }]) {
    await assert.rejects(host.receive(scope, await signRoomRequest(member, { ...op, ...patch })));
  }
  assert.deepEqual(read(), before);
});

test('signed registration is pending until local approval, same names grant no access, manual guests survive', async () => {
  const { host, scope, member, other, receive, read } = await setup();
  const command = { op: 'join', eventId: 'join', name: 'Ира' } as const;
  await receive(command);
  await receive(command);
  assert.equal(read().room!.requests.length, 1);
  assert.equal(read().state.participants.length, 0);
  const request = read().room!.requests[0];
  assert.throws(() => host.registerMember(read(), 'f'.repeat(64), request));
  await host.registerMember(read(), scope.roomId, request);
  assert.throws(() => host.registerMember(read(), scope.roomId, request));
  assert.equal(read().room!.requests.length, 0);
  await host.send(read(), { type: 'register', entrant: { id: 'manual', name: 'Ира' } });
  await host.send(read(), { type: 'open-qualification' });
  const own = (await receive({ op: 'read', eventId: 'read' })).view;
  assert.ok(own.ownId);
  assert.equal(own.participants.length, 2);
  const item = { ...seriesAt(read().state, own.ownId, 1, 1), arrows: [9, 9] as const };
  assert.equal((await receive({ op: 'series', eventId: 'x', item }, other)).status, 'unbound');
  assert.equal((await receive({ op: 'series', eventId: 'x', item: { ...item, participantId: 'manual' } })).status, 'unbound');
  assert.equal((await receive({ op: 'series', eventId: 'x', item })).status, 'accepted');
  const publicView = (await receive({ op: 'read', eventId: 'r' }, other)).view;
  assert.deepEqual(publicView.ownSeries, []);
  assert.equal(publicView.ownId, null);
  assert.ok(!JSON.stringify(publicView).includes(member.entryId));
  assert.doesNotMatch(JSON.stringify(publicView), /organizerId|privateKey|invitation|audit|entryId|total"/);
});

test('revision and event conflicts, stale retry, confirmation and durable receipt after finalization', async () => {
  const { host, receive, open, read, member } = await setup();
  const item = await open();
  const cmd = { op: 'series', eventId: '1', item } as const;
  const first = await receive(cmd);
  assert.equal(first.acceptedVersion, read().state.version);
  assert.equal(read().state.audit.at(-1)!.event.actorId, member.entryId);
  assert.deepEqual(await receive(cmd), first);
  const next = { ...item, revision: 2, arrows: [10, 10] as const };
  assert.equal((await receive({ ...cmd, item: next })).status, 'conflict');
  assert.equal((await receive({ ...cmd, eventId: '2', item: { ...next, revision: 1 } })).status, 'conflict');
  assert.equal((await receive({ ...cmd, eventId: '2', item: next })).status, 'accepted');
  assert.equal((await receive({ ...cmd, eventId: '3' })).status, 'stale');
  await host.send(read(), { type: 'confirm', participantId: item.participantId });
  assert.equal((await receive({ ...cmd, eventId: '4', item: { ...next, revision: 3 } })).status, 'locked');
  await host.send(read(), { type: 'exit', participantId: 'guest', status: 'DNS', reason: 'нет' });
  await host.send(read(), { type: 'finalize' });
  const replay = await receive(cmd);
  assert.equal(replay.acceptedVersion, first.acceptedVersion);
  assert.equal(replay.view.standings[0].total, 20);
  assert.deepEqual(replay.view.places, [{ id: item.participantId, place: 1 }]);
  assert.equal(read().state.audit.filter(a => a.event.actorId === member.entryId).length, 2);
});

test('failed host write has no acknowledgement or visible new version', async () => {
  const { scope, member, open, read, receive } = await setup();
  const item = await open();
  const before = read();
  const failed = localArenas(new Proxy(storage, {
    get: (target, key) => key === 'setItem' ? () => { throw new Error('disk full'); } : Reflect.get(target, key).bind(target),
  }));
  const command = { op: 'series', eventId: 'retry', item } as const;
  await assert.rejects(failed.receive(scope, await signRoomRequest(member, arenaOperation(scope, command))), /сохранить/);
  assert.deepEqual(read(), before);
  assert.equal((await receive(command)).status, 'accepted');
});

test('disconnect, restart, capability loss, lost receipt, malformed receipt and retry preserve the same event', async () => {
  const { scope, member, open, read, transport } = await setup();
  const item = await open();
  let client = arenaClient(member, scope, transport, storage);
  await client.sync();
  const version = client.current().view!.version;
  await client.enqueue(item);
  const original = client.current().pending[0];
  await assert.rejects(client.enqueue(item));
  for (const snapshot of [async () => { throw new Error('offline'); }, async () => ({}),
    async () => ({ arenaV1: true, arena: { ...scope, categoryId: 'changed' } })]) {
    client = arenaClient(member, scope, { snapshot, send: assert.fail }, storage);
    await assert.rejects(client.sync());
    assert.equal(client.current().stale, true);
    assert.equal(client.current().view!.version, version);
    assert.deepEqual(client.current().pending, [original]);
  }
  for (const patch of [null, { revision: 5 }, { entryId: 'bad' }, { eventId: 'bad' }, { acceptedVersion: 999 }]) {
    client = arenaClient(member, scope, { ...transport, async send(who, op) {
      const result = await transport.send(who, op) as object;
      if (!('op' in op) || op.op !== 'series') return result;
      if (!patch) throw new Error('lost receipt');
      return { ...result, ...patch };
    } }, storage);
    await assert.rejects(client.sync());
    assert.deepEqual(client.current().pending, [original]);
  }
  client = arenaClient({ ...member, invitation: invitation.replace(':2345:', ':3333:') }, scope, transport, storage);
  await client.sync();
  assert.equal(client.current().stale, false);
  assert.deepEqual(client.current().pending, []);
  assert.equal(read().state.version, version + 1);
  assert.equal(read().state.audit.at(-1)!.event.eventId, original.eventId);
});

test('offline submission after organizer confirmation needs explicit review', async () => {
  const { scope, member, open, host, read, transport } = await setup();
  const item = await open();
  const client = arenaClient(member, scope, transport, storage);
  await client.sync();
  await client.enqueue(item);
  await host.send(read(), { type: 'series', item: { ...item, arrows: [7, 7] } });
  await host.send(read(), { type: 'confirm', participantId: item.participantId });
  assert.equal(await client.sync(), 'locked');
  assert.equal(client.current().view!.standings[0].total, 14);
  await client.discard(client.current().pending[0].eventId);
  assert.equal(client.current().pending.length, 0);
});

test('a stale snapshot or local failure saving an acknowledgement cannot erase a queued revision', async () => {
  const { scope, member, transport, open, read } = await setup();
  const item = await open();
  let failWrite = false;
  const disk = new Proxy(storage, {
    get(target, key) {
      if (key === 'setItem' && failWrite) return () => { throw new Error('quota'); };
      return Reflect.get(target, key).bind(target);
    },
  });
  const client = arenaClient(member, scope, { ...transport, async send(who, op) {
    const reply = await transport.send(who, op);
    if ('op' in op && op.op === 'series') failWrite = true;
    return reply;
  } }, disk);
  await client.sync();
  const view = client.current().view!;
  await client.enqueue(item);
  await assert.rejects(client.sync(), /quota/);
  assert.equal(read().state.version, view.version + 1);
  assert.equal(client.current().pending.length, 1);
  const stale = arenaClient(member, scope, { ...transport, async send(who, op) {
    const reply = await transport.send(who, op) as object;
    return { ...reply, view: { ...view, version: view.version - 1 } };
  } }, storage);
  await assert.rejects(stale.sync(), /stale/);
  assert.deepEqual(stale.current().view, view);
  assert.equal(stale.current().pending.length, 1);
  const restored = arenaClient(member, scope, transport, storage);
  await restored.sync();
  assert.equal(restored.current().pending.length, 0);
  assert.equal(read().state.version, view.version + 1);
});

test('two independently signed members can progress without overwriting one another', async () => {
  const { host, attached, scope, member, other, read, receive } = await setup();
  const linked = await host.registerMember(attached, scope.roomId, { entryId: member.entryId, name: 'Ира' });
  const both = await host.registerMember(linked, scope.roomId, { entryId: other.entryId, name: 'Ира' });
  const { state } = await host.send(both, { type: 'open-qualification' });
  const replies = await Promise.all([member, other].map((who, i) => receive({
    op: 'series', eventId: 'identical-id', item: { ...seriesAt(state, state.participants[i].id, 1, 1), arrows: [9, 8] },
  }, who)));
  assert.ok(replies.every(r => r.status === 'accepted' && r.view.ownSeries.length === 1));
  assert.equal(read().state.version, state.version + 2);
  assert.equal(read().state.series.length, 2);
});

test('browser refuses public addresses and redirects do not get a second request', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    assert.equal(init.redirect, 'error');
    throw new Error('LAN denied');
  });
  await assert.rejects(exchangeBrowserRoom(invitation.replace('192.168.43.1', '8.8.8.8'), {}));
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(exchangeBrowserRoom(invitation, {}), /LAN denied/);
  assert.equal(fetch.mock.callCount(), 1);
});

test('browser encrypted POST carries the exact signed frame through discovery, read, commit and receipt', async t => {
  const { host, scope, member, open, read } = await setup();
  const item = await open();
  const secret = Buffer.from(invitation.split(':')[3], 'base64url');
  const operations: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const nonce = Buffer.from(url.split('/').at(-1)!, 'hex');
    const derive = (step: number) => createHmac('sha256', secret).update(Buffer.from([1, step])).update(nonce).digest();
    const bytes = Buffer.from(await (init.body as Blob).arrayBuffer());
    const decoder = createDecipheriv('aes-256-gcm', derive(8), nonce.subarray(0, 12));
    decoder.setAuthTag(bytes.subarray(-16));
    const frame = JSON.parse(Buffer.concat([decoder.update(bytes.subarray(0, -16)), decoder.final()]).toString());
    if (frame.action !== 'snapshot') {
      assert.equal(verify('sha256', Buffer.from(frame.payload), {
        key: Buffer.from(frame.publicKey, 'base64'), format: 'der', type: 'spki',
      }, Buffer.from(frame.signature, 'base64')), true);
      operations.push(JSON.parse(frame.payload).op);
    }
    const reply = frame.action === 'snapshot' ? host.advertisement(scope.roomId, scope.arenaId)
      : await localArenas(storage).receive(scope, frame);
    const iv = randomBytes(12);
    const encoder = createCipheriv('aes-256-gcm', derive(9), iv);
    return new Response(Buffer.concat([iv, encoder.update(JSON.stringify(reply)), encoder.final(), encoder.getAuthTag()]));
  });
  const client = arenaClient(member, scope, {
    snapshot: code => exchangeBrowserRoom(code, { action: 'snapshot' }),
    send: async (who, operation) => exchangeBrowserRoom(who.invitation, await signRoomRequest(who, operation)),
  }, storage);
  await client.sync();
  await client.enqueue(item);
  await client.sync();
  assert.deepEqual(operations, ['read', 'read', 'series']);
  assert.deepEqual(read().state.series, [item]);
  assert.deepEqual(client.current().pending, []);
});

test('duel and final places are readable by a linked entrant and a guest without private decisions', async () => {
  const { member, other, host } = await setup();
  const event = await host.create('Дуэли', { mode: 'duels', bow: 'recurve', rounds: [], duelConditions: target });
  const linked = await host.registerMember(event, member.roomId, { entryId: member.entryId, name: 'Ира' });
  const id = linked.state.participants[0].id;
  const scope = host.advertisement(member.roomId, event.state.config.arenaId).arena;
  const read = () => host.read(scope.arenaId);
  const client = (who: typeof member) => arenaClient(who, scope, {
    snapshot: async () => host.advertisement(member.roomId, scope.arenaId),
    send: async (actor, op) => host.receive(scope, await signRoomRequest(actor, op)),
  }, storage);
  await host.send(read(), { type: 'register', entrant: { id: 'guest', name: 'Дарья' } });
  await host.send(read(), { type: 'seed', decision: { method: 'manual', order: [id, 'guest'], reason: 'рейтинг' } });
  await host.send(read(), { type: 'start-matches' });
  const player = client(member);
  await player.sync();
  const match = bracket(read().state).matches[0];
  assert.equal(player.current().view!.ownId, id);
  assert.deepEqual(player.current().view!.matches[0].players, [id, 'guest']);
  await host.send(read(), { type: 'walkover', loser: 'guest', reason: 'личное', status: 'DNF',
    matchId: match.id, players: [id, 'guest'] });
  await host.send(read(), { type: 'finalize' });
  const guest = client(other);
  await guest.sync();
  const view = guest.current().view!;
  assert.equal(view.ownId, null);
  assert.equal(view.matches[0].winner, id);
  assert.deepEqual(view.places, [{ id, place: 1 }, { id: 'guest', place: 2 }]);
  assert.doesNotMatch(JSON.stringify(view), /личное|рейтинг|entryId|actorId/);
});

test('wrong host scope, concurrent revisions and damaged checkpoints fail closed', async () => {
  const { member, host, scope, open, read, receive } = await setup();
  const item = await open();
  assert.throws(() => host.advertisement('0'.repeat(64), scope.arenaId));
  const wrong = { ...scope, categoryId: 'other' };
  await assert.rejects(host.receive(wrong, await signRoomRequest(member, arenaOperation(wrong,
    { op: 'read', eventId: 'read' }))));
  const before = read();
  const results = await Promise.allSettled(['1', '2'].map(eventId => receive({ op: 'series', eventId, item })));
  assert.equal(results.filter(r => r.status === 'fulfilled' && r.value.status === 'accepted').length, 1);
  assert.equal(read().state.version, before.state.version + 1);
  const key = 'app.fableshot.arena.v1.' + scope.arenaId;
  const raw = storage.getItem(key)!;
  const damaged = JSON.parse(raw);
  damaged.state.audit.at(-1).event.actorId = 'c'.repeat(64);
  storage.setItem(key, JSON.stringify(damaged));
  await assert.rejects(receive({ op: 'read', eventId: 'r' }));
  assert.ok(host.list().damaged.includes(scope.arenaId));
  assert.equal(storage.getItem(key), JSON.stringify(damaged));
  storage.setItem(key, raw);
});
