import { OrbitMark } from './OrbitMark.tsx';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { Conditions } from './conditions.ts';
import { formatAverage } from './preferences.ts';
import type { DiaryEntry } from './persistence.ts';
import { getTargetProfile, summarize } from './target.ts';
import { Icon } from './TrainingChrome.tsx';
import { ProfileAvatar } from './ProfileAvatar.tsx';
import { useTrainingPreferences } from './TrainingPreferences.tsx';
import { statisticVisible } from './statistics-visibility.ts';
import { progressConditionKey } from './progress-scoring.ts';
import { timelineDate } from './progress-timeline.ts';
import type { DiaryNote } from './diary-notes.ts';
import { homeInsight } from './home-insight.ts';
import { BottomSheet } from './BottomSheet.tsx';
import { ImportantNoteIcon } from './ImportantNoteMarker.tsx';
import { tournamentLinks, tournamentTitle, upcomingEvents, upcomingTournament } from './tournaments.ts';
import type { Tournament } from './tournaments.ts';
import './journal-shell.css';

const destinations = {
  home: 'Главная', history: 'История', progress: 'Прогресс', gallery: 'Галерея', equipment: 'Снаряжение',
} as const;

export type JournalTab = keyof typeof destinations;

const paths = {
  home: 'M3 10l9-7 9 7M5 9v12h5v-6h4v6h5V9',
  gallery: 'M3 4h18v16H3zM3 16l5-6 4 4 3-3 6 6M16 8h.01',
  history: 'M7 3h12v18H5V5m4 4h6m-6 4h6m-6 4h4',
  progress: 'M3 3v18h18M6 16l5-5 4 3 6-8',
  equipment: 'M6 2l6 3 3 4 1 3-1 3-3 4-6 3V2M3 12h19m-4-3 4 3-4 3',
  target: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM13 12a1 1 0 1 1-2 0 1 1 0 1 1 2 0Z',
  distance: 'M3 12h18M7 8l-4 4 4 4m10-8 4 4-4 4M3 4v2m18-2v2',
  arrow: 'M4 20 20 4m-7 0h7v7M4 15v5h5',
  calendar: 'M4 5h16v16H4zM8 3v4m8-4v4M4 10h16m-11 4h2m3 0h2m-7 3h2',
  trophy: 'M7 3h10v7a5 5 0 0 1-10 0V3ZM7 5H3v3a4 4 0 0 0 4 4m10-7h4v3a4 4 0 0 1-4 4M12 15v5m-4 1h8',
  start: 'M4 12h16m-7-7 7 7-7 7',
  edit: 'm4 16 12-12 4 4L8 20H4zm9-9 4 4',
  diameter: 'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0ZM4 20 20 4',
};

function JournalGlyph({ name }: { name: keyof typeof paths }) {
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d={paths[name]} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}

