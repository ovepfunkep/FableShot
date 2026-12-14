import { check, scoreDuel } from './arena-scoring.ts';
import type { DuelCard, Pair } from './arena-scoring.ts';
import { buildBracket, downstream, duelPlaces } from './arena-bracket.ts';
import type { Exit, Match, MatchRecord } from './arena-bracket.ts';
import { checkCategory, checkSeries, nonblank, qualification, seedOrder } from './arena-qualification.ts';
import type { Category, Entrant, Participant, QualificationRow, Seeding, Series } from './arena-qualification.ts';

export { qualification, buildBracket, downstream };
export type { Category, Entrant, Seeding, Series };

export const ARENA_CAPABILITY = 'arenaV1';
export type Phase = 'registration' | 'qualification' | 'seeded' | 'matches' | 'finalized';

type Correction = { readonly reason: string };
type MatchAddress = { readonly matchId: string; readonly players: Pair<string> };

export type OrganizerAction =
  | { type: 'register'; entrant: Entrant }
  | { type: 'open-qualification' }
  | { type: 'exit'; participantId: string; status: Exit; reason: string }
  | { type: 'confirm'; participantId: string }
  | { type: 'correct-series'; item: Series; impact?: 'reopen-qualification' | 'retain-seeds' } & Correction
  | { type: 'seed'; decision: Seeding }
  | { type: 'start-matches' }
  | { type: 'score'; card: DuelCard } & MatchAddress
  | { type: 'correct-match'; card: DuelCard; invalidate?: true } & MatchAddress & Correction
  | { type: 'walkover'; loser: string; status: Exit; reason: string } & MatchAddress
  | { type: 'finalize' };

export type ArenaEvent = {
  readonly arenaId: string;
  readonly categoryId: string;
  readonly eventId: string;
  readonly actorId: string;
} & (
  | { readonly type: 'series'; readonly item: Series }
  | (OrganizerAction & { readonly expectedVersion: number })
);

export type AuditEntry = {
  readonly version: number;
  readonly event: ArenaEvent;
  readonly invalidated: readonly string[];
};

export type ArenaResult = {
  readonly version: number;
  readonly config: Category;
  readonly participants: readonly Participant[];
  readonly series: readonly Series[];
  readonly seeds: readonly string[];
  readonly qualification: readonly QualificationRow[];
  readonly matches: readonly Readonly<Match>[];
  readonly places: readonly { readonly id: string; readonly place: number }[];
};

export type Arena = {
  readonly config: Category;
  readonly phase: Phase;
  readonly version: number;
  readonly participants: readonly Participant[];
  readonly series: readonly Series[];
  readonly seeds: readonly string[];
  readonly records: readonly MatchRecord[];
  readonly audit: readonly AuditEntry[];
  readonly result?: ArenaResult;
};

export function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

// Logical equality of decoded JSON. Object key order can change on reconnect.
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) &&
    same(Reflect.get(a, key), Reflect.get(b, key)));
}

export function createArena(config: Category): Arena {
  checkCategory(config);
  return freeze<Arena>({ config: structuredClone(config), version: 0, phase: 'registration',
    participants: [], series: [], seeds: [], records: [], audit: [] });
}

export function bracket(state: Arena) {
  return buildBracket(state.seeds, state.config.bronze, state.records);
}

function participant(state: Arena, id: string) {
  const person = state.participants.find(p => p.id === id);
  check(person && !person.exit, 'Unknown or inactive entrant');
  return person;
}

function update(state: Arena, person: Participant) {
  return state.participants.map(p => p.id === person.id ? person : p);
}

function checkExit(status: Exit, reason: string) {
  check(['DNS', 'DNF', 'withdrawn'].includes(status) && nonblank(reason), 'Invalid exit');
}

type Change = Partial<Pick<Arena, 'phase' | 'series' | 'participants' | 'records' | 'seeds' | 'result'>>;

function changeSeries(state: Arena, event: Extract<ArenaEvent, { type: 'series' | 'correct-series' }>): Change | null {
  const { item } = event;
  const person = participant(state, item.participantId);
  check(event.actorId === state.config.organizerId || event.actorId === person.entryId, 'Cannot submit for another entrant');
  const score = checkSeries(state.config, item);
  const old = state.series.find(s => s.participantId === person.id && s.round === item.round && s.series === item.series);
  if (old && old.revision >= item.revision) {
    check(old.revision !== item.revision || same(old, item), 'Conflicting series revision');
    return null;
  }

  const series = [...state.series.filter(s => s !== old), item];
  if (event.type === 'series') {
    check(state.phase === 'qualification' && !person.confirmedAtVersion, 'Series locked');
    return { series };
  }

  check(person.confirmedAtVersion && old && score.complete && nonblank(event.reason), 'Invalid confirmed correction');
  const participants = update(state, { ...person, confirmedAtVersion: state.version + 1 });
  if (state.phase === 'seeded') {
    check(event.impact === 'reopen-qualification', 'Explicitly reopen qualification to discard seeds');
    return { series, participants, phase: 'qualification', seeds: [] };
  }
  if (state.phase === 'matches') {
    check(event.impact === 'retain-seeds', 'Started bracket locked. Explicitly retain original seeds');
  } else check(event.impact === undefined, 'Unexpected bracket decision');
  return { series, participants };
}

