import { ChoicePicker } from './ChoicePicker.tsx';
import { StatisticRules } from './StatisticRules.tsx';
import { useId, useMemo, useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { BottomSheet } from './ConditionsScreen.tsx';
import { targetSpecForConditions } from './conditions.ts';
import type { Conditions } from './conditions.ts';
import { boundedMapMarkers, centeredGroup, hitCentroid, hitGeometry, hitMapLimit, knownHitMarkers, knownHitPoints, knownMissPoints, maximumSpread } from './hit-map.ts';
import type { HitMarker } from './hit-map.ts';
import { LineCutDiamond } from './LineCutDiamond.tsx';
import { zoneColor } from './target.ts';
import { getTargetProfile, MISS_RING_WIDTH, summarize } from './target.ts';
import type { Point, Shot, TargetProfile, TargetSpot } from './target.ts';
import { Icon } from './TrainingChrome.tsx';
import './training-hit-map.css';
import { useTrainingPreferences } from './TrainingPreferences.tsx';
import { statisticVisible } from './statistics-visibility.ts';
import { clampTargetZoom, TargetZoom } from './TargetZoom.tsx';
import { ReportRoundFilter } from './ReportRoundFilter.tsx';
import { useReportView } from './report-view.ts';
import { formatAverage } from './preferences.ts';

type MapSeries = { id: number; round: number; roundId?: number; number: number; shots: readonly Shot[]; conditions?: Conditions };
const side = 260;
const center = side / 2;
const gridRadius = side * .46;
const millimeters = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const initialView = { zoom: 1, x: center, y: center };

function HitMapPlot({ points, misses, profile, limit, showOffset, centered, layerKey, reportId, previous, next, reserveEmptySpace, aggregate }: {
  points: readonly HitMarker[];
  misses: readonly Point[];
  profile: TargetProfile;
  limit: number;
  previous: ReactNode;
  next: ReactNode;
  reserveEmptySpace: boolean;
  aggregate: boolean;
  showOffset: boolean;
  centered: boolean;
  layerKey: string;
  reportId?: string;
}) {
  const radius = gridRadius / limit;
  const at = (coordinate: number) => center + coordinate * radius;
  const centroid = useMemo(() => centered ? { x: 0, y: 0 } : hitCentroid(points), [points, centered]);
  const plottedPoints = useMemo(() => aggregate ? boundedMapMarkers(points, 1200) : points, [points, aggregate]);
  const plottedMisses = useMemo(() => aggregate ? boundedMapMarkers(misses, 300) : misses, [misses, aggregate]);
  const [saved, saveView] = useReportView<string | null>(reportId, 'mapViewport', null);
  const [view, setView] = useState(() => {
    const [zoom, x, y] = typeof saved === 'string' ? saved.split(',').map(Number) : [];
    if (![zoom, x, y].every(Number.isFinite) || !(zoom >= 1 && zoom <= 8)) return initialView;
    const half = center / zoom;
    return { zoom, x: Math.max(half, Math.min(side - half, x)), y: Math.max(half, Math.min(side - half, y)) };
  });
  const currentView = useRef(view);
  const pointers = useRef(new Map<number, Point>());
  const span = side / view.zoom;
  const hasCoordinates = points.length + misses.length > 0;

  function rememberView() {
    const { zoom, x, y } = currentView.current;
    saveView(`${zoom},${x},${y}`);
  }

  function changeView(zoom: number, x: number, y: number, remember = false) {
    const half = center / zoom;
    const clamp = (value: number) => Math.max(half, Math.min(side - half, value));
    const next = { zoom, x: clamp(x), y: clamp(y) };
    currentView.current = next;
    setView(next);
    if (remember) rememberView();
  }

  function trackPointer(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || pointers.current.size >= 2) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
  }

  function movePointer(event: PointerEvent<SVGSVGElement>) {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    const next = { x: event.clientX, y: event.clientY };
    const other = [...pointers.current].find(([id]) => id !== event.pointerId)?.[1];
    pointers.current.set(event.pointerId, next);
    const current = currentView.current;
    const rect = event.currentTarget.getBoundingClientRect();
    if (other) {
      const before = Math.hypot(previous.x - other.x, previous.y - other.y);
      const after = Math.hypot(next.x - other.x, next.y - other.y);
      const zoom = clampTargetZoom(current.zoom * after / Math.max(1, before));
      const moveAxis = (origin: number, a: number, b: number, fixed: number, start: number, pixels: number) =>
        origin + ((a + fixed) / 2 - start - pixels / 2) * side / (pixels * current.zoom)
          - ((b + fixed) / 2 - start - pixels / 2) * side / (pixels * zoom);
      changeView(zoom, moveAxis(current.x, previous.x, next.x, other.x, rect.left, rect.width),
        moveAxis(current.y, previous.y, next.y, other.y, rect.top, rect.height));
    } else if (current.zoom > 1) {
      changeView(current.zoom, current.x - (next.x - previous.x) * side / (rect.width * current.zoom),
        current.y - (next.y - previous.y) * side / (rect.height * current.zoom));
    }
  }

  function forgetPointer(event: PointerEvent<SVGSVGElement>) {
    if (pointers.current.delete(event.pointerId) && pointers.current.size === 0) rememberView();
  }

  return <div className="hit-map-viewport">
    {hasCoordinates ? <svg viewBox={`${view.x - span / 2} ${view.y - span / 2} ${span} ${span}`} className="hit-map-plot" role="img"
    data-zoomed={view.zoom > 1}
    onPointerDown={trackPointer} onPointerMove={movePointer} onPointerUp={forgetPointer}
    onPointerCancel={forgetPointer} onLostPointerCapture={forgetPointer}
    aria-label={centered ? 'Точки попаданий на мишени · симуляция без смещения' : 'Точки попаданий на мишени'}
    data-testid="hit-map-plot">
    {!!misses.length && <circle cx={center} cy={center} r={radius * (profile.zones.at(-1)!.outerRadius + MISS_RING_WIDTH)}
      fill="#536052" stroke="#758175" strokeWidth={.75} />}
    {[...profile.zones].reverse().map(zone => <circle key={zone.code} cx={center} cy={center} r={radius * zone.outerRadius}
      fill={zoneColor(zone.points)} stroke="#30352c" strokeWidth={.75} />)}
    <g key={layerKey} className="hit-map-layer">
    {plottedPoints.map(({ x, y, lineCut }, index) => {
        const zone = profile.zones.find(zone => Math.hypot(x, y) <= zone.outerRadius + 1e-9);
        const light = zone !== undefined && zone.points >= 3 && zone.points <= 8;
        return <g key={index}>
          <circle data-testid="hit-map-hit" cx={at(x)} cy={at(y)} r={2.7}
            fill={lineCut ? '#111811' : light ? '#fff' : '#111811'} stroke={lineCut || !light ? '#fff' : 'none'} strokeWidth={.6} />
          {lineCut && <LineCutDiamond x={at(x)} y={at(y)} radius={2.3} score={lineCut} />}
        </g>;
      })}
    {plottedMisses.map(({ x, y }, index) => <g key={index} transform={`translate(${at(x)} ${at(y)})`} data-testid="hit-map-miss">
      <circle r={4} fill="#536052" stroke="white" strokeWidth={.8} />
      <path d="M-2-2 2 2 M2-2-2 2" fill="none" stroke="white" strokeWidth={1.1} />
    </g>)}
    {showOffset && centroid && <g fill="none">
      <circle cx={at(centroid.x)} cy={at(centroid.y)} r={7} stroke="#111811" strokeWidth={3} />
      <circle cx={at(centroid.x)} cy={at(centroid.y)} r={7} stroke="white" strokeWidth={1} />
    </g>}
    </g>
    </svg> : <p className={`hit-map-empty${reserveEmptySpace ? ' hit-map-empty--plot' : ''}`}
      data-testid="hit-map-empty">Нет подтверждённых координат.</p>}
    {plottedPoints.length + plottedMisses.length < points.length + misses.length &&
      <small className="report-metrics-muted" data-testid="hit-map-sampled">На карте {plottedPoints.length + plottedMisses.length} из {points.length + misses.length} отметок. В расчётах учтены все стрелы.</small>}
    <div className="hit-map-actions">
      {previous}
      {hasCoordinates ? <TargetZoom className="zoom hit-map-zoom" zoom={view.zoom}
        onStep={factor => changeView(clampTargetZoom(view.zoom * factor), view.x, view.y, true)}
        onReset={() => changeView(1, center, center, true)} /> : <span />}
      {next}
    </div>
  </div>;
}