export function JournalShell({ tab, onTab, onSettings, onProfile, displayName, avatar, children, galleryAvailable = true }: {
  tab: JournalTab;
  galleryAvailable?: boolean;
  onTab: (tab: JournalTab) => void;
  onSettings?: () => void;
  onProfile?: () => void;
  displayName?: string;
  avatar?: string;
  children: ReactNode;
}) {
  const content = useRef<HTMLElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const marker = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => { if (content.current) content.current.scrollTop = 0; }, [tab]);
  useLayoutEffect(() => {
    const nav = navigation.current;
    const active = nav?.querySelector<HTMLElement>('[aria-current] .journal-navigation-icon');
    const indicator = marker.current;
    if (!nav || !active || !indicator) return;
    const move = () => {
      const frame = nav.getBoundingClientRect();
      if (!frame.width || !nav.offsetWidth) return;
      const scale = frame.width / nav.offsetWidth;
      const icon = active.getBoundingClientRect();
      Object.assign(indicator.style, {
        width: `${icon.width / scale}px`, height: `${icon.height / scale}px`,
        transform: `translate(${(icon.left - frame.left) / scale}px, ${(icon.top - frame.top) / scale}px)`,
      });
      nav.dataset.markerReady = 'true';
    };
    move();
    const observer = new ResizeObserver(move);
    observer.observe(nav);
    observer.observe(active);
    return () => observer.disconnect();
  }, [tab]);
  return <div className="journal-shell" data-tab={tab}>
    <header className="journal-topbar">
      <OrbitMark />
      <div className="journal-topbar-title">
        <h1>{tab === 'home' ? 'FableShot' : destinations[tab]}</h1>
        {tab === 'home' && <p>{displayName ? `Привет, ${displayName}` : 'Хорошего попадания'}</p>}
      </div>
      {onSettings && <button type="button" className="icon-button" data-testid="open-settings" aria-label="Настройки" onClick={onSettings}>
        <Icon name="settings" />
      </button>}
      {onProfile && <button type="button" className="icon-button" data-testid="open-profile" aria-label="Профиль" onClick={onProfile}>
        <ProfileAvatar picture={avatar} name={displayName} size={32} />
      </button>}
    </header>
    <main className="journal-content" ref={content}>{children}</main>
    <nav className="journal-navigation" style={{gridTemplateColumns: `repeat(${galleryAvailable?5:4}, minmax(0, 1fr))`}} aria-label="Разделы дневника" ref={navigation}>
      <span ref={marker} className="journal-navigation-marker" aria-hidden="true" />
      {(Object.keys(destinations) as JournalTab[]).filter(id => galleryAvailable || id !== 'gallery').map(id => <button type="button" key={id} onClick={() => onTab(id)}
        data-testid={`nav-${id}`} aria-current={tab === id ? 'page' : undefined}>
        <span className="journal-navigation-icon"><JournalGlyph name={id} /></span>
        <span>{destinations[id]}</span>
      </button>)}
    </nav>
  </div>;
}

function HomeConditions({ conditions, onEquipment }: { conditions: Conditions; onEquipment: () => void }) {
  const centimeters = (conditions.targetDiameterMm / 10).toLocaleString('ru-RU');
  const profile = getTargetProfile(conditions.targetProfileId)?.title.replace(/^(Indoor|\d+ см) · /u, '');
  const distance = `${conditions.distanceMeters.toLocaleString('ru-RU')} м`;
  const equipment = conditions.equipment;
  const diameter = equipment?.arrows.diameterMm;
  return <dl className="journal-home-conditions" data-testid="home-conditions-grid">
    <div><dt><JournalGlyph name="target" /><span className="sr-only">Мишень</span></dt><dd>{centimeters} см{profile && ` · ${profile}`}</dd></div>
    <div><dt><JournalGlyph name="distance" /><span className="sr-only">Дистанция</span></dt><dd>{distance}</dd></div>
    {equipment && <div><dt><JournalGlyph name="equipment" /><span className="sr-only">Комплект</span></dt>
      <dd className="home-kit-info"><span>{equipment.name}</span>
        {diameter != null && <button type="button" className="home-arrow-diameter" onClick={onEquipment}
          aria-label={`Диаметр стрелы ${diameter} мм`} title="Диаметр стрелы задаётся в снаряжении">
          <JournalGlyph name="diameter" />{`${diameter.toLocaleString('ru-RU')} мм`}
        </button>}
      </dd></div>}
  </dl>;
}

const briefDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
const fullDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long' });

type PracticeWindow = { first: number; last: number };

