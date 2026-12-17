import assert from 'node:assert/strict';
import { test } from 'node:test';
import { availableTimelineMetrics, buildProgressTimeline, buildTrainingHistoryTimeline, DEFAULT_PROGRESS_FILTERS, filterProgressEntries, progressBestExerciseRanks, progressPeriodRange, progressFilterOptions, shiftProgressPeriod, summarizeProgress, timelineCeiling, timelineConditionKey, timelineDate, timelineViewport } from '../src/progress-timeline.ts';
import type { DiaryEntry } from '../src/persistence.ts';
import type { Conditions } from '../src/conditions.ts';
import type { Series } from '../src/practice.ts';
import { DEFAULT_PREFERENCES } from '../src/preferences.ts';
import { emptyPractice } from '../src/practice.ts';

const conditions: Conditions = { distanceMeters: 18, targetDiameterMm: 400, targetProfileId: 'wa-indoor-outer-v1',
  equipment: { id: 'kit-1', name: 'Kit', bow: { name: 'Bow', category: 'recurve' }, arrows: { id: 'arrows-1', name: 'Arrows', diameterMm: 6 } } };
function series(id = 2, change: Partial<Series> = {}): Series {
  return { id, conditions: structuredClone(conditions), plannedCount: 3,
    shots: [
      { points: 10, code: 'X', point: { x: -.1, y: 0 } },
      { points: 10, code: '10', point: { x: 0, y: 0 } },
      { points: 9, code: '9', point: { x: .1, y: 0 } },
    ], ...change };
}
function entry(id = 'session', date = '2026-11-11', seriesRows = [series()]): DiaryEntry {
  return { id, title: `Training ${id}`, startedAt: `${date}T12:00:00Z`, localDate: date,
    practice: { ...emptyPractice(), rounds: [{ id: 1, series: seriesRows }], savedAt: `${date}T13:00:00Z`, nextId: 100 } };
}
const close = (actual: number | null, expected: number) => assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('rolling presets use adjacent inclusive dates and preserve criteria over a year boundary', () => {
  const filters = { ...DEFAULT_PROGRESS_FILTERS, period: 7 as const, distance: '18', sessionIds: ['picked'] };
  const today = '2027-01-03';
  assert.deepEqual(progressPeriodRange(filters, today), { valid: true, from: '2026-12-28', to: today });
  assert.equal(shiftProgressPeriod(filters, 1, today), null);
  const previous = shiftProgressPeriod(filters, -1, today)!;
  assert.deepEqual(progressPeriodRange(previous, today), { valid: true, from: '2026-12-21', to: '2026-12-27' });
  assert.deepEqual(previous.sessionIds, ['picked']);
  assert.equal(previous.distance, '18');
  assert.deepEqual(progressPeriodRange(shiftProgressPeriod(previous, 1, today)!, today), progressPeriodRange(filters, today));
  assert.equal(shiftProgressPeriod(DEFAULT_PROGRESS_FILTERS, -1, today), null);
  assert.deepEqual(filterProgressEntries([entry('future', '2027-01-04')], DEFAULT_PROGRESS_FILTERS, today), []);
});

test('custom periods step in whole date-only windows across leap day and DST, without future days', () => {
  const range = { ...DEFAULT_PROGRESS_FILTERS, period: -1 as const, from: '2028-02-28', to: '2028-03-01' };
  const next = shiftProgressPeriod(range, 1, '2028-03-04');
  assert.deepEqual(next, { ...range, from: '2028-03-02', to: '2028-03-04' });
  assert.deepEqual(shiftProgressPeriod(next!, -1, '2028-03-04'), range);
  assert.equal(shiftProgressPeriod(range, 1, '2028-03-03'), null);
  assert.equal(progressPeriodRange(range, '2028-02-29').valid, false);
  assert.deepEqual(shiftProgressPeriod({ ...range, from: '2028-03-11', to: '2028-03-13' }, -1, '2028-03-13'),
    { ...range, from: '2028-03-08', to: '2028-03-10' });
});

