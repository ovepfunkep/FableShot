import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChoicePicker } from './ChoicePicker.tsx';
import type { ReactNode } from 'react';
import { AIM_SPEED_SETTING, DEFAULT_PREFERENCES, LENS_ZOOM_SETTING, DEFAULT_LENS_SHAFT_GUIDE, LENS_SHAFT_GUIDE_SETTING, lensShaftGuideScale, validLensShaftGuide, achievementNoticeMode, loadPreferences, savePreferences } from './preferences.ts';
import type { AchievementNoticeMode, LensShaftGuide, TrainingPreferences } from './preferences.ts';
import { revealTheme, useWebTheme } from './use-web-theme.ts';
import { resolveThemeAppearance } from './web-theme.ts';
import type { ThemeMode, ThemePreferences } from './web-theme.ts';
import { Capacitor } from '@capacitor/core';
import { setTrainingWindowActive } from './native-training-window.ts';
import { supportsAppScale, useNativeAppScale } from './native-app-scale.ts';
import './training-preferences.css';
import './web-theme.css';

type AppearancePreview = ThemePreferences & { animations?: boolean };
type PreferencesState = { preferences: TrainingPreferences; legacyHideScores: boolean; error: string; readable: boolean; themeMode: ThemeMode; previewAppearance: (patch: AppearancePreview, origin?: HTMLElement) => void; clearAppearancePreview: () => void; setThemeMode: (mode: ThemeMode, origin?: HTMLElement) => void; update: (value: TrainingPreferences) => Promise<boolean>; patch: (value: Partial<TrainingPreferences>) => Promise<boolean> };
const PreferencesContext = createContext<PreferencesState | null>(null);
export const PracticeHideScores = createContext(false);

function initialPreferences() {
  try { return { value: loadPreferences(), error: '' }; }
  catch (cause) { return { value: null, error: cause instanceof Error ? cause.message : 'Не удалось прочитать настройки.' }; }
}

export function TrainingPreferencesProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState(initialPreferences);
  const preferences = state.value ?? DEFAULT_PREFERENCES;
  const writes = useRef(Promise.resolve());
  const [previewMode, setPreviewMode] = useState<ThemeMode>();
  const [appearanceDraft, setAppearanceDraft] = useState<AppearancePreview | undefined>();
  const [initialMode] = useState(() => resolveThemeAppearance('system', window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ?? false));
  const initialModeSaved = useRef(false);
  const themeRequest = useRef(0);
  const persistedMode = preferences.themeMode === 'light' || preferences.themeMode === 'dark' ? preferences.themeMode : initialMode;
  const themeMode = appearanceDraft?.themeMode ?? previewMode ?? persistedMode;
  useWebTheme({ ...preferences, ...appearanceDraft, themeMode });
  useEffect(() => {
    if (initialModeSaved.current || !state.value) return;
    initialModeSaved.current = true;
    if (state.value.themeMode !== 'light' && state.value.themeMode !== 'dark') void write({ themeMode: initialMode });
  }, [state.value, initialMode]);
  const clearAppearancePreview = useCallback(() => setAppearanceDraft(undefined), []);
  const previewAppearance = useCallback((patch: AppearancePreview, origin?: HTMLElement) => {
    revealTheme(() => setAppearanceDraft(previous => ({ ...previous, ...patch })), preferences.animations ? origin : undefined);
  }, [preferences.animations]);
  useNativeAppScale(preferences.useSystemScale === true);
  const motion = appearanceDraft?.animations ?? preferences.animations;
  useLayoutEffect(() => {
    document.documentElement.dataset.motion = motion ? 'on' : 'off';
  }, [motion]);
  function update(value: TrainingPreferences): Promise<boolean> {
    // The score flag exposed to input components is a view of the current practice.
    const keys = Object.keys({ ...preferences, ...value }) as (keyof TrainingPreferences)[];
    const patch = Object.fromEntries(keys.filter(key => key !== 'hideScores' && preferences[key] !== value[key]).map(key => [key, value[key]]));
    return write(patch);
  }
  function write(patch: Partial<TrainingPreferences>) {
    const result = writes.current.then(async () => {
      try {
        const next = { ...loadPreferences(), ...patch };
        await savePreferences(next);
        setState({ value: next, error: '' });
        return true;
      } catch (cause) {
        setState(previous => ({ ...previous, error: cause instanceof Error ? cause.message : 'Не удалось сохранить настройки.' }));
        return false;
      }
    });
    writes.current = result.then(() => {});
    return result;
  }
  function setThemeMode(mode: ThemeMode, origin?: HTMLElement) {
    const request = ++themeRequest.current;
    revealTheme(() => {
      if (request !== themeRequest.current) return;
      setPreviewMode(mode);
      void write({ themeMode: mode }).then(() => {
        if (request === themeRequest.current) setPreviewMode(undefined);
      });
    }, preferences.animations ? origin : undefined);
  }
  return <PreferencesContext.Provider value={{ preferences: { ...preferences, hideScores: false }, legacyHideScores: preferences.hideScores, update, patch: write, themeMode, setThemeMode, previewAppearance, clearAppearancePreview, readable: state.value !== null, error: state.error }}>{children}</PreferencesContext.Provider>;
}

