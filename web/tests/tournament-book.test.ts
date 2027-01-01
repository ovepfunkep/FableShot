import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bookData, attachBook, matchesFor, resolvePerson, validBook } from '../src/tournament-book.ts';
import { emptyTournamentStart, isTournament, saveTournament, type Tournament } from '../src/tournaments.ts';
import type { TournamentPDF } from '../src/tournament-pdf.ts';
import { DATA_KEYS, type DataRecords } from '../src/app-storage.ts';
import { DIARY_KEY, isDiary } from '../src/persistence.ts';
import { DEFAULT_PREFERENCES } from '../src/preferences.ts';
import { archiveDigest, createWebArchive, inspectWebArchive, projectArchiveRecords } from '../src/web-archive.ts';
import { startFreeDuel } from '../src/free-duel.ts';
import { appendShot, emptyPractice } from '../src/practice.ts';
import { tournamentPortion } from '../src/tournament-stages.ts';

const div = 'Бесприцельный лук Мужчины';
const a = { div, year: 1999, rank: 'КМС', region: 'Север', name: 'ТЕСТОВ Фёдор', page: 1 };
const b = { ...a, name: 'ПРИМЕРОВ Мирон' };
const qual = { ...a, a: '260', b: '250', seed: 2, total: 510, status: '', tie: '', norm: '' };
function file(kind: TournamentPDF['kind'], n: number, change: Partial<TournamentPDF>): TournamentPDF {
  return {
    kind,
    ts: n,
    printed: String(n),
    hash: String(n).repeat(64),
    title: 'Клубный кубок',
    org: 'Клуб',
    ekp: '100001',
    key: '100001@2026-02-01/2026-02-02',
    from: '01.02.2026',
    to: '02.02.2026',
    name: 'file.pdf',
    venue: 'Манеж',
    pages: 1,
    draw: [],
    qual: [],
    teams: [],
    grids: [],
    issues: [],
    sections: [],
    extra: [],
    ...change,
  };
}
const warm = file('warm', 1, { draw: [{ ...a, target: '2В', shift: '1' }] });
const fixed = file('warm', 2, { draw: [{ ...a, target: '6В', shift: '2' }] });
const draw = file('draw', 3, { draw: [{ ...a, target: '8А', shift: '1' }] });
const provisional = file('pre', 4, { qual: [{ ...qual, total: 500 }] });
const grid = {
  div,
  pg: 1,
  people: [
    { ...a, seed: 2, code: '1' },
    { ...b, seed: 1, code: '2' },
  ],
  matches: [{ div, pg: 1, round: 'Золото', index: 0, slots: [1, 2], raw: [b.name, a.name], bye: false }],
};
const schedule = file('grid', 5, {
  grids: [{ ...grid, matches: [{ ...grid.matches[0], time: '10:00', date: '02.02.2026', targets: ['1A', '1B'] }] }],
});
const final = file('final', 6, {
  qual: [
    { ...qual, place: 1 },
    { ...qual, ...b, seed: 1, total: 520, place: 2 },
  ],
  grids: [
    {
      ...grid,
      matches: [
        {
          ...grid.matches[0],
          scores: [0, 6],
          series: [
            [22, 23, 24],
            [25, 26, 27],
          ],
        },
      ],
    },
  ],
});
const start = { ...emptyTournamentStart(), status: 'planned' as const, id: 'main' };
const event: Tournament = {
  id: 'cup',
  title: '',
  venue: '',
  note: 'Моя запись',
  protocol: '',
  from: '2026-02-01',
  to: '2026-02-02',
  starts: [start],
};

test('reversed editions retain assignments, shift results, later rounds and the side of the athlete', () => {
  const docs = [provisional, warm, draw, schedule, final, fixed, final];
  const value = attachBook(event, docs, a, start.id, 12);
  assert.deepEqual(attachBook(event, [...docs].reverse(), a, start.id, 12), value);
  assert.equal(isTournament(JSON.parse(JSON.stringify(value))), true);
  assert.equal(value.book!.docs.length, 6);
  const data = bookData(value.book!.docs);
  const person = resolvePerson(data.people, { ...a, name: 'Тестов ФЕДОР' })!;
  assert.equal(person.warm?.target, '6В');
  assert.equal(person.draw?.target, '8А');
  assert.equal(person.q?.total, 510);
  assert.equal(matchesFor(data, person).length, 1);
  const result = value.starts[0];
  assert.equal(result.medal, 'gold');
  const duel = result.stages!.find((t) => t.kind === 'duel')!;
  assert.equal(duel.target, '1B');
  assert.equal(duel.result, '6:0');
  assert.equal(duel.opponent, b.name);
  assert.equal(duel.duel?.ends[0].us, '25');
  assert.equal(duel.duel?.ends[0].them, '22');
  assert.equal(value.note, event.note);
});

