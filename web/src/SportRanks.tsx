import { useRef, useState } from 'react';
import { BottomSheet } from './BottomSheet.tsx';
import type { ReactNode } from 'react';
import { bowCategoryName } from './equipment.ts';
import { formatAverage } from './preferences.ts';
import { rankDisplayLabel, RANK_CATEGORIES, RANK_DOCUMENT, RANK_LABELS, RANK_REFERENCE, RANK_SOURCE } from './sport-ranks.ts';
import type { RankBow, RankCategory, RankGroup, StageRank } from './sport-ranks.ts';
import { getTargetProfile } from './target.ts';
import { ExerciseThresholdTable } from './ExerciseThresholdTable.tsx';
import { confirmedExerciseRanks, exerciseRankCoverage } from './exercise-rank.ts';
import type { ConfirmedExerciseRank, TrainingRankPace } from './exercise-rank.ts';
import type { Practice } from './practice.ts';
import { useTrainingPreferences } from './TrainingPreferences.tsx';
import { statisticVisible } from './statistics-visibility.ts';
import './sport-ranks.css';

export function RankMedal() {
  return <svg className="rank-medal" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m6 3 3 7m9-7-3 7M9 3h6" /><circle cx="12" cy="15" r="5.5" /><path d="m10 15 1.5 1.5L14 14" />
  </svg>;
}

export function RankTag({ rank, onOpen, testId, compact = false }: { rank: StageRank; onOpen?: () => void; testId?: string; compact?: boolean }) {
  const label = rankDisplayLabel(rank.label);
  const forecast = !rank.finalResult && rank.evaluation?.pace;
  const contents = <><strong>{(forecast || compact && !!label) && <RankMedal />}{label ?? '—'}</strong>{!compact && <span>{rank.classLabel ?? 'Разряд'}</span>}</>;
  if (onOpen) return <button type="button" className={compact ? "rank-tag rank-tag-compact" : "rank-tag"} data-testid={testId} onClick={onOpen}
    aria-label={`${rank.scopeLabel} · ${forecast ? 'Прогноз ' : ''}${rank.label ?? 'разряд'}`}>{contents}</button>;
  return rank.label ? <span className="rank-tag" data-testid={testId}>{contents}</span> : null;
}

function RankDialog({ title, testId, onClose, children }: {
  title: string; testId: string; onClose: () => void; children: ReactNode;
}) {
  return <BottomSheet title={title} tag={testId} className="rank-dialog" onClose={onClose} startAtTop>
    <div className="rank-dialog-content">{children}</div>
  </BottomSheet>;
}

export function RankCategoryPreview({ category, profileCategory, onCategory, testId, onProfile, showPreviewLabel = true }: {
  category: RankCategory | null; onCategory: (category: RankCategory) => void; testId: string;
  profileCategory: RankCategory | null; onProfile: () => void; showPreviewLabel?: boolean;
}) {
  if (profileCategory === null) return <button type="button" className="rank-open-reference" onClick={onProfile}>Указать пол в профиле</button>;
  return <><div className="rank-filters" role="group" aria-label="Категория сравнения">
    {(['male', 'female'] as const).map(id => <button type="button" key={id} aria-pressed={category === id}
      data-testid={`${testId}-${id}`} onClick={() => onCategory(id)}>{id === 'male' ? 'М' : 'Ж'}</button>)}
  </div>{showPreviewLabel && category && category !== profileCategory && <p role="status">Предпросмотр · {RANK_CATEGORIES[category]}</p>}</>;
}

function RankSource() {
  return <div className="rank-source-links">
    <a href={RANK_SOURCE} target="_blank" rel="noreferrer">Источник ЕВСК</a>
    <a href={RANK_DOCUMENT} target="_blank" rel="noreferrer">Таблица XLS</a>
  </div>;
}