test('every rolling preset filters its inclusive calendar boundaries and steps across empty windows', () => {
  const today = '2028-03-13';
  const starts = [[7, '2028-03-07'], [30, '2028-02-13'], [90, '2027-12-15'], [365, '2027-03-15']] as const;
  const rows = [entry('end', today), entry('future', '2028-03-14'), entry('old', '2025-01-01')];
  for (const [period, from] of starts) {
    const filters = { ...DEFAULT_PROGRESS_FILTERS, period, sessionIds: ['end', 'start', 'future', 'old'] };
    assert.deepEqual(progressPeriodRange(filters, today), { valid: true, from, to: today });
    assert.deepEqual(filterProgressEntries([...rows, entry('start', from)], filters, today).map(item => item.id), ['end', 'start']);
    const previous = shiftProgressPeriod(filters, -1, today)!;
    assert.deepEqual(filterProgressEntries(rows, previous, today), []);
    assert.deepEqual(shiftProgressPeriod(previous, 1, today), { ...filters, periodOffset: 0 });
  }
});

test('timeline calculates scored average, ten share including X, and physical RMS per saved training', () => {
  const [group] = buildProgressTimeline([entry()]), [point] = group.points;
  close(point.values.average, 29 / 3); close(point.values.tenShare, 200 / 3);
  close(point.values.xShare, 100 / 3); assert.equal(point.values.missShare, 0);
  close(point.values.rms, Math.sqrt(.02 / 3) * 200);
  assert.equal(point.arrows, 3); assert.equal(point.sessionId, 'session');
  assert.ok(group.label.includes('18 м')); assert.ok(group.label.includes('40 см')); assert.ok(group.label.includes('Классический'));
});

test('period geometry separates within-session spread from centroid drift', () => {
  const perfect = (x: number) => series(2, { shots: Array.from({ length: 3 }, () => ({ code: '9', points: 9, point: { x, y: 0 } })) });
  const a = entry('a', '2026-11-01', [perfect(-.1)]), b = entry('b', '2026-11-02', [perfect(.1)]);
  const noCoordinates = entry('c', '2026-11-03', [series(2, { shots: [{ code: 'M', points: 0, point: null }] })]);
  const summary = summarizeProgress([a, b, noCoordinates]);
  assert.equal(summary.arrows, 7);
  close(summary.average, 54 / 7);
  assert.equal(summary.sessions.length, 3);
  const [geometry] = summary.geometry;
  close(geometry.withinRms, 0); close(geometry.centerDrift, 20); close(geometry.pooledRms, 20);
  close(geometry.meanShift, 20); close(geometry.netShift, 0);
  assert.equal(geometry.known, 6); assert.equal(geometry.measuredSessions, 2);
  assert.equal(summarizeProgress([noCoordinates]).geometry[0].withinRms, null);
  assert.equal(summarizeProgress([a]).geometry[0].centerDrift, null);
});

test('period offset uses small samples without admitting them into the RMS cohort', () => {
  const one = entry('one', '2026-11-01', [series(2, { shots: [{ points: 8, code: '8', point: { x: .2, y: 0 } }] })]);
  const two = entry('two', '2026-11-02', [series(2, { shots: [{ points: 8, code: '8', point: { x: .2, y: 0 } }, { points: 8, code: '8', point: { x: .4, y: 0 } }] })]);
  const [small] = summarizeProgress([one, two]).geometry;
  assert.equal(small.withinRms, null); assert.equal(small.pooledRms, null);
  assert.equal(small.known, 0); assert.equal(small.measuredSessions, 0);
  assert.equal(small.offsetKnown, 3); assert.equal(small.offsetSessions, 2);
  close(small.meanShift, 160 / 3); close(small.netShift, 160 / 3);
  const [mixed] = summarizeProgress([one, entry('full')]).geometry;
  assert.equal(mixed.known, 3); assert.equal(mixed.offsetKnown, 4);
  close(mixed.meanShift, 10); close(mixed.withinRms, Math.sqrt(.02 / 3) * 200);
});

