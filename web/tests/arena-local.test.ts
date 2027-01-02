import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bracket, qualification } from '../src/arena.ts';
import type { Arena, Category } from '../src/arena.ts';
import { arenaArchive, unpackArena } from '../src/arena-archive.ts';
import { encode, localArenas, ArenaStorageError } from '../src/arena-local.ts';
import type { LocalArena } from '../src/arena-local.ts';
import { duelInput, firstOpenSeries, pairing, seedingPlan, seriesAt, undoArrow } from '../src/arena-organizer.ts';
import type { Arrow, DuelCard } from '../src/arena-scoring.ts';

// Use Node's Web Storage implementation. A dedicated --localstorage-file
// exercises disk-backed persistence as well as the normal isolated test run.
const storage = process.execArgv.some(arg => arg.startsWith('--localstorage-file')) ? localStorage : sessionStorage;
const store = localArenas(storage);
const target = { distanceMeters: 18, targetProfileId: 'wa-indoor-full-x-v1', targetDiameterMm: 400 };
const round = { ...target, series: 1, arrowsPerSeries: 2 };
const plan = { mode: 'combined', bow: 'recurve', rounds: [round], duelConditions: target, bronze: true } as const;

async function guests(config: Omit<Category, 'arenaId' | 'organizerId' | 'categoryId'>, ids: string[]) {
  let event = await store.create('Кубок клуба', config);
  for (const id of ids) event = await store.send(event, { type: 'register', entrant: { id, name: id } });
  return event;
}

function reload(event: LocalArena) {
  const saved = localArenas(storage).list().events.find(item => item.state.config.arenaId === event.state.config.arenaId);
  assert.deepEqual(saved, event);
  assert.ok(Object.isFrozen(saved!.state));
  return saved!;
}

function enter(state: Arena, arrows: Arrow[], initial: DuelCard = { ends: [] }) {
  return arrows.reduce((card, arrow) => duelInput(state, card).add(arrow), initial);
}

test('combined course, persisted revisions, explicit tie, BYEs, set matches, bronze and frozen places', async () => {
  let e = await guests(plan, ['a', 'b', 'c', 'd', 'e']);
  e = await store.send(e, { type: 'open-qualification' });
  e = await store.send(e, { type: 'series', item: { ...firstOpenSeries(e.state, 'a'), arrows: ['X'] } });
  e = reload(e);
  assert.equal(qualification(e.state)[0].total, 10);
  assert.throws(() => store.send(e, { type: 'confirm', participantId: 'a' }), /complete/);
  const values: Arrow[] = ['X', 10, 9, 8, 'M'];
  for (const [index, person] of e.state.participants.entries()) {
    const draft = firstOpenSeries(e.state, person.id);
    assert.equal(draft.revision, index === 0 ? 2 : 1);
    e = await store.send(e, { type: 'series', item: { ...draft, arrows: [values[index], 9] } });
    e = await store.send(e, { type: 'confirm', participantId: person.id });
  }
  const seed = seedingPlan(e.state);
  assert.equal(seed.method, 'tie-decision');
  assert.deepEqual([...seed.places.values()], [1, 1, 3, 4, 5]);
  assert.throws(() => store.send(e, { type: 'seed', decision: { method: 'qualification' } }));
  e = await store.send(e, { type: 'seed', decision: { method: seed.method, order: ['b', 'a', 'c', 'd', 'e'], reason: 'Перестрелка' } });
  assert.equal(bracket(reload(e).state).matches.filter(m => m.status === 'bye').length, 3);
  e = await store.send(e, { type: 'start-matches' });
  const card = enter(e.state, Array(3).fill([10, 9, 8, 8, 8, 8]).flat());
  assert.deepEqual(duelInput(e.state, card).score.setPoints, [6, 0]);
  for (const stage of ['elimination', 'elimination', 'elimination', 'final', 'bronze']) {
    const match = bracket(e.state).matches.find(m => m.status === 'ready')!;
    assert.equal(match.stage, stage);
    if (stage === 'bronze') assert.throws(() => store.send(e, { type: 'finalize' }));
    e = await store.send(e, { type: 'score', ...pairing(match), card });
  }
  e = reload(await store.send(e, { type: 'finalize' }));
  assert.deepEqual(e.state.result!.places.map(p => p.id), ['b', 'a', 'd', 'c', 'e']);
  assert.throws(() => store.send(e, { type: 'open-qualification' }), /finalized/);
});

test('manual seed and compound shoot-off can resume at a single arrow and require an explicit ruling', async () => {
  let e = await guests({ ...plan, mode: 'duels', bow: 'compound', rounds: [] }, ['one', 'two']);
  const seed = seedingPlan(e.state);
  assert.equal(seed.method, 'manual');
  e = await store.send(e, { type: 'seed', decision: { method: seed.method, order: seed.order, reason: 'Рейтинг' } });
  e = await store.send(e, { type: 'start-matches' });
  const address = pairing(bracket(e.state).matches[0]);
  const regulation = enter(e.state, Array(30).fill(9));
  assert.equal(duelInput(e.state, regulation).score.status, 'shoot-off');
  const first = enter(e.state, ['X'], regulation);
  assert.deepEqual(undoArrow(first), regulation);
  e = reload(await store.send(e, { type: 'score', ...address, card: first }));
  const second = enter(e.state, [10], e.state.records[0].card);
  assert.deepEqual(undoArrow(second), first);
  assert.equal(duelInput(e.state, second).score.status, 'closest');
  e = await store.send(e, { type: 'score', ...address, card: { ...second, closest: { side: 1, reason: 'Замер' } } });
  const result = reload(await store.send(e, { type: 'finalize' })).state.result!;
  assert.equal(result.places[0].id, 'two');
  assert.deepEqual(result.matches[0].record!.score.totals, [135, 135]);
  assert.equal(result.matches[0].record!.score.decidedBy, 'closest');
});

