import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CONDITIONS } from '../src/conditions.ts';
import { rebuildPersonalRecords, calculatePersonalRecordEvents, isPersonalRecordEvent, personalRecordGroups, personalRoundRecords, personalSeriesRecords, personalVolumeRecord } from '../src/personal-record-events.ts';
import type { DiaryEntry } from '../src/persistence.ts';
import { reconcileConditionsCorrection } from '../src/conditions-correction-results.ts';
import type { Diary } from '../src/persistence.ts';

const at = Date.parse('2026-11-11T12:00:00Z');
const kit = { id: 'kit', name: 'Комплект', bow: { name: 'Лук', category: 'recurve' }, arrows: { name: 'Стрелы', diameterMm: 6 } };

function training(id: string, ends: number[][], date = '2026-11-10'): DiaryEntry {
  return {
    id, localDate: date, startedAt: `${date}T09:00:00Z`,
    practice: { nextId: ends.length + 2, savedAt: `${date}T11:00:00Z`, roundRule: { unit: 'unlimited', limit: null },
      rounds: [{ id: 1, series: ends.map((points, index) => ({ id: index + 2,
        conditions: { ...DEFAULT_CONDITIONS, equipment: structuredClone(kit) }, plannedCount: Math.max(3, points.length),
        shots: points.map(points => ({ points, code: points ? String(points) : 'M', point: points ? { x: 0, y: 0 } : null })),
      })) }],
    },
  };
}

function calculate(candidate: DiaryEntry, history: DiaryEntry[], category: 'male' | null = null) {
  let id = 0;
  return calculatePersonalRecordEvents(candidate, history, category, at, () => `record-${++id}`);
}

test('corrected conditions repair later record comparisons and move first evidence to its earliest valid session', () => {
  const base = training('base', [[8, 8, 8]], '2026-11-01');
  const amended = training('amended', [[10, 10, 10]], '2026-11-02');
  const later = training('later', [[10, 9, 9]], '2026-11-03');
  for (const entry of [base, amended, later]) entry.achievementEnrollment = { epoch: 'correction', rankCategory: null };
  amended.personalRecords = calculate(amended, [base]);
  later.personalRecords = [];
  const original: Diary = { version: 1, entries: [base, amended, later], achievementLedger: { epoch: 'correction', grants: [
    { id: 'START02', scope: 'recurve', earnedAt: amended.practice.savedAt!, notifiedAt: amended.practice.savedAt!, sessionId: amended.id },
  ] } };
  const corrected = structuredClone(amended);
  corrected.practice.rounds[0].series[0].conditions = {
    ...corrected.practice.rounds[0].series[0].conditions, distanceMeters: 30,
    equipment: { ...corrected.practice.rounds[0].series[0].conditions.equipment!, bow: { name: 'Другой лук', category: 'barebow' } },
  };
  const now = '2026-11-27T10:00:00Z';
  const result = reconcileConditionsCorrection(original, { ...original, entries: [base, corrected, later] }, amended.id, null, now);
  assert.deepEqual(result.entries[1].personalRecords, []);
  assert.deepEqual(result.entries[2].personalRecords?.map(event => [event.value, event.previousValue, event.previousSessionId]), [[28, 24, base.id]]);
  assert.deepEqual(result.achievementLedger!.grants.filter(grant => grant.id === 'START02')
    .map(grant => [grant.scope, grant.sessionId]).sort(), [['barebow', amended.id], ['recurve', later.id]]);
  assert.equal(reconcileConditionsCorrection(result, result, amended.id, null, now), result);
});

test('X display variants share personal records, small tens and reduced faces do not', () => {
  const a = training('ordinary', [[8, 8, 8]], '2026-11-01');
  const b = training('x', [[9, 9, 9]], '2026-11-02');
  b.practice.rounds[0].series[0].conditions.targetProfileId = 'wa-indoor-full-x-v1';
  const c = training('small', [[10, 10, 10]], '2026-11-03');
  c.practice.rounds[0].series[0].conditions.targetProfileId = 'wa-indoor-inner-v1';
  assert.equal(personalRecordGroups([a,b,c], 'series', 'kit').length, 2);
  assert.deepEqual(personalRecordGroups([a,b], 'series', 'kit')[0].history.map(item => item.value), [24,27]);
  assert.equal(calculate(b, [a])[0]?.previousValue, 24);
});