export function useTrainingPreferences(): PreferencesState {
  const value = useContext(PreferencesContext);
  const hideScores = useContext(PracticeHideScores);
  if (!value) throw new Error('TrainingPreferencesProvider is required');
  return hideScores ? { ...value, preferences: { ...value.preferences, hideScores } } : value;
}

const switches = [
  { key: 'fatigueWarnings', title: 'Признаки утомления', tag: 'setting-fatigue-warnings', hint: 'Сравнивает разброс попаданий после закрытия серии. Для полных шестёрок нужны минимум 3 базовые и 3 недавние серии в одинаковых условиях, с координатами хотя бы 80% стрел в каждой. Падение очков или смещение всей группы само по себе подсказку не вызывает.' },
  { key: 'colorTrainingBorders', title: 'Цветные обводки тренировок', tag: 'setting-color-training-borders',
    hint: 'Цвета обводки отражают доли попаданий по зонам.' },
  { key: 'maximumSpread', title: 'Максимальный разброс', tag: 'setting-maximum-spread',
    hint: 'Показывает расстояние между двумя самыми далёкими попаданиями. При выключении отображается разброс RMS — среднеквадратичное расстояние от попаданий до центра группы.' },
  { key: 'realArrowDiameter', title: 'Реальный диаметр стрел', tag: 'setting-real-arrow-diameter', subtitle: 'Если указан диаметр стрелы в снаряжении',
    hint: 'Показывает отметку в масштабе мишени и приближения. Для выбора стрелы используйте нижнюю панель попаданий.' },
  { key: 'visionExperiment', title: 'Камера мишени', tag: 'setting-vision',
    hint: 'Открывает проверку попаданий для пустой серии индивидуальной тренировки на обычной мишени 40 см. Запись происходит после подтверждения.' },
  { key: 'averageHundredths', title: 'Средний до сотых', tag: 'setting-average-hundredths', hint: 'Показывает средний балл с двумя знаками после запятой в тренировке, списках серий и статистике.' },
  { key: 'slowAimOnRing', title: 'Замедлять лупу у линии', tag: 'setting-slow-aim-on-ring',
    hint: 'После 0,5 секунды касания линии наведение замедляется вдвое. Обычная скорость возвращается через секунду после выхода с линии.' },
  { key: 'animations', title: 'Анимации', tag: 'setting-animations', hint: 'Плавные изменения цифр и подсветка активной стрелы. Системная настройка уменьшения движения также учитывается.' },
  { key: 'scoreFlight', title: 'Подсветка кольца', tag: 'setting-score-flight', hint: 'После попадания коротко подсвечивается зачтённое кольцо мишени. Очки сразу появляются в серии.' },
  { key: 'celebrationEffects', title: 'Праздничные эффекты', tag: 'setting-celebration-effects',
    hint: 'Движение при чистой серии и важных результатах. Сами результаты, записи и обычные переходы доступны в любом положении переключателя.' },
  { key: 'haptics', title: 'Вибрация', tag: 'setting-haptics', hint: 'Короткий отклик после записи выстрела и по окончании таймера. Доступность зависит от устройства.' },
  { key: 'keepAwake', title: 'Не гасить экран', tag: 'setting-keep-awake', hint: 'Поддерживает экран включённым во время активной тренировки. Энергосбережение и ручная блокировка управляются телефоном.' },
  { key: 'trainingOnLockScreen', title: 'Тренировка на экране блокировки', tag: 'setting-training-lock-screen', hint: 'После ручной блокировки можно вернуться к активной тренировке без отпечатка. Остальные приложения остаются защищены блокировкой телефона. Работает только в Android-приложении.' },
  { key: 'showTargetZoom', title: 'Отображать панель приближения', tag: 'setting-show-target-zoom', hint: 'Управляет плавающей панелью на экране тренировки. Приближение жестами остаётся доступным.' },
  { key: 'useSystemScale', title: 'Системный масштаб', tag: 'setting-system-scale', hint: 'Учитывает размер текста и интерфейса Android. При большом масштабе на экране помещается меньше данных.' },
] as const;

