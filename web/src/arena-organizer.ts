import { qualification } from './arena.ts';
import type { Arena, Series } from './arena.ts';
import type { Match } from './arena-bracket.ts';
import type { Arrow, DuelCard, Pair } from './arena-scoring.ts';
import { scoreDuel } from './arena-scoring.ts';

export function roster(state: Pick<Arena, 'participants'>) {
  const names = new Map(state.participants.map((p, index) => [p.id, '№' + (index + 1) + ' · ' + p.name]));
  return (id: string) => names.get(id)!;
}

export function seedingPlan(state: Arena) {
  const active = state.participants.filter(p => !p.exit);
  if (state.config.mode === 'duels') {
    return { order: active.map(p => p.id), method: 'manual' as const, places: new Map<string, number>() };
  }
  const ranked = qualification(state).filter(row => row.place !== null);
  const places = new Map(ranked.map(row => [row.id, row.place!]));
  const tied = new Set(places.values()).size !== ranked.length;
  return { order: ranked.map(row => row.id), method: tied ? 'tie-decision' as const : 'qualification' as const, places };
}

export function seriesAt(state: Arena, participantId: string, round: number, series: number): Series {
  const { distanceMeters, targetProfileId, targetDiameterMm } = state.config.rounds[round - 1];
  const old = state.series.find(s => s.participantId === participantId && s.round === round && s.series === series);
  return { participantId, round, series, revision: (old?.revision ?? 0) + 1,
    conditions: { distanceMeters, targetProfileId, targetDiameterMm }, arrows: old?.arrows ?? [] };
}

export function firstOpenSeries(state: Arena, id: string) {
  const done = new Set(state.series.filter(s => s.participantId === id &&
    s.arrows.length === state.config.rounds[s.round - 1].arrowsPerSeries).map(s => s.round + '/' + s.series));
  for (const [i, plan] of state.config.rounds.entries()) {
    for (let n = 1; n <= plan.series; n++) {
      if (!done.has((i + 1) + '/' + n)) return seriesAt(state, id, i + 1, n);
    }
  }
  return seriesAt(state, id, 1, 1);
}

export function pairing(match: Match) {
  const [a, b] = match.players;
  if (!a || !b) throw new Error('Pending pairing');
  return { matchId: match.id, players: [a, b] as Pair<string> };
}

// Input order is left card then right card, one end at a time. Only the
// engine decides whether another end, an extra arrow or a ruling is due.
export function duelInput(state: Arena, card: DuelCard) {
  const score = scoreDuel(state.config.bow, state.config.duelConditions!, card);
  const last = card.ends.at(-1);
  const fresh = !last || last.every(shots => shots.length === 3);
  const end: Pair<readonly Arrow[]> = fresh ? [[], []] : last;
  const side = score.status === 'shoot-off' ? (card.shootOff?.[0] == null ? 0 : 1)
    : end[0].length === 3 ? 1 : 0;
  function add(arrow: Arrow): DuelCard {
    if (score.status === 'shoot-off') {
      return { ends: card.ends, shootOff: side === 0 ? [arrow, null] : [card.shootOff![0], arrow] };
    }
    if (score.status !== 'incomplete') throw new Error('No more arrows expected');
    const next: Pair<readonly Arrow[]> = side === 0 ? [[...end[0], arrow], end[1]] : [end[0], [...end[1], arrow]];
    return { ends: [...(fresh ? card.ends : card.ends.slice(0, -1)), next] };
  }
  return { score, side, number: card.ends.length + Number(fresh), add };
}

export function undoArrow(card: DuelCard): DuelCard {
  if (card.closest) return { ends: card.ends, shootOff: card.shootOff };
  if (card.shootOff) return card.shootOff[1] === null ? { ends: card.ends }
    : { ends: card.ends, shootOff: [card.shootOff[0], null] };
  const last = card.ends.at(-1);
  if (!last) return card;
  const [left, right] = last;
  const ends = card.ends.slice(0, -1);
  if (right.length) ends.push([left, right.slice(0, -1)]);
  else if (left.length > 1) ends.push([left.slice(0, -1), []]);
  return { ends };
}
