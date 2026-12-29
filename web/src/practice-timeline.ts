export type PracticeRange = { low: number; span: number };

export function practiceRange(values: number[], detail: boolean): PracticeRange {
  const min = Math.min(...values);
  const max = Math.max(...values);
  // Keep the detail view's breathing room for labels. Axis ticks use the same
  // mapping as the points, including when every visible average is identical.
  const center = (min + max) / 2;
  const span = Math.max(.2, max - min);
  let low = center - span / 2;
  if (!detail) low = Math.max(0, Math.min(low, 10 - span));
  return { low, span };
}

// Interpolate pixels per point, so a tenfold change of range still moves the
// existing points evenly instead of doing most of the work in one frame.
export function blendPracticeRange(from: PracticeRange, to: PracticeRange, progress: number): PracticeRange {
  if (progress >= 1) return to;
  const weight = progress * from.span / ((1 - progress) * to.span + progress * from.span);
  return { low: from.low + (to.low - from.low) * weight, span: from.span + (to.span - from.span) * weight };
}

export function practiceScale({ low, span }: PracticeRange, detail: boolean) {
  const top = detail ? 27 : 12;
  const height = detail ? 80 : 96;
  const y = (value: number) => top + height * Math.min(1, Math.max(0, 1 - (value - low) / span));
  const ticks = detail ? [] : [low + span, low + span / 2, low]
    .map(value => Math.round(value * 100) / 100)
    .map(value => ({ value, y: y(value) }));
  return { y, ticks };
}

const month = new Intl.DateTimeFormat('ru-RU', { month: 'short' });
const day = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });

// The horizontal axis counts sessions, not elapsed days. Center each caption
// over its actual sessions and skip crowded periods without losing any points.
export function practicePeriods(dates: readonly Date[]) {
  if (!dates.length) return [];
  const first = dates[0];
  const last = dates[dates.length - 1];
  const months = (last.getFullYear() - first.getFullYear()) * 12 + last.getMonth() - first.getMonth();
  const groups = new Map<string, { first: number; last: number }>();
  dates.forEach((date, index) => {
    const key = months >= 12 ? String(date.getFullYear()) : months > 0
      ? month.format(date).replace(/\.$/u, '') + (first.getFullYear() === last.getFullYear() ? '' : ' ' + String(date.getFullYear()).slice(-2))
      : String(Math.floor((date.getDate() - 1) / 7));
    const group = groups.get(key);
    if (group) group.last = index;
    else groups.set(key, { first: index, last: index });
  });
  const labels: { label: string; position: number }[] = [];
  for (const [key, range] of groups) {
    const position = Math.min(.88, Math.max(.12, (range.first + range.last + 1) / (2 * dates.length)));
    const from = dates[range.first];
    const to = dates[range.last];
    const label = months ? key : from.getDate() === to.getDate()
      ? day.format(from).replace(/\.$/u, '') : `${from.getDate()}–${day.format(to).replace(/\.$/u, '')}`;
    const previous = labels.at(-1);
    if (previous && position - previous.position < .22) {
      if (range.last !== dates.length - 1) continue;
      labels.pop();
    }
    labels.push({ position, label });
  }
  return labels;
}