test('import enriches a linked performance and preserves edits when updating the document', () => {
  const value = attachBook(
    { ...event, title: 'Мой кубок', starts: [{ ...start, sessionIds: ['practice'] }] },
    [provisional],
    a,
    start.id,
  );
  value.starts[0].result = 'Записано вручную';
  value.starts[0].stages![0].entryId = 'practice';
  value.starts[0].stages![0].seriesIds = [1];
  const next = attachBook(value, [final, provisional], a, start.id);
  assert.equal(next.title, 'Мой кубок');
  assert.equal(next.starts[0].result, 'Записано вручную');
  assert.deepEqual(next.starts[0].sessionIds, ['practice']);
  assert.equal(next.starts[0].stages!.length, 2);
  assert.deepEqual(next.starts[0].stages![0].seriesIds, [1]);
  assert.equal(next.starts[0].place, 1);
  assert.equal(value.starts[0].place, null);
});

test('a later choice survives deletion of a tournament and editing an older choice', () => {
  const one = attachBook(event, [final], a, start.id, 1);
  const two = attachBook({ ...event, id: 'second' }, [final], b, start.id, 2);
  const diary = saveTournament(saveTournament({ version: 1, entries: [] }, one), two);
  const edited = saveTournament({ ...diary, tournaments: [one] }, { ...one, note: 'Обновлено' });
  assert.equal(edited.tournamentIdentity!.name, b.name);
  const changed = attachBook(one, [final], b, start.id, 3);
  assert.equal(changed.starts[0].medal, 'silver');
  assert.equal(changed.starts[0].stages![1].result, '0:6');
  assert.equal(resolvePerson([a, { ...a, year: 2000 }], { name: a.name, div }), undefined);
  assert.equal(resolvePerson([a], { ...a, year: 2000 }), undefined);
});

test('different events, malformed snapshots and empty documents are rejected', () => {
  const other = { ...draw, key: 'other' };
  assert.throws(() => attachBook(event, [warm, other], a, start.id));
  assert.equal(validBook({ docs: [warm, other] }), false);
  assert.equal(validBook({ docs: [] }), false);
  assert.equal(validBook({ docs: [{ ...draw, draw: [{ ...draw.draw[0], year: -1 }] }] }), false);
});

test('both ZIP modes preserve the selected athlete and parsed documents without creating arrows', async () => {
  const cup = attachBook(event, [draw, schedule, final], a, start.id, 12);
  const diary = saveTournament({ version: 1, entries: [] }, cup);
  const data = Object.fromEntries(DATA_KEYS.map((key) => [key, null])) as DataRecords;
  data[DIARY_KEY] = JSON.stringify(diary);
  data['app.fableshot.training-preferences.v1'] = JSON.stringify({ version: 1, preferences: DEFAULT_PREFERENCES });
  for (const archived of [false, true]) {
    const zip = await createWebArchive(projectArchiveRecords(data, archived), 'test');
    const preview = await inspectWebArchive(zip);
    const restored = JSON.parse(preview.records[DIARY_KEY]!);
    assert.ok(isDiary(restored));
    assert.deepEqual(restored.tournamentIdentity, diary.tournamentIdentity);
    assert.deepEqual(restored.tournaments, JSON.parse(JSON.stringify(diary.tournaments)));
    assert.equal(preview.summary.arrows, 0);
  }
});

test('a free duel starts on a new end and its arrows stay outside a linked qualification', () => {
  const shot = { code: '9', points: 9, point: { x: 0.15, y: 0 } };
  const initial = appendShot(emptyPractice(), shot);
  const next = startFreeDuel(initial, { name: 'Лев', format: 'sets' });
  assert.equal(next.rounds[0].series.length, 2);
  assert.equal(startFreeDuel(next, { name: 'Другой', format: 'total' }), next);
  const entry = { id: 'm', startedAt: '2026-02-01T10:00:00Z', practice: appendShot(next, shot) };
  const linked = { ...start, sessionIds: [entry.id] };
  assert.equal(tournamentPortion(entry, linked, 'scored')!.practice.rounds[0].series.length, 1);
  assert.equal(tournamentPortion(entry, linked, 'rest')!.practice.rounds[0].series[0].id, next.sparrings![0].seriesIds[0]);
});

test('ZIP keeps one large original shared by an attachment and a backfilled document', async () => {
  const bytes = new Uint8Array(6 * 1024 * 1024);
  bytes.set(new TextEncoder().encode('%PDF-1.7'));
  const hash = await archiveDigest(bytes);
  const original = {sha256: hash, bytes: bytes.length};
  const old = attachBook(event, [{...draw, hash}], a, start.id, 12);
  const cup = attachBook(old, [{...draw, hash, original}], a, start.id, 12);
  assert.deepEqual(cup.book!.docs.map(d => d.original), [original]);
  cup.attachments = [{id:'file', name:'file.pdf', type:'application/pdf', original}];
  const data = Object.fromEntries(DATA_KEYS.map(key => [key, null])) as DataRecords;
  data[DIARY_KEY] = JSON.stringify(saveTournament({version:1, entries:[]}, cup));
  data['app.fableshot.training-preferences.v1'] = JSON.stringify({version:1, preferences:DEFAULT_PREFERENCES});
  let reads = 0;
  const zip = await createWebArchive(data, 'test', undefined, async () => { reads++; return bytes; });
  assert.equal(reads, 1);
  const restored = await inspectWebArchive(zip);
  assert.deepEqual(restored.protocols?.[hash], bytes);
  await assert.rejects(createWebArchive(data, 'test', undefined, async () => bytes.slice(1)), /размер/);
});
