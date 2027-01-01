import { stagesForEntry, stageNames, linkedScores, stageOutcome } from './tournament-stages.ts';
import { groupMatches } from './group-sparring.ts';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { historyOutlineSegments } from './score-appearance.ts';
import { HistoryScoreBorder } from './HistoryScoreBorder.tsx';
import { roundShots } from './practice.ts';
import type { DiaryEntry } from './persistence.ts';
import { loadDiary } from './persistence.ts';
import type { DiaryNote } from './diary-notes.ts';
import { trainingRankPace } from './exercise-rank.ts';
import { rankDisplayLabel } from './sport-ranks.ts';
import { ProgressFiltersSheet, ProgressTimeline } from './ProgressTimeline.tsx';
import { NoteImpactCard } from './NoteImpactCard.tsx';
import { ProgressExport } from './ProgressExport.tsx';
import { buildProgressTimeline, buildTrainingHistoryTimeline, DEFAULT_PROGRESS_FILTERS, filterProgressEntries, localToday, progressBestExerciseRanks, progressPeriodRange, shiftProgressPeriod, summarizeProgress, timelineDate } from './progress-timeline.ts';
import type { ProgressFilters } from './progress-timeline.ts';
import { BOW_CATEGORIES } from './equipment.ts';
import { BottomSheet } from './ConditionsScreen.tsx';
import { CALENDAR_PERIODS, DEFAULT_HISTORY_FILTERS, calendarPeriodRange, filterDiary, historyFilterOptions, isGroupTraining } from './diary-history.ts';
import type { HistoryFilters } from './diary-history.ts';
import { compactProgress } from './progress-scoring.ts';
import { formatAverage } from './preferences.ts';
import { sameScoringProfile, summarize } from './target.ts';
import { useTrainingPreferences } from './TrainingPreferences.tsx';
import { statisticVisible } from './statistics-visibility.ts';
import './journal-tabs.css';
import { Icon } from './TrainingChrome.tsx';
import { tournamentLinks, tournamentTitle } from './tournaments.ts';
import { tournamentView } from './tournament-stages.ts';
import { ChoicePicker } from './ChoicePicker.tsx';
import type { Tournament } from './tournaments.ts';
import { TrainingHitMap } from './TrainingHitMap.tsx';
import { ShotDistribution } from './ShotDistribution.tsx';
import { distributionLineCuts } from './shot-distribution-layout.ts';
import { NumberedArrowAnalysis } from './NumberedArrowAnalysis.tsx';
import { personalRecordTitle, personalRecordValue } from './personal-record-events.ts';

type JournalEntry = DiaryEntry;
type IconName = 'target' | 'distance' | 'bow' | 'arrow' | 'progress' | 'kit' | 'next' | 'history';

const monthLabel = new Intl.DateTimeFormat('ru-RU', { month: 'long' });
const shortDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

function TabIcon({ name }: { name: IconName }) {
  const paths: Record<IconName, string> = {
    target: 'M21 12a9 9 0 1 0-18 0 9 9 0 0 0 18 0Zm-4 0a5 5 0 1 0-10 0 5 5 0 0 0 10 0Zm-4 0a1 1 0 1 0-2 0 1 1 0 0 0 2 0Z',
    distance: 'M3 12h18M7 8l-4 4 4 4m10-8 4 4-4 4',
    bow: 'M7 3q13 9 0 18L7 3m-4 9h18m-4-4 4 4-4 4',
    arrow: 'm4 20 16-16m-7 0h7v7M4 14l6 6',
    progress: 'm3 17 6-6 4 3 7-8m-5 0h5v5',
    kit: 'M3 8h18v12H3zm5 0V4h8v4M3 13h18m-11 0v2h4v-2',
    next: 'm9 6 6 6-6 6',
    history: 'M3 12a9 9 0 1 1 2.6 6.4M3 12V6m0 6h6m3-5v5l3 2',
  };
  return <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>;
}

function EmptyState({ icon, title, children }: { icon: IconName; title: string; children: ReactNode }) {
  return <div className="journal-tab-empty">
    <TabIcon name={icon} />
    <div><strong>{title}</strong><p>{children}</p></div>
  </div>;
}