export function ConfirmedExerciseResult({ rank, showResult, showVolume }: {
  rank: ConfirmedExerciseRank; showResult: boolean; showVolume: boolean;
}) {
  const coverage = exerciseRankCoverage(rank);
  return <>
    <p className="exercise-rank__score" data-testid="confirmed-exercise-result">Подтверждённое упражнение · {rank.label}
      {showResult && ` · ${rank.evaluation.points} очков`}</p>
    {showVolume && coverage && <p className="exercise-rank__score" data-testid="rank-coverage">{coverage.label}</p>}
    {showVolume && coverage?.explanation && <p className="exercise-rank__score">{coverage.explanation}</p>}
  </>;
}

export function RankDetails({ rank: profileRank, trainingPractice, onClose, onOpenReference, rankForCategory, onProfile }: {
  rank: StageRank | TrainingRankPace; trainingPractice?: Practice; onClose: () => void; onOpenReference: () => void;
  rankForCategory: (category: RankCategory) => StageRank | TrainingRankPace; onProfile: () => void;
}) {
  const [preview, setPreview] = useState<RankCategory | null>(null);
  const { preferences } = useTrainingPreferences();
  const showAverage = statisticVisible(preferences, 'average');
  const showResult = statisticVisible(preferences, 'result');
  const showVolume = statisticVisible(preferences, 'volume');
  const rank = preview && profileRank.category ? rankForCategory(preview) : profileRank;
  const training = 'mode' in rank;
  const confirmed = training && trainingPractice ? confirmedExerciseRanks(trainingPractice, rank.category)[0] : undefined;
  const { evaluation, conditions } = rank;
  return <RankDialog title={`${rank.scopeLabel} · нормативы`} testId="rank-details" onClose={onClose}>
    <div className="rank-detail">
      {evaluation ? <>
        <div className="rank-summary">
          <div className="rank-summary-level"><span>{training ? 'Уровень по среднему' : rank.finalResult ? 'Результат упражнения' : 'Прогноз по среднему'}</span>
            <h3 data-testid="rank-headline">{rank.label && rankDisplayLabel(rank.label) !== '—' && <RankMedal />}{rankDisplayLabel(rank.label) ?? '—'}</h3></div>
          {(!training || showAverage) && <div className="rank-summary-average"><span>Средний балл</span>
            <strong data-testid="rank-average">{formatAverage(evaluation.average, true)}</strong></div>}
        </div>
        <dl className="rank-context">
          <div><dt>Лук</dt><dd>{bowCategoryName(evaluation.exercise.bow)}</dd></div>
          <div><dt>Дистанция</dt><dd>{evaluation.exercise.distance} м</dd></div>
          <div><dt>{training ? 'Справочная сетка' : 'Упражнение'}</dt><dd>{evaluation.exercise.arrows} стрел</dd></div>
        </dl>
        {training ? <>
          {(showResult || showVolume) && <div className="rank-volume" data-testid="rank-progress">
            {showResult && <strong>{evaluation.points} <small>очков</small></strong>}
            {showVolume && <span>{evaluation.entered} стрел</span>}
          </div>}
          <ExerciseThresholdTable key={evaluation.exercise.id} mode="training-pace" evaluation={evaluation}
            showAverage={showAverage} showVolume={false} />
        </> : rank.evaluation && <>
          <div className="rank-volume" data-testid="rank-progress"><strong>{evaluation.points} <small>очков</small></strong>
            <span>{evaluation.entered} из {evaluation.exercise.arrows} стрел</span>
            <progress value={Math.min(evaluation.entered, evaluation.exercise.arrows)} max={evaluation.exercise.arrows} aria-label="Объём упражнения" />
          </div>
          <ExerciseThresholdTable key={evaluation.exercise.id} evaluation={rank.evaluation} finalResult={rank.finalResult}
            saved={rank.finalResult} showAverage showVolume={false} />
        </>}
      </> : rank.category && <p className="rank-reason" data-testid="rank-unavailable">{rank.reason}</p>}
      {confirmed && <>
        <ConfirmedExerciseResult rank={confirmed} showResult={showResult} showVolume={showVolume} />
        {showResult && <details className="rank-calculation">
          <summary>Пороги подтверждённого упражнения</summary>
          <ExerciseThresholdTable key={confirmed.evaluation.exercise.id} evaluation={confirmed.evaluation} finalResult saved
            showAverage={showAverage} showVolume={false} />
        </details>}
      </>}
      <div className="rank-detail-actions">
        <RankCategoryPreview showPreviewLabel={false} profileCategory={profileRank.category} category={rank.category} testId="rank-category"
          onCategory={setPreview} onProfile={onProfile} />
        <button type="button" className="rank-open-reference" data-testid="rank-open-reference" onClick={onOpenReference}>Вся сетка <span aria-hidden="true">›</span></button>
      </div>
      <details className="rank-calculation">
        <summary data-testid="rank-help">Формулы и точные правила</summary>
        {conditions && <p data-testid="rank-target-conditions">{conditions.targetDiameterMm / 10} см · {getTargetProfile(conditions.targetProfileId)?.title}</p>}
        {training && <p>Уровень тренировки определяет средний балл всех записанных стрел, включая промахи. Его сравнивают с порогами ЕВСК в пересчёте на одну стрелу.</p>}
        {!training && !rank.finalResult && rank.evaluation?.projected != null && <p>Прогноз при сохранении среднего: {formatAverage(rank.evaluation.projected, true)} очков.</p>}
        <p>Для официального разряда также учитываются возраст и условия соревнований.</p>
        <RankSource />
      </details>
    </div>
  </RankDialog>;
}

