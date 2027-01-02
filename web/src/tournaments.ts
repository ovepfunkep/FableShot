import { getNativeSource, maxBytes, persistSource, putNativeSource, stageSource, validSource, type NativeSource } from './native-source-store.ts';
import {validBook, type TournamentBook} from './tournament-book.ts';
import { validChange, type ProtocolChange } from './protocol.ts';
import { BOW_CATEGORIES } from './equipment.ts';
import { isLocalDate } from './import-source.ts';
import type { Diary } from './persistence.ts';
import { validStages, withSessions, type TournamentStage } from './tournament-stages.ts';

export const tournamentStatuses = { participated: 'Участвовал', planned: 'Планирую', absent: 'Не стартовал' } as const;
export type TournamentStatus = keyof typeof tournamentStatuses;
type BowCategory = typeof BOW_CATEGORIES[number]['value'];
import {validEditions,type Edition} from './competition-document.ts';
export type TournamentStart = {
  editions?:Edition[];
  stages?: TournamentStage[];
  imported?: ProtocolChange;
  medal?: 'gold'|'silver'|'bronze';
  id: string; category: string; bow: BowCategory | null; status: TournamentStatus;
  result: string; place: number | null; participants: number | null; sessionIds: string[];
};
export type Tournament = {
  host?: { key:string; athlete:string; start:string; autoResult?:string; autoPlace?:number; autoDuels?:string };
  book?: TournamentBook;
  id: string; title: string; from: string; to: string | null; venue: string;
  protocol: string; note: string; starts: TournamentStart[];
  attachments?: TournamentAttachment[];
  completed?: true;
};
export type TournamentAttachment = { id: string; name: string; type: 'application/pdf' | 'image/png' | 'image/jpeg'; } & ({data: string; original?: never} | {original: NativeSource; data?: never});
export type TournamentChoice = { tournamentId: string; startId: string };


const text = (value: unknown, limit: number): value is string => typeof value === 'string' && value.length <= limit;
const id = (value: unknown): value is string => text(value, 512) && value.trim().length > 0;
const place = (value: unknown) => value === null || typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
const bows = new Set(BOW_CATEGORIES.map(category => category.value));
const attachmentType = (value: unknown): value is TournamentAttachment['type'] =>
  value === 'application/pdf' || value === 'image/png' || value === 'image/jpeg';

function signatureMatches(type: TournamentAttachment['type'], head: string) {
  return type === 'application/pdf' ? head.startsWith('%PDF-') : type === 'image/png' ? head.startsWith('\x89PNG\r\n\x1a\n') : head.startsWith('\xff\xd8\xff');
}

function validAttachments(value: unknown): value is TournamentAttachment[] {
  if (!Array.isArray(value) ) return false;
  const ids = new Set<string>();
  for (const file of value as TournamentAttachment[]) {
    if (!file || !id(file.id) || ids.has(file.id) || !text(file.name, 160) || !file.name.trim() ||
        !attachmentType(file.type)) return false;
    if (file.original !== undefined) {
      if (file.data !== undefined || !validSource(file.original)) return false;
    } else if (typeof file.data !== 'string' || file.data.length < 12 || file.data.length % 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(file.data) || !signatureMatches(file.type, atob(file.data.slice(0, 12)))) return false;
    ids.add(file.id);
  }
  return true;
}