type PreferenceKey = (typeof switches)[number]['key'];
type LensPreferences = Pick<TrainingPreferences, 'aimSpeedPercent' | 'lensZoomPercent' | 'slowAimOnRing'>;
type DraftControls = { value: TrainingPreferences; onChange: (patch: Partial<TrainingPreferences>) => void };

export const settingsPreferenceKeys = {
  appearance: ['useSystemScale', 'colorTrainingBorders'],
  aim: ['slowAimOnRing'],
  motion: ['animations', 'scoreFlight', 'celebrationEffects', 'haptics'],
  notices: ['fatigueWarnings'],
  statistics: ['averageHundredths', 'maximumSpread'],
  behavior: ['keepAwake', 'trainingOnLockScreen'],
} as const satisfies Record<string, readonly PreferenceKey[]>;

const achievementNoticeOptions = [
  { value: 'immediate', label: 'Сразу' },
  { value: 'deferred', label: 'После выхода из ввода' },
  { value: 'off', label: 'Выключены' },
] as const satisfies readonly { value: AchievementNoticeMode; label: string }[];

export function AchievementNoticePreference({ onChange, value, disabled }: {
  onChange: (mode: AchievementNoticeMode) => void; value?: AchievementNoticeMode; disabled?: boolean;
}) {
  const { preferences, readable, error } = useTrainingPreferences();
  return <div className="settings-notice-choice">
    <span className="preference-title">Уведомления о достижениях</span>
    <ChoicePicker label="Уведомления о достижениях" testId="setting-achievement-notices"
      value={value ?? achievementNoticeMode(preferences)} options={achievementNoticeOptions} disabled={disabled ?? (!readable || !!error)}
      onChange={value => {
        const option = achievementNoticeOptions.find(option => option.value === value);
        if (option) onChange(option.value);
      }} />
  </div>;
}

export function PracticeSwitch({ title, checked, onChange, testId, disabled }: {
  title: string; checked: boolean; onChange: (value: boolean) => void; testId?: string; disabled?: boolean;
}) {
  return <div className="preference-row">
    <span className="preference-title">{title}</span>
    <button type="button" className="preference-switch" role="switch" aria-label={title} aria-checked={checked}
      data-testid={testId} disabled={disabled} onClick={() => onChange(!checked)}><span /></button>
  </div>;
}

