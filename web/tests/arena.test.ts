import test from 'node:test';
import assert from 'node:assert/strict';
import { applyArenaEvent, bracket, createArena, qualification } from '../src/arena.ts';
import type { Arena, ArenaEvent, Category, OrganizerAction, Series } from '../src/arena.ts';
import type { Arrow, DuelCard, Pair } from '../src/arena-scoring.ts';

const conditions = { distanceMeters: 18, targetProfileId: 'wa-indoor-outer-v1', targetDiameterMm: 400 };
const round = { ...conditions, series: 1, arrowsPerSeries: 3 };
const combined: Category = { arenaId: 'club', categoryId: 'barebow', organizerId: 'host', bow: 'barebow',
  mode: 'combined', rounds: [round], duelConditions: conditions };
const qualifier: Category = { ...combined, mode: 'qualification', duelConditions: undefined };
const duels: Category = { ...combined, mode: 'duels', rounds: [] };

function envelope(s: Arena, actorId = 'host') {
  return { arenaId: s.config.arenaId, categoryId: s.config.categoryId, actorId, eventId: 'e' + (s.version + 1) };
}
function command(s: Arena, action: OrganizerAction) {
  return applyArenaEvent(s, { ...envelope(s), expectedVersion: s.version, ...action });
}
function register(config: Category, ids: string[]) {
  let s = createArena(config);
  for (const id of ids) s = command(s, { type: 'register', entrant: { id, name: 'Archer ' + id } });
  return s;
}
function open(config: Category, ...ids: string[]) {
  return command(register(config, ids), { type: 'open-qualification' });
}
function item(participantId: string, arrows: Arrow[], revision = 1): Series {
  return { participantId, arrows, revision, round: 1, series: 1, conditions };
}
function submit(s: Arena, end: Series, actorId = 'host') {
  return applyArenaEvent(s, { ...envelope(s, actorId), type: 'series', item: end });
}
function confirm(s: Arena, participantId: string) {
  return command(s, { type: 'confirm', participantId });
}
function seed(s: Arena) {
  return command(s, { type: 'seed', decision: { method: 'qualification' } });
}
function start(s: Arena) {
  return command(s, { type: 'start-matches' });
}
function finalize(s: Arena) {
  return command(s, { type: 'finalize' });
}
function draw(ids: string[], bronze = false) {
  const s = register({ ...duels, bronze }, ids);
  return command(s, { type: 'seed', decision: { method: 'draw', order: ids, reason: 'Drawn in public' } });
}
const aWins: DuelCard = { ends: Array(3).fill([[10, 9, 8], [9, 9, 8]]) };
const bWins: DuelCard = { ends: Array(3).fill([[9, 9, 8], [10, 9, 8]]) };
function address(s: Arena, matchId: string) {
  const match = bracket(s).matches.find(m => m.id === matchId)!;
  return { matchId, players: match.players as Pair<string> };
}
function play(s: Arena, matchId: string, card = aWins) {
  return command(s, { type: 'score', ...address(s, matchId), card });
}

test('Tomsk 18 m 30+30, 526 points sorted on 18 vs 16 tens then nines, ties require evidence', () => {
  const tenEnds = { ...round, series: 10 };
  let s = open({ ...combined, rounds: [tenEnds, tenEnds] }, 'b', 'c', 'd', 'a');
  const marks = (mark: Arrow, count: number): Arrow[] => Array(count).fill(mark);
  const cards = {
    a: [...marks(10, 18), ...marks(9, 10), ...marks(8, 32)],
    b: [...marks(10, 16), ...marks(9, 14), ...marks(8, 30)],
    c: [...marks(10, 16), ...marks(9, 15), ...marks(8, 28), ...marks(7, 1)],
  };
  for (const [id, arrows] of Object.entries({ ...cards, d: cards.b })) {
    for (let i = 0; i < 20; i++) {
      s = submit(s, { ...item(id, arrows.slice(i * 3, i * 3 + 3)), round: i < 10 ? 1 : 2, series: i % 10 + 1 });
    }
    s = confirm(s, id);
  }
  const rows = qualification(s);
  assert.deepEqual(rows.map(r => [r.id, r.total, r.tens, r.nines, r.place]), [
    ['a', 526, 18, 10, 1], ['c', 526, 16, 15, 2], ['b', 526, 16, 14, 3], ['d', 526, 16, 14, 3],
  ]);
  assert.deepEqual(rows[0].roundTotals, [286, 240]);
  assert.throws(() => seed(s), /ties/);
  const decide = (order: string[]) => command(s, { type: 'seed', decision: { method: 'tie-decision', order, reason: 'Judge ruling' } });
  assert.throws(() => decide(['c', 'a', 'd', 'b']), /exact ties/);
  assert.deepEqual(decide(['a', 'c', 'd', 'b']).seeds, ['a', 'c', 'd', 'b']);
});

