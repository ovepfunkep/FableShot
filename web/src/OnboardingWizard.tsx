import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { RefObject } from 'react';
import { Capacitor } from '@capacitor/core';
import { ChoicePicker } from './ChoicePicker.tsx';
import { demoMode } from './demo-mode.ts';
import { autoBackupEnabled, driveBackupAvailable, driveBackupState, setAutoBackup, subscribeDriveBackup } from './drive-backup.ts';
import { AppearancePreview, MotionPreview, NoticesPreview, StatisticsPreview } from './OnboardingPreviews.tsx';
import { createOnboardingDraft, onboardingPreferencePatch, onboardingSteps, resetOnboardingStep } from './onboarding-draft.ts';
import type { TrainingPreferences } from './preferences.ts';
import { releasePush, releasePushSupported } from './release-push.ts';
import type { ReleasePushStatus } from './release-push.ts';
import { RANK_CATEGORIES } from './sport-ranks.ts';
import { LensTestTarget } from './TargetBoard.tsx';
import { Icon } from './TrainingChrome.tsx';
import { AchievementNoticePreference, LensControls, PracticeSwitch, settingsPreferenceKeys, TrainingPreferenceControls,
  useTrainingPreferences } from './TrainingPreferences.tsx';
import { WebThemeSettings } from './WebThemeSettings.tsx';
import './onboarding-wizard.css';

import { BottomSheet } from './BottomSheet.tsx';
import { StatisticsSettings } from './StatisticsSettings.tsx';
import { GoogleAccountButton } from './GoogleAccountButton.tsx';

const lastStep = onboardingSteps.length - 1;
const stepHints = [
  'Выбери тему и цвет акцента.',
  'Подбери удобную лупу и проверь управление на тестовой мишени.',
  'Посмотри, как приложение реагирует на попадания. Оставь только нужные эффекты.',
  'Выбери, когда показывать достижения и подсказки.',
  'Выбери, как отображать результаты и кучность попаданий.',
  'Настрой поведение устройства перед тренировкой.',
];
const rankOptions = [{ value: '', label: 'Выбрать позже' },
  ...Object.entries(RANK_CATEGORIES).map(([value, label]) => ({ value, label }))];