export function TrainingHitMap({ series, conditions, reportId, aggregate = false, relativeMap = false }: { series: readonly MapSeries[]; conditions: Conditions; reportId?: string; aggregate?: boolean; relativeMap?: boolean }) {
  const { preferences } = useTrainingPreferences();
  const visible = (feature: Parameters<typeof statisticVisible>[1]) => statisticVisible(preferences, feature);
  const titleId = useId();
  const deltaId = useId();
  const simulationHintId = useId();
  const [selectedRound, setSelectedRound] = useReportView<number | null>(reportId, 'mapRound', null);
  const rounds = useMemo(() => [...new Set(series.map(entry => entry.round))], [series]);
  const round = selectedRound === null ? null : series.find(item => (item.roundId ?? item.round) === selectedRound)?.round ?? null;
  const roundSeries = useMemo(() => series.filter(entry => round === null || entry.round === round), [series, round]);
  const [selectedId, setSelectedId] = useReportView<number | null>(reportId, 'mapSeries', null);
  const [storedSpot, setSelectedSpot] = useReportView<TargetSpot | null>(reportId, 'mapSpot', null);
  const selectedSpot = storedSpot === 0 || storedSpot === 1 || storedSpot === 2 ? storedSpot : null;
  const [help, setHelp] = useState(false);
  const [simulation, setSimulation] = useReportView<string>(reportId, 'mapSimulation', 'actual');
  const allShots = useMemo(() => roundSeries.flatMap(entry => entry.shots), [roundSeries]);
  const allPoints = useMemo(() => knownHitPoints(allShots), [allShots]);
  const allMisses = useMemo(() => knownMissPoints(allShots), [allShots]);
  const profile = getTargetProfile(conditions.targetProfileId);
  if (!series.length || !profile) return null;

  const index = roundSeries.findIndex(entry => entry.id === selectedId);
  const selected = roundSeries[index];
  const scopedSeries = selected ? [selected] : roundSeries;
  const scopedShots = (shots: readonly Shot[]) => profile.vertical && selectedSpot !== null ? shots.filter(shot => shot.spot === selectedSpot) : shots;
  const shots = scopedSeries.flatMap(entry => scopedShots(entry.shots));
  const potential = !aggregate && visible('result') && visible('offset') ? centeredGroup(shots, targetSpecForConditions(conditions)) : null;
  const centered = simulation === 'centered' && potential !== null;
  const points = centered ? potential.points : scopedSeries.flatMap(entry => knownHitMarkers(scopedShots(entry.shots),
    targetSpecForConditions(entry.conditions ?? conditions)));
  const misses = centered ? potential.misses : knownMissPoints(shots);
  const limit = hitMapLimit([...allPoints, ...allMisses, ...(potential?.points ?? []), ...(potential?.misses ?? [])],
    profile.zones.at(-1)!.outerRadius + MISS_RING_WIDTH);
  const geometry = hitGeometry(shots, conditions.targetDiameterMm);
  const spread = preferences.maximumSpread ? maximumSpread(shots, conditions.targetDiameterMm) : geometry?.rmsMm;
  const score = summarize(shots);
  const shownAverage = centered && shots.length ? potential.score / shots.length : score.average;
  const millimeterValue = (value?: number | null) => value == null ? '—' : `${millimeters.format(value)} мм`;
  const previous = <button type="button" className="icon-button" aria-label="Предыдущая серия на карте" data-testid="hit-map-previous"
    disabled={index < 0} onClick={() => setSelectedId(roundSeries[index - 1]?.id ?? null)}><Icon name="left" /></button>;
  const next = <button type="button" className="icon-button" aria-label="Следующая серия на карте" data-testid="hit-map-next"
    disabled={index >= roundSeries.length - 1} onClick={() => setSelectedId(roundSeries[index + 1].id)}><Icon name="right" /></button>;

  return <section className="training-hit-map" aria-labelledby={titleId} data-testid="training-hit-map">
    <header>
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
        <circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" />
      </svg>
      <h3 id={titleId}>{aggregate ? 'Карта попаданий выборки' : 'Карта попаданий'}</h3>
      <button type="button" className="hit-map-help" aria-label="О карте попаданий" onClick={() => setHelp(true)}>?</button>
    </header>
    {relativeMap && <p className="report-metrics-muted">Мишени совмещены по центру и приведены к одному диаметру. Точки показывают относительное положение попаданий.</p>}
    {profile.vertical && <div className="hit-map-spots" role="group" aria-label="Мишени светофора">
      {([null, 0, 1, 2] as const).map(spot => <button type="button" key={spot ?? 'all'} aria-pressed={selectedSpot === spot}
        data-testid={`hit-map-spot-${spot ?? 'all'}`} onClick={() => setSelectedSpot(spot)}>
        {spot === null ? 'Все вместе' : ['Верхняя', 'Средняя', 'Нижняя'][spot]}</button>)}
    </div>}
    {!aggregate && <div className="hit-map-series-controls">
      <ReportRoundFilter rounds={rounds} value={round} label="Раунд карты попаданий" onChange={value => {
        const item = series.find(end => end.round === value);
        setSelectedRound(item?.roundId ?? item?.round ?? null);
        setSelectedId(null);
      }} />
      <ChoicePicker label="Серия на карте" testId="hit-map-series" value={selected ? String(selected.id) : ''}
        options={[{ value: '', label: 'Все серии' }, ...roundSeries.map(entry => ({
          value: String(entry.id), label: `${round === null ? `Р${entry.round} · ` : ''}Серия ${entry.number}`,
        }))]} onChange={value => setSelectedId(value === '' ? null : Number(value))} />
    </div>}
    {(visible('result') || visible('grouping') || visible('offset')) && <div className="hit-map-summary">
      <dl className="report-metric-grid hit-map-readings" aria-live="polite">
        {visible('result') && <div><dt>{centered ? 'Расчётные очки' : 'Очки'}</dt>
          <dd className="hit-map-score-reading"><span data-testid="hit-map-score">{centered ? potential.score : score.points}/{score.maximum}</span>
            {visible('average') && shownAverage !== null && <span className="hit-map-average" data-testid="hit-map-average"
              title="Средний балл" aria-label={`Средний балл: ${formatAverage(shownAverage, preferences.averageHundredths)}`}>· {formatAverage(shownAverage, preferences.averageHundredths)}</span>}
          </dd></div>}
        {!relativeMap && visible('grouping') && <div><dt>{preferences.maximumSpread ? 'Макс. разброс' : aggregate ? 'Общий RMS' : 'Разброс RMS'}</dt><dd data-testid="hit-map-rms">{millimeterValue(spread)}</dd></div>}
        {!relativeMap && visible('offset') && <div><dt>Смещение</dt><dd data-testid="hit-map-shift">{millimeterValue(centered ? 0 : geometry?.shiftMm)}</dd></div>}
      </dl>
      {potential && <button type="button" className="hit-map-simulation-toggle" role="switch" aria-checked={centered}
        aria-label="Без смещения" aria-describedby={`${deltaId} ${simulationHintId}`} onClick={() => setSimulation(centered ? 'actual' : 'centered')} data-testid="hit-map-centered">
        <span className="hit-map-simulation-copy">
          <span className="hit-map-simulation-title">Без смещения <strong className="hit-map-potential-delta" data-direction={potential.delta > 0 ? 'gain' : 'neutral'}
            id={deltaId} data-testid="hit-map-potential-delta">{potential.delta > 0 ? '+' : potential.delta < 0 ? '−' : ''}{Math.abs(potential.delta)} очк.</strong></span>
          <small id={simulationHintId}>{centered ? 'Симуляция · исходная кучность' : 'Показать потенциал группы'}</small>
        </span>
        <span className="hit-map-switch-track" aria-hidden="true"><i /></span>
      </button>}
    </div>}
    <HitMapPlot aggregate={aggregate} points={points} misses={misses} profile={profile} limit={limit}
      showOffset={visible('offset')} centered={centered} reportId={reportId} previous={aggregate ? <span /> : previous} next={aggregate ? <span /> : next}
      reserveEmptySpace={allPoints.length + allMisses.length > 0}
      layerKey={`${round}:${selected?.id}:${selectedSpot}:${centered}`} />
    {help && <BottomSheet title="Карта попаданий" onClose={() => setHelp(false)}>
      <p>{relativeMap ? 'Карта совмещает попадания из выбранных тренировок в долях радиуса полной мишени. Очки взяты из дневника.' : aggregate ? 'Карта объединяет попадания выбранных тренировок при сопоставимых условиях. Общий разброс включает перемещение центра группы между занятиями.' : 'Карта показывает, куда легли стрелы. Стрелки под мишенью перелистывают серии.'}</p>
      <StatisticRules>
        <p>Ромбы отмечают зачёт по габариту, крестики — промахи с координатами. Кучность и смещение учитывают только зачётные попадания с известными координатами.</p>
        {profile.vertical && <p>«Все вместе» совмещает пятна по их центрам. Выбор пятна учитывает только его стрелы. Записи без номера пятна видны в общей выборке.</p>}
        <p>Белое кольцо показывает среднюю точку. Смещение — расстояние от неё до центра мишени. RMS — корень из среднего квадрата расстояний от попаданий до средней точки, от трёх координат.</p>
        <p>«Без смещения» — симуляция, а не новый результат. Средняя точка исходных зачётных попаданий переносится в центр; все стрелы, включая промахи с координатами, сдвигаются одинаково. Очки пересчитываются по профилю мишени и диаметру стрелы (6 мм, если не указан). Кучность исходной группы остаётся прежней, даже если изменилось число зачётных попаданий. Результат может снизиться. Это не поиск максимума и не прогноз будущей стрельбы.</p>
        <p>Симуляция доступна от трёх попаданий, когда координаты всех стрел выбранного среза известны и их оценки воспроизводятся по геометрии. Фактические очки, нормативы, рекорды и дневник не меняются.</p>
      </StatisticRules>
    </BottomSheet>}
  </section>;
}