test('qualifying only shares exact places, distinguishes DNF, DNS, withdrawn and incomplete', () => {
  let s = open(qualifier, 'a', 'b', 'c', 'd', 'e', 'f');
  s = submit(s, item('a', ['M', 'M']));
  assert.equal(qualification(s)[0].status, 'incomplete');
  assert.throws(() => confirm(s, 'a'));
  assert.throws(() => finalize(s));
  for (const [participantId, status] of [['a', 'DNF'], ['b', 'DNS'], ['c', 'withdrawn']] as const) {
    s = command(s, { type: 'exit', participantId, status, reason: 'Recorded by organizer' });
  }
  assert.throws(() => submit(s, item('a', [9, 9, 9], 2)));
  for (const id of ['d', 'e', 'f']) {
    s = submit(s, item(id, id === 'f' ? ['M', 'M', 'M'] : [10, 9, 8]));
    assert.throws(() => finalize(s));
    s = confirm(s, id);
  }
  assert.throws(() => seed(s));
  const finished = finalize(s);
  assert.deepEqual(finished.result?.places, [{ id: 'd', place: 1 }, { id: 'e', place: 1 }, { id: 'f', place: 3 }]);
  assert.deepEqual(finished.result?.qualification.slice(3).map(r => [r.status, r.count, r.place]),
    [['DNF', 2, null], ['DNS', 0, null], ['withdrawn', 0, null]]);
  assert.equal(finished.result?.version, s.version + 1);
  assert.equal(finished.phase, 'finalized');
  assert.ok(Object.isFrozen(finished.result?.places[0]));
  assert.throws(() => command(finished, { type: 'correct-series', item: item('d', [9, 9, 9], 2), reason: 'late' }), /finalized/);
});

test('configuration, round boundaries, separate conditions and category scope are enforced', () => {
  for (const bad of [{ distanceMeters: 0 }, { distanceMeters: Infinity }, { series: -1 }, { series: 1.5 },
    { targetProfileId: 'unknown' }, { targetDiameterMm: 120 }, { arrowsPerSeries: 0 }]) {
    assert.throws(() => createArena({ ...combined, rounds: [{ ...round, ...bad }] }));
  }
  assert.throws(() => createArena({ ...duels, rounds: [round] }));
  assert.throws(() => createArena({ ...combined, rounds: [] }));
  const far = { ...conditions, distanceMeters: 25, targetDiameterMm: 600 };
  let s = open({ ...qualifier, gender: 'female', rounds: [round, { ...far, series: 1, arrowsPerSeries: 2 }] }, 'a');
  const separate = open({ ...qualifier, categoryId: 'open-25', gender: 'open', rounds: [{ ...round, ...far }] }, 'a');
  const event = { ...envelope(s), type: 'series' as const, item: item('a', [10, 9, 9]) };
  assert.throws(() => applyArenaEvent(separate, event), /scope/);
  assert.throws(() => applyArenaEvent(s, { ...event, arenaId: 'another' }), /scope/);
  for (const wrong of [far, { ...conditions, targetProfileId: 'wa-indoor-inner-v1' }, { ...conditions, targetDiameterMm: 600 }]) {
    assert.throws(() => submit(s, { ...event.item, conditions: wrong }), /conditions/);
  }
  for (const bad of [{ round: 3 }, { series: 0 }, { series: 2 }, { revision: 0 }, { revision: 1.5 }]) {
    assert.throws(() => submit(s, { ...event.item, ...bad }));
  }
  s = applyArenaEvent(s, event);
  assert.throws(() => confirm(s, 'a'));
  s = submit(s, { ...item('a', [8, 8]), conditions: far, round: 2 });
  assert.deepEqual(qualification(confirm(s, 'a'))[0].roundTotals, [28, 16]);
  assert.equal(qualification(separate)[0].count, 0);
});