test('personal record histories pool kits by bow and bow classes by format, while preserving kit identity', () => {
  const first = training('first', [[8, 8, 8]], '2026-11-01');
  const second = training('second', [[9, 9, 9]], '2026-11-02');
  const third = training('third', [[10, 10, 10]], '2026-11-03');
  second.practice.rounds[0].series[0].conditions.equipment!.name = 'Переименованный';
  const other = third.practice.rounds[0].series[0].conditions.equipment!;
  other.id = 'another-kit';
  const entries = [third, second, first];
  assert.deepEqual(personalRecordGroups(entries, 'series', 'kit').map(group => group.history.map(item => item.value)).sort(), [[24, 27], [30]]);
  assert.deepEqual(personalRecordGroups(entries, 'series', 'bow')[0].history.map(item => item.value), [24, 27, 30]);
  other.bow.category = 'barebow';
  assert.deepEqual(personalRecordGroups(entries, 'series', 'bow').map(group => group.leader.value).sort(), [27, 30]);
  assert.deepEqual(personalRecordGroups(entries, 'series', 'all')[0].history.map(item => item.value), [24, 27, 30]);
  third.practice.rounds[0].series[0].conditions.distanceMeters = 30;
  assert.deepEqual(personalRecordGroups(entries, 'series', 'all').map(group => group.leader.value), [27, 30]);
});

test('a better full series and greater volume keep the earlier best source and freeze the comparison', () => {
  const old = training('old', [[8, 8, 8]], '2026-11-08');
  const tied = training('tied', [[8, 8, 8]], '2026-11-09');
  const current = training('new', [[9, 9, 9], [10, 10, 10], [0]], '2026-11-11');
  const events = calculate(current, [tied, old, current]);
  assert.deepEqual(events.map(({ kind, previousValue, value, previousSessionId }) => [kind, previousValue, value, previousSessionId]),
    [['series', 24, 30, 'old'], ['volume', 3, 7, 'old']]);
  assert.ok(events.every(event => isPersonalRecordEvent(event)));
  assert.equal(events[0].label.includes('18 м · 40 см · 3 в серии'), true);
  old.practice.rounds[0].series[0].shots[0].points = 1;
  assert.equal(events[0].previousValue, 24);
  assert.equal(isPersonalRecordEvent({ ...events[0], previousValue: events[0].value }), false);
  assert.equal(isPersonalRecordEvent({ ...events[0], previousSessionId: current.id }), false);
});

test('record candidates exclude unsupported origins and future, edited-late and trashed comparisons', () => {
  const old = training('old', [[8, 8, 8]]);
  const current = training('new', [[9, 9, 9]], '2026-11-11');
  const arrivedLater = { ...old, createdAt: '2026-11-12T00:00:00Z' };
  const futureDate = { ...old, localDate: '2026-11-12' };
  const active = { ...current, practice: { ...current.practice, savedAt: null } };
  const trashed = { ...old, deletedAt: current.startedAt };
  assert.deepEqual(calculate(current, [arrivedLater, futureDate, trashed]), []);
  assert.deepEqual(calculate(active, [old]), []);
  assert.deepEqual(calculate({ ...current, nativeArchiveSession: 'archive-session' }, [old]), []);
  assert.deepEqual(calculate(current, []), []);
  assert.deepEqual(calculate(current, [training('equal', [[9, 9, 9]])]), []);
  old.practice.rounds[0].series[0].shots[0].imported = true;
  assert.equal(calculate(current, [old])[0].previousSessionId, 'old');
  current.practice.rounds[0].series[0].shots[0].imported = true;
  assert.deepEqual(calculate(current, [old]), []);
});

test('series use complete planned counts and the same equipment revision, including a missing kit', () => {
  const old = training('old', [[9, 9, 9]]);
  const current = training('new', [[8, 8, 8], [10, 10]], '2026-11-11');
  old.practice.rounds[0].series[0].conditions.equipment!.revision = 2;
  const series = personalSeriesRecords([current, old]);
  assert.equal(series.length, 2);
  assert.ok(series.every(record => record.seriesNumber === 1 && record.maximum === 30));
  assert.deepEqual(calculate(current, [old]).map(record => record.kind), ['volume']);
  assert.equal(personalVolumeRecord([old, current])?.entry.id, current.id);
  current.practice.rounds[0].series[0].conditions.equipment = null;
  assert.ok(personalSeriesRecords([current]).some(record => record.equipmentTitle === 'Комплект не указан'));
});

test('supported exercises compare complete totals across series formats and choose the earliest equal baseline', () => {
  const earlier = training('earlier', Array.from({ length: 5 }, () => Array<number>(6).fill(8)), '2026-11-08');
  const later = training('later', Array.from({ length: 5 }, () => Array<number>(6).fill(8)), '2026-11-09');
  const current = training('new', Array.from({ length: 10 }, () => [9, 9, 9]), '2026-11-11');
  const records = calculate(current, [later, earlier], 'male');
  assert.deepEqual(records.map(({ kind, previousSessionId, previousValue, value, label }) => [kind, previousSessionId, previousValue, value, label]),
    [['rank', 'earlier', 240, 270, 'КЛ(М) · 18 м · 30 стрел']]);
  current.practice.rounds[0].series[0].plannedCount = 6;
  assert.deepEqual(calculate(current, [earlier], 'male'), []);
});

