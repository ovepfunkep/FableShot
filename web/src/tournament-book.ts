import { validSource } from './native-source-store.ts';
import type { Tournament, TournamentStart } from './tournaments.ts';
import { validStages, type TournamentStage } from './tournament-stages.ts';
import { isLocalDate } from './import-source.ts';
import { calculateDuel, type DiaryDuel } from './duel.ts';
import {
  isoDate,
  labels,
  norm,
  type Draw,
  type Qual,
  type Grid,
  type Bout,
  type TournamentPDF,
} from './tournament-pdf.ts';

export type Identity = { name: string; year?: number; div: string };
export type TournamentBook = {
  docs: TournamentPDF[];
  identity?: Identity;
  picked?: number;
  start?: string;
  managed?: Partial<TournamentStart>;
};
export type Athlete = Identity & { region?: string; rank?: string; warm?: Draw; draw?: Draw; q?: Qual; seed?: number };
const text = (v: unknown) => typeof v === 'string' && v.length <= 1200;
const int = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0 && Number(n) <= 99999;
const ident = (p: Identity) =>
  !!p && text(p.name) && !!p.name && text(p.div) && !!p.div && (p.year === undefined || int(p.year));
export const validIdentity = ident;
const list = <T>(a: T[], accept: (v: T) => boolean, max = 5000) =>
  Array.isArray(a) && a.length <= max && a.every(accept);
const opt = (s: unknown) => s === undefined || text(s);
function validDoc(d: TournamentPDF) {
  return (
    !!d &&
    (d.original === undefined || (validSource(d.original) && d.original.sha256 === d.hash)) &&
    [d.title, d.name, d.ekp, d.venue, d.org, d.key, d.from, d.to, d.printed, d.hash].every(text) &&
    /^[a-f0-9]{64}$/.test(d.hash) &&
    typeof d.kind === 'string' &&
    Object.hasOwn(labels, d.kind) &&
    Number.isSafeInteger(d.ts) &&
    int(d.pages) &&
    d.pages > 0 &&
    d.pages <= 80 &&
    isLocalDate(isoDate(d.from)) &&
    isLocalDate(isoDate(d.to)) &&
    isoDate(d.to) >= isoDate(d.from) &&
    d.key === d.ekp + '@' + isoDate(d.from) + '/' + isoDate(d.to) &&
    list(d.draw, (p) => ident(p) && [p.target, p.shift, p.rank, p.region].every(text)) &&
    list(
      d.qual,
      (p) =>
        ident(p) &&
        [p.rank, p.region, p.a, p.b, p.status, p.tie, p.norm].every(text) &&
        [p.seed, p.place, p.total, p.ten, p.nine].every((v) => v === undefined || int(v)) &&
        (!p.roundTotals || list(p.roundTotals, text)),
    ) &&
    list(
      d.teams,
      (t) =>
        ident(t) &&
        int(t.seed) &&
        [t.points, t.place, t.ten, t.nine].every((v) => v === undefined || int(v)) &&
        list(t.members, (m) => !!m && text(m.name) && (m.points === undefined || int(m.points)), 10),
    ) &&
    list(
      d.grids,
      (g) =>
        !!g &&
        text(g.div) &&
        list(g.people, (p) => ident(p) && int(p.seed)) &&
        list(
          g.matches,
          (m) =>
            !!m &&
            text(m.div) &&
            text(m.round) &&
            int(m.index) &&
            int(m.pg) &&
            typeof m.bye === 'boolean' &&
            list(m.raw, text, 2) &&
            m.raw.length === 2 &&
            list(m.slots, (x) => x == null || int(x), 2) &&
            m.slots.length === 2 &&
            (!m.scores || (list(m.scores, int, 2) && m.scores.length === 2)) &&
            (!m.series || (list(m.series, (r) => list(r, int, 10), 2) && m.series.length === 2)) &&
            (!m.shoot || (list(m.shoot, text, 2) && m.shoot.length === 2)) &&
            (!m.targets || list(m.targets, (t) => t == null || text(t), 2)) &&
            opt(m.time) &&
            opt(m.date),
        ),
      80,
    ) &&
    list(d.issues, text) &&
    list(d.sections, (s) => !!s && text(s.name) && int(s.page)) &&
    list(d.extra, (p) => !!p && int(p.page) && list(p.lines, text))
  );
}
export function validBook(book: TournamentBook) {
  return (
    !!book &&
    list(book.docs, validDoc, 40) &&
    book.docs.length > 0 &&
    book.docs.every((d) => d.key === book.docs[0].key) &&
    (!book.identity || ident(book.identity)) &&
    (book.picked === undefined || Number.isSafeInteger(book.picked)) &&
    opt(book.start) &&
    (!book.managed ||
      (typeof book.managed === 'object' &&
        !Array.isArray(book.managed) &&
        validStages({ sessionIds: [], stages: book.managed.stages })))
  );
}
const priority = (d: TournamentPDF) => (d.kind === 'final' ? 3 : d.kind === 'qual' ? 2 : 1);
export const sourceOrder = (a: TournamentPDF, b: TournamentPDF) =>
  priority(b) - priority(a) || b.ts - a.ts || a.hash.localeCompare(b.hash);
