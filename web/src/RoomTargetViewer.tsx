import { useRef, useState } from 'react';
import { BottomSheet } from './ConditionsScreen.tsx';
import { roomConditionsKey, roomShotLabel, roomShotPoints } from './group-leaderboard.ts';
import type { RoomHistory } from './group-leaderboard.ts';
import { BOW_CATEGORIES } from './equipment.ts';
import { scoreColor } from './score-appearance.ts';
import { getTargetProfile, lineCutScore, MISS_RING_WIDTH, spotOffsets, spotPoint, zoneColor } from './target.ts';
import { LineCutDiamond } from './LineCutDiamond.tsx';
import { Icon } from './TrainingChrome.tsx';

export function RoomSeriesNavigator({ ordinal, choices, onSeries, latest, onLatest, target = false }: {
  ordinal: number; choices: readonly number[]; onSeries: (ordinal: number) => void; latest?: number; onLatest?: () => void; target?: boolean;
}) {
  const index = choices.indexOf(ordinal);
  const suffix = target ? ' на мишени' : '';
  return <div className="room-series-navigator" data-sheet-gesture="ignore">
    <div className="room-series-nav-row">
      <button type="button" className="icon-button room-nav-arrow" aria-label={'Предыдущая серия' + suffix} disabled={index <= 0} onClick={() => onSeries(choices[index - 1])}><Icon name="left" /></button>
      <div className="room-series-number" aria-live="polite"><small>Серия</small><strong data-testid={target ? 'room-viewer-ordinal' : 'room-board-ordinal'}>{ordinal || '—'} <span>/ {choices.at(-1) ?? '—'}</span></strong></div>
      <button type="button" className="icon-button room-nav-arrow" aria-label={'Следующая серия' + suffix} disabled={index < 0 || index >= choices.length - 1} onClick={() => onSeries(choices[index + 1])}><Icon name="right" /></button>
    </div>
    {choices.length > 1 && <input className="room-series-slider" type="range" min={0} max={choices.length - 1} step={1} value={Math.max(0, index)}
      aria-label={'Выбрать серию' + suffix} aria-valuetext={'Серия ' + ordinal}
      onChange={event => onSeries(choices[Number(event.target.value)])} />}
    {onLatest && latest !== undefined && ordinal !== latest && <button type="button" className="room-to-latest" onClick={onLatest}>К последней серии <Icon name="right" /></button>}
  </div>;
}

