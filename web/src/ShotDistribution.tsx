import { useId, useMemo } from 'react';
import type { KeyboardEvent } from 'react';
import { formatAverage } from './preferences.ts';
import { zoneColor } from './target.ts';
import './shot-distribution.css';
import { useReportView } from './report-view.ts';
import { center, distributionMosaic, inner, mosaicDiamond, mosaicLimit, mosaicLineCutTiles, outer, ringLabels } from './shot-distribution-layout.ts';
import type { Zone } from './shot-distribution-layout.ts';
import type { DistributionView } from './report-composition.ts';

export type { DistributionView } from './report-composition.ts';
const point = (angle: number, radius: number) =>
  `${center + Math.cos(angle) * radius} ${center + Math.sin(angle) * radius}`;
const distributionColor = (score: number) => score === 10 ? 'var(--score-ten)' : score % 2 === 0 ? zoneColor(score)
  : `color-mix(in srgb, ${zoneColor(score)} 74%, #78634f)`;

function ringSector(start: number, end: number) {
  const large = Number(end - start > Math.PI);
  return `M ${point(start, outer)} A ${outer} ${outer} 0 ${large} 1 ${point(end, outer)}
    L ${point(end, inner)} A ${inner} ${inner} 0 ${large} 0 ${point(start, inner)} Z`;
}

type DistributionSelection = number | 'top' | null;
const selectedZone = (selection: DistributionSelection, score: number) => selection === 'top' ? score >= 9 : selection === score;

function Mosaic({ zones, total, lineCuts, selected, onSelect }: {
  zones: readonly Zone[]; total: number; lineCuts?: readonly number[]; selected: DistributionSelection; onSelect: (score: number) => void;
}) {
  const layout = useMemo(() => distributionMosaic(zones, total), [zones, total]);
  const cellSize = 16;
  return <svg className="shot-mosaic" style={{ maxWidth: layout.columns * 27 }} data-testid="shot-mosaic" role="group" aria-label="Мозаика попаданий"
    viewBox={`0 0 ${layout.columns * cellSize} ${layout.rows * cellSize}`}>
    {zones.map(zone => {
      const fill = distributionColor(zone.score);
      const cells = layout.cellsByScore.get(zone.score) ?? [];
      const first = cells[0];
      const cuts = lineCuts?.[zone.score] ?? 0;
      const diamondTiles = mosaicLineCutTiles(cuts, zone.count, cells.length);
      const active = selectedZone(selected, zone.score);
      return <g key={zone.score} role="button" tabIndex={0} aria-label={zoneName(zone, cuts)} aria-pressed={active}
        data-testid={`report-zone-${zone.label}`} data-muted={selected !== null && !active}
        onClick={() => onSelect(zone.score)} onKeyDown={event => activateZone(event, () => onSelect(zone.score))}>
        {cells.map(({ column, row }) => <rect key={`${column}:${row}`} aria-hidden="true"
          data-zone={zone.score} x={column * cellSize + 1} y={row * cellSize + 1} width={cellSize - 2} height={cellSize - 2}
          rx={2} fill={fill} />)}
        {cells.slice(cells.length - diamondTiles).map(({ column, row }) => {
          const labeled = column === first.column && row === first.row;
          const mark = mosaicDiamond(column * cellSize + 1, row * cellSize + 1, cellSize - 2, zone.score, labeled);
          return <polygon key={`${column}:${row}`} points={mark.points.map(point => point.join(',')).join(' ')}
            fill={mark.color} stroke="none" pointerEvents="none" aria-hidden="true" data-testid="line-cut-diamond" />;
        })}
        {first && <text aria-hidden="true" className="shot-mosaic-label" x={(first.column + .5) * cellSize} y={(first.row + .5) * cellSize}
          textAnchor="middle" dominantBaseline="central" fill={zone.score === 0 || zone.score === 3 || zone.score === 4 ? '#fff' : '#111811'}>{zone.label}</text>}
      </g>;
    })}
  </svg>;
}

const zoneName = (zone: Zone, cuts = 0) =>
  `${zone.score ? `Оценка ${zone.label}` : 'Промах'}, стрел: ${zone.count}${cuts ? `, по габариту: ${cuts}` : ''}`;

function activateZone(event: KeyboardEvent<SVGGElement>, action: () => void) {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  action();
}