test('best norms retain complete qualifying rounds after filtering and choose the best attempt', () => {
  const indoor = { ...conditions, equipment: { ...conditions.equipment!, bow: { name: 'Barebow', category: 'barebow' } } };
  const make = (id: number, points: number, distance = 18) => ({ id, series: Array.from({ length: 10 }, (_, i) =>
    series(id * 100 + i, { conditions: { ...indoor, distanceMeters: distance },
      shots: Array.from({ length: 3 }, () => ({ points, code: String(points), point: null })) })) });
  const original = entry('ranked');
  original.practice.roundRule = { unit: 'arrows', limit: 30 };
  original.practice.rounds = [make(1, 8), make(2, 8), make(3, 10), make(4, 9, 30)];
  const scoped = filterProgressEntries([original], { ...DEFAULT_PROGRESS_FILTERS, distance: '18' });
  const ranks = progressBestExerciseRanks([original], scoped, 'male');
  assert.equal(ranks.find(item => item.rank.evaluation.exercise.arrows === 30)?.rank.evaluation.points, 300);
  assert.equal(ranks.find(item => item.rank.evaluation.exercise.arrows === 60)?.rank.evaluation.points, 480);
  const partial = { ...scoped[0], practice: { ...scoped[0].practice, rounds: [{ ...scoped[0].practice.rounds[2], series: scoped[0].practice.rounds[2].series.slice(1) }] } };
  assert.deepEqual(progressBestExerciseRanks([original], [partial], 'male'), []);
});

test('timeline pace uses the arrows of each point, including filtered and whole-training views', () => {
  const original = entry('pace');
  const full = Array.from({ length: 10 }, (_, index) => series(index + 2, {
    shots: Array.from({ length: 3 }, () => ({ code: '9', points: 9, point: null })),
  }));
  const otherKit = { ...conditions, equipment: { ...conditions.equipment!, id: 'kit-2' } };
  const partial = series(21, { conditions: otherKit, shots: [
    { code: 'M', points: 0, point: null }, { code: '7', points: 7, point: null },
  ] });
  original.practice.roundRule = { unit: 'arrows', limit: 30 };
  original.practice.rounds = [{ id: 1, series: full }, { id: 20, series: [partial] }];
  const preferences = { rankCategory: 'male' as const };
  const [whole] = buildTrainingHistoryTimeline([original], preferences).points;
  assert.equal(whole.rank?.pace?.label, 'I');
  assert.equal(whole.rank?.entered, 32);
  assert.equal(whole.values.rank, 277 / 32);
  assert.equal(whole.values.rank, whole.values.average);

  const mixed = series(22, { conditions: { ...conditions, targetProfileId: 'wa-indoor-full-x-v1' } });
  original.practice.rounds[1].series.push(mixed);
  const groups = buildProgressTimeline([original], preferences);
  assert.equal(groups.length, 1);
  const compatible = groups[0].points[0];
  assert.equal(compatible.rank?.average, 306 / 35);
  assert.equal(compatible.rank?.entered, 35);
  assert.equal(compatible.values.xShare, null);
  assert.equal(buildTrainingHistoryTimeline([original], preferences).points[0].values.rank, 306 / 35);
  const selected = filterProgressEntries([original], { ...DEFAULT_PROGRESS_FILTERS,
    conditionKey: groups[0].key.replace('wa-indoor-outer-v1', 'wa-indoor-full-x-v1') }, '2026-11-12');
  assert.equal(summarizeProgress(selected).arrows, 35);
  mixed.conditions = { ...mixed.conditions, targetProfileId: 'wa-indoor-inner-v1' };
  assert.equal(buildProgressTimeline([original], preferences).length, 2);
  mixed.conditions = { ...mixed.conditions, targetProfileId: 'wa-indoor-full-x-v1' };

  const filtered = filterProgressEntries([original], { ...DEFAULT_PROGRESS_FILTERS, equipmentId: 'kit-2' }, '2026-11-12');
  const [point] = buildProgressTimeline(filtered, preferences)[0].points;
  assert.equal(point.arrows, 2);
  assert.equal(point.rank?.entered, 2);
  assert.equal(point.rank?.pace, null);
  assert.equal(point.values.rank, 3.5);
  assert.equal(point.values.rank, point.values.average);
});

test('period CG3 and stability use complete series even if the last series is partial', () => {
  const perfect = (id: number) => series(id, { shots: Array.from({ length: 3 }, () => ({ points: 10, code: '10', point: { x: 0, y: 0 } })) });
  const full = [perfect(2), perfect(3), perfect(4)];
  const partial = series(5, { shots: [{ points: 5, code: '5', point: { x: .5, y: 0 } }] });
  const [geometry] = summarizeProgress([entry('partial-last', '2026-11-11', [...full, partial])]).geometry;
  close(geometry.cg3, 105); close(geometry.stability, 100);
  assert.equal(geometry.arrows, 10);
});