test('only members submitting their own series or the organizer can write, retries are idempotent', () => {
  let s = command(register(qualifier, ['guest']), { type: 'register', entrant: { id: 'a', name: 'A', entryId: 'member' } });
  assert.throws(() => command(s, { type: 'register', entrant: { id: 'b', name: 'B', entryId: 'member' } }));
  s = command(s, { type: 'open-qualification' });
  assert.throws(() => submit(s, item('guest', [1]), 'member'));
  assert.throws(() => submit(s, item('a', [1]), 'unknown'));
  const arrows: Arrow[] = [10, 9, 8];
  const event = { ...envelope(s, 'member'), type: 'series' as const, item: item('a', arrows, 3) };
  s = applyArenaEvent(s, event);
  assert.equal(applyArenaEvent(s, event), s);
  assert.throws(() => applyArenaEvent(s, { ...event, item: item('a', [1], 3) }), /event ID/);
  assert.throws(() => submit(s, item('a', [1], 3), 'member'), /revision/);
  assert.equal(submit(s, item('a', [1], 2), 'member'), s);
  assert.equal(submit(s, item('a', [...arrows], 3), 'member'), s);
  arrows[0] = 1;
  assert.equal(s.series[0].arrows[0], 10);
  assert.ok(Object.isFrozen(s.series[0].arrows));
  const op: ArenaEvent = { ...envelope(s, 'member'), type: 'confirm', participantId: 'a', expectedVersion: s.version };
  assert.throws(() => applyArenaEvent(s, op), /Organizer/);
  s = confirm(s, 'a');
  assert.throws(() => submit(s, item('a', [1, 1, 1], 4), 'member'), /locked/);
  assert.equal(submit(s, item('a', [1], 1), 'member'), s);
  assert.throws(() => applyArenaEvent(s, { ...op, actorId: 'host', eventId: 'late' }), /Stale/);
  assert.equal(s.participants[1].confirmedAtVersion, s.version);
});

test('duels-only needs an explicit complete draw or manual order, no champion from empty or single fields', () => {
  for (const ids of [[], ['a']]) {
    assert.throws(() => draw(ids));
    assert.throws(() => finalize(register(duels, ids)));
  }
  const s = register(duels, ['a', 'b']);
  assert.throws(() => command(s, { type: 'open-qualification' }));
  assert.throws(() => seed(s));
  for (const order of [['a'], ['a', 'a'], ['b', 'c']]) {
    assert.throws(() => command(s, { type: 'seed', decision: { method: 'manual', order, reason: 'club list' } }));
  }
  const seeded = command(s, { type: 'seed', decision: { method: 'manual', order: ['b', 'a'], reason: 'club list' } });
  assert.equal(seeded.phase, 'seeded');
  assert.throws(() => play(seeded, 'R2-1'));
  assert.throws(() => seed(start(seeded)));
  assert.throws(() => command(start(seeded), { type: 'register', entrant: { id: 'c', name: 'C' } }));
  assert.equal(finalize(play(start(seeded), 'R2-1')).result?.places[0].id, 'b');
});

