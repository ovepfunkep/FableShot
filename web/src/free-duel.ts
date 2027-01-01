import { advanceSeries, currentSeries, type Practice } from './practice.ts';
import { type Sparring } from './competition-practice.ts';

export type FreeDuel = { name: string; id?: string; format: 'sets' | 'total' };

// Make the first series and its ownership part of the same diary write.
export function startFreeDuel(practice: Practice, request: FreeDuel): Practice {
  const prior = practice.sparrings ?? [];
  if (prior.some((m) => m.active)) return practice;
  const next = advanceSeries(practice);
  const series = currentSeries(next)?.series;
  if (!series || practice.savedAt || series.shots.length || prior.some((m) => m.seriesIds.includes(series.id)))
    throw Error('Нет свободной серии. Перейди к следующей серии для нового матча.');
  const match: Sparring = {
    id: crypto.randomUUID(),
    kind: 'duel',
    entryId: 'local',
    seriesIds: [series.id],
    active: true,
    competitive: false,
    opponentId: request.id,
    opponent: request.name.trim().slice(0, 120),
    result: '',
    place: null,
    duel: { version: 1, format: request.format, ends: Array.from({ length: 5 }, () => ({})), attempts: [] },
  };
  return { ...next, sparrings: [...prior, match] };
}