test('progress facets intersect conditions in the same series and preserve unknown dates in all time', () => {
  const mixed = entry('mixed', '2026-11-01', [series(), series(3, { conditions: { ...conditions, distanceMeters: 30,
    equipment: { ...conditions.equipment!, bow: { name: 'Barebow', category: 'barebow' } } } })]);
  const filters = { ...DEFAULT_PROGRESS_FILTERS, distance: '18' };
  assert.deepEqual(progressFilterOptions([mixed], filters).bows.map(item => item.value), ['recurve']);
  assert.deepEqual(filterProgressEntries([mixed], { ...filters, bow: 'barebow' }), []);
  assert.equal(summarizeProgress(filterProgressEntries([mixed], filters)).arrows, 3);
  assert.equal(summarizeProgress([{ ...mixed, localDate: null }]).arrows, 6);
});

test('condition comparison ignores kit IDs, equipment names and arrow UUIDs', () => {
  const changed = structuredClone(conditions);
  changed.equipment!.id = 'new-kit'; changed.equipment!.name = 'New name'; changed.equipment!.arrows.id = 'different-arrows';
  changed.equipment!.bow.name = 'Different bow name';
  const groups = buildProgressTimeline([entry('first', '2026-10-01'), entry('second', '2026-11-01', [series(2, { conditions: changed })])]);
  assert.equal(groups.length, 1); assert.equal(groups[0].points.length, 2); assert.equal(groups[0].comparable, true);
});

test('distance, target profile, diameter and bow category each produce separate comparable groups', () => {
  const different = [
    { ...conditions, distanceMeters: 25 }, { ...conditions, targetDiameterMm: 600 },
    { ...conditions, targetProfileId: 'wa-indoor-inner-v1' },
    { ...conditions, equipment: { ...conditions.equipment!, bow: { name: 'Compound', category: 'compound' } } },
  ];
  const groups = buildProgressTimeline([entry(), ...different.map((value, index) => entry(`other-${index}`, '2026-11-10', [series(2, { conditions: value })]))]);
  assert.equal(groups.length, 5); assert.ok(groups.every(group => group.points.length === 1));
});

test('mixed conditions within one training become independent points and do not contaminate metrics', () => {
  const other = series(3, { conditions: { ...conditions, distanceMeters: 30 }, shots: [{ points: 0, code: 'M', point: null }] });
  const groups = buildProgressTimeline([entry('mixed', '2026-11-11', [series(), other])]);
  assert.equal(groups.length, 2);
  close(groups.find(group => group.label.startsWith('18 '))!.points[0].values.average, 29 / 3);
  assert.equal(groups.find(group => group.label.startsWith('30 '))!.points[0].values.average, 0);
});

test('unknown bow classes remain visible as isolated training groups without cross-training comparisons', () => {
  const unknown = { ...conditions, equipment: null };
  const groups = buildProgressTimeline([entry('a', '2026-11-01', [series(2, { conditions: unknown }), series(3, { conditions: unknown })]),
    entry('b', '2026-11-02', [series(2, { conditions: unknown })])]);
  assert.equal(groups.length, 2); assert.ok(groups.every(group => !group.comparable && group.points.length === 1));
  assert.ok(groups.every(group => group.label.includes('Класс лука неизвестен')));
  assert.equal(groups.find(group => group.points[0].sessionId === 'a')!.points[0].arrows, 6);
});

test('CG3 uses the existing score calculation and refuses partial or coordinate-free scoring groups', () => {
  const perfect = series(2, { shots: Array.from({ length: 3 }, () => ({ points: 10, code: '10', point: { x: 0, y: 0 } })) });
  close(buildProgressTimeline([entry('perfect', '2026-11-11', [perfect])])[0].points[0].values.cg3, 105);
  const partial = { ...perfect, plannedCount: 6 };
  assert.equal(buildProgressTimeline([entry('partial', '2026-11-11', [partial])])[0].points[0].values.cg3, null);
  const imported = { ...perfect, shots: perfect.shots.map(shot => ({ ...shot, imported: true as const, point: null })) };
  const values = buildProgressTimeline([entry('numeric', '2026-11-11', [imported])])[0].points[0].values;
  assert.equal(values.cg3, null); assert.equal(values.rms, null); assert.equal(values.average, 10); assert.equal(values.tenShare, 100);
});

