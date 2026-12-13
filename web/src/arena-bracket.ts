import { check } from './arena-scoring.ts';
import type { DuelCard, DuelScore, Pair } from './arena-scoring.ts';

export type Exit = 'DNS' | 'DNF' | 'withdrawn';
export type MatchRecord = {
  readonly matchId: string;
  readonly version: number;
  readonly players: Pair<string>;
  readonly card: DuelCard;
  readonly score: DuelScore;
  readonly walkover?: { readonly loser: string; readonly status: Exit; readonly reason: string };
};

export type Match = {
  id: string;
  stage: 'elimination' | 'final' | 'bronze';
  field: number;
  sources: Pair<string> | null;
  players: Pair<string | null>;
  status: 'bye' | 'pending' | 'ready' | 'in-progress' | 'complete' | 'walkover';
  winner: string | null;
  loser: string | null;
  record?: MatchRecord;
};

export function seedSlots(seeds: readonly string[]): (string | null)[] {
  check(Array.isArray(seeds) && new Set(seeds).size === seeds.length, 'Duplicate seeds');
  for (const id of seeds) check(typeof id === 'string' && id.trim(), 'Invalid seed');
  if (seeds.length < 2) return [...seeds];
  let order = [1, 2];
  while (order.length < seeds.length) {
    const mirror = order.length * 2 + 1;
    order = order.flatMap(seed => [seed, mirror - seed]);
  }
  return order.map(seed => seeds[seed - 1] ?? null);
}

// Project from scratch in dependency order. A null feeder here means "awaiting
// result". Only nulls from the original seed list are vacant slots.
export function buildBracket(seeds: readonly string[], bronze = false, records: readonly MatchRecord[] = []) {
  const slots = seedSlots(seeds);
  const matches: Match[] = [];
  const byId = new Map(records.map(record => [record.matchId, record]));
  check(byId.size === records.length, 'Duplicate match');
  function add(id: string, field: number, players: Pair<string | null>, sources: Pair<string> | null) {
    const [a, b] = players;
    const match: Match = { id, field, players, sources, winner: null, loser: null,
      stage: id === 'bronze' ? 'bronze' : field === 2 ? 'final' : 'elimination',
      status: a && b ? 'ready' : 'pending' };
    const record = byId.get(id);
    if (record) {
      byId.delete(id);
      check(a && b && record.players[0] === a && record.players[1] === b, 'Stale match pairing');
      match.record = record;
      if (record.walkover) {
        check(players.includes(record.walkover.loser) && record.score.winner === null, 'Invalid walkover');
        match.status = 'walkover';
        match.loser = record.walkover.loser;
        match.winner = match.loser === a ? b : a;
      } else if (record.score.winner !== null) {
        check(record.score.status === 'complete' && (record.score.winner === 0 || record.score.winner === 1),
          'Invalid match result');
        match.status = 'complete';
        match.winner = record.players[record.score.winner];
        match.loser = match.winner === a ? b : a;
      } else match.status = 'in-progress';
    } else if (!sources && (a === null) !== (b === null)) {
      match.status = 'bye';
      match.winner = a ?? b;
    }
    matches.push(match);
    return match;
  }

  let previous: Match[] = [];
  for (let field = slots.length; field >= 2; field /= 2) {
    const round: Match[] = [];
    for (let i = 0; i < field; i += 2) {
      const left = previous[i], right = previous[i + 1];
      const id = 'R' + field + '-' + (1 + i / 2);
      round.push(left ? add(id, field, [left.winner, right.winner], [left.id, right.id])
        : add(id, field, [slots[i], slots[i + 1]], null));
      if (field === 2 && bronze && seeds.length >= 4) {
        add('bronze', 2, [left.loser, right.loser], [left.id, right.id]);
      }
    }
    previous = round;
  }
  check(!byId.size, 'Unknown match');
  return { slots, matches };
}

export function downstream(matches: readonly Match[], matchId: string) {
  const affected = new Set([matchId]);
  for (const match of matches) {
    if (match.sources?.some(source => affected.has(source))) affected.add(match.id);
  }
  affected.delete(matchId);
  return [...affected];
}

// Competition ranking by round of exit. No cross-match arrow comparisons.
export function duelPlaces(matches: readonly Match[]) {
  check(matches.length && matches.every(match => match.winner), 'Unfinished bracket');
  const hasBronze = matches.some(match => match.stage === 'bronze');
  const places: { id: string; place: number }[] = [];
  for (const match of matches) {
    if (!match.loser) continue;
    if (match.stage === 'final' || match.stage === 'bronze') {
      const place = match.stage === 'final' ? 1 : 3;
      places.push({ id: match.winner!, place }, { id: match.loser, place: place + 1 });
    } else if (match.field !== 4 || !hasBronze) {
      places.push({ id: match.loser, place: match.field / 2 + 1 });
    }
  }
  return places.sort((a, b) => a.place - b.place);
}
