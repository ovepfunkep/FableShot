import type { Diary, DiaryEntry } from './persistence.ts';
import type { Conditions } from './conditions.ts';
import { BOW_CATEGORIES } from './equipment.ts';
import { isLocalDate } from './import-source.ts';

export type ParticipationFilter = 'personal' | 'group';
export type CalendarPeriod = 0 | 7 | 30 | 365;
export const CALENDAR_PERIODS: readonly { value: CalendarPeriod; label: string }[] = [
  { value: 0, label: 'Всё время' }, { value: 365, label: 'Год' }, { value: 30, label: 'Месяц' }, { value: 7, label: 'Неделя' },
];
export type HistoryFilters = { duels?:true; query: string; from: string; to: string; distance: string; bow: string; deleted: boolean; tournament?: 'linked' | 'ordinary'; participation?: ParticipationFilter };
export const DEFAULT_HISTORY_FILTERS: HistoryFilters = { query: '', from: '', to: '', distance: '', bow: '', deleted: false };
const localDateFormat = new Intl.DateTimeFormat('sv-SE');

export function entryCalendarDate(entry: Pick<DiaryEntry, 'localDate' | 'startedAt'>): string | null {
  if (entry.localDate !== undefined) return entry.localDate;
  if (/^\d{4}-\d{2}-\d{2}$/.test(entry.startedAt)) return isLocalDate(entry.startedAt) ? entry.startedAt : null;
  return Number.isFinite(Date.parse(entry.startedAt)) ? localDateFormat.format(new Date(entry.startedAt)) : null;
}

export function calendarPeriodRange(days: number, today = localDateFormat.format(new Date())): { from: string; to: string } {
  if (!days) return { from: '', to: '' };
  const date = new Date(`${today}T12:00:00Z`);
  if (!Number.isSafeInteger(days) || days < 1 || !Number.isFinite(date.getTime())) return { from: '', to: '' };
  date.setUTCDate(date.getUTCDate() - days + 1);
  return { from: date.toISOString().slice(0, 10), to: today };
}

export function homeActivityCounts(entries: readonly DiaryEntry[], period: CalendarPeriod, today?: string) {
  const { from, to } = calendarPeriodRange(period, today);
  let trainings = 0, arrows = 0;
  for (const entry of entries) {
    if (entry.deletedAt || entry.practice.savedAt === null) continue;
    const date = entryCalendarDate(entry);
    if (period && (!date || date < from || date > to)) continue;
    trainings++;
    for (const round of entry.practice.rounds) for (const series of round.series) arrows += series.shots.length;
  }
  return { trainings, arrows };
}

export function isGroupTraining(entry: Pick<DiaryEntry, 'groupRoomName' | 'groupRoomHistory'>): boolean {
  return !!(entry.groupRoomName || entry.groupRoomHistory);
}

export function previousPersonalSeriesAverage(diary: Diary, personalContext = true): number | undefined {
  if (!personalContext) return undefined;
  const grouped = new Set(diary.groupSeries?.map(journal => journal.trainingId));
  let latest: DiaryEntry | undefined;
  let latestFinish = -Infinity;
  let average: number | undefined;
  for (const entry of diary.entries) {
    if (!entry.practice.savedAt || entry.paused || entry.deletedAt || entry.id === 'pilot' ||
        entry.id.startsWith('demo-') || isGroupTraining(entry) || grouped.has(entry.id)) continue;
    const finished = Date.parse(entry.practice.savedAt);
    if (!Number.isFinite(finished) || finished < latestFinish ||
        finished === latestFinish && latest && compareDiaryDate(entry, latest) >= 0) continue;
    let arrows = 0;
    let completedSeries = 0;
    for (const round of entry.practice.rounds) {
      for (const series of round.series) {
        if (!series.shots.length) continue;
        arrows += series.shots.length;
        completedSeries++;
      }
    }
    if (completedSeries) {
      latest = entry;
      latestFinish = finished;
      average = Math.round(arrows / completedSeries);
    }
  }
  return average;
}

export function trainingConditions(entry: DiaryEntry): Conditions[] {
  const series = entry.practice.rounds.flatMap(round => round.series);
  const used = series.filter(item => item.shots.length > 0);
  return (used.length ? used : series).map(item => item.conditions);
}

export function matchesTrainingConditions(conditions: Conditions, filters: { distance?: string; bow?: string }): boolean {
  return (!filters.distance || String(conditions.distanceMeters) === filters.distance) &&
    (!filters.bow || (conditions.equipment?.bow.category ?? 'unknown') === filters.bow);
}

