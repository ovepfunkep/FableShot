import { ChoicePicker } from './ChoicePicker.tsx';
import { useMemo, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { getAchievementDefinition } from './achievement-catalog.ts';
import { BottomSheet } from './ConditionsScreen.tsx';
import { CompositeScoreCard } from './CompositeScoreCard.tsx';
import { conditionsKey } from './composite-scoring.ts';
import type { Conditions } from './conditions.ts';
import { hitGeometry, maximumSpread } from './hit-map.ts';
import { useReportView } from './report-view.ts';
import type { Practice, Series } from './practice.ts';
import type { DiaryEntry } from './persistence.ts';
import { personalRecordContext, personalRecordTitle, personalRecordValue } from './personal-record-events.ts';
import { ProgressScoreCard } from './ProgressScoreCard.tsx';
import { formatAverage } from './preferences.ts';
import { getTargetProfile, summarize } from './target.ts';
import type { Shot } from './target.ts';
import { TrainingHitMap } from './TrainingHitMap.tsx';
import { NumberedArrowAnalysis } from './NumberedArrowAnalysis.tsx';
import { ReportRoundFilter } from './ReportRoundFilter.tsx';
import { ShotDistribution } from './ShotDistribution.tsx';
import type { DistributionView } from './ShotDistribution.tsx';
import { distributionLineCuts } from './shot-distribution-layout.ts';
import { exerciseRank, exerciseRankCoverage, exerciseRankDisplay } from './exercise-rank.ts';
import type { TrainingMoment } from './training-moments.ts';
import { RankDetails, RankMedal } from './SportRanks.tsx';
import { useTrainingPreferences } from './TrainingPreferences.tsx';
import { reportBlockOrder, statisticVisible } from './statistics-visibility.ts';
import type { ReportBlock } from './statistics-visibility.ts';
import './training-report-metrics.css';

type ScopedSeries = Series & { round: number; roundId: number; number: number };
type Scope = { key: string; conditions: Conditions; series: ScopedSeries[] };

function reportScopes(practice: Practice): Scope[] {
  const scopes = new Map<string, Scope>();
  practice.rounds.forEach((round, r) => round.series.forEach((series, s) => {
    if (!series.shots.length) return;
    const key = conditionsKey(series.conditions);
    let scope = scopes.get(key);
    if (!scope) {
      scope = { key, conditions: series.conditions, series: [] };
      scopes.set(key, scope);
    }
    scope.series.push({ ...series, round: r + 1, roundId: round.id, number: s + 1 });
  }));
  return [...scopes.values()];
}

function scopeLabel(scope: Scope): string {
  const { distanceMeters, targetDiameterMm, targetProfileId, equipment } = scope.conditions;
  return [`${distanceMeters} м`, `${targetDiameterMm / 10} см`, getTargetProfile(targetProfileId)?.title,
    equipment?.name].filter(Boolean).join(' · ');
}

function FinishHighlight({ moment }: { moment: TrainingMoment }) {
  const { preferences } = useTrainingPreferences();
  const average = (value: number) => formatAverage(value, preferences.averageHundredths);
  const labels = { rank: 'Новый норматив', series: 'Чистая серия', record: 'Личный рекорд', progress: 'Заметный прогресс' };
  const achievement = moment.kind === 'series' && moment.achievementId ? getAchievementDefinition(moment.achievementId) : undefined;
  const detail = moment.kind === 'rank' ? moment.level : moment.kind === 'series' ? `${moment.arrows * 10}/${moment.arrows * 10}`
    : moment.kind === 'record' ? personalRecordValue(moment.recordKind, moment.value)
    : `${average(moment.previous)} → ${average(moment.value)} · ${moment.distance} м`;
  const context = moment.kind === 'record' ? personalRecordContext(moment.recordKind, moment.label) : '';
  return <div className="training-finish-highlight" data-testid="training-finish-highlight" data-moment={moment.kind}
    data-celebrate={preferences.celebrationEffects !== false}>
    <span>{moment.kind === 'record' ? personalRecordTitle(moment.recordKind) : achievement?.title ?? labels[moment.kind]}</span><strong>{detail}</strong>
    {context && <small className="training-finish-record-conditions">{context}</small>}
  </div>;
}

export function ReportResultCard({ points, maximum, duration, rank, highlight, children, moment, preview = false, outline }: {
  points?: number; maximum: number; duration?: ReactNode; rank?: ReactNode; highlight?: ReactNode;
  children?: ReactNode; moment?: TrainingMoment['kind']; preview?: boolean; outline?: string;
}) {
  return <section className="report-metrics-card report-metrics-result" aria-label={preview ? 'Пример результата' : 'Результат'}
    data-testid={preview ? 'theme-result-preview' : 'report-result'} data-finish-moment={moment}
    data-score-outline={outline ? true : undefined} style={outline ? { '--score-outline': outline } as CSSProperties : undefined}>
    {highlight}
    <div className="report-result-score-row">
      <div className="report-result-main">
        <div className="report-result-label"><h3>{preview ? 'Пример результата' : points === undefined ? 'Показатели' : 'Результат'}</h3>{duration}</div>
        {points !== undefined && <div className="report-metrics-score" data-testid={preview ? undefined : 'report-result-score'}><strong>{points}</strong><span>/ {maximum}</span></div>}
      </div>
      {rank}
    </div>
    {points !== undefined && <progress aria-label="Доля от максимума" value={points} max={maximum} />}
    {children}
  </section>;
}

function ResultCard({ shots, diameterMm, practice, onRankReference, onRankProfile, moment, duration }: {
  shots: readonly Shot[]; diameterMm: number | null; practice: Practice; onRankReference: () => void;
  onRankProfile: () => void; moment?: TrainingMoment; duration?: ReactNode;
}) {
  const { preferences } = useTrainingPreferences();
  const [rankOpen, setRankOpen] = useState(false);
  const { points, maximum, average } = summarize(shots);
  const geometry = diameterMm === null ? null : hitGeometry(shots, diameterMm);
  const spread = preferences.maximumSpread && diameterMm !== null ? maximumSpread(shots, diameterMm) : geometry?.rmsMm;
  const spreadLabel = preferences.maximumSpread ? 'Макс. разброс' : 'Разброс RMS';
  const visible = (feature: Parameters<typeof statisticVisible>[1]) => statisticVisible(preferences, feature);
  const showGrouping = diameterMm !== null && visible('grouping');
  const showOffset = diameterMm !== null && !visible('hit_map') && visible('offset');
  const rank = useMemo(() => exerciseRank(practice, preferences.rankCategory ?? null), [practice, preferences.rankCategory]);
  const rankDisplay = exerciseRankDisplay(rank);
  const rankCoverage = exerciseRankCoverage(rank);
  const hasMetrics = visible('average') || showGrouping || visible('volume') || showOffset;
  const highlight = moment && (moment.kind === 'rank' ? visible('norms') : moment.kind === 'progress' ? visible('average') : visible('result'));
  return <ReportResultCard points={visible('result') ? points : undefined} maximum={maximum} duration={duration}
    moment={highlight ? moment.kind : undefined} highlight={highlight && <FinishHighlight moment={moment} />}
    rank={visible('norms') && <button type="button" className="report-result-rank" title={rankCoverage?.explanation ?? rank.reason ?? (rank.finalResult ? 'Разряд по зачётным стрелам' : 'Прогноз по среднему баллу')}
        aria-label={rankCoverage ? `Разряд по зачётным стрелам · ${rankCoverage.label}` : 'Норматив тренировки'} aria-haspopup="dialog" onClick={() => setRankOpen(true)}
        data-forecast={rankDisplay.forecast}>
        <span>{rankDisplay.forecast ? 'Темп' : 'Разряд'}</span>
        <strong>{rankDisplay.label && rankDisplay.label !== '—' && <RankMedal />}<span data-testid="report-result-rank">{rankDisplay.label ?? '—'}</span></strong>
        {rankDisplay.actual && <span>{rankDisplay.actual}</span>}
        {rankCoverage && <span data-testid="report-result-rank-coverage">{rankCoverage.label}</span>}
      </button>}>
    {hasMetrics && <dl className="report-metric-grid report-result-metrics">
      {visible('average') && <div><dt>Средний</dt><dd data-testid="report-result-average">{formatAverage(average, preferences.averageHundredths)}</dd></div>}
      {showGrouping && <div><dt>{spreadLabel}</dt><dd data-testid="report-result-grouping">{spread == null ? '—' : `${formatAverage(spread, false)} мм`}</dd></div>}
      {visible('volume') && <div><dt>Стрел</dt><dd data-testid="report-result-volume">{shots.length}</dd></div>}
      {showOffset && <div><dt>Смещение</dt><dd>{geometry ? `${formatAverage(geometry.shiftMm, false)} мм` : '—'}</dd></div>}
    </dl>}
    {rankOpen && <RankDetails rank={rank} forecast={rankDisplay.actual ? rank.forecast : null} onClose={() => setRankOpen(false)}
      rankForCategory={category => exerciseRank(practice, category)} onProfile={onRankProfile}
      onOpenReference={() => { setRankOpen(false); onRankReference(); }} />}
  </ReportResultCard>;
}

function ZoneDistribution({ series, view, onView, reportId }: {
  series: readonly ScopedSeries[]; view: DistributionView; onView: (view: DistributionView) => void; reportId?: string;
}) {
  const [help, setHelp] = useState(false);
  const [selectedRound, setSelectedRound] = useReportView<number | null>(reportId, 'distributionRound', null);
  const rounds = [...new Set(series.map(entry => entry.round))];
  const round = selectedRound === null ? null : series.find(item => item.roundId === selectedRound)?.round ?? null;
  const scopedSeries = series.filter(entry => round === null || entry.round === round);
  const shots = scopedSeries.flatMap(entry => entry.shots);
  const { preferences } = useTrainingPreferences();
  const distribution = statisticVisible(preferences, 'distribution');
  const showShare = statisticVisible(preferences, 'zone_trend');
  const counts = new Array<number>(11).fill(0);
  for (const shot of shots) counts[shot.points]++;
  if (!distribution && !showShare) return null;
  return <section className="report-metrics-card" aria-label="Распределение попаданий" data-testid="report-zone-distribution">
    <header className="report-metrics-heading"><h3>{distribution ? 'Распределение попаданий' : 'Доля 10 и 10+9'}</h3>
      <button type="button" className="training-mean-help" aria-label="О распределении попаданий" onClick={() => setHelp(true)}><span className="design-help-glyph" aria-hidden="true">?</span></button>
    </header>
    <div className="shot-distribution-controls">
      <ReportRoundFilter rounds={rounds} value={round} onChange={value => setSelectedRound(series.find(item => item.round === value)?.roundId ?? null)} label="Раунд распределения попаданий" />
      {distribution && <div className="shot-distribution-views design-segments" role="group" aria-label="Вид распределения">
        <button type="button" aria-pressed={view === 'mosaic'} onClick={() => onView('mosaic')}>Мозаика</button>
        <button type="button" aria-pressed={view === 'pie'} onClick={() => onView('pie')}>Круговая</button>
      </div>}
    </div>
    <ShotDistribution key={round ?? 'all'} counts={counts} total={shots.length} view={view} reportId={reportId}
      scope={round === null ? null : selectedRound} showShares={showShare} showChart={distribution}
      lineCuts={distribution && view === 'mosaic' ? distributionLineCuts(scopedSeries) : undefined} />
    {help && <BottomSheet title="Распределение попаданий" onClose={() => setHelp(false)}>
      <p>В мозаике одна плитка соответствует стреле. Ромб отмечает попадание по габариту. Для длинной тренировки плитки показывают пропорции. Нажми на оценку или на долю десяток и девяток, чтобы выделить их на диаграмме.</p>
      <p>M — промах. X входит в десятки. Координаты для расчёта не нужны.</p>
    </BottomSheet>}
  </section>;
}

export function TrainingReportMetrics({ practice, entries, overview, onRankReference, onRankProfile, moment, reportId, duration }: {
  practice: Practice; entries: readonly DiaryEntry[]; overview: Partial<Record<ReportBlock, ReactNode>>; onRankReference: () => void; moment?: TrainingMoment; reportId?: string; duration?: ReactNode;
  onRankProfile: () => void;
}) {
  const { preferences, update } = useTrainingPreferences();
  const visible = (feature: Parameters<typeof statisticVisible>[1]) => statisticVisible(preferences, feature);
  const [selectedKey, setSelectedKey] = useReportView<string | null>(reportId, 'conditions', null);
  const distributionView = preferences.statisticsView?.distributionView === 'pie' ? 'pie' : 'mosaic';
  const setDistributionView = (view: DistributionView) => { void update({ ...preferences,
    statisticsView: { ...preferences.statisticsView, distributionView: view } }); };
  const scopes = useMemo(() => reportScopes(practice), [practice]);
  const scope = scopes.find(item => item.key === selectedKey) ?? scopes[0];
  const shots = useMemo(() => practice.rounds.flatMap(round => round.series.flatMap(series => series.shots)), [practice]);
  const mixed = scopes.length > 1;
  const showScopedGeometry = mixed && !visible('hit_map') && (visible('grouping') || visible('offset'));
  const mayShowResult = (['result', 'average', 'volume', 'norms'] as const).some(visible) ||
    !mixed && (visible('grouping') || !visible('hit_map') && visible('offset'));
  const blocks = { ...overview };
  if (scope && (mayShowResult || duration)) blocks.result = <ResultCard shots={shots} diameterMm={mixed ? null : scope.conditions.targetDiameterMm}
    practice={practice} onRankReference={onRankReference} onRankProfile={onRankProfile} moment={moment} duration={duration} />;
  if (!scope && duration) blocks.result = <section className="report-metrics-card report-metrics-result" data-testid="report-result">
    <div className="report-result-label"><h3>Результат</h3>{duration}</div>
  </section>;
  if (scope && (['result', 'average', 'volume', 'grouping', 'offset', 'norms', 'general_score', 'progress_score', 'hit_map', 'distribution', 'zone_trend', 'numbered_arrows'] as const).some(visible)) {
    Object.assign(blocks, {
      general_score: visible('general_score') && <CompositeScoreCard practice={practice} conditions={scope.conditions} />,
      progress_score: visible('progress_score') && <ProgressScoreCard key={`progress:${scope.key}`} practice={practice} series={scope.series} entries={entries} />,
      hit_map: visible('hit_map') && <TrainingHitMap key={`map:${scope.key}`} series={scope.series} conditions={scope.conditions} reportId={reportId} />,
      numbered_arrows: visible('numbered_arrows') && <NumberedArrowAnalysis key={`arrows:${scope.key}`} series={scope.series} />,
      distribution: (visible('distribution') || visible('zone_trend')) && <ZoneDistribution key={`distribution:${scope.key}`} series={scope.series} view={distributionView} onView={setDistributionView} reportId={reportId} />,
    });
  }
  const order = reportBlockOrder(preferences).filter(id => blocks[id]);
  const firstMetric = order.find(id => id !== 'result' && !(id in overview));
  const showScope = scope && mixed && (firstMetric || showScopedGeometry);
  const scopedGeometry = scope && showScopedGeometry ? hitGeometry(scope.series.flatMap(item => item.shots), scope.conditions.targetDiameterMm) : null;
  const scopedSpread = scope && showScopedGeometry && preferences.maximumSpread
    ? maximumSpread(scope.series.flatMap(item => item.shots), scope.conditions.targetDiameterMm) : scopedGeometry?.rmsMm;
  const scopeControls = showScope && <div className="report-scoped-controls">
    <div className="report-metrics-scope">
      <span>Условия расчёта</span>
      <ChoicePicker label="Условия расчёта" testId="report-metrics-scope" value={scope.key} onChange={setSelectedKey}
        options={scopes.map((item, index) => ({ value: item.key, label: `${index + 1}. ${scopeLabel(item)}` }))} />
    </div>
    {showScopedGeometry && <dl className="report-metric-grid report-scoped-geometry" aria-live="polite">
      {visible('grouping') && <div><dt>{preferences.maximumSpread ? 'Макс. разброс' : 'Разброс RMS'}</dt><dd>{scopedSpread == null ? '—' : `${formatAverage(scopedSpread, false)} мм`}</dd></div>}
      {visible('offset') && <div><dt>Смещение</dt><dd>{scopedGeometry ? `${formatAverage(scopedGeometry.shiftMm, false)} мм` : '—'}</dd></div>}
    </dl>}
  </div>;
  return <>{order.map(id => <ReportBlockSlot key={id} id={id}>
    {id === firstMetric && scopeControls}
    {blocks[id]}
  </ReportBlockSlot>)}
    {!firstMetric && scopeControls}
  </>;
}

function ReportBlockSlot({ id, children }: { id: ReportBlock; children: ReactNode }) {
  return <div className="report-ordered-block" data-report-block={id}>{children}</div>;
}
