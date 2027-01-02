import { sparRoomName } from './group-sparring.ts';
import { GroupMatches } from './MatchReport.tsx';
import { lazy, StrictMode, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Capacitor } from '@capacitor/core';
import { GalleryScreen, GallerySettings, GalleryGuide, PhotoHeart } from './Gallery.tsx';
import { SeriesPhotoView, SeriesViewToggle, loadSeriesPhotoMode, loadSeriesPhotoProcessing, saveSeriesPhotoMode } from './SeriesPhotoView.tsx';
import { galleryEnabled, autoDeleteEnabled, cleanGallery, finalizeGallery, togglePhotoLike } from './gallery.ts';
import { AndroidUpdateCard } from './AndroidUpdateCard.tsx';
import { useAndroidUpdates } from './android-updates.ts';
import { createRoot } from 'react-dom/client';
import { useAppBack } from './app-back.ts';
import { captureReportPosition, ReportOverview } from './ReportOverview.tsx';
import type { ReportPosition } from './ReportOverview.tsx';
import { grantHost, reconcileTournamentAwards } from './competition-history.ts';
import { CompetitionBar } from './CompetitionBar.tsx';
import { promoteMatches, linkNextEnd } from './competition-practice.ts';
import { startFreeDuel,type FreeDuel } from './free-duel.ts';
import { BottomSheet, ConditionsScreen } from './ConditionsScreen.tsx';
import { PracticeTimerBadge, PracticeTimerWindow } from './PracticeTimerWindow.tsx';
import { FatigueNotice, recordFatigueClose, rememberFatigueBreak, useFatigueSession } from './FatigueNotice.tsx';
import { fatigueWarningsEnabled } from './fatigue-analysis.ts';
import { usePracticeTimer } from './usePracticeTimer.ts';
import { performTrainingHaptic } from './native-training-window.ts';
import { AchievementNoticePreference, LensControls, PracticeHideScores, settingsPreferenceKeys, TrainingPreferenceControls, TrainingPreferencesProvider, useTrainingPreferences, useKeepScreenOn } from './TrainingPreferences.tsx';
import type { CleanSeriesMotion, ShotMotionEvent } from './ShotMotion.tsx';
import { SHOT_FEEDBACK_MS } from './ShotMotion.tsx';
import { TechniqueWindow } from './TechniqueWindow.tsx';
import { TechniqueFocusOverlay } from './TechniqueFocusOverlay.tsx';
import type { TechniqueSelection } from './technique.ts';
import { TechniqueSettingsProvider, useTechniqueSettings } from './TechniqueSettings.tsx';
import { StagePicker } from './StagePicker.tsx';
import { LensTestTarget, TargetBoard } from './TargetBoard.tsx';
import { TargetGuide } from './TargetGuide.tsx';
import { Icon, shotStripCapacity, TrainingFooter, TrainingShotStrip, TrainingSummary } from './TrainingChrome.tsx';
import { JournalHome, JournalShell } from './JournalShell.tsx';
import type { JournalTab } from './JournalShell.tsx';
import { defaultProgressView, JournalHistory, JournalProgress } from './JournalTabs.tsx';
import {ArenaScreen} from './ArenaScreen.tsx';
import {clubLibrary} from './arena-club-local.ts';
import { currentEvent, publishEnds } from './hosted-tournament.ts';
import { TournamentsScreen } from './TournamentsScreen.tsx';
import { stagesForEntry } from './tournament-stages.ts';
import { finishTournament, linkTournamentSession, reviseTournamentDuel, saveTournament, unlinkTournamentSession } from './tournaments.ts';
import type { TournamentChoice } from './tournaments.ts';
import { EquipmentCatalog } from './EquipmentCatalog.tsx';
import { ProfileScreen } from './ProfileScreen.tsx';
import { WebReleaseNotes } from './WebReleaseNotes.tsx';
import { AboutScreen } from './AboutScreen.tsx';
import { ReleasePushSettings } from './ReleasePushSettings.tsx';
import { releasePush, releasePushSupported } from './release-push.ts';
import { WebOnboarding } from './WebOnboarding.tsx';
import type { OnboardingChapter } from './WebOnboarding.tsx';
import { WebThemeSettings } from './WebThemeSettings.tsx';
import { SettingsAction, settingsParent, SettingsScreen } from './SettingsScreen.tsx';
import type { SettingsSection } from './SettingsScreen.tsx';
import { AchievementGallery } from './AchievementGallery.tsx';
import { AchievementNotice } from './AchievementNotices.tsx';
import { PersonalRecordNotice } from './PersonalRecordCard.tsx';
import { PersonalRecordsScreen } from './PersonalRecordsScreen.tsx';
import { PersonalRanksScreen } from './PersonalRanksScreen.tsx';
import { rebuildPersonalRecords } from './personal-record-events.ts';
import type { PersonalRecordEvent } from './personal-record-events.ts';
import { hasFinishedCleanSeries, trainingMoment } from './training-moments.ts';
import type { TrainingMoment } from './training-moments.ts';
import { achievementReceiptKey, groupAchievementGrants, recentAchievementNotices } from './achievement-ledger.ts';
import type { AchievementGrant, AchievementMoment } from './achievement-ledger.ts';
import { ACHIEVEMENT_ACTION_RULE_IDS, awardPublication, awardServiceAction, awardTrainingChange, eligibleForAchievements } from './achievement-diary.ts';
import type { AchievementActionId } from './achievement-diary.ts';
import { achievementValidity, dependsOnTraining, removeAchievementEvidence } from './achievement-validity.ts';
import { reconcileConditionsCorrection, refreshCorrectedProgress } from './conditions-correction-results.ts';
import { ACHIEVEMENT_EVIDENCE_RULE_IDS, evaluateAchievementEvidence } from './achievement-evidence.ts';
import { STAGE_RANK_RULES } from './achievement-catalog.ts';
import { STAGE_RANK_ENROLLMENT_VERSION } from './stage-rank-achievements.ts';
import { DiaryNotesSheet } from './DiaryNotesSheet.tsx';
import { NotebookScreen } from './NotebookScreen.tsx';
import type { DiaryNoteScope } from './diary-notes.ts';
import { compareDiaryDate, DEFAULT_HISTORY_FILTERS, frequentTrainingTitles, previousPersonalSeriesAverage, renameDiaryEntry, setDiaryDeleted } from './diary-history.ts';
import { finishTrainingTime, hasTrainingShots, recordTrainingShot, resetEmptyTrainingTime, startTrainingTime, stopTrainingTime } from './training-time.ts';
import { equipmentSnapshot, loadEquipment } from './equipment.ts';
import { PhysicalArrowPicker } from './PhysicalArrowPicker.tsx';
import { RankDetails, RankReference, RankTag } from './SportRanks.tsx';
import { roundRank, seriesRank } from './sport-ranks.ts';
import { freezeProgressBaseline } from './progress-scoring.ts';
import { StatisticsSettings } from './StatisticsSettings.tsx';
import { ArchiveScreen } from './ArchiveScreen.tsx';
import { MyTargetsImport, MyTargetsImportReceipt, clearImportReceipt, readImportReceipt } from './MyTargetsImport.tsx';
import { withStorageOwner } from './storage-owner.ts';
import { DEMO_ORIGIN, demoMode } from './demo-mode.ts';
import { statisticVisible } from './statistics-visibility.ts';
import { enableOffline } from './offline.ts';
import { initializeAppStorage, initializeDemoStorage, onJournalCommit } from './app-storage.ts';
import { driveBackupAvailable, driveBackupState, resumeDriveBackup, scheduleDriveBackup, subscribeDriveBackup } from './drive-backup.ts';
import { isDiary, loadDiary, saveDiary, sendPendingGroupSeries, updateGroupSeriesInDiary } from './persistence.ts';
import { newGroupSeriesJournal, pendingGroupSeries } from './group-series.ts';
import { announceRoomEntry, finishRoomTraining, loadRoomMembership, readRoomName, roomBridge, roomSnapshot, roomTransport, saveRoomMembership, supportsLocalRoom } from './group-room-membership.ts';
import { readRoomHistory } from './group-leaderboard.ts';
import type { RoomHistory } from './group-leaderboard.ts';
import { awardRoomAchievements, ROOM_ACHIEVEMENT_IDS } from './room-achievements.ts';
import type { RoomMembership } from './group-room-membership.ts';
import { GroupLeaderboard } from './GroupLeaderboard.tsx';
import { RoomHelp, RoomHelpButton } from './RoomHelp.tsx';
import type { Diary, DiaryEntry } from './persistence.ts';
import { advanceSeries, appendShot, applyConditions, attachProgressBaseline, bindTechnique, completePractice, currentSeries, deleteRound, deleteSeries,
  emptyPractice, findSeries, isRoundFull, newPracticeWithTarget, removeShot, replaceShot, resumePractice,
  startRound, usedArrowNumbers } from './practice.ts';
import type { Practice } from './practice.ts';
import type { Shot } from './target.ts';
import { getTargetProfile } from './target.ts';
import type { TargetSpot } from './target.ts';
import { achievementNoticeMode, achievementNoticePatch, achievementNoticesVisible } from './preferences.ts';
import { DEFAULT_PRACTICE_UI, practiceUiSettings, withPracticeDisplay } from './practice-ui-settings.ts';
import type { PracticeDisplay } from './practice-ui-settings.ts';
import type { Conditions, RoundRule } from './conditions.ts';
import { targetSpecForConditions } from './conditions.ts';
import { reviewShot } from './vision/review.ts';
import { commitVisionReview, visionSnapshot } from './vision/commit.ts';
import type { VisionSnapshot } from './vision/commit.ts';
import { HitReview } from './vision/HitReview.tsx';
import { commitDeferredVisionDraft, dropVisionDraft, retainVisionDraft, storeVisionDraft } from './vision/deferred.ts';
import type { StoredVisionDraft } from './vision/deferred.ts';
import { useVisionAccess } from './vision/useVisionAccess.ts';
import { VisionDiagnosticsSettings } from './vision/VisionDiagnosticsSettings.tsx';
import { confirmVisionDiagnostics, diagnosticConsent, syncVisionDiary } from './vision/diagnostics.ts';
import './style.css';
import './interaction-motion.css';
import './orbit.css';

type Edit = { seriesId: number; index: number; shot: Shot };
const LocalRoomProbe = lazy(() => import('./LocalRoomProbe.tsx'));
const miss: Shot = { point: null, code: 'M', points: 0 };

function trainingSetup(practice: Practice): NonNullable<Diary['lastSetup']> {
  return { conditions: currentSeries(practice)!.series.conditions, rule: practice.roundRule, numberedArrows: practice.numberedArrows ?? null };
}

function initialDiary(): { diary: Diary | null; error: string } {
  try {
    return { diary: loadDiary(), error: '' };
  } catch (error) {
    return { diary: null, error: error instanceof Error ? error.message : 'Не удалось открыть дневник.' };
  }
}

