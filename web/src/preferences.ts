import { appStorage } from './app-storage.ts';
import { isDisabledStatistics, isReportOrder } from './statistics-visibility.ts';
import type { ReportBlock, StatisticFeature } from './statistics-visibility.ts';
import { isRankAssignments } from './assigned-ranks.ts';
import type { RankAssignment } from './assigned-ranks.ts';
import { isThemeAccent, isThemeMode, isThemeStyle } from './web-theme.ts';
import type { ThemeMode, ThemeStyle } from './web-theme.ts';
import type { TargetSpot } from './target.ts';
import type { ReportComposition } from './report-composition.ts';

const RECENT_PRACTICE_LIMIT = { min: 5, max: 20 };
export const AIM_SPEED_SETTING = { min: 20, max: 150, default: 40 };
export const LENS_ZOOM_SETTING = { min: 150, max: 600, default: 375 };
export const LENS_SHAFT_GUIDE_SETTING = { min: 100, max: 500, default: 180 } as const;
export type LensShaftGuide = {
  enabled: boolean;
  mode: 'distance' | 'manual';
  actualDistanceMeters: number;
  simulatedDistanceMeters: number;
  manualPercent: number;
};
export const DEFAULT_LENS_SHAFT_GUIDE: LensShaftGuide = {
  enabled: false, mode: 'distance', actualDistanceMeters: 10, simulatedDistanceMeters: 18,
  manualPercent: LENS_SHAFT_GUIDE_SETTING.default,
};

export function validLensShaftGuide(value: unknown): value is LensShaftGuide {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const guide = value as Partial<LensShaftGuide>;
  const actual = guide.actualDistanceMeters;
  const simulated = guide.simulatedDistanceMeters;
  const percent = guide.manualPercent;
  return typeof guide.enabled === 'boolean' && (guide.mode === 'distance' || guide.mode === 'manual') &&
    typeof actual === 'number' && Number.isFinite(actual) && actual > 0 &&
    typeof simulated === 'number' && Number.isFinite(simulated) && simulated > 0 &&
    simulated / actual >= 1 && simulated / actual <= LENS_SHAFT_GUIDE_SETTING.max / 100 &&
    typeof percent === 'number' && Number.isInteger(percent) &&
    percent >= LENS_SHAFT_GUIDE_SETTING.min && percent <= LENS_SHAFT_GUIDE_SETTING.max;
}

/** Only a visual multiplier for the secondary aiming outline; never use for scoring. */
export function lensShaftGuideScale(guide?: LensShaftGuide): number {
  if (!validLensShaftGuide(guide) || !guide.enabled) return 1;
  return guide.mode === 'distance' ? guide.simulatedDistanceMeters / guide.actualDistanceMeters : guide.manualPercent / 100;
}

export type ShotMotionStyle = 'cards' | 'pulse';
export const DEFAULT_SHOT_MOTION_STYLE: ShotMotionStyle = 'pulse';
export const DEFAULT_TRIPLE_ORDER = [0, 1, 2] as const;
export function validTripleOrder(order: unknown): order is readonly TargetSpot[] {
  return Array.isArray(order) && order.length === 3 && DEFAULT_TRIPLE_ORDER.every(spot => order.includes(spot));
}

export type TargetGuideKind = 'standard' | 'triple';

