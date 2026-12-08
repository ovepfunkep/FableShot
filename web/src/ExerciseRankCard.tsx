import { useId, useMemo, useState } from 'react';
import { confirmedExerciseRanks, trainingRankPace } from './exercise-rank.ts';
import type { Practice } from './practice.ts';
import { formatAverage } from './preferences.ts';
import { ConfirmedExerciseResult, RankDetails, RankMedal } from './SportRanks.tsx';
import { rankDisplayLabel } from './sport-ranks.ts';
import type { RankCategory } from './sport-ranks.ts';
import { useTrainingPreferences } from './TrainingPreferences.tsx';
import { statisticVisible } from './statistics-visibility.ts';
import { ExerciseThresholdTable } from './ExerciseThresholdTable.tsx';
import './exercise-rank.css';

export function ExerciseRankCard({ practice, category, onProfile, onOpenReference }: {
  practice: Practice;
  category: RankCategory | null;
  onProfile: () => void;
  onOpenReference: () => void;
}) {
  const titleId = useId();
  const { preferences } = useTrainingPreferences();
  const [details, setDetails] = useState(false);
  const rank = useMemo(() => trainingRankPace(practice, category), [practice, category]);
  const confirmed = useMemo(() => confirmedExerciseRanks(practice, category)[0], [practice, category]);
  const { evaluation } = rank;
  const showAverage = statisticVisible(preferences, 'average');
  const showVolume = statisticVisible(preferences, 'volume');
  const showResult = statisticVisible(preferences, 'result');

  return <section className="exercise-rank" aria-labelledby={titleId} data-testid="report-exercise-rank">
    <header>
      <h3 id={titleId}>Нормативы</h3>
      <button type="button" className="training-mean-help" aria-label="Разбор уровня по среднему и нормативов" data-testid="exercise-rank-open" onClick={() => setDetails(true)}>?</button>
    </header>
    {evaluation && category ? <>
      <div className="exercise-rank__summary">
        <p className="exercise-rank__level" data-testid="exercise-rank-level">
          {evaluation.pace && <RankMedal />}
          Уровень по среднему · {rankDisplayLabel(rank.label)}
        </p>
        {(showResult || showAverage) && <p className="exercise-rank__score">
          {showResult && <><strong>{evaluation.points}</strong> / {evaluation.entered * 10}</>}
          {showResult && showAverage && ' · '}
          {showAverage && <>ср. <strong>{formatAverage(evaluation.average, true)}</strong></>}
        </p>}
      </div>
      <ExerciseThresholdTable key={evaluation.exercise.id} mode="training-pace" evaluation={evaluation}
        showAverage={showAverage} showVolume={showVolume} />
    </> : category ? <p data-testid="exercise-rank-unavailable">{rank.reason}</p> : <button type="button" className="rank-open-reference"
      onClick={onProfile}>Указать пол в профиле</button>}
    {confirmed && <ConfirmedExerciseResult rank={confirmed} showResult={showResult} showVolume={showVolume} />}
    {details && <RankDetails rank={rank} trainingPractice={practice} onClose={() => setDetails(false)}
      rankForCategory={category => trainingRankPace(practice, category)} onProfile={onProfile}
      onOpenReference={() => { setDetails(false); onOpenReference(); }} />}
  </section>;
}