export function LensShaftGuideControls({ initial, onApply }: {
  initial?: LensShaftGuide; onApply: (guide: LensShaftGuide) => void;
}) {
  const [guide, setGuide] = useState(() => initial ?? DEFAULT_LENS_SHAFT_GUIDE);
  const latest = useRef(guide);
  const [actualText, setActualText] = useState(String(guide.actualDistanceMeters));
  const [simulatedText, setSimulatedText] = useState(String(guide.simulatedDistanceMeters));
  const [manualText, setManualText] = useState(String(guide.manualPercent));
  const id = useId();
  const number = (text: string) => text.trim() ? Number(text.trim().replace(',', '.')) : NaN;
  const distanceDraft = { actualDistanceMeters: number(actualText), simulatedDistanceMeters: number(simulatedText) };
  const distanceValid = validLensShaftGuide({ ...guide, ...distanceDraft });
  const manualValid = validLensShaftGuide({ ...guide, manualPercent: number(manualText) });
  const scale = lensShaftGuideScale(guide);

  function save(changes: Partial<LensShaftGuide>) {
    const next = { ...latest.current, ...changes };
    if (!validLensShaftGuide(next)) return;
    latest.current = next;
    setGuide(next);
  }
  function changeDistance(actual: string, simulated: string) {
    setActualText(actual);
    setSimulatedText(simulated);
    save({ actualDistanceMeters: number(actual), simulatedDistanceMeters: number(simulated) });
  }
  function changeManual(value: string) {
    setManualText(value);
    save({ manualPercent: number(value) });
  }

  return <section className="lens-shaft-guide" aria-label="Контур для уменьшенной мишени">
    <PracticeSwitch title="Контур для уменьшенной мишени" checked={guide.enabled}
      testId="setting-lens-shaft-guide" onChange={enabled => save({ enabled })} />
    <small>Пунктирный контур в лупе помогает отмечать попадания. Очки считаются по реальному диаметру стрелы.</small>
    {guide.enabled && <>
      <div className="lens-guide-modes" role="group" aria-label="Способ настройки контура">
        <button type="button" aria-pressed={guide.mode === 'distance'}
          onClick={() => save({ mode: 'distance' })}>По дистанции</button>
        <button type="button" aria-pressed={guide.mode === 'manual'}
          onClick={() => save({ mode: 'manual' })}>Вручную</button>
      </div>
      {guide.mode === 'distance' ? <>
        <div className="lens-guide-fields">
          <label htmlFor={`${id}-actual`}>Реальная дистанция, м
            <input id={`${id}-actual`} data-testid="lens-guide-actual" type="text" inputMode="decimal" value={actualText}
              aria-invalid={!distanceValid} onChange={event => changeDistance(event.currentTarget.value, simulatedText)} />
          </label>
          <label htmlFor={`${id}-simulated`}>Имитируемая, м
            <input id={`${id}-simulated`} data-testid="lens-guide-simulated" type="text" inputMode="decimal" value={simulatedText}
              aria-invalid={!distanceValid} onChange={event => changeDistance(actualText, event.currentTarget.value)} />
          </label>
        </div>
        <small>Для мишени, уменьшенной пропорционально дистанции. Если печать отличается от расчёта, настрой вручную.</small>
        {!distanceValid && <small role="alert">Укажи положительные дистанции с отношением от 1 до 5. Пока действует последнее корректное значение.</small>}
      </> : <>
        <div className="preference-row">
          <label className="preference-title" htmlFor={`${id}-percent`}>Размер контура, %</label>
          <input id={`${id}-percent`} data-testid="lens-guide-percent" className="lens-guide-percent" type="text" inputMode="numeric"
            value={manualText} aria-invalid={!manualValid} onChange={event => changeManual(event.currentTarget.value)} />
        </div>
        <input aria-label="Масштаб контура" data-testid="lens-guide-slider" type="range"
          min={LENS_SHAFT_GUIDE_SETTING.min} max={LENS_SHAFT_GUIDE_SETTING.max} step="1"
          value={guide.manualPercent} onChange={event => changeManual(event.currentTarget.value)} />
        {!manualValid && <small role="alert">Допустимый размер — от 100 до 500%. Пока действует последнее корректное значение.</small>}
        <small>Подгони внешний контур под размер стрелы относительно колец на бумаге.</small>
      </>}
      <svg className="lens-guide-preview" viewBox="0 0 264 112" role="img" aria-label="Предпросмотр обычного и дополнительного контуров">
        <rect width="264" height="112" fill="#e44c43" />
        <circle cx="54" cy="56" r="100" fill="#f4ce44" stroke="#242a2c" />
        <circle cx="54" cy="56" r="50" fill="#f4ce44" stroke="#242a2c" />
        {scale > 1 && <g fill="none" strokeDasharray="4 3">
          <circle cx="112" cy="56" r={7.5 * scale} stroke="#152016" strokeWidth="3" />
          <circle cx="112" cy="56" r={7.5 * scale} stroke="#fff" strokeWidth="1.3" />
        </g>}
        <circle cx="112" cy="56" r="7.5" fill="none" stroke="#152016" strokeWidth="3" />
        <circle cx="112" cy="56" r="7.5" fill="none" stroke="#fff" strokeWidth="1.3" />
      </svg>
      <div className="preference-row"><small>Пример: мишень 40 см, стрела 6 мм</small>
        <output data-testid="lens-guide-scale">{(scale * 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 })}%</output></div>
    </>}
    <button type="button" className="primary" data-testid="lens-guide-apply"
      disabled={guide.enabled && !(guide.mode === 'distance' ? distanceValid : manualValid)}
      onClick={() => onApply(guide)}>Готово</button>
  </section>;
}