export function trainingConditionOptions(conditions: readonly Conditions[]) {
  const distances = [...new Set(conditions.map(item => item.distanceMeters))].filter(Number.isFinite).sort((a, b) => a - b);
  const bows = new Set(conditions.map(item => item.equipment?.bow.category ?? 'unknown'));
  return { distances, bows: [...BOW_CATEGORIES, { value: 'unknown', label: 'Не указан' }].filter(item => bows.has(item.value)) };
}

export function historyFilterOptions(entries: readonly DiaryEntry[], filters: HistoryFilters, tournamentIds?: ReadonlySet<string>) {
  const conditions = (field: 'distance' | 'bow') => {
    const criteria = { ...filters, [field]: '' };
    return filterDiary(entries, criteria, tournamentIds).flatMap(entry => trainingConditions(entry).filter(item => matchesTrainingConditions(item, criteria)));
  };
  return { distances: trainingConditionOptions(conditions('distance')).distances, bows: trainingConditionOptions(conditions('bow')).bows };
}

export function compareDiaryDate(left: DiaryEntry, right: DiaryEntry): number {
  const time = (entry: DiaryEntry) => {
    const parsed = Date.parse(entry.startedAt);
    return Number.isFinite(parsed) ? parsed : -Infinity;
  };
  return time(right) - time(left) || right.id.localeCompare(left.id);
}

export function frequentTrainingTitles(entries: readonly DiaryEntry[]): string[] {
  const titles = new Map<string, { title: string; count: number }>();
  for (const entry of [...entries].sort(compareDiaryDate)) {
    const title = entry.title?.trim();
    if (!title || entry.practice.savedAt === null || entry.deletedAt || entry.id === 'pilot' || entry.id.startsWith('demo-')) continue;
    const key = title.replace(/\s+/g, ' ').toLocaleLowerCase('ru-RU');
    if (key === 'тренировка') continue;
    const current = titles.get(key);
    if (current) current.count++;
    else titles.set(key, { title, count: 1 });
  }
  return [...titles.values()].sort((a, b) => b.count - a.count).slice(0, 5).map(item => item.title);
}

export function filterDiary(entries: readonly DiaryEntry[], filters: HistoryFilters, tournamentIds?: ReadonlySet<string>, extra?:(entry:DiaryEntry)=>string[]): DiaryEntry[] {
  const query = filters.query.trim().toLocaleLowerCase('ru-RU');
  return entries.filter(entry => {
    if (!!entry.deletedAt !== filters.deleted) return false;
    if (filters.participation && isGroupTraining(entry) !== (filters.participation === 'group')) return false;
    if (filters.tournament && (filters.tournament === 'linked') !== !!tournamentIds?.has(entry.id)) return false;
    const conditions = query || filters.distance || filters.bow ? trainingConditions(entry) : [];
    const date = entryCalendarDate(entry);
    if ((filters.from && (!date || date < filters.from)) || (filters.to && (!date || date > filters.to))) return false;
    if ((filters.distance || filters.bow) && !conditions.some(item => matchesTrainingConditions(item, filters))) return false;
    if (query && ![...extra?.(entry)??[],entry.title ?? '', date ?? '', ...conditions.flatMap(item => [item.equipment?.name ?? '', item.equipment?.bow.name ?? '', item.equipment?.arrows.name ?? '']),
      ...(entry.notes ?? []).filter(note => note.deletedAtMs == null).flatMap(note => [note.body, note.place, note.feeling, note.conditions, ...note.tags])]
      .some(text => text.toLocaleLowerCase('ru-RU').includes(query))) return false;
    return true;
  }).sort(compareDiaryDate);
}

export function renameDiaryEntry(diary: Diary, id: string, title: string): Diary {
  const entry = diary.entries.find(item => item.id === id);
  if (!entry || entry.deletedAt) throw new Error('Тренировка недоступна для редактирования.');
  const name = title.trim();
  if (name.length > 5000) throw new Error('Название слишком длинное.');
  if ((entry.title ?? '') === name) return diary;
  return { ...diary, entries: diary.entries.map(item => item.id === id ? { ...item, title: name || undefined } : item) };
}

export function setDiaryDeleted(diary: Diary, id: string, deleted: boolean, now = new Date().toISOString()): Diary {
  const entry = diary.entries.find(entry => entry.id === id);
  if (!entry) throw new Error('Тренировка не найдена.');
  if (deleted && entry.practice.savedAt === null && !entry.paused) throw new Error('Сначала заверши тренировку.');
  if (deleted && !Number.isFinite(Date.parse(now))) throw new Error('Неверная дата удаления.');
  return { ...diary, entries: diary.entries.map(entry => entry.id === id ? { ...entry, deletedAt: deleted ? now : null } : entry) };
}
