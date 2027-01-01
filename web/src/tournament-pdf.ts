import { maxBytes } from './native-source-store.ts';
import { isLocalDate } from './import-source.ts';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';

type Cell = { x: number; y: number; s: string };
type Lines = { c: Cell[]; rows: Cell[][]; lines: string[] };
type Named = { name: string; div: string; page: number };
export type Player = Named & { year: number; rank: string; region: string };
export type Draw = Player & { target: string; shift: string };
export type Qual = Player & {
  a: string;
  b: string;
  seed?: number;
  status: string;
  total?: number;
  ten?: number;
  nine?: number;
  tie: string;
  norm: string;
  place?: number;
  finalPage?: number;
  roundTotals?: string[];
};
export type Team = Named & {
  members: { name: string; points?: number }[];
  seed: number;
  points?: number;
  ten?: number;
  nine?: number;
  place?: number;
  finalPage?: number;
  roundTotals?: string[];
};
export type Contender = { seed: number; div: string; name: string; code: string };
export type Bout = {
  div: string;
  round: string;
  index: number;
  pg: number;
  slots: (number | null | undefined)[];
  raw: string[];
  bye: boolean;
  scores?: number[];
  series?: number[][];
  shoot?: string[];
  time?: string;
  date?: string;
  targets?: (string | null | undefined)[];
};
export type Grid = { div: string; pg: number; people: Contender[]; matches: Bout[] };
export type TournamentPDF = {
  name: string;
  original?: import('./native-source-store.ts').NativeSource;
  hash: string;
  title: string;
  key: string;
  ekp: string;
  org: string;
  venue: string;
  from: string;
  to: string;
  pages: number;
  kind: keyof typeof labels;
  ts: number;
  printed: string;
  draw: Draw[];
  qual: Qual[];
  teams: Team[];
  grids: Grid[];
  issues: string[];
  sections: { name: string; page: number }[];
  extra: { page: number; lines: string[] }[];
};
export const norm = (s?: string) =>
  String(s || '')
    .trim()
    .toUpperCase()
    .replace(/Ё/g, 'Е')
    .replace(/[.]/g, '')
    .replace(/\s+/g, ' ');
const short = (s: string) =>
  norm(s)
    .split(' ')
    .map((v, i) => (i ? v[0] : v))
    .join(' ');
const group = (s: string) =>
  s.match(
    /(?:Классический|Блочный|Бесприцельный) лук (?:Мужчины|Женщины)|Командные соревнования (?:КЛ|БЛ) (?:Мужчины|Женщины)/,
  )?.[0];
export const labels = {
  warm: 'Жеребьёвка на пристрелку',
  draw: 'Жеребьёвка',
  qual: 'Квалификация',
  pre: 'Результаты смены',
  grid: 'Личные сетки',
  final: 'Итоговый протокол',
};
const fail = (message: string): never => {
  throw Error(message);
};
const num = (s: string) => (/^\d+$/.test(s) ? +s : undefined);
export const isoDate = (s: string) => s.split('.').reverse().join('-');
function pageData(items: Pick<TextItem, 'str' | 'transform'>[]): Lines {
  const c = items
    .filter((t) => t.str?.trim())
    .map((t) => ({ x: t.transform[4], y: t.transform[5], s: t.str.replace(/\s+/g, ' ').trim() }))
    .sort((a, b) => b.y - a.y);
  if (c.length > 6000) fail('Слишком много объектов на странице');
  const rows: Cell[][] = [];
  for (let a of c) {
    if (!rows.length || rows.at(-1)![0].y - a.y > 2) rows.push([]);
    rows.at(-1)!.push(a);
  }
  for (let r of rows) r.sort((a, b) => a.x - b.x);
  return { c, rows, lines: rows.map((r) => r.map((t) => t.s).join(' ')) };
}
const at = (r: Cell[], min: number, max: number) =>
  r
    .filter((c) => c.x >= min && c.x < max)
    .map((c) => c.s)
    .join(' ');
