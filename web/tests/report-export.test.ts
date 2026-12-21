import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendShot, advanceSeries, emptyPractice, startRound, completePractice } from '../src/practice.ts';
import { reportArrowCount, reportCsv, reportCsvCell, reportSnapshot, REPORT_CSV_COLUMNS } from '../src/report-export.ts';
import { posterCards, posterTablePages } from '../src/report-poster.ts';
import { defaultComposition, exportSectionOptions, readReportComposition } from '../src/report-composition.ts';
import { trainingRankPace } from '../src/exercise-rank.ts';

const hit = { code: '9', points: 9, point: { x: .15, y: -.03 } };
function fixture() {
  let practice = appendShot(emptyPractice(), structuredClone(hit));
  practice = appendShot(practice, { points: 0, code: 'M', point: null });
  practice = advanceSeries(practice);
  practice = appendShot(practice, structuredClone(hit));
  practice = startRound(practice);
  practice = appendShot(practice, structuredClone(hit));
  return { id: 'exports', startedAt: '2026-11-11T10:00:00Z', practice: completePractice(practice, '2026-11-11T11:00:00Z') };
}

test('CSV quotes spreadsheet formulas safely while preserving numeric values and embedded quotes', () => {
  assert.equal(reportCsvCell('=SUM(A1)'), '"\'=SUM(A1)"');
  assert.equal(reportCsvCell(' -5'), '"\' -5"');
  assert.equal(reportCsvCell(-.3), '"-0.3"');
  assert.equal(reportCsvCell('a;"b"'), '"a;""b"""');
  assert.equal(reportCsvCell(null), '""');
});

test('CSV includes misses, physical numbers, original conditions and Y-up coordinates without editing the entry', () => {
  const entry = fixture();
  entry.practice.rounds[0].series[0].shots[0].physicalArrowNumber = 7;
  const before = JSON.stringify(entry);
  const csv = new TextDecoder('utf-8', { ignoreBOM: true }).decode(reportCsv(entry));
  assert.ok(csv.startsWith('\uFEFF"format";'));
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 5);
  const parse = (line: string) => line.match(/"(?:[^"]|"")*"/g)!.map(cell => cell.slice(1, -1).replaceAll('""', '"'));
  const row = Object.fromEntries(REPORT_CSV_COLUMNS.map((column, i) => [column, parse(lines[1])[i]]));
  assert.equal(row.x, '0.15');
  assert.equal(row.y, '0.03');
  assert.equal(row.physical_arrow_number, '7');
  assert.equal(row.round_number, '1');
  const miss = Object.fromEntries(REPORT_CSV_COLUMNS.map((column, i) => [column, parse(lines[2])[i]]));
  assert.equal(miss.points, '0'); assert.equal(miss.zone, 'M'); assert.equal(miss.y, '');
  assert.equal(JSON.stringify(entry), before);
});

test('poster uses entered maxima and every shot exactly once across round-card pages', () => {
  const entry = fixture();
  const snapshot = reportSnapshot(entry, null, true);
  assert.equal(snapshot.result.points, 27);
  assert.equal(snapshot.result.maximum, 40);
  assert.equal(snapshot.average, '6,75');
  const { cards, columns } = posterCards(snapshot);
  assert.equal(columns, 2);
  assert.equal(cards.length, 2);
  assert.deepEqual(cards.map(card => card.round.number), [1, 2]);
  assert.equal(cards.flatMap(card => card.rows).flatMap(row => row.codes).length, 4);
  assert.equal(snapshot.analysis[0].distribution[0], 1);
  const long = fixture();
  long.practice.rounds[0].series[0].shots = Array.from({ length: 200 }, () => structuredClone(hit));
  const split = posterCards(reportSnapshot(long, null, false));
  assert.equal(split.columns, 1);
  assert.equal(split.cards.flatMap(card => card.rows).flatMap(row => row.codes).length, 202);
  assert.ok(split.cards.some(card => card.rows.some(row => row.continuation)));
});