function PracticeTimelineViewport({ count, render }: { count: number; render: (visible: PracticeWindow) => ReactNode }) {
  const [visible, setVisible] = useState<PracticeWindow>({ first: 0, last: count });
  const frame = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!viewport.current) return;
    const wrapper = frame.current!;
    const scroll = viewport.current;
    let atNewest = true;
    let pendingFrame = 0;
    function update() {
      const extent = scroll.scrollWidth - scroll.clientWidth;
      atNewest = extent - scroll.scrollLeft <= 2;
      wrapper.dataset.scrollable = String(extent > 2);
      scroll.tabIndex = extent > 2 ? 0 : -1;
      wrapper.style.setProperty('--position', String(extent > 0 ? Math.max(0, Math.min(1, scroll.scrollLeft / extent)) : 0));
      // All timeline cells have the same width. A point enters the scale when its center enters the viewport.
      const cell = scroll.querySelector('.journal-timeline-entry')?.getBoundingClientRect();
      if (!cell?.width) return;
      const frame = scroll.getBoundingClientRect();
      const center = cell.left + cell.width / 2;
      const first = Math.max(0, Math.min(count - 1, Math.ceil((frame.left - center - .5) / cell.width)));
      const last = Math.min(count, Math.max(first + 1, Math.floor((frame.right - center + .5) / cell.width) + 1));
      setVisible(previous => previous.first === first && previous.last === last ? previous : { first, last });
    }
    function onScroll() {
      if (!pendingFrame) pendingFrame = requestAnimationFrame(() => { pendingFrame = 0; update(); });
    }
    const resize = new ResizeObserver(() => {
      if (atNewest) scroll.scrollLeft = scroll.scrollWidth;
      update();
    });
    scroll.scrollLeft = scroll.scrollWidth;
    update();
    resize.observe(scroll);
    scroll.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(pendingFrame);
      resize.disconnect();
      scroll.removeEventListener('scroll', onScroll);
    };
  }, [count]);
  return <div className="journal-timeline-frame" ref={frame}>
    <h2>Твоя недавняя практика</h2>
    <small>Средний балл по тренировкам</small>
    {count > 0 ? <div className="journal-timeline-viewport" ref={viewport} role="region" aria-label="Шкала недавних тренировок"
      data-testid="home-practice-viewport">
      {render(visible)}
    </div> : <p data-testid="home-practice-empty">Пока нет завершённых тренировок со стрелами и известной датой.</p>}
  </div>;
}

function PracticeTimeline({ recent, onOpen, tournamentIds }: { recent: readonly DiaryEntry[]; onOpen: (id: string) => void; tournamentIds: ReadonlySet<string> }) {
  const { preferences } = useTrainingPreferences();
  const showResult = statisticVisible(preferences, 'result');
  const showVolume = statisticVisible(preferences, 'volume');
  if (!statisticVisible(preferences, 'average')) return null;
  const today = new Intl.DateTimeFormat('sv-SE').format(new Date());
  const ordered = recent
    .flatMap(entry => {
      const localDate = timelineDate(entry);
      if (!localDate || localDate > today || entry.practice.savedAt === null ||
        !entry.practice.rounds.some(round => round.series.some(series => series.shots.length > 0))) return [];
      return [{ ...entry, localDate, date: new Date(`${localDate}T12:00:00`) }];
    })
    .sort((left, right) => left.localDate.localeCompare(right.localDate) ||
      Date.parse(left.startedAt) - Date.parse(right.startedAt) || left.id.localeCompare(right.id));
  const points = ordered.map(entry => {
    const series = entry.practice.rounds.flatMap(round => round.series).filter(item => item.shots.length);
    const shots = series.flatMap(item => item.shots);
    const keys = new Set(series.map(item => progressConditionKey(item.conditions)));
    const distances = new Set(series.map(item => item.conditions.distanceMeters));
    const distance = distances.size === 1 ? `${series[0].conditions.distanceMeters.toLocaleString('ru-RU')} м` : 'Разные дистанции';
    const result = summarize(shots);
    return { entry, key: keys.size === 1 ? keys.values().next().value : null, distance, result, count: shots.length };
  });
  const timeline = ({ first, last }: PracticeWindow) => {
    const values = points.slice(first, last).map(point => point.result.average!);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = Math.max(.2, max - min);
    const midpoint = (min + max) / 2;
    const heights = points.map(point => {
      const position = .5 + (midpoint - point.result.average!) / span;
      return 27 + 80 * Math.max(0, Math.min(1, position));
    });
    return <ol className="journal-timeline" data-testid="home-practice-horizontal" aria-label="Тренировки от старых к новым">
      {points.map(({ entry, key, distance, result, count }, index) => {
        const average = formatAverage(result.average, preferences.averageHundredths);
        const tournament = tournamentIds.has(entry.id);
        const description = [distance, 'средний ' + average, showResult && result.points + '/' + result.maximum,
          showVolume && count + ' стрел'].filter(Boolean).join(', ');
        return <li key={entry.id} className="journal-timeline-entry" style={{ '--point-y': heights[index] / 120 } as CSSProperties}>
          {index > 0 && <svg aria-hidden="true" viewBox="0 0 100 120" preserveAspectRatio="none">
            <line x1="0" x2="100" y1={heights[index - 1]} y2={heights[index]} vectorEffect="non-scaling-stroke"
              strokeDasharray={key && key === points[index - 1].key ? undefined : '4 4'} />
          </svg>}
          <button type="button" data-testid="home-practice-session" onClick={() => onOpen(entry.id)}
            data-tournament={tournament || undefined}
            aria-label={`Открыть ${tournament ? 'турнир' : 'тренировку'}, ${fullDate.format(entry.date)}. ${description}`}>
            <strong>{average}</strong>
            <time dateTime={entry.localDate}>{briefDate.format(entry.date).replace(/\.$/u, '')}</time>
          </button>
        </li>;
      })}
    </ol>;
  };
  return <section className="journal-home-card journal-home-practice" data-testid="home-week">
    <PracticeTimelineViewport key={`${ordered.length}:${ordered.at(-1)?.id}`} count={points.length} render={timeline} />
  </section>;
}

