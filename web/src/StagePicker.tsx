import { useSheetDismiss, useSheetTouchDismiss } from './BottomSheet.tsx';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { currentSeries, roundShots } from './practice.ts';
import type { Practice } from './practice.ts';
import { summarize } from './target.ts';
import type { Shot } from './target.ts';
import { formatAverage } from './preferences.ts';
import { useTrainingPreferences } from './TrainingPreferences.tsx';
import { SeriesResult } from './SeriesResult.tsx';
import { RankMedal } from './SportRanks.tsx';
import { roundRank } from './sport-ranks.ts';
import { statisticVisible } from './statistics-visibility.ts';
import './stage-picker.css';

type PickerKind = 'round' | 'series';

const countPlural = new Intl.PluralRules('ru-RU');
function count(value: number, one: string, few: string, many: string) {
  const form = countPlural.select(value);
  return value + ' ' + (form === 'one' ? one : form === 'few' ? few : many);
}
function stageVolume(series: number, arrows: number): string {
  return count(series, 'серия', 'серии', 'серий') + ' · ' + count(arrows, 'стрела', 'стрелы', 'стрел');
}

type StagePickerProps = {
  kind: PickerKind;
  practice: Practice;
  stages?:readonly import('./tournament-stages.ts').TournamentStage[];
  tournamentName?:string;
  roundId: number;
  seriesId: number;
  onChoose: (seriesId: number) => void;
  onClose: () => void;
  onNewRound?: () => Promise<boolean>;
  onDelete: (id: number) => Promise<boolean>;
  keepOneShot?: boolean;
};

type Entry = {
  id: number;
  seriesId: number;
  number: number;
  shots: readonly Shot[];
  seriesCount: number;
  occupiedSeriesCount: number;
  selected: boolean;
};

type Confirmation = { type: 'new-round' } | { type: 'delete'; entry: Entry };


function openModal(dialog: HTMLDialogElement | null) {
  dialog?.showModal();
  return () => dialog?.close();
}

function stageEntries(kind: PickerKind, practice: Practice, roundId: number, seriesId: number): Entry[] {
  if (kind === 'round') {
    const current = currentSeries(practice)?.round ?? practice.rounds.at(-1);
    return practice.rounds.flatMap((round, index) => {
      const last = round.series.at(-1);
      return last ? [{
        id: round.id,
        seriesId: last.id,
        number: index + 1,
        shots: roundShots(round),
        seriesCount: round.series.length,
        occupiedSeriesCount: round.series.filter(series => series.shots.length > 0).length,
        selected: round.id === current?.id,
      }] : [];
    });
  }
  return (practice.rounds.find(round => round.id === roundId)?.series ?? []).map((series, index) => ({
    id: series.id,
    seriesId: series.id,
    number: index + 1,
    shots: series.shots,
    seriesCount: 1,
    occupiedSeriesCount: Number(series.shots.length > 0),
    selected: series.id === seriesId,
  }));
}