function tables(p: Lines, out: TournamentPDF, pg: number, state: { shift?: string; target?: number }) {
  let g: string | undefined,
    kind = '';
  for (let [i, r] of p.rows.entries()) {
    const line = p.lines[i],
      newGroup = group(line);
    if (newGroup && /^(Командные|Блочный|Классический|Бесприцельный)/.test(line)) {
      g = newGroup;
      kind = '';
      continue;
    }
    let shift = line.match(/\(Смена (\d+)\)/);
    if (shift) {
      state.shift = shift[1];
      continue;
    }
    if (line.includes('Мишень Спортсмен')) {
      kind = 'draw';
      continue;
    }
    if (line.startsWith('Место ')) {
      kind = line.includes('Квал.') ? 'results' : line.includes('Итог') ? 'q' : '';
      continue;
    }
    if (!kind) continue;
    if (kind === 'draw') {
      let target = num(at(r, 28, 47)),
        letter = at(r, 48, 59);
      if (target) state.target = target;
      let name = at(r, 60, 180),
        year = num(at(r, 353, 389));
      if (!name || !year) continue;
      const div = group(at(r, 413, 510));
      if (!div || !state.shift || !state.target || !letter)
        return fail('Не определена смена или категория на стр. ' + pg);
      out.draw.push({
        name,
        year,
        div,
        rank: at(r, 390, 412),
        region: at(r, 182, 353),
        target: state.target + letter,
        shift: state.shift,
        page: pg,
      });
      continue;
    }
    if (!g) continue;
    const rank = at(r, 26, 51);
    if (!/^(\d+|DNS|DNF|DSQ)$/.test(rank)) continue;
    if (g.startsWith('Командные')) {
      const label = at(r, 52, 203),
        team = out.teams.find((t) => t.div === g && t.name === label);
      if (!label || !num(rank)) continue;
      if (kind === 'q') {
        let members = p.rows
          .slice(i - 1, i + 2)
          .map((row) => ({ name: at(row, 230, 379), points: num(at(row, 436, 459)) }));
        out.teams.push({
          div: g,
          name: label,
          members,
          seed: +rank,
          points: num(at(r, 460, 490).replace(',', '')),
          ten: num(at(r, 490, 520)),
          nine: num(at(r, 520, 548)),
          page: pg,
        });
      } else if (team) {
        team.place = +rank;
        team.finalPage = pg;
        team.roundTotals = r.filter((t) => t.x > 452).map((t) => t.s);
      }
      continue;
    }
    if (kind === 'q') {
      const name = at(r, 52, 180),
        year = num(at(r, 182, 215));
      if (!name || !year) continue;
      const total = num(at(r, 451, 481)),
        a = at(r, 385, 414),
        b = at(r, 415, 450);
      let status = num(rank) === undefined ? rank : '';
      if (!status && total == null) fail('Не читается сумма на стр. ' + pg);
      out.qual.push({
        div: g,
        name,
        year,
        rank: at(r, 215, 240),
        region: at(r, 240, 385),
        seed: num(rank),
        status,
        a,
        b,
        total,
        ten: num(at(r, 483, 502)),
        nine: num(at(r, 502, 519)),
        tie: at(r, 519, 547),
        norm: at(r, 547, 569),
        page: pg,
      });
    } else {
      const pair = r.find((t) => /^\d{1,3}\s*[-–]\s*\d+$/.test(t.s));
      if (!pair) continue;
      let [total, seed] = pair.s.split(/[-–]/).map(Number);
      const rec = out.qual.find((t) => t.div === g && t.seed === seed && t.total === total);
      if (rec) {
        rec.place = num(rank);
        rec.finalPage = pg;
        rec.roundTotals = r.filter((t) => t.x > pair.x + 30).map((t) => t.s);
      } else out.issues.push('Стр. ' + pg + ' · проверьте итог участника с посевом ' + seed);
    }
  }
}
function brackets(p: Lines, div: string, pg: number): Grid {
  const { c } = p,
    team = div.startsWith('Командные'),
    wide = !team && c.some((t) => t.s === '1/8' && t.x < 100),
    small = team && !c.some((t) => t.s === '1/4');
  const find = (x: number, y: number, w = 3, h = 2.4, test: (s: string) => boolean = () => true) =>
    c.find((t) => Math.abs(t.x - x) < w && Math.abs(t.y - y) < h && test(t.s))?.s || '';
  const first = c.filter((t) => t.x > 27 && t.x < 36 && t.y < 743 && t.y > 40 && /^\d{1,2}$/.test(t.s));
  if (first.length !== (team ? (small ? 4 : 8) : wide ? 16 : 32)) fail('Не весь посев на странице ' + pg);
  const dates = [
    ...new Set(
      c.flatMap((t) => (t.y > 35 && t.y < 750 ? [...t.s.matchAll(/(\d\d\.\d\d\.\d{4}) в /g)].map((m) => m[1]) : [])),
    ),
  ];
  const people: Contender[] = [],
    matches: Bout[] = [];
  const stages = team
    ? small
      ? [
          [44, 236],
          [44, 236],
          [313, 505],
        ]
      : [
          [44, 171],
          [223, 351],
          [223, 351],
          [403, 530],
        ]
    : wide
      ? [
          [40, 151],
          [199, 282],
          [330, 413],
          [330, 413],
          [460, 544],
        ]
      : [
          [40, 130],
          [173, 234],
          [277, 339],
          [382, 443],
          [382, 443],
          [486, 548],
        ];
  const rowName = (s: string) => /^[а-яёa-z]/i.test(s) && !/^Щит|^Bye/i.test(s);
  // The PDF uses a fixed points grid. Each later slot sits between the two
  // preceding matches. Empty slots may carry an appointment but never a score.
  const positions = Array.from({ length: first.length / 2 }, (_, i) => first[i * 2].y);
  let ys = positions,
    prev: Bout[] = [];
  const cells = (start: number, end: number, y: number) =>
    c
      .filter((t) => t.x >= start && t.x <= end && Math.abs(t.y - y) <= 2.5 && /^\d{1,2}(?:\s+\d{1,2})*$/.test(t.s))
      .sort((a, b) => a.x - b.x)
      .flatMap((t) => t.s.split(' ').map(Number));
  for (let [col, [x, right]] of stages.entries()) {
    let medal = col >= stages.length - 2,
      round = medal ? (col === stages.length - 1 ? 'Золото' : 'Бронза') : '1/' + ys.length;
    if (team && !small && col === 1) ys = [597, 244];
    if (medal) ys = [team ? 421.5 : 412];
    const groupMatches: Bout[] = [];
    for (let [j, y] of ys.entries()) {
      const slots: (number | undefined)[] = [],
        raw: string[] = [],
        scores: (number | undefined)[] = [],
        targets: (string | undefined)[] = [],
        series: number[][] = [],
        shoot: string[] = [];
      let startDay;
      const known = medal ? prev : prev.slice(2 * j, 2 * j + 2);
      const bye =
        !col &&
        c.some((t) => t.s === 'Bye' && t.x < right + 4 && Math.abs(t.y - (y - (team ? 17 : 4))) < (team ? 30 : 8));
      const m: Bout = { div, round, index: j, pg, slots, raw, bye };
      for (let s = 0; s < 2; s++) {
        const marker = !col ? first[j * 2 + s] : null,
          sy = marker?.y ?? y - s * (team ? 11.2 : 8.5);
        const nm = find(x, sy + (!col && team ? 12.5 : 0), 3, 2.5, rowName);
        const val = find(right - (team ? 6 : 3), sy, team ? 10 : 5, 2.4, (a) => /^\d{1,3}$/.test(a));
        const shot = find(right + 9, sy + (team && !col ? 3.5 : 0), 7, 2.3, (a) => /^П\./.test(a));
        shoot.push(shot.replace(/^П\.\s*/, ''));
        scores.push(num(val));
        raw.push(nm);
        let seed;
        if (nm && marker) {
          seed = +marker.s;
          people.push({ seed, name: nm, code: !team ? find(wide ? 119 : 101, sy, 5) : '', div });
        } else if (nm) {
          const options = known
            .flatMap((k) => k.slots)
            .filter(Boolean)
            .map((n) => people.find((t) => t.seed === n))
            .filter(
              (t): t is Contender =>
                !!t &&
                (team
                  ? norm(t.name) === norm(nm)
                  : short(t.name) === short(nm) || norm(t.name).split(' ')[0] === norm(nm)),
            );
          if (options.length === 1) seed = options[0].seed;
          else if (!team && options.length === 0) {
            const found = people.filter((t) => short(t.name) === short(nm));
            if (found.length === 1) seed = found[0].seed;
          }
        }
        slots.push(seed);
        const note = find(col ? x : 10, col ? sy + (s ? -8 : 8.5) : sy, 4, 3.8, (z) => /Щит|в \d\d:/.test(z));
        targets.push(note.match(/Щит\s+(\d+[А-ЯA-Z]?)/i)?.[1]);
        if (!s) {
          const top = col ? note : find(30, sy + 8.5, 4, 3.5, (z) => z.includes(' в '));
          const time = top.match(/в (\d\d:\d\d)/)?.[1];
          startDay = top.match(/\d\d\.\d\d\.\d{4}/)?.[0] || (dates.length === 1 ? dates[0] : null);
          if (time && !bye) {
            m.time = time;
            if (startDay) m.date = startDay;
          }
        }
      }

      if (targets.some(Boolean)) m.targets = targets;
      if (!bye && scores.every(Number.isFinite)) {
        m.scores = scores as number[];
        if (shoot.some(Boolean)) m.shoot = shoot;
        let base = team ? (col ? y - 19 : first[2 * j + 1].y - 19) : y - 16.5;
        for (let s = 0; s < 2; s++) series.push(cells(x + 4, right + 5, base - s * (team ? 7 : 6.4)));
        m.series = series;
      }
      matches.push(m);
      groupMatches.push(m);
    }
    if (!medal) {
      prev = groupMatches;
      ys = ys.filter((v, i) => i % 2 === 0).map((v, i) => (v + ys[i * 2 + 1]) / 2);
    }
  }
  return { div, pg, people, matches };
}
export async function readTournamentPDF(file: File): Promise<TournamentPDF> {
  if (file.size > maxBytes || !file.size) throw Error('Нужен PDF до 64 МБ');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  const pdf = await import('pdfjs-dist');
  pdf.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const task = pdf.getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: true, verbosity: 0 });
  try {
    const doc = await task.promise;
    return await extractCompetition(doc, file.name.slice(0, 200), hash);
  } finally {
    await task.destroy();
  }
}
export async function extractCompetition(
  doc: import('pdfjs-dist').PDFDocumentProxy,
  name: string,
  hash: string,
): Promise<TournamentPDF> {
  if (doc.numPages > 80) fail('Документ длиннее 80 страниц');
  const out: TournamentPDF = {
    name,
    hash,
    title: '',
    key: '',
    ekp: '',
    org: '',
    venue: '',
    from: '',
    to: '',
    ts: 0,
    printed: '',
    kind: 'qual',
    extra: [],
    qual: [],
    draw: [],
    teams: [],
    grids: [],
    issues: [],
    pages: doc.numPages,
    sections: [],
  };
  const state = {};
  let full = false,
    report = false,
    draw = false;
  for (let pg = 1; pg <= doc.numPages; pg++) {
    const page = await doc.getPage(pg),
      p = pageData((await page.getTextContent()).items.filter((t): t is TextItem => 'str' in t));
    const { lines, c } = p,
      head = lines.slice(0, 4).join(' ');
    const ekp = head.match(/ЕКП\s*(\d{5,})/i)?.[1],
      when = head.match(/с\s+(\d\d\.\d\d\.\d{4})\s+по\s+(\d\d\.\d\d\.\d{4})/);
    if (!ekp || !when) return fail('Не найден заголовок с номером ЕКП и датами. Нужен текстовый протокол.');
    if (pg === 1) {
      out.ekp = ekp;
      out.from = when[1];
      out.to = when[2];
      out.title = lines[0].split(/\s*\(№/)[0];
      out.org = lines[1];
      out.venue = lines[2].split(/,?\s+с\s+\d\d\./)[0];
      out.key = ekp + '@' + isoDate(out.from) + '/' + isoDate(out.to);
    } else if (ekp !== out.ekp || when[1] !== out.from || when[2] !== out.to) fail('На страницах разные соревнования');
    const printed = lines.at(-1)!.match(/(\d\d\.\d\d\.\d{4})\s+(\d\d:\d\d:\d\d)([+-]\d\d:\d\d)?/);
    if (printed) {
      const ts = Date.parse(isoDate(printed[1]) + 'T' + printed[2] + (printed[3] || 'Z'));
      if (!out.ts || ts > out.ts) {
        out.ts = ts;
        out.printed = printed[1] + ' ' + printed[2];
      }
    }
    const grid = c.some((t) => /^1\/(16|8|4|2)$/.test(t.s) && t.x < 145);
    const div = lines.map(group).find(Boolean);
    if (grid && div) out.grids.push(brackets(p, div, pg));
    else tables(p, out, pg, state);
    if (lines.some((l) => /Список победителей|Судейская коллегия|Статистика \(Страны/.test(l)))
      out.extra.push({ page: pg, lines: lines.slice(3, -1) });
    full ||= lines.some((l) => l.includes('Итоговые результаты'));
    report ||= lines.some((l) => l.includes('После 60 стрел'));
    draw ||= lines.some((l) => l.includes('Протокол жеребьёвки'));
    const section = lines.at(-1)!.split(/\s+\d+\/\d+/)[0];
    if (section && out.sections.at(-1)?.name !== section) out.sections.push({ name: section, page: pg });
    page.cleanup();
  }
  const warm = /пристрел|размин/i.test(name);
  const detected = full
    ? 'final'
    : draw
      ? warm
        ? 'warm'
        : 'draw'
      : out.grids.length
        ? 'grid'
        : out.qual.length
          ? report || /смен/i.test(name)
            ? 'pre'
            : 'qual'
          : '';
  if (!detected || !out.ts || !(out.draw.length + out.qual.length + out.grids.length))
    fail('Не удалось определить вид и редакцию протокола');
  out.kind = detected as TournamentPDF['kind'];
  if (!isLocalDate(isoDate(out.from)) || !isLocalDate(isoDate(out.to)) || isoDate(out.to) < isoDate(out.from))
    fail('Проверьте даты');
  return out;
}