test('RMS requires three known coordinates and never turns unavailable geometry into zero', () => {
  const fewer = series(2, { shots: series().shots.slice(0, 2) });
  assert.equal(buildProgressTimeline([entry('two', '2026-11-11', [fewer])])[0].points[0].values.rms, null);
  const none = series(2, { shots: [{ points: 0, code: 'M', point: null }] });
  assert.equal(buildProgressTimeline([entry('miss', '2026-11-11', [none])])[0].points[0].values.rms, null);
});

test('unknown, invalid and unsaved dates are excluded; valid imported day is not inferred from placeholder time', () => {
  const unknown = { ...entry(), localDate: null };
  const blank = { ...entry(), localDate: undefined, startedAt: '' };
  const invalid = { ...entry(), localDate: '2026-02-30' };
  const unsaved = entry(); unsaved.practice.savedAt = null;
  assert.equal(buildProgressTimeline([unknown, blank, invalid, unsaved]).length, 0);
  const imported = { ...entry(), startedAt: '1970-01-01T12:00:00Z', localDate: '2024-08-17' };
  assert.equal(timelineDate(imported), '2024-08-17');
  assert.equal(buildProgressTimeline([imported])[0].points[0].date, '2024-08-17');
});

test('entire saved history is retained and the default viewport includes the latest data month', () => {
  const entries = Array.from({ length: 24 }, (_, index) => entry(`s-${index}`, `${2024 + Math.floor(index / 12)}-${(index % 12 + 1).toString().padStart(2, '0')}-15`));
  const [group] = buildProgressTimeline(entries.reverse()); assert.equal(group.points.length, 24);
  const latest = group.points.at(-1)!, first = group.points[0], bounds = timelineViewport(group.points);
  assert.equal(bounds.end - bounds.start, 30); assert.ok(latest.x > bounds.start && latest.x < bounds.end);
  const earlier = timelineViewport(group.points, -Infinity);
  assert.ok(first.x > earlier.start && first.x < earlier.end); assert.ok(earlier.end < bounds.end);
  assert.equal(timelineViewport(group.points, Infinity).end, bounds.end);
});

test('same-day training points have distinct positions and deterministic history order', () => {
  const [group] = buildProgressTimeline([entry('b'), entry('a')]);
  assert.deepEqual(group.points.map(point => point.sessionId), ['a', 'b']);
  assert.ok(group.points[0].x < group.points[1].x);
  assert.ok(group.points.every(point => point.x > point.day && point.x < point.day + 1));
});

test('statistics switches remove their own metrics and the progress switch hides every series', () => {
  const [group] = buildProgressTimeline([entry()]);
  assert.deepEqual(availableTimelineMetrics(group, DEFAULT_PREFERENCES), ['average', 'rms', 'spread', 'shift', 'tenShare', 'goldShare', 'xShare', 'missShare', 'cg3']);
  assert.deepEqual(availableTimelineMetrics(group, { ...DEFAULT_PREFERENCES, disabledStatistics: ['average', 'grouping', 'general_score'] }), ['shift', 'tenShare', 'goldShare', 'xShare', 'missShare']);
  assert.deepEqual(availableTimelineMetrics(group, { ...DEFAULT_PREFERENCES, disabledStatistics: ['zone_trend'] }), ['average', 'rms', 'spread', 'shift', 'cg3']);
  assert.deepEqual(availableTimelineMetrics(group, { ...DEFAULT_PREFERENCES, disabledStatistics: ['geometry_trend'] }), ['average', 'tenShare', 'goldShare', 'xShare', 'missShare', 'cg3']);
  assert.deepEqual(availableTimelineMetrics(group, { ...DEFAULT_PREFERENCES, disabledStatistics: ['progress_trend'] }), []);
  assert.deepEqual(availableTimelineMetrics(group, { ...DEFAULT_PREFERENCES, disabledStatistics: ['average', 'grouping', 'zone_trend', 'general_score'] }), ['shift']);
});

test('each metric keeps one scale across panning; score and percentage domains stay explicit', () => {
  const points = buildProgressTimeline([entry()])[0].points;
  assert.equal(timelineCeiling(points, 'average'), 10); assert.equal(timelineCeiling(points, 'tenShare'), 100);
  assert.equal(timelineCeiling(points, 'cg3'), 105); assert.equal(timelineCeiling(points, 'rms'), 20);
  assert.equal(timelineCeiling([], 'rms'), 10);
});