function HomeRankGap({ points, averageGap }: { points: number; averageGap: number | null }) {
  return <span className="home-insight-rank-score">
    <b>{points} оч.</b>{' '}
    {averageGap !== null && <span className="home-insight-rank-average">+{formatAverage(averageGap, true)} к среднему</span>}
  </span>;
}

function HomeInsightCard({ recent, notes, today, onOpen, onProgress }: {
  recent: readonly DiaryEntry[]; notes: readonly DiaryNote[]; today: string;
  onOpen: (id: string) => void; onProgress: () => void;
}) {
  const { preferences } = useTrainingPreferences();
  const insight = useMemo(() => homeInsight(recent, notes, preferences, today), [recent, notes, preferences, today]);
  const [detail, setDetail] = useState(false);
  if (insight.kind === 'empty') return <section className="journal-home-card journal-home-insight" data-testid="home-insight" data-kind="empty">
    <span className="home-insight-symbol"><ImportantNoteIcon active size={24} /></span>
    <div className="home-insight-copy"><small>Твои открытия</small><strong>Не потеряй удачное наблюдение</strong>
      <span>Отмечай полезные заметки лампочкой — они появятся здесь.</span></div>
  </section>;
  const note = insight.kind === 'note' ? insight : null;
  const change = note?.change;
  const signed = (value: number) => (value > 0 ? '+' : '') + formatAverage(value, preferences.averageHundredths);
  return <>
    <button type="button" className="journal-home-card journal-home-insight" data-testid="home-insight" data-kind={insight.kind}
      onClick={() => setDetail(true)}>
      {insight.kind !== 'record' && <span className="home-insight-symbol">{note ? <ImportantNoteIcon active size={24} /> : <Icon name="podium" />}</span>}
      <span className="home-insight-copy">
        {insight.kind === 'rank' ? <span className="home-insight-rank-heading">
          <strong>{insight.title}</strong>
          <HomeRankGap points={insight.gap} averageGap={insight.averageGap} />
        </span> : <>{note && <small>Последнее важное замечание</small>}<strong>{insight.title}</strong></>}
        {change && <span className="home-insight-measure">
          <span>Средний после замечания</span><b data-tone={change.difference > 0 ? 'positive' : 'negative'}>{signed(change.difference)}</b>
        </span>}
        {insight.kind === 'record' && <span className="home-insight-measure"><span><strong>{insight.points}</strong>/{insight.maximum}</span><b data-tone="positive">+{insight.improvement} оч.</b></span>}
      </span>
      <Icon name="right" />
    </button>
    {detail && insight.kind !== 'note' && <BottomSheet title={insight.title} tag="home-insight-detail" onClose={() => setDetail(false)}>
      <div className="home-insight-summary-sheet">
        <p className="home-insight-summary-context">{insight.context}</p>
        <dl className="home-insight-summary-metrics">
          <div>
            <dt>{insight.kind === 'rank' ? 'Результат / порог' : 'Результат'}</dt>
            <dd>{insight.kind === 'rank' ? insight.score : `${insight.points}/${insight.maximum}`}</dd>
          </div>
          <div>
            <dt>{insight.kind === 'rank' ? 'Не хватает' : 'Улучшение'}</dt>
            <dd>{insight.kind === 'rank'
              ? <HomeRankGap points={insight.gap} averageGap={insight.averageGap} />
              : <>+{insight.improvement} оч.</>}</dd>
          </div>
        </dl>
        <button type="button" className="primary home-insight-summary-open" onClick={() => { setDetail(false); onOpen(insight.entryId); }}>Открыть тренировку</button>
      </div>
    </BottomSheet>}
    {detail && note && <BottomSheet title="Важное замечание" tag="home-insight-detail" onClose={() => setDetail(false)}>
      <div className="home-insight-detail"><small>{note.note.localDate.split('-').reverse().join('.')}</small>
        <p>{note.note.body.trim() || note.title}</p>
        {[note.note.place, note.note.feeling, note.note.conditions, note.note.tags.join(', ')].filter(Boolean).map((text, index) => <p key={index}>{text}</p>)}
        {change && <><strong>{formatAverage(change.before, preferences.averageHundredths)} → {formatAverage(change.after, preferences.averageHundredths)}</strong>
          <p>Сопоставимые условия: {change.conditions}. Изменение после замечания, не доказательство его влияния.</p>
          {statisticVisible(preferences, 'volume') && <p>До / после: {change.beforeCount} / {change.afterCount} {change.scope === 'series' ? 'серий' : 'тренировок'}.</p>}</>}
      </div>
      {note.entryId && <button type="button" className="primary" onClick={() => { setDetail(false); onOpen(note.entryId!); }}>Открыть тренировку</button>}
      {change && <button type="button" className="text-action" onClick={() => { setDetail(false); onProgress(); }}>Открыть прогресс</button>}
    </BottomSheet>}
  </>;
}

