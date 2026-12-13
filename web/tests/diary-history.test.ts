import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_HISTORY_FILTERS, calendarPeriodRange, entryCalendarDate, filterDiary, historyFilterOptions, homeActivityCounts, previousPersonalSeriesAverage, setDiaryDeleted } from '../src/diary-history.ts';
import { appendShot, emptyPractice } from '../src/practice.ts';
import { newGroupSeriesJournal } from '../src/group-series.ts';
import type { DiaryEntry } from '../src/persistence.ts';

const entry = (id: string, date: string) => ({ id, startedAt: date, title: `Занятие ${id}`,
  practice: { ...emptyPractice(), savedAt: '2026-11-11T10:00:00Z' } });

function countedTraining(id: string, savedAt: string, counts: number[]): DiaryEntry {
  const practice = emptyPractice();
  const [round] = practice.rounds;
  const [series] = round.series;
  return { id, startedAt: savedAt, practice: { ...practice, savedAt, nextId: series.id + counts.length,
    rounds: [{ ...round, series: counts.map((count, index) => ({
      ...series, id: series.id + index, plannedCount: Math.max(12, count),
      shots: Array.from({ length: count }, () => ({ point: null, points: 0, code: 'M' })),
    })) }] } };
}

test('the most recently finished personal training supplies the rounded actual count, ignoring empty series', () => {
  const old = countedTraining('old', '2026-11-10T10:00:00Z', [2]);
  const previous = countedTraining('previous', '2026-11-11T10:00:00Z', [6, 6, 5, 6, 6, 6, 0]);
  old.startedAt = '2026-11-09T10:00:00Z';
  previous.startedAt = '2026-11-08T10:00:00Z';
  assert.equal(previousPersonalSeriesAverage({ version: 1, entries: [previous, old] }), 6);
  assert.equal(previousPersonalSeriesAverage({ version: 1, entries: [old] }), 2);
});

test('unfinished, deleted, empty, demo and group entries do not supply a personal target', () => {
  const latest = '2026-11-12T10:00:00Z';
  const group = countedTraining('group-journal-only', latest, [7]);
  const draft = countedTraining('draft', latest, [7]);
  const activeDiary = { version: 1 as const, entries: [
    { ...draft, practice: { ...draft.practice, savedAt: null }, paused: true },
    { ...countedTraining('deleted', latest, [7]), deletedAt: latest },
    { ...countedTraining('named-group', latest, [7]), groupRoomName: 'Клуб' },
    countedTraining('empty', latest, [0]), countedTraining('demo-example', latest, [7]),
    countedTraining('pilot', latest, [7]), group,
  ], groupSeries: [{ ...newGroupSeriesJournal('room', 'member', { ...group.practice, savedAt: null }), trainingId: group.id }] };
  assert.equal(previousPersonalSeriesAverage(activeDiary), undefined);
  const personal = countedTraining('personal', '2026-11-11T10:00:00Z', [4]);
  const ownDiary = { ...activeDiary, entries: [...activeDiary.entries, personal] };
  assert.equal(previousPersonalSeriesAverage(ownDiary), 4);
  assert.equal(previousPersonalSeriesAverage(ownDiary, false), undefined);
  // The account with no personal history cannot inherit the other diary's target.
  assert.equal(previousPersonalSeriesAverage({ version: 1, entries: [] }), undefined);
});
test('history sorts known dates newest first, puts unknown dates last and filters search/dates/trash', () => {
  const entries = [entry('old', '2025-01-02T10:00:00Z'), entry('unknown', ''), entry('new', '2026-11-11T10:00:00Z')];
  assert.deepEqual(filterDiary(entries, DEFAULT_HISTORY_FILTERS).map(entry => entry.id), ['new', 'old', 'unknown']);
  assert.deepEqual(filterDiary(entries, { ...DEFAULT_HISTORY_FILTERS, query: 'OLD' }).map(entry => entry.id), ['old']);
  assert.deepEqual(filterDiary(entries, { ...DEFAULT_HISTORY_FILTERS, from: '2026-01-01' }).map(entry => entry.id), ['new']);
  const deleted = setDiaryDeleted({ version: 1, entries }, 'old', true);
  assert.equal(filterDiary(deleted.entries, DEFAULT_HISTORY_FILTERS).length, 2);
  assert.deepEqual(filterDiary(deleted.entries, { ...DEFAULT_HISTORY_FILTERS, deleted: true }).map(entry => entry.id), ['old']);
  assert.equal(filterDiary(setDiaryDeleted(deleted, 'old', false).entries, DEFAULT_HISTORY_FILTERS).length, 3);
  assert.equal(entries[0].practice, deleted.entries[0].practice);
  assert.equal(Object.hasOwn(entries[0], 'deletedAt'), false);
});
test('history facets only contain conditions present under the other filters', () => {
  function withConditions(id: string, values: readonly [number, string][], group = false): DiaryEntry {
    const original = entry(id, '2026-11-11T10:00:00Z');
    const practice = appendShot(original.practice, { code: '10', points: 10, point: { x: 0, y: 0 } });
    const round = practice.rounds[0], base = round.series[0];
    return { ...original, ...(group ? { groupRoomName: 'Клуб' } : {}), practice: { ...practice, rounds: [{
      ...round, series: values.map(([distanceMeters, category], i) => ({ ...base, id: i + 2, conditions: {
        ...base.conditions, distanceMeters, equipment: { id: category, name: category, bow: { name: category, category },
          arrows: { name: 'Стрелы', diameterMm: 6 } },
      } })),
    }] } };
  }
  const personal = withConditions('personal', [[18, 'barebow'], [30, 'recurve']]);
  const group = withConditions('group', [[18, 'compound']], true);
  const trash = { ...withConditions('trash', [[70, 'recurve']]), deletedAt: '2026-11-12T10:00:00Z' };
  const entries = [personal, group, trash];
  const base = DEFAULT_HISTORY_FILTERS;
  assert.deepEqual(historyFilterOptions(entries, base).distances, [18, 30]);
  assert.deepEqual(historyFilterOptions(entries, { ...base, distance: '18' }).bows.map(bow => bow.value), ['barebow', 'compound']);
  assert.deepEqual(historyFilterOptions(entries, { ...base, bow: 'recurve' }).distances, [30]);
  assert.deepEqual(filterDiary(entries, { ...base, distance: '18', bow: 'recurve' }), []);
  assert.deepEqual(filterDiary(entries, { ...base, participation: 'group', tournament: 'linked' }, new Set(['group'])), [group]);
  assert.deepEqual(filterDiary(entries, { ...base, participation: 'personal', tournament: 'linked' }, new Set(['group'])), []);
  assert.deepEqual(historyFilterOptions(entries, { ...base, deleted: true }).distances, [70]);
});

