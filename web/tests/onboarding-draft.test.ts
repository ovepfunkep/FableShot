import assert from 'node:assert/strict';
import test from 'node:test';
import { createOnboardingDraft, onboardingPreferencePatch, resetOnboardingStep } from '../src/onboarding-draft.ts';
import { DEFAULT_PREFERENCES } from '../src/preferences.ts';
import { ACCENT_PRESETS } from '../src/web-theme.ts';

test('wizard reads defaults and legacy values without materializing fallback settings', () => {
  const saved = { ...DEFAULT_PREFERENCES, themeStyle: 'pop', showAchievementsDuringInput: false,
    scoreFlight: false, aimSpeedPercent: 95 } as const;
  const draft = createOnboardingDraft(saved, 'dark');
  assert.equal(draft.themeAccent, ACCENT_PRESETS[4].hex);
  assert.equal(draft.noticeMode, 'deferred');
  assert.equal(draft.aimSpeedPercent, 95);
  assert.equal(draft.lensZoomPercent, 375);
  assert.equal(draft.slowAimOnRing, true);
  assert.equal(draft.scoreFlight, false);
  assert.equal(draft.celebrationEffects, true);
  assert.equal(draft.useSystemScale, false);
  assert.deepEqual(onboardingPreferencePatch(draft, draft, saved), {});
});

test('skipping one step restores its snapshot and keeps other edits', () => {
  const initial = createOnboardingDraft(DEFAULT_PREFERENCES, 'light');
  const changed = { ...initial, aimSpeedPercent: 100, slowAimOnRing: false, animations: false, scoreFlight: false };
  const draft = resetOnboardingStep(changed, initial, 1);
  assert.equal(draft.aimSpeedPercent, initial.aimSpeedPercent);
  assert.equal(draft.slowAimOnRing, true);
  assert.deepEqual(onboardingPreferencePatch(initial, draft, DEFAULT_PREFERENCES), { animations: false, scoreFlight: false });
  assert.deepEqual(onboardingPreferencePatch(initial, resetOnboardingStep(draft, initial, 2), DEFAULT_PREFERENCES), {});
});

test('notice mode changes preserve the Settings 2.0 flag mapping and deferred semantics', () => {
  const initial = createOnboardingDraft(DEFAULT_PREFERENCES, 'dark');
  const patch = (noticeMode: typeof initial.noticeMode) => onboardingPreferencePatch(initial, { ...initial, noticeMode }, DEFAULT_PREFERENCES);
  assert.deepEqual(patch('immediate'), {});
  assert.deepEqual(patch('deferred'), { showAchievementNotices: true, showAchievementsDuringInput: false });
  assert.deepEqual(patch('off'), { showAchievementNotices: false });
  const saved = { ...DEFAULT_PREFERENCES, showAchievementNotices: false, showAchievementsDuringInput: false };
  const off = createOnboardingDraft(saved, 'dark');
  assert.deepEqual(onboardingPreferencePatch(off, { ...off, noticeMode: 'immediate' }, saved), {
    showAchievementNotices: true, showAchievementsDuringInput: true,
  });
});

test('save applies edited fields only and can clear an explicitly deselected rank category', () => {
  const saved = { ...DEFAULT_PREFERENCES, rankCategory: 'female' } as const;
  const initial = createOnboardingDraft(saved, 'light');
  const concurrent = { ...saved, displayName: 'Лучник', keepAwake: false, aimSpeedPercent: 55, futurePreference: 'value' };
  const patch = onboardingPreferencePatch(initial, { ...initial, haptics: true, rankCategory: undefined }, concurrent);
  assert.deepEqual(patch, { haptics: true, rankCategory: undefined });
  assert.deepEqual({ ...concurrent, ...patch }, { ...concurrent, haptics: true, rankCategory: undefined });
});

test('save rejects invalid range, color and notice values before writing', () => {
  const initial = createOnboardingDraft(DEFAULT_PREFERENCES, 'dark');
  for (const changes of [{ aimSpeedPercent: 17 }, { lensZoomPercent: 601 },
    { themeAccent: '#ab' }, { noticeMode: 'after-series' as typeof initial.noticeMode }]) {
    assert.equal(onboardingPreferencePatch(initial, { ...initial, ...changes }, DEFAULT_PREFERENCES), null);
  }
});

test('skipping the statistics step restores the original graphs and order only', () => {
  const initial = createOnboardingDraft(DEFAULT_PREFERENCES, 'dark');
  const draft = { ...initial, disabledStatistics: ['norms' as const], reportOrder: ['series' as const], fatigueWarnings: false };
  const skipped = resetOnboardingStep(draft, initial, 4);
  assert.deepEqual(onboardingPreferencePatch(initial, skipped, DEFAULT_PREFERENCES), { fatigueWarnings: false });
});
