import type { Practice } from './practice.ts';
import { DEFAULT_TRIPLE_ORDER, validLensShaftGuide, validTripleOrder } from './preferences.ts';
import type { LensShaftGuide, TrainingPreferences } from './preferences.ts';
import type { TargetSpot } from './target.ts';

export type PracticeUiSettings = {
  showFocus: boolean;
  hideScores: boolean;
  tripleAutoAdvance: boolean;
  tripleOrder: readonly TargetSpot[];
};

export type PracticeDisplay = { uiSettings?: PracticeUiSettings; lensShaftGuide?: LensShaftGuide };

export const DEFAULT_PRACTICE_UI: PracticeUiSettings = {
  showFocus: true, hideScores: false, tripleAutoAdvance: false, tripleOrder: DEFAULT_TRIPLE_ORDER,
};

export function validPracticeDisplay({ uiSettings, lensShaftGuide }: { uiSettings?: unknown; lensShaftGuide?: unknown }): boolean {
  return (uiSettings === undefined || validPracticeUi(uiSettings)) &&
    (lensShaftGuide === undefined || validLensShaftGuide(lensShaftGuide));
}

function validPracticeUi(value: unknown): value is PracticeUiSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { showFocus, hideScores, tripleAutoAdvance, tripleOrder } = value as Partial<PracticeUiSettings>;
  return typeof showFocus === 'boolean' && typeof hideScores === 'boolean' &&
    typeof tripleAutoAdvance === 'boolean' && validTripleOrder(tripleOrder);
}

export function practiceUiSettings(practice: PracticeDisplay, legacy: Pick<TrainingPreferences, 'hideScores' | 'tripleAutoAdvance' | 'tripleOrder'>,
  legacyShowFocus: boolean): PracticeUiSettings {
  return practice.uiSettings ?? {
    showFocus: legacyShowFocus,
    hideScores: legacy.hideScores,
    tripleAutoAdvance: legacy.tripleAutoAdvance ?? DEFAULT_PRACTICE_UI.tripleAutoAdvance,
    tripleOrder: legacy.tripleOrder ?? DEFAULT_TRIPLE_ORDER,
  };
}

export function samePracticeUi(first: PracticeUiSettings, second: PracticeUiSettings): boolean {
  return first.showFocus === second.showFocus && first.hideScores === second.hideScores &&
    first.tripleAutoAdvance === second.tripleAutoAdvance && first.tripleOrder.every((spot, index) => spot === second.tripleOrder[index]);
}

export function withPracticeDisplay(practice: Practice, display: PracticeDisplay): Practice {
  const { uiSettings: _ui, lensShaftGuide: _guide, ...data } = practice;
  const { uiSettings, lensShaftGuide } = display;
  return { ...data, ...(uiSettings && { uiSettings }), ...(lensShaftGuide && { lensShaftGuide }) };
}