export function OnboardingWizard({ standalone, onBack, onDone, onSaved, backHandler }: {
  standalone: boolean;
  onBack: () => void;
  onDone: () => void;
  onSaved: (patch: Partial<TrainingPreferences>) => void;
  backHandler: RefObject<(() => void) | null>;
}) {
  const { preferences, themeMode, previewAppearance, clearAppearancePreview, patch, readable, error } = useTrainingPreferences();
  const [initial] = useState(() => createOnboardingDraft(preferences, themeMode));
  const [draft, setDraft] = useState(initial);
  const [graphsOpen, setGraphsOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const [saveError, setSaveError] = useState('');
  const [stepSkipped, setStepSkipped] = useState(false);
  const [deviceApplied, setDeviceApplied] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [backupInitial, setBackupInitial] = useState(autoBackupEnabled);
  const [backupChoice, setBackupChoice] = useState<boolean>();
  const drive = useSyncExternalStore(subscribeDriveBackup, driveBackupState);
  const [pushStatus, setPushStatus] = useState<ReleasePushStatus>();
  const [pushChoice, setPushChoice] = useState<boolean>();
  const [pushError, setPushError] = useState(false);
  const [pushRetry, retryPush] = useState(0);
  const canCheckPush = !demoMode && releasePushSupported();
  const nativeTraining = Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('TrainingWindow');

  useEffect(() => {
    if (!canCheckPush) return;
    let active = true;
    setPushError(false);
    void releasePush.getStatus({ readOnly: true }).then(status => {
      if (active) setPushStatus(status);
    }).catch(() => { if (active) setPushError(true); });
    return () => { active = false; };
  }, [canCheckPush, pushRetry]);
  // Preview the palette and motion without committing the wizard draft.
  useLayoutEffect(() => {
    previewAppearance({ themeMode: draft.themeMode, themeAccent: draft.themeAccent, animations: draft.animations });
  }, [draft.themeMode, draft.themeAccent, draft.animations, previewAppearance]);
  useLayoutEffect(() => clearAppearancePreview, [clearAppearancePreview]);
  useLayoutEffect(() => {
    content.current?.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [step]);

  function move(next: number) {
    setStep(next);
    setStepSkipped(false);
  }
  function back() {
    if (inFlight.current) return;
    if (graphsOpen) setGraphsOpen(false);
    else if (step === 0) onBack();
    else move(step - 1);
  }
  useLayoutEffect(() => {
    backHandler.current = back;
    return () => { backHandler.current = null; };
  });

  const controls = {
    value: { ...preferences, ...draft },
    onChange: (value: Partial<TrainingPreferences>) => {
      setStepSkipped(false);
      setDraft(previous => ({ ...previous, ...value }));
    },
  };
  const localPatch = onboardingPreferencePatch(initial, draft, preferences);
  const editPush = pushChoice !== undefined && pushStatus?.available && pushChoice !== pushStatus.enabled;
  const editBackup = backupChoice !== undefined && driveBackupAvailable && backupChoice !== backupInitial;

  useEffect(() => {
    if (!canCheckPush) return;
    const refresh = () => { if (!document.hidden) retryPush(value => value + 1); };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [canCheckPush]);

  function skipStep() {
    setDraft(previous => resetOnboardingStep(previous, initial, step));
    if (step === lastStep) {
      setPushChoice(undefined);
      setBackupChoice(undefined);
      setStepSkipped(true);
    } else move(step + 1);
  }

  async function save(skip = false) {
    if (inFlight.current || !readable) return;
    const changes = skip ? {} : localPatch;
    if (!changes) {
      setSaveError('Проверь значения в мастере.');
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setSaveError('');
    let savingSection = 'настройки приложения';
    try {
      if (!skip && editPush) {
        savingSection = 'уведомления об обновлениях';
        const status = await releasePush.getStatus({ readOnly: true });
        if (!status.available) throw new Error();
        const result = status.enabled === pushChoice ? status : await releasePush.setEnabled({ enabled: pushChoice });
        if (result.enabled !== pushChoice) throw new Error();
        setPushStatus(result);
        setPushChoice(undefined);
        if (result !== status) setDeviceApplied(true);
        if (result.enabled && !result.allowed) {
          setSaveError('Android пока не разрешил уведомления. Можно сохранить остальные настройки или открыть разрешения в настройках.');
          return;
        }
      }
      if (!skip && editBackup) {
        savingSection = 'настройку автобэкапа';
        if (backupChoice !== autoBackupEnabled()) {
          setAutoBackup(backupChoice);
          setDeviceApplied(true);
        }
        setBackupInitial(backupChoice);
        setBackupChoice(undefined);
      }
      savingSection = 'настройки приложения';
      const saved = { ...changes, ...(standalone ? {} : { onboardingSeen: true }) };
      if (Object.keys(saved).length && !await patch(saved)) return;
      onSaved(changes);
      onDone();
    } catch {
      setSaveError(`Не удалось сохранить ${savingSection}. Попробуй ещё раз.`);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  let stepContent;
  switch (step) {
    case 0:
      stepContent = <>
        <AppearancePreview borders={draft.colorTrainingBorders} />
        <WebThemeSettings value={draft} mode={draft.themeMode} disabled={saving}
          onModeChange={mode => controls.onChange({ themeMode: mode })}
          onChange={controls.onChange} />
        <TrainingPreferenceControls keys={settingsPreferenceKeys.appearance} draft={controls} />
      </>;
      break;
    case 1:
      stepContent = <LensControls draft={{ value: draft, onChange: controls.onChange }}
        controls={<TrainingPreferenceControls keys={settingsPreferenceKeys.aim} draft={controls} />}
        preview={<LensTestTarget aimPreferences={draft} />} />;
      break;
    case 2: {
      const flight = draft.animations && draft.scoreFlight;
      const celebration = draft.animations && draft.celebrationEffects;
      stepContent = <>
        <TrainingPreferenceControls keys={settingsPreferenceKeys.motion} draft={controls} />
        <MotionPreview key={`${flight}:${celebration}`} flight={flight} celebration={celebration} haptics={draft.haptics}
          canVibrate={nativeTraining || typeof navigator.vibrate === 'function'} />
      </>;
      break;
    }
    case 3:
      stepContent = <>
        <AchievementNoticePreference value={draft.noticeMode} disabled={saving}
          onChange={noticeMode => setDraft(previous => ({ ...previous, noticeMode }))} />
        <TrainingPreferenceControls keys={settingsPreferenceKeys.notices} draft={controls} />
        <NoticesPreview mode={draft.noticeMode} fatigue={draft.fatigueWarnings} />
      </>;
      break;
    case 4:
      stepContent = <>
        <StatisticsPreview hundredths={draft.averageHundredths} maximum={draft.maximumSpread} />
        <TrainingPreferenceControls keys={settingsPreferenceKeys.statistics} draft={controls} />
        <div className="preference-row onboard-rank-choice">
          <span className="preference-title">Категория нормативов</span>
          <ChoicePicker label="Категория нормативов" value={draft.rankCategory ?? ''} options={rankOptions} disabled={saving}
            onChange={value => controls.onChange({ rankCategory: value === 'male' || value === 'female' ? value : undefined })} />
        </div>
        <button type="button" className="web-onboard-link" aria-haspopup="dialog" onClick={() => setGraphsOpen(true)}>Графики и порядок блоков</button>
      </>;
      break;
    default:
      stepContent = <>
        <section className="onboard-preview onboard-device-state" aria-label="Пример поведения экрана" data-awake={draft.keepAwake}>
          <strong>Экран во время тренировки</strong>
          <small>{draft.keepAwake ? 'Остаётся включённым' : 'Гаснет по системному таймеру'}</small>
        </section>
        <TrainingPreferenceControls keys={nativeTraining ? settingsPreferenceKeys.behavior : ['keepAwake']} draft={controls} />
        {pushStatus?.available && <section className="onboard-preview" aria-label="Обновления FableShot">
          <PracticeSwitch title="Уведомления об обновлениях" checked={pushChoice ?? pushStatus.enabled}
            onChange={enabled => { setStepSkipped(false); setPushChoice(enabled); }} />
          {pushStatus.enabled && !pushStatus.allowed && <button type="button" className="web-onboard-link"
            onClick={() => void releasePush.openSystemSettings().catch(() => setPushError(true))}>Разрешение Android</button>}
        </section>}
        {pushError && <div role="status">Не удалось проверить уведомления.
          <button type="button" className="web-onboard-link" onClick={() => retryPush(count => count + 1)}>Проверить ещё раз</button>
        </div>}
        {driveBackupAvailable && <section className="onboard-preview" aria-label="Резервная копия">
          <PracticeSwitch title="Автобэкап на Google Диск" checked={backupChoice ?? backupInitial}
            onChange={enabled => { setStepSkipped(false); setBackupChoice(enabled); }} />
          {!drive.connected && <>
            <p>Копии создаются после подключения Google Диска.</p>
            <GoogleAccountButton className="web-onboard-link" label="Подключить Google Диск" disabled={saving} />
          </>}
        </section>}
        <p>Настройки этого мастера применяются после сохранения.</p>
      </>;
  }

  return <main className="web-onboard onboarding-wizard" data-testid="onboard-preferences" aria-busy={saving}>
    <header className="web-onboard-header">
      <button type="button" className="icon-button" aria-label="Назад" disabled={saving} onClick={back}><Icon name="back" /></button>
      <span className="onboard-wizard-title">Мастер настройки</span>
      <button type="button" className="web-onboard-link" data-testid="onboard-skip-preferences"
        disabled={saving || !standalone && !readable}
        onClick={() => standalone ? onBack() : void save(true)}>{standalone ? 'Отмена' : 'Пропустить настройки'}</button>
    </header>
    <div className="onboard-wizard-progress">
      <div className="onboard-wizard-segments" role="progressbar" aria-label="Шаг мастера" aria-valuemin={0} aria-valuemax={onboardingSteps.length} aria-valuenow={step + 1} aria-valuetext={`Шаг ${step + 1} из ${onboardingSteps.length}`}>
        {onboardingSteps.map((item, index) => <i key={item.title} data-complete={index <= step} />)}
      </div>
      <span aria-hidden="true">Шаг {step + 1} из {onboardingSteps.length}</span>
    </div>
    <div className="onboard-wizard-content" ref={content}>
      <div key={onboardingSteps[step].title} className="web-onboard-copy"><h1 tabIndex={-1} ref={heading}>{onboardingSteps[step].title}</h1><p>{stepHints[step]}</p></div>
      <fieldset key={step} disabled={saving} className="onboard-wizard-controls">
        <legend className="sr-only">{onboardingSteps[step].title}</legend>
        {stepContent}
      </fieldset>
      {stepSkipped && <p role="status">На этом шаге оставлены прежние значения.</p>}
    </div>
    <footer className="onboard-wizard-footer">
      {(saveError || error) && <p role="alert">{saveError || error}
        {deviceApplied && ' Уже применённые настройки устройства сохранены.'}</p>}
      <button type="button" className="web-onboard-link" data-testid="onboard-skip-step" disabled={saving} onClick={skipStep}>Пропустить шаг</button>
      {step === lastStep ? <button type="button" className="primary" data-testid="onboard-save-preferences"
        disabled={saving || !readable} onClick={() => void save()}>{saving ? 'Сохраняем…' : standalone ? 'Сохранить' : 'Сохранить и продолжить'}</button> :
        <button type="button" className="primary" data-testid="onboard-next-step" disabled={saving}
          onClick={() => move(step + 1)}>Дальше</button>}
    </footer>
    {graphsOpen && <BottomSheet title="Графики и порядок блоков" startAtTop onClose={() => setGraphsOpen(false)}>
      <StatisticsSettings draft={{ preferences: controls.value, update: ({ disabledStatistics, reportOrder }) =>
        controls.onChange({ disabledStatistics, reportOrder }) }} />
    </BottomSheet>}
  </main>;
}
