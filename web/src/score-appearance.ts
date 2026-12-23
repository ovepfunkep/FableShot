import { zoneColor } from './target.ts';
import type { Shot } from './target.ts';

export const scoreColor = (score: number) => score === 10 ? 'var(--score-ten, #ffe15d)' : zoneColor(score);

export function scoreOutline(shots: readonly Shot[], enabled: boolean): string | undefined {
  if (!enabled || !shots.length) return undefined;
  const counts = Array<number>(11).fill(0);
  for (const shot of shots) {
    if (Number.isInteger(shot.points) && shot.points >= 0 && shot.points <= 10) counts[shot.points]++;
  }
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (!total) return undefined;
  let position = 0;
  const stops = counts.flatMap((count, score) => {
    if (!count) return [];
    const start = position;
    position += count;
    const color = score === 9 ? 'var(--score-outline-nine)' : score === 10 ? 'var(--score-outline-ten)' :
      score > 0 && score <= 2 ? `var(--score-outline-white, ${scoreColor(score)})` :
      score >= 5 && score <= 6 ? `var(--score-outline-blue, ${scoreColor(score)})` :
      score >= 7 && score <= 8 ? `var(--score-outline-red, ${scoreColor(score)})` : scoreColor(score);
    return [`${color} ${start / total * 100}% ${position / total * 100}%`];
  });
  return `conic-gradient(${stops.join(', ')})`;
}

// Separate visual bands, in score order. Nine and ten share a color but ten glows.
export function historyOutlineSegments(shots: readonly Shot[], enabled: boolean) {
  if (!enabled) return [];
  const bands = [0, 1, 3, 5, 7, 9, 10];
  const counts = bands.map(() => 0);
  for (const { points } of shots) {
    if (!Number.isInteger(points) || points < 0 || points > 10) continue;
    const band = points === 10 ? 6 : points === 9 ? 5 : points === 0 ? 0 : Math.ceil(points / 2);
    counts[band]++;
  }
  const total = counts.reduce((sum, count) => sum + count, 0);
  return bands.flatMap((score, i) => counts[i] ? [{ score, share: counts[i] / total,
    color: score >= 9 ? 'var(--history-outline-yellow)' : score === 1 ? `var(--score-outline-white, ${scoreColor(score)})` :
      score === 5 ? `var(--score-outline-blue, ${scoreColor(score)})` : score === 7 ? `var(--score-outline-red, ${scoreColor(score)})` : scoreColor(score) }] : []);
}
