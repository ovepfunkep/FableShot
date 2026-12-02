import test from 'node:test';
import assert from 'node:assert/strict';
import { groupStandings, readRoomSeries, readRoomParticipants, roomComparison, roomConditionChoices, roomClassicTable, roomRoundChoices } from '../src/group-leaderboard.ts';


import { appendShot, advanceSeries, startRound, completePractice, emptyPractice } from '../src/practice.ts';
import { newGroupSeriesJournal, trackGroupSeries, pendingGroupSeries, isGroupSeriesJournal, receiveGroupSeries } from '../src/group-series.ts';

test('new room entries freeze category and transmit round positions with revision and legacy compatibility', () => {
  const shot = { points: 10, code: '10', point: { x: 0, y: 0 } };
  const blank = emptyPractice();
  const first = advanceSeries(appendShot(blank, shot));
  const second = startRound(appendShot(first, shot));
  const finished = completePractice(appendShot(second, shot), '2026-12-01T10:00:00Z');
  const journal = newGroupSeriesJournal('room', 'entry', blank, { tableV2: true, category: 'female' });
  const queued = trackGroupSeries(journal, finished);
  const revisions = pendingGroupSeries(queued);
  assert.deepEqual(revisions.map(end => end.result?.table), [
    { round: 1, series: 1, planned: 3, category: 'female' },
    { round: 1, series: 2, planned: 3, category: 'female' },
    { round: 2, series: 1, planned: 3, category: 'female' },
  ]);
  assert.equal(isGroupSeriesJournal(JSON.parse(JSON.stringify(queued))), true);
  assert.equal(trackGroupSeries(queued, finished), queued);
  assert.deepEqual(receiveGroupSeries([], revisions[0]).accepted, [revisions[0]]);
  assert.throws(() => receiveGroupSeries([], { ...revisions[0], result: { ...revisions[0].result, table: { round: 1, series: 1, planned: 0 } } }));
  const old = trackGroupSeries(newGroupSeriesJournal('room', 'entry', blank), finished);
  assert.ok(old.ends.every(end => end.result?.table === undefined));
});

test('joined athletes without scores retain their declared sporting category and bow', () => {
  const people = readRoomParticipants({ participants: [
    { entryId: 'a'.repeat(64), bowCategory: 'barebow', category: 'male' },
    { entryId: 'b'.repeat(64), bowCategory: 'barebow', category: 'female' },
  ] });
  const rows = roomClassicTable([], people, { ordinal: 1, sort: 'total', division: 'category', sameConditions: false });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => row.divisionKey), ['barebow:female', 'barebow:male']);
  assert.ok(rows.every(row => row.cells.total.place === null));
  assert.throws(() => readRoomParticipants({ participants: [{ ...people[0], category: 'invalid' }] }));
});

test('classic table ranks each column independently, shares ties and excludes future arrows', () => {
  const conditions = { distanceMeters: 18, targetProfileId: 'wa-indoor-outer-v1', targetDiameterMm: 400 };
  const make = (name: string, ordinal: number, points: number, round: number, series: number, category: 'male' | 'female' = 'male', bowCategory = 'barebow', arrows = 3, planned = arrows) => ({
    entryId: name.repeat(64), ordinal, result: { points, arrows, conditions, bowCategory, table: { round, series, planned, category } },
  });
  const ends = readRoomSeries({ series: [
    make('a', 1, 30, 1, 1), make('a', 2, 20, 2, 1), make('a', 3, 30, 2, 2),
    make('b', 1, 10, 1, 1), make('b', 2, 30, 2, 1),
    make('c', 1, 20, 1, 1, 'female'), make('c', 2, 30, 2, 1, 'female'),
    make('d', 1, 30, 1, 1), make('d', 2, 20, 2, 1, 'male', 'barebow', 2, 3),
  ] });
  const opts = { ordinal: 2, sort: 'series', division: 'all', sameConditions: false } as const;
  const rows = new Map(roomClassicTable(ends, [], opts).map(row => [row.id[0], row]));
  assert.equal(rows.get('a')!.cells.total.points, 50);
  assert.equal(rows.get('a')!.cells.total.average, 50 / 6);
  assert.equal(rows.get('a')!.cells.series.place, 3);
  assert.equal(rows.get('a')!.cells.total.place, 1);
  assert.equal(rows.get('b')!.cells.series.place, 1);
  assert.equal(rows.get('c')!.cells.round.place, 1);
  assert.equal(rows.get('c')!.cells.total.place, 1);
  assert.equal(rows.get('d')!.cells.series.place, null);
  const division = roomClassicTable(ends, [], { ...opts, division: 'category' });
  assert.equal(division.find(row => row.id[0] === 'c')!.cells.total.place, 1);
  assert.equal(division.find(row => row.id[0] === 'b')!.cells.total.place, 2);
  const first = roomClassicTable(ends, [], { ...opts, roundSlice: { round: 1, series: 1 } });
  assert.equal(first.find(row => row.id[0] === 'a')!.cells.total.points, 30);
  assert.equal(roomRoundChoices(ends).length, 3);
  assert.throws(() => readRoomSeries({ series: [{ ...ends[0], result: { ...ends[0].result, table: { round: 0, series: 1, planned: 3 } } }] }));
});