export function LensControls({ controls, preview, draft }: {
  controls?: ReactNode; preview?: ReactNode; draft?: { value: LensPreferences; onChange: (patch: LensPreferences) => void };
}) {
  const stored = useTrainingPreferences();
  const preferences = draft?.value ?? stored.preferences;
  const change = draft?.onChange ?? ((patch: LensPreferences) => stored.update({ ...stored.preferences, ...patch }));
  const value = preferences.aimSpeedPercent ?? AIM_SPEED_SETTING.default;
  const zoom = preferences.lensZoomPercent ?? LENS_ZOOM_SETTING.default;
  const id = useId();
  return <div className="aim-speed-control">
    <div className="preference-row"><label className="preference-title" htmlFor={`${id}-speed`}>Скорость наведения в лупе</label>
      <output htmlFor={`${id}-speed`}>{value}%</output></div>
    <input id={`${id}-speed`} data-testid="setting-aim-speed" type="range" min={AIM_SPEED_SETTING.min} max={AIM_SPEED_SETTING.max} step="5"
      value={value} disabled={!draft && !stored.readable} onChange={event => change({ aimSpeedPercent: Number(event.currentTarget.value) })} />
    <div className="preference-row"><label className="preference-title" htmlFor={`${id}-zoom`}>Увеличение лупы</label>
      <output htmlFor={`${id}-zoom`}>{(zoom / 100).toLocaleString('ru-RU')}×</output></div>
    <input id={`${id}-zoom`} data-testid="setting-lens-zoom" type="range" min={LENS_ZOOM_SETTING.min} max={LENS_ZOOM_SETTING.max} step="25"
      value={zoom} disabled={!draft && !stored.readable} onChange={event => change({ lensZoomPercent: Number(event.currentTarget.value) })} />
    {controls}
    {preview}
    <details><summary>Как перемещать мишень</summary><p>Коснись мишени дважды и на втором касании веди палец. Отпусти — перемещение закончится. Двумя пальцами можно менять масштаб.</p></details>
    {!draft && stored.error && <p className="preferences-error" role="alert">{stored.error}</p>}
  </div>;
}