test('qualification corrections require explicit bracket decisions and preserve original confirmed versions', () => {
  let s = open(combined, 'a', 'b', 'c');
  s = command(s, { type: 'exit', participantId: 'c', status: 'withdrawn', reason: 'left' });
  s = confirm(submit(s, item('a', [10, 9, 9])), 'a');
  assert.throws(() => seed(s));
  s = seed(confirm(submit(s, item('b', [9, 9, 9])), 'b'));
  assert.deepEqual(s.seeds, ['a', 'b']);
  const correction = { type: 'correct-series', item: item('a', [8, 8, 8], 2), reason: 'transcription error' } as const;
  assert.throws(() => command(s, correction), /reopen/);
  const reopened = command(s, { ...correction, impact: 'reopen-qualification' });
  assert.deepEqual(reopened.seeds, []);
  assert.deepEqual(seed(reopened).seeds, ['b', 'a']);
  const locked = play(start(s), 'R2-1', { ends: aWins.ends.slice(0, 1) });
  assert.throws(() => command(locked, { ...correction, impact: 'reopen-qualification' }), /locked/);
  assert.throws(() => command(locked, { ...correction, impact: 'retain-seeds', reason: '' }));
  const corrected = command(locked, { ...correction, impact: 'retain-seeds' });
  assert.deepEqual(corrected.seeds, ['a', 'b']);
  assert.equal(qualification(corrected)[0].id, 'b');
  assert.equal(qualification(locked)[0].id, 'a');
  assert.equal(corrected.records[0], locked.records[0]);
  assert.equal(corrected.participants[0].confirmedAtVersion, corrected.version);
  assert.equal(corrected.audit.at(-1)?.event.type, 'correct-series');
  assert.throws(() => seed(corrected));
});

test('pending opponents are never byes, bronze uses both losers, changed semifinal invalidates both medals', () => {
  let s = start(draw(['a', 'b', 'c', 'd'], true));
  s = play(s, 'R4-1');
  assert.throws(() => play(s, 'R2-1'), /not ready/);
  s = play(s, 'R4-2');
  assert.deepEqual(address(s, 'bronze').players, ['d', 'c']);
  s = play(s, 'R2-1');
  assert.throws(() => finalize(s), /Unfinished/);
  s = play(s, 'bronze', bWins);
  assert.throws(() => play(s, 'R4-1', bWins), /locked/);
  const correction = { type: 'correct-match', ...address(s, 'R4-1'), card: bWins, reason: 'Reversed cards' } as const;
  assert.throws(() => command(s, correction), /invalidate/);
  const next = command(s, { ...correction, invalidate: true });
  assert.deepEqual(next.audit.at(-1)?.invalidated, ['R2-1', 'bronze']);
  assert.deepEqual(next.records.map(r => r.matchId), ['R4-2', 'R4-1']);
  assert.deepEqual(address(next, 'R2-1').players, ['d', 'b']);
  assert.deepEqual(address(next, 'bronze').players, ['a', 'c']);
  assert.throws(() => command(next, { type: 'score', ...address(s, 'bronze'), card: aWins }), /pairing/);
  assert.throws(() => finalize(next));
  assert.deepEqual(finalize(s).result?.places.map(p => p.id), ['a', 'b', 'c', 'd']);
  const finished = finalize(play(play(next, 'R2-1'), 'bronze'));
  assert.deepEqual(finished.result?.places.map(p => p.id), ['d', 'b', 'a', 'c']);
  const journal = JSON.parse(JSON.stringify(finished.audit)) as Arena['audit'];
  const replay = journal.reduce((state, entry) => applyArenaEvent(state, entry.event), createArena(finished.config));
  assert.deepEqual(replay, finished);
  assert.equal(applyArenaEvent(replay, journal.at(-1)!.event), replay);
});

test('withdrawal is a documented walkover, never a fake end, BYE or implicit win', () => {
  let s = start(draw(['a', 'b', 'c']));
  assert.throws(() => play(s, 'R4-1'));
  s = play(s, 'R4-2', { ends: [[[10], [9]]] });
  assert.throws(() => finalize(s));
  const exit = { type: 'walkover', ...address(s, 'R4-2'), loser: 'b', status: 'DNF', reason: 'Retired' } as const;
  assert.throws(() => command(s, { ...exit, loser: 'a' }));
  s = command(s, exit);
  const semi = bracket(s).matches[1];
  assert.equal(semi.status, 'walkover');
  assert.equal(semi.winner, 'c');
  assert.equal(semi.record?.score.winner, null);
  assert.deepEqual(semi.record?.score.totals, [10, 9]);
  assert.equal(semi.record?.walkover?.status, 'DNF');
  assert.deepEqual(finalize(play(s, 'R2-1')).result?.places.map(p => p.id), ['a', 'c', 'b']);
});

