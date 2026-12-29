import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { DiaryEntry } from './persistence.ts';
import { tournamentLinks, type Tournament } from './tournaments.ts';
import { tournamentView } from './tournament-stages.ts';
import { formatAverage } from './preferences.ts';
import { useTrainingPreferences } from './TrainingPreferences.tsx';
import { BottomSheet } from './ConditionsScreen.tsx';
import { availableTimelineMetrics, DEFAULT_PROGRESS_FILTERS, filterProgressEntries, localToday, progressPeriodRange, progressFilterOptions, summarizeProgress, TIMELINE_METRICS, timelineComparison, timelineDate } from './progress-timeline.ts';
import { chartLabel, chartScale, chartWindowSegment, rankAverageScale } from './chart-metrics.ts';
import { progressTone } from './progress-scoring.ts';
import type { ProgressFilters, ProgressPeriod, TimelineGroup, TimelineMetric } from './progress-timeline.ts';
import { ChoicePicker } from './ChoicePicker.tsx';
import { StatisticRules } from './StatisticRules.tsx';
import { nearestChartNote, useChartScrub } from './useChartScrub.ts';
import { importantNoteTitle } from './diary-notes.ts';
import type { DiaryNote } from './diary-notes.ts';
import { ImportantNoteIcon, ImportantNoteMarker } from './ImportantNoteMarker.tsx';
import './progress-timeline.css';

