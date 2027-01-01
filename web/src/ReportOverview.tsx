import { GroupMatches, MatchReport } from './MatchReport.tsx';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BestSeriesCard } from './Gallery.tsx';
import { galleryEnabled } from './gallery.ts';
import { currentSeries, findSeries, roundShots } from './practice.ts';
import { StagePicker } from './StagePicker.tsx';
import type { Practice } from './practice.ts';
import type { DiaryEntry } from './persistence.ts';
import { stagesForEntry } from './tournament-stages.ts';
import { tournamentLinks, tournamentTitle } from './tournaments.ts';
import type { Tournament } from './tournaments.ts';
import { getTargetProfile, summarize } from './target.ts';
import type { Conditions } from './conditions.ts';
import type { Shot } from './target.ts';
import { SeriesResult } from './SeriesResult.tsx';
import { formatAverage } from './preferences.ts';
import { useTrainingPreferences } from './TrainingPreferences.tsx';
import { TechniqueReflection } from './TechniqueReflection.tsx';
import { techniqueFocusItems } from './technique.ts';
import type { TechniqueSelection } from './technique.ts';
import { RankTag } from './SportRanks.tsx';
import { roundRank } from './sport-ranks.ts';
import { TrainingMeanTrend } from './TrainingMeanTrend.tsx';
import type { TrendSeriesPosition } from './TrainingMeanTrend.tsx';
import { TrainingReportMetrics } from './TrainingReportMetrics.tsx';
import type { TrainingMoment } from './training-moments.ts';
import { ExerciseRankCard } from './ExerciseRankCard.tsx';
import { statisticVisible } from './statistics-visibility.ts';
import { ReportExport } from './ReportExport.tsx';
import { PersonalRecordCard } from './PersonalRecordCard.tsx';
import { BottomSheet } from './ConditionsScreen.tsx';
import { Icon } from './TrainingChrome.tsx';
import { elapsedTrainingTime, formatTrainingTime, reportedTrainingStart } from './training-time.ts';
import type { TrainingTime } from './training-time.ts';
import type { DiaryNoteScope } from './diary-notes.ts';
import { SessionAchievements } from './AchievementNotices.tsx';
import type { AchievementGrant } from './achievement-ledger.ts';
import { frequentTrainingTitles } from './diary-history.ts';
import { TrainingTitleSuggestions } from './TrainingTitleSuggestions.tsx';
import './report-overview.css';

export type ReportPosition = { blocks: string[]; anchor: string; offset: number; series?: TrendSeriesPosition; roundId?: number };

export function captureReportPosition(body: HTMLElement | null): ReportPosition | undefined {
  if (!body || body.scrollTop <= 4) return;
  const top = body.getBoundingClientRect().top;
  const blocks = Array.from(body.querySelectorAll<HTMLElement>('[data-report-block]'));
  const anchor = blocks.find(block => block.getBoundingClientRect().bottom > top + 8);
  const trend = anchor?.querySelector<HTMLElement>('[data-trend-round][data-trend-series]');
  if (!anchor?.dataset.reportBlock) return;
  return {
    blocks: blocks.map(block => block.dataset.reportBlock!), anchor: anchor.dataset.reportBlock,
    offset: top - anchor.getBoundingClientRect().top,
    series: trend ? { round: Number(trend.dataset.trendRound), series: Number(trend.dataset.trendSeries) } : undefined,
  };
}

function result(shots: readonly Shot[], hundredths: boolean, showPoints: boolean, showAverage: boolean) {
  const { points, maximum, average } = summarize(shots);
  return [showPoints && `${points}/${maximum}`, showAverage && formatAverage(average, hundredths)].filter(Boolean).join(' · ');
}