function HistoryCard({ onCup, entry, hundredths, onOpen, tournament }: {
  onCup:()=>void; entry: JournalEntry; hundredths: boolean; onOpen: () => void;
  tournament?: { tournament: Tournament; start: Tournament['starts'][number] };
}) {
  const { preferences } = useTrainingPreferences();
  const showResult = statisticVisible(preferences, 'result');
  const showAverage = statisticVisible(preferences, 'average');
  const showVolume = statisticVisible(preferences, 'volume');
  const { practice } = entry;
  const shots = practice.rounds.flatMap(roundShots);
  const { points, maximum, average } = summarize(shots);
  const series = practice.rounds.flatMap(round => round.series);
  const conditions = series.filter(item => item.shots.length > 0).map(item => item.conditions);
  const first = conditions[0] ?? series.at(-1)?.conditions;
  const mixed = new Set(conditions.map(value => JSON.stringify(value))).size > 1;
  const kitName = first?.equipment?.name;
  const draft = practice.savedAt === null;
  const rank = statisticVisible(preferences, 'norms') ? trainingRankPace(practice, preferences.rankCategory ?? null) : null;
  const rankLabel = rankDisplayLabel(rank?.label ?? null);
  const progress = statisticVisible(preferences, 'progress_score') ? compactProgress(practice) : null;
  const outline = historyOutlineSegments(shots, preferences.colorTrainingBorders !== false && !preferences.hideScores && showResult && !draft);

  const matches=practice.sparrings??[];
  const group=entry.groupSparId?groupMatches(entry.groupRoomHistory,entry.groupSparId):[];
  const spar=matches.length>0 || !!entry.groupSparId;
  const results=matches.map(m=>stageOutcome(m,linkedScores(m,series))).concat(group.map(m=>m.result));
  const result=results[0];
  const known=results.filter(r=>r?.winner);
  const W=known.filter(r=>r?.winner==='win').length;
  const solo=matches.length===1 && !entry.groupSparId;
  const allSpar=spar && (entry.groupSparId || series.every(s=>!s.shots.length||matches.some(m=>m.seriesIds.includes(s.id))));
  const stages=stagesForEntry(tournament?.start.stages??[],entry.id);
  const names=[...new Set(stages.map(s=>stageNames[s.kind]))];
  const summary=solo ? result?.message || 'Без итога' : results.length ? W+' В · '+(known.length-W)+' П'+(known.length<results.length?' · Без итога '+(results.length-known.length):''):'Ждём участников';
  if(!entry.deletedAt && (tournament || allSpar)){
    const dayTitle=entry.title && /^(дуэли|квалификация|пристрелка)$/i.test(entry.title)?entry.title:undefined;
    const label=tournament? names.join(' · ') || dayTitle || 'Турнир' : entry.groupSparId?'Групповой спарринг':'Спарринг';
    const title=tournament?tournamentTitle(tournament.tournament):solo?matches[0].opponent||'Без имени':entry.groupSparId?'Участников · '+(group.length+1):'Встречи · '+matches.length;
    return <div data-testid={'session-'+entry.id} className={'day-meeting '+(tournament?'day-cup is-tournament':'day-spar')}>
      <button type="button" onClick={onOpen}>
        <span className="day-kind"><Icon name={tournament?'trophy':entry.groupSparId?'group':'duel'}/>{label}</span>
        <span className="day-title"><strong>{title}</strong>
          {tournament ? tournament.start.place!==null && <b>{tournament.start.place} место</b> :
            showResult && solo && result && !['empty','conflict'].includes(result.state) && <b>{result.score.join(' : ')}</b>}
        </span>
        <span className="day-info">{draft?(entry.paused?'На паузе':'В процессе')+' · ':''}
          {[entry.title && entry.title!==title && entry.title!=='Тренировка' && entry.title!==label?entry.title:'',
            tournament && !dayTitle && !names.length?tournament.start.category:'',tournament && showResult && maximum?points+' / '+maximum:'',
            tournament && showAverage && maximum?formatAverage(average,hundredths):'',
            showResult && spar?(solo?summary+' · '+matches[0].seriesIds.length+' сер.':summary):'',showVolume?shots.length+' стр.':''].filter(Boolean).join(' · ')}</span>
      </button>
      {tournament && <button className="day-pass" onClick={onCup} type="button" aria-label={'Турнир · '+title+(tournament.start.place!==null?' · '+tournament.start.place+' место':'')}><TabIcon name="next"/></button>}
    </div>;
  }
  return <button type="button" className={`journal-tab-history-card${entry.deletedAt ? ' is-deleted' : ''}${tournament ? ' is-tournament' : ''}`} onClick={onOpen} data-testid={`session-${entry.id}`}
    data-score-outline={outline.length > 0 || undefined}>
    {outline.length > 0 && <HistoryScoreBorder segments={outline} />}
    <span className="journal-tab-card-title">
      <strong>{entry.title || (entry.paused ? 'Приостановленная тренировка' : draft ? 'Черновик тренировки' : 'Тренировка')}</strong>
      {isGroupTraining(entry) && <span title={entry.groupRoomName ?? 'Групповая тренировка'} aria-label={`Групповая тренировка${entry.groupRoomName ? ` · ${entry.groupRoomName}` : ''}`}><Icon name="group" /></span>}
      {tournament && <span title={tournamentTitle(tournament.tournament)}
        aria-label={`Турнир · ${tournamentTitle(tournament.tournament)}${tournament.start.place === null ? '' : ` · ${tournament.start.place} место`}`}>
        <Icon name="trophy" /></span>}
      <TabIcon name="next" />
    </span>
    {maximum > 0 && (showResult || showAverage || progress || rankLabel) && <span className="journal-tab-card-result">
      {showResult && <span aria-label={`${points} из ${maximum} очков`}><strong>{number.format(points)}</strong><span> / {number.format(maximum)}</span></span>}
      {showAverage && <span className="journal-tab-icon-value" aria-label={`Средний балл ${formatAverage(average, hundredths)}`}>
        <TabIcon name="progress" /><strong>{formatAverage(average, hundredths)}</strong>
      </span>}
      {progress && <span className="history-progress" data-progress-tone={progress.tone} aria-label={`Прогресс относительно похожих тренировок ${progress.text}`}>{progress.text.replace(/^≈\s*/, '')}</span>}
      {rankLabel && <span className="history-rank" data-testid={`history-rank-${entry.id}`}
        aria-label={`Уровень по среднему ${rankLabel}`} title={`Уровень по среднему · ${rank?.classLabel ?? rankLabel}`}>
        {rankLabel}
      </span>}
    </span>}
    {spar && <span className="day-mixed">Спарринг · {solo?matches[0].opponent||'Без имени':matches.length}{showResult?' · '+(solo&&result?.winner?result.score.join(' : '):summary):''}</span>}
    <span className="journal-tab-conditions">
      {mixed ? <span className="journal-tab-icon-value"><TabIcon name="target" />Разные условия</span> : first && <>
        <span className="journal-tab-icon-value" aria-label={`Мишень ${number.format(first.targetDiameterMm / 10)} сантиметров`}>
          <TabIcon name="target" />{number.format(first.targetDiameterMm / 10)} см
        </span>
        <span className="journal-tab-icon-value" aria-label={`Дистанция ${number.format(first.distanceMeters)} метров`}>
          <TabIcon name="distance" />{number.format(first.distanceMeters)} м
        </span>
        {kitName && <span className="journal-tab-icon-value"><TabIcon name="bow" /><span>{kitName}</span></span>}
      </>}
      {showVolume && <span className="journal-tab-icon-value"><TabIcon name="arrow" />{number.format(shots.length)} стр.</span>}
    </span>
  </button>;
}