const DAY = 86_400_000;
const dateLabel = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
const fullDate = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
const label = (day: number, full = false) => (full ? fullDate : dateLabel).format(new Date(Math.floor(day) * DAY));
function TimelinePlot({ group: source, metric, onOpen, selectedId, onSelect, focusId, tournamentIds, showNotes, selectedNoteId, onSelectNote }: {
  group: TimelineGroup; metric: TimelineMetric; onOpen: (id: string) => void; tournamentIds: ReadonlySet<string>;
  selectedId: string | null; onSelect: (id: string) => void; focusId: string | null; showNotes: boolean;
  selectedNoteId: string | null; onSelectNote: (id: string) => void;
}) {
  const { preferences } = useTrainingPreferences();
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320), [scrollLeft, setScrollLeft] = useState(0);
  const group = useMemo(() => ({ ...source, points: source.points.map((point, index) => ({ ...point, x: index + .5 })) }), [source]);
  const [openNotes, setOpenNotes] = useState<DiaryNote[] | null>(null);
  const notesAt = (point: TimelineGroup['points'][number]) => showNotes ? point.importantNotes ?? [] : [];
  const points = group.points.filter(point => point.values[metric] !== null);
  const selectable = group.points.filter(point => point.values[metric] !== null || notesAt(point).length);
  const windowSize = Math.min(6, Math.max(1, group.points.length));
  const trackWidth = Math.max(width, group.points.length / windowSize * width);
  const start = scrollLeft / width * windowSize, end = start + windowSize;
  const visible = selectable.filter(point => point.x >= start && point.x <= end);
  const compatible = (point: TimelineGroup['points'][number], prior: TimelineGroup['points'][number]) =>
    (group.comparable || !!point.comparisonKey && point.comparisonKey === prior.comparisonKey) &&
    (metric !== 'rank' || point.rank?.exercise.id === prior.rank?.exercise.id);
  let sum = 0, count = 0;
  const cumulative = group.points.map((point, index) => {
    const value = point.values[metric], prior = group.points[index - 1];
    const joins = !!(prior && prior.values[metric] !== null && compatible(point, prior));
    if (!joins) { sum = 0; count = 0; }
    if (value === null) return null;
    const weight = metric === 'rank' ? point.rank!.entered : metric === 'average' || metric.endsWith('Share') ? point.arrows : 1;
    sum += value * weight; count += weight;
    return count ? { value: sum / count, joins } : null;
  });
  // Scale from the actual displayed observations and displayed lines, not the
  // complete filtered history. The cumulative guide may legitimately include
  // older observations, but only its visible, connected segments affect scale.
  const visibleSegments = group.points.flatMap((point, index) => {
    const prior = group.points[index - 1];
    const value = point.values[metric], before = prior?.values[metric];
    if (!prior || before == null || value === null) return [];
    const segment = chartWindowSegment({ x: prior.x, value: before }, { x: point.x, value }, start, end);
    return segment ? [{ ...segment, comparable: compatible(point, prior) }] : [];
  });
  const visibleGuideValues = cumulative.flatMap((point, index) => {
    const previous = cumulative[index - 1];
    if (!point?.joins || !previous || group.points[index - 1].x < start || group.points[index].x > end) return [];
    return [previous.value, point.value];
  });
  const edgeNoteValues = group.points.flatMap((point, index) => {
    if (!notesAt(point).length || point.values[metric] === null) return [];
    const next = group.points[index + 1];
    const noteX = next ? (point.x + next.x) / 2 : point.x + Math.min(.25, 18 / width * windowSize);
    const nextValue = next?.values[metric];
    return noteX >= start && noteX <= end ? [nextValue == null ? point.values[metric]! : (point.values[metric]! + nextValue) / 2] : [];
  });
  const chartValues = [
    ...visible.flatMap(point => point.values[metric] === null ? [] : [point.values[metric]!]),
    ...visibleSegments.flatMap(segment => [segment.first.value, segment.last.value]),
    ...visibleGuideValues,
    ...edgeNoteValues,
  ];
  const exercises = new Map(visible.flatMap(point => point.rank ? [[point.rank.exercise.id, point.rank.exercise] as const] : []));
  const rankAxis = metric === 'rank' ? rankAverageScale(chartValues, exercises.size === 1 ? exercises.values().next().value : undefined) : null;
  const { lower, upper, ticks } = rankAxis ?? chartScale(chartValues, metric);
  const axisTicks = ticks.length > 5
    ? ticks.filter((_, index) => index === 0 || index === ticks.length - 1 || index % Math.ceil(ticks.length / 4) === 0) : ticks;
  const selected = visible.find(point => point.id === selectedId) ?? visible.at(-1);
  const selectedNotePoint = group.points.find(point => point.id === selectedNoteId);
  const selectedNotes = selectedNotePoint ? notesAt(selectedNotePoint) : [];
  const definition = TIMELINE_METRICS.find(item => item.key === metric)!;
  const x = (index: number) => index / windowSize * width;
  const baselineY = 148;
  const y = (value: number) => baselineY - (value - lower) / (upper - lower) * (baselineY - 20);
  const noteMarkers = showNotes ? group.points.flatMap((point, index) => {
    const items = notesAt(point), next = group.points[index + 1];
    if (!items.length) return [];
    const pointX = x(point.x);
    const value = point.values[metric], nextValue = next?.values[metric];
    const pointY = value === null ? baselineY : y(value);
    return [{ point, items, pointX,
      x: next ? x((point.x + next.x) / 2) : pointX + Math.min(18, x(.25)),
      y: value !== null && nextValue != null ? (pointY + y(nextValue)) / 2 : pointY,
    }];
  }) : [];
  const selectionX = noteMarkers.find(marker => marker.point.id === selectedNoteId)?.x
    ?? (selected ? x(selected.x) : undefined);
  const segments = visibleSegments.map(({ first, last, comparable }) => ({
    d: `M ${x(first.x)} ${y(first.value)} L ${x(last.x)} ${y(last.value)}`, comparable,
  }));
  const comparablePath = segments.filter(segment => segment.comparable).map(segment => segment.d).join(' ');
  // Scores are still chronological observations when the class is unknown or
  // conditions change. A dashed link is descriptive, not a comparable trend.
  const historyPath = group.comparable ? '' : segments.filter(segment => !segment.comparable).map(segment => segment.d).join(' ');
  const guide = cumulative.map((point, i) => {
    if (!point) return '';
    const current = group.points[i];
    if (current.x < start || current.x > end) return '';
    const previous = group.points[i - 1];
    const before = cumulative[i - 1];
    if (!point.joins || !before || previous.x < start) return `M ${x(current.x)} ${y(point.value)}`;
    const middle = (x(previous.x) + x(current.x)) / 2;
    return `C ${middle} ${y(before.value)} ${middle} ${y(point.value)} ${x(current.x)} ${y(point.value)}`;
  }).join(' ');
  function format(value: number) {
    return metric === 'rank' || metric === 'average' ? formatAverage(value, preferences.averageHundredths) :
      value.toLocaleString('ru-RU', { maximumFractionDigits: metric === 'cg3' ? 2 : 1 });
  }
  const pointLabel = (point: TimelineGroup['points'][number]) => point.values[metric] === null ? '—' : metric === 'rank'
    ? point.rank?.pace?.label ?? '—' : format(point.values[metric]!);
  const axisLabel = (value: number) => rankAxis?.thresholds.find(threshold => threshold.average === value)?.label ?? format(value);
  useLayoutEffect(() => {
    const node = scroller.current; if (!node) return;
    const measure = () => setWidth(Math.max(1, node.clientWidth));
    measure();
    const observer = new ResizeObserver(measure); observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const restoredPoint = useRef(selectedId);
  useLayoutEffect(() => {
    const node = scroller.current; if (!node) return;
    const restored = selectable.find(point => point.id === restoredPoint.current);
    node.scrollLeft = restored ? Math.max(0, x(restored.x) - width / 2) : Math.max(0, trackWidth - width);
    setScrollLeft(node.scrollLeft);
  }, [width, trackWidth, metric, points.at(-1)?.id]);
  useLayoutEffect(() => {
    const node = scroller.current;
    const point = selectable.find(point => point.id === focusId);
    if (node && point) node.scrollLeft = x(point.x) - width / 2;
  }, [focusId]);
  function scroll(direction: number) {
    const node = scroller.current; if (!node) return;
    node.scrollLeft += direction * 8;
    setScrollLeft(node.scrollLeft);
  }
  const scrub = useChartScrub<HTMLDivElement>(clientX => {
    const node = scroller.current;
    if (!node || !selectable.length) return;
    const position = clientX - node.getBoundingClientRect().left + node.scrollLeft;
    const nearest = selectable.reduce((best, point) => Math.abs(x(point.x) - position) < Math.abs(x(best.x) - position) ? point : best);
    const note = nearestChartNote(position, x(nearest.x), noteMarkers);
    if (note) onSelectNote(note.point.id);
    else onSelect(nearest.id);
  }, scroll);
  return <>
    <div className="progress-timeline-range" data-testid="progress-trend-range">{visible.length ? `${label(visible[0].day, true)} — ${label(visible.at(-1)!.day, true)}` : 'Нет измерений в этом отрезке'}</div>
    <div className="progress-timeline-plot">
      <div className="progress-timeline-scale" aria-hidden="true">{axisTicks.map(value => <span key={value}
        style={{ top: y(value) }}>{axisLabel(value)}</span>)}</div>
      <div className="progress-timeline-scroll" ref={scroller} tabIndex={0} role="region" aria-label={`График: ${definition.label}. Стрелки влево и вправо выбирают тренировку.`}
        {...scrub}
        data-testid="progress-trend-chart" data-scale-lower={lower} data-scale-upper={upper} onScroll={event => setScrollLeft(event.currentTarget.scrollLeft)}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const index = selected ? selectable.indexOf(selected) : selectable.length;
          const next = selectable[index + (event.key === 'ArrowLeft' ? -1 : 1)];
          if (next) {
            onSelect(next.id);
            event.currentTarget.scrollLeft = x(next.x) - width / 2;
          }
        }}>
        <svg className="progress-timeline-svg" width={trackWidth} height="184" viewBox={`0 0 ${trackWidth} 184`} role="group" aria-label={definition.label}>
          {axisTicks.map(value => <line key={value} x1="0" x2={trackWidth} y1={y(value)} y2={y(value)} className="progress-timeline-grid" />)}
          {guide.includes('C ') && <path className="progress-cumulative-line" d={guide} />}
          {historyPath && <path className="progress-history-line" d={historyPath} />}
          {comparablePath && <path className="progress-timeline-line" pathLength="1" d={comparablePath} />}
          {selectionX !== undefined && <line className="chart-selection-line" x1={selectionX} x2={selectionX} y1={20} y2={baselineY} />}
          {visible.filter(point => point.values[metric] !== null).map(point => {
            const cy = y(point.values[metric]!);
            return <g key={point.id} data-tournament={tournamentIds.has(point.sessionId) || undefined} role="button" tabIndex={0}
              aria-label={`${tournamentIds.has(point.sessionId) ? 'Турнир · ' : ''}${label(point.day, true)} · ${point.title} · ${pointLabel(point)} ${definition.unit}`}
              aria-pressed={selected?.id === point.id}
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(point.id); } }}>
              <circle cx={x(point.x)} cy={cy} r="14" className="progress-timeline-hit" />
              <circle data-testid="progress-result-point" cx={x(point.x)} cy={cy}
                r={tournamentIds.has(point.sessionId) ? (selected?.id === point.id ? 6 : 5) : (selected?.id === point.id ? 5 : 3.5)}
                className={selected?.id === point.id ? 'progress-timeline-dot selected' : 'progress-timeline-dot'} />
            </g>;
          })}
          {group.points.filter(point => point.x >= start && point.x <= end).map(point => <text key={point.id} x={x(point.x)} y="175" textAnchor="middle">{Math.floor(point.x) + 1}</text>)}
          {noteMarkers.filter(marker => marker.x >= scrollLeft && marker.x <= scrollLeft + width).map(({ point, items, pointX, x: markerX, y: markerY }) =>
            <ImportantNoteMarker key={point.id} x={markerX} y={markerY} distance={markerX - pointX} testId="progress-important-point"
              label={`После тренировки «${point.title}» · ${items.map(importantNoteTitle).join(' · ')}`}
              selected={selectedNoteId === point.id} onSelect={() => onSelectNote(point.id)} />)}
        </svg>
      </div>
    </div>
    <div className="progress-timeline-selected" data-tournament={!selectedNotes.length && !!selected && tournamentIds.has(selected.sessionId) || undefined} aria-live="polite" data-testid="progress-trend-value">
      {selectedNotes.length > 0 ? <button type="button" className="important-note-reading" data-testid="progress-important-reading" onClick={() => setOpenNotes(selectedNotes)}>
        <ImportantNoteIcon size={15} /><strong>{importantNoteTitle(selectedNotes[0])}{selectedNotes.length > 1 ? ` · +${selectedNotes.length - 1}` : ''}</strong></button>
      : selected ? <><span><time dateTime={selected.date}>{label(selected.day, true)}</time><small>{selected.title}</small></span>
        <strong data-progress-tone={metric === 'progress' && selected.values.progress !== null ? progressTone(selected.values.progress) : undefined}>
          {metric === 'progress' && selected.values.progress! > 0 ? '+' : ''}{pointLabel(selected)} <small>{definition.unit}</small>
        </strong>
        <button type="button" className="text-action progress-open-training" onClick={() => onOpen(selected.sessionId)}>Открыть тренировку</button>
      </> : <span>В этом отрезке нет результатов. Пролистай график к тренировкам.</span>}
    </div>
    {openNotes && <BottomSheet title="Важные заметки" onClose={() => setOpenNotes(null)}>{openNotes.map(note => <div key={note.id} className="important-note-detail"><strong>{importantNoteTitle(note)}</strong><p>{[note.body, note.place, note.feeling, note.conditions, note.tags.join(', ')].filter(value => value.trim()).join('\n')}</p></div>)}</BottomSheet>}
    {!selectedNotes.length && historyPath && <p className="progress-history-legend">Пунктир — условия различаются или не указаны</p>}
    {!selectedNotes.length && guide.includes('C ') && <p className="progress-cumulative-legend">{metric === 'average' || metric === 'rank' || metric.endsWith('Share') ? 'Накопительное среднее' : 'Среднее по тренировкам'}</p>}
  </>;
}