const groups = [['recurve', 'КЛ'], ['barebow', 'КЛб'], ['compound', 'БЛ'], ['3d', '3Д']] as const;

export function RankReference({ initialBow, initialCategory = null, onClose, onProfile }: {
  initialBow?: RankBow | null; initialCategory?: RankCategory | null; onClose: () => void; onProfile: () => void;
}) {
  const [group, setGroup] = useState<RankGroup>(initialBow ?? 'barebow');
  const [preview, setPreview] = useState<RankCategory | null>(null);
  const category = initialCategory && (preview ?? initialCategory);
  const scroll = useRef<HTMLDivElement>(null);
  return <RankDialog title="Разрядная сетка" testId="rank-reference" onClose={onClose}>
    <div className="rank-reference">
      <div className="rank-filters" role="group" aria-label="Дисциплина">
        {groups.map(([id, label]) => <button type="button" key={id} aria-pressed={group === id}
          data-testid={`rank-grid-bow-${id}`} onClick={() => { setGroup(id); if (scroll.current) scroll.current.scrollTop = 0; }}>{label}</button>)}
      </div>
      <RankCategoryPreview category={category} profileCategory={initialCategory} onCategory={setPreview} testId="rank-grid-category" onProfile={onProfile} />
      {category && <div ref={scroll} className="rank-reference__scroll" data-testid="rank-grid-scroll" tabIndex={0} role="region" aria-label="Таблица нормативов">
        <table>
          <caption className="sr-only">Нормы в очках · {RANK_CATEGORIES[category]}</caption>
          <thead><tr><th scope="col">Дисциплина / упражнение</th>
            {RANK_LABELS.map(label => <th scope="col" key={label}>{label}</th>)}
          </tr></thead>
          <tbody>{RANK_REFERENCE.filter(row => row.group === group).map(row => <tr key={row.sourceRow} data-testid={`rank-grid-row-${row.sourceRow}`}>
            <th scope="row"><strong>{row.title}</strong>{row.volume && <span>{row.volume}</span>}{row.condition && <span>{row.condition}</span>}</th>
            {row[category].map((score, index) => <td key={RANK_LABELS[index]} data-testid={`rank-grid-cell-${row.sourceRow}-${index}`}>{score ?? '—'}</td>)}
          </tr>)}</tbody>
        </table>
      </div>}
      <RankSource />
    </div>
  </RankDialog>;
}