test('qualification only, changed target, valid misses and shared places survive restore', async () => {
  const reduced = { ...round, targetProfileId: 'wa-indoor-five-inner-v1', arrowsPerSeries: 1 };
  let e = await guests({ mode: 'qualification', bow: 'barebow', rounds: [round, reduced] }, ['a', 'b']);
  e = await store.send(e, { type: 'open-qualification' });
  for (const participantId of ['a', 'b']) {
    const item = seriesAt(e.state, participantId, 1, 1);
    e = await store.send(e, { type: 'series', item: { ...item, arrows: ['M', 'M'] } });
    const next = firstOpenSeries(e.state, participantId);
    assert.equal(next.round, 2);
    assert.throws(() => store.send(e, { type: 'series', item: { ...next, arrows: ['X'] } }));
    e = await store.send(e, { type: 'series', item: { ...next, arrows: [6] } });
    e = await store.send(e, { type: 'confirm', participantId });
  }
  assert.deepEqual(reload(await store.send(e, { type: 'finalize' })).state.result!.places,
    [{ id: 'a', place: 1 }, { id: 'b', place: 1 }]);
});

test('stale tab, invalid commands, unsupported schema and corrupt checkpoint never overwrite original bytes', async () => {
  const a = await guests(plan, ['a']);
  const b = await guests(plan, ['b']);
  const stale = reload(a);
  const current = await store.send(a, { type: 'register', entrant: { id: 'c', name: 'Вера' } });
  await assert.rejects(store.send(stale, { type: 'open-qualification' }), ArenaStorageError);
  reload(current);
  const id = a.state.config.arenaId;
  const key = 'app.fableshot.arena.v1.' + id;
  const original = storage.getItem(key)!;
  const bad = JSON.parse(original);
  bad.state.audit[0].event.type = 'finalize';
  const corrupt = JSON.parse(original);
  corrupt.state.participants[0].name = 'Другой';
  for (const raw of ['{', JSON.stringify({ ...JSON.parse(original), schema: 2 }), JSON.stringify(bad), JSON.stringify(corrupt)]) {
    storage.setItem(key, raw);
    assert.ok(store.list().damaged.includes(id));
    reload(b);
    await assert.rejects(store.send(current, { type: 'open-qualification' }), ArenaStorageError);
    assert.equal(storage.getItem(key), raw);
  }
  storage.setItem(key, original);
  reload(current);
});

test('Web Storage quota failure leaves the last version readable and a smaller retry can commit', async () => {
  const event = await guests(plan, ['a']);
  const oversized = 'a'.repeat(11 * 1024 * 1024);
  await assert.rejects(store.send(event, { type: 'register', entrant: { id: 'b', name: oversized } }),
    /свободное место/);
  const saved = reload(event);
  const next = await store.send(saved, { type: 'register', entrant: { id: 'b', name: 'Борис' } });
  assert.equal(reload(next).state.version, saved.state.version + 1);
});

test('simultaneous organizer saves from one revision accept exactly one command', async () => {
  const event = await guests(plan, ['a']);
  const other = reload(event);
  const results = await Promise.allSettled([event, other].map((current, i) =>
    store.send(current, { type: 'register', entrant: { id: String(i), name: 'Гость ' + i } })));
  const accepted = results.filter(r => r.status === 'fulfilled');
  assert.equal(accepted.length, 1);
  assert.equal(reload(accepted[0].value).state.participants.length, 2);
  assert.ok(results.some(r => r.status === 'rejected' && r.reason instanceof ArenaStorageError));
});

test('organizer date and deletion preserve old records, lock out stale writes and survive a ZIP round trip',async()=>{
  const legacy=await guests(plan,['first','second']);
  assert.ok(!encode(legacy).includes('"date":'));
  const started=await store.send(legacy,{type:'open-qualification'});
  const scored=await store.send(started,{type:'series',item:{...firstOpenSeries(started.state,'first'),arrows:[9,10]}});
  await assert.rejects(store.remove(legacy),ArenaStorageError);
  await assert.rejects(store.setDate(legacy,'2027-01-02'),ArenaStorageError);
  assert.throws(()=>store.setDate(scored,'2027-02-29'),ArenaStorageError);
  const updated=reload(await store.setDate(scored,'2028-02-29'));
  assert.equal(updated.created,legacy.created);
  assert.equal(updated.date,'2028-02-29');
  assert.deepEqual(updated.state,scored.state);
  const copy=arenaArchive('standard',encode(updated));
  await assert.rejects(store.remove(scored),ArenaStorageError);
  await store.remove(updated);
  await assert.rejects(store.setDate(updated,'2027-10-10'),ArenaStorageError);
  assert.throws(()=>store.read(updated.state.config.arenaId));
  assert.deepEqual(await store.importEvent(unpackArena(copy).raw),updated);
});