export function ProgressTimeline({ groups, history, comparisonKey, onCompare, onOpen, selectedId, onSelect, afterPlot, tournamentIds = new Set<string>() }: {
  groups: readonly TimelineGroup[]; history: TimelineGroup; tournamentIds?: ReadonlySet<string>; comparisonKey: string | null; onCompare: (key: string | null) => void; onOpen: (id: string) => void;
  selectedId: string | null; onSelect: (id: string) => void; afterPlot?: ReactNode;
}) {
  const { preferences, update } = useTrainingPreferences();
  const requestedMetric = TIMELINE_METRICS.find(item => item.key === preferences.statisticsView?.progressMetric)?.key ?? 'average';
  const [help, setHelp] = useState(false);
  const [showNotes, setShowNotes] = useState(true);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const view = preferences.statisticsView?.progressView === 'compare' ? 'compare' : 'history';
  const setView = (progressView: 'history' | 'compare') => {
    void update({ ...preferences, statisticsView: { ...preferences.statisticsView, progressView } });
  };
  const supported = groups.filter(group => availableTimelineMetrics(group, preferences).length > 0);
  const historyMetrics = availableTimelineMetrics(history, preferences);
  if (!historyMetrics.length && !supported.length) return <>{afterPlot}</>;
  const comparing = supported.length > 0 && (view === 'compare' || !historyMetrics.length);
  const group = comparing ? supported.find(item => item.key === comparisonKey) ?? supported[0] : history;
  const metrics = group ? availableTimelineMetrics(group, preferences) : [];
  const metric = metrics.includes(requestedMetric) ? requestedMetric : metrics[0];
  const plotted = group?.points.filter(point => metric && (point.values[metric] !== null || showNotes && point.importantNotes?.length));
  const highlighted = plotted?.find(point => point.id === selectedId)?.id ?? plotted?.at(-1)?.id;
  const comparisons = (['average', 'rms'] as const).flatMap(key => {
    if (!group || !metrics.includes(key)) return [];
    const result = timelineComparison(group, key);
    return result ? [{ key, ...result }] : [];
  });
  return <><section className="progress-timeline journal-tab-panel" aria-label="По тренировкам" data-testid="progress-trend">
    <header><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 4v16h16M7 15l4-5 4 2 5-7" /></svg><h2>По тренировкам</h2>
      {group?.points.some(point => point.importantNotes?.length) && <button type="button" className="progress-timeline-help important-note-toggle" aria-pressed={showNotes} aria-label="Важные заметки на графике" data-testid="progress-important-toggle"
        onClick={() => { setShowNotes(value => !value); setSelectedNoteId(null); }}><ImportantNoteIcon active={showNotes} /></button>}
      <button type="button" className="progress-timeline-help" aria-label="О динамике прогресса" onClick={() => setHelp(true)}><span className="design-help-glyph" aria-hidden="true">?</span></button>
    </header>
    {historyMetrics.length > 0 && <div className="progress-timeline-metrics design-segments" role="group" aria-label="Выбор тренировок для графика">
      <button type="button" aria-pressed={!comparing} onClick={() => setView('history')} data-testid="progress-view-history">Все тренировки</button>
      <button type="button" aria-pressed={comparing} onClick={() => setView('compare')} data-testid="progress-view-compare">По условиям</button>
    </div>}
    {comparing && <p className="progress-timeline-condition-label">{group?.label}</p>}
    {comparing && group && supported.length > 1 && <ChoicePicker label="Условия графика" value={group.key}
      options={supported.map(item => ({ value: item.key, label: item.label }))} onChange={onCompare} />}
    {view === 'compare' && !comparing && <p className="progress-timeline-condition-label">Для сравнения нужны тренировки с указанным классом лука и одинаковыми условиями. Показаны доступные результаты.</p>}
    {group && metric && <><ChoicePicker label="Показатель графика" variant="ghost" value={metric}
      options={TIMELINE_METRICS.filter(item => metrics.includes(item.key)).map(item => ({ value: item.key, label: item.label }))}
      onChange={progressMetric => { void update({ ...preferences, statisticsView: { ...preferences.statisticsView, progressMetric } }); }} />
    <TimelinePlot key={group.key} group={group} metric={metric} tournamentIds={tournamentIds} onOpen={onOpen} selectedId={selectedId}
      onSelect={id => { setFocusId(null); setSelectedNoteId(null); if (id !== selectedId) onSelect(id); }} focusId={focusId} showNotes={showNotes}
      selectedNoteId={selectedNoteId} onSelectNote={setSelectedNoteId} /></>}
    {comparisons.length > 0 && <div className="progress-insights" data-testid="progress-insights">
      <h3>Последняя тренировка · {label(comparisons[0].latest.day, true)}</h3>
      <div className="progress-insights-grid">
        {comparisons.map(({ key, current, baseline, delta, earlier }) => {
          const average = key === 'average';
          const digits = average && preferences.averageHundredths ? 2 : 1;
          const display = (value: number) => value.toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits });
          const rounded = Number(delta.toFixed(digits));
          const better = average ? rounded > 0 : rounded < 0;
          const unit = average ? 'балла' : 'мм';
          return <section key={key} className="progress-insight" data-testid={`progress-insight-${key}`}>
            <h4>{average ? 'Средний балл' : 'Кучность RMS'}</h4>
            <strong data-better={better}>{rounded === 0 ? 'Без изменений' : `${rounded > 0 ? '+' : '−'}${display(Math.abs(rounded))} ${unit}`}</strong>
            <small>{display(current)} сейчас · {display(baseline)} в базе</small>
            <details><summary>База · {earlier.length} трен.</summary>
              <ul>{earlier.map(point => <li key={point.id}>{label(point.day, true)} · {display(point.values[key]!)}</li>)}</ul>
            </details>
          </section>;
        })}
      </div>
    </div>}
    {help && <BottomSheet title="Динамика прогресса" onClose={() => setHelp(false)} tag="progress-trend-help">
      <p className="round-help">Каждая точка показывает результат тренировки. Нажми на точку, чтобы увидеть значение и открыть тренировку.</p>
      <StatisticRules>
        <p>Для сравнения совпадают класс лука, дистанция и мишень. В накопительной линии средний балл и доли взвешены по количеству стрел.</p>
        <p>Сводка сравнивает последнее занятие со средним за 3–5 предыдущих занятий на более ранних датах.</p>
      </StatisticRules>
    </BottomSheet>}
  </section>
    {afterPlot}
    {group && <section className="journal-tab-panel progress-training-list">
      <h2>Тренировки</h2>
      <div className="progress-training-scroll" role="region" aria-label="Список тренировок" tabIndex={0}>
      {[...group.points].reverse().map(point => <div key={point.id} className="progress-training-row" data-tournament={tournamentIds.has(point.sessionId) || undefined} data-selected={highlighted === point.id}>
        <button type="button" onClick={() => { setFocusId(point.id); setSelectedNoteId(null); onSelect(point.id); }} aria-pressed={highlighted === point.id}
          disabled={!metric || point.values[metric] === null && !(showNotes && point.importantNotes?.length)}>
          <time dateTime={point.date}>{label(point.day, true)}</time><span>{point.title}</span>
          {metric && <strong>{metric === 'rank' ? point.rank?.pace?.label ?? '—'
            : point.values[metric] === null ? '—' : chartLabel(metric, point.values[metric], preferences.averageHundredths)}</strong>}
        </button>
        <button type="button" className="text-action" aria-label={`Открыть тренировку ${point.title}`} onClick={() => onOpen(point.sessionId)}>›</button>
      </div>)}
      </div>
    </section>}
  </>;
}