test('exports retain the training average and the confirmed exercise as separate results', () => {
  const entry = fixture();
  const conditions = { ...entry.practice.rounds[0].series[0].conditions, equipment: {
    id: 'barebow', name: 'Комплект', bow: { name: 'Лук', category: 'barebow' as const }, arrows: { name: '', diameterMm: null },
  } };
  entry.practice.roundRule = { unit: 'arrows', limit: 30 };
  entry.practice.rounds = [9, 9, 7].map((points, round) => ({ id: round * 100 + 1,
    series: Array.from({ length: 10 }, (_, i) => ({ id: round * 100 + i + 2, conditions, plannedCount: 3,
      shots: Array.from({ length: 3 }, () => ({ points, code: String(points), point: null })) })),
  }));
  entry.practice.rounds.push({ id: 301, series: [{ id: 302, conditions: structuredClone(conditions), plannedCount: 3,
    shots: [{ points: 0, code: 'M', point: null }, { points: 10, code: '10', point: null, imported: true }] }] });
  const before = JSON.stringify(entry);
  const snapshot = reportSnapshot(entry, 'male', true);
  assert.equal(snapshot.trainingPaceLabel, 'I');
  assert.deepEqual(snapshot.trainingPace, trainingRankPace(entry.practice, 'male'));
  assert.equal(snapshot.trainingPace.evaluation?.average, snapshot.result.average);
  assert.equal(snapshot.result.points, 760);
  assert.equal(snapshot.average, '8,26');
  assert.equal(snapshot.confirmedExercise?.evaluation.result?.label, 'МС');
  assert.equal(snapshot.confirmedExerciseInterval?.points, 540);
  assert.equal(snapshot.confirmedExerciseCoverage?.label, '60 стрел · раунды 1 и 2');
  assert.equal(JSON.stringify(entry), before);

  entry.practice.rounds[3].series[0].conditions.distanceMeters = 20;
  const mixed = reportSnapshot(entry, 'male', true);
  assert.equal(mixed.trainingPaceLabel, null);
  assert.equal(mixed.confirmedExercise?.evaluation.points, 540);
  for (const format of ['pdf', 'png'] as const) {
    assert.equal(exportSectionOptions(mixed, format, ['norms'])[0].available, true);
  }
});

test('four ten-series rounds fit on a compact page and overflow keeps the same order', () => {
  const entry = fixture();
  const initialRound = entry.practice.rounds[0];
  const initialSeries = initialRound.series[0];
  entry.practice.rounds = Array.from({ length: 4 }, (_, round) => ({
    ...initialRound, id: round + 1,
    series: Array.from({ length: 10 }, (_, index) => ({
      ...initialSeries, id: round * 10 + index + 1, shots: [hit, hit, hit],
    })),
  }));
  const { cards, columns } = posterCards(reportSnapshot(entry, null, false));
  const first = posterTablePages(cards, columns, 410);
  assert.equal(first.length, 1);
  assert.deepEqual(first[0].map(row => row.cards.map(card => card.round.number)), [[1, 2], [3, 4]]);
  assert.equal(first[0].flatMap(row => row.cards).flatMap(card => card.rows).flatMap(row => row.codes).length, 120);
  const overflow = posterTablePages(cards, columns, 610);
  assert.deepEqual(overflow.map(page => page.flatMap(row => row.cards.map(card => card.round.number))), [[1, 2], [3, 4]]);
  assert.deepEqual(cards[0].rows.slice(-2).map(row => row.total), ['243', '270']);
});


test('PNG and PDF offer the same advanced sections while retaining compact PNG defaults', () => {
  const entry = fixture();
  entry.practice.savedAt = entry.practice.startedAt;
  const snapshot = reportSnapshot(entry, null, false);
  const order = ['result', 'series', 'hit_map', 'distribution', 'mean_trend', 'general_score'] as const;
  const png = exportSectionOptions(snapshot, 'png', order);
  const pdf = exportSectionOptions(snapshot, 'pdf', order);
  assert.deepEqual(png, pdf);
  assert.equal(png.find(option => option.id === 'hit_map')?.available, true);
  const composition = { sections: ['hit_map', 'mean_trend', 'hit_map', 'unknown'], showShots: false };
  assert.deepEqual(readReportComposition(composition, 'png'), { sections: ['hit_map', 'mean_trend'], showShots: false });
  const selected = defaultComposition(snapshot, 'png', order).sections;
  assert.ok(selected.includes('result') && selected.includes('series'));
  assert.ok(!selected.includes('hit_map') && !selected.includes('distribution') && !selected.includes('mean_trend'));
  assert.ok(defaultComposition(snapshot, 'pdf', order).sections.includes('hit_map'));
  assert.ok(selected.includes('best_series'));
  assert.ok(defaultComposition(snapshot, 'pdf', order).sections.includes('best_series'));
  assert.equal(png.find(option => option.id === 'best_series')?.label, 'Лучшая серия');
});

test('report volume uses Russian singular, plural and teens', () => {
  assert.deepEqual([1, 3, 10, 11, 14, 21, 22, 111].map(reportArrowCount),
    ['1 стрела', '3 стрелы', '10 стрел', '11 стрел', '14 стрел', '21 стрела', '22 стрелы', '111 стрел']);
});