const QuickArena = lazy(() => import('./ArenaScreen.tsx').then(module => ({ default: module.ArenaScreen })));
const quickModeKey = 'app.fableshot.home-quick-mode.v1';
type QuickMode = 'group' | 'arena';

function HomeQuickAction({ onTarget,onGroup,entries,onHosted }: { onTarget?:(event:string)=>void; onHosted?:import('./competition-history.ts').OnHosted; entries:readonly DiaryEntry[]; onGroup?: () => void }) {
  const { preferences } = useTrainingPreferences();
  const [stored, setStored] = useState<QuickMode>(() => {
    try { return localStorage.getItem(quickModeKey) === 'arena' ? 'arena' : 'group'; }
    catch { return 'group'; }
  });
  const mode = onGroup ? stored : 'arena';
  const [choose, setChoose] = useState(false);
  const [arena, setArena] = useState(false);
  const press = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const suppress = useRef(false);
  const clear = () => window.clearTimeout(timer.current);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  function select(next: QuickMode) {
    if (next === 'group' && !onGroup) return;
    if (next !== mode && preferences.haptics) navigator.vibrate?.(12);
    setStored(next);
    try { localStorage.setItem(quickModeKey, next); } catch { /* selection still works in memory */ }
  }
  function toggle() { if (onGroup) select(mode === 'group' ? 'arena' : 'group'); }
  const label = mode === 'group' ? 'Групповая тренировка' : 'Провести турнир';
  return <>
    <button type="button" className="journal-home-mini journal-home-quick" data-testid={mode === 'group' ? 'home-group-room' : 'home-arena'}
      data-mode={mode} aria-label={label} aria-haspopup={mode === 'arena' ? 'dialog' : undefined}
      aria-description={onGroup ? 'Свайп вверх или вниз переключает режим. Долгое нажатие открывает выбор.' : undefined}
      aria-keyshortcuts={onGroup ? 'ArrowUp ArrowDown' : undefined}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        clear(); suppress.current = false;
        press.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
        if (onGroup) {
          event.currentTarget.setPointerCapture(event.pointerId);
          timer.current = window.setTimeout(() => {
            if (!press.current || press.current.moved) return;
            suppress.current = true; setChoose(true);
          }, 500);
        }
      }}
      onPointerMove={event => {
        const start = press.current;
        if (!start || start.id !== event.pointerId) return;
        const dx = event.clientX - start.x, dy = event.clientY - start.y;
        if (Math.hypot(dx, dy) > 10) { clear(); start.moved = true; suppress.current = true; }
      }}
      onPointerUp={event => {
        clear();
        const start = press.current; press.current = null;
        if (!start || start.id !== event.pointerId || !onGroup) return;
        const dx = event.clientX - start.x, dy = event.clientY - start.y;
        if (Math.abs(dy) >= 24 && Math.abs(dy) > 1.4 * Math.abs(dx)) { suppress.current = true; toggle(); }
      }}
      onPointerCancel={() => { clear(); press.current = null; suppress.current = true; }}
      onLostPointerCapture={() => { clear(); press.current = null; }}
      onContextMenu={event => { if (onGroup) { event.preventDefault(); clear(); suppress.current = true; setChoose(true); } }}
      onKeyDown={event => {
        if (onGroup && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) { event.preventDefault(); toggle(); }
      }}
      onClick={event => {
        if (event.detail !== 0 && suppress.current) { suppress.current = false; return; }
        if (mode === 'group') onGroup?.(); else setArena(true);
      }}>
      <span className="journal-home-quick-glyph" key={mode}>{mode === 'group' ? <Icon name="group" /> : <JournalGlyph name="trophy" />}</span>
      {onGroup && <span className="journal-home-quick-dots" aria-hidden="true"><i data-selected={mode === 'group'} /><i data-selected={mode === 'arena'} /></span>}
    </button>
    {choose && onGroup && <BottomSheet title="Быстрый доступ" onClose={() => setChoose(false)} tag="home-quick-choice">
      <div className="journal-home-quick-choices">
        {(['group', 'arena'] as const).map(item => <button key={item} type="button" aria-pressed={mode === item}
          onClick={() => { select(item); setChoose(false); }}>
          {item === 'group' ? <Icon name="group" /> : <JournalGlyph name="trophy" />}
          {item === 'group' ? 'Групповая тренировка' : 'Провести турнир'}
        </button>)}
      </div>
    </BottomSheet>}
    {arena && <Suspense fallback={null}><QuickArena onTarget={onTarget} onHosted={onHosted} entries={entries} close={() => setArena(false)} /></Suspense>}
  </>;
}