export async function readTournamentAttachment(file: File): Promise<TournamentAttachment> {
  if (!attachmentType(file.type)) throw Error('Выбери PDF, JPG или PNG.');
  if (!file.size || file.size > maxBytes) throw Error('Нужен непустой файл до 64 МБ.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!signatureMatches(file.type, String.fromCharCode(...bytes.subarray(0, 12)))) throw Error('Содержимое файла не соответствует выбранному формату.');
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
  return { id: crypto.randomUUID(), name: file.name.slice(0, 160), type: file.type, original: stageSource(file, hash) };
}

export async function attachmentContent(file: TournamentAttachment) {
  if (!file.original) return Uint8Array.from(atob(file.data), char => char.charCodeAt(0));
  const bytes = await getNativeSource(file.original.sha256);
  if (bytes.length !== file.original.bytes || !signatureMatches(file.type, String.fromCharCode(...bytes.subarray(0, 12))))
    throw Error('Повреждён оригинал протокола.');
  return bytes;
}

export async function persistTournamentSources(item: Tournament): Promise<Tournament> {
  for (const doc of item.book?.docs ?? []) if (doc.original) await persistSource(doc.original);
  if (!item.attachments?.length) return item;
  const attachments: TournamentAttachment[] = [];
  for (const file of item.attachments) {
    if (file.original) {
      await persistSource(file.original);
      attachments.push(file);
    } else {
      const { id, name, type } = file;
      attachments.push({ id, name, type, original: await putNativeSource(await attachmentContent(file)) });
    }
  }
  return { ...item, attachments };
}

export const emptyTournamentStart = (): TournamentStart => ({
  id: crypto.randomUUID(), category: '', bow: null, status: 'participated',
  result: '', place: null, participants: null, sessionIds: [],
});

function validProtocol(value: unknown) {
  if (!text(value, 2000)) return false;
  if (!value) return true;
  try { return ['https:', 'http:'].includes(new URL(value).protocol); }
  catch { return false; }
}

export function isTournament(value: unknown): value is Tournament {
  if (!value || typeof value !== 'object') return false;
  const item = value as Tournament;
  if (item.book!==undefined && !validBook(item.book) || !id(item.id) || !text(item.title, 160) || !isLocalDate(item.from) ||
      item.to !== null && (!isLocalDate(item.to) || item.to < item.from) ||
      !text(item.venue, 160) || !text(item.note, 4000) || !validProtocol(item.protocol) ||
      item.completed !== undefined && item.completed !== true ||
      item.attachments !== undefined && !validAttachments(item.attachments) ||
      !Array.isArray(item.starts) || item.starts.length < 1 || item.starts.length > 40) return false;
  const startIds = new Set<string>();
  for (const start of item.starts) {
    if (!start || start.editions!==undefined && !validEditions(start.editions) || start.imported!==undefined && !validChange(start.imported) ||
        start.medal!==undefined && !['gold','silver','bronze'].includes(start.medal) || !id(start.id) || startIds.has(start.id) || !text(start.category, 120) ||
        start.bow !== null && !bows.has(start.bow) || typeof start.status !== 'string' || !Object.hasOwn(tournamentStatuses, start.status) ||
        !text(start.result, 240) || !place(start.place) || !place(start.participants) ||
        start.place !== null && start.participants !== null && start.place > start.participants ||
        start.status !== 'participated' && (start.place !== null || start.result.length > 0) ||
        !Array.isArray(start.sessionIds) || !Array.from(start.sessionIds).every(id) || !validStages(start)) return false;
    startIds.add(start.id);
  }
  const host=item.host;
  return host===undefined || !!host && id(host.key) && id(host.athlete) && startIds.has(host.start)
    && (host.autoDuels===undefined || text(host.autoDuels,64000))
    && (host.autoResult===undefined || text(host.autoResult,240)) && (host.autoPlace===undefined || place(host.autoPlace));
}

export function isTournamentList(value: unknown, sessions: ReadonlySet<string>): value is Tournament[] {
  if (!Array.isArray(value) || value.length > 10_000) return false;
  const ids = new Set<string>(), linked = new Set<string>(), hosts = new Set<string>();
  for (const tournament of value) {
    if (!isTournament(tournament) || ids.has(tournament.id)) return false;
    if(tournament.host && hosts.has(tournament.host.key))return false;
    if(tournament.host)hosts.add(tournament.host.key);
    ids.add(tournament.id);
    for (const start of tournament.starts) for (const session of start.sessionIds) {
      if (linked.has(session) || !sessions.has(session)) return false;
      linked.add(session);
    }
  }
  return true;
}

export const tournamentTitle = (item: Tournament) => item.title || `Турнир · ${item.from.split('-').reverse().join('.')}`;

export function upcomingTournament(tournaments: readonly Tournament[], today: string, activeId?: string) {
  return upcomingEvents(tournaments,today,activeId)[0];
}

export function upcomingEvents(tournaments: readonly Tournament[], today: string, activeId?: string) {
  const day = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
  return tournaments.flatMap(item => {
    if (item.completed || (item.to ?? item.from) < today) return [];
    const starts = item.starts.filter(start => start.status === 'planned' || (activeId && start.sessionIds.includes(activeId)));
    if (!starts.length) return [];
    return [{ item, starts, days: Math.max(0, day(item.from) - day(today)),
      canContinue: !!activeId && starts.some(start => start.sessionIds.includes(activeId)) }];
  }).sort((a, b) => a.days - b.days || a.item.from.localeCompare(b.item.from) || a.item.id.localeCompare(b.item.id));
}

export function tournamentLinks(tournaments: readonly Tournament[]) {
  return new Map(tournaments.flatMap(tournament => tournament.starts.flatMap(start => start.sessionIds.map(id => [id, { tournament, start }] as const))));
}

export function saveTournament(diary: Diary, item: Tournament): Diary {
  if (!isTournament(item)) throw new Error('Проверь данные турнира.');
  const tournaments = [...(diary.tournaments ?? []).filter(existing => existing.id !== item.id), item];
  if (!isTournamentList(tournaments, new Set(diary.entries.map(entry => entry.id)))) {
    throw new Error('Проверь даты, место, ссылку и связанные тренировки. Каждая тренировка относится к одному старту.');
  }
  const previous=diary.tournaments?.find(t=>t.id===item.id)?.book;
  const chosen=item.book?.picked && item.book.picked!==previous?.picked ? item.book.identity : undefined;
  return { ...diary, tournaments, ...(chosen&&{tournamentIdentity:chosen}) };
}

// Once promoted, a duel belongs to its passport. A late shoot-off must update
// that same stage without replaying the practice or replacing other changes.
export function reviseTournamentDuel(diary:Diary, entryId:string, original:TournamentStage, edited:TournamentStage) {
  const link=tournamentLinks(diary.tournaments??[]).get(entryId);
  const match=link?.start.stages?.find(s=>s.id===original.id && s.entryId===entryId && s.kind==='duel');
  if(!link || !match || JSON.stringify(match)!==JSON.stringify(original))
    throw new Error('Дуэль изменилась. Открой её заново из паспорта.');
  const {opponent,opponentId,duel,result,decision}=edited;
  const {tournament,start}=link;
  return saveTournament(diary,{...tournament,starts:tournament.starts.map(s=>s===start
    ? {...s,stages:s.stages?.map(m=>m===match?{...m,opponent,opponentId,duel,result,decision}:m)} : s)});
}

export function linkTournamentSession(diary: Diary, choice: TournamentChoice, id: string): Diary {
  const item = diary.tournaments?.find(tournament => tournament.id === choice.tournamentId && !tournament.completed);
  const start = item?.starts.find(candidate => candidate.id === choice.startId && candidate.status !== 'absent');
  if (!item || !start) throw new Error('Этот турнирный старт больше недоступен.');
  return saveTournament(diary, { ...item, starts: item.starts.map(candidate => candidate.id === start.id
    ? { ...candidate, sessionIds: [...candidate.sessionIds, id] } : candidate) });
}

export function finishTournament(diary: Diary, id: string): Diary {
  const item = diary.tournaments?.find(tournament => tournament.id === id);
  if (!item || item.completed || !item.starts.some(start => start.status === 'participated')) return diary;
  return saveTournament(diary, { ...item, completed: true });
}

export function unlinkTournamentSession(tournaments: readonly Tournament[], id: string) {
  return tournaments.map(item => ({ ...item, starts: item.starts.map(start =>
    withSessions(start, start.sessionIds.filter(session => session !== id))) }));
}