export type TrainingPreferences = {
  hideScores: boolean;
  averageHundredths: boolean;
  animations: boolean;
  haptics: boolean;
  keepAwake: boolean;
  trainingOnLockScreen?: boolean;
  useSystemScale?: boolean;
  showTargetZoom?: boolean;
  showPracticeFocus?: boolean;
  realArrowDiameter?: boolean;
  visionExperiment?: boolean;
  galleryEnabled?: boolean;
  galleryAutoLike?: boolean;
  galleryAutoDelete?: boolean;
  galleryGuideSeen?: boolean;
  aimSpeedPercent?: number;
  lensZoomPercent?: number;
  slowAimOnRing?: boolean;
  shotMotionStyle?: ShotMotionStyle;
  scoreFlight?: boolean;
  celebrationEffects?: boolean;
  rankCategory?: 'male' | 'female';
  tripleAutoAdvance?: boolean;
  tripleOrder?: readonly TargetSpot[];
  seenTargetGuide?: Partial<Record<TargetGuideKind, true>>;
  disabledStatistics?: StatisticFeature[];
  distributionShare?: '10' | '10+9';
  maximumSpread?: boolean;
  colorTrainingBorders?: boolean;
  statisticsView?: { distributionView?: 'mosaic' | 'pie'; hitMapMode?: 'points' | 'density';
    seriesMetric?: string; progressMetric?: string; progressView?: 'history' | 'compare' };
  /** Retained for compatibility with existing preferences and archives. */
  recentPracticeLimit?: number;
  homeActivityPeriod?: 0 | 7 | 30 | 365;
  reportOrder?: ReportBlock[];
  reportComposition?: { png?: ReportComposition; pdf?: ReportComposition };
  displayName?: string;
  shootingBaseMinutes?: number;
  rankAssignments?: RankAssignment[];
  webReleaseSeen?: number;
  onboardingSeen?: boolean;
  themeStyle?: ThemeStyle;
  themeAccent?: string;
  fatigueWarnings?: boolean;
  themeMode?: ThemeMode;
  showAchievementNotices?: boolean;
  showAchievementsDuringInput?: boolean;
};

export const DEFAULT_PREFERENCES: TrainingPreferences = {
  hideScores: false, averageHundredths: false, animations: true, haptics: false, keepAwake: true,
};
const storageKey = 'app.fableshot.training-preferences.v1';

export function valid(value: unknown): value is TrainingPreferences {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return Object.keys(DEFAULT_PREFERENCES).every(key => typeof record[key] === 'boolean') &&
    (record.rankCategory === undefined || record.rankCategory === 'male' || record.rankCategory === 'female') &&
    (record.tripleAutoAdvance === undefined || typeof record.tripleAutoAdvance === 'boolean') &&
    (record.tripleOrder === undefined || validTripleOrder(record.tripleOrder)) &&
    (record.seenTargetGuide === undefined || record.seenTargetGuide !== null && typeof record.seenTargetGuide === 'object' &&
      !Array.isArray(record.seenTargetGuide) && Object.entries(record.seenTargetGuide).every(([key, seen]) =>
        (key === 'standard' || key === 'triple') && seen === true)) &&
    (record.useSystemScale === undefined || typeof record.useSystemScale === 'boolean') &&
    (record.showTargetZoom === undefined || typeof record.showTargetZoom === 'boolean') &&
    (record.showPracticeFocus === undefined || typeof record.showPracticeFocus === 'boolean') &&
    (record.realArrowDiameter === undefined || typeof record.realArrowDiameter === 'boolean') &&
    (record.visionExperiment === undefined || typeof record.visionExperiment === 'boolean') &&
    ['galleryEnabled','galleryAutoLike','galleryAutoDelete','galleryGuideSeen'].every(key => record[key] === undefined || typeof record[key] === 'boolean') &&
    (record.aimSpeedPercent === undefined || typeof record.aimSpeedPercent === 'number' && Number.isInteger(record.aimSpeedPercent) &&
      record.aimSpeedPercent >= AIM_SPEED_SETTING.min && record.aimSpeedPercent <= AIM_SPEED_SETTING.max) &&
    (record.lensZoomPercent === undefined || typeof record.lensZoomPercent === 'number' && Number.isInteger(record.lensZoomPercent) &&
      record.lensZoomPercent >= LENS_ZOOM_SETTING.min && record.lensZoomPercent <= LENS_ZOOM_SETTING.max) &&
    (record.slowAimOnRing === undefined || typeof record.slowAimOnRing === 'boolean') &&
    (record.shotMotionStyle === undefined || record.shotMotionStyle === 'cards' || record.shotMotionStyle === 'pulse') &&
    (record.celebrationEffects === undefined || typeof record.celebrationEffects === 'boolean') &&
    (record.scoreFlight === undefined || typeof record.scoreFlight === 'boolean') &&
    (record.disabledStatistics === undefined || isDisabledStatistics(record.disabledStatistics)) &&
    (record.distributionShare === undefined || record.distributionShare === '10' || record.distributionShare === '10+9') &&
    (record.maximumSpread === undefined || typeof record.maximumSpread === 'boolean') &&
    (record.statisticsView === undefined || record.statisticsView !== null && typeof record.statisticsView === 'object' && !Array.isArray(record.statisticsView)) &&
    (record.colorTrainingBorders === undefined || typeof record.colorTrainingBorders === 'boolean') &&
    (record.recentPracticeLimit === undefined || typeof record.recentPracticeLimit === 'number' &&
      Number.isInteger(record.recentPracticeLimit) && record.recentPracticeLimit >= RECENT_PRACTICE_LIMIT.min &&
      record.recentPracticeLimit <= RECENT_PRACTICE_LIMIT.max) &&
    (record.homeActivityPeriod === undefined || record.homeActivityPeriod === 0 || record.homeActivityPeriod === 7 ||
      record.homeActivityPeriod === 30 || record.homeActivityPeriod === 365) &&
    (record.reportOrder === undefined || isReportOrder(record.reportOrder)) &&
    (record.displayName === undefined || typeof record.displayName === 'string' && record.displayName.length <= 40) &&
    (record.rankAssignments === undefined || isRankAssignments(record.rankAssignments)) &&
    (record.onboardingSeen === undefined || typeof record.onboardingSeen === 'boolean') &&
    (record.showAchievementNotices === undefined || typeof record.showAchievementNotices === 'boolean') &&
    (record.showAchievementsDuringInput === undefined || typeof record.showAchievementsDuringInput === 'boolean') &&
    (record.trainingOnLockScreen === undefined || typeof record.trainingOnLockScreen === 'boolean') &&
    (record.themeStyle === undefined || isThemeStyle(record.themeStyle)) &&
    (record.themeAccent === undefined || isThemeAccent(record.themeAccent)) &&
    (record.fatigueWarnings === undefined || typeof record.fatigueWarnings === 'boolean') &&
    (record.themeMode === undefined || isThemeMode(record.themeMode)) &&
    (record.webReleaseSeen === undefined || typeof record.webReleaseSeen === 'number' && Number.isSafeInteger(record.webReleaseSeen) && record.webReleaseSeen > 0) &&
    (record.shootingBaseMinutes === undefined || typeof record.shootingBaseMinutes === 'number' && Number.isInteger(record.shootingBaseMinutes) &&
      record.shootingBaseMinutes >= 0 && record.shootingBaseMinutes <= 59_999_999);
}