test('compound closest decision has organizer and version provenance, no automatic tie winner', () => {
  let s = start(command(register({ ...duels, bow: 'compound' }, ['a', 'b']),
    { type: 'seed', decision: { method: 'manual', order: ['b', 'a'], reason: 'List' } }));
  const card: DuelCard = { ends: Array(5).fill([[9, 9, 9], [9, 9, 9]]), shootOff: [9, 9] };
  s = play(s, 'R2-1', card);
  assert.throws(() => finalize(s));
  s = play(s, 'R2-1', { ...card, closest: { side: 1, reason: 'Judge measured 24 vs 20 mm' } });
  const result = finalize(s).result!;
  const record = result.matches[0].record!;
  assert.equal(record.score.decidedBy, 'closest');
  assert.equal(record.card.closest?.reason, 'Judge measured 24 vs 20 mm');
  assert.equal(s.audit[record.version - 1].event.actorId, 'host');
  assert.equal(result.places[0].id, 'a');
  assert.ok(Object.isFrozen(record.card.ends[0][1]));
});

test('a later walkover cannot block an earlier correction that explicitly voids it', () => {
  let s = start(draw(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], true));
  for (const id of ['R8-1', 'R8-2', 'R8-3', 'R8-4', 'R4-2']) s = play(s, id);
  s = command(s, { type: 'walkover', ...address(s, 'R4-1'), loser: 'a', status: 'withdrawn', reason: 'Retired' });
  assert.throws(() => play(s, 'bronze'), /Withdrawn/);
  s = command(s, { type: 'walkover', ...address(s, 'bronze'), loser: 'a', status: 'withdrawn', reason: 'Still absent' });
  s = play(s, 'R2-1');
  const changed = command(s, { type: 'correct-match', ...address(s, 'R8-1'), card: bWins,
    invalidate: true, reason: 'Wrong winner on score sheet' });
  assert.deepEqual(changed.audit.at(-1)?.invalidated, ['R4-1', 'R2-1', 'bronze']);
  assert.deepEqual(changed.records.map(r => r.matchId), ['R8-2', 'R8-3', 'R8-4', 'R4-2', 'R8-1']);
  assert.deepEqual(address(changed, 'R4-1').players, ['h', 'd']);
  assert.throws(() => finalize(changed));
});

test('match conditions are independent of qualifying conditions and stale cards cannot advance', () => {
  const triple = { ...conditions, targetProfileId: 'wa-indoor-triple-outer-v1' };
  let s = open({ ...combined, duelConditions: triple }, 'a', 'b');
  s = confirm(submit(s, item('a', [5, 5, 5])), 'a');
  s = confirm(submit(s, item('b', [4, 4, 4])), 'b');
  s = start(seed(s));
  assert.throws(() => play(s, 'R2-1', { ends: [[[5], [6]]] }), /arrow/);
  const earlier = { ...envelope(s), type: 'score' as const, expectedVersion: s.version,
    ...address(s, 'R2-1'), card: aWins };
  const draft = play(s, 'R2-1', { ends: bWins.ends.slice(0, 1) });
  assert.throws(() => applyArenaEvent(draft, { ...earlier, eventId: 'delayed' }), /Stale/);
  assert.equal(bracket(draft).matches[0].winner, null);
  const result = finalize(play(draft, 'R2-1', bWins)).result!;
  assert.equal(result.places[0].id, 'b');
  assert.deepEqual(result.config.duelConditions, triple);
  assert.deepEqual(result.seeds, ['a', 'b']);
  assert.equal(result.participants.length, 2);
  assert.ok(Object.isFrozen(result.series[0].arrows));
});

for (const size of [2, 3, 6, 13, 16, 17]) {
  test('complete ' + size + '-entrant bracket, shared nonmedal exits and no duplicate places per entrant', () => {
    const ids = Array.from({ length: size }, (_, i) => String(i + 1));
    let s = start(draw(ids));
    for (const match of bracket(s).matches) if (match.status !== 'bye') s = play(s, match.id);
    assert.equal(s.records.length, size - 1);
    const places = finalize(s).result!.places;
    assert.equal(new Set(places.map(p => p.id)).size, size);
    assert.equal(places.length, size);
    assert.deepEqual(places.map(p => p.place), ids.map((_, i) => i ? 2 ** Math.floor(Math.log2(i)) + 1 : 1));
  });
}