export const personKey = (a: Identity) => JSON.stringify([norm(a.name), a.year || 0, a.div]);
export const sameName = (a: Identity, b: Identity) =>
  norm(a.name) === norm(b.name) && (!a.year || !b.year || a.year === b.year);
export function resolvePerson(all: Athlete[], id?: Identity, across = false) {
  if (!id) return;
  const candidates = all.filter((p) => sameName(p, id));
  const local = candidates.filter((p) => p.div === id.div);
  return local.length === 1 ? local[0] : across && candidates.length === 1 ? candidates[0] : undefined;
}
export function bookData(docs: TournamentPDF[]) {
  const sorted = [...docs].sort(sourceOrder),
    people: Athlete[] = [],
    grids: Grid[] = [];
  const byName = new Map<string, Athlete[]>();
  const key = (a: Identity) => JSON.stringify([a.div, norm(a.name)]);
  function upsert(a: Identity): Athlete {
    const group = byName.get(key(a)) ?? [];
    const old = resolvePerson(group, a);
    if (old) return old;
    const p: Athlete = { name: a.name, div: a.div, year: a.year };
    group.push(p);
    byName.set(key(a), group);
    people.push(p);
    return p;
  }
  // A new draw replaces the previous roster for that phase. Qualification
  // sheets can cover only one shift, so those merge by person and category.
  const taken = new Set<string>();
  const complete = new Map<string, TournamentPDF>();
  for (const doc of sorted) {
    if (doc.kind === 'draw' || doc.kind === 'warm') {
      if (taken.has(doc.kind)) continue;
      taken.add(doc.kind);
      for (const a of doc.draw) {
        const p = upsert(a);
        p[doc.kind] = a;
      }
    }
    for (const a of doc.qual) {
      if (complete.has(a.div) && doc !== complete.get(a.div)) continue;
      if (doc.kind === 'final' || doc.kind === 'qual') complete.set(a.div, doc);
      const p = upsert(a);
      p.q ??= a;
    }
    for (const g of doc.grids) {
      const old = grids.find((el) => el.div === g.div);
      if (!old) {
        grids.push(structuredClone(g));
        continue;
      }
      if (doc.kind !== 'grid') continue;
      for (const m of old.matches) {
        const plan = g.matches.find((x) => x.round === m.round && x.index === m.index);
        if (!plan?.time || m.time || m.bye) continue;
        const changed = plan.slots.some(
          (seed, i) =>
            seed != null &&
            norm(g.people.find((t) => t.seed === seed)?.name) !==
              norm(old.people.find((t) => t.seed === m.slots[i])?.name),
        );
        if (!changed) Object.assign(m, { targets: plan.targets, time: plan.time, date: plan.date });
      }
    }
  }
  for (const g of grids)
    if (!g.div.startsWith('Командные'))
      for (const a of g.people) {
        const found = byName.get(key(a)) ?? [];
        const p = found.length <= 1 ? upsert(a) : found.find((p) => p.q?.seed === a.seed);
        if (p) p.seed = a.seed;
      }
  for (const a of people) {
    a.region = a.q?.region || a.draw?.region || a.warm?.region;
    a.rank = a.q?.rank || a.draw?.rank || a.warm?.rank;
  }
  const teams = sorted.find((d) => d.teams.length)?.teams || [];
  return { people, grids, teams, sorted, divisions: [...new Set(people.map((p) => p.div))] };
}
export type BookData = ReturnType<typeof bookData>;
export function matchesFor(data: BookData, a: Athlete) {
  return data.grids.flatMap((g) => {
    const team =
      g.div.startsWith('Командные') &&
      data.people.filter((p) => p.div === a.div && norm(a.name) === norm(p.name)).length === 1
        ? data.teams.find(
            (t) =>
              t.div === g.div &&
              t.members.some((m) => norm(m.name) === norm(a.name)) &&
              a.div.endsWith(g.div.split(' ').at(-1)!) &&
              a.div.startsWith(g.div.includes(' КЛ ') ? 'Классический' : 'Блочный'),
          )
        : undefined;
    const seed = team?.seed ?? (g.div === a.div ? a.seed : undefined);
    if (!seed) return [];
    return g.matches
      .filter((m) => m.slots.includes(seed))
      .map((m) => ({ match: m, side: m.slots.indexOf(seed), team, grid: g }));
  });
}
export const sideName = (g: Grid, m: Bout, i: number) =>
  g.people.find((a) => a.seed === m.slots[i])?.name || m.raw[i] || '';