export function StagePicker({ kind, practice, stages=[], tournamentName, roundId, seriesId, onChoose, onClose, onNewRound, onDelete, keepOneShot }: StagePickerProps) {
  const { preferences } = useTrainingPreferences();
  const titleId = useId();
  const confirmTitleId = useId();
  const sheet = useRef<HTMLDialogElement>(null);
  const confirm = useRef<HTMLDialogElement>(null);
  const drag = useRef<{ id: number; y: number } | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const isRound = kind === 'round';
  const entries = stageEntries(kind, practice, roundId, seriesId);
  const canStartRound = (currentSeries(practice)?.round.series ?? []).some(series => series.shots.length > 0);
  const roundNumber = practice.rounds.findIndex(round => round.id === roundId) + 1;
  const totalShots = keepOneShot ? practice.rounds.reduce((sum, round) => sum + roundShots(round).length, 0) : 0;
  const dismiss = useSheetDismiss(sheet, onClose);
  useSheetTouchDismiss(sheet, dismiss);

  useLayoutEffect(() => openModal(sheet.current), []);
  useLayoutEffect(() => openModal(confirm.current), [confirmation]);

  function startDrag(event: PointerEvent<HTMLElement>) {
    if (event.pointerType === 'touch' || event.button !== 0) return;
    drag.current = { id: event.pointerId, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function endDrag(event: PointerEvent<HTMLElement>) {
    const start = drag.current;
    drag.current = null;
    if (start?.id === event.pointerId && event.clientY - start.y >= 65) dismiss();
  }

  async function finishConfirmation() {
    if (!confirmation) return;
    const saved = await (confirmation.type === 'new-round' ? onNewRound?.() : onDelete(confirmation.entry.id));
    if (saved) onClose();
    else setConfirmation(null);
  }

  const confirmEntry = confirmation?.type === 'delete' ? confirmation.entry : null;
  const removing=new Set(confirmEntry ? isRound
    ? practice.rounds.find(r=>r.id===confirmEntry.id)?.series.map(s=>s.id)
    : [confirmEntry.id] : []);
  const affected=[...stages,...practice.sparrings??[]].flatMap((stage,i)=>{
    const count=stage.seriesIds.filter(id=>removing.has(id)).length;
    if(!count)return [];
    const name=stage.title || (stage.kind==='duel'?'Дуэль':stage.kind==='qualification'?'Квалификация':'Пристрелка');
    return [[(i+1)+'. '+name,stage.opponent,stage.result].filter(Boolean).join(' · ')];
  });
  const confirmTitle = confirmEntry
    ? (isRound ? `Удалить раунд ${confirmEntry.number}?` : 'Удалить серию?')
    : 'Начать новый раунд?';
  const confirmDescription = confirmEntry
    ? (isRound
      ? `${stageVolume(confirmEntry.seriesCount, confirmEntry.shots.length)}. Попадания этих серий будут удалены. Тренировка останется.`
      : `${count(confirmEntry.shots.length,'стрела','стрелы','стрел')}. Попадания этой серии будут удалены.`)
    : 'Внесённые попадания останутся в текущем раунде. Пропущенные стрелы и серии не добавятся. Новый раунд начнётся с первой серии.';

  return <>
    <dialog ref={sheet} className="stage-picker" aria-labelledby={titleId} data-testid="stage-picker" data-gesture-sheet
      onCancel={event => { event.preventDefault(); dismiss(); }}
      onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
      <div className="stage-picker__content" data-testid={`training-${isRound ? 'rounds' : 'series'}-sheet`}>
        <header className="stage-picker__header" onPointerDown={startDrag} onPointerUp={endDrag}
          onPointerCancel={() => { drag.current = null; }}>
          <span className="stage-picker__handle" aria-hidden="true" />
          <h2 id={titleId}>{isRound ? 'Раунды тренировки' : `Серии · раунд ${roundNumber}`}</h2>
        </header>
        <ul className="stage-picker__list">
          {entries.map(entry => {
            const label = `${isRound ? 'Раунд' : 'Серия'} ${entry.number}`;
            const deleteLabel = `Удалить ${isRound ? 'раунд' : 'серию'} ${entry.number}`;
            const result = summarize(entry.shots);
            const average = formatAverage(result.average, preferences.averageHundredths);
            const rank = isRound && !preferences.hideScores && statisticVisible(preferences, 'norms') && entry.shots.length
              ? roundRank(practice, entry.id, preferences.rankCategory ?? null) : null;
            const rankLabel = rank?.label === 'ниже порога' ? 'Без разряда' : rank?.label;
            const rankDescription = rankLabel ? (rank?.finalResult ? 'Результат по нормативу: ' : 'Прогноз по среднему: ') + rankLabel : undefined;
            return <li key={entry.id} className={`stage-picker__card${isRound ? '' : ' stage-picker__card--series'}${entry.selected ? ' stage-picker__card--selected' : ''}`}>
              <button type="button" className={isRound ? 'stage-picker__select' : 'report-series stage-picker__series-select'}
                data-testid={`training-select-${kind}-${entry.number}`}
                aria-label={label} aria-description={rankDescription} aria-pressed={entry.selected}
                onClick={() => onChoose(entry.seriesId)}>
                {!isRound ? <SeriesResult number={entry.number} shots={entry.shots}
                  score={preferences.hideScores ? undefined : `${result.points}/${result.maximum}`}
                  average={preferences.hideScores ? undefined : average}
                  totalTestId={`training-series-result-${entry.number}`} showHits={!preferences.hideScores} /> : <><span className="stage-picker__headline">
                  <span className="stage-picker__name-group">
                    <span className="stage-picker__name">{label}</span>
                    {rank && rankLabel && <span className="stage-picker__rank" data-testid={`training-round-rank-${entry.number}`}
                      data-final={rank.finalResult} title={rankDescription}>
                      {rank.label !== 'ниже порога' && <RankMedal />}
                      <strong>{rank.label === 'ниже порога' ? '—' : rankLabel}</strong>
                    </span>}
                  </span>
                  {entry.selected && <span className="stage-picker__current"
                    data-testid={`training-current-${kind}-${entry.number}`}>{isRound ? 'Текущий' : 'Текущая'}</span>}
                </span>
                {!preferences.hideScores && (!isRound || entry.shots.length > 0) && <span className="stage-picker__result"
                  data-testid={`training-${kind}-result-${entry.number}`}>
                  {result.points}/{result.maximum} очков · средний {average}
                </span>}
                <span className="stage-picker__volume" data-testid={`training-${kind}-volume-${entry.number}`}>
                  {isRound ? stageVolume(entry.occupiedSeriesCount, entry.shots.length) : `Стрел: ${entry.shots.length}`}
                </span>
                </>}
              </button>
              <button type="button" className="stage-picker__trash" aria-label={deleteLabel}
                data-testid={`remove-${kind}-${entry.number}`}
                disabled={keepOneShot && entry.shots.length === totalShots}
                title={keepOneShot && entry.shots.length === totalShots ? 'В тренировке должно остаться попадание' : undefined}
                onClick={() => setConfirmation({ type: 'delete', entry })}>
                <span className="stage-picker__bin" aria-hidden="true" />
              </button>
            </li>;
          })}
        </ul>
        {isRound && onNewRound && practice.savedAt === null && <div className="stage-picker__footer">
          <button type="button" className="primary stage-picker__new" data-testid="start-new-round"
            disabled={!canStartRound} onClick={() => setConfirmation({ type: 'new-round' })}>
            Начать новый раунд <span aria-hidden="true">+</span>
          </button>
        </div>}
      </div>
    </dialog>
    {confirmation && <dialog ref={confirm} className="stage-picker-confirm" aria-labelledby={confirmTitleId}
      onCancel={event => { event.preventDefault(); setConfirmation(null); }}
      onClick={event => { if (event.target === event.currentTarget) setConfirmation(null); }}>
      <div className="stage-picker-confirm__content">
        <h2 id={confirmTitleId}>{confirmTitle}</h2>
        <p>{confirmDescription}</p>
        {confirmEntry && (affected.length>0 || tournamentName && !stages.length) && <div role="alert">
          <strong>{tournamentName || 'Спарринг'} · изменится расчёт по стрелам</strong>
          {affected.map(label=><p key={label}>{label}</p>)}
        </div>}
        <div className="stage-picker-confirm__actions">
          <button type="button" autoFocus onClick={() => setConfirmation(null)}>Отмена</button>
          <button type="button" data-testid={confirmEntry ? `confirm-remove-${kind}` : 'confirm-new-round'}
            onClick={finishConfirmation}>{confirmEntry ? 'Удалить' : 'Начать раунд'}</button>
        </div>
      </div>
    </dialog>}
  </>;
}