function changeMatch(state: Arena, event: Extract<ArenaEvent, MatchAddress>, invalidated: string[]): Change {
  check(state.phase === 'matches', 'Matches are closed');
  const { matches } = bracket(state);
  const match = matches.find(m => m.id === event.matchId);
  check(match && match.players[0] && match.players[1] && same(event.players, match.players), 'Match not ready or pairing changed');
  const old = match.record;
  const card = event.type === 'walkover' ? old?.card ?? { ends: [] } : event.card;
  const score = scoreDuel(state.config.bow, state.config.duelConditions!, card);
  const record: MatchRecord = { matchId: match.id, players: event.players, version: state.version + 1, card, score };
  if (event.type === 'correct-match') {
    check(old && nonblank(event.reason), 'Correction needs an existing match and reason');
    const affected = downstream(matches, match.id);
    check(!affected.length || event.invalidate === true, 'Explicitly invalidate downstream matches');
    invalidated.push(...affected);
  } else {
    check(!match.winner, 'Confirmed match locked');
  }
  const records = state.records.filter(r => r !== old && !invalidated.includes(r.matchId));
  // Only surviving walkovers can constrain this pairing (e.g. a bronze match).
  const absent = records.filter(r => r.walkover && match.players.includes(r.walkover.loser));
  if (event.type === 'walkover') {
    checkExit(event.status, event.reason);
    check(match.players.includes(event.loser) && absent.every(r => r.walkover!.loser === event.loser), 'Invalid walkover');
    return { records: [...records, { ...record, walkover: { loser: event.loser, status: event.status, reason: event.reason } }] };
  }
  check(!absent.length, 'Withdrawn entrant cannot shoot');
  return { records: [...records, record] };
}

function finish(state: Arena): Change {
  const rows = qualification(state);
  const { config, participants, series, seeds } = state;
  const snapshot = { version: state.version + 1, config, participants, series, seeds, qualification: rows };
  if (state.config.mode === 'qualification') {
    check(state.phase === 'qualification' && rows.every(r => r.status !== 'incomplete' && r.status !== 'unconfirmed'),
      'Unfinished qualification');
    const places = rows.flatMap(r => r.place === null ? [] : [{ id: r.id, place: r.place }]);
    check(places.length, 'No confirmed result');
    return { phase: 'finalized', result: { ...snapshot, matches: [], places } };
  }
  check(state.phase === 'matches', 'No active bracket');
  const { matches } = bracket(state);
  return { phase: 'finalized', result: { ...snapshot, matches, places: duelPlaces(matches) } };
}

function transition(state: Arena, event: ArenaEvent, invalidated: string[]): Change | null {
  switch (event.type) {
    case 'register': {
      const { id, name, entryId } = event.entrant;
      check(state.phase === 'registration' && nonblank(id) && nonblank(name) &&
        (entryId === undefined || nonblank(entryId) && entryId !== state.config.organizerId) &&
        !state.participants.some(p => p.id === id || entryId !== undefined && p.entryId === entryId), 'Invalid or duplicate entrant');
      const entrant = entryId === undefined ? { id, name } : { id, name, entryId };
      return { participants: [...state.participants, entrant] };
    }
    case 'open-qualification':
      check(state.phase === 'registration' && state.config.mode !== 'duels', 'Cannot open qualification');
      return { phase: 'qualification' };
    case 'exit': {
      check(state.phase === 'registration' || state.phase === 'qualification', 'Use a match walkover after seeding');
      const person = participant(state, event.participantId);
      checkExit(event.status, event.reason);
      return { participants: update(state, { ...person, exit: event.status }) };
    }
    case 'series':
    case 'correct-series':
      return changeSeries(state, event);
    case 'confirm': {
      const person = participant(state, event.participantId);
      check(state.phase === 'qualification' && qualification(state).some(r => r.id === person.id && r.status === 'unconfirmed'),
        'Need a complete, unconfirmed qualification');
      return { participants: update(state, { ...person, confirmedAtVersion: state.version + 1 }) };
    }
    case 'seed':
      check(state.phase === (state.config.mode === 'duels' ? 'registration' : 'qualification'), 'Seeding locked');
      return { phase: 'seeded', seeds: seedOrder(state, event.decision) };
    case 'start-matches':
      check(state.phase === 'seeded', 'Need a seeded bracket');
      return { phase: 'matches' };
    case 'score':
    case 'correct-match':
    case 'walkover':
      return changeMatch(state, event, invalidated);
    case 'finalize':
      return finish(state);
    default:
      throw new Error('Unknown arena event');
  }
}

// actorId must be supplied by a trusted host after authentication. This reducer
// never verifies a signature or treats a room packet as an arena command.
export function applyArenaEvent(state: Arena, input: ArenaEvent): Arena {
  const { config } = state;
  check(input.arenaId === config.arenaId && input.categoryId === config.categoryId &&
    nonblank(input.eventId) && nonblank(input.actorId), 'Invalid event scope');
  const previous = state.audit.find(entry => entry.event.eventId === input.eventId && entry.event.actorId === input.actorId);
  if (previous) {
    check(same(previous.event, input), 'Conflicting event ID');
    return state;
  }
  check(state.phase !== 'finalized', 'Results finalized');
  if (input.type !== 'series') {
    check(input.actorId === config.organizerId, 'Organizer only');
    check(input.expectedVersion === state.version, 'Stale arena version');
  }
  const event = structuredClone(input);
  const invalidated: string[] = [];
  const change = transition(state, event, invalidated);
  if (!change) return state;
  const version = state.version + 1;
  return freeze({ ...state, ...change, version, audit: [...state.audit, { version, event, invalidated }] });
}