test('mixed bow classes retain scores but cannot rank as one bow class', () => {
  const conditions = { distanceMeters: 18, targetProfileId: 'wa-indoor-outer-v1', targetDiameterMm: 400 };
  const make = (id: string, ordinal: number, points: number, bowCategory: string) => ({
    entryId: id.repeat(64), ordinal, result: { points, arrows: 3, conditions, bowCategory,
      table: { round: ordinal, series: 1, planned: 3, category: 'male' } },
  });
  const ends = readRoomSeries({ series: [
    make('a', 1, 30, 'recurve'), make('a', 2, 20, 'barebow'),
    make('b', 1, 30, 'barebow'), make('b', 2, 10, 'barebow'),
  ] });
  const opts = { ordinal: 2, sort: 'total', sameConditions: false } as const;
  for (const division of ['bow', 'category'] as const) {
    const rows = new Map(roomClassicTable(ends, [], { ...opts, division }).map(row => [row.id[0], row]));
    assert.equal(rows.get('a')!.cells.total.points, 50);
    assert.equal(rows.get('a')!.cells.total.place, null);
    assert.equal(rows.get('a')!.cells.total.hint, 'Разные классы лука');
    assert.equal(rows.get('a')!.cells.series.place, 1);
    assert.equal(rows.get('a')!.cells.round.place, 1);
    assert.equal(rows.get('b')!.cells.total.place, 1);
  }
  const all = roomClassicTable(ends, [], { ...opts, division: 'all' });
  assert.equal(all.find(row => row.id[0] === 'a')!.cells.total.place, 1);
});

test('round standings never compare different round numbers at the same ordinal', () => {
  const conditions = { distanceMeters: 18, targetProfileId: 'wa-indoor-outer-v1', targetDiameterMm: 400 };
  const make = (id: string, ordinal: number, round: number, series: number, points: number) => ({
    entryId: id.repeat(64), ordinal, result: { points, arrows: 3, conditions, bowCategory: 'barebow',
      table: { round, series, planned: 3, category: 'male' } },
  });
  const ends = readRoomSeries({ series: [
    make('a', 1, 1, 1, 20), make('a', 2, 1, 2, 20), make('a', 3, 2, 1, 30),
    make('b', 1, 1, 1, 20), make('b', 2, 2, 1, 20), make('b', 3, 3, 1, 27),
  ] });
  const options = { ordinal: 3, sort: 'round', division: 'all', sameConditions: false } as const;
  const rows = roomClassicTable(ends, [], options);
  assert.ok(rows.every(row => row.cells.round.place === null));
  assert.ok(rows.every(row => row.cells.total.place !== null));
  const own = roomClassicTable(ends, [], { ...options, sameConditions: true, ownId: 'a'.repeat(64) });
  assert.equal(own.find(row => row.id[0] === 'a')!.cells.round.place, 1);
  assert.equal(own.find(row => row.id[0] === 'b')!.cells.round.place, null);
});

