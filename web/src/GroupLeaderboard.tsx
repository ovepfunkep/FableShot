import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { BottomSheet } from './ConditionsScreen.tsx';
import { BOW_CATEGORIES } from './equipment.ts';
import { readRoomHistory, roomClassicTable, roomConditionChoices } from './group-leaderboard.ts';
import type { RoomHistory, RoomDivision } from './group-leaderboard.ts';
import { loadRoomMembership, readRoomName, roomSnapshot } from './group-room-membership.ts';
import { Icon } from './TrainingChrome.tsx';
import { RoomHelp } from './RoomHelp.tsx';
import { shareReport } from './share-report.ts';
import { roomResultCard } from './room-result-card.ts';
import { RoomTargetViewer, RoomSeriesNavigator } from './RoomTargetViewer.tsx';
import { ChoicePicker } from './ChoicePicker.tsx';
import './room-leaderboard.css';

const emptySeries: RoomHistory['series'] = [];
const emptyParticipants: RoomHistory['participants'] = [];
const bowName = (bow: string | null) => BOW_CATEGORIES.find(item => item.value === bow)?.label ?? 'Без категории';
const averageLabel = (average: number) => average.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const divisionName = (row: ReturnType<typeof roomClassicTable>[number], division: RoomDivision) =>
  bowName(row.bow) + (division === 'category' ? ' · ' + (row.category === 'male' ? 'Мужчины' : row.category === 'female' ? 'Женщины' : 'Категория не указана') : '');

