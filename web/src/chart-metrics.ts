import { formatAverage } from './preferences.ts';
import { RANK_LABELS } from './sport-ranks.ts';
import type { RankExercise } from './sport-ranks.ts';

const ranks = [...RANK_LABELS].reverse();

export function chartLabel(metric: string, value: number, hundredths = false) {
  return metric === 'rank' ? ranks[Math.round(value) - 1] ?? '—' : formatAverage(value, hundredths);
}

// A line-chart axis should be large enough to put small fluctuations in
// perspective, but should not reserve space for measurements outside its view.
function niceStep(value: number): number {
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const ratio = value / magnitude;
  return (ratio <= 1 ? 1 : ratio <= 2 ? 2 : ratio <= 5 ? 5 : 10) * magnitude;
}
const tidy = (value: number) => Number(value.toPrecision(12));

export function chartScale(values: readonly number[], metric: string) {
  if (metric === 'rank') return { lower: 1, upper: ranks.length, ticks: [1, 3, 5, 7, 9] };
  const isShare = metric.endsWith('Share') || metric === 'stability';
  const floor = metric === 'progress' ? -100 : 0;
  const cap = metric === 'average' ? 10 : isShare ? 100 : metric === 'cg3' ? 105 : Infinity;
  const finite = values.filter(value => Number.isFinite(value) && value >= floor && value <= cap);
  const minimum = finite.reduce((min, value) => Math.min(min, value), finite[0] ?? 0);
  const maximum = finite.reduce((max, value) => Math.max(max, value), finite[0] ?? 0);
  const minimumSpan = metric === 'average' ? 1 : isShare || metric === 'cg3' || metric === 'progress' ? 10
    : Math.max(5, maximum * .1);
  if (!finite.length) return { lower: 0, upper: minimumSpan, ticks: [0, minimumSpan / 2, minimumSpan] };
  const range = maximum - minimum;
  const span = Math.max(minimumSpan, range * 1.2);
  let first = minimum - (span - range) / 2;
  let last = maximum + (span - range) / 2;
  if (first < floor) { last += floor - first; first = floor; }
  if (last > cap) { first = Math.max(floor, first - (last - cap)); last = cap; }
  const step = niceStep((last - first) / 4);
  const lower = tidy(Math.max(floor, Math.floor(first / step + 1e-10) * step));
  const upper = tidy(Math.min(cap, Math.ceil(last / step - 1e-10) * step));
  const ticks = [lower];
  for (let tick = Math.ceil((lower + step * .5) / step) * step; tick < upper - step * .5; tick += step) {
    ticks.push(tidy(tick));
  }
  ticks.push(upper);
  return { lower, upper, ticks };
}

/** A line linking two observations may cross the visible window even when one
 * observation lies offscreen; only the displayed part contributes to the axis. */
export function chartWindowSegment(first: { x: number; value: number }, last: { x: number; value: number }, start: number, end: number) {
  if (last.x <= first.x || last.x < start || first.x > end) return null;
  const left = Math.max(first.x, start), right = Math.min(last.x, end);
  const valueAt = (x: number) => first.value + (last.value - first.value) * (x - first.x) / (last.x - first.x);
  return { first: { x: left, value: valueAt(left) }, last: { x: right, value: valueAt(right) } };
}

export function rankAverageScale(values: readonly number[], exercise?: RankExercise) {
  const scale = chartScale(values, 'average');
  if (!exercise || !values.length) return { ...scale, thresholds: [] };
  const thresholds = exercise.thresholds.map(({ label, score }) => ({ label, average: score / exercise.arrows }));
  const visible = thresholds.filter(threshold => threshold.average >= scale.lower && threshold.average <= scale.upper);
  return { ...scale, thresholds: visible, ticks: visible.length ? visible.map(item => item.average) : scale.ticks };
}
