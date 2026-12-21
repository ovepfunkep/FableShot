import { achievementNoticeMode, achievementNoticePatch, AIM_SPEED_SETTING, LENS_ZOOM_SETTING, valid } from './preferences.ts';
import type { AchievementNoticeMode, TrainingPreferences } from './preferences.ts';
import { resolveThemeAccent } from './web-theme.ts';
import type { ThemeMode } from './web-theme.ts';

export const onboardingSteps = [
  { title: 'Внешний вид', keys: ['themeMode', 'themeAccent', 'useSystemScale', 'colorTrainingBorders'] },
  { title: 'Ввод попаданий', keys: ['aimSpeedPercent', 'lensZoomPercent', 'slowAimOnRing'] },
  { title: 'Анимации и отклик', keys: ['animations', 'scoreFlight', 'celebrationEffects', 'haptics'] },
  { title: 'Уведомления и подсказки', keys: ['noticeMode', 'fatigueWarnings'] },
  { title: 'Статистика', keys: ['averageHundredths', 'maximumSpread', 'rankCategory', 'disabledStatistics', 'reportOrder'] },
  { title: 'Готовность устройства', keys: ['keepAwake', 'trainingOnLockScreen'] },
] as const;

type DraftKey = (typeof onboardingSteps)[number]['keys'][number];
export type OnboardingDraft = Required<Pick<TrainingPreferences, Exclude<DraftKey, 'noticeMode' | 'rankCategory' | 'disabledStatistics' | 'reportOrder'>>> &
  Pick<TrainingPreferences, 'rankCategory' | 'disabledStatistics' | 'reportOrder'> & { noticeMode: AchievementNoticeMode };

export function createOnboardingDraft(preferences: TrainingPreferences, themeMode: ThemeMode): OnboardingDraft {
  return {
    themeMode, themeAccent: resolveThemeAccent(preferences), useSystemScale: preferences.useSystemScale === true,
    colorTrainingBorders: preferences.colorTrainingBorders !== false,
    aimSpeedPercent: preferences.aimSpeedPercent ?? AIM_SPEED_SETTING.default,
    lensZoomPercent: preferences.lensZoomPercent ?? LENS_ZOOM_SETTING.default,
    slowAimOnRing: preferences.slowAimOnRing !== false,
    animations: preferences.animations, scoreFlight: preferences.scoreFlight !== false,
    celebrationEffects: preferences.celebrationEffects !== false, haptics: preferences.haptics,
    noticeMode: achievementNoticeMode(preferences), fatigueWarnings: preferences.fatigueWarnings !== false,
    averageHundredths: preferences.averageHundredths, maximumSpread: preferences.maximumSpread === true,
    disabledStatistics: preferences.disabledStatistics, reportOrder: preferences.reportOrder,
    rankCategory: preferences.rankCategory, keepAwake: preferences.keepAwake,
    trainingOnLockScreen: preferences.trainingOnLockScreen !== false,
  };
}

export function resetOnboardingStep(draft: OnboardingDraft, initial: OnboardingDraft, step: number): OnboardingDraft {
  return { ...draft, ...Object.fromEntries(onboardingSteps[step].keys.map(key => [key, initial[key]])) };
}

export function onboardingPreferencePatch(initial: OnboardingDraft, draft: OnboardingDraft,
  current: TrainingPreferences): Partial<TrainingPreferences> | null {
  const patch: Partial<TrainingPreferences> = {};
  for (const step of onboardingSteps) {
    for (const key of step.keys) {
      if (initial[key] === draft[key]) continue;
      if (key === 'noticeMode') {
        if (draft.noticeMode !== 'immediate' && draft.noticeMode !== 'deferred' && draft.noticeMode !== 'off') return null;
        Object.assign(patch, achievementNoticePatch(draft.noticeMode));
      } else {
        Object.assign(patch, { [key]: draft[key] });
      }
    }
  }
  return valid({ ...current, ...patch }) ? patch : null;
}