import {competitionHistory} from './competition-history.ts';
import {DuelHistory,DuelScoreLine} from './DuelSheet.tsx';
export function JournalHistory({ expandedDuels, onExpand, entries, filters, onFilters, onOpen, tournaments, onTournaments }: {
  expandedDuels: ReadonlySet<string>; onExpand: (key:string, open:boolean) => void;
  entries: readonly JournalEntry[]; filters: HistoryFilters; onFilters: (filters: HistoryFilters) => void; onOpen: (id: string) => void;
  tournaments: readonly Tournament[]; onTournaments: (id?:string) => void;
}) {
  const { preferences } = useTrainingPreferences();
  const [filterOpen, setFilterOpen] = useState(false);
  const links = useMemo(() => tournamentLinks(tournaments), [tournaments]);
  const view = useMemo(() => tournamentView(entries, links, filters.tournament), [entries, links, filters.tournament]);
  const filtered = useMemo(() => filterDiary(view.entries, filters, view.ids, entry=>{
    const link=links.get(entry.id);
    return [link?tournamentTitle(link.tournament):'',...entry.practice.sparrings?.map(m=>'Спарринг '+m.opponent)??[],
      ...entry.groupSparId?entry.groupRoomHistory?.participants.map(p=>p.displayName??'')??[]:[]];
  }), [view, filters,links]);
  const { distances, bows } = useMemo(() => historyFilterOptions(view.entries, filters, view.ids), [view, filters]);
  const bowLabel = (value: string) => BOW_CATEGORIES.find(item => item.value === value)?.label ?? 'Не указан';
  const dateLabel = (value: string) => value.split('-').reverse().join('.');
  const duels=useMemo(()=>{
    if(!filters.duels || filters.deleted)return null;
    const allowed=new Set(filterDiary(entries,{...filters,query:'',from:'',to:'',tournament:undefined}).map(e=>e.id));
    return competitionHistory(tournaments,entries,null).matches.filter(m=>
      (m.entry || m.view?[m.entry?.id,...m.stage.additional?.map(p=>p.entryId)??[]].some(id=>id && allowed.has(id)):!filters.bow && !filters.distance && !filters.participation) &&
      (!filters.from || m.date>=filters.from) && (!filters.to || m.date<=filters.to) &&
      [m.stage.opponent,m.stage.title,m.source].join(' ').toLowerCase().includes(filters.query.trim().toLowerCase()));
  },[filters,tournaments,entries]);
  const chips: { key: string; label: string; clear: Partial<HistoryFilters> }[] = [
    ...(duels ? [{key:'duels',label:'Дуэли',clear:{duels:undefined}}]:[]),
    ...(filters.distance ? [{ key: 'distance', label: `${filters.distance} м`, clear: { distance: '' } }] : []),
    ...(filters.bow ? [{ key: 'bow', label: bowLabel(filters.bow), clear: { bow: '' } }] : []),
    ...(filters.participation ? [{ key: 'participation', label: filters.participation === 'group' ? 'Групповые' : 'Личные', clear: { participation: undefined } }] : []),
    ...(filters.tournament ? [{ key: 'tournament', label: filters.tournament === 'linked' ? 'Турниры' : 'Тренировки', clear: { tournament: undefined } }] : []),
    ...(filters.from || filters.to ? [{ key: 'period', label: filters.from && filters.to ? `${dateLabel(filters.from)} — ${dateLabel(filters.to)}` : filters.from ? `С ${dateLabel(filters.from)}` : `До ${dateLabel(filters.to)}`, clear: { from: '', to: '' } }] : []),
  ];
  const resetFilters = () => onFilters({ ...DEFAULT_HISTORY_FILTERS, query: filters.query, deleted: filters.deleted });
  const groups = new Map<string, { title: string; entries: { entry: JournalEntry; date: Date }[] }>();
  function historyItem(entry:JournalEntry) {
    const link=view.ids.has(entry.id)?links.get(entry.id):undefined;
    return <HistoryCard entry={entry} hundredths={preferences.averageHundredths}
      tournament={link} onOpen={()=>onOpen(entry.id)} onCup={()=>onTournaments(link?.tournament.id)}/>;
  }
  for (const entry of filtered) {
    const date = new Date(entry.startedAt);
    const known = Number.isFinite(date.getTime());
    const key = known ? `${date.getFullYear()}-${date.getMonth()}` : 'unknown';
    const group = groups.get(key);
    if (group) group.entries.push({ entry, date });
    else groups.set(key, { title: known ? `${monthLabel.format(date)} ${date.getFullYear()}` : 'Без даты', entries: [{ entry, date }] });
  }

  return <section className="journal-tab-content" aria-label="История тренировок" data-testid="history-screen">
    <div className="history-tools">
      <input type="search" aria-label={duels?'Найти дуэль':'Найти тренировку'} placeholder={duels?'Соперник или турнир':'Поиск'} value={filters.query}
        onChange={event => onFilters({ ...filters, query: event.target.value })} />
      <button type="button" className="icon-button" aria-label="Турниры" data-testid="history-tournaments" onClick={()=>onTournaments()}><Icon name="trophy" /></button>
      <button type="button" className="icon-button" aria-label="Фильтры истории" data-testid="history-filters" aria-haspopup="dialog"
        aria-description={chips.length || filters.deleted ? 'Есть активные фильтры' : undefined}
        data-has-filters={!!(chips.length || filters.deleted) || undefined}
        onClick={() => setFilterOpen(true)}>
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true"><path d="M3 6h18M6 12h12m-8 6h4" /></svg>
      </button>
    </div>
    {(chips.length > 0 || filters.deleted) && <div className="history-active-filters" aria-label="Активные фильтры" data-testid="history-active-filters">
      {filters.deleted && <button type="button" className="history-filter-chip history-filter-trash" aria-label="Выйти из корзины" onClick={() => onFilters({ ...filters, deleted: false })}>Корзина<span aria-hidden="true">×</span></button>}
      {chips.map(chip => <button key={chip.key} type="button" className="history-filter-chip" data-testid={`history-chip-${chip.key}`}
        aria-label={`Снять фильтр: ${chip.label}`} onClick={() => onFilters({ ...filters, ...chip.clear })}>{chip.label}<span aria-hidden="true">×</span></button>)}
      {chips.length > 0 && <button type="button" className="text-action history-filter-reset" onClick={resetFilters}>Сбросить</button>}
    </div>}
    {duels?.length===0 && <p>Дуэли не найдены</p>}
    {duels?.map(({key,stage,source,date,entry,view})=>{
      const series=entry?.practice.rounds.flatMap(r=>r.series)??[];
      return <details key={key} className="tournament-card" data-testid="history-duel"
        open={expandedDuels.has(key)} onToggle={event=>onExpand(key,event.currentTarget.open)}>
        <summary>{stage.opponent||'Без имени'} · {dateLabel(date)} · {source} {stage.result}</summary>
        <DuelScoreLine stage={view?.stage??stage} series={view?.series??series}/><DuelHistory stage={view?.stage??stage} series={view?.series??series}/>
        {[entry,...stage.additional?.map(p=>entries.find(e=>e.id===p.entryId && !e.deletedAt))??[]].map((e,i)=>e &&
          <button key={e.id} className="text-action" onClick={()=>onOpen(e.id)}>Открыть тренировку{view?' '+(i+1):''}</button>)}
      </details>;
    })}
    {!duels && groups.size === 0 && <EmptyState icon="history" title={filters.deleted ? 'Корзина пуста' : entries.length ? 'Тренировки не найдены' : 'История пока пуста'}>
      {filters.deleted ? 'Здесь появятся удалённые тренировки.' : entries.length ? 'Попробуй изменить фильтры.' : 'Начни тренировку на главной — она появится здесь.'}
    </EmptyState>}
    {!duels && [...groups].map(([key, group]) => <section key={key} className="journal-tab-month">
      <h2>{group.title}</h2>
      <ol className="journal-tab-timeline">
        {group.entries.map(({ entry, date }) => <li key={entry.id}>
          {Number.isFinite(date.getTime())
            ? <time className="journal-tab-day" dateTime={entry.startedAt} aria-label={shortDate.format(date)}>{date.getDate()}</time>
            : <span className="journal-tab-day" aria-label="Без даты">—</span>}
          {historyItem(entry)}
        </li>)}
      </ol>
    </section>)}
    {filterOpen && <BottomSheet title="Фильтры истории" tag="history-filter-sheet" onClose={() => setFilterOpen(false)}>
      <div className="history-filter-fields">
        <div className="history-filter-field history-filter-wide"><span>Тип записи</span><div className="history-record-filter"><ChoicePicker label="Тип записи" value={duels?'duels':filters.tournament ?? 'all'}
          options={[{ value: 'all', label: 'Все записи' }, { value: 'ordinary', label: 'Только тренировки' }, { value: 'linked', label: 'Только турниры' },{value:'duels',label:'Дуэли'}]}
          onChange={selected => onFilters({ ...filters, duels:selected==='duels'?true:undefined, tournament: selected === 'linked' || selected === 'ordinary' ? selected : undefined })} />
        </div></div>
        <div className="history-filter-field history-filter-wide"><span>Период</span><div className="history-period-options" role="group" aria-label="Период истории">
          {CALENDAR_PERIODS.map(period => {
            const range = calendarPeriodRange(period.value);
            return <button key={period.value} type="button" aria-pressed={range.from === filters.from && range.to === filters.to}
              onClick={() => onFilters({ ...filters, ...range })}>{period.label}</button>;
          })}
        </div></div>
        <label>С даты<input type="date" value={filters.from} onChange={event => onFilters({ ...filters, from: event.target.value })} /></label>
        <label>По дату<input type="date" value={filters.to} onChange={event => onFilters({ ...filters, to: event.target.value })} /></label>
        <div className="history-filter-field"><span>Дистанция</span><ChoicePicker label="Дистанция" value={filters.distance}
          placeholder={filters.distance ? `${filters.distance} м · нет результатов` : 'Любая'}
          options={[{ value: '', label: 'Любая' }, ...distances.map(distance => ({ value: String(distance), label: `${distance} м` }))]}
          onChange={distance => onFilters({ ...filters, distance })} /></div>
        <div className="history-filter-field"><span>Класс лука</span><ChoicePicker label="Класс лука" value={filters.bow}
          placeholder={filters.bow ? `${bowLabel(filters.bow)} · нет результатов` : 'Любой'}
          options={[{ value: '', label: 'Любой' }, ...bows]}
          onChange={bow => onFilters({ ...filters, bow })} /></div>
        <div className="history-filter-field history-filter-wide"><span>Участие</span><div className="history-period-options" role="group" aria-label="Участие">
          {([{ value: undefined, label: 'Все' }, { value: 'personal', label: 'Личные' }, { value: 'group', label: 'Групповые' }] as const).map(item =>
            <button type="button" key={item.label} aria-pressed={filters.participation === item.value} onClick={() => onFilters({ ...filters, participation: item.value })}>{item.label}</button>)}
        </div></div>
        <label className="history-trash-toggle"><input type="checkbox" checked={filters.deleted} onChange={event => onFilters({ ...filters, deleted: event.target.checked })} /> Корзина</label>
        <button className="text-action" type="button" onClick={resetFilters}>Сбросить фильтры</button>
        <button type="button" className="primary history-filter-wide" onClick={() => setFilterOpen(false)}>Готово · {filtered.length}</button>
      </div>
    </BottomSheet>}
  </section>;
}