export type AchievementNoticeMode = 'immediate' | 'deferred' | 'off';
type AchievementNoticePreferences = Pick<TrainingPreferences, 'showAchievementNotices' | 'showAchievementsDuringInput'>;

export function achievementNoticeMode(preferences: AchievementNoticePreferences): AchievementNoticeMode {
  if (preferences.showAchievementNotices === false) return 'off';
  return preferences.showAchievementsDuringInput === false ? 'deferred' : 'immediate';
}

export function achievementNoticePatch(mode: AchievementNoticeMode): AchievementNoticePreferences {
  if (mode === 'off') return { showAchievementNotices: false };
  return { showAchievementNotices: true, showAchievementsDuringInput: mode === 'immediate' };
}

export function achievementNoticesVisible(mode: AchievementNoticeMode, page: string): boolean {
  return mode !== 'off' && page !== 'editor' && (page !== 'training' || mode === 'immediate');
}

export function loadPreferences(): TrainingPreferences {
  const raw = appStorage.getItem(storageKey);
  if (raw === null) return { ...DEFAULT_PREFERENCES };
  let decoded: unknown;
  try { decoded = JSON.parse(raw); }
  catch (cause) { throw new Error('Не удалось прочитать настройки тренировки. Исходная запись сохранена.', { cause }); }
  const envelope = decoded as { version?: unknown; preferences?: unknown } | null;
  if (envelope?.version !== 1 || !valid(envelope.preferences)) throw new Error('Неверный формат настроек тренировки.');
  return { ...envelope.preferences };
}

export function savePreferences(value: TrainingPreferences): void | Promise<void> {
  if (!valid(value)) throw new Error('Проверь настройки тренировки.');
  loadPreferences();
  return appStorage.setItem(storageKey, JSON.stringify({ version: 1, preferences: value }));
}

export function formatAverage(value: number | null, hundredths: boolean): string {
  return value === null ? '—' : value.toLocaleString('ru-RU', {
    minimumFractionDigits: hundredths ? 2 : 1, maximumFractionDigits: hundredths ? 2 : 1,
  });
}