test('legacy classic standings do not invent rounds, categories or missing prior results', () => {
  const conditions = { distanceMeters: 18, targetProfileId: 'wa-indoor-outer-v1', targetDiameterMm: 400 };
  const result = { points: 27, arrows: 3, conditions, bowCategory: 'barebow' };
  const ends = readRoomSeries({ series: [
    { entryId: 'a'.repeat(64), ordinal: 1, result },
    { entryId: 'a'.repeat(64), ordinal: 2, result },
    { entryId: 'b'.repeat(64), ordinal: 2, result },
  ] });
  const rows = roomClassicTable(ends, [], { ordinal: 2, sort: 'total', division: 'all', sameConditions: false });
  assert.equal(rows[0].cells.total.points, 54);
  assert.equal(rows[0].cells.total.place, 1);
  assert.equal(rows[1].cells.total.place, null);
  assert.ok(rows.every(row => row.category === undefined && row.cells.round.points === null));
  assert.ok(rows.every(row => row.cells.series.place === 1));
  assert.deepEqual(roomRoundChoices(ends), []);
});

test('PG1 compares frozen personal baselines, excludes future scores and requires enough complete arrows', () => {
  const conditions = { distanceMeters: 18, targetProfileId: 'wa-indoor-outer-v1', targetDiameterMm: 400 };
  const end = (name: string, ordinal: number, usual: number, points: number, complete = true) => ({
    entryId: name.repeat(64), ordinal, result: { points, arrows: 6, hits: 6, bowCategory: 'barebow', conditions,
      spread: { positions: 6, squaredDistance: 0, complete }, progressBase: { sessions: 3, arrows: 36, points: usual * 36 } },
  });
  const series = readRoomSeries({ series: [
    end('a', 1, 5, 48), end('a', 2, 5, 48), end('a', 3, 5, 20),
    end('b', 1, 8, 48), end('b', 2, 8, 48),
    end('c', 1, 5, 48), end('c', 2, 5, 48, false),
  ] });
  const early = groupStandings(series, 1, undefined, [], undefined, 'pg1');
  assert.ok(early.every(row => row.place === null));
  const rows = groupStandings(series, 2, undefined, [], undefined, 'pg1');
  assert.deepEqual(rows.map(row => [row.id[0], row.place, row.progress?.percentagePoints]), [
    ['a', 1, 30], ['b', 2, 0], ['c', null, 30],
  ]);
});

test('CG3 ranks tight groups above spread groups at equal scores without including future series', () => {
  const conditions = { distanceMeters: 18, targetProfileId: 'wa-indoor-outer-v1', targetDiameterMm: 400 };
  const end = (name: string, ordinal: number, squaredDistance: number) => ({
    entryId: name.repeat(64), ordinal, result: { points: 30, arrows: 3, hits: 3, bowCategory: 'barebow', conditions,
      spread: { positions: 3, squaredDistance, complete: true } },
  });
  const series = readRoomSeries({ series: [end('a', 1, .03), end('a', 2, 0), end('b', 1, 0)] });
  const rows = groupStandings(series, 1, undefined, [], undefined, 'cg3');
  assert.equal(rows[0].id, 'b'.repeat(64));
  assert.equal(rows[0].composite?.total, 105);
  assert.equal(rows[1].composite?.total, 100);
  assert.equal(rows[1].composite?.shotCount, 3);
  const legacy = { ...series[0], result: { ...series[0].result!, spread: undefined } };
  assert.equal(groupStandings([legacy], 1, undefined, [], undefined, 'cg3')[0].place, null);
});

test('a conditions filter excludes another distance and older series with unknown conditions', () => {
  const entryId = 'a'.repeat(64);
  const result = { points: 20, arrows: 3, bowCategory: 'barebow' };
  const conditions = { distanceMeters: 18, targetProfileId: 'wa-indoor-outer-v1', targetDiameterMm: 400 };
  const series = readRoomSeries({ series: [
    { entryId, ordinal: 1, result },
    { entryId, ordinal: 2, result: { ...result, conditions } },
    { entryId, ordinal: 3, result: { ...result, conditions: { ...conditions, distanceMeters: 25 } } },
  ] });
  const [filter] = roomConditionChoices(series).keys();
  const [row] = groupStandings(series, 3, 'barebow', [], filter);
  assert.equal(row.points, 20);
  assert.equal(row.current, null);
  assert.equal(row.place, null);
  assert.equal(groupStandings(series, 3)[0].points, 60);
});