export type ProgressViewState = { filters: ProgressFilters; comparisonKey: string | null; selectedId: string | null; scopeId?: string | null };
export const defaultProgressView: ProgressViewState = { filters: DEFAULT_PROGRESS_FILTERS, comparisonKey: null, selectedId: null };

export function JournalProgress({ entries, tournaments = [], standaloneNotes, onOpen, onPractice, view, onView }: {
  entries: readonly JournalEntry[]; tournaments?: readonly Tournament[]; standaloneNotes?: readonly DiaryNote[];
  onOpen: (id: string) => void; onPractice: () => void;
  view: ProgressViewState; onView: (view: ProgressViewState) => void;
}) {
  const { preferences } = useTrainingPreferences();
  const { filters, comparisonKey, selectedId } = view;
  const setFilters = (filters: ProgressFilters) => onView({ ...view, filters, selectedId: null,
    scopeId: filters === DEFAULT_PROGRESS_FILTERS ? null : view.scopeId });
  const selection = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const header = selection.current;
    const scroll = header?.closest<HTMLElement>('.journal-content');
    if (!header || !scroll) return;
    const update = () => scroll.style.setProperty('--progress-header-height', `${header.offsetHeight}px`);
    const observer = new ResizeObserver(update);
    observer.observe(header);
    update();
    return () => { observer.disconnect(); scroll.style.removeProperty('--progress-header-height'); };
  }, []);
  const [filterOpen, setFilterOpen] = useState<false | 'filters' | 'custom'>(false);
  const [exportOpen, setExportOpen] = useState(false);
  const today = localToday();
  const range = progressPeriodRange(filters, today);
  const previous = shiftProgressPeriod(filters, -1, today);
  const next = shiftProgressPeriod(filters, 1, today);
  const notes = useMemo(() => standaloneNotes ?? loadDiary().notes ?? [], [entries, standaloneNotes]);
  const showAverage = statisticVisible(preferences, 'average');
  const showVolume = statisticVisible(preferences, 'volume');
  const { entries: portion, ids: tournamentIds } = useMemo(() =>
    tournamentView(entries, tournamentLinks(tournaments), filters.tournament), [entries, tournaments, filters.tournament]);
  const filtered = useMemo(() => filterProgressEntries(portion, filters, today, tournamentIds)
    .filter(entry => entry.practice.rounds.some(round => round.series.some(series => series.shots.length))), [portion, filters, today, tournamentIds]);
  const scopeEntry = entries.find(entry => entry.id === view.scopeId && !entry.deletedAt);
  const scopeId = scopeEntry?.id ?? null;
  const scoped = useMemo(() => scopeId ? filtered.filter(entry => entry.id === scopeId) : filtered, [filtered, scopeId]);
  const totals = useMemo(() => summarizeProgress(scoped, preferences), [scoped, preferences]);
  const sessions = totals.sessions;
  const groups = useMemo(() => buildProgressTimeline(scoped, preferences).filter(group => group.comparable), [scoped, preferences]);
  const history = useMemo(() => buildTrainingHistoryTimeline(scoped, preferences), [scoped, preferences]);
  const ranks = useMemo(() => progressBestExerciseRanks(entries, scoped, preferences.rankCategory ?? null), [entries, scoped, preferences.rankCategory]);
  const wholeSessions = entries.filter(original => scoped.some(entry => entry.id === original.id &&
    original.practice.rounds.flatMap(roundShots).length === entry.practice.rounds.flatMap(roundShots).length));
  const sessionTitle = (entry: JournalEntry) => `${timelineDate(entry)?.split('-').reverse().join('.') ?? 'Без даты'} · ${entry.title || 'Тренировка'}`;
  const visible = (feature: Parameters<typeof statisticVisible>[1]) => statisticVisible(preferences, feature);
  const hasResults = entries.some(entry => !entry.deletedAt && entry.practice.savedAt !== null && entry.practice.rounds.some(round => round.series.some(series => series.shots.length)));
  const activeCriteria = !!(scopeId || filters.sessionIds !== null || filters.conditionKey !== null || filters.equipmentId !== null ||
    filters.distance || filters.bow || filters.participation || filters.tournament);
  const activeFilters = filters.period !== 0 || activeCriteria;
  const filterChips: { label: string; clear: Partial<ProgressFilters> }[] = [
    ...(filters.distance ? [{ label: filters.distance + ' м', clear: { distance: '' } }] : []),
    ...(filters.bow ? [{ label: BOW_CATEGORIES.find(item => item.value === filters.bow)?.label ?? 'Не указан', clear: { bow: '' } }] : []),
    ...(filters.participation ? [{ label: filters.participation === 'group' ? 'Групповые' : 'Личные', clear: { participation: undefined } }] : []),
    ...(filters.tournament ? [{ label: filters.tournament === 'linked' ? 'Турниры' : 'Тренировки', clear: { tournament: undefined } }] : []),
    ...(filters.conditionKey ? [{ label: totals.geometry[0]?.label ?? 'Сопоставимые условия', clear: { conditionKey: null } }] : []),
    ...(filters.equipmentId ? [{ label: 'Комплект', clear: { equipmentId: null } }] : []),
    ...(filters.sessionIds !== null ? [{ label: 'Ручной выбор', clear: { sessionIds: null } }] : []),
  ];
  const displayDate = (date: string) => date.split('-').reverse().join('.');
  const period = filters.period === 0 ? 'Всё время' : range.valid && range.from && range.to
    ? `${displayDate(range.from)} — ${displayDate(range.to)}` : 'Некорректный диапазон';

  return <section className="journal-tab-content" aria-label="Прогресс тренировок" data-testid="progress-screen">
    <div className="progress-selection" ref={selection} data-testid="progress-selection">
      <div className="progress-actions">
      {filters.period !== 0 && <button type="button" className="icon-button" aria-label="Предыдущий период" disabled={!previous}
        onClick={() => previous && setFilters(previous)}><Icon name="back" /></button>}
      <ChoicePicker label="Период прогресса" testId="progress-period" variant="ghost" value={String(filters.period)}
        options={[{ value: '0', label: 'Всё время' }, { value: '365', label: 'Год' }, { value: '90', label: '90 дней' }, { value: '30', label: 'Месяц' }, { value: '7', label: 'Неделя' }, { value: '-1', label: 'Свои даты' }]}
        onChange={value => { if (value === '-1') setFilterOpen('custom'); else setFilters({ ...filters, period: Number(value) as ProgressFilters['period'], periodOffset: 0 }); }} />
      {filters.period !== 0 && <button type="button" className="icon-button" aria-label="Следующий период" disabled={!next}
        onClick={() => next && setFilters(next)}><Icon name="right" /></button>}
      <button type="button" className="icon-button progress-filter-icon" data-testid="analytics-filters" aria-label="Критерии прогресса"
        aria-haspopup="dialog" aria-description={activeFilters ? 'Есть активные фильтры' : undefined}
        data-active={activeFilters} onClick={() => setFilterOpen('filters')}><Icon name="filter" /></button>
      <button type="button" className="icon-button" aria-label="Экспорт отчёта по выборке" disabled={!sessions.length}
        onClick={() => setExportOpen(true)}><Icon name="download" /></button>
      </div>
      {filters.period !== 0 && <div className="progress-period-strip">
        <span data-testid="progress-period-range" aria-live="polite">{period}</span>
        {filters.period > 0 && !!filters.periodOffset && <button type="button" className="text-action"
          onClick={() => setFilters({ ...filters, periodOffset: 0 })}>К текущему периоду</button>}
      </div>}
      <ChoicePicker label="Выборка тренировок" testId="progress-scope" value={scopeId ?? ''}
        options={[{ value: '', label: 'Все выбранные тренировки' },
          ...(scopeEntry && !filtered.some(entry => entry.id === scopeEntry.id)
            ? [{ value: scopeEntry.id, label: `${sessionTitle(scopeEntry)} · вне выборки` }] : []),
          ...filtered.map(entry => ({ value: entry.id, label: sessionTitle(entry) }))]}
        onChange={value => onView({ ...view, scopeId: value || null, selectedId: null })} />
      {filterChips.length > 0 && <div className="history-active-filters" aria-label="Активные критерии прогресса">
        {filterChips.map(chip => <button key={chip.label} className="history-filter-chip" type="button" aria-label={`Снять фильтр: ${chip.label}`}
          onClick={() => setFilters({ ...filters, ...chip.clear })}>{chip.label}<span aria-hidden="true">×</span></button>)}
        <button type="button" className="text-action history-filter-reset" onClick={() => setFilters(DEFAULT_PROGRESS_FILTERS)}>Сбросить</button>
      </div>}
    </div>
    {sessions.length === 0 ? <EmptyState icon="progress" title={activeFilters && hasResults ? 'По этим критериям результатов нет' : 'Пока нет результатов'}>
      {activeFilters && hasResults ? <button className="text-action" type="button" onClick={() => setFilters(DEFAULT_PROGRESS_FILTERS)}>Сбросить фильтры</button>
        : <button className="text-action" type="button" onClick={onPractice}>Перейти к тренировке</button>}
    </EmptyState> : (showAverage || showVolume || visible('result')) && <section className="report-metrics-card report-metrics-result progress-period-result" aria-labelledby="progress-period-title">
        <div className="report-result-main">
          <div className="report-result-label"><h3 id="progress-period-title">Итог периода</h3></div>
          {visible('result') && <div className="report-metrics-score"><strong>{number.format(totals.points)}</strong><span>/ {number.format(totals.arrows * 10)}</span></div>}
        </div>
        {visible('result') && totals.arrows > 0 && <progress aria-label="Доля от максимума" value={totals.points} max={totals.arrows * 10} />}
        {(showAverage || showVolume) && <dl className={visible('result') ? "report-metric-grid report-result-metrics" : "report-metric-grid"}>
          {showAverage && <div><dt>Средний</dt><dd>{formatAverage(totals.average, preferences.averageHundredths)}</dd></div>}
          {showVolume && <><div><dt>Тренировки</dt><dd>{number.format(sessions.length)}</dd></div>
          <div><dt>Стрелы</dt><dd>{number.format(totals.arrows)}</dd></div></>}
        </dl>}
      </section>}
    <ProgressTimeline groups={groups} history={history} tournamentIds={tournamentIds} comparisonKey={filters.conditionKey ?? comparisonKey}
        onCompare={key => onView({ ...view, comparisonKey: key, selectedId: null })}
        onOpen={onOpen} selectedId={selectedId} onSelect={selectedId => onView({ ...view, selectedId })}
        afterPlot={<NoteImpactCard key="note-impact" entries={scoped} originals={entries} standalone={activeCriteria ? [] : notes} range={range} today={today} />} />
    {sessions.length > 0 && <ProgressDetails totals={totals} wholeSessions={wholeSessions} ranks={ranks} onOpen={onOpen} />}
    {filterOpen && <ProgressFiltersSheet entries={entries} tournaments={tournaments} today={today}
      value={filterOpen === 'custom' && filters.period !== -1 ? { ...filters, period: -1, from: range.from ?? '', to: range.to ?? '', periodOffset: 0 } : filters} onClose={() => setFilterOpen(false)}
      onApply={next => { setFilters(next); setFilterOpen(false); }} />}
    {exportOpen && scoped.length > 0 && <ProgressExport entries={scoped}
      period={scopeId ? `${period} · ${sessionTitle(scoped[0])}` : period} onClose={() => setExportOpen(false)} />}
  </section>;
}