export function JournalHome({ active, paused, onTarget,onHosted, roomEntries, recent, notes, conditions, needsEquipment, onStart, onConditions, onOpen, onGroup, onEquipment,
  tournaments, activeId, onTournament, onProgress }: {
  onTarget?:(event:string)=>void;
  onHosted?:import('./competition-history.ts').OnHosted;
  roomEntries?:readonly DiaryEntry[];
  active: boolean;
  paused?: boolean;
  recent: readonly DiaryEntry[];
  notes: readonly DiaryNote[];
  conditions: Conditions;
  needsEquipment: boolean;
  onStart: () => void;
  onConditions: () => void;
  onEquipment: () => void;
  onOpen: (id: string) => void;
  onGroup?: () => void;
  onProgress: () => void;
  tournaments: readonly Tournament[];
  activeId?: string;
  onTournament: (item: NonNullable<ReturnType<typeof upcomingTournament>>) => void;
}) {
  const localDay = () => new Intl.DateTimeFormat('sv-SE').format(new Date());
  const [today, setToday] = useState(localDay);
  useEffect(() => {
    const refresh = () => setToday(localDay());
    const interval = window.setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => { window.clearInterval(interval); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); };
  }, []);
  const upcoming = upcomingEvents(tournaments, today, activeId);
  const tournament = upcoming[0];
  const currentEvents=upcoming.filter(t=>!t.days);
  const [chooseEvent,setChooseEvent]=useState(false);

  return <div className="journal-home" data-testid="home-screen" data-has-tournament={!!tournament}>
    <section className="journal-home-hero" data-active={active} data-testid="home-hero">
      {orbitRibbon}
      <p className="journal-home-eyebrow" hidden>{active ? 'В процессе' : 'Время для себя'}</p>
      <h2>{active ? 'Продолжим тренировку?' : 'Привычная тренировка'}</h2>
      <HomeConditions conditions={conditions} onEquipment={onEquipment} />
      <div className="journal-home-training-actions">
        <button type="button" className="journal-home-mini" data-testid="home-change-conditions"
          aria-label={paused ? 'Новая тренировка' : 'Изменить условия'} onClick={onConditions}><JournalGlyph name="edit" /></button>
        <button type="button" className="primary journal-home-primary" data-testid="home-start-training" onClick={needsEquipment ? onConditions : onStart}>
          {active ? 'Продолжить тренировку' : needsEquipment ? 'Выбрать снаряжение' : 'Начать'}<JournalGlyph name="start" />
        </button>
        <HomeQuickAction onTarget={onTarget} onHosted={onHosted} entries={roomEntries??recent} onGroup={onGroup} />
      </div>
    </section>
    {tournament && <button type="button" className="journal-home-card journal-upcoming" onClick={() => currentEvents.length>1?setChooseEvent(true):onTournament(tournament)}>
      <Icon name="trophy" />
      <span><small>Ближайший турнир</small><strong>{currentEvents.length>1?'Сегодня · '+currentEvents.length:tournamentTitle(tournament.item)}</strong></span>
      <b>{tournament.days ? <>{tournament.days}<small>{new Intl.PluralRules('ru').select(tournament.days) === 'one' ? 'день' :
        new Intl.PluralRules('ru').select(tournament.days) === 'few' ? 'дня' : 'дней'}</small></> : currentEvents.length>1?'Выбрать':tournament.canContinue ? 'Продолжить' : 'Начать'}</b>
    </button>}
    {chooseEvent && <BottomSheet title="Турниры сегодня" onClose={()=>setChooseEvent(false)}>
      {currentEvents.map(t=><button type="button" className="text-action" key={t.item.id} onClick={()=>{
        setChooseEvent(false); onTournament(t);
      }}>{tournamentTitle(t.item)} · {t.canContinue?'Продолжить':'Начать'}</button>)}
    </BottomSheet>}
    <HomeInsightCard recent={recent} notes={notes} today={today} onOpen={onOpen} onProgress={onProgress} />
    <PracticeTimeline recent={recent} onOpen={onOpen} tournamentIds={new Set(tournamentLinks(tournaments).keys())} />
  </div>;
}

const orbitRibbon = (
  <svg className="orbit-ribbon" viewBox="0 0 390 340" preserveAspectRatio="none" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="silkLine" x1=".2" y1="1" x2=".82" y2="0">
        <stop stopColor="var(--orbit-gleam)" stopOpacity="0" />
        <stop offset=".34" stopColor="var(--orbit-gleam)" stopOpacity=".12" />
        <stop offset=".61" stopColor="var(--orbit-lineLight)" stopOpacity=".91" />
        <stop offset=".78" stopColor="var(--orbit-frost)" stopOpacity=".76" />
        <stop offset=".97" stopColor="var(--orbit-gleam)" stopOpacity="0" />
      </linearGradient>
    </defs>
    {Array.from({ length: 31 }, (_, i) => <path key={i} pathLength="1"
      d={`M ${162+3*i} 318 C ${388+2*i} ${177-1.5*i}, ${189+5*i} ${122-1.4*i}, ${489-2*i} ${12+i*4}`}
      stroke="url(#silkLine)" strokeWidth={i === 0 || i === 14 ? 1.6 : .7} opacity={.88 - i * .019} />)}
  </svg>
);
