import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blendPracticeRange, practicePeriods, practiceRange, practiceScale } from '../src/practice-timeline.ts';

test('practice axis uses the point scale and stays in bounds for identical averages', () => {
  for (const mean of [0, 7.333, 10]) {
    const { ticks, y } = practiceScale(practiceRange([mean, mean], false), false);
    assert.equal(ticks.length, 3);
    assert.ok(ticks[0].value <= 10 && ticks[2].value >= 0);
    assert.ok(ticks[0].y < ticks[1].y && ticks[1].y < ticks[2].y);
    for (const tick of ticks) assert.equal(tick.y, y(tick.value));
    assert.ok(y(mean) >= 12 && y(mean) <= 108);
  }
  assert.deepEqual(practiceScale(practiceRange([7, 9], true), true).ticks, []);
});

test('the same average has the same height regardless of training volume', () => {
  for (const detail of [true, false]) {
    const { y } = practiceScale(practiceRange([9, 8, 9], detail), detail);
    assert.equal(y(270 / 30), y(540 / 60));
    assert.ok(y(270 / 30) < y(480 / 60));
  }
});

test('history labels follow the represented periods, including sparse and repeated dates', () => {
  const dates = [1, 1, 5, 9, 14].map(day => new Date(2026, 0, day));
  assert.deepEqual(practicePeriods(dates).map(p => p.label), ['1–5 янв', '9–14 янв']);
  const years = [2022, 2022, 2024, 2026].map(year => new Date(year, 1, 1));
  assert.deepEqual(practicePeriods(years).map(p => p.label), ['2022', '2024', '2026']);
  const months = Array.from({ length: 10 }, (_, i) => new Date(2025, 9 + i, 1));
  const labels = practicePeriods(months);
  assert.equal(labels[0].label, 'окт 25');
  assert.equal(labels.at(-1)?.label, 'июль 26');
  assert.ok(labels.every(({ position }, i) => !i || position - labels[i - 1].position >= .22));
});

test('automatic rescaling moves shared results evenly in screen space, including on reversal', () => {
  const close = practiceRange([6.7, 7], true);
  const wide = practiceRange([6.7, 7, 10], true);
  const y = (range: typeof wide) => practiceScale(range, true).y(7);
  const middle = blendPracticeRange(close, wide, .5);
  assert.ok(Math.abs(y(middle) - (y(close) + y(wide)) / 2) < 1e-8);
  assert.equal(y(blendPracticeRange(middle, close, 0)), y(middle));
  assert.deepEqual(blendPracticeRange(middle, close, 1), close);
});