test('round records compare only full rounds with matching limits and conditions', () => {
  const old = training('old', [[8, 8, 8], [8, 8, 8]], '2026-11-08');
  const current = training('new', [[9, 9, 9], [9, 9, 9]], '2026-11-11');
  const differentFormat = training('series-rule', [[10, 10, 10], [10, 10, 10]], '2026-11-09');
  const incomplete = training('incomplete', [[10, 10, 10], [10, 10]], '2026-11-09');
  const mixed = training('mixed', [[10, 10, 10], [10, 10, 10]], '2026-11-09');
  for (const entry of [old, current, mixed]) entry.practice.roundRule = { unit: 'arrows', limit: 6 };
  for (const entry of [differentFormat, incomplete]) entry.practice.roundRule = { unit: 'series', limit: 2 };
  mixed.practice.rounds[0].series[1].conditions.distanceMeters = 30;

  const history = [old, differentFormat, incomplete, mixed];
  const records = personalRoundRecords([...history, current]);
  assert.deepEqual(records.map(({ sessionId, points, maximum }) => [sessionId, points, maximum]).sort(),
    [['new', 54, 60], ['series-rule', 60, 60]]);
  const event = calculate(current, history).find(record => record.kind === 'round');
  assert.ok(event && isPersonalRecordEvent(event));
  assert.equal(event.previousSessionId, 'old');
  assert.equal(event.previousValue, 48);
  assert.equal(event.value, 54);
});

test('historical replay includes imported results, corrects stale records and never announces backfill', () => {
  const historical = training('imported-best', [[10, 10, 9]], '2026-10-10');
  historical.nativeArchiveSession = 'archived-best';
  historical.createdAt = '2026-11-12T12:00:00Z'; // arrived after the current training
  const older = training('old-baseline', [[8, 8, 8]], '2026-10-01');
  const current = training('current', [[9, 9, 9]], '2026-11-11');
  current.personalRecords = calculate(current, [older]);
  assert.equal(current.personalRecords[0]?.value, 27);
  const replay = rebuildPersonalRecords([current, historical, older], null);
  assert.deepEqual(replay[0].personalRecords, []);
  const record = replay[1].personalRecords?.[0];
  assert.equal(record?.value, 29);
  assert.equal(record?.previousSessionId, older.id);
  assert.equal(record?.seriesId, 2);
  assert.equal(record?.recordedAtMs, Date.parse(historical.practice.savedAt!));
  assert.equal(record?.notifiedAtMs, record?.recordedAtMs);
  assert.equal(rebuildPersonalRecords(replay, null), replay);

  const corrected = rebuildPersonalRecords([replay[0], { ...replay[1], deletedAt: current.startedAt }, older], null);
  assert.equal(corrected[0].personalRecords?.[0]?.value, 27);
  assert.notEqual(corrected[0].personalRecords?.[0]?.notifiedAtMs, null);
  const newBest = training('new-best', [[10, 10, 10]], '2026-11-12');
  const finished = rebuildPersonalRecords([...replay, newBest], null, newBest.id);
  assert.equal(finished.at(-1)?.personalRecords?.[0]?.previousValue, 29);
  assert.equal(finished.at(-1)?.personalRecords?.[0]?.notifiedAtMs, null);
});

test('late import reproduces the old false record and replay fixes it after edit and restore', () => {
  const baseline = training('base', [[8,8,8]], '2026-10-01');
  const imported = training('import', [[10,10,9]], '2026-10-02');
  imported.createdAt = '2026-11-12T12:00:00Z';
  const recent = training('recent', [[9,9,9]], '2026-11-11');
  recent.personalRecords = calculate(recent, [baseline, imported]);
  assert.equal(recent.personalRecords[0]?.value, 27);
  const corrected = rebuildPersonalRecords([recent,baseline,imported],null);
  assert.deepEqual(corrected[0].personalRecords, []);
  const edited = training('import', [[8,8,9]], '2026-10-02');
  const replay = rebuildPersonalRecords([corrected[0],baseline,edited],null);
  assert.equal(replay[0].personalRecords?.[0].previousValue,25);
  assert.ok(replay[0].personalRecords?.[0].notifiedAtMs);
  assert.deepEqual(rebuildPersonalRecords([replay[0],baseline,imported],null)[0].personalRecords,[]);
  assert.deepEqual(rebuildPersonalRecords([],null),[]);
});