export function RoomTargetViewer({ history, ids, initialId, ownId, ordinal, choices, conditionFilter, onSeries, onClose }: {
  history: RoomHistory; ids: readonly string[]; initialId: string; ownId?: string; ordinal: number;
  choices: readonly number[]; conditionFilter?: string; onSeries: (ordinal: number) => void; onClose: () => void;
}) {
  const [person, setPerson] = useState(() => Math.max(0, ids.indexOf(initialId)));
  const [selection, setSelection] = useState<{ ordinal: number; person: number; shot: number }>();
  const start = useRef<{ x: number; y: number } | null>(null);
  const id = ids[person];
  const historyEntry = history.series.find(entry => entry.entryId === id && entry.ordinal === ordinal);
  const member = history.participants.find(entry => entry.entryId === id);
  const latest = history.series.find(entry => entry.entryId === id);
  const name = member?.displayName || historyEntry?.displayName || latest?.displayName || (id === ownId ? 'Вы' : 'Стрелок ' + id.slice(0, 5).toUpperCase());
  const candidate = historyEntry?.result;
  const result = conditionFilter && candidate && (!candidate.conditions || roomConditionsKey(candidate.conditions) !== conditionFilter) ? null : candidate;
  const scores = result?.scores;
  const conditions = result?.conditions;
  const bow = BOW_CATEGORIES.find(item => item.value === (result?.bowCategory ?? member?.bowCategory))?.label;
  const profile = conditions && getTargetProfile(conditions.targetProfileId);
  const selected = selection?.ordinal === ordinal && selection.person === person ? selection.shot : undefined;
  const positions = result?.shotPositions;
  const spotRadius = (profile?.zones.at(-1)?.outerRadius ?? 1) + MISS_RING_WIDTH;
  const fieldHeight = profile?.vertical ? spotRadius * 2 + 2.4 : spotRadius * 2;
  const span = fieldHeight + .24;
  const mapped = positions?.some(Boolean);
  const changePerson = (next: number) => {
    setSelection(undefined);
    setPerson(Math.max(0, Math.min(ids.length - 1, next)));
  };
  const details = [bow, conditions && conditions.distanceMeters + ' м', profile && profile.title,
    conditions && conditions.targetDiameterMm / 10 + ' см'].filter(Boolean).join(' · ');

  return <BottomSheet title="Мишени участников" onClose={onClose} tag="room-target-viewer" className="room-viewer-sheet room-fullscreen" startAtTop
    headerLeading={<button type="button" className="room-viewer-back" onClick={onClose}><Icon name="back" />Таблица</button>}
    headerAction={<span className="room-viewer-count"><Icon name="group" />{person + 1}/{ids.length}</span>}>
    <div className="room-viewer room-viewer-new" data-sheet-gesture="ignore" onKeyDown={event => {
      if (event.target instanceof HTMLInputElement) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        changePerson(person + (event.key === 'ArrowLeft' ? -1 : 1));
      }
    }}>
      <nav className="room-viewer-person-nav" aria-label="Участники">
        <button type="button" className="icon-button room-nav-arrow" aria-label="Предыдущий участник" disabled={person === 0} onClick={() => changePerson(person - 1)}><Icon name="left" /></button>
        <div className="room-viewer-person" aria-live="polite"><h3>{name}</h3>{details && <small>{details}</small>}</div>
        <button type="button" className="icon-button room-nav-arrow" aria-label="Следующий участник" disabled={person === ids.length - 1} onClick={() => changePerson(person + 1)}><Icon name="right" /></button>
      </nav>
      <div className="room-viewer-score"><strong>{result ? <>{result.points}<small>/{result.arrows * 10}</small></> : '—'}</strong>
        {result && <small>Ø {(result.points / result.arrows).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</small>}</div>
      <div className="room-viewer-map" onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        start.current = { x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
      }} onPointerUp={event => {
        const origin = start.current;
        start.current = null;
        if (!origin) return;
        const x = event.clientX - origin.x;
        if (Math.abs(x) > 36 && Math.abs(x) > Math.abs(event.clientY - origin.y) * 1.35) changePerson(person + (x < 0 ? 1 : -1));
      }} onPointerCancel={() => { start.current = null; }}>
        {result && profile && mapped ? <svg viewBox={[-span / 2, -span / 2, span, span].join(' ')}
          role="img" aria-label={'Мишень · ' + name} data-testid="room-viewer-target">
          {spotOffsets(profile).map((y, index) => <g key={index}>
            <circle cy={y} r={spotRadius} fill="#536052" />
            {[...profile.zones].reverse().map(zone => <circle key={zone.code} cy={y} r={zone.outerRadius}
              fill={zoneColor(zone.points)} stroke="#30352c" strokeWidth={.008} />)}
            {profile.vertical && <text x={spotRadius + .12} y={y + .035} fill="currentColor" fontSize={.13}>{index + 1}</text>}
          </g>)}
          {positions?.map((point, index) => ({ point, index })).sort((a, b) => Number(a.index === selected) - Number(b.index === selected))
            .map(({ point, index }) => {
              if (!point) return null;
              const local = { x: point[0], y: point[1] };
              const { x, y } = spotPoint(local, point[2]);
              const code = scores?.[index];
              const lineCut = conditions && code ? lineCutScore({ point: local, code: roomShotLabel(code) },
                { profileId: conditions.targetProfileId, diameterMm: conditions.targetDiameterMm }) : null;
              const active = selected === index;
              return <g key={index} data-testid="room-viewer-marker" data-selected={active} transform={`translate(${x},${y})`}>
                {active && <circle r={.079} fill="none" stroke="#fff2a4" strokeWidth={.018} />}
                <circle r={.039} fill={scores?.[index] === '0' ? '#657263' : '#162019'} stroke="#fff" strokeWidth={.012} />
                {lineCut && <LineCutDiamond x={0} y={0} radius={.032} score={lineCut} />}
              </g>;
            })}
        </svg> : <p>{result ? 'Координаты не переданы' : 'Серия не получена'}</p>}
      </div>
      {scores && <div className="room-series-shots room-viewer-shots" aria-label="Выстрелы">
        {Array.from(scores, (code, index) => {
          const points = roomShotPoints(code);
          return <button key={index} type="button" aria-label={`Стрела ${index + 1} · ${roomShotLabel(code)}`}
            data-dark={points >= 3 && points <= 4 || points === 0} aria-pressed={selected === index}
            onClick={() => setSelection(index === selected ? undefined : { person, ordinal, shot: index })}
            style={{ backgroundColor: scoreColor(points) }}>{roomShotLabel(code)}</button>;
        })}
      </div>}
      {selected !== undefined && !positions?.[selected] && <small className="room-caption">У этой стрелы есть только оценка.</small>}
      <RoomSeriesNavigator ordinal={ordinal} choices={choices} onSeries={onSeries} target />
      <div className="room-viewer-total"><span>Общий результат к этой серии{conditionFilter ? ' · выбранные условия' : ''}</span><strong>{(() => {
        const ends = history.series.filter(end => end.entryId === id && end.ordinal <= ordinal && end.result && (!conditionFilter || end.result.conditions && roomConditionsKey(end.result.conditions) === conditionFilter));
        const arrows = ends.reduce((sum, end) => sum + end.result!.arrows, 0);
        const points = ends.reduce((sum, end) => sum + end.result!.points, 0);
        return arrows ? points + '/' + arrows * 10 : '—';
      })()}</strong></div>
    </div>
  </BottomSheet>;
}