import {readDesk} from './contest.ts';
import {ContestPanel} from './ContestPanel.tsx';
import { readClubBoard } from './club-board.ts';
export function GroupLeaderboard({ entryId, mySeries, myOpenSeries, onClose, saved, title, archived, onRefresh, onFinalSnapshot }: {
  entryId?: string; mySeries: number; myOpenSeries?: number; onClose: () => void; saved?: RoomHistory; title?: string; archived?: boolean;
  onRefresh?: () => Promise<RoomHistory>;
  onFinalSnapshot?: (history: RoomHistory, name?: string) => void;
}) {
  const [table,setTable]=useState<ReturnType<typeof readDesk>>();
  const [board,setBoard]=useState('');
  const [live, setLive] = useState<RoomHistory>();
  const [selected, setSelected] = useState<number | null>(null);
  const [sort, setSort] = useState<'total' | 'series'>('total');
  const [division, setDivision] = useState<RoomDivision>('all');
  const [condition, setCondition] = useState('');
  const [sameConditions, setSameConditions] = useState(false);
  const [error, setError] = useState('');
  const [roomName, setRoomName] = useState(title);
  const [refreshing, setRefreshing] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [viewer, setViewer] = useState<{ initialId: string; ids: string[]; ordinal: number; choices: number[] }>();
  const [shareStatus, setShareStatus] = useState('');
  const [sharing, setSharing] = useState(false);
  const persistFinalSnapshot = useEffectEvent((history: RoomHistory, name?: string) => onFinalSnapshot?.(history, name));

  useEffect(() => {
    if (archived || saved?.finalizedAt || live?.finalizedAt || !entryId) return;
    const id = entryId;
    let cancelled = false, loading = false;
    async function refresh() {
      if (loading) return;
      loading = true;
      try {
        const membership = loadRoomMembership(id);
        if (!membership) throw new Error('Приглашение в комнату недоступно.');
        const snapshot = await roomSnapshot(membership.invitation);
        const results = readRoomHistory(snapshot);
        if (!cancelled) {
          const name = readRoomName(snapshot) ?? membership.roomName ?? title;
          if (results.finalizedAt) persistFinalSnapshot(results, name);
          setBoard(readClubBoard(snapshot));setTable(readDesk(snapshot));
          setLive(results); setRoomName(name); setError('');
        }
      } catch {
        if (!cancelled) setError('Связь с комнатой потеряна.');
      } finally { loading = false; }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 4000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [archived, entryId, title, saved?.finalizedAt, live?.finalizedAt]);

  const history = saved?.finalizedAt ? saved : live ?? saved;
  const finalizedAt = history?.finalizedAt;
  const series = history?.series ?? emptySeries;
  const participants = history?.participants ?? emptyParticipants;
  const latest = useMemo(() => series.reduce((max, end) => end.result ? Math.max(max, end.ordinal) : max, 0), [series]);
  const automatic = Math.max(latest, archived || finalizedAt ? 0 : mySeries);
  const choices = useMemo(() => [...new Set([automatic, ...series.filter(end => !!end.result).map(end => end.ordinal)])]
    .filter(value => value > 0).sort((a, b) => a - b), [automatic, series]);
  const ordinal = selected !== null && choices.includes(selected) ? selected : automatic;
  const conditions = useMemo(() => roomConditionChoices(series), [series]);
  const conditionFilter = conditions.has(condition) ? condition : undefined;
  const calculated = useMemo(() => roomClassicTable(series, participants, { ordinal, sort, division, sameConditions, ownId: entryId, conditions: conditionFilter }),
    [series, participants, ordinal, sort, division, sameConditions, entryId, conditionFilter]);
  // The comparison toggle selects the actual cohort used by the existing rank engine.
  // Never invent ranks for missing / unknown / incomplete measurements.
  const comparableRows = sameConditions ? calculated.filter(row => row.cells[sort].place !== null) : calculated;
  const rows = comparableRows;
  const filtersActive = sameConditions || division !== 'all' || !!conditionFilter;
  const count = new Set([...series, ...participants].map(end => end.entryId)).size;
  const isLive = !archived && !finalizedAt && !!live && !error;
  const status = finalizedAt ? 'Итоги комнаты' : error ? 'Нет связи' : archived ? 'Сохранённые результаты' : isLive ? 'Актуальные результаты' : 'Подключаемся…';
  const name = (row: { id: string; name?: string }) => row.name || (row.id === entryId ? 'Вы' : 'Стрелок ' + row.id.slice(0, 5).toUpperCase());
  const canShare = !!finalizedAt && rows.some(row => row.cells[sort].arrows);
  const selectSeries = (value: number) => setSelected(value === automatic ? null : value);
  const hasUnranked = rows.some(row => row.cells[sort].arrows > 0 && row.cells[sort].place === null);
  const hasIncomplete = rows.some(row => row.cells[sort].hint === 'Неполный срез');
  async function share() {
    if (!finalizedAt) return;
    setSharing(true); setShareStatus('');
    try {
      const file = roomResultCard(roomName || 'Групповая тренировка', finalizedAt, sort === 'total' ? 'Общий результат' : 'За серию', ordinal,
        [conditionFilter && conditions.get(conditionFilter), sameConditions && 'Сопоставимые условия'].filter(Boolean).join(' · '),
        rows.filter(row => row.cells[sort].arrows).map(row => ({ name: name(row), bow: divisionName(row, division), place: row.cells[sort].place,
          score: row.cells[sort].points + '/' + row.cells[sort].arrows * 10 })));
      const result = await shareReport([file], 'FableShot — итоги комнаты');
      if (result === 'downloaded') setShareStatus('Карточка скачана.');
    } catch { setShareStatus('Не удалось подготовить карточку. Попробуйте ещё раз.'); }
    finally { setSharing(false); }
  }
  async function refreshSaved() {
    if (!onRefresh || refreshing) return;
    setRefreshing(true); setError('');
    try { setLive(await onRefresh()); }
    catch { setError('Не удалось обновить таблицу комнаты.'); }
    finally { setRefreshing(false); }
  }

  return <BottomSheet title="Групповая тренировка" onClose={onClose} tag="room-leaderboard" startAtTop className="room-leaderboard-sheet room-fullscreen"
    headerLeading={<button type="button" className="icon-button" aria-label="Назад" onClick={onClose}><Icon name="back" /></button>}
    headerAction={<div className="room-header-actions">
      <button type="button" className="room-status-pill" aria-label={count + ' участников · ' + status} onClick={() => setStatusOpen(true)} data-testid="room-status-pill">
        <span className="room-status-light" data-live={isLive} /><Icon name="group" /><strong>{count}</strong>
      </button>
      {canShare && <button type="button" className="icon-button" disabled={sharing} aria-label="Поделиться итогами" onClick={share}><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><path d="m8.6 10.5 6.8-4m-6.8 7 6.8 4" /></svg></button>}
      <button type="button" className="icon-button room-filter-button" data-active={filtersActive} aria-haspopup="dialog"
        aria-label="Фильтры таблицы" aria-description={filtersActive ? 'Есть активные фильтры' : undefined}
        onClick={() => setFiltersOpen(true)}><Icon name="filter" /></button>
    </div>}>
    <section className="room-leaderboard room-board-new" aria-label="Результаты участников" data-sheet-gesture="ignore">
      {board && <details className="arena-advanced"><summary>Турнир · {board.split('\n')[0]}</summary>
        {table && entryId && <ContestPanel device={entryId} table={table}/>}
        <div style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{board.split('\n').slice(1).join('\n')}</div>
      </details>}
      <RoomSeriesNavigator ordinal={ordinal} choices={choices} onSeries={selectSeries} latest={automatic} onLatest={() => setSelected(null)} />
      <div className="room-scope room-board-mode design-segments" role="group" aria-label="Сортировка личного зачёта">
        <button type="button" aria-pressed={sort === 'total'} onClick={() => setSort('total')}>Общий результат</button>
        <button type="button" aria-pressed={sort === 'series'} onClick={() => setSort('series')}>За серию</button>
      </div>
      <div className="room-board-context">
        <button type="button" className="room-context-button" onClick={() => setFiltersOpen(true)}>
          {conditionFilter ? conditions.get(conditionFilter) : sameConditions ? 'Сопоставимые условия' : division === 'all' ? 'Все условия' : division === 'bow' ? 'По классам лука' : 'По классу и категории'}
          <Icon name="down" />
        </button>
        <span>{sort === 'total' ? 'До серии ' + (ordinal || '—') : 'Серия ' + (ordinal || '—')}</span>
      </div>
      {error && <small role="status" className="room-caption">{error}</small>}
      {shareStatus && <small role="status" className="room-caption">{shareStatus}</small>}
      {hasUnranked && <small className="room-caption room-board-hint">{hasIncomplete ? 'Неполные или несопоставимые результаты — без места.' : 'Несопоставимые результаты показаны без места.'}</small>}
      <div className="room-table-scroll room-classic-scroll room-board-scroll">
        <div className="room-board-column-labels" aria-hidden="true"><span>Участник</span><span>Очки · средний</span></div>
        {!history && <p className="room-board-empty">Получаем результаты…</p>}
        {history && !rows.length && <p className="room-board-empty">{filtersActive ? 'Нет сопоставимых результатов на этом срезе.' : 'Здесь появятся результаты участников.'}</p>}
        <ul className="room-board-list room-classic-cards">
          {rows.map((row, i) => {
            const cell = row.cells[sort], own = row.id === entryId;
            const missing = row.current === null && ordinal > 0;
            return <li key={row.id} data-own={own} data-room-member={row.id}>
              {division !== 'all' && (i === 0 || rows[i - 1].divisionKey !== row.divisionKey) &&
                <div className="room-division-label">{divisionName(row, division)}</div>}
              <button type="button" className="room-board-row" aria-label={'Мишень · ' + name(row)} onClick={() => setViewer({ initialId: row.id, ids: rows.map(person => person.id), ordinal, choices })}>
                <span className="room-board-rank" data-first={cell.place === 1 || undefined} aria-label={cell.place === null ? 'Без места' : 'Место ' + cell.place}>{cell.place ?? '—'}</span>
                <span className="room-board-name">
                  <span className="room-board-person"><strong>{name(row)}</strong>{own && row.name && <small>Вы</small>}</span>
                  <span className="room-board-bow">{bowName(row.bow)}{missing ? own && ordinal === myOpenSeries ? ' · Серия открыта' : ' · Серия не получена' : cell.hint === 'Неполный срез' ? ' · Неполный срез' : ''}</span>
                  {cell.arrows > 0 && <span className="room-board-meter"><span style={{ width: (cell.points ?? 0) / (cell.arrows * 10) * 100 + '%' }} /></span>}
                </span>
                <span className="room-board-result" data-testid={'room-classic-' + sort}>
                  <span className="room-board-score">{cell.points === null ? '—' : <><strong>{cell.points}</strong><span>/{cell.arrows * 10}</span></>}</span>
                  {cell.average !== null && <small>Ø {averageLabel(cell.average)}</small>}
                </span>
                <Icon name="right" />
              </button>
            </li>;
          })}
        </ul>
      </div>
      {viewer && history && <RoomTargetViewer history={history} ids={viewer.ids} initialId={viewer.initialId} ownId={entryId}
        ordinal={viewer.ordinal} choices={viewer.choices} conditionFilter={conditionFilter} onSeries={value => { setSelected(value); setViewer(current => current && { ...current, ordinal: value }); }}
        onClose={() => setViewer(undefined)} />}
    </section>
    {filtersOpen && <BottomSheet title="Сравнение результатов" onClose={() => setFiltersOpen(false)}>
      <div className="room-leaderboard-filters">
        <div className="room-filter-options" role="group" aria-label="Условия сравнения">
          <button type="button" aria-pressed={!sameConditions} onClick={() => setSameConditions(false)}><strong>Все участники</strong><small>Без места для несопоставимых результатов</small></button>
          <button type="button" aria-pressed={sameConditions} onClick={() => setSameConditions(true)}><strong>Сопоставимые условия</strong><small>Только участники одного сопоставимого зачёта</small></button>
        </div>
        <ChoicePicker label="Зачёт" value={division} options={[{ value: 'all', label: 'Все вместе' }, { value: 'bow', label: 'По классам лука' }, { value: 'category', label: 'По классу и категории' }]} onChange={value => setDivision(value as RoomDivision)} />
        {conditions.size > 0 && <ChoicePicker label="Условия" value={conditionFilter ?? ''} onChange={setCondition}
          options={[{ value: '', label: 'Все условия' }, ...[...conditions].map(([value, label]) => ({ value, label }))]} />}
        {filtersActive && <button type="button" className="room-pill" onClick={() => { setDivision('all'); setCondition(''); setSameConditions(false); }}>Сбросить</button>}
        <button type="button" className="primary" onClick={() => setFiltersOpen(false)}>Готово</button>
      </div>
    </BottomSheet>}
    {statusOpen && <BottomSheet title="Участники и обновление" onClose={() => setStatusOpen(false)}>
      <div className="room-leaderboard-filters"><p>{count} участников · {status}</p>
        {history?.receivedAt && <small>Получено {new Date(history.receivedAt).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })}</small>}
        {error && <p role="status">{error}</p>}
        {onRefresh && !finalizedAt && <button type="button" className="room-pill" disabled={refreshing} onClick={refreshSaved}>Обновить таблицу</button>}
        <button type="button" className="room-pill" onClick={() => { setStatusOpen(false); setHelpOpen(true); }}>Как работает комната</button>
      </div>
    </BottomSheet>}
    {helpOpen && <RoomHelp onClose={() => setHelpOpen(false)} />}
  </BottomSheet>;
}