test('period filters include both local dates, exclude unknown dates from a bounded range and preserve the full default history', () => {
  const entries = [entry('before', '2026-11-03'), entry('start', '2026-11-04'), entry('finish', '2026-11-10'),
    entry('after', '2026-11-11'), { ...entry('unknown'), localDate: null },
    { ...entry('imported-day'), localDate: '2026-11-05', startedAt: '1970-01-01T12:00:00Z' }];
  const range = { ...DEFAULT_PROGRESS_FILTERS, period: -1 as const, from: '2026-11-04', to: '2026-11-10' };
  assert.deepEqual(filterProgressEntries(entries, range).map(item => item.id), ['start', 'finish', 'imported-day']);
  assert.deepEqual(filterProgressEntries(entries, { ...DEFAULT_PROGRESS_FILTERS, period: 7 }, '2026-11-10').map(item => item.id), ['start', 'finish', 'imported-day']);
  assert.deepEqual(filterProgressEntries(entries, DEFAULT_PROGRESS_FILTERS), entries);
  assert.deepEqual(progressPeriodRange({ ...DEFAULT_PROGRESS_FILTERS, period: 7 }, '2028-03-01'),
    { valid: true, from: '2028-02-24', to: '2028-03-01' });
  assert.deepEqual(filterProgressEntries(entries, { ...range, from: '2026-02-30' }), []);
  assert.deepEqual(filterProgressEntries(entries, { ...range, from: '2026-11-11' }), []);
  assert.deepEqual(filterProgressEntries(entries, { ...range, to: '' }), []);
});

test('manual training IDs intersect each period and remain reusable when the period changes', () => {
  const entries = [entry('older', '2026-10-01'), entry('recent', '2026-11-10'), entry('other', '2026-11-10')];
  const selected = { ...DEFAULT_PROGRESS_FILTERS, sessionIds: ['older', 'recent'] };
  assert.deepEqual(filterProgressEntries(entries, selected).map(item => item.id), ['older', 'recent']);
  assert.deepEqual(filterProgressEntries(entries, { ...selected, period: 7 }, '2026-11-11').map(item => item.id), ['recent']);
  assert.deepEqual(filterProgressEntries(entries, selected).map(item => item.id), ['older', 'recent']);
  assert.deepEqual(filterProgressEntries(entries, { ...selected, sessionIds: [] }), []);
  assert.deepEqual(selected.sessionIds, ['older', 'recent']);
  const deleted = { ...entries[0], deletedAt: '2026-11-11T12:00:00Z' };
  const active = entry('active'); active.practice.savedAt = null;
  assert.deepEqual(filterProgressEntries([deleted, active], DEFAULT_PROGRESS_FILTERS), []);
  assert.deepEqual(buildProgressTimeline([deleted, active]), []);
});

test('conditions selection projects only comparable series into totals and the chart without changing the diary', () => {
  const farther = series(3, { conditions: { ...conditions, distanceMeters: 30 }, shots: [{ points: 0, code: 'M', point: null }] });
  const first = entry('mixed', '2026-11-10', [series(), farther]);
  const alias = structuredClone(conditions); alias.equipment!.id = 'other-kit'; alias.equipment!.bow.name = 'Renamed';
  const second = entry('alias', '2026-11-11', [series(2, { conditions: alias })]);
  const entries = [first, second];
  const before = structuredClone(entries);
  const filtered = filterProgressEntries(entries, { ...DEFAULT_PROGRESS_FILTERS, conditionKey: timelineConditionKey(first, first.practice.rounds[0].series[0]) });
  assert.equal(filtered.length, 2);
  assert.equal(filtered[0].practice.rounds[0].series.length, 1);
  assert.equal(filtered[0].practice.rounds[0].series[0].conditions.distanceMeters, 18);
  assert.equal(buildProgressTimeline(filtered).length, 1);
  assert.deepEqual(entries, before);
  assert.equal(filterProgressEntries(entries, { ...DEFAULT_PROGRESS_FILTERS, conditionKey: timelineConditionKey(first, farther) }).length, 1);
  const unknown = entry('unknown', '2026-11-10', [series(2, { conditions: { ...conditions, equipment: null } })]);
  const another = { ...unknown, id: 'another-unknown' };
  assert.deepEqual(filterProgressEntries([unknown, another], { ...DEFAULT_PROGRESS_FILTERS,
    conditionKey: timelineConditionKey(unknown, unknown.practice.rounds[0].series[0]) }).map(item => item.id), ['unknown']);
});