export function ProgressFiltersSheet({ entries: originals, tournaments, today = localToday(), value, onApply, onClose }: {
  entries: readonly DiaryEntry[]; tournaments: readonly Tournament[]; today?: string;
  value: ProgressFilters; onApply: (next: ProgressFilters) => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const { entries, ids: tournamentIds } = useMemo(() =>
    tournamentView(originals, tournamentLinks(tournaments), draft.tournament), [originals, tournaments, draft.tournament]);
  const [choosing, setChoosing] = useState(false);
  const [visible, setVisible] = useState(40);
  const range = progressPeriodRange(draft, today);
  const dated = useMemo(() => filterProgressEntries(entries, { ...draft, sessionIds: null }, today, tournamentIds)
    .filter(entry => entry.practice.rounds.some(round => round.series.some(series => series.shots.length)))
    .sort((a, b) => (timelineDate(b) ?? '').localeCompare(timelineDate(a) ?? '') || a.id.localeCompare(b.id)), [entries, draft, today, tournamentIds]);
  const selected = new Set(draft.sessionIds ?? dated.map(entry => entry.id));
  const conditionEntries = useMemo(() => filterProgressEntries(entries, { ...draft, conditionKey: null, equipmentId: null }, today, tournamentIds),
    [entries, draft, today, tournamentIds]);
  const equipment = new Map<string, string>();
  for (const entry of conditionEntries) for (const round of entry.practice.rounds) for (const series of round.series) {
    const kit = series.conditions.equipment;
    if (series.shots.length && kit && !equipment.has(kit.id)) equipment.set(kit.id, kit.name);
  }
  const groups = useMemo(() => summarizeProgress(filterProgressEntries(conditionEntries, { ...DEFAULT_PROGRESS_FILTERS, equipmentId: draft.equipmentId }, today)).geometry,
    [conditionEntries, draft.equipmentId, today]);
  const facets = useMemo(() => progressFilterOptions(entries, { ...draft, conditionKey: null }, tournamentIds, today), [entries, draft, tournamentIds, today]);
  const count = filterProgressEntries(entries, draft, today, tournamentIds)
    .filter(entry => entry.practice.rounds.some(round => round.series.some(series => series.shots.length))).length;
  const periods: readonly [ProgressPeriod, string][] = [[0, 'Всё время'], [7, '7 дней'], [30, '30 дней'], [90, '90 дней'], [365, 'Год'], [-1, 'Свои даты']];

  return <BottomSheet title="Критерии прогресса" tag="progress-filter-sheet" onClose={onClose}>
    <form className="progress-filter-form" onSubmit={event => { event.preventDefault(); if (range.valid) onApply(draft); }}>
      <div className="progress-timeline-metrics progress-filter-periods" role="group" aria-label="Период">
        {periods.map(([period, title]) => <button type="button" key={period} aria-pressed={draft.period === period}
          data-testid={`analytics-period-${period}`} onClick={() => setDraft(current => ({ ...current, period, periodOffset: 0 }))}>{title}</button>)}
      </div>
      <div className="progress-filter-actions">
        <button type="button" onClick={() => {
          setDraft(current => ({ ...current, period: -1, from: `${today.slice(0, 4)}-01-01`, to: today, periodOffset: 0 }));
        }}>Текущий сезон</button>
        <button type="button" onClick={() => {
          const year = Number(today.slice(0, 4)) - 1;
          setDraft(current => ({ ...current, period: -1, from: `${year}-01-01`, to: `${year}-12-31`, periodOffset: 0 }));
        }}>Прошлый сезон</button>
      </div>
      {draft.period === -1 && <>
        <div className="progress-filter-dates">
          <label>С даты<input type="date" max={today} value={draft.from} data-testid="analytics-from" aria-invalid={!range.valid}
            onChange={event => setDraft(current => ({ ...current, from: event.target.value }))} /></label>
          <label>По дату<input type="date" max={today} value={draft.to} data-testid="analytics-to" aria-invalid={!range.valid}
            onChange={event => setDraft(current => ({ ...current, to: event.target.value }))} /></label>
        </div>
        {!range.valid && <p className="progress-filter-error" role="alert">Укажи обе даты по порядку, без дней в будущем.</p>}
      </>}
      <div className="progress-filter-dates">
        <label>Дистанция<ChoicePicker label="Дистанция" value={draft.distance ?? ''}
          options={[{ value: '', label: 'Любая' }, ...facets.distances.map(value => ({ value: String(value), label: `${value} м` }))]}
          onChange={distance => setDraft(current => ({ ...current, distance, conditionKey: null }))} /></label>
        <label>Класс лука<ChoicePicker label="Класс лука" value={draft.bow ?? ''}
          options={[{ value: '', label: 'Любой' }, ...facets.bows]}
          onChange={bow => setDraft(current => ({ ...current, bow, conditionKey: null }))} /></label>
        <label>Участие<ChoicePicker label="Участие" value={draft.participation ?? ''}
          options={[{ value: '', label: 'Все' }, { value: 'personal', label: 'Личные' }, { value: 'group', label: 'Групповые' }]}
          onChange={value => setDraft(current => ({ ...current, participation: value === 'personal' || value === 'group' ? value : undefined, conditionKey: null }))} /></label>
        <label>Тип записи<ChoicePicker label="Тип записи" value={draft.tournament ?? ''}
          options={[{ value: '', label: 'Все' }, { value: 'ordinary', label: 'Тренировки' }, { value: 'linked', label: 'Турниры' }]}
          onChange={value => setDraft(current => ({ ...current, tournament: value === 'ordinary' || value === 'linked' ? value : undefined, conditionKey: null }))} /></label>
      </div>
      {(equipment.size > 0 || draft.equipmentId) && <ChoicePicker label="Комплект" value={draft.equipmentId ?? ''}
        onChange={value => setDraft(current => ({ ...current, equipmentId: value || null, conditionKey: null }))}
        options={[{ value: '', label: 'Все комплекты' },
          ...(draft.equipmentId && !equipment.has(draft.equipmentId) ? [{ value: draft.equipmentId, label: 'Выбранный комплект · нет результатов' }] : []),
          ...[...equipment].map(([value, label]) => ({ value, label }))]} />}
      <ChoicePicker label="Сопоставимые условия" value={draft.conditionKey ?? ''} testId="analytics-conditions"
        onChange={value => setDraft(current => ({ ...current, conditionKey: value || null }))}
        options={[{ value: '', label: 'Все условия' },
          ...(draft.conditionKey && !groups.some(group => group.key === draft.conditionKey) ? [{ value: draft.conditionKey, label: 'Выбранные условия · нет результатов' }] : []),
          ...groups.map(group => ({ value: group.key, label: group.label }))]} />
      <div className="progress-filter-actions">
        <button type="button" data-testid="analytics-choose" aria-expanded={choosing}
          onClick={() => setChoosing(current => !current)}>{draft.sessionIds === null ? 'Выбрать тренировки' : `Выбрано ${count}`}</button>
        {draft.sessionIds !== null && <button type="button" data-testid="analytics-reset" onClick={() => setDraft(current => ({ ...current, sessionIds: null }))}>Все в периоде</button>}
      </div>
      {choosing && <fieldset className="progress-filter-sessions">
        <legend>Тренировки в периоде</legend>
        <div className="progress-filter-actions">
          <button type="button" onClick={() => setDraft(current => ({ ...current, sessionIds: dated.map(entry => entry.id) }))}>Все</button>
          <button type="button" onClick={() => setDraft(current => ({ ...current, sessionIds: [] }))}>Снять выбор</button>
        </div>
        {dated.length === 0 && <p>В этом периоде нет завершённых тренировок.</p>}
        {dated.slice(0, visible).map(entry => <label className="progress-filter-session" key={entry.id}>
          <input type="checkbox" checked={selected.has(entry.id)} data-testid={`analytics-session-${entry.id}`}
            onChange={event => {
              const ids = new Set(draft.sessionIds ?? dated.map(item => item.id));
              if (event.target.checked) ids.add(entry.id); else ids.delete(entry.id);
              setDraft(current => ({ ...current, sessionIds: [...ids] }));
            }} />
          <span>{entry.title || 'Тренировка'}<small>{timelineDate(entry) ?? 'Дата неизвестна'}</small></span>
        </label>)}
        {dated.length > visible && <button type="button" className="text-action" onClick={() => setVisible(current => current + 40)}>Показать ещё</button>}
      </fieldset>}
      <p className="progress-filter-count" data-testid="analytics-count">Завершённых занятий {count}</p>
      <details className="progress-filter-help"><summary>Как выбрать данные</summary>
        <p>Период включает обе даты. Занятия с неизвестной датой доступны за всё время. Ручной выбор сохраняется при смене периода. График показывает до шести тренировок одновременно и листается вбок. При выборе условий в расчёты входят соответствующие серии.</p>
      </details>
      <button type="button" className="text-action" onClick={() => { setDraft(DEFAULT_PROGRESS_FILTERS); setChoosing(false); }}>Сбросить фильтры</button>
      <div className="progress-filter-actions">
        <button type="button" onClick={onClose}>Отмена</button>
        <button type="submit" className="primary" data-testid="analytics-apply" disabled={!range.valid}>Показать результаты</button>
      </div>
    </form>
  </BottomSheet>;
}
