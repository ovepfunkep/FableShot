import { check, checkConditions, sameConditions, scoreSeries } from './arena-scoring.ts';
import type { ArenaBow, ArenaConditions, Arrow } from './arena-scoring.ts';
import type { Exit } from './arena-bracket.ts';

export type QualificationRound = ArenaConditions & {
  readonly series: number;
  readonly arrowsPerSeries: number;
};
export type Category = {
  readonly arenaId: string;
  readonly categoryId: string;
  readonly organizerId: string;
  readonly bow: ArenaBow;
  readonly gender?: 'male' | 'female' | 'open';
  readonly mode: 'qualification' | 'combined' | 'duels';
  readonly rounds: readonly QualificationRound[];
  readonly duelConditions?: ArenaConditions;
  readonly bronze?: boolean;
};

export type Entrant = {
  readonly id: string;
  readonly name: string;
  readonly entryId?: string;
};
export type Participant = Entrant & {
  readonly exit?: Exit;
  readonly confirmedAtVersion?: number;
};

export type Series = {
  readonly participantId: string;
  readonly round: number;
  readonly series: number;
  readonly revision: number;
  readonly conditions: ArenaConditions;
  readonly arrows: readonly Arrow[];
};

export function nonblank(value: string) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function checkCategory(config: Category) {
  check(nonblank(config.arenaId) && nonblank(config.categoryId) && nonblank(config.organizerId) &&
    ['recurve', 'barebow', 'compound'].includes(config.bow) &&
    (config.gender === undefined || ['open', 'male', 'female'].includes(config.gender)) &&
    ['qualification', 'combined', 'duels'].includes(config.mode), 'Invalid category');
  check(Array.isArray(config.rounds) && (config.rounds.length === 0) === (config.mode === 'duels'),
    'Invalid qualification plan');
  let arrows = 0;
  for (const round of config.rounds) {
    checkConditions(round);
    arrows += round.series * round.arrowsPerSeries;
    check(Number.isSafeInteger(round.series) && round.series > 0 &&
      Number.isSafeInteger(round.arrowsPerSeries) && round.arrowsPerSeries > 0 &&
      Number.isSafeInteger(arrows * 10), 'Invalid qualification size');
  }
  check(config.bronze === undefined || typeof config.bronze === 'boolean', 'Invalid bronze option');
  if (config.mode === 'qualification') {
    check(config.duelConditions === undefined && !config.bronze, 'Unexpected duel configuration');
  } else {
    check(config.duelConditions, 'Missing duel conditions');
    checkConditions(config.duelConditions);
  }
}

export function checkSeries(config: Category, item: Series) {
  const round = config.rounds[item.round - 1];
  check(Number.isSafeInteger(item.round) && round && Number.isSafeInteger(item.series) && item.series > 0 &&
    item.series <= round.series && Number.isSafeInteger(item.revision) && item.revision > 0, 'Invalid series address or revision');
  check(sameConditions(round, item.conditions), 'Incompatible conditions');
  return scoreSeries(round, item.arrows, round.arrowsPerSeries);
}

type QualificationSource = {
  readonly config: Category;
  readonly participants: readonly Participant[];
  readonly series: readonly Series[];
};

export type QualificationRow = {
  readonly id: string;
  readonly total: number;
  readonly tens: number;
  readonly nines: number;
  readonly count: number;
  readonly roundTotals: readonly number[];
  readonly status: 'incomplete' | 'unconfirmed' | 'confirmed' | Exit;
  readonly place: number | null;
};

function compare(a: QualificationRow, b: QualificationRow) {
  return b.total - a.total || b.tens - a.tens || b.nines - a.nines;
}

export function qualification({ config, participants, series }: QualificationSource): QualificationRow[] {
  if (config.mode === 'duels') return [];
  const planned = config.rounds.reduce((sum, round) => sum + round.series * round.arrowsPerSeries, 0);
  const cards = new Map<string, Series[]>();
  for (const end of series) {
    const card = cards.get(end.participantId);
    if (card) card.push(end);
    else cards.set(end.participantId, [end]);
  }
  const rows = participants.map((person): QualificationRow => {
    const roundTotals = config.rounds.map(() => 0);
    let total = 0, tens = 0, nines = 0, count = 0;
    for (const end of cards.get(person.id) ?? []) {
      const score = checkSeries(config, end);
      roundTotals[end.round - 1] += score.total;
      total += score.total;
      tens += score.tens;
      nines += score.nines;
      count += score.count;
    }
    const status = person.exit ?? (count < planned ? 'incomplete' : person.confirmedAtVersion ? 'confirmed' : 'unconfirmed');
    return { id: person.id, total, tens, nines, count, roundTotals, status, place: null };
  });
  const ranked = rows.filter(row => row.status === 'confirmed').sort(compare);
  let place = 0;
  return [...ranked.map((row, i) => {
    if (!i || compare(row, ranked[i - 1])) place = i + 1;
    return { ...row, place };
  }), ...rows.filter(row => row.status !== 'confirmed')];
}

export type Seeding =
  | { readonly method: 'qualification' }
  | { readonly method: 'tie-decision' | 'manual' | 'draw'; readonly order: readonly string[]; readonly reason: string };

export function seedOrder(source: QualificationSource, decision: Seeding) {
  const { config, participants } = source;
  const active = participants.filter(person => !person.exit);
  check(active.length >= 2, 'Need at least two active entrants');
  const rows = qualification(source).filter(row => row.place !== null);
  if (config.mode === 'duels') {
    check(decision.method === 'manual' || decision.method === 'draw', 'Explicit draw or manual order required');
  } else {
    check(config.mode === 'combined' && rows.length === active.length, 'Unconfirmed qualification');
    const tied = rows.some((row, i) => row.place !== i + 1);
    check(decision.method === (tied ? 'tie-decision' : 'qualification'), 'Wrong seeding method for qualification ties');
    if (decision.method === 'qualification') return rows.map(row => row.id);
  }
  const { order, reason } = decision;
  check(nonblank(reason) && Array.isArray(order) && order.length === active.length &&
    new Set(order).size === active.length && active.every(person => order.includes(person.id)), 'Invalid seeding decision');
  const places = new Map(rows.map(row => [row.id, row.place]));
  check(rows.every((row, i) => places.get(order[i]) === row.place), 'Decision may only break exact ties');
  return [...order];
}