const base = (id: string, kind: TournamentStage['kind']): TournamentStage => ({
  id,
  kind,
  opponent: '',
  result: '',
  place: null,
  entryId: null,
  seriesIds: [],
});
function buildStage({ match: m, team, side: i, grid: g }: ReturnType<typeof matchesFor>[number]): TournamentStage {
  const other = 1 - i,
    opponent = sideName(g, m, other);
  const stage: TournamentStage = {
    ...base('pdf:' + g.div + ':' + m.round, 'duel'),
    title: m.round,
    opponent,
    ...(team && { teamMatch: true }),
    ...(m.round === 'Золото' && { goldFinal: true }),
    ...(m.bye && { decision: 'bye' }),
    ...(m.date && { date: isoDate(m.date) }),
    ...(m.time && { time: m.time }),
    ...(m.targets?.[i] && { target: m.targets[i]! }),
  };
  if (!m.scores) return stage;
  stage.result = m.scores[i] + ':' + m.scores[other];
  const compound = g.div.includes('Блочный') || g.div.includes(' БЛ ');
  const format = team ? (compound ? 'teamTotal' : 'teamSets') : compound ? 'total' : 'sets';
  const [us, them] = [m.series?.[i], m.series?.[other]];
  const shoot = m.shoot,
    win = m.scores[i] === m.scores[other] ? undefined : m.scores[i] > m.scores[other] ? 'win' : 'loss';
  if (us?.length && us.length === them?.length && us.length <= (team ? 4 : 5)) {
    const duel: DiaryDuel = {
      version: 1,
      format,
      ends: us.map((v, k) => ({ us: String(v), them: String(them[k]) })),
      attempts: [],
      confirmed: win,
    };
    if (shoot?.length)
      duel.attempts = [
        {
          us: shoot[i].replace(/[+*]/g, ''),
          them: shoot[other].replace(/[+*]/g, ''),
          decision: win || (shoot[i].includes('+') ? 'win' : shoot[other].includes('+') ? 'loss' : undefined),
          reason: 'По протоколу',
        },
      ];
    const result = calculateDuel(duel, [], stage.result);
    if (result.state === 'complete' && result.score.join(':') === stage.result) stage.duel = duel;
  }
  if (!stage.duel && win) stage.decision = win;
  return stage;
}
function projection(data: BookData, a: Athlete) {
  const q = a.q,
    match = matchesFor(data, a),
    stages: TournamentStage[] = [];

  if (q)
    stages.push({
      ...base('pdf:qual', 'qualification'),
      target: a.draw?.target,
      shift: a.draw?.shift,
      place: q?.seed ?? null,
      result: q?.status || String(q?.total ?? ''),
    });
  for (const row of match) if (row.match.scores) stages.push(buildStage(row));
  const finals = q?.place,
    scored = (!!q && q.status !== 'DNS') || match.some((m) => m.match.scores);
  const bow = a.div.startsWith('Бесприцельный') ? 'barebow' : a.div.startsWith('Блочный') ? 'compound' : 'recurve';
  const out: Partial<TournamentStart> = {
    bow,
    category: a.div,
    stages,
    status: scored ? 'participated' : q?.status === 'DNS' ? 'absent' : 'planned',
    participants: data.people.filter((t) => t.div === a.div && (q ? !!t.q : !!t.draw || !!t.seed)).length || null,
    place: finals ?? null,
    medal: finals === 1 ? 'gold' : finals === 2 ? 'silver' : finals === 3 ? 'bronze' : undefined,
    result: scored ? q?.status || (q?.total != null ? 'Квалификация ' + q.total : '') : '',
  };
  return out;
}
const generated = ['category', 'bow', 'status', 'place', 'medal', 'participants', 'result'] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function updateStart(s: TournamentStart, next: Partial<TournamentStart>, old?: Partial<TournamentStart>) {
  const out = { ...s },
    previous = old?.stages ?? [],
    stages = [...(s.stages ?? [])],
    managed: Partial<TournamentStart> = { stages: [] };
  for (const k of generated) {
    const auto = !!old && Object.hasOwn(old, k) && same(s[k], old[k]);
    const empty =
      !s[k] ||
      (k === 'status' && !s.result && !s.place && !s.sessionIds.length && !stages.length && s.status !== 'absent');
    if (
      (auto || empty || (k === 'status' && s.status === 'planned' && next.status === 'participated')) &&
      next[k] !== undefined
    ) {
      Object.assign(out, { [k]: next[k] });
      Object.assign(managed, { [k]: next[k] });
    } else if (auto) delete out[k];
  }
  if (out.status !== 'participated' && (out.result || out.place)) out.status = 'participated';
  if (out.place && out.participants && out.place > out.participants)
    out.participants = s.participants && s.participants >= out.place ? s.participants : null;
  for (const prev of previous) {
    const index = stages.findIndex((t) => t.id === prev.id);
    if (index >= 0 && same(stages[index], prev)) stages.splice(index, 1);
  }
  for (const stage of next.stages ?? []) {
    if (
      stages.some(
        (t) =>
          t.id === stage.id ||
          (t.kind === stage.kind &&
            (t.kind !== 'duel' || (norm(t.opponent) === norm(stage.opponent) && !!t.teamMatch === !!stage.teamMatch))),
      )
    )
      continue;
    stages.push(stage);
    managed.stages!.push(structuredClone(stage));
  }
  out.stages = stages;
  return { out, managed };
}
export function attachBook(
  item: Tournament,
  docs: TournamentPDF[],
  person?: Identity,
  startId?: string,
  picked?: number,
): Tournament {
  const byHash = new Map(docs.map(d => [d.hash, d]));
  for (const oldDoc of item.book?.docs ?? []) {
    const original = byHash.get(oldDoc.hash)?.original;
    byHash.set(oldDoc.hash, !oldDoc.original && original ? {...oldDoc, original} : oldDoc);
  }
  const unique = [...byHash.values()];
  if (unique.length > 40) throw Error('В турнире уже слишком много редакций. Можно сохранить до 40 разных документов.');
  const data = bookData(unique),
    doc = data.sorted[0],
    old = item.book;
  if (!doc || docs.some((d) => d.key !== doc.key) || (old && old.docs[0].key !== doc.key))
    throw Error('Это другой турнир. Проверьте номер ЕКП и даты.');
  const a = resolvePerson(data.people, person);
  const book: TournamentBook = {
    docs: data.sorted,
    identity: a ? { name: a.name, year: a.year, div: a.div } : person,
    picked,
    start: startId ?? old?.start,
  };
  let starts = item.starts;
  if (a && book.start) {
    starts = starts.map((s) => {
      if (s.id !== book.start) return s;
      const { out, managed } = updateStart(s, projection(data, a), old?.start === s.id ? old.managed : undefined);
      book.managed = managed;
      return out;
    });
  } else if (old?.managed) book.managed = old.managed;
  return {
    ...item,
    starts,
    book,
    title: item.title || doc.title.slice(0, 160),
    venue: item.venue || doc.venue.slice(0, 160),
  };
}