function App() {
  useEffect(() => {
    if (!driveBackupAvailable) return;
    const retry = () => {
      if (document.visibilityState !== 'visible') return;
      void resumeDriveBackup();
      scheduleDriveBackup(0);
    };
    const unsubscribe = onJournalCommit(() => scheduleDriveBackup());
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', retry);
    retry();
    return () => {
      unsubscribe();
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', retry);
    };
  }, []);
  const { preferences, legacyHideScores, readable: preferencesReadable, themeMode, setThemeMode, patch: patchPreferences, update: updatePreferences } = useTrainingPreferences();
  const { settings: techniqueSettings } = useTechniqueSettings();
  const visionAccess = useVisionAccess();
  const [visionReview, setVisionReview] = useState<VisionSnapshot | null>(null);
  const [deferredVisionId, setDeferredVisionId] = useState<number | null>(null);
  const [discardVisionId, setDiscardVisionId] = useState<number | null>(null);
  const [visionUndo, setVisionUndo] = useState<{ before: DiaryEntry; after: DiaryEntry }>();
  useEffect(() => {
    if (!visionUndo) return;
    const timer = window.setTimeout(() => setVisionUndo(undefined), 15_000);
    return () => window.clearTimeout(timer);
  }, [visionUndo]);
  const [seriesPhotoMode, setSeriesPhotoMode] = useState(loadSeriesPhotoMode);
  const changeSeriesPhotoMode = (mode: typeof seriesPhotoMode) => { setSeriesPhotoMode(mode); saveSeriesPhotoMode(mode); };
  const googleAccount = useSyncExternalStore(subscribeDriveBackup, driveBackupState).account;
  const displayName = preferences.displayName || googleAccount?.name;
  const [state, setState] = useState(initialDiary);
  const diaryRef = useRef(state.diary);
  const diaryWrites = useRef(Promise.resolve());
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [tab, setTab] = useState<JournalTab>('home');
  const [progressView, setProgressView] = useState(defaultProgressView);
  const [page, setPage] = useState<'journal' | 'training' | 'editor' | 'report' | 'conditions' | 'settings' | 'statistics' | 'archive' | 'profile' | 'achievements' | 'records' | 'best-ranks' | 'notebook' | 'tournaments' | 'group-room'>('journal');
  const [tournamentsBack, setTournamentsBack] = useState<'journal' | 'profile'>('journal');
  const [tournamentPassportId, setTournamentPassportId] = useState<string | null>(null);
  const [tournamentSetup, setTournamentSetup] = useState<{ tournamentId: string; startId?: string }>();
  const [confirmTournament, setConfirmTournament] = useState<typeof tournamentSetup>();
  const [myTargetsOpen, setMyTargetsOpen] = useState(false);
  const [importReceipt, setImportReceipt] = useState(readImportReceipt);
  const [archiveBack, setArchiveBack] = useState<'journal' | 'settings'>('settings');
  useEffect(clearImportReceipt, []);
  const [releaseHistoryOpen, setReleaseHistoryOpen] = useState(false);
  const [hostResults, setHostResults] = useState<{ history: RoomHistory; name?: string } | null>(null);
  const [hostClosePrompt, setHostClosePrompt] = useState<{ trainingId: string; roomId: string; remaining: number } | null>(null);
  const [hostClosing, setHostClosing] = useState(false);
  const [hostCloseError, setHostCloseError] = useState('');
  const [onboardingRequested, setOnboardingRequested] = useState(false);
  const [targetGuide, setTargetGuide] = useState<'standard' | 'triple' | null>(null);
  const [tutorialChapter, setTutorialChapter] = useState<Exclude<OnboardingChapter, 'welcome'> | null>(null);
  const [settingsSection, setSettingsSection] = useState<SettingsSection | null>(null);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const onboardingBack = useRef<(() => void) | null>(null);
  const completedWizardThisLaunch = useRef(false);
  const [achievementResetOpen, setAchievementResetOpen] = useState(false);
  const [achievementQueue, setAchievementQueue] = useState<AchievementMoment[]>(() =>
    preferences.showAchievementNotices === false ? [] : recentAchievementNotices(state.diary?.achievementLedger));
  // Only a live completion can enqueue a notice. A restored diary can contain
  // unacknowledged events from another installation, even from a few seconds ago.
  const [recordQueue, setRecordQueue] = useState<PersonalRecordEvent[]>([]);
  const [reportBack, setReportBack] = useState<'journal' | 'training' | 'profile' | 'records' | 'best-ranks' | 'notebook' | 'tournaments'>('journal');
  const [ranksBack, setRanksBack] = useState<'records' | 'profile'>('records');
  const [reportTrail, setReportTrail] = useState<string[]>([]);
  const [conditionsBack, setConditionsBack] = useState<'journal' | 'training' | 'report' | 'group-room'>('training');
  const [futureConditions, setFutureConditions] = useState(false);
  const [liveClub,setLiveClub]=useState<{event:string;self:string;training:string;visible:boolean}>();
  const [roomBack,setRoomBack]=useState<'journal'|'training'|'tournaments'>('journal');
  const [goalSlot,setGoalSlot]=useState<HTMLDivElement|null>(null);
  const [groupSpar,setGroupSpar]=useState(false);
  const [roomSetup, setRoomSetup] = useState<RoomMembership | null>(null);
  const [roomSwitch, setRoomSwitch] = useState<RoomMembership | null>(null);
  const [joiningOwnTraining, setJoiningOwnTraining] = useState(false);
  const [roomLeaderboardOpen, setRoomLeaderboardOpen] = useState(false);
  const [roomHelpOpen, setRoomHelpOpen] = useState(false);
  const syncingRoom = useRef(false);
  const syncRoomNow = useRef<(() => Promise<void>) | null>(null);
  const announcedRooms = useRef(new Map<string, string | null>());
  const [repeatSetup, setRepeatSetup] = useState<(NonNullable<Diary['lastSetup']> & PracticeDisplay) | null>(null);
  const [setupMemo, setSetupMemo] = useState<TechniqueSelection | null>(null);
  const historyScroll = useRef(0);
  const [expandedDuels, setExpandedDuels] = useState<Set<string>>(() => new Set());
  const [historyFilters, setHistoryFilters] = useState(DEFAULT_HISTORY_FILTERS);
  const [notesScope, setNotesScope] = useState<DiaryNoteScope | null>(null);
  const [postHit, setPostHit] = useState<(Edit & { celebrated: boolean }) | null>(null);
  const [numberEditOpen, setNumberEditOpen] = useState(false);
  const [numberSaveError, setNumberSaveError] = useState(false);
  const [rankScope, setRankScope] = useState<{ kind: 'round' | 'series'; id: number } | null>(null);
  const [rankReference, setRankReference] = useState(false);
  const [rankProfileOrigin, setRankProfileOrigin] = useState<{
    page: 'report' | 'training' | 'editor' | 'best-ranks'; scope: typeof rankScope; reference: boolean;
  } | null>(null);
  const [selection, setSelection] = useState<number | null>(null);
  const editorReturnSelection = useRef<number | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [picker, setPicker] = useState<'round' | 'series' | null>(null);
  const [confirm, setConfirm] = useState<'finish' | 'delete' | 'discard'>('finish');
  const confirmDialog = useRef<HTMLDialogElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const motionId = useRef(0);
  const [ringFeedback, setRingFeedback] = useState<{ id: number; sessionId: string; seriesId: number; shot: Shot } | null>(null);
  const [shotFeedback, setShotFeedback] = useState<(ShotMotionEvent & { sessionId: string; seriesId: number }) | null>(null);
  const cleanSeriesMilestones = useRef(new Map<string, number>());
  const firstTens = useRef(new Set<string>());
  const [finishMoment, setFinishMoment] = useState<{ sessionId: string; moment: TrainingMoment } | null>(null);
  const [finishHighlighting, setFinishHighlighting] = useState(false);
  const reportWasVisible = useRef(false);
  const [seriesTransition, setSeriesTransition] = useState<{ id: number; direction: 'previous' | 'next' }>();
  const [newRoundMotion, setNewRoundMotion] = useState<{ session: string | null; round: number }>();
  const [spotFocus, setSpotFocus] = useState<{ session: string | null; series: number; spot: TargetSpot | null }>();
  const [removedMarker, setRemovedMarker] = useState<{ id: number; seriesId: number; sessionId: string | null; shot: Shot; index: number }>();
  const pulse = useRef<Animation | null>(null);
  const [offline, setOffline] = useState<'pending' | 'ready' | 'error'>('pending');
  const [timerOpen, setTimerOpen] = useState(false);
  const [lensSettingsOpen, setLensSettingsOpen] = useState(false);
  const [techniqueOpen, setTechniqueOpen] = useState(false);
  const [focusDirect, setFocusDirect] = useState(false);
  const [quickNote, setQuickNote] = useState(false);
  const [memoSnapshot, setMemoSnapshot] = useState<TechniqueSelection | null>(null);

  useEffect(() => { if (diaryRef.current) void syncVisionDiary(diaryRef.current); }, []);
  useEffect(() => {
    const pending = new AbortController();
    enableOffline(pending.signal).then(() => {
      if (!pending.signal.aborted) setOffline('ready');
    }, () => {
      if (!pending.signal.aborted) setOffline('error');
    });
    return () => pending.abort();
  }, []);

  useEffect(() => {
    void writeDiary(previous => {
      const entries = rebuildPersonalRecords(previous.entries, preferences.rankCategory ?? null);
      return entries === previous.entries ? previous : { ...previous, entries };
    });
  }, [preferences.rankCategory]);

  function writeDiary(change: (previous: Diary) => Diary, trainingId?: string, removingEvidence = false, correctingConditions = false,
    showAchievementNotices = preferences.showAchievementNotices !== false): Promise<boolean> {
    const operation = diaryWrites.current.then(() => persistDiary(change, trainingId, removingEvidence, correctingConditions, showAchievementNotices));
    diaryWrites.current = operation.then(() => {}, () => {});
    return operation;
  }

  async function persistDiary(change: (previous: Diary) => Diary, trainingId: string | undefined, removingEvidence: boolean,
    correctingConditions: boolean, showAchievementNotices: boolean): Promise<boolean> {
    const previous = diaryRef.current;
    if (!previous) return false;
    try {
      const proposed = change(previous);
      if (proposed === previous) return true;
      const now = new Date().toISOString();
      const awarded = trainingId && !removingEvidence ? awardTrainingChange(previous, proposed, trainingId, preferences.rankCategory ?? null, now)
        : { diary: proposed, added: [] };
      let next = trainingId ? correctingConditions
        ? reconcileConditionsCorrection(previous, proposed, trainingId, preferences.rankCategory ?? null, now)
        : removingEvidence ? removeAchievementEvidence(previous, proposed, trainingId, now)
        : awardRoomAchievements(awarded.diary, trainingId, now) : awarded.diary;
      let newRecords: PersonalRecordEvent[] = [];
      let moment: TrainingMoment | undefined;
      const oldEntries = new Map(previous.entries.map(entry => [entry.id, entry]));
      const historyChanged = previous.entries !== next.entries && (next.entries.some(entry => {
        const old = oldEntries.get(entry.id);
        oldEntries.delete(entry.id);
        return (entry.practice.savedAt != null || old?.practice.savedAt != null) &&
          (entry.practice !== old?.practice || entry.deletedAt !== old?.deletedAt || entry.startedAt !== old?.startedAt || entry.localDate !== old?.localDate);
      }) || [...oldEntries.values()].some(entry => entry.practice.savedAt !== null));
      const finishing = trainingId && !removingEvidence ? next.entries.find(entry => entry.id === trainingId && entry.practice.savedAt !== null &&
        previous.entries.some(old => old.id === trainingId && old.practice.savedAt === null && old.personalRecords === undefined)) : undefined;
      if (historyChanged) next = { ...next, entries: rebuildPersonalRecords(next.entries, preferences.rankCategory ?? null,
        finishing && !finishing.source && !finishing.nativeArchiveSession && !finishing.practice.rounds.some(round =>
          round.series.some(series => series.shots.some(shot => shot.imported))) && preferences.showAchievementNotices !== false ? finishing.id : undefined) };
      if (trainingId && !removingEvidence) {
        const before = previous.entries.find(entry => entry.id === trainingId);
        const current = next.entries.find(entry => entry.id === trainingId);
        if (before && current && finishing) {
          newRecords = current.personalRecords?.filter(record => record.notifiedAtMs === null) ?? [];
          moment = trainingMoment(current, previous.entries, preferences.rankCategory ?? null, newRecords,
            preferences.showAchievementNotices === false ? [] : next.achievementLedger?.grants);
          if (preferences.showAchievementNotices === false) {
            newRecords = newRecords.map(record => ({ ...record, notifiedAtMs: record.recordedAtMs }));
          }
          next = { ...next, entries: next.entries.map(entry => entry.id === trainingId ? { ...entry, personalRecords: newRecords } : entry) };
        }
      }
      if (previous.tournaments!==next.tournaments || (trainingId && next.tournaments?.some(t=>t.completed &&
          t.starts.some(s=>s.sessionIds.includes(trainingId))))) {
        next=reconcileTournamentAwards(next,preferences.rankCategory??null,now);
      }
      const known = new Set(previous.achievementLedger?.grants.map(grant => `${grant.id}:${grant.scope}`));
      const added = next.achievementLedger?.grants.filter(grant => !known.has(`${grant.id}:${grant.scope}`)) ?? [];
      const noticeMoment = added.length && !correctingConditions ? crypto.randomUUID() : undefined;
      if (noticeMoment && next.achievementLedger) next = { ...next,
        achievementLedger: { ...next.achievementLedger, grants: next.achievementLedger.grants.map(grant =>
          known.has(`${grant.id}:${grant.scope}`) ? grant : { ...grant, noticeMoment,
            ...(!showAchievementNotices ? { notifiedAt: new Date().toISOString() } : {}) }) } };
      next = finalizeGallery(previous, next, preferences);
      await saveDiary(next, previous);
      void syncVisionDiary(next, previous);
      diaryRef.current = next;
      setState({ diary: next, error: '' });
      if (removingEvidence) {
        const retained = new Set((next.achievementLedger?.grants ?? [])
          .filter(grant => grant.sessionId !== trainingId || !dependsOnTraining(grant.id) ||
            !next.entries.some(item => item.id === trainingId && item.deletedAt))
          .map(achievementReceiptKey));
        setAchievementQueue(queue => queue.flatMap(pending => {
          const remaining = pending.grants.filter(grant => retained.has(achievementReceiptKey(grant)));
          return remaining.length ? [{ ...pending, grants: remaining }] : [];
        }));
      }
      if (correctingConditions || historyChanged) {
        const records = new Set(next.entries.flatMap(entry => entry.personalRecords?.map(record => record.id) ?? []));
        setRecordQueue(queue => queue.filter(record => records.has(record.id)));
        setFinishMoment(current => current?.sessionId === trainingId ? null : current);
      }
      if (moment && trainingId) {
        setFinishMoment({ sessionId: trainingId, moment });
        setFinishHighlighting(preferences.animations && preferences.celebrationEffects !== false
          && !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      }
      if (noticeMoment && showAchievementNotices) {
        setAchievementQueue(queue => [...queue, { id: noticeMoment, grants: next.achievementLedger!.grants.filter(grant => grant.noticeMoment === noticeMoment) }]);
      }
      if (newRecords.length && preferences.showAchievementNotices !== false) {
        setRecordQueue(queue => [...queue, ...newRecords]);
      }
      return true;
    } catch (cause) {
      setState({ diary: previous, error: cause instanceof Error && !('code' in cause)
        ? cause.message : 'Не удалось сохранить изменение. Повтори действие.' });
      return false;
    }
  }

  function recordServiceAchievement(id: AchievementActionId, trainingId?: string, showNotice?: boolean) {
    writeDiary(previous => awardServiceAction(previous, id, new Date().toISOString(), trainingId), undefined, false, false, showNotice);
  }

  async function refreshRoomHistory(trainingId: string, membership: RoomMembership, manual = false) {
    const snapshot = await roomSnapshot(membership.invitation);
    const history = readRoomHistory(snapshot);
    if (!await saveRoomHistory(trainingId, history, readRoomName(snapshot) ?? membership.roomName, manual)) {
      throw new Error('Не удалось сохранить таблицу.');
    }
    return history;
  }

  function saveRoomHistory(trainingId: string, history: RoomHistory, roomName?: string, manual = false) {
    return writeDiary(previous => {
      const item = previous.entries.find(candidate => candidate.id === trainingId && !candidate.deletedAt);
      if (!item || item.groupRoomHistory?.finalizedAt ||
        !history.finalizedAt && (item.groupRoomHistory?.receivedAt ?? 0) > history.receivedAt) return previous;
      if (!manual && (!roomName || roomName === item.groupRoomName) &&
        JSON.stringify(item.groupRoomHistory?.series) === JSON.stringify(history.series) &&
        JSON.stringify(item.groupRoomHistory?.participants) === JSON.stringify(history.participants) &&
        item.groupRoomHistory?.trainingCompletion === history.trainingCompletion &&
        item.groupRoomHistory?.finalizedAt === history.finalizedAt) return previous;
      const updated = { ...previous, entries: previous.entries.map(candidate => candidate === item ? { ...item,
        groupRoomName: roomName ?? item.groupRoomName ?? 'Групповая тренировка', groupRoomHistory: history,
      } : candidate) };
      return awardRoomAchievements(updated, trainingId, new Date(history.receivedAt).toISOString());
    });
  }

  async function finalizeHostedRoom(expectedId?: string) {
    const snapshot = await roomBridge.finalizeResults(expectedId ? { roomId: expectedId } : undefined);
    const history = readRoomHistory(snapshot);
    if (!history.finalizedAt) throw new Error('Комната не подтвердила итоги.');
    const name = readRoomName(snapshot);
    const diary = diaryRef.current;
    const participants = new Set([...history.participants, ...history.series].map(person => person.entryId));
    for (const journal of diary?.groupSeries ?? []) {
      if (journal.trainingId && (journal.roomId === expectedId || participants.has(journal.entryId)) &&
        !await saveRoomHistory(journal.trainingId, history, name, true)) {
        throw new Error('Комната закрыта. Не удалось сохранить итоги в дневник. Откройте их повторно.');
      }
    }
    return { history, name };
  }

  useEffect(() => {
    if (!supportsLocalRoom()) return;
    const retry = async () => {
      if (syncingRoom.current || document.visibilityState !== 'visible') return;
      const diary = diaryRef.current;
      const entriesById = new Map(diary?.entries.map(item => [item.id, item]));
      const journals = diary?.groupSeries?.filter(journal => {
        const item = entriesById.get(journal.trainingId ?? '');
        if (!item || item.deletedAt || item.groupRoomHistory?.finalizedAt) return false;
        return (!item.practice.savedAt && !item.paused) || pendingGroupSeries(journal).length ||
          (!!item.practice.savedAt && Date.now() - Date.parse(item.practice.savedAt) <
            (item.groupRoomHistory?.trainingCompletion ? 86_400_000 : 60_000));
      }) ?? [];
      if (!journals.length) return;
      syncingRoom.current = true;
      try {
        for (const journal of journals) {
          let membership: RoomMembership | null;
          try { membership = loadRoomMembership(journal.entryId); }
          catch { continue; }
          if (!membership || !journal.trainingId) continue;
          const entry = entriesById.get(journal.trainingId)!;
          if (!entry.practice.savedAt && !entry.paused) {
            const category = currentSeries(entry.practice)?.series.conditions.equipment?.bow.category ?? null;
            if (membership.roomName && (!announcedRooms.current.has(journal.entryId) || announcedRooms.current.get(journal.entryId) !== category)) {
              try {
                await announceRoomEntry(membership, category, journal.category);
                announcedRooms.current.set(journal.entryId, category);
              } catch { /* Older hosts can still accept classic series. */ }
            }
          }
          try { await sendPendingGroupSeries(journal.entryId, roomTransport(journal.entryId), () => diaryRef.current, writeDiary); }
          catch { /* No receipt was stored. The next attempt will retry the latest revision. */ }
          try {
            const history = await refreshRoomHistory(journal.trainingId, membership);
            if (history.finalizedAt || !history.trainingCompletion) continue;
            const current = diaryRef.current;
            const finished = current?.entries.find(item => item.id === journal.trainingId && item.practice.savedAt && !item.deletedAt);
            const latest = current?.groupSeries?.find(item => item.entryId === journal.entryId);
            if (!finished || !latest || pendingGroupSeries(latest).length) continue;
            const person = history.participants.find(item => item.entryId === journal.entryId);
            if (person?.finished) continue;
            if (!person) {
              const bow = currentSeries(finished.practice)?.series.conditions.equipment?.bow.category ?? null;
              await announceRoomEntry(membership, bow, latest.category);
            }
            if (diaryRef.current !== current) continue;
            await finishRoomTraining(membership, latest.ends.reduce((sum, end) => sum + end.revision, 0));
            announcedRooms.current.delete(journal.entryId);
            await refreshRoomHistory(journal.trainingId, membership);
          } catch {
            // Keep the last snapshot and retry unconfirmed completion on the next exchange.
          }
        }
      } finally { syncingRoom.current = false; }
    };
    syncRoomNow.current = retry;
    const timer = window.setInterval(() => void retry(), 4000);
    window.addEventListener('online', retry);
    return () => { syncRoomNow.current = null; window.clearInterval(timer); window.removeEventListener('online', retry); };
  }, []);

  async function recordPublication({ documentId, content }: { documentId: string; content: string }) {
    const epoch = diaryRef.current?.achievementLedger?.epoch;
    try {
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
      const fingerprint = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
      writeDiary(previous => previous.achievementLedger?.epoch === epoch
        ? awardPublication(previous, documentId, fingerprint, new Date().toISOString()) : previous);
    } catch (cause) { setState(previous => ({ ...previous, error: cause instanceof Error ? cause.message : 'Не удалось сохранить достижение памятки.' })); }
  }

  function update(change: (previous: Practice) => Practice, rememberSetup = false, removingEvidence = false,
    correctingConditions = false, shotAt?: number): Promise<boolean> {
    return writeDiary(previous => {
      const entry = previous.entries.find(item => item.id === sessionId);
      if (!entry) return previous;
      let practice = change(entry.practice);
      if (practice === entry.practice) return rememberSetup ? { ...previous, lastSetup: trainingSetup(practice) } : previous;
      if (correctingConditions && !entry.source && !entry.nativeArchiveSession && !previous.groupSeries?.some(journal => journal.trainingId === entry.id)) {
        practice = refreshCorrectedProgress(entry.practice, practice, previous.entries, entry);
      }
      // Deleting the final shot from a finished session leaves no saved session.
      const remove = entry.practice.savedAt !== null && practice.savedAt === null &&
        !practice.rounds.some(round => round.series.some(series => series.shots.length));
      if (remove && entry.notes?.length) practice = { ...practice, savedAt: entry.practice.savedAt };
      const noteSeries = practice.rounds.flatMap(round => round.series);
      const notes = entry.notes?.map(note => {
        if (note.seriesId === undefined || noteSeries.some(series => series.id === note.seriesId && series.shots.length)) return note;
        const { seriesId: _series, ...sessionNote } = note;
        return sessionNote;
      });
      const trainingTime = entry.practice.savedAt !== null && practice.savedAt === null
        ? startTrainingTime(Date.now(), entry.trainingTime, true)
        : practice.savedAt !== null && entry.practice.savedAt === null && entry.trainingTime
          ? finishTrainingTime(entry.trainingTime, Date.parse(practice.savedAt)) : entry.trainingTime;
      const promoted = remove && !notes?.length && previous.tournaments
        ? { diary: { ...previous, tournaments: unlinkTournamentSession(previous.tournaments, entry.id) }, practice }
        : promoteMatches(previous, entry.id, practice);
      practice=promoted.practice;
      return { ...updateGroupSeriesInDiary(promoted.diary, entry.id, practice), ...(rememberSetup && { lastSetup: trainingSetup(practice) }), entries: previous.entries.flatMap(item => {
        if (item.id !== entry.id) return [item];
        if (remove && !notes?.length) return [];
        const updated = shotAt === undefined ? { ...item, practice } : recordTrainingShot(item, practice, shotAt);
        return [resetEmptyTrainingTime({ ...updated,
          ...(entry.practice.savedAt !== null && practice.savedAt === null && item.personalRecords === undefined ? { personalRecords: [] } : {}),
          ...(notes ? { notes } : {}), ...(shotAt === undefined && trainingTime ? { trainingTime } : {}) })];
      }) };
    }, sessionId ?? undefined, removingEvidence, correctingConditions);
  }

  async function saveEdit(keepSelection = false): Promise<boolean> {
    if (!edit) return true;
    if (!await update(previous => replaceShot(previous, edit.seriesId, edit.index, edit.shot))) return false;
    if (!keepSelection) setEdit(null);
    return true;
  }

  async function showSeries(seriesId: number) {
    if (!await saveEdit()) return;
    const nextIndex = seriesIds.indexOf(seriesId);
    if (nextIndex !== -1 && nextIndex !== position) setSeriesTransition({ id: seriesId, direction: nextIndex < position ? 'previous' : 'next' });
    setSelection(seriesId);
    setPage('training');
    setPicker(null);
  }

  function openSeriesEditor(seriesId: number) {
    editorReturnSelection.current = selection;
    setEdit(null);
    setSelection(seriesId);
    setPage('editor');
  }

  async function stepSeriesEditor(direction: -1 | 1) {
    const target = editorSeriesIds[editorPosition + direction];
    if (target === undefined || pendingShot || !await saveEdit()) return;
    setSelection(target);
    setEdit(null);
  }

  function closeSeriesEditor() {
    setSelection(editorReturnSelection.current);
    setPage('report');
  }

  const entries = state.diary?.entries ?? [];
  const showGallery = galleryEnabled(preferences);
  const deleteGalleryAutomatically = autoDeleteEnabled(preferences);
  useEffect(() => {
    if (!showGallery || !deleteGalleryAutomatically || !preferencesReadable || demoMode) return;
    const clean = () => { if (document.visibilityState === 'visible') void writeDiary(diary => cleanGallery(diary, Date.now())); };
    clean();
    const timer = window.setInterval(clean, 60 * 60 * 1000);
    document.addEventListener('visibilitychange', clean);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', clean); };
  }, [showGallery, deleteGalleryAutomatically, preferencesReadable]);
  useEffect(() => { if (!showGallery && tab === 'gallery') setTab('history'); }, [showGallery, tab]);
  function likePhoto(id: string, seriesId: number) {
    void writeDiary(diary => togglePhotoLike(diary, id, seriesId));
  }
  const tournaments = state.diary?.tournaments ?? [];
  const entry = entries.find(item => item.id === sessionId);
  // Wait for the diary write. The organizer's storage checks revisions again under its own lock.
  const publishing=useRef(Promise.resolve());
  useEffect(()=>{
    if(page!=='training' || !entry || liveClub?.training===entry.id)return;
    const item=tournaments.find(t=>t.host && t.starts.some(s=>s.id===t.host?.start && s.sessionIds.includes(entry.id)));
    if(!item?.host)return;
    const key=item.host.key;
    publishing.current=publishing.current.then(async()=>{
      await publishEnds(currentEvent(key),item,entries);
    }).catch(()=>{ /* The tournament card retries and reports storage errors on return. */ });
  },[entry,page,liveClub?.training]);
  const fatigue = useFatigueSession(entry?.id ?? null);
  const fatigueEnabled = preferencesReadable && fatigueWarningsEnabled(preferences);
  const roomJournal = state.diary?.groupSeries?.find(item => item.trainingId === sessionId);
  const lastClosedRoomSeries = roomJournal?.ends.reduce((last, end) => end.result ? end.ordinal : last, 0) ?? 0;
  const pendingRoomCount = roomJournal ? pendingGroupSeries(roomJournal).length : 0;
  const ongoing = entries.find(item => item.practice.savedAt === null && !item.paused && !item.deletedAt);
  const roomPreviewSeries = roomSwitch && ongoing ? ongoing.practice.rounds.flatMap(round => round.series)
    .slice(0, -1).filter(series => series.shots.length) : [];
  const paused = entries.filter(item => item.paused && !item.deletedAt).sort(compareDiaryDate)[0];
  const recent = useMemo(() => entries.filter(item => item.practice.savedAt !== null && !item.deletedAt)
    .sort(compareDiaryDate), [entries]);
  const reportPosition = useRef<{ id: string; position?: ReportPosition } | null>(null);
  const reportIndex = recent.findIndex(item => item.id === sessionId);
  const initial = useMemo(emptyPractice, []);
  const practice = entry?.practice ?? initial;
  const setup = page === 'conditions' && (!entry || repeatSetup !== null);
  const suggested = state.diary?.lastSetup ?? trainingSetup((ongoing ?? paused ?? recent[0])?.practice ?? initial);
  const setupDefaults = repeatSetup ?? suggested;
  const lastFocus = (ongoing ?? paused ?? recent[0])?.practice.uiSettings?.showFocus;
  const defaultPracticeUi = { ...DEFAULT_PRACTICE_UI,
    showFocus: preferences.showPracticeFocus ?? lastFocus ?? techniqueSettings.techniqueFocus };
  const setupDisplay: PracticeDisplay = {
    lensShaftGuide: repeatSetup?.lensShaftGuide,
    uiSettings: { ...(repeatSetup?.uiSettings ?? defaultPracticeUi), showFocus: defaultPracticeUi.showFocus },
  };
  async function rememberPracticeFocus(showFocus: boolean) {
    if (preferences.showPracticeFocus !== showFocus && (preferences.showPracticeFocus !== undefined || !showFocus || lastFocus === false || !techniqueSettings.techniqueFocus))
      await patchPreferences({ showPracticeFocus: showFocus });
  }
  let newConditions = setupDefaults.conditions;
  let needsHomeEquipment = false;
  if ((!ongoing || tournamentSetup) && newConditions.equipment && ((page === 'journal' && tab === 'home') || setup)) {
    try {
      const currentKit = equipmentSnapshot(loadEquipment(), newConditions.equipment.id);
      newConditions = { ...newConditions, equipment: currentKit };
      needsHomeEquipment = !currentKit;
    } catch {
      // Conditions can still open so the equipment picker can show its read error.
      newConditions = { ...newConditions, equipment: null };
      needsHomeEquipment = true;
    }
  }
  const continuing = ongoing ?? paused;
  const homeConditions = continuing ? trainingSetup(continuing.practice).conditions : newConditions;

  function refreshConditions(conditions: Conditions): Conditions | null {
    if (!conditions.equipment) return conditions;
    try {
      const kit = equipmentSnapshot(loadEquipment(), conditions.equipment.id);
      if (kit) return { ...conditions, equipment: kit };
      setState(previous => ({ ...previous, error: 'Этот комплект недоступен. Выбери другой в условиях.' }));
      return null;
    } catch (cause) {
      setState(previous => ({ ...previous, error: cause instanceof Error ? cause.message : 'Не удалось прочитать комплект.' }));
      return null;
    }
  }

  function openClubTarget(event:string) {
    if(!ongoing)return;
    const club=clubLibrary().clubs.find(c=>c.log.id===event);
    const binding=club?.state.bindings?.filter(b=>b.training===ongoing.id && b.device==='target').at(-1);
    if(!binding)return;
    selectEntry(ongoing,'training');
    setLiveClub({event,self:binding.athlete,training:ongoing.id,visible:false});
  }
  function selectEntry(item: DiaryEntry, next: 'training' | 'report' | 'conditions') {
    setFinishMoment(null);
    setFinishHighlighting(false);
    setSeriesTransition(undefined);
    setRemovedMarker(undefined);
    if(next==='training' && !item.practice.savedAt) {
      try {
        const linked=clubLibrary().clubs.filter(c=>!c.state.finished).flatMap(c=>{
          const binding=c.state.bindings?.filter(b=>b.training===item.id && b.device==='target').at(-1);
          return binding?[{event:c.log.id,self:binding.athlete,training:item.id,visible:false}]:[];
        });
        setLiveClub(linked.length===1?linked[0]:undefined);
      } catch {setLiveClub(undefined);}
    }
    setSessionId(item.id);
    setSelection(null);
    setEdit(null);
    setPage(next);
  }

  async function startPractice(conditions?: Conditions, rule = suggested.rule, numberedArrows = suggested.numberedArrows,
    choice?: TournamentChoice | FreeDuel, title?: string, display?: PracticeDisplay, goal?:Practice['goal']) {
    const tournament=choice && 'tournamentId' in choice ? choice : undefined;
    const spar=choice && 'format' in choice ? choice : undefined;
    if (ongoing && !roomSetup && !tournamentSetup) {
      if(spar && ongoing.groupSparId)throw Error('Сначала заверши групповой спарринг.');
      if(spar && !ongoing.practice.sparrings?.some(s=>s.active)){
        if(!await writeDiary(d=>({...d,entries:d.entries.map(e=>e.id===ongoing.id?{...e,practice:startFreeDuel(e.practice,spar)}:e)}),ongoing.id))return false;
        setSelection(null);
      }
      selectEntry(ongoing, 'training'); return true;
    }
    if (!conditions && paused) return resumeEntry(paused);
    const chosen = refreshConditions(conditions ?? suggested.conditions);
    if (!chosen) return false;
    const practice = applyConditions(emptyPractice(), chosen, rule, numberedArrows);
    let next = withPracticeDisplay(practice, {
      uiSettings: display?.uiSettings ?? defaultPracticeUi,
      lensShaftGuide: display?.lensShaftGuide,
    });
    if (setupMemo) next = bindTechnique(next, setupMemo);
    if(goal) next={...next,goal};
    if (roomSetup?.roomName===sparRoomName)next={...next,roundRule:{unit:'unlimited',limit:null}};
    if (spar) next=startFreeDuel(next,spar);
    const id = crypto.randomUUID();
    const startedAt = new Date().toISOString();
    const baseline = freezeProgressBaseline(diaryRef.current?.entries ?? [], id, startedAt, chosen, startedAt);
    const achievementLedger = diaryRef.current?.achievementLedger ?? { epoch: crypto.randomUUID(), grants: [] };
    const item: DiaryEntry = { id, startedAt, createdAt: startedAt, practice: attachProgressBaseline(next, baseline),
      ...(title ? { title } : {}),
      ...(roomSetup?.roomName===sparRoomName?{groupSparId:roomSetup.entryId}:{}),
      ...(roomSetup ? { groupRoomName: roomSetup.roomName ?? 'Групповая тренировка' } : {}),
      achievementEnrollment: { epoch: achievementLedger.epoch, rankCategory: preferences.rankCategory ?? null,
        stageRankVersion: STAGE_RANK_ENROLLMENT_VERSION, seriesStories: true, ...(roomSetup ? { roomAwards: true as const } : {}) } };
    if (roomSetup) {
      try { saveRoomMembership(roomSetup); }
      catch { setState(previous => ({ ...previous, error: 'Не удалось сохранить приглашение в комнату.' })); return false; }
    }
    if (!await writeDiary(previous => {
      // Pause the previous practice in the same write that creates the new one.
      const existing = (roomSetup || tournamentSetup) && ongoing ? previous.entries.map(candidate => candidate.id === ongoing.id ? {
        ...candidate, paused: true,
        ...(candidate.trainingTime ? { trainingTime: stopTrainingTime(candidate.trainingTime, Date.parse(startedAt)) } : {}),
      } : candidate) : previous.entries;
      const newEntry = {
        ...item, practice: newPracticeWithTarget(item.practice, previousPersonalSeriesAverage(previous, !roomSetup && !demoMode)),
      };
      const draft = { ...previous, achievementLedger, lastSetup: trainingSetup(next), entries: [...existing, newEntry] };
      if (roomSetup) draft.groupSeries = [...(previous.groupSeries ?? []), { ...newGroupSeriesJournal(roomSetup.roomId, roomSetup.entryId, item.practice, { tableV2: roomSetup.tableV2, category: preferences.rankCategory }), trainingId: id }];
      return tournament ? linkTournamentSession(draft, tournament, id) : draft;
    })) return false;
    await rememberPracticeFocus(next.uiSettings!.showFocus);
    setSetupMemo(null);
    setTournamentSetup(undefined);
    setRepeatSetup(null);
    setRoomSetup(null);
    selectEntry(item, 'training');
    if (item.groupRoomName) void syncRoomNow.current?.();
    return true;
  }

  function openSaved(id: string) {
    const item = entries.find(candidate => candidate.id === id);
    if (!item) return;
    setReportTrail([]);
    setReportBack('journal');
    selectEntry(item, item.practice.savedAt || item.paused || item.deletedAt ? 'report' : 'training');
  }

  function prepareRoomTraining(membership: RoomMembership) {
    setRoomSwitch(null);
    setRoomSetup(membership); setSetupMemo(null); setRepeatSetup(null); setSessionId(null);
    setConditionsBack('group-room'); setPage('conditions');
  }

  async function joinWithOwnTraining(membership: RoomMembership, id: string) {
    setJoiningOwnTraining(true);
    try {
      saveRoomMembership(membership);
      const joined = await writeDiary(previous => {
        const own = previous.entries.find(item => item.id === id && item.practice.savedAt === null && !item.paused && !item.deletedAt);
        if (!own) throw new Error('Активная тренировка уже изменилась. Открой комнату заново.');
        const linked = previous.groupSeries?.find(journal => journal.trainingId === id);
        if (linked?.entryId === membership.entryId) return previous;
        if (linked || own.groupRoomName || own.groupRoomHistory) throw new Error('Эта тренировка уже привязана к другой комнате.');
        if (previous.groupSeries?.some(journal => journal.roomId === membership.roomId)) throw new Error('Ты уже входил в эту комнату.');
        const groupRoomName = membership.roomName ?? 'Групповая тренировка';
        return { ...previous, entries: previous.entries.map(item => item.id === id ? { ...item, groupRoomName,
          ...(item.achievementEnrollment ? { achievementEnrollment: { ...item.achievementEnrollment, roomAwards: true as const } } : {}) } : item),
          groupSeries: [...(previous.groupSeries ?? []), { ...newGroupSeriesJournal(membership.roomId, membership.entryId, own.practice, { tableV2: membership.tableV2, category: preferences.rankCategory }), trainingId: id }] };
      });
      const attached = joined && diaryRef.current?.entries.find(item => item.id === id);
      if (attached) {
        setRoomSwitch(null);
        selectEntry(attached, 'training');
        void syncRoomNow.current?.();
      }
    } catch {
      setState(previous => ({ ...previous, error: 'Не удалось сохранить приглашение в комнату.' }));
    } finally { setJoiningOwnTraining(false); }
  }

  function enterRoomTraining(membership: RoomMembership) {
    for (const journal of state.diary?.groupSeries ?? []) {
      if (journal.roomId !== membership.roomId) continue;
      const previous = loadRoomMembership(journal.entryId);
      if (!previous || previous.roomId !== membership.roomId) continue;
      saveRoomMembership({ ...previous, invitation: membership.invitation, roomName: membership.roomName ?? previous.roomName,
        cg3: membership.cg3 ?? previous.cg3, pg1: membership.pg1 ?? previous.pg1 });
      const item = entries.find(candidate => candidate.id === journal.trainingId && !candidate.deletedAt);
      if (item) {
        if (item === ongoing) selectEntry(item, 'training');
        else openSaved(item.id);
        return;
      }
    }
    if (ongoing) setRoomSwitch(membership);
    else prepareRoomTraining(membership);
  }

  async function resumeEntry(item: DiaryEntry, confirmedPauseId?: string) {
    if (!await writeDiary(previous => {
      const target = previous.entries.find(entry => entry.id === item.id && !entry.deletedAt);
      if (!target) throw new Error('Тренировка недоступна.');
      const activeOther = previous.entries.find(entry => entry.id !== item.id && entry.practice.savedAt === null && !entry.paused && !entry.deletedAt);
      if (activeOther && activeOther.id !== confirmedPauseId)
        throw new Error('Сначала приостанови активную тренировку или подтверди переключение.');
      const now = Date.now();
      return { ...previous, entries: previous.entries.map(entry => entry.id === item.id ? {
        ...entry, paused: false, practice: resumePractice(entry.practice),
        personalRecords: entry.personalRecords ?? (entry.practice.savedAt !== null || entry.nativeArchiveSession ? [] : undefined),
        ...(entry.trainingTime || hasTrainingShots(entry.practice)
          ? { trainingTime: startTrainingTime(now, entry.trainingTime, true) } : {}),
      } : entry.id === activeOther?.id ? {
        ...entry, paused: true,
        ...(entry.trainingTime ? { trainingTime: stopTrainingTime(entry.trainingTime, now) } : {}),
      } : entry) };
    })) return false;
    setSelection(null);
    setReportTrail([]);
    const resumed = diaryRef.current!.entries.find(entry => entry.id === item.id)!;
    const resumedSeries = currentSeries(resumed.practice)?.series;
    if (resumedSeries && (item.paused || item.practice.savedAt !== null)) {
      rememberFatigueBreak(resumed.id, resumedSeries.id, resumedSeries.shots.length > 0);
    }
    selectEntry(resumed, 'training');
    void syncRoomNow.current?.();
    return true;
  }

  async function pauseEntry() {
    if (!entry || entry.paused || completed || !await saveEdit()) return;
    if (await writeDiary(previous => ({ ...previous, entries: previous.entries.map(item => item.id === entry.id ? {
      ...item, paused: true,
      ...(item.trainingTime ? { trainingTime: stopTrainingTime(item.trainingTime, Date.now()) } : {}),
    } : item) }))) setPage('journal');
  }

  function openRecordReport(id: string, from: 'profile' | 'records' | 'best-ranks' | 'notebook' | 'report', roundId?: number) {
    const item = recent.find(candidate => candidate.id === id);
    if (!item) return;
    if (from === 'report' && sessionId) setReportTrail(trail => [...trail, sessionId]);
    else if (from !== 'report') { setReportTrail([]); setReportBack(from); }
    selectEntry(item, 'report');
    if (roundId !== undefined) reportPosition.current = { id, position: { blocks: ['series'], anchor: 'series', offset: 0, roundId } };
  }

  function leaveReport() {
    const previousId = reportTrail.at(-1);
    const previous = previousId && entries.find(item => item.id === previousId);
    setReportTrail(trail => trail.slice(0, -1));
    if (previous) selectEntry(previous, 'report');
    else setPage(reportBack);
  }

  const active = currentSeries(practice)!;
  const visible = (selection === null ? null : findSeries(practice, selection)) ?? active;
  const series = visible.series;
  const round = visible.round;
  const past = series.id !== active.series.id;
  const completed = practice.savedAt !== null;
  const practiceUi = practiceUiSettings(practice, { ...preferences, hideScores: legacyHideScores }, techniqueSettings.techniqueFocus);
  const hideInputScores = page === 'training' && !completed && practiceUi.hideScores;
  const timer = usePracticeTimer(!!ongoing, preferences.haptics);
  useEffect(() => { if (!ongoing) setTimerOpen(false); }, [ongoing]);
  const screenError = useKeepScreenOn(!completed && !!entry && page === 'training');
  const editing = edit?.seriesId === series.id ? edit : null;
  const seriesEditor = page === 'editor';
  const editorPhoto = showGallery && (seriesEditor || page === 'training') ? entry?.galleryPhotos?.find(photo => photo.seriesId === series.id) : undefined;
  const editorShowsPhoto = !!editorPhoto && seriesPhotoMode !== 'target' && !editing;
  const dirty = editing !== null && JSON.stringify(editing.shot) !== JSON.stringify(series.shots[editing.index]);
  const arrowCount = series.conditions.equipment?.arrows.numberedCount ?? 0;
  const numbering = arrowCount > 0 && (practice.numberedArrows ?? true);
  const pendingShot = page === 'training' && postHit?.seriesId === series.id && series.shots[postHit.index] === postHit.shot ? postHit : null;
  useEffect(() => {
    if (postHit && !pendingShot) setPostHit(null);
  }, [postHit, pendingShot]);
  const shots = editing ? series.shots.map((shot, index) => index === editing.index ? editing.shot : shot) : series.shots;
  const roundShown = round.series.flatMap(item => item.id === series.id ? shots : item.shots);
  const rankCategory = preferences.rankCategory ?? null;
  const projectedPractice = useMemo(() => editing ? replaceShot(practice, editing.seriesId, editing.index, editing.shot)
    : practice, [practice, editing]);
  const showNorms = statisticVisible(preferences, 'norms');
  const currentRanks = useMemo(() => page === 'training' && !hideInputScores && showNorms ? {
    round: roundRank(projectedPractice, round.id, rankCategory),
    series: seriesRank(projectedPractice, series.id, rankCategory),
  } : null, [page, hideInputScores, showNorms, projectedPractice, round.id, series.id, rankCategory]);
  const shownRank = rankScope ? (rankScope.kind === 'round' ? roundRank : seriesRank)(projectedPractice, rankScope.id, rankCategory) : null;
  const targetSpec = useMemo(() => targetSpecForConditions(series.conditions), [series.conditions]);
  const isTripleTarget = getTargetProfile(targetSpec.profileId)?.vertical === true;
  const guideKind = isTripleTarget ? 'triple' : 'standard';
  const tripleOrder = practiceUi.tripleOrder;
  const autoSpot = page === 'training' && isTripleTarget && practiceUi.tripleAutoAdvance && !past && !completed;
  const nextSpot = (spot: TargetSpot) => tripleOrder[(tripleOrder.indexOf(spot) + 1) % tripleOrder.length];
  const focusedSpot = spotFocus?.session === sessionId && spotFocus.series === series.id ? spotFocus.spot
    : autoSpot ? series.shots.reduce<TargetSpot>((spot, shot) => nextSpot(shot.spot ?? spot), tripleOrder[0]) : null;

  function focusSpot(spot: TargetSpot | null) { setSpotFocus({ session: sessionId, series: series.id, spot }); }

  function advanceSpot(shot: Shot) {
    if (autoSpot) focusSpot(nextSpot(shot.spot ?? focusedSpot ?? tripleOrder[0]));
  }

  function acknowledgeTargetGuide() {
    if (preferencesReadable && !preferences.seenTargetGuide?.[guideKind]) {
      void updatePreferences({ ...preferences, seenTargetGuide: { ...preferences.seenTargetGuide, [guideKind]: true } });
    }
  }

  useEffect(() => {
    if (page !== 'training' || newRoundMotion?.round !== round.id) setNewRoundMotion(undefined);
    if (page !== 'training') setSpotFocus(undefined);
  }, [page, round.id, newRoundMotion?.round]);
  const roundFull = isRoundFull(practice);
  const groupLimit=entry?.groupSparId ? (roomJournal?.ends.length??0)<5 ? 3 : 1 : undefined;
  const canAppend = (!groupLimit || shots.length<groupLimit) && !seriesEditor && !!entry && !past && !completed && !(practice.roundRule.unit === 'arrows' && roundFull);
  const canInput = !pendingShot && (editing !== null || canAppend);
  const initialTargetCount = series.initialTargetCount;
  const visionContext = useMemo(() => {
    if (!visionAccess || !preferences.visionExperiment || page !== 'training' ||
        !canAppend || editing || pendingShot || !entry || !state.diary) return null;
    const snapshot = visionSnapshot(state.diary, entry);
    if (!snapshot || initialTargetCount === undefined || series.shots.length ||
        roomJournal || entry.groupRoomName || entry.groupRoomHistory || !snapshot.capacity) return snapshot;
    return { ...snapshot, expectedCount: Math.min(initialTargetCount, snapshot.capacity) };
  }, [visionAccess, preferences.visionExperiment, page, canAppend, editing, pendingShot, entry, state.diary,
    initialTargetCount, series.shots.length, roomJournal]);
  const pendingVision = page === 'training' && !entry?.practice.savedAt ? (entry?.visionDrafts ?? []) : [];
  const deferredVision: StoredVisionDraft | undefined = pendingVision.find(d => d.snapshot.seriesId === deferredVisionId);
  const visibleVision = deferredVision?.snapshot ?? (visionReview && visionReview.revision === visionContext?.revision ? visionReview : null);
  function closeVision() { setVisionReview(null); setDeferredVisionId(null); }
  async function undoVisionSave() {
    if (!visionUndo) return;
    const { before, after } = visionUndo;
    let applied = false;
    const saved = await writeDiary(diary => {
      const current = diary.entries.find(item => item.id === after.id);
      if (!current || current.deletedAt || current.paused || current.practice !== after.practice ||
          current.galleryPhotos !== after.galleryPhotos || current.visionDrafts !== after.visionDrafts) return diary;
      applied = true;
      return { ...diary, entries: diary.entries.map(item => item !== current ? item : {
        ...item, practice: before.practice, galleryPhotos: before.galleryPhotos, visionDrafts: before.visionDrafts,
        startedAt: before.startedAt, createdAt: before.createdAt, trainingTime: before.trainingTime,
      }) };
    }, after.id, true);
    if (saved && applied) { setVisionUndo(undefined); setSelection(null); }
    else if (saved) {
      setVisionUndo(undefined);
      setState(previous => ({ ...previous, error: 'Тренировка уже изменилась. Исправь серию в тренировке.' }));
    }
  }
  useEffect(() => { if (!deferredVision && deferredVisionId !== null) setDeferredVisionId(null); }, [deferredVision, deferredVisionId]);
  useLayoutEffect(() => {
    if (visionReview && !visibleVision) setVisionReview(null);
  }, [visionReview, visibleVision]);
  const allSeries = practice.rounds.flatMap(item => item.series);
  const seriesIds = allSeries.map(end => end.id);
  const position = seriesIds.indexOf(series.id);
  const editorSeriesIds = allSeries.filter(end => end.shots.length || end.id === series.id).map(end => end.id);
  const editorPosition = editorSeriesIds.indexOf(series.id);
  const previousVolume = !seriesEditor && !past && !completed ? allSeries[position - 1]?.shots.length ?? 0 : 0;
  const hasHits = practice.rounds.some(item => item.series.some(end => end.shots.length));
  const nextIsRound = !editing && !seriesEditor && !completed && !past && roundFull;
  const mainText = editing || seriesEditor ? 'Сохранить' : completed ? 'К статистике'
    : nextIsRound ? 'Следующий раунд' : 'Следующая серия';
  const suggestRound = !seriesEditor && roundFull && !canAppend && !past && !editing && !completed;
  useEffect(() => {
    if (!suggestRound) {
      pulse.current?.cancel();
      pulse.current = null;
    }
  }, [suggestRound]);
  const showTrainingMotion = page === 'training' && preferences.animations && !hideInputScores && !editing;
  const activeRingFeedback = showTrainingMotion && preferences.scoreFlight !== false &&
    ringFeedback?.sessionId === sessionId && ringFeedback?.seriesId === series.id && shots.includes(ringFeedback.shot)
    ? ringFeedback : undefined;
  useEffect(() => {
    if (ringFeedback && !activeRingFeedback) setRingFeedback(null);
  }, [ringFeedback, activeRingFeedback]);
  useEffect(() => {
    if (!ringFeedback) return;
    const timeout = setTimeout(() => setRingFeedback(null), 1040);
    return () => clearTimeout(timeout);
  }, [ringFeedback]);
  useEffect(() => {
    if (reportWasVisible.current && page !== 'report') setFinishMoment(null);
    reportWasVisible.current = page === 'report';
  }, [page]);
  useEffect(() => {
    if (page !== 'report' || !finishHighlighting) return;
    const timeout = setTimeout(() => setFinishHighlighting(false), 1050);
    return () => clearTimeout(timeout);
  }, [page, finishHighlighting]);
  const activeRemovedMarker = removedMarker?.sessionId === sessionId && removedMarker.seriesId === series.id ? removedMarker : undefined;
  const activeShotFeedback = showTrainingMotion && shotFeedback?.sessionId === sessionId && shotFeedback?.seriesId === series.id
    ? shotFeedback : undefined;
  useEffect(() => {
    if (shotFeedback && (!showTrainingMotion || shotFeedback.sessionId !== sessionId || shotFeedback.seriesId !== series.id)) setShotFeedback(null);
  }, [showTrainingMotion, shotFeedback, sessionId, series.id]);
  useEffect(() => {
    if (!shotFeedback) return;
    const timeout = setTimeout(() => setShotFeedback(null), SHOT_FEEDBACK_MS);
    return () => clearTimeout(timeout);
  }, [shotFeedback]);
  useEffect(() => {
    if (!removedMarker) return;
    const timeout = setTimeout(() => setRemovedMarker(undefined), 190);
    return () => clearTimeout(timeout);
  }, [removedMarker]);
  function canPlayTrainingMotion() {
    return showTrainingMotion && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function playShotMotion(index: number, shot: Shot, cleanSeries?: CleanSeriesMotion) {
    if (sessionId && canPlayTrainingMotion()) {
      const bow = series.conditions.equipment?.bow.category ?? null;
      const key = `${sessionId}:${bow ?? 'unknown'}`;
      const firstTen = shot.points === 10 && preferences.celebrationEffects !== false && !firstTens.current.has(key)
        && !practice.rounds.some(item => item.series.some(end => (end.conditions.equipment?.bow.category ?? null) === bow
          && (end.id === series.id ? end.shots.slice(0, index) : end.shots).some(previous => previous.points === 10)))
        && !hasFinishedCleanSeries(diaryRef.current?.entries ?? [], bow, sessionId);
      if (shot.points === 10) firstTens.current.add(key);
      setShotFeedback({ id: ++motionId.current, sessionId, seriesId: series.id, index, points: shot.points, cleanSeries, firstTen });
    }
  }

  function cleanSeriesMotion(index: number, savedShots: readonly Shot[]): CleanSeriesMotion | undefined {
    const arrows = index + 1;
    const capacity = shotStripCapacity(arrows, previousVolume, initialTargetCount);
    const target = initialTargetCount !== undefined && arrows <= initialTargetCount ? Math.min(initialTargetCount, capacity) : capacity;
    if (!sessionId || preferences.celebrationEffects === false || !canPlayTrainingMotion() || arrows !== target
      || !savedShots.slice(0, arrows).every(shot => shot.points === 10)) return;
    const key = `${sessionId}:${series.id}`;
    if (arrows <= (cleanSeriesMilestones.current.get(key) ?? 0)) return;
    cleanSeriesMilestones.current.set(key, arrows);
    const emptyCapacity = shotStripCapacity(0, previousVolume, initialTargetCount);
    return arrows === Math.min(initialTargetCount ?? emptyCapacity, emptyCapacity) ? 'jump' : 'glint';
  }

  async function mark(shot: Shot, screenPoint?: { x: number; y: number }) {
    if (pendingShot) return;
    if (editing) {
      const updated = { ...editing.shot, ...shot };
      if (!shot.missPoint) delete updated.missPoint;
      if (!shot.point && !shot.missPoint) delete updated.spot;
      setEdit({ ...editing, shot: updated });
    }
    else if (canAppend && entry) {
      const shotAt = Date.now();
      // The shot is stored before the number picker opens. Keep its current camera until the picker closes.
      if (autoSpot && numbering) focusSpot(focusedSpot);
      let index = -1;
      const saved = await update(previous => {
        const latest = currentSeries(previous)?.series;
        if (latest?.id !== series.id || numbering && latest.shots.length !== shots.length) return previous;
        index = latest.shots.length;
        return appendShot(previous, shot);
      }, false, false, false, shotAt);
      const stored = diaryRef.current?.entries.find(item => item.id === sessionId)?.practice;
      const savedShots = stored && findSeries(stored, series.id)?.series.shots;
      if (index < 0 || !saved || !savedShots || savedShots[index] !== shot) return;
      if (sessionId && screenPoint && shot.point && shot.points > 0 &&
          preferences.scoreFlight !== false && canPlayTrainingMotion()) {
        setRingFeedback({ id: ++motionId.current, sessionId, seriesId: series.id, shot });
      }
      acknowledgeTargetGuide();
      const cleanSeries = cleanSeriesMotion(index, savedShots);
      if (preferences.haptics) performTrainingHaptic();
      if (numbering) {
        setNumberSaveError(false);
        setPostHit({ seriesId: series.id, index, shot, celebrated: cleanSeries !== undefined });
        if (cleanSeries) playShotMotion(index, shot, cleanSeries);
      } else {
        playShotMotion(index, shot, cleanSeries);
        advanceSpot(shot);
      }
    }
  }

  function closeNumberPicker() {
    if (pendingShot) {
      if (!pendingShot.celebrated) playShotMotion(pendingShot.index, pendingShot.shot);
      advanceSpot(pendingShot.shot);
    }
    setPostHit(null);
    setNumberEditOpen(false);
    setNumberSaveError(false);
  }

  async function chooseArrowNumber(value: number | undefined) {
    if (numberEditOpen && editing) {
      setEdit({ ...editing, shot: { ...editing.shot, physicalArrowNumber: value } });
      closeNumberPicker();
    } else if (pendingShot && value !== undefined) {
      if (await update(previous => replaceShot(previous, pendingShot.seriesId, pendingShot.index,
        { ...pendingShot.shot, physicalArrowNumber: value }))) closeNumberPicker();
      else setNumberSaveError(true);
    }
  }

  async function closeTrainingSeries(change: (previous: Practice) => Practice, startsNewBlock = false) {
    let afterSave: (() => void) | undefined;
    const saved = await update(previous => {
      const next = linkNextEnd(previous, change(previous));
      if (next !== previous && entry && !entry.deletedAt && !entry.paused) {
        const nextSeries = currentSeries(next)?.series;
        afterSave = () => {
          if (page === 'training' && !editing && !past && !entry.source && !entry.nativeArchiveSession) {
            recordFatigueClose(entry.id, previous, next, series.id, fatigueEnabled);
          }
          if (startsNewBlock && nextSeries) rememberFatigueBreak(entry.id, nextSeries.id);
        };
      }
      return next;
    });
    if (saved) afterSave?.();
    return saved;
  }

  async function mainAction() {
    if (groupLimit && !past && !completed && !editing && !seriesEditor && shots.length!==groupLimit) {
      setState(s=>({...s,error:groupLimit===1?'Для перестрелки нужна одна стрела.':'В сете должно быть три стрелы.'}));
      return;
    }
    if (editing) await saveEdit(seriesEditor);
    else if (completed) setPage('report');
    else if (past) showSeries(seriesIds[position + 1]);
    else if (await closeTrainingSeries(advanceSeries)) {
      const next = diaryRef.current?.entries.find(item => item.id === sessionId);
      const id = next && currentSeries(next.practice)?.series.id;
      if (id !== undefined && id !== series.id) setSeriesTransition({ id, direction: 'next' });
      afterRoundCreated();
      setSelection(null);
    }
  }

  function afterRoundCreated() {
    const next = diaryRef.current?.entries.find(item => item.id === sessionId);
    const newRound = next && currentSeries(next.practice)?.round.id;
    if (newRound !== undefined && newRound !== active.round.id && preferences.animations && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setNewRoundMotion({ session: sessionId, round: newRound });
    }
  }

  async function chooseShot(index: number) {
    const shot = shots[index];
    if (pendingShot || !shot) return;
    if (editing?.index === index) {
      if (seriesEditor && !dirty) setEdit(null);
      return;
    }
    if (!await saveEdit()) return;
    setEdit({ seriesId: series.id, index, shot });
  }

  async function removeMarkedShot(index: number) {
    const shot = series.shots[index];
    if (!shot || !await update(previous => removeShot(previous, series.id, index), false, true)) return false;
    if (preferences.animations && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setRemovedMarker({ id: ++motionId.current, seriesId: series.id, sessionId, shot, index });
    }
    return true;
  }

  function undo() {
    if (editing) setEdit(seriesEditor ? { ...editing, shot: series.shots[editing.index] } : null);
    else if (!past && !completed && shots.length) void removeMarkedShot(shots.length - 1);
  }

  async function openPicker(kind: 'round' | 'series') {
    if (await saveEdit()) setPicker(kind);
  }

  function openConfirm(kind: 'finish' | 'delete' | 'discard') {
    setConfirm(kind);
    confirmDialog.current?.showModal();
  }

  async function leaveTraining() {
    // A pointer down on the close button delivers any tap still waiting on the target.
    await diaryWrites.current;
    const current = diaryRef.current?.entries.find(item => item.id === sessionId)?.practice;
    if (current?.savedAt) setPage('report');
    else if (pendingVision.length || current?.rounds.some(item => item.series.some(end => end.shots.length))) openConfirm('finish');
    else if (await writeDiary(previous => ({ ...previous, entries: previous.entries.filter(item => item.id !== sessionId),
      ...(previous.tournaments && sessionId ? { tournaments: unlinkTournamentSession(previous.tournaments, sessionId) } : {}),
    }))) {
      setSessionId(null);
      setTab('home');
      setPage('journal');
    }
  }

  async function confirmAction() {
    if (confirm === 'discard') {
      setEdit(null);
    } else if (confirm === 'delete' && editing) {
      if (await removeMarkedShot(editing.index)) {
        setEdit(null);
        if (!diaryRef.current?.entries.some(item => item.id === sessionId)) setPage('journal');
        else if (seriesEditor && series.shots.length === 1) closeSeriesEditor();
      }
    } else if (confirm === 'finish' && !pendingVision.length && await update(previous => completePractice(previous, new Date().toISOString()))) {
      setSelection(null);
      setReportTrail([]);
      setReportBack('journal');
      setPage('report');
      if (!demoMode && roomJournal && sessionId) void (async () => {
        await syncRoomNow.current?.();
        if (!Capacitor.isPluginAvailable('LocalRoomProbe')) return;
        const status = await roomBridge.status();
        if (status.roomId !== roomJournal.roomId || status.finalizedAt) return;
        const remaining = Math.max(0, (status.participantCount ?? 0) - (status.finishedCount ?? 0));
        setHostCloseError('');
        setHostClosePrompt({ trainingId: sessionId, roomId: roomJournal.roomId, remaining });
      })().catch(() => { /* The room can be opened separately if the hotspot is unavailable. */ });
    }
  }

  function pulseNextRound() {
    if (pulse.current || !suggestRound || !preferences.animations || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    pulse.current = primary.current?.animate([
      { boxShadow: 'inset 0 0 0 0 transparent' },
      { boxShadow: '0 0 18px var(--accent-line), inset 0 0 0 3px var(--accent)', offset: .22 },
      { boxShadow: 'inset 0 0 0 0 transparent' },
    ], { duration: 950, easing: 'ease-out' }) ?? null;
    if (pulse.current) pulse.current.onfinish = () => { pulse.current = null; };
  }

  const error = (state.error || screenError) && <div role="alert" className="practice-error">
    {state.error || screenError}
    {!state.diary && <button type="button" onClick={() => window.location.reload()}>Повторить</button>}
  </div>;
  const offlineLabel = <span className="sr-only" role="status" data-testid="offline-status">
    {offline === 'ready' ? 'Готово офлайн' : offline === 'error' ? 'Офлайн недоступен' : 'Готовим офлайн'}
  </span>;

  function openTimer() {
    if (timer.prepare()) setTimerOpen(true);
    else setState(previous => ({ ...previous, error: 'Не удалось прочитать длительности таймера. Повтори открытие.' }));
  }

  const timerWindow = timerOpen && timer.settings && <PracticeTimerWindow state={timer.state} settings={timer.settings}
    onToggle={timer.toggle} onAdvance={timer.advance} onReset={timer.reset} onSelectPhase={timer.select} onSave={timer.save} onClose={() => setTimerOpen(false)} />;
  const notesWindow = notesScope && entry && <DiaryNotesSheet notes={entry.notes ?? []} scope={notesScope}
    includeConditionNotes={page === 'report'} initialNew={quickNote}
    readOnly={!!entry.deletedAt} onClose={() => { setNotesScope(null); setQuickNote(false); }} onSave={notes => writeDiary(previous => ({
      ...previous, entries: previous.entries.map(item => item.id === entry.id ? { ...item, notes } : item),
    }))} />;
  const technique = setup ? setupMemo : practice.techniqueUses?.at(-1)?.selection ?? null;
  const techniqueWindow = techniqueOpen && <TechniqueWindow initial={memoSnapshot ?? technique} openFocus={focusDirect} readOnly={completed || memoSnapshot !== null} onClose={() => { setTechniqueOpen(false); setMemoSnapshot(null); setFocusDirect(false); }}
    onPublication={publication => void recordPublication(publication)}
    onSelect={async selection => {
      if (setup) { setSetupMemo(selection); setTechniqueOpen(false); setFocusDirect(false); return true; }
      const success = await update(previous => bindTechnique(previous, selection));
      if (success) { setTechniqueOpen(false); setFocusDirect(false); }
      return success;
    }} />;
  const rankWindow = rankReference
    ? <RankReference initialBow={shownRank?.bow ?? null} initialCategory={rankCategory} onClose={() => setRankReference(false)} onProfile={openRankProfile} />
    : shownRank && <RankDetails rank={shownRank} onClose={() => setRankScope(null)}
      onOpenReference={() => setRankReference(true)}
      onProfile={openRankProfile}
      rankForCategory={category => rankScope ? (rankScope.kind === 'round' ? roundRank : seriesRank)(projectedPractice, rankScope.id, category) : shownRank} />;

  function openRankProfile() {
    if (page === 'report' || page === 'training' || page === 'editor' || page === 'best-ranks') {
      if (page === 'report' && sessionId) {
        reportPosition.current = { id: sessionId, position: captureReportPosition(document.querySelector('.report-body')) };
      }
      setRankProfileOrigin({ page, scope: rankScope, reference: rankReference });
    }
    setRankReference(false);
    setRankScope(null);
    setPage('profile');
  }
  function leaveProfile() {
    if (!rankProfileOrigin) { setPage('journal'); return; }
    setRankScope(rankProfileOrigin.scope);
    setRankReference(rankProfileOrigin.reference);
    setPage(rankProfileOrigin.page);
    setRankProfileOrigin(null);
  }

  const releaseNotes = <WebReleaseNotes seen={preferencesReadable ? preferences.webReleaseSeen : null}
    onSeen={webReleaseSeen => updatePreferences({ ...preferences, webReleaseSeen })}
    showHistory={releaseHistoryOpen} onCloseHistory={() => setReleaseHistoryOpen(false)} />;
  const grants = useMemo(() => {
    if (!state.diary) return [];
    const validity = achievementValidity(state.diary);
    const trashed = new Set(state.diary.entries.filter(item => item.deletedAt).map(item => item.id));
    return (state.diary.achievementLedger?.grants ?? [])
      .filter(grant => !grant.sessionId || !trashed.has(grant.sessionId) || !dependsOnTraining(grant.id))
      .map(grant => ({ ...grant, valid: validity.get(`${grant.id}:${grant.scope}`) ?? true }));
  }, [state.diary]);
  const validGrants = new Set(grants.filter(grant => grant.valid !== false).map(achievementReceiptKey));
  const pendingNotices = achievementQueue.map(moment => ({
    id: moment.id,
    groups: groupAchievementGrants(moment.grants.filter(grant => validGrants.has(achievementReceiptKey(grant)))),
  }));
  const activeNoticeIndex = pendingNotices.findIndex(moment => moment.groups.some(group =>
    [group.leading, ...group.additional].some(grant => !grant.notifiedAt)));
  const activeNotice = pendingNotices[activeNoticeIndex];
  const achievementNotice = activeNotice && achievementNoticesVisible(achievementNoticeMode(preferences), page) && !hideInputScores &&
    <AchievementNotice key={activeNotice.id} groups={activeNotice.groups} compact={page === 'training'}
      onShown={(shown: AchievementGrant[]) => writeDiary(previous => {
        if (!previous.achievementLedger) return previous;
        if (previous.achievementLedger.epoch !== state.diary?.achievementLedger?.epoch) return previous;
        const ids = new Set(shown.map(achievementReceiptKey));
        if (!previous.achievementLedger.grants.some(grant => ids.has(achievementReceiptKey(grant)) && !grant.notifiedAt)) return previous;
        return { ...previous, achievementLedger: { ...previous.achievementLedger, grants: previous.achievementLedger.grants.map(grant =>
          ids.has(achievementReceiptKey(grant)) && !grant.notifiedAt ? { ...grant, notifiedAt: new Date().toISOString() } : grant) } };
      })}
      onNext={() => setAchievementQueue(queue => queue.filter(moment => moment.id !== activeNotice.id))} />;
  const nextRecord = recordQueue[0];
  // The series editor's shot selector occupies the same space as the banners.
  const notice = page === 'editor' || (page === 'report' && finishHighlighting && finishMoment?.sessionId === sessionId) ? null
    : achievementNotice || (nextRecord && preferences.showAchievementNotices !== false && !hideInputScores &&
    <PersonalRecordNotice key={nextRecord.id} record={nextRecord}
      onShown={() => writeDiary(previous => ({
        ...previous,
        entries: previous.entries.map(item => item.id === nextRecord.sessionId ? {
          ...item, personalRecords: item.personalRecords?.map(record => record.id === nextRecord.id
            ? { ...record, notifiedAtMs: record.notifiedAtMs ?? Date.now() } : record),
        } : item),
      }))}
      onNext={() => setRecordQueue(queue => queue.slice(1))} />);

  const firstOnboarding = page === 'journal' && tab === 'home' && state.diary !== null && entries.length === 0 &&
    preferencesReadable && !preferences.onboardingSeen && !onboardingDismissed;
  const showingOnboarding = firstOnboarding || onboardingRequested || tutorialChapter !== null;
  const offerDefaultPush = !demoMode && !showingOnboarding && !completedWizardThisLaunch.current && state.diary !== null && (
    page === 'journal' && tab === 'home' || page === 'conditions' && !entry && conditionsBack === 'journal');
  useEffect(() => {
    if (offerDefaultPush && releasePushSupported()) void releasePush.requestDefaultPermission()
      .catch(() => console.warn('Не удалось открыть системный запрос уведомлений.'));
  }, [offerDefaultPush]);
  const androidUpdates = useAndroidUpdates(!demoMode && !showingOnboarding && page === 'journal' && tab === 'home');
  async function leaveOnboarding(markSeen = true) {
    if (markSeen && preferencesReadable && !preferences.onboardingSeen) await patchPreferences({ onboardingSeen: true });
    setOnboardingDismissed(true);
    setOnboardingRequested(false);
    setTutorialChapter(null);
  }
  async function startFromOnboarding(wizardFinished = false) {
    if (wizardFinished) completedWizardThisLaunch.current = true;
    await leaveOnboarding(!wizardFinished);
    setSetupMemo(null);
    setConditionsBack('journal');
    if (ongoing) selectEntry(ongoing, 'conditions');
    else { setSessionId(null); setPage('conditions'); }
  }
  function clearNoticeQueues() {
    setAchievementQueue([]);
    setRecordQueue([]);
  }
  function leaveConditions() {
    setFutureConditions(false);
    setSetupMemo(null);
    setTournamentSetup(undefined);
    setRepeatSetup(null);
    setRoomSetup(null);
    setPage(conditionsBack);
  }
  function prepareTournament(setup: NonNullable<typeof tournamentSetup>) {
    setConfirmTournament(undefined); setTournamentSetup(setup); setSetupMemo(null);
    setSessionId(null); setConditionsBack('journal'); setPage('conditions');
  }
  useAppBack(showingOnboarding || page !== 'journal' || tab !== 'home', () => {
    if (targetGuide) { setTargetGuide(null); return; }
    if (showingOnboarding) {
      if (onboardingBack.current) onboardingBack.current();
      else void leaveOnboarding();
      return;
    }
    switch (page) {
      case 'journal': setTab('home'); break;
      case 'group-room': setPage(roomBack); break;
      case 'conditions': leaveConditions(); break;
      case 'report': leaveReport(); break;
      case 'editor':
        if (dirty) openConfirm('discard');
        else if (editing) setEdit(null);
        else closeSeriesEditor();
        break;
      case 'training':
        if (pendingShot) closeNumberPicker();
        else if (dirty) openConfirm('discard');
        else if (editing) setEdit(null);
        else leaveTraining();
        break;
      case 'archive': setPage(archiveBack); break;
      case 'statistics':
      case 'settings':
        if (settingsSection || page === 'statistics') {
          setSettingsSection(settingsParent(settingsSection));
          setPage('settings');
        } else setPage('journal');
        break;
      case 'best-ranks': setPage(ranksBack); break;
      case 'achievements':
      case 'notebook':
      case 'records': setPage('profile'); break;
      case 'profile': leaveProfile(); break;
      case 'tournaments': setPage(tournamentsBack); break;
    }
  });
  if (showingOnboarding) {
    return <>{offlineLabel}<WebOnboarding initialChapter={tutorialChapter ?? 'welcome'} offerPreferences={!preferences.onboardingSeen}
      backHandler={onboardingBack} onFinishWizard={() => void startFromOnboarding(true)}
      onSaved={changes => {
        if (changes.showAchievementNotices === false) clearNoticeQueues();
        if (changes.averageHundredths === true && !preferences.averageHundredths) {
          recordServiceAchievement('APP11', undefined, (changes.showAchievementNotices ?? preferences.showAchievementNotices) !== false);
        }
      }}
      onOpenTargetGuide={() => setTargetGuide('standard')}
      onClose={() => void leaveOnboarding(tutorialChapter !== 'preferences')}
      onStart={() => void startFromOnboarding()}
      onImport={async () => { await leaveOnboarding(); setPage('settings'); setMyTargetsOpen(true); }}
      onRestore={demoMode ? undefined : async () => { await leaveOnboarding(); setArchiveBack('journal'); setPage('archive'); }} />
      {targetGuide && <TargetGuide kind={targetGuide} onClose={() => setTargetGuide(null)} />}</>;
  }

  if (page === 'journal') return <JournalShell tab={tab} historyScroll={historyScroll} galleryAvailable={showGallery} onTab={setTab} onSettings={() => setPage('settings')}
    displayName={displayName} avatar={googleAccount?.picture} onProfile={() => { setRankProfileOrigin(null); setPage('profile'); }}>
    {offlineLabel}
    {error}
    {tab === 'home' && <AndroidUpdateCard updates={androidUpdates} />}
    {tab === 'home' && importReceipt && <MyTargetsImportReceipt result={importReceipt} onClose={() => setImportReceipt(null)}
      onHistory={() => { setImportReceipt(null); setTab('history'); }} />}
    {tab === 'home' && state.diary && <JournalHome onTournaments={()=>{setTournamentPassportId(null);setTournamentsBack('journal');setPage('tournaments');}} active={!!ongoing || !!paused} paused={!ongoing && !!paused} recent={recent}
      tournaments={tournaments} activeId={ongoing?.id ?? paused?.id}
      onTournament={({ item, days, starts, canContinue }) => {
        if (days > 0) { setTournamentPassportId(item.id); setTournamentsBack('journal'); setPage('tournaments'); return; }
        if (canContinue) { void startPractice(); return; }
        const setup = { tournamentId: item.id, startId: starts.length === 1 ? starts[0].id : undefined };
        if (ongoing) setConfirmTournament(setup);
        else prepareTournament(setup);
      }}
      notes={state.diary.notes ?? []}
      conditions={homeConditions}
      onProgress={() => setTab('progress')}
      onEquipment={() => setTab('equipment')}
      onGroup={supportsLocalRoom() ? () => {setRoomBack('journal');setGroupSpar(false);setPage('group-room');} : undefined}
      needsEquipment={!ongoing && !paused && needsHomeEquipment} onStart={() => startPractice()} onOpen={openSaved}
      onConditions={() => {
        setSetupMemo(null);
        setConditionsBack('journal');
        if (ongoing) selectEntry(ongoing, 'conditions');
        else { setSessionId(null); setPage('conditions'); }
      }} />}
    {tab === 'history' && <JournalHistory expandedDuels={expandedDuels} onExpand={(key, open) => setExpandedDuels(previous => {
      if (previous.has(key) === open) return previous;
      const next = new Set(previous);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    })} entries={entries} filters={historyFilters} onFilters={setHistoryFilters} onOpen={openSaved}
      tournaments={tournaments} onTournaments={id => { setTournamentPassportId(id??null); setTournamentsBack('journal'); setPage('tournaments'); }} />}
    {confirmTournament && <BottomSheet title="Начать турнир?" onClose={() => setConfirmTournament(undefined)}>
      <p>Текущая тренировка будет приостановлена, когда ты начнёшь турнир.</p>
      <button type="button" className="primary" onClick={() => prepareTournament(confirmTournament)}>Перейти к условиям</button>
    </BottomSheet>}
    {tab === 'progress' && <JournalProgress entries={recent} tournaments={tournaments} onOpen={openSaved} onPractice={() => setTab('home')} view={progressView} onView={setProgressView} />}
    {tab === 'equipment' && <EquipmentCatalog history={recent} />}
    {tab === 'gallery' && showGallery && <GalleryScreen entries={entries} onLike={likePhoto}
      onOpen={(item,id) => { setReportBack('journal'); setReportTrail([]); selectEntry(item,'report'); openSeriesEditor(id); }} />}
    {!demoMode && releaseNotes}
    {notice}
  </JournalShell>;

  if (page === 'achievements') return <AchievementGallery grants={grants}
    progress={state.diary ? evaluateAchievementEvidence(eligibleForAchievements(state.diary), entry => entry.achievementEnrollment?.rankCategory ?? null) : []}
    availableRuleIds={[...ACHIEVEMENT_EVIDENCE_RULE_IDS, ...ACHIEVEMENT_ACTION_RULE_IDS, ...ROOM_ACHIEVEMENT_IDS, ...STAGE_RANK_RULES.map(rule => rule.id),
      'PROGRESS04', 'PROGRESS06', 'PROGRESS10']} onBack={() => setPage('profile')} />;
  if (page === 'records') return <>
    <PersonalRecordsScreen entries={recent} onBack={() => setPage('profile')} onOpen={id => openRecordReport(id, 'records')}
      onRanks={() => { setRanksBack('records'); setPage('best-ranks'); }} />
    {notice}
  </>;
  if (page === 'best-ranks') return <>
    <PersonalRanksScreen entries={recent} onBack={() => setPage(ranksBack)} onOpen={(id, roundId) => openRecordReport(id, 'best-ranks', roundId)} onProfile={openRankProfile} />
    {notice}
  </>;
  if (page === 'notebook') return <NotebookScreen entries={entries} notes={state.diary?.notes ?? []}
    onBack={() => setPage('profile')} onOpenSession={id => {
      const selected = entries.find(item => item.id === id && !item.deletedAt);
      if (!selected) return;
      setReportTrail([]);
      setReportBack('notebook');
      selectEntry(selected, 'report');
    }}
    onSaveStandalone={notes => writeDiary(previous => ({ ...previous, notes }))}
    onSaveSession={(id, notes) => writeDiary(previous => ({
      ...previous, entries: previous.entries.map(item => item.id === id ? { ...item, notes } : item),
    }))} />;
  if (page === 'tournaments') return <TournamentsScreen identity={state.diary?.tournamentIdentity}
    room={supportsLocalRoom()?()=>{setRoomBack('tournaments');setGroupSpar(false);setPage('group-room')}:undefined}
    groupSpar={supportsLocalRoom()?()=>{setRoomBack('tournaments');setGroupSpar(true);setPage('group-room');}:undefined}
    onSpar={spar=>startPractice(suggested.conditions,undefined,undefined,spar)}
    onStart={setup=>{
      if (ongoing) { setTab('home'); setPage('journal'); setConfirmTournament(setup); }
      else prepareTournament(setup);
    }} onTarget={ongoing?openClubTarget:undefined} cupGrants={grants.filter(g=>g.id.startsWith('CUP'))} write={change=>writeDiary(change)} excluded={state.diary?.achievementLedger?.excludedCompetitions ?? []} tournaments={tournaments} entries={entries} passportId={tournamentPassportId}
    onBack={() => setPage(tournamentsBack)} onSave={item => writeDiary(previous => saveTournament(previous, item))}
    onFinish={id => writeDiary(previous => finishTournament(previous, id))}
    onRemove={id => writeDiary(previous => ({ ...previous, tournaments: previous.tournaments?.filter(item => item.id !== id) }))}
    onOpenSession={(id,pauseId) => {
      const selected = entries.find(item => item.id === id && !item.deletedAt);
      if (!selected) return;
      if (!selected.practice.savedAt && selected.paused) { void resumeEntry(selected,pauseId); return; }
      setReportTrail([]); setReportBack('tournaments'); selectEntry(selected, selected.practice.savedAt ? 'report' : 'training');
    }} />;
  if (page === 'profile') return <><ProfileScreen entries={recent} grants={grants} onAchievements={() => setPage('achievements')}
    tournamentCount={tournaments.filter(item => item.starts.some(start => start.status === 'participated')).length}
    onTournaments={() => { setTournamentPassportId(null); setTournamentsBack('profile'); setPage('tournaments'); }}
    onNotebook={() => setPage('notebook')}
    onRecords={() => setPage('records')}
    onAchievement={recordServiceAchievement} onPublication={publication => void recordPublication(publication)}
    onBack={leaveProfile} focusRankCategory={!!rankProfileOrigin} onRanks={() => { setRanksBack('profile'); setPage('best-ranks'); }} />{notice}{error}</>;
  if (page === 'archive') return <><ArchiveScreen onBack={() => setPage(archiveBack)} restoreFirst={archiveBack === 'journal'} onAchievement={recordServiceAchievement} />{notice}{error}</>;
  if (page === 'group-room') return <main className="conditions-page settings-page">
    <header className="topbar">
      <button type="button" className="icon-button" aria-label="Назад" onClick={() => setPage(roomBack)}><Icon name="back" /></button>
      <h1>Групповая тренировка</h1>
      <RoomHelpButton onClick={() => setRoomHelpOpen(true)} />
    </header>
    <div className="conditions-content settings-content">
      {roomHelpOpen && <RoomHelp onClose={() => setRoomHelpOpen(false)} />}
      <Suspense fallback={<p>Открываем комнаты…</p>}><LocalRoomProbe groupSpar={groupSpar} native={Capacitor.isPluginAvailable('LocalRoomProbe')}
        displayName={displayName}
        onTraining={state.diary ? enterRoomTraining : undefined}
        onFinalResults={async () => setHostResults(await finalizeHostedRoom())}
        unavailableReason={state.diary ? undefined : state.error || 'Сначала откройте дневник.'} /></Suspense>
      {hostResults && <GroupLeaderboard archived mySeries={1} saved={hostResults.history} title={hostResults.name}
        onClose={() => setHostResults(null)} />}
      {roomSwitch && <BottomSheet title={roomSwitch.roomName || 'Войти в комнату'} onClose={() => setRoomSwitch(null)}
        onDismissRequest={() => !joiningOwnTraining} tag="room-training-choice">
        {roomSwitch.roomName===sparRoomName ? <p>Для спарринга все начинают с первой тройки. Предыдущие серии в комнату не попадут.</p> : ongoing && !ongoing.groupRoomName && !ongoing.groupRoomHistory && !state.diary?.groupSeries?.some(item => item.trainingId === ongoing.id)
          ? <><p>В зачёт войдут все серии текущей тренировки, включая отстрелянные до входа. Начатая серия отправится после закрытия.</p>
            {roomPreviewSeries.length > 0 && <p>Готово к отправке · {roomPreviewSeries.length} сер. · {roomPreviewSeries.reduce((count, series) => count + series.shots.length, 0)} стрел</p>}
            <button type="button" className="primary" disabled={joiningOwnTraining}
              onClick={() => void joinWithOwnTraining(roomSwitch, ongoing.id)}>Войти с этой тренировкой</button></>
          : <p>Текущая тренировка уже участвует в другой комнате.</p>}
        <p>При выборе новой тренировки текущая встанет на паузу.</p>
        <button type="button" className="room-pill" disabled={joiningOwnTraining} onClick={() => prepareRoomTraining(roomSwitch)}>Начать новую</button>
        {state.error && <p role="alert">{state.error}</p>}
      </BottomSheet>}
    </div>
  </main>;
  const themeSettings = <WebThemeSettings value={preferences} disabled={!preferencesReadable} mode={themeMode} onModeChange={setThemeMode}
    onChange={patchPreferences} />;
  if (page === 'settings' || page === 'statistics') return <SettingsScreen
    section={page === 'statistics' ? 'statistics' : settingsSection}
    onSection={section => { setSettingsSection(section); setPage('settings'); }}
    onBack={() => { setSettingsSection(null); setPage('journal'); }}
    appearance={<>
      {themeSettings}
      <div className="settings-panel"><TrainingPreferenceControls keys={settingsPreferenceKeys.appearance} /></div>
    </>}
    training={<div className="settings-panel">
      <LensControls controls={<TrainingPreferenceControls keys={[...settingsPreferenceKeys.aim, 'showTargetZoom']} />}
        preview={<LensTestTarget onAchievement={recordServiceAchievement} />} />
      {visionAccess && <TrainingPreferenceControls keys={['visionExperiment']} />}
      {(visionAccess?.capabilities.source === 'camera' || diagnosticConsent().enabled || import.meta.env.VITE_FABLESHOT_VISION === '1') && <VisionDiagnosticsSettings />}
    </div>}
    motion={<div className="settings-panel"><TrainingPreferenceControls keys={settingsPreferenceKeys.motion} /></div>}
    notifications={<>
      <div className="settings-panel">
        <AchievementNoticePreference onChange={async mode => {
          if (await patchPreferences(achievementNoticePatch(mode)) && mode === 'off') {
            clearNoticeQueues();
          }
        }} />
        <TrainingPreferenceControls keys={settingsPreferenceKeys.notices} />
      </div>
      {!demoMode && releasePushSupported() && <ReleasePushSettings />}
    </>}
    behavior={<div className="settings-panel"><TrainingPreferenceControls keys={settingsPreferenceKeys.behavior} /></div>}
    statistics={<>
      <div className="settings-panel"><TrainingPreferenceControls keys={settingsPreferenceKeys.statistics} onEnableHundredths={() => recordServiceAchievement('APP11')} /></div>
      <SettingsAction icon="podium" aria-haspopup="dialog" onClick={() => setRankReference(true)}>Разрядная сетка</SettingsAction>
      <StatisticsSettings />
    </>}
    data={<>
      <GallerySettings entries={entries} onClean={() => writeDiary(diary => cleanGallery(diary,Date.now(),true))}/>
      <div className="settings-actions">
        {!demoMode && <SettingsAction icon="archive" data-testid="settings-archive" onClick={() => { setArchiveBack('settings'); setPage('archive'); }}>Резервная копия</SettingsAction>}
        <SettingsAction icon="download" data-testid="settings-mytargets" aria-haspopup="dialog" onClick={() => setMyTargetsOpen(true)}>Импорт MyTargets</SettingsAction>
      </div>
      <SettingsAction icon="undo" tone="danger" aria-haspopup="dialog" onClick={() => setAchievementResetOpen(true)}
        disabled={!state.diary?.achievementLedger}>Обнулить достижения</SettingsAction>
    </>}
    help={<div className="settings-actions">
      <SettingsAction icon="book" data-testid="settings-onboarding" onClick={() => setOnboardingRequested(true)}>Знакомство с FableShot</SettingsAction>
      <SettingsAction icon="spark" data-testid="help-onboarding-wizard" onClick={() => setTutorialChapter('preferences')}>Мастер настройки</SettingsAction>
      <SettingsAction icon="help" data-testid="help-tutorial" onClick={() => setTutorialChapter('target')}>Как отмечать попадания</SettingsAction>
      <SettingsAction icon="help" data-testid="help-standard-target" onClick={() => setTargetGuide('standard')}>Одинарная мишень</SettingsAction>
      <SettingsAction icon="help" data-testid="help-triple-target" onClick={() => setTargetGuide('triple')}>Мишень «Светофор»</SettingsAction>
      <SettingsAction icon="stats" data-testid="help-report-tutorial" onClick={() => setTutorialChapter('report')}>Как читать статистику</SettingsAction>
      {!demoMode && <SettingsAction icon="about" data-testid="settings-about" onClick={() => setSettingsSection('about')}>О приложении</SettingsAction>}
    </div>}
    about={demoMode ? undefined : <AboutScreen onReleaseNotes={() => setReleaseHistoryOpen(true)} updates={androidUpdates} />}>
    {offlineLabel}
    {rankWindow}
    {myTargetsOpen && <MyTargetsImport onClose={() => setMyTargetsOpen(false)} />}
    {releaseHistoryOpen && releaseNotes}
    {notice}
    {targetGuide && <TargetGuide kind={targetGuide} onClose={() => setTargetGuide(null)} />}
    {achievementResetOpen && <BottomSheet title="Обнулить достижения?" onClose={() => setAchievementResetOpen(false)}>
      <p>Тренировки останутся в истории. Достижения начнут начисляться с новых занятий.</p>
      <button type="button" className="primary" data-testid="achievement-reset-confirm" onClick={async () => {
        if (await writeDiary(diary => ({ ...diary, achievementLedger: { epoch: crypto.randomUUID(), grants: [],
          excludedCompetitions:[...new Set([...(diary.achievementLedger?.excludedCompetitions??[]),
            ...(diary.tournaments??[]).filter(t=>t.completed).map(t=>t.id),
            ...diary.achievementLedger?.grants.find(g=>g.id==='CUP09')?.competitionChanges?.map(c=>c.evidence.event)??[]])] } }))) {
          setAchievementQueue([]); setAchievementResetOpen(false);
        }
      }}>Обнулить</button>
      {error}
    </BottomSheet>}
  </SettingsScreen>;

  async function savePracticeDisplay(display: PracticeDisplay) {
    const success = await writeDiary(previous => {
      const current = previous.entries.find(item => item.id === sessionId && !item.deletedAt);
      if (!current || current.practice.savedAt !== null) throw new Error('Тренировка уже завершена или недоступна.');
      return { ...previous, entries: previous.entries.map(item => item === current
        ? { ...item, practice: withPracticeDisplay(item.practice, display) } : item) };
    });
    if (success && display.uiSettings && display.uiSettings.showFocus !== practiceUi.showFocus)
      await rememberPracticeFocus(display.uiSettings.showFocus);
    return success;
  }

  if (page === 'conditions') return <>
    {offlineLabel}
    <ConditionsScreen initialGoal={setup?undefined:practice.goal} category={rankCategory}
      allowGoal={setup?roomSetup?.roomName!==sparRoomName:!completed && !entry?.groupSparId}
      key={setup ? 'setup' : sessionId}
      initial={setup ? newConditions : active.series.conditions} rule={setup ? setupDefaults.rule : practice.roundRule} editableRule={setup || !hasHits && practice.savedAt === null}
      correction={!setup && hasHits && !futureConditions ? practice : undefined}
      onFuture={!setup && !futureConditions && conditionsBack === 'training' && hasHits ? () => setFutureConditions(true) : undefined}
      onCorrection={async (source, proposed) => {
        const success = await update(previous => {
          if (source !== previous) throw new Error('Тренировка изменилась. Проверь условия ещё раз.');
          if (proposed === previous || practice.savedAt !== null || !entry || entry.id === 'pilot' || entry.paused || roomJournal) return proposed;
          const current = currentSeries(proposed)?.series;
          if (!current || current.progressBaselineId !== undefined || current.shots.length) return proposed;
          return attachProgressBaseline(proposed, freezeProgressBaseline(diaryRef.current?.entries ?? [], entry.id,
            entry.startedAt, current.conditions, new Date().toISOString()));
        }, false, true, true);
        if (success) {
          if (source.savedAt === null && proposed.uiSettings && proposed.uiSettings.showFocus !== practiceUi.showFocus)
            await rememberPracticeFocus(proposed.uiSettings.showFocus);
          leaveConditions();
        }
        return success;
      }}
      initialNumbering={setup ? setupDefaults.numberedArrows : practice.numberedArrows ?? null}
      initialDisplay={setup ? setupDisplay : { uiSettings: practiceUi, lensShaftGuide: practice.lensShaftGuide }}
      onDisplaySave={savePracticeDisplay}
      onTechnique={() => setTechniqueOpen(true)} techniqueTitle={technique?.title ?? 'Не выбрана'}
      tournaments={setup ? tournaments : undefined}
      tournamentSetup={setup ? tournamentSetup : undefined}
      trainingTitles={setup ? frequentTrainingTitles(recent) : undefined}
      onBack={leaveConditions} onApply={async (conditions, rule, numberedArrows, display, tournament, title,goal) => {
        if (setup) {
          return startPractice(conditions, rule, numberedArrows, tournament, title, display ?? setupDisplay,goal);
        }
        const apply = (previous: Practice) => {
          const next=applyConditions(previous, conditions, hasHits ? undefined : rule, numberedArrows);
          return goal===practice.goal?next:{...next,goal};
        };
        if (apply(practice) === practice) {
          if (display && !await savePracticeDisplay(display)) return false;
          leaveConditions();
          return true;
        }
        let fatigueBoundary: number | undefined;
        const success = await update(previous => {
          const appliedConditions = apply(previous);
          const next = display ? withPracticeDisplay(appliedConditions, display) : appliedConditions;
          const nextSeries = currentSeries(next)?.series;
          const priorSeries = currentSeries(previous)?.series;
          const applied = nextSeries?.conditions;
          if (nextSeries && (applied !== priorSeries?.conditions || next.numberedArrows !== previous.numberedArrows)) {
            fatigueBoundary = nextSeries.id;
          }
          // The earliest pilot used a synthesized start date for an open practice.
          if (!entry || entry.id === 'pilot' || !applied || applied === currentSeries(previous)?.series.conditions) return next;
          return attachProgressBaseline(next, freezeProgressBaseline(diaryRef.current?.entries ?? [], entry.id,
            entry.startedAt, applied, new Date().toISOString()));
        }, true);
        if (success) {
          if (display?.uiSettings && display.uiSettings.showFocus !== practiceUi.showFocus)
            await rememberPracticeFocus(display.uiSettings.showFocus);
          if (entry && fatigueBoundary !== undefined) rememberFatigueBreak(entry.id, fatigueBoundary);
          setSelection(null);
          leaveConditions();
        }
        return success;
      }} />
    {error}
    {techniqueWindow}
  </>;

  if (page === 'report') return <>
    {offlineLabel}
    {hostClosePrompt?.trainingId === sessionId && !entry?.groupRoomHistory?.finalizedAt && <BottomSheet
      title="Подвести итоги?" tag="host-close-room" onClose={() => setHostClosePrompt(null)} onDismissRequest={() => !hostClosing}>
      {hostClosePrompt.remaining > 0 && <p>Ждём завершения · {hostClosePrompt.remaining}</p>}
      <p>После закрытия участники больше не смогут обновлять результат в комнате. В итогах останутся уже полученные серии.</p>
      <button type="button" className="primary" disabled={hostClosing} onClick={async () => {
        setHostClosing(true);
        setHostCloseError('');
        try {
          await finalizeHostedRoom(hostClosePrompt.roomId);
          setHostClosePrompt(null);
          setRoomLeaderboardOpen(true);
        } catch (cause) {
          setHostCloseError(cause instanceof Error ? cause.message : 'Не удалось закрыть комнату.');
        } finally { setHostClosing(false); }
      }}>Закрыть комнату</button>
      <button type="button" className="room-pill" disabled={hostClosing} onClick={() => setHostClosePrompt(null)}>Оставить открытой</button>
      {hostCloseError && <p role="alert">{hostCloseError}</p>}
    </BottomSheet>}
    {entry?.groupRoomHistory && roomLeaderboardOpen && <GroupLeaderboard archived
      entryId={roomJournal?.entryId ?? (demoMode ? entry.groupRoomHistory.participants[0]?.entryId : undefined)}
      mySeries={demoMode ? entry.groupRoomHistory.series.filter(end =>
        end.entryId === entry.groupRoomHistory!.participants[0]?.entryId).length : lastClosedRoomSeries}
      saved={entry.groupRoomHistory} title={entry.groupRoomName} onClose={() => setRoomLeaderboardOpen(false)}
      onRefresh={roomJournal && !entry.groupRoomHistory.finalizedAt && !entry.deletedAt && supportsLocalRoom() ? async () => {
        const membership = loadRoomMembership(roomJournal.entryId);
        if (!membership || membership.roomId !== roomJournal.roomId) throw new Error('Приглашение недоступно.');
        return refreshRoomHistory(entry.id, membership, true);
      } : undefined} />}
    <ReportOverview key={sessionId} practice={practice} entries={entries} entryId={sessionId} tournaments={tournaments} onBack={leaveReport} onSelectSeries={openSeriesEditor} onLikePhoto={likePhoto}
      fatigueSeriesId={fatigue?.event?.seriesId}
      navigation={(reportIndex >= 0 && recent.length > 1) || reportPosition.current?.id === sessionId ? {
        previous: reportIndex >= 0 ? recent[reportIndex + 1]?.id : undefined, next: reportIndex >= 0 ? recent[reportIndex - 1]?.id : undefined,
        position: reportPosition.current?.id === sessionId ? reportPosition.current?.position : undefined,
        open: (id, position) => {
          const neighbor = recent.find(item => item.id === id);
          if (!neighbor) return;
          reportPosition.current = { id, position };
          selectEntry(neighbor, 'report');
        },
        restored: () => { reportPosition.current = null; },
      } : undefined}
      onCorrectConditions={entry && !entry.deletedAt ? () => {
        setFutureConditions(false); setConditionsBack('report'); setPage('conditions');
      } : undefined}
      moment={finishMoment?.sessionId === sessionId ? finishMoment?.moment : undefined}
      onRoomLeaderboard={entry?.groupRoomHistory ? () => setRoomLeaderboardOpen(true) : undefined}
      roomFinalized={!!entry?.groupRoomHistory?.finalizedAt}
      onPause={pauseEntry}
      onRepeat={!ongoing && entry && !entry.deletedAt ? () => {
        setSetupMemo(null);
        setRepeatSetup({ ...trainingSetup(entry.practice), uiSettings: entry.practice.uiSettings, lensShaftGuide: entry.practice.lensShaftGuide });
        setConditionsBack('report');
        setPage('conditions');
      } : undefined}
      onDeleteStage={(kind, id) => update(previous => kind === 'round' ? deleteRound(previous, id) : deleteSeries(previous, id), false, true)}
      onOpenRecordSession={id => openRecordReport(id, 'report')}
      onAchievement={id => recordServiceAchievement(id, sessionId ?? undefined)}
      grants={grants.filter(grant => grant.sessionId === sessionId)}
      onNotes={setNotesScope}
      onRename={async title => !!entry && writeDiary(previous => renameDiaryEntry(previous, entry.id, title))}
      onTrash={async deleted => {
        if (!entry) return false;
        return writeDiary(previous => setDiaryDeleted(previous, entry.id, deleted), deleted ? entry.id : undefined, deleted);
      }}
      onRank={id => setRankScope({ kind: 'round', id })} onRankReference={() => setRankReference(true)} onRankProfile={openRankProfile}
      onTechnique={() => setTechniqueOpen(true)}
      onChange={next => update(() => next)} onOpenMemo={selection => { setMemoSnapshot(selection); setTechniqueOpen(true); }}
      onResume={async confirmedPauseId => !!entry && await resumeEntry(entry, confirmedPauseId)} />
    {error}
    {timerWindow}
    {techniqueWindow}
    {notesWindow}
    {notice}
    {rankWindow}
    {showGallery && !preferences.galleryGuideSeen && entry?.practice.savedAt && entry.galleryPhotos?.some(photo => photo.liked) && !notice &&
      <GalleryGuide onClose={() => void patchPreferences({galleryGuideSeen:true})}/>}
  </>;

  const numberTarget = pendingShot ?? (numberEditOpen ? editing : null);
  const photoControls = editorPhoto && <div className="series-view-controls">
    <SeriesViewToggle photo={editorShowsPhoto} onToggle={() => {
      if (editorShowsPhoto) changeSeriesPhotoMode('target');
      else void saveEdit().then(saved => { if (saved) { setEdit(null); changeSeriesPhotoMode(loadSeriesPhotoProcessing()); } });
    }}/>
    <PhotoHeart liked={editorPhoto.liked} onClick={() => sessionId && likePhoto(sessionId, series.id)}/>
  </div>;

  return <PracticeHideScores.Provider value={hideInputScores}><main className="practice" data-testid={seriesEditor ? 'history-shot-editor' : 'training-screen'}>
    {offlineLabel}
    <header className="topbar">
      <button type="button" className="icon-button"
        aria-label={editing ? 'Удалить попадание' : seriesEditor ? 'Закрыть редактор' : completed ? 'К статистике' : hasHits ? 'Завершить тренировку' : 'На главную'}
        onClick={() => {
          if (editing) openConfirm('delete');
          else if (seriesEditor) closeSeriesEditor();
          else leaveTraining();
    }}>
        <Icon name={editing ? 'delete' : completed ? 'back' : 'close'} />
      </button>
      {seriesEditor ? <div className="series-editor-navigation">
        <button type="button" className="icon-button" aria-label="Предыдущая серия" data-testid="history-series-previous"
          disabled={editorPosition <= 0 || !!pendingShot} onClick={() => void stepSeriesEditor(-1)}><Icon name="left" /></button>
        <div className="series-editor-heading">
          <h1>{editing ? `Стрела ${editing.index + 1}` : 'Редактор серии'}</h1>
          <span>Раунд {practice.rounds.indexOf(round) + 1} · серия {round.series.indexOf(series) + 1}</span>
        </div>
        <button type="button" className="icon-button" aria-label="Следующая серия" data-testid="history-series-next"
          disabled={editorPosition >= editorSeriesIds.length - 1 || !!pendingShot} onClick={() => void stepSeriesEditor(1)}><Icon name="right" /></button>
      </div> : <div className="series-editor-heading">
        <div className="goal-slot" ref={setGoalSlot}/>
        {achievementNotice || <h1>{editing ? `Стрела ${editing.index + 1}` : entry?.groupSparId?'Спарринг':'Тренировка'}</h1>}
        {roomJournal && <output className="room-sync-status" aria-live="polite" data-testid="room-sync-status">
          {entry?.groupRoomHistory?.finalizedAt ? 'Итоги зафиксированы' : pendingRoomCount ? `В очереди · ${pendingRoomCount}` : 'Групповая'}
        </output>}
      </div>}
      {seriesEditor && <button type="button" className="icon-button" aria-label="Заметки серии"
        onClick={async () => { if (await saveEdit(true)) setNotesScope({ seriesId: series.id }); }}><Icon name="notes" /></button>}
      {!seriesEditor && <>
      {entry && !entry.deletedAt && !entry.paused && !completed && fatigueEnabled && !fatigue?.dismissed && fatigue?.event &&
        <FatigueNotice key={entry.id} entryId={entry.id} event={fatigue.event} animations={preferences.animations} />}
      {roomJournal && <button type="button" className="icon-button" aria-label="Таблица комнаты" onClick={async () => {
        if (await saveEdit()) setRoomLeaderboardOpen(true);
      }}><Icon name="group" /></button>}
      <button type="button" className="icon-button" aria-label="Памятка и фокус" data-testid="training-technique-open"
        onClick={async () => { if (await saveEdit()) setTechniqueOpen(true); }}><Icon name="notes" /></button>
      <button type="button" className="icon-button" aria-label="Условия тренировки" disabled={past || completed || !entry}
        onClick={async () => { if (await saveEdit()) { setConditionsBack('training'); setPage('conditions'); } }}><Icon name="settings" /></button>
      <button type="button" className="icon-button" aria-label="Статистика" disabled={!hasHits}
        onClick={async () => { if (await saveEdit()) { if (!completed) setReportBack('training'); setPage('report'); } }}><Icon name="stats" /></button>
      </>}
    </header>
    {roomJournal && roomLeaderboardOpen && <GroupLeaderboard key={roomJournal.entryId} entryId={roomJournal.entryId}
      saved={entry?.groupRoomHistory} title={entry?.groupRoomName}
      onFinalSnapshot={(history, name) => { if (sessionId) saveRoomHistory(sessionId, history, name); }}
      mySeries={lastClosedRoomSeries}
      myOpenSeries={practice.savedAt === null ? roomJournal.ends.length + 1 : undefined}
      onClose={() => setRoomLeaderboardOpen(false)} />}
    {!seriesEditor && !completed && entry?.groupSparId && <GroupMatches me={entry.groupSparId} history={entry.groupRoomHistory} ordinal={roomJournal?.ends.find(e=>e.endId===series.id)?.ordinal??(roomJournal?.ends.length??0)+1} hidden={hideInputScores} live/>}
    {!seriesEditor && !completed && entry && !entry.groupSparId && <CompetitionBar goalSlot={goalSlot} key={entry.id+(past?'-'+series.id:'')} pastId={past?series.id:undefined} practice={projectedPractice}
      category={rankCategory} hidden={hideInputScores} update={change=>update(change).then(ok=>{if(ok && !past)setSelection(null);return ok;})}
      reviseStage={(before,after)=>writeDiary(previous=>reviseTournamentDuel(previous,entry.id,before,after))}
      linked={!!(liveClub && liveClub.training===entry.id) || tournaments.some(t=>t.starts.some(s=>s.sessionIds.includes(entry.id)))}
      room={entry.groupRoomHistory} device={roomJournal?.entryId}
      openRoom={!roomJournal && !entry.groupRoomName && supportsLocalRoom()?()=>{setRoomBack('training');setGroupSpar(false);setPage('group-room');}:undefined}
      stages={stagesForEntry(tournaments.flatMap(t=>t.starts.flatMap(s=>s.stages??[])),entry.id)} />}
    {!seriesEditor && <TrainingSummary roundNumber={practice.rounds.indexOf(round) + 1}
      roundEmphasis={newRoundMotion?.session === sessionId && newRoundMotion.round === round.id ? round.id : undefined}
      seriesNumber={`${round.series.indexOf(series) + 1}${practice.roundRule.unit === 'series' ? `/${practice.roundRule.limit}` : ''}`}
      roundShots={roundShown} seriesShots={shots} onRound={() => openPicker('round')} onSeries={() => openPicker('series')}
      roundRank={currentRanks && <RankTag compact rank={currentRanks.round} testId="rank-round" onOpen={() => setRankScope({ kind: 'round', id: round.id })} />}
      seriesRank={currentRanks && <RankTag compact rank={currentRanks.series} testId="rank-series" onOpen={() => setRankScope({ kind: 'series', id: series.id })} />} />}
    <TrainingShotStrip key={series.id} shots={shots} previousVolume={previousVolume} initialTargetCount={initialTargetCount} selected={editing?.index ?? null}
      entering={!editing && canAppend ? shots.length : null} onPick={chooseShot}
      feedback={activeShotFeedback} direction={seriesTransition?.id === series.id ? seriesTransition.direction : undefined}
      removing={activeRemovedMarker?.index} />
    {lensSettingsOpen && <BottomSheet title="Лупа" onClose={() => setLensSettingsOpen(false)} tag="training-lens-settings">
      <LensControls preview={<LensTestTarget onAchievement={recordServiceAchievement} lensShaftGuide={practice.lensShaftGuide} />} />
    </BottomSheet>}
    {editorShowsPhoto ? <div className="series-photo-stage"><SeriesPhotoView key={`photo-${series.id}`} photo={editorPhoto!} interactive shots={shots}
      view={seriesPhotoMode === 'original' ? 'original' : 'processed'} hideScores={hideInputScores}
      onToggleProcessing={() => changeSeriesPhotoMode(seriesPhotoMode === 'original' ? 'processed' : 'original')} />{photoControls}</div> : <TargetBoard key={`${seriesEditor ? 'editor' : 'training'}-${series.id}-${targetSpec.profileId}-${targetSpec.diameterMm}`} shots={shots} spec={targetSpec} selectedIndex={editing?.index ?? null}
      onOpenLensSettings={() => setLensSettingsOpen(true)}
      realArrowDiameter={targetSpec.shaftDiameterMm} lensShaftGuide={practice.lensShaftGuide}
      zoomScope={seriesEditor ? 'editor' : 'training'}
      showZoom={seriesEditor || preferences.showTargetZoom !== false}
      spotNavigation={isTripleTarget && !seriesEditor ? { spot: focusedSpot, onSpot: focusSpot, disabled: !!pendingShot } : undefined}
      onOpenGuide={!seriesEditor && !pendingShot ? () => { acknowledgeTargetGuide(); setTargetGuide(guideKind); } : undefined}
      highlightGuide={!preferences.seenTargetGuide?.[guideKind]}
      inputEnabled={canInput} panOnly={seriesEditor && !editing} onShot={mark}
      feedback={activeShotFeedback}
      ringFeedback={activeRingFeedback}
      removed={activeRemovedMarker}
      accessory={<>{!seriesEditor && !completed && !past && entry && <TechniqueFocusOverlay selection={technique} showFocus={practiceUi.showFocus}
        onDismiss={() => savePracticeDisplay({ uiSettings: { ...practiceUi, showFocus: false }, lensShaftGuide: practice.lensShaftGuide })}
        onOpen={async () => { if (await saveEdit()) { setFocusDirect(true); setTechniqueOpen(true); } }}
        onNote={async () => { if (await saveEdit()) { setQuickNote(true); setNotesScope({ seriesId: series.id }); } }} />}{photoControls}</>}
      onBlockedTap={suggestRound ? pulseNextRound : undefined} />}
    {error}
    {!seriesEditor && visionUndo?.after.id === entry?.id && visionUndo && <aside className="vision-saved-status">
      <span role="status">Серия записана</span>
      <button type="button" className="secondary" onClick={() => void undoVisionSave()}>Отменить</button>
    </aside>}
    {!seriesEditor && pendingVision.length > 0 && <section className="vision-deferred-list" aria-label="Серии, требующие уточнения" data-testid="vision-pending">
      {pendingVision.map(draft => {
        const seriesIndex = allSeries.findIndex(item => item.id === draft.snapshot.seriesId);
        return <div key={draft.snapshot.seriesId} className="preference-row">
          <button type="button" className="secondary" disabled={!visionAccess} onClick={() => setDeferredVisionId(draft.snapshot.seriesId)}>
            {seriesIndex < 0 ? 'Черновик Vision' : 'Серия ' + (seriesIndex + 1)} · Требует уточнения
            <small>{practiceUi.hideScores ? draft.marks.length + ' отметок' :
              draft.marks.reduce((sum, mark) => sum + (reviewShot({ ...mark, state: 'confirmed' }, draft.snapshot.spec)?.points ?? 0), 0) + ' предв. очк.'}</small>
          </button>
          <button type="button" className="icon-button" aria-label="Удалить черновик" onClick={() => setDiscardVisionId(draft.snapshot.seriesId)}><Icon name="delete" /></button>
        </div>;
      })}
    </section>}
    {liveClub && liveClub.training===entry?.id && !seriesEditor && !completed &&
      <ArenaScreen entries={entries} attached={{...liveClub,show:()=>setLiveClub({...liveClub,visible:true})}}
        close={()=>setLiveClub({...liveClub,visible:false})} onHosted={host=>writeDiary(d=>grantHost(d,new Date().toISOString(),host))}/>}
    <TrainingFooter mainText={visionContext ? "Сканировать" : mainText} newRound={!visionContext && nextIsRound} showPrevious={!seriesEditor}
      onPrevious={!seriesEditor && !editing && !pendingShot && position > 0 ? () => showSeries(seriesIds[position - 1]) : undefined}
      mainEnabled={!!visionContext || (!!entry && !pendingShot && (seriesEditor ? dirty : editing !== null || completed || past || shots.length > 0 || roundFull))}
      mainRef={primary} onMain={visionContext ? () => setVisionReview(visionContext) : mainAction} visionPrimary={!!visionContext} missEnabled={canInput} onMiss={() => mark(miss)}
      timerBadge={!seriesEditor && !completed && <PracticeTimerBadge state={timer.state} onOpen={openTimer} />}
      status={seriesEditor ? editing ? `${editing.shot.points} очков` : 'Выбери стрелу' : undefined}
      arrowNumberChoice={editing && (arrowCount > 0 || editing.shot.physicalArrowNumber !== undefined) && <button type="button"
        className="physical-arrow-edit" data-testid="physical-arrow-choice" onClick={() => setNumberEditOpen(true)}
        aria-label={`Физическая стрела · ${editing.shot.physicalArrowNumber ?? 'без номера'}`}>
        № {editing.shot.physicalArrowNumber ?? '—'}
      </button>}
      undoEnabled={!pendingShot && (seriesEditor ? dirty : editing !== null || (!completed && !past && shots.length > 0))} onUndo={undo} />
    {visionAccess && visibleVision && <HitReview key={deferredVision?.result.sessionId ?? visibleVision.revision}
      access={visionAccess} snapshot={visibleVision} initialDraft={deferredVision} onClose={closeVision}
      onDiscard={(marks, rejected) => { if (!deferredVision && visionAccess.capabilities.source === 'camera') void confirmVisionDiagnostics(visibleVision, marks, rejected, 'abandoned'); }}
      onDefer={visionAccess.capabilities.source !== 'camera' && !deferredVision ? undefined : async payload => {
        const draft = await retainVisionDraft(visibleVision, payload, deferredVision?.capturedAt);
        let stored = false;
        const saved = await writeDiary(previous => {
          const next = storeVisionDraft(previous, draft, !!deferredVision);
          stored = next !== previous;
          return next;
        });
        if (saved && stored) { setSelection(null); closeVision(); }
        return saved && stored;
      }}
      onSave={async (marks, active, rejected, photo, photoFailed, currentRoundIds) => {
        const savedPhoto = showGallery && !demoMode ? photo : undefined;
        let before: DiaryEntry | undefined;
        const writeVision = (edit: (diary: Diary) => Diary, entryId?: string) => writeDiary(diary => {
          before = diary.entries.find(item => item.id === visibleVision.entryId);
          return edit(diary);
        }, entryId);
        const result = deferredVision
          ? await commitDeferredVisionDraft(deferredVision, marks, writeVision, () => diaryRef.current, active, savedPhoto, currentRoundIds)
          : await commitVisionReview(visibleVision, marks, writeVision, () => diaryRef.current, active, savedPhoto, currentRoundIds);
        if (result === 'saved') {
          const after = diaryRef.current?.entries.find(item => item.id === visibleVision.entryId);
          if (before && after) setVisionUndo({ before, after });
          if (visionAccess.capabilities.source === 'camera') void confirmVisionDiagnostics(visibleVision, marks, rejected);
          if (preferences.haptics) performTrainingHaptic();
          if (photoFailed) setState(previous => ({...previous,error:'Попадания записаны, но фото сохранить не удалось.'}));
        }
        return result;
      }} />}
    {discardVisionId !== null && <div role="dialog" aria-modal="true" aria-label="Удалить черновик Vision?" className="vision-draft-confirm">
      <p>Удалить черновик и его фото? Записанные попадания не изменятся.</p>
      <button type="button" className="secondary" onClick={() => setDiscardVisionId(null)}>Отмена</button>
      <button type="button" className="primary" onClick={async () => {
        if (entry && await writeDiary(previous => dropVisionDraft(previous, entry.id, discardVisionId))) setDiscardVisionId(null);
      }}>Удалить черновик</button>
    </div>}
    {numberTarget && <PhysicalArrowPicker count={arrowCount} selected={numberTarget.shot.physicalArrowNumber}
      used={usedArrowNumbers(shots, numberTarget.index)} error={numberSaveError}
      onChoose={chooseArrowNumber} onClose={closeNumberPicker} />}
    {picker && <StagePicker kind={picker} practice={practice}
      tournamentName={tournaments.find(t=>t.starts.some(s=>entry && s.sessionIds.includes(entry.id)))?.title}
      stages={stagesForEntry(tournaments.flatMap(t=>t.starts.flatMap(s=>s.stages??[])),entry?.id)} roundId={round.id} seriesId={series.id}
      onChoose={showSeries} onClose={() => setPicker(null)}
      onNewRound={async () => {
        const saved = await closeTrainingSeries(startRound, true);
        if (saved) { setSelection(null); afterRoundCreated(); }
        return saved;
      }}
      onDelete={async id => {
        const saved = await update(previous => picker === 'round' ? deleteRound(previous, id) : deleteSeries(previous, id), false, true);
        if (saved && !diaryRef.current?.entries.some(item => item.id === sessionId)) setPage('journal');
        return saved;
      }} />}
    {timerWindow}
    {targetGuide && <TargetGuide kind={targetGuide} onClose={() => setTargetGuide(null)} />}
    {techniqueWindow}
    {rankWindow}
    {notesWindow}
    {!achievementNotice && notice}
    <dialog ref={confirmDialog} className="confirm" aria-labelledby="confirm-title">
      <form method="dialog">
        <h2 id="confirm-title">{confirm === 'discard' ? 'Отменить правки?' : confirm === 'delete' ? 'Удалить попадание?' : 'Завершить тренировку?'}</h2>
        <div className={`confirm-actions${confirm === 'finish' ? ' confirm-actions-stacked' : ''}`}>
          <button type="submit" autoFocus>Отмена</button>
          {confirm === 'finish' && <button type="submit" onClick={() => { setTab('home'); setPage('journal'); }}>На главную</button>}
          {confirm === 'finish' && pendingVision.length > 0 ? <button type="submit" className="primary" disabled={!visionAccess}
            onClick={() => setDeferredVisionId(pendingVision[0].snapshot.seriesId)}>Уточнить серии ({pendingVision.length})</button> :
          <button type="submit" className="primary" data-testid="training-confirm" onClick={confirmAction}>
            {confirm === 'discard' ? 'Отменить правки' : confirm === 'delete' ? 'Удалить' : 'Завершить'}
          </button> }
        </div>
      </form>
    </dialog>
  </main></PracticeHideScores.Provider>;
}

const root = createRoot(document.getElementById('root')!);
if (demoMode) document.documentElement.dataset.fableshotDemo = '';
const demoLabel = demoMode ? <aside className="demo-label" aria-label="Режим демо">
  <span>Демо · Тестовые данные</span>
</aside> : null;
withStorageOwner(async () => {
  if (import.meta.env.DEV && demoMode) {
    await initializeDemoStorage(isDiary, async () => {
      const { demoStorageSeed } = await import('./demo-data.ts');
      return demoStorageSeed(new Intl.DateTimeFormat('sv-SE').format(new Date()));
    });
  } else {
    if (window.location.origin === DEMO_ORIGIN) throw new Error('Этот адрес зарезервирован для демо. Запусти локальную демоверсию или открой личный дневник по прежнему адресу.');
    await initializeAppStorage(isDiary);
  }
  root.render(<StrictMode>{demoLabel}<TrainingPreferencesProvider><TechniqueSettingsProvider><App /></TechniqueSettingsProvider></TrainingPreferencesProvider></StrictMode>);
},
  message => root.render(<>{demoLabel}<main className="conditions-page"><div className="conditions-content"><h1>Дневник защищён</h1><p role="alert">{message}</p><button type="button" onClick={() => window.location.reload()}>Повторить</button></div></main></>));