test('calendar periods include today and preserve calendar dates over month/year boundaries', () => {
  assert.deepEqual(calendarPeriodRange(7, '2026-12-01'), { from: '2026-11-25', to: '2026-12-01' });
  assert.deepEqual(calendarPeriodRange(30, '2026-12-01'), { from: '2026-11-02', to: '2026-12-01' });
  assert.deepEqual(calendarPeriodRange(365, '2026-12-01'), { from: '2025-12-02', to: '2026-12-01' });
  assert.deepEqual(calendarPeriodRange(0, '2026-12-01'), { from: '', to: '' });
});

test('activity totals use recorded calendar dates and exclude drafts and trash', () => {
  const scored = (id: string, localDate: string | null): DiaryEntry => ({
    ...entry(id, '2026-12-01T10:00:00Z'), localDate,
    practice: { ...appendShot(emptyPractice(), { code: '10', points: 10, point: { x: 0, y: 0 } }), savedAt: '2026-12-01T10:00:00Z' },
  });
  const entries = [
    scored('week', '2026-11-25'), scored('month', '2026-11-10'),
    scored('year', '2026-01-01'), scored('old', '2025-12-01'), scored('unknown', null),
    { ...scored('trash', '2026-12-01'), deletedAt: '2026-12-01T12:00:00Z' },
    { ...scored('draft', '2026-12-01'), practice: emptyPractice() },
  ];
  for (const [period, count] of [[0, 5], [365, 3], [30, 2], [7, 1]] as const) {
    assert.deepEqual(homeActivityCounts(entries, period, '2026-12-01'), { trainings: count, arrows: count });
  }
});

test('date-only restored entries keep their calendar day at period boundaries', () => {
  const boundary = entry('boundary', '2026-11-25');
  assert.equal(entryCalendarDate(boundary), '2026-11-25');
  assert.equal(entryCalendarDate(entry('invalid', '2026-02-30')), null);
  assert.equal(entryCalendarDate({ ...boundary, localDate: null }), null);
  assert.equal(homeActivityCounts([boundary], 7, '2026-12-01').trainings, 1);
});

test('an active diary entry cannot be deleted and an unknown ID changes nothing', () => {
  const diary = { version: 1 as const, entries: [{ ...entry('active', '2026-11-11'), practice: emptyPractice() }] };
  assert.throws(() => setDiaryDeleted(diary, 'active', true), /заверши/);
  assert.throws(() => setDiaryDeleted(diary, 'missing', true), /найдена/);
  assert.equal(diary.entries[0].practice.savedAt, null);
});