test('classic leaderboard caps totals at the selected series and shares ties', () => {
  const rows = groupStandings([
    { entryId: 'a', ordinal: 1, result: { points: 20, arrows: 3, bowCategory: 'barebow' } },
    { entryId: 'a', ordinal: 2, result: { points: 30, arrows: 3, bowCategory: 'barebow' } },
    { entryId: 'b', ordinal: 1, result: { points: 20, arrows: 3, bowCategory: 'compound' } },
    { entryId: 'c', ordinal: 2, result: { points: 22, arrows: 3, bowCategory: 'barebow' } },
  ], 1);
  assert.deepEqual(rows.map(({ id, points, place }) => ({ id, points, place })), [
    { id: 'a', points: 20, place: 1 }, { id: 'b', points: 20, place: 1 }, { id: 'c', points: 0, place: null },
  ]);
});

test('missing or deleted series stays partial and duplicate series cannot inflate totals', () => {
  const entryId = 'a'.repeat(64);
  const live = { entryId, ordinal: 2, result: { points: 30, arrows: 3, bowCategory: 'barebow' } };
  const deleted = { entryId, ordinal: 1, result: null };
  const rows = groupStandings(readRoomSeries({ series: [deleted, live] }), 2, 'barebow');
  assert.equal(rows[0].place, null);
  assert.equal(rows[0].points, 30);
  assert.throws(() => readRoomSeries({ series: [live, live] }));
});

test('room comparison uses the same window for all three metrics, with independent ranking', () => {
  const ownId = 'a'.repeat(64);
  const dadId = 'b'.repeat(64);
  const awayId = 'c'.repeat(64);
  const make = (entryId: string, count: number, score: string, distanceMeters: number, base: number) =>
    Array.from({ length: count }, (_, index) => ({ entryId, ordinal: index + 1, result: {
      scores: score, points: [...score].reduce((sum, value) => sum + Number(value), 0),
      arrows: 3, hits: 3, bowCategory: 'barebow',
      conditions: { distanceMeters, targetProfileId: 'wa-indoor-outer-v1', targetDiameterMm: 400 },
      spread: { positions: 3, squaredDistance: 0, complete: true },
      progressBase: { sessions: 3, arrows: 36, points: base * 36 },
    } }));
  const series = readRoomSeries({ series: [
    ...make(ownId, 10, '555', 18, 4),
    ...make(dadId, 10, '655', 18, 5), ...make(dadId, 11, '776', 18, 5).slice(10),
    ...make(awayId, 10, '888', 10, 5),
  ] });
  const standings = (scope: 'through' | 'single', ordinal: number, sameConditions = false) =>
    new Map(roomComparison(series, [], { ownId, ordinal, scope, sort: 'classic', sameConditions }).map(row => [row.id, row]));
  const automatic = standings('through', 10);
  assert.equal(automatic.get(ownId)!.points, 150);
  assert.equal(automatic.get(dadId)!.points, 160);
  assert.equal(automatic.get(awayId)!.metrics.pg1.place, 1);
  assert.ok([...automatic.values()].every(row => row.metrics.classic.place === null && row.metrics.cg3.place === null));
  const ranked = standings('through', 10, true);
  assert.equal(ranked.get(awayId)!.metrics.classic.place, null);
  assert.equal(ranked.get(awayId)!.metrics.cg3.place, null);
  assert.equal(ranked.get(awayId)!.metrics.pg1.place, 1);
  assert.equal(ranked.get(dadId)!.metrics.classic.place, 1);
  assert.equal(ranked.get(dadId)!.metrics.cg3.place, 1);
  assert.equal(ranked.get(ownId)!.metrics.classic.place, 2);
  const throughEleven = standings('through', 11);
  assert.equal(throughEleven.get(dadId)!.points, 180);
  assert.equal(throughEleven.get(ownId)!.seriesCount, 10);
  assert.equal(throughEleven.get(ownId)!.metrics.cg3.preliminary, true);
  assert.equal(throughEleven.get(ownId)!.metrics.pg1.preliminary, true);
  const singleEleven = standings('single', 11);
  assert.equal(singleEleven.get(dadId)!.points, 20);
  assert.equal(singleEleven.get(dadId)!.current?.scores, '776');
  assert.equal(singleEleven.get(ownId)!.metrics.classic.value, null);
  assert.throws(() => readRoomSeries({ series: [{ ...series[0], result: { ...series[0].result, scores: '777' } }] }));
});