function ProgressDetails({ totals, wholeSessions, ranks, onOpen }: { totals: ReturnType<typeof summarizeProgress>; wholeSessions: readonly JournalEntry[]; ranks: ReturnType<typeof progressBestExerciseRanks>; onOpen: (id: string) => void }) {
  const { preferences, update } = useTrainingPreferences();
  const visible = (feature: Parameters<typeof statisticVisible>[1]) => statisticVisible(preferences, feature);
  const geometry = totals.geometry.length === 1 ? totals.geometry[0] : undefined;
  const firstConditions = totals.series[0]?.conditions;
  const mixedProfiles = !!firstConditions && totals.series.some(series => !sameScoringProfile(series.conditions.targetProfileId, firstConditions.targetProfileId));
  const pct = (value: number | null) => value === null ? '—' : `${formatAverage(value, false)}%`;
  const share = (n: number) => pct(totals.arrows ? n / totals.arrows * 100 : null);
  const distributionView = preferences.statisticsView?.distributionView === 'pie' ? 'pie' : 'mosaic';
  const records = wholeSessions.flatMap(entry => (entry.personalRecords ?? []).map(record => ({ entry, record })))
    .sort((a, b) => b.record.recordedAtMs - a.record.recordedAtMs);
  return <>
    {visible('hit_map') && firstConditions && <TrainingHitMap aggregate relativeMap={!geometry} conditions={mixedProfiles
      ? { ...firstConditions, targetProfileId: 'practice-full-10-v1' } : firstConditions}
      key={mixedProfiles ? 'mixed-targets' : firstConditions.targetProfileId}
      series={totals.series.map((series, index) => ({ ...series, id: index + 1, round: 1, number: index + 1 }))} />}
    {(visible('distribution') || visible('zone_trend')) && <section className="report-metrics-card progress-aggregate-card">
      <h3>Распределение попаданий</h3>
      {visible('distribution') && <div className="shot-distribution-views design-segments" role="group" aria-label="Вид распределения">
        {(['mosaic','pie'] as const).map(value => <button key={value} type="button" aria-pressed={distributionView === value}
          onClick={() => void update({ ...preferences, statisticsView: { ...preferences.statisticsView, distributionView: value } })}>{value === 'mosaic' ? 'Мозаика' : 'Круговая'}</button>)}
      </div>}
      <ShotDistribution counts={totals.counts} total={totals.arrows} view={distributionView}
        showShares={visible('zone_trend')} showChart={visible('distribution')}
        lineCuts={visible('distribution') && distributionView === 'mosaic' ? distributionLineCuts(totals.series) : undefined} />
      {visible('zone_trend') && <dl className="report-metric-grid progress-detail-grid"><div><dt>Промахи</dt><dd>{share(totals.counts[0])}</dd></div></dl>}
    </section>}
    {visible('norms') && <section className="report-metrics-card progress-aggregate-card"><h3>Лучшие выполненные нормативы</h3>
      {ranks.length ? ranks.map(({ entry, rank }) => <button type="button" key={rank.evaluation.exercise.id} className="progress-summary-row" onClick={() => onOpen(entry.id)}>
        <span>{rank.classLabel} · {rank.evaluation.exercise.distance} м · {rank.evaluation.exercise.arrows} стр.</span><strong>{rank.label}</strong></button>)
        : <p className="report-metrics-muted">Нет подтверждённых полных упражнений в выбранной выборке.</p>}
    </section>}
    {visible('records') && records.length > 0 && <section className="report-metrics-card progress-aggregate-card"><h3>Личные рекорды периода</h3>
      {records.slice(0, 10).map(({ entry, record }) => <button key={record.id} type="button" className="progress-summary-row" onClick={() => onOpen(entry.id)}>
        <span>{personalRecordTitle(record.kind)}</span><strong>{personalRecordValue(record.kind, record.value)}</strong></button>)}</section>}
    {visible('numbered_arrows') && <NumberedArrowAnalysis series={totals.series} />}
    {totals.sessions.some(entry => timelineDate(entry) === null) && <section className="report-metrics-card progress-aggregate-card"><h3>Тренировки без даты</h3>
      {totals.sessions.filter(entry => timelineDate(entry) === null).map(entry => <button key={entry.id} className="progress-summary-row" type="button" onClick={() => onOpen(entry.id)}>
        <span>{entry.title || 'Тренировка'}</span><strong>›</strong></button>)}</section>}
  </>;
}