export function ShotDistribution({ counts, total, view, reportId, scope, lineCuts, showShares = false, showChart = true }: {
  counts: readonly number[]; total: number; view: DistributionView; reportId?: string; scope?: number | null;
  lineCuts?: readonly number[]; showShares?: boolean; showChart?: boolean;
}) {
  const [selected, setSelected] = useReportView<DistributionSelection>(reportId, `zone:${scope ?? 'all'}`, null);
  const shareId = useId();
  const zones = useMemo(() => counts.map((count, score) => ({ count, score, label: score === 0 ? 'M' : String(score) }))
    .reverse().filter(zone => zone.count > 0), [counts]);
  const zone = zones.find(zone => zone.score === selected);
  const shareSelection = selected === 'top' || selected === 10 && showShares;
  const active = zone || shareSelection ? selected : null;
  const selectedCount = selected === 'top' ? counts[10] + counts[9] : zone?.count ?? 0;
  const selectedLabel = selected === 'top' ? 'Доля 10+9' : zone ? zone.score === 0 ? 'Промах' : `Оценка ${zone.label}` : 'Доля 10';
  function select(score: DistributionSelection) { setSelected(selected === score ? null : score); }
  const reading = <div className="shot-distribution-reading" aria-live="polite" data-testid="shot-distribution-reading">
    <span>{active !== null ? selectedLabel : 'Всего стрел'}</span>
    <strong>{active !== null ? `${selectedCount} из ${total}` : total}</strong>
    {active !== null && total > 0 && <small>{formatAverage(100 * selectedCount / total, false)}%</small>}
  </div>;
  return <>
    {showChart && total > 0 && (view === 'mosaic' ? <>
      {reading}
      <Mosaic zones={zones} total={total} lineCuts={lineCuts} selected={active} onSelect={select} />
      {total > mosaicLimit && <small className="shot-distribution-caption">Плитки показывают пропорции</small>}
    </> : <div className="shot-donut">
      <svg viewBox="-63 -25 346 270" data-testid="shot-distribution-pie" aria-label="Распределение попаданий">
        {ringLabels(zones, total).map(zone => {
          const { start, end, middle, left, y, fontSize } = zone;
          const fill = distributionColor(zone.score);
          const x = left ? -16 : 236;
          const highlighted = selectedZone(active, zone.score);
          return <g key={zone.score} role="button" tabIndex={0} aria-pressed={highlighted}
            data-testid={`report-zone-${zone.label}`} data-muted={active !== null && !highlighted}
            aria-label={zoneName(zone)}
            onClick={() => select(zone.score)} onKeyDown={event => activateZone(event, () => select(zone.score))}>
            {zones.length === 1 ? <circle className="shot-sector" cx={center} cy={center} r={(outer + inner) / 2} fill="none" stroke={fill} strokeWidth={outer - inner} />
              : <><path className="shot-sector" d={ringSector(start, end)} fill={fill} stroke={highlighted ? 'var(--ink)' : 'var(--surface)'} strokeWidth={highlighted ? 2 : 1} />
                <path d={`M ${point(start, inner)} L ${point(start, outer + 10)}`} stroke="var(--muted)" strokeWidth=".85" /></>}
            <path d={`M ${point(middle, outer + 2)} L ${point(middle, outer + 9)} L ${x} ${y}`} fill="none" stroke="var(--muted)" strokeWidth=".8" />
            <rect x={left ? x - 46 : x} y={y - 8} width="46" height="16" fill="transparent" />
            <text x={x + (left ? -3 : 3)} y={y} textAnchor={left ? 'end' : 'start'}
              dominantBaseline="central" fill="var(--ink)">{fontSize < 9 ? `${zone.label} · ${zone.count}` : zone.count}</text>
            {fontSize >= 9 && <text transform={`translate(${point(middle, (outer + inner) / 2)})`}
              textAnchor="middle" dominantBaseline="central" style={{ fontSize }}
              fill={zone.score <= 0 || zone.score === 3 || zone.score === 4 ? '#fff' : '#111811'}>{zone.label}</text>}
          </g>;
        })}
      </svg>
      {reading}
    </div>)}
    {!showChart && active !== null && reading}
    {showShares && <div className="report-zone-shares" role="group" aria-label="Доли попаданий">
      {([10, 'top'] as const).map(mode => {
        const label = mode === 10 ? 'Доля 10' : 'Доля 10+9';
        const count = counts[10] + (mode === 'top' ? counts[9] : 0);
        const share = total ? 100 * count / total : null;
        return <button key={mode} type="button" aria-label={label} aria-describedby={`${shareId}-${mode}`} aria-pressed={selected === mode}
          disabled={!total} onClick={() => select(mode)}>
          <span className="report-metrics-muted">{label} <strong id={`${shareId}-${mode}`} data-testid={mode === 10 ? 'report-ten-share' : 'report-top-share'}>
            {formatAverage(share, false)}{share !== null && '%'}</strong></span>
          <progress max={100} value={share ?? 0} aria-hidden="true" />
        </button>;
      })}
    </div>}
  </>;
}
