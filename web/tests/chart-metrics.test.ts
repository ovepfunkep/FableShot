import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chartScale, chartWindowSegment, rankAverageScale } from '../src/chart-metrics.ts';
import type { RankExercise } from '../src/sport-ranks.ts';

function check(values: number[], metric: string, min: number, max: number) {
  const scale = chartScale(values, metric);
  assert.ok(scale.lower >= min && scale.upper <= max && scale.upper > scale.lower);
  assert.ok(values.every(value => scale.lower <= value && scale.upper >= value));
  assert.ok(scale.ticks.length >= 2 && scale.ticks.length <= 6);
  assert.ok(scale.ticks.every((value, i) => value >= scale.lower && value <= scale.upper && (!i || value > scale.ticks[i - 1])));
  return scale;
}

test('line scales pad visible results, use rounded ticks and do not magnify tiny changes', () => {
  const normal = check([7.5, 9.1], 'average', 0, 10);
  assert.deepEqual(normal, { lower: 7, upper: 9.5, ticks: [7, 7.5, 8, 8.5, 9, 9.5] });
  const tiny = check([8.11, 8.12], 'average', 0, 10);
  assert.ok(tiny.upper - tiny.lower >= 1);
  assert.ok(tiny.upper - tiny.lower < 3);
  assert.deepEqual(chartScale([8.11, 8.11], 'average'), chartScale([8.11], 'average'));
  assert.deepEqual(chartScale([], 'average'), { lower: 0, upper: 1, ticks: [0, .5, 1] });
  assert.deepEqual(chartScale([NaN, Infinity], 'average'), chartScale([], 'average'));
});

test('scales respect valid physical endpoints, including percentages and signed progress', () => {
  assert.deepEqual(check([10, 10], 'average', 0, 10), { lower: 9, upper: 10, ticks: [9, 9.5, 10] });
  check([0, 0], 'average', 0, 10);
  check([0, 10], 'average', 0, 10);
  check([0, 100], 'goldShare', 0, 100);
  check([100], 'stability', 0, 100);
  check([105], 'cg3', 0, 105);
  check([-100, 440], 'progress', -100, Infinity);
  check([20.01, 20.02], 'rms', 0, Infinity);
});

test('clipped line segments contribute only the part that is actually displayed', () => {
  const first = { x: .5, value: 0 }, last = { x: 1.5, value: 8 };
  assert.equal(chartWindowSegment(first, last, 2, 4), null);
  assert.deepEqual(chartWindowSegment(first, last, 1, 2), {
    first: { x: 1, value: 4 }, last: { x: 1.5, value: 8 },
  });
  assert.deepEqual(chartWindowSegment(first, last, 0, 1), {
    first: { x: .5, value: 0 }, last: { x: 1, value: 4 },
  });
});

test('sport rank lines preserve exact threshold averages and their meaning', () => {
  const exercise: RankExercise = { id: 'fixture', bow: 'barebow', distance: 18, arrows: 60, category: 'male', sourceRow: 26,
    thresholds: [{ label: 'КМС', score: 534 }, { label: 'I', score: 502 }, { label: 'II', score: 450 }, { label: 'III', score: 392 }] };
  const axis = rankAverageScale([7.8, 8.6], exercise);
  assert.deepEqual(axis.thresholds, exercise.thresholds.map(item => ({ label: item.label, average: item.score / exercise.arrows }))
    .filter(item => item.average >= axis.lower && item.average <= axis.upper));
  assert.ok(axis.thresholds.some(item => item.label === 'I' && item.average === 502 / 60));
  assert.ok(axis.ticks.includes(502 / 60));
  assert.deepEqual(rankAverageScale([7.8, 8.6]).ticks, chartScale([7.8, 8.6], 'average').ticks);
});