export function TrainingPreferenceControls({ keys, onEnableHundredths, draft }: {
  keys?: readonly PreferenceKey[]; onEnableHundredths?: () => void; draft?: DraftControls;
} = {}) {
  const stored = useTrainingPreferences();
  const preferences = draft?.value ?? stored.preferences;
  const error = draft ? '' : stored.error;
  const [help, setHelp] = useState<(typeof switches)[number] | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { if (help) dialog.current?.showModal(); }, [help]);
  return <section className="training-preferences" aria-label="Параметры отображения">
    {switches.filter(item => (!keys || keys.includes(item.key)) &&
      (item.key !== 'trainingOnLockScreen' || Capacitor.getPlatform() === 'android') &&
      (item.key !== 'useSystemScale' || (keys?.includes(item.key) && supportsAppScale())) &&
      (!['realArrowDiameter', 'maximumSpread', 'colorTrainingBorders', 'visionExperiment'].includes(item.key) || keys?.includes(item.key))).map(item => {
      const checked = preferences[item.key] ?? !['useSystemScale', 'realArrowDiameter', 'maximumSpread', 'visionExperiment'].includes(item.key);
      return <div key={item.key} className="preference-row preference-row--with-help">
        <span className="preference-title">{item.title}
          {'subtitle' in item && <small className="preference-subtitle">{item.subtitle}</small>}
        </span>
        <button type="button" className="preference-help" aria-label={`О настройке «${item.title}»`} onClick={() => setHelp(item)}><span className="design-help-glyph" aria-hidden="true">?</span></button>
        <button type="button" role="switch" className="preference-switch" aria-label={item.title} aria-checked={checked}
          data-testid={item.tag} disabled={!!error || (!preferences.animations && (item.key === 'scoreFlight' || item.key === 'celebrationEffects'))} onClick={async () => {
            if (draft) { draft.onChange({ [item.key]: !checked }); return; }
            if (await stored.update({ ...preferences, [item.key]: !checked }) && item.key === 'averageHundredths' && !checked) onEnableHundredths?.();
          }}><span /></button>
      </div>;
    })}
    {error && <p className="preferences-error" role="alert">{error}</p>}
    {help && <dialog ref={dialog} className="preferences-help-dialog" aria-label={help.title}
      onCancel={event => { event.preventDefault(); setHelp(null); }} onClick={event => { if (event.target === event.currentTarget) setHelp(null); }}>
      <h2>{help.title}</h2><p>{help.hint}</p>
    </dialog>}
  </section>;
}

export function useKeepScreenOn(active: boolean) {
  const { preferences } = useTrainingPreferences();
  const [nativeError, setNativeError] = useState('');
  useEffect(() => {
    let current = true;
    setNativeError('');
    void setTrainingWindowActive(active && preferences.trainingOnLockScreen !== false).catch(cause => {
      if (current) setNativeError(cause instanceof Error ? cause.message : 'Не удалось настроить тренировку на экране блокировки.');
    });
    return () => {
      current = false;
      void setTrainingWindowActive(false).catch(cause => console.warn('FableShot: не удалось закрыть тренировку поверх блокировки.', cause));
    };
  }, [active, preferences.trainingOnLockScreen]);
  useEffect(() => {
    if (!active || !preferences.keepAwake || !navigator.wakeLock) return;
    let stopped = false;
    let lock: WakeLockSentinel | null = null;
    let pending = false;
    async function request() {
      if (stopped || pending || lock || document.visibilityState !== 'visible') return;
      pending = true;
      try {
        const acquired = await navigator.wakeLock.request('screen');
        if (stopped) await acquired.release();
        else { lock = acquired; acquired.addEventListener('release', () => { if (lock === acquired) lock = null; }, { once: true }); }
      } catch (cause) {
        console.warn('FableShot: телефон не разрешил поддерживать экран включённым.', cause);
      } finally { pending = false; }
    }
    void request();
    document.addEventListener('visibilitychange', request);
    return () => { stopped = true; document.removeEventListener('visibilitychange', request); void lock?.release(); };
  }, [active, preferences.keepAwake]);
  return nativeError;
}