function ReportIcon({ name }: { name: 'back' | 'target' | 'distance' | 'bow' }) {
  return <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {name === 'back' && <path d="M14 5l-7 7 7 7M7 12h14" />}
    {name === 'target' && <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>}
    {name === 'distance' && <path d="M3 12h18M7 8l-4 4 4 4m10-8 4 4-4 4M3 4v2m18-2v2" />}
    {name === 'bow' && <path d="M7 3q13 9 0 18L7 3m0 9h14m-4-4 4 4-4 4" />}
  </svg>;
}

function ReportDuration({ time }: { time: TrainingTime }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (time.activeSinceMs === null || time.endedAt !== undefined) return;
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [time.activeSinceMs, time.endedAt]);
  const elapsed = elapsedTrainingTime(time, now);
  if (elapsed === null) return null;
  const value = formatTrainingTime(elapsed);
  return <span className="report-duration" data-testid="report-training-time"
    aria-label={`${time.partial ? 'Учтённое время' : 'Время тренировки'} ${value}`}>
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="12" cy="13" r="8" /><path d="M9 2h6m-3 0v3m0 3v5l3 2m4-9 2-2" />
    </svg>{value}{time.partial && <small>учтено</small>}
  </span>;
}

export function ReportOverview({ practice, entries, entryId, tournaments = [], onBack, onSelectSeries, onResume, onTechnique, onChange, onOpenMemo, onRank, onRankReference, onRankProfile, onTrash, onNotes, onRename, grants, onAchievement, onOpenRecordSession, onPause, onRepeat, onDeleteStage, onRoomLeaderboard, roomFinalized, moment, onCorrectConditions, navigation, fatigueSeriesId, onLikePhoto }: {
  onCorrectConditions?: () => void;
  onLikePhoto?: (entryId: string, seriesId: number) => void;
  practice: Practice;
  entries: readonly DiaryEntry[];
  entryId: string | null;
  fatigueSeriesId?: number;
  tournaments?: readonly Tournament[];
  onBack: () => void;
  onSelectSeries: (seriesId: number) => void;
  onResume: (confirmedPauseId?: string) => Promise<boolean>;
  onTechnique: () => void;
  onChange: (next: Practice) => Promise<boolean>;
  onOpenMemo: (selection: TechniqueSelection) => void;
  onRank: (roundId: number) => void;
  onRankReference: () => void;
  onRankProfile: () => void;
  onTrash: (deleted: boolean) => Promise<boolean>;
  onNotes: (scope: DiaryNoteScope) => void;
  onRename: (title: string) => Promise<boolean>;
  grants: readonly AchievementGrant[];
  onAchievement: (id: 'APP04') => void;
  onOpenRecordSession: (id: string) => void;
  onPause: () => void;
  onRepeat?: () => void;
  onRoomLeaderboard?: () => void;
  roomFinalized?: boolean;
  moment?: TrainingMoment;
  onDeleteStage: (kind: 'round' | 'series', id: number) => Promise<boolean>;
  navigation?: { previous?: string; next?: string; position?: ReportPosition;
    open: (id: string, position?: ReportPosition) => void; restored: () => void };
}) {
  const reportBody = useRef<HTMLDivElement>(null);
  const restorePosition = navigation?.position;
  useLayoutEffect(() => {
    const body = reportBody.current;
    if (!body || !restorePosition || !navigation) return;
    const blocks = Array.from(body.querySelectorAll<HTMLElement>('[data-report-block]'));
    const current = restorePosition.blocks.indexOf(restorePosition.anchor);
    const candidates = [restorePosition.anchor, ...restorePosition.blocks.slice(current + 1), ...restorePosition.blocks.slice(0, current).reverse()];
    const round = restorePosition.roundId === undefined ? null : body.querySelector<HTMLElement>(`[data-report-round-id="${restorePosition.roundId}"]`);
    const target = round ?? candidates.map(id => blocks.find(block => block.dataset.reportBlock === id)).find(Boolean);
    if (target) {
      const offset = target.dataset.reportBlock === restorePosition.anchor
        ? Math.min(restorePosition.offset, Math.max(0, target.offsetHeight - 32)) : 0;
      body.scrollTop += target.getBoundingClientRect().top - body.getBoundingClientRect().top + offset;
    }
    navigation.restored();
  }, [restorePosition, navigation]);

  function openNeighbor(id: string) {
    navigation?.open(id, captureReportPosition(reportBody.current));
  }
  const { preferences } = useTrainingPreferences();
  const [exportOpen, setExportOpen] = useState(false);
  const [conditionsOpen, setConditionsOpen] = useState(false);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [resumeBusy, setResumeBusy] = useState(false);
  const [resumeError, setResumeError] = useState(false);
  const entry = entries.find(entry => entry.id === entryId);
  const tournament = entryId ? tournamentLinks(tournaments).get(entryId) : undefined;
  const tournamentName = tournament ? tournamentTitle(tournament.tournament) : undefined;
  const deleted = !!entry?.deletedAt;
  const [trashOpen, setTrashOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [structure, setStructure] = useState<'rounds' | number | null>(null);
  const [renameDraft, setRenameDraft] = useState<string | null>(null);
  const [renameError, setRenameError] = useState(false);
  const menu = useRef<HTMLDialogElement>(null);
  const rename = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { if (menuOpen && !menu.current?.open) menu.current?.showModal(); }, [menuOpen]);
  const renameOpen = renameDraft !== null;
  useLayoutEffect(() => { if (renameOpen && !rename.current?.open) rename.current?.showModal(); }, [renameOpen]);
  const visible = (feature: Parameters<typeof statisticVisible>[1]) => statisticVisible(preferences, feature);
  const summary = (shots: readonly Shot[]) => result(shots, preferences.averageHundredths, visible('result'), visible('average'));
  const technique = practice.techniqueUses?.at(-1)?.selection;
  const focus = techniqueFocusItems(technique).map(item => item.text);
  const hasShots = practice.rounds.some(round => round.series.some(series => series.shots.length > 0));
  const uniqueConditions = new Map<string, Conditions>();
  for (const round of practice.rounds) for (const series of round.series) {
    if (series.shots.length) uniqueConditions.set(JSON.stringify(series.conditions), series.conditions);
  }
  const current = currentSeries(practice);
  const currentConditions = current?.series.conditions;
  if (!uniqueConditions.size && currentConditions) uniqueConditions.set(JSON.stringify(currentConditions), currentConditions);
  const canResume = !!entry && !!(practice.savedAt || entry.paused) && !deleted;
  const activeOther = entries.find(item => item.id !== entryId && item.practice.savedAt === null && !item.paused && !item.deletedAt);
  const start = entry && reportedTrainingStart(entry);

  return <main className="report-page" data-testid="journal-report" data-tournament={tournament ? true : undefined}>
    <header className="report-header">
      <div className="report-bar">
        <button type="button" className="report-back" aria-label="Назад" onClick={onBack}><ReportIcon name="back" /></button>
        <h1 title={tournamentName ?? entry?.title}>{tournament && <span className="report-tournament-mark" aria-label="Турнир"><Icon name="trophy" /></span>}{entry?.title || tournamentName || 'Тренировка'}</h1>
        <div className="report-heading-actions">
          <SessionAchievements grants={grants} />
          {onRoomLeaderboard && <button type="button" className="icon-button report-room-action" aria-haspopup="dialog"
            aria-label={roomFinalized ? 'Итоги комнаты' : 'Таблица комнаты'} onClick={onRoomLeaderboard}><Icon name="group" /></button>}
          {canResume && <button type="button" className="icon-button" aria-label="Продолжить тренировку" data-testid="session-resume" onClick={() => setResumeOpen(true)}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
          </button>}
          {hasShots && entry && <button type="button" className="icon-button" aria-label="Поделиться тренировкой" data-testid="report-share" onClick={() => setExportOpen(true)}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="6" cy="12" r="3" /><circle cx="18" cy="5" r="3" /><circle cx="18" cy="19" r="3" /><path d="m9 10 6-4M9 14l6 4" /></svg>
          </button>}
          {entry && <button type="button" className="icon-button" aria-label="Действия с тренировкой" aria-haspopup="dialog" aria-expanded={menuOpen}
            data-testid="report-menu-open" onClick={() => setMenuOpen(true)}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              {[5, 12, 19].map(y => <circle key={y} cx="12" cy={y} r="1.65" />)}
            </svg>
          </button>}
        </div>
      </div>
      {start && <time className="report-start" data-testid="report-training-start" dateTime={start.iso}>{start.label}</time>}
    </header>
    <div className="report-body" data-testid="report-screen" ref={reportBody}>
      {entry?.groupSparId && !deleted && <GroupMatches me={entry.groupSparId} history={entry.groupRoomHistory}/>}
      {!deleted && <MatchReport practice={practice} entries={entries} official={(tournament?.start.stages??[]).filter(s=>s.entryId===entryId || s.additional?.some(part=>part.entryId===entryId))}/>}
      {practice.savedAt === null && (!!focus.length || !!technique?.versionId) && <button type="button" className="report-focus" data-testid="report-technique-focus" onClick={onTechnique}>
        <span aria-hidden="true">☷</span><span>{focus.length ? focus.join(' · ') : technique?.title}</span>
      </button>}
      {practice.savedAt !== null && !deleted && <TechniqueReflection practice={practice} onChange={onChange} onOpenMemo={onOpenMemo} />}
      {deleted && <button type="button" className="report-resume" onClick={async () => { if (await onTrash(false)) onBack(); }}>Восстановить тренировку</button>}
      {entry && !practice.savedAt && !entry.paused && !deleted && <button type="button" className="report-resume" data-testid="session-pause" onClick={onPause}>Приостановить тренировку</button>}
      {!hasShots && <p className="report-empty">Нет попаданий</p>}
      <TrainingReportMetrics practice={practice} entries={entries} onRankReference={onRankReference} onRankProfile={onRankProfile} moment={moment} reportId={entryId ?? undefined}
        bestSeries={entry && !deleted && <BestSeriesCard entry={{ ...entry, practice }} entries={entries} onLike={onLikePhoto} onOpen={onSelectSeries} showStoredPhoto={galleryEnabled(preferences)} />}
        duration={entry?.trainingTime && visible('training_time') ? <ReportDuration time={entry.trainingTime} /> : undefined} overview={{
      records: visible('records') && !!entry?.personalRecords?.length && <PersonalRecordCard records={entry.personalRecords}
        availableSessionIds={new Set(entries.filter(item => !item.deletedAt && item.practice.savedAt).map(item => item.id))}
        onSession={onOpenRecordSession} />,
      series: visible('series') && practice.rounds.map((round, roundIndex) => {
        const shots = roundShots(round);
        if (!shots.length) return null;
        let cumulative = 0;
        return <section className="report-round" key={round.id} data-report-round-id={round.id} data-testid={`report-round-${roundIndex + 1}`}
          data-wide-series-number={round.series.some((end, index) => index >= 9 && end.shots.length > 0) || undefined}>
          <div className="report-round-heading">
            <h3 data-testid={`report-round-total-${roundIndex + 1}`}>Раунд {roundIndex + 1}{summary(shots) && ` · ${summary(shots)}`}</h3>
            {visible('norms') && <RankTag rank={roundRank(practice, round.id, preferences.rankCategory ?? null)} testId={`report-rank-${roundIndex + 1}`} onOpen={() => onRank(round.id)} />}
          </div>
          {round.series.map((series, seriesIndex) => {
            const result = summarize(series.shots);
            cumulative += result.points;
            return series.shots.length > 0 && <button type="button" className="report-series"
              key={series.id} data-testid={`report-end-${series.id}`} disabled={deleted} onClick={() => onSelectSeries(series.id)}>
              <SeriesResult number={seriesIndex + 1} shots={series.shots}
                score={visible('result') ? `${result.points}/${result.maximum}` : undefined}
                average={visible('average') ? formatAverage(result.average, preferences.averageHundredths) : undefined}
                totalTestId={`report-series-total-${series.id}`} showHits={visible('result')}
                cumulative={visible('result') ? cumulative : undefined} />
            </button>;
          })}
        </section>;
      }),
      mean_trend: visible('mean_trend') && <TrainingMeanTrend practice={practice} notes={deleted ? [] : entry?.notes}
        initialSeriesPosition={restorePosition?.series} fatigueSeriesId={deleted ? undefined : fatigueSeriesId} />,
      norms: hasShots && visible('norms') && <ExerciseRankCard practice={practice} category={preferences.rankCategory ?? null}
        onProfile={onRankProfile} onOpenReference={onRankReference} />,
      }} />
    </div>
    {navigation && (navigation.previous || navigation.next) && <nav className="report-neighbors" aria-label="Соседние тренировки">
      <button type="button" aria-label="Предыдущая" title="Предыдущая тренировка" disabled={!navigation.previous} onClick={() => openNeighbor(navigation.previous!)}>
        <Icon name="left" />
      </button>
      <button type="button" aria-label="Следующая" title="Следующая тренировка" disabled={!navigation.next} onClick={() => openNeighbor(navigation.next!)}>
        <Icon name="right" />
      </button>
    </nav>}
    {menuOpen && entry && <dialog ref={menu} className="report-menu" aria-label="Действия с тренировкой"
      onCancel={event => { event.preventDefault(); setMenuOpen(false); }}
      onClick={event => { if (event.target === event.currentTarget) setMenuOpen(false); }}>
      <div className="report-menu-items">
        {!deleted && <button type="button" onClick={() => {
          setMenuOpen(false); setRenameError(false); setRenameDraft(entry.title ?? '');
        }}>Редактировать название</button>}
        <button type="button" data-testid="report-conditions-open" disabled={!uniqueConditions.size}
          onClick={() => { setMenuOpen(false); setConditionsOpen(true); }}>Условия тренировки</button>
        {(!deleted || !!entry.notes?.length) && <button type="button" onClick={() => { setMenuOpen(false); onNotes({}); }}>Заметки тренировки</button>}
        {onRepeat && <button type="button" data-testid="session-repeat" onClick={() => { setMenuOpen(false); onRepeat(); }}>Повторить тренировку</button>}
        {!deleted && hasShots && <button type="button" data-testid="session-rounds"
          onClick={() => { setMenuOpen(false); setStructure('rounds'); }}>Раунды и серии</button>}
        {!deleted && <button type="button" className="report-menu-delete" disabled={!canResume}
          title={canResume ? undefined : 'Сначала заверши или приостанови тренировку'}
          onClick={() => { setMenuOpen(false); setTrashOpen(true); }}>Удалить тренировку</button>}
      </div>
    </dialog>}
    {structure !== null && current && <StagePicker key={structure} tournamentName={tournamentName} stages={stagesForEntry(tournament?.start.stages??[],entryId)} kind={structure === 'rounds' ? 'round' : 'series'}
      practice={practice} roundId={structure === 'rounds' ? current.round.id : structure} seriesId={-1} keepOneShot={practice.savedAt !== null}
      onClose={() => setStructure(structure === 'rounds' ? null : 'rounds')}
      onChoose={id => {
        if (structure === 'rounds') {
          const chosen = findSeries(practice, id);
          if (chosen) setStructure(chosen.round.id);
        } else {
          setStructure(null);
          onSelectSeries(id);
        }
      }}
      onDelete={id => onDeleteStage(structure === 'rounds' ? 'round' : 'series', id)} />}
    {renameOpen && <dialog ref={rename} className="confirm report-rename" aria-labelledby="report-rename-title"
      onCancel={event => { event.preventDefault(); setRenameDraft(null); }}
      onClick={event => { if (event.target === event.currentTarget) setRenameDraft(null); }}>
      <form onSubmit={async event => {
        event.preventDefault();
        if (await onRename(renameDraft)) setRenameDraft(null);
        else setRenameError(true);
      }}>
        <h2 id="report-rename-title">Редактировать название</h2>
        <input autoFocus type="text" aria-label="Название тренировки" placeholder="Тренировка" maxLength={5000} value={renameDraft}
          onChange={event => { setRenameDraft(event.currentTarget.value); setRenameError(false); }} />
        <TrainingTitleSuggestions titles={frequentTrainingTitles(entries)} onChoose={title => { setRenameDraft(title); setRenameError(false); }} />
        {renameError && <p role="alert">Не удалось сохранить название. Попробуй ещё раз.</p>}
        <div className="confirm-actions">
          <button type="button" onClick={() => setRenameDraft(null)}>Отмена</button>
          <button type="submit" className="primary">Сохранить</button>
        </div>
      </form>
    </dialog>}
    {hasShots && entry && <ReportExport entry={{ ...entry, practice }} entries={entries} grants={grants} open={exportOpen} onClose={() => setExportOpen(false)} onAchievement={onAchievement} />}
    {conditionsOpen && <BottomSheet title="Условия тренировки" onClose={() => setConditionsOpen(false)}>
      <div className="report-conditions" data-testid="report-conditions">
        {[...uniqueConditions].map(([key, conditions]) => <div key={key} className="report-condition-group">
          <span aria-label={`Мишень: ${conditions.targetDiameterMm / 10} см, ${getTargetProfile(conditions.targetProfileId)?.title}`}>
            <ReportIcon name="target" />{conditions.targetDiameterMm / 10} см · {getTargetProfile(conditions.targetProfileId)?.title}
          </span>
          <span aria-label={`Дистанция: ${conditions.distanceMeters} м`}><ReportIcon name="distance" />{conditions.distanceMeters} м</span>
          {conditions.equipment && <span className="report-condition-kit" aria-label={`Комплект: ${conditions.equipment.name}`}>
            <ReportIcon name="bow" />{conditions.equipment.name}
          </span>}
        </div>)}
      </div>
      {onCorrectConditions && <button type="button" className="primary" data-testid="report-correct-conditions" onClick={() => {
        setConditionsOpen(false);
        onCorrectConditions();
      }}>Исправить условия</button>}
    </BottomSheet>}
    {resumeOpen && canResume && <BottomSheet title="Продолжить тренировку?" className="report-resume-sheet" onClose={() => {
      setResumeOpen(false); setResumeError(false);
    }} onDismissRequest={() => !resumeBusy} startAtTop>
      {activeOther && <p className="report-resume-warning">
        Сейчас активна {activeOther.title ? <>тренировка «{activeOther.title}»</> : 'другая тренировка'}. Она будет приостановлена, все попадания сохранятся.
      </p>}
      {resumeError && <p role="alert" className="report-resume-warning">Не удалось продолжить тренировку. Проверь состояние дневника и повтори.</p>}
      <button type="button" className="primary" data-testid="session-resume-confirm" disabled={resumeBusy} onClick={async () => {
        if (resumeBusy) return;
        setResumeBusy(true);
        setResumeError(false);
        try {
          if (await onResume(activeOther?.id)) setResumeOpen(false);
          else setResumeError(true);
        } finally { setResumeBusy(false); }
      }}>{resumeBusy ? 'Сохраняем…' : activeOther ? 'Приостановить и продолжить' : 'Продолжить'}</button>
    </BottomSheet>}
    {trashOpen && <BottomSheet title="Удалить тренировку?" onClose={() => setTrashOpen(false)}>
      <p>Тренировка переместится в корзину. Её можно восстановить из истории.</p>
      <button type="button" className="report-resume" onClick={async () => { if (await onTrash(true)) { setTrashOpen(false); onBack(); } }}>В корзину</button>
    </BottomSheet>}
  </main>;
}
