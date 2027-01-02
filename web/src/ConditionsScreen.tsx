import { GoalFields } from './CompetitionBar.tsx';
import { matchingRankExercises, type RankCategory } from './sport-ranks.ts';
import type { Goal } from './competition-practice.ts';
import { ChoicePicker } from './ChoicePicker.tsx';
import { useRef, useState } from 'react';
import { EquipmentPicker } from './EquipmentPicker.tsx';
import { BottomSheet } from './BottomSheet.tsx';
import { equipmentSnapshot, loadEquipment } from './equipment.ts';
import { Icon } from './TrainingChrome.tsx';
import { TargetPreview } from './TargetBoard.tsx';
import { getTargetProfile, acceptsDiameter, TARGET_PROFILES } from './target.ts';
import { isConditions, isRoundRule, loadPresets, savePreset, removePreset } from './conditions.ts';
import type { Conditions, RoundRule, TrainingPreset } from './conditions.ts';
import { LensShaftGuideControls, PracticeSwitch } from './TrainingPreferences.tsx';
import { lensShaftGuideScale } from './preferences.ts';
import { DEFAULT_PRACTICE_UI, samePracticeUi, withPracticeDisplay } from './practice-ui-settings.ts';
import type { PracticeDisplay, PracticeUiSettings } from './practice-ui-settings.ts';
import { tournamentTitle } from './tournaments.ts';
import type { Tournament, TournamentChoice } from './tournaments.ts';
import { ConditionsCorrectionReview, preparePracticeConditionsCorrection } from './practice.ts';
import type { Practice } from './practice.ts';
import { TrainingTitleSuggestions } from './TrainingTitleSuggestions.tsx';
import { TripleTargetControls } from './TripleTargetControls.tsx';
import './conditions.css';

export { BottomSheet } from './BottomSheet.tsx';

function ConditionNumber({ title, unit, value, choices, tag, invalid, onChange }: {
  title: string; unit?: string; value: string; choices: readonly number[]; tag: string; invalid: boolean;
  onChange: (value: string) => void;
}) {
  return <div className="condition-number">
    <label className={`condition-input${invalid ? ' invalid' : ''}`}>
      <span>{title}</span>
      <input type="text" inputMode="decimal" value={value} onChange={event => onChange(event.target.value)}
        aria-label={title} aria-invalid={invalid} data-testid={`${tag}-field`} maxLength={10} />
      {unit && <b>{unit}</b>}
    </label>
    <div className="condition-number-choices">
      {choices.map(choice => <button type="button" key={choice} data-testid={`${tag}-${choice}`}
        aria-pressed={Number(value.replace(',', '.')) === choice} onClick={() => onChange(String(choice))}>{choice}</button>)}
    </div>
  </div>;
}

function symbol(name: 'target' | 'kit' | 'round') {
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
    {name === 'target' ? <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>
      : name === 'kit' ? <><path d="M4 7h16v14H4zM9 7V3h6v4M4 12h16M10 12v3h4v-3" /></>
        : <><path d="M12 3a9 9 0 1 1-8 5M3 3v6h6M12 7v5l4 2" /></>}
  </svg>;
}

function ConditionRow({ title, value, icon, onClick, onEdit, tag }: {
  title: string; value: string; icon: 'target' | 'kit' | 'round'; onClick?: () => void; tag: string;
  onEdit?: () => void;
}) {
  const contents = <>{symbol(icon)}<span><small>{title}</small><strong>{value}</strong></span>{onClick && <Icon name="right" />}</>;
  return onClick
    ? <div className="condition-row-wrap"><button type="button" className={`condition-row${onEdit ? ' has-edit' : ''}`} onClick={onClick} data-testid={tag}>{contents}</button>
      {onEdit && <button type="button" className="icon-button condition-edit" aria-label="Изменить выбранный комплект" onClick={onEdit}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m15 4 5 5M4 15 16 3l5 5L9 20l-6 1z" /></svg>
      </button>}
    </div>
    : <div className="condition-row" data-testid={tag}>{contents}</div>;
}

function ruleText(rule: RoundRule): string {
  return rule.unit === 'unlimited' ? 'Без ограничения' : `${rule.limit ?? '—'} ${rule.unit === 'arrows' ? 'стрел' : 'серий'}`;
}

function readPresets() {
  try { return { presets: loadPresets(), error: '' }; }
  catch (error) { return { presets: [] as TrainingPreset[], error: error instanceof Error ? error.message : 'Не удалось прочитать избранное.' }; }
}

import { hostedPlan } from './hosted-tournament.ts';

export function ConditionsScreen({ initialGoal,category,allowGoal, initial, rule, editableRule, initialNumbering, onApply, onBack, onTechnique, techniqueTitle, tournaments, tournamentSetup,
  correction, onFuture, onCorrection, trainingTitles, initialDisplay, onDisplaySave }: {
  initialGoal?:Goal; allowGoal?:boolean; category?:RankCategory|null;
  initial: Conditions; rule: RoundRule; editableRule: boolean;
  initialNumbering: boolean | null;
  initialDisplay: PracticeDisplay;
  onDisplaySave: (display: PracticeDisplay) => Promise<boolean>;
  onApply: (conditions: Conditions, rule: RoundRule, numberedArrows: boolean | null, display: PracticeDisplay | undefined,
    tournament?: TournamentChoice, title?: string, goal?:Goal) => Promise<boolean>;
  onBack: () => void;
  trainingTitles?: readonly string[];
  tournaments?: readonly Tournament[];
  tournamentSetup?: { tournamentId: string; startId?: string };
  onTechnique: () => void; techniqueTitle: string;
  correction?: Practice;
  onFuture?: () => void;
  onCorrection?: (source: Practice, next: Practice) => Promise<boolean>;
}) {
  const [plan]=useState(()=>hostedPlan(tournaments?.find(t=>t.id===tournamentSetup?.tournamentId),tournamentSetup?.startId));
  const spec=plan?.conditions??initial;
  const [distance, setDistance] = useState(String(spec.distanceMeters));
  const [diameter, setDiameter] = useState(String(spec.targetDiameterMm / 10));
  const [profileId, setProfileId] = useState(spec.targetProfileId);
  const [equipment, setEquipment] = useState(initial.equipment);
  const [numberedArrows, setNumberedArrows] = useState(initialNumbering);
  const [uiSettings, setUiSettings] = useState(initialDisplay.uiSettings ?? DEFAULT_PRACTICE_UI);
  const [lensShaftGuide, setLensShaftGuide] = useState(initialDisplay.lensShaftGuide);
  const display = { uiSettings, lensShaftGuide };
  const displayChanged = !samePracticeUi(uiSettings, initialDisplay.uiSettings ?? DEFAULT_PRACTICE_UI) ||
    JSON.stringify(lensShaftGuide) !== JSON.stringify(initialDisplay.lensShaftGuide);
  const guideStatus = !lensShaftGuide?.enabled ? 'Выключена' : lensShaftGuide.mode === 'distance'
    ? [lensShaftGuide.actualDistanceMeters, lensShaftGuide.simulatedDistanceMeters].map(value => value.toLocaleString('ru-RU')).join(' → ') + ' м'
    : (lensShaftGuideScale(lensShaftGuide) * 100).toLocaleString('ru-RU') + '%';
  function patchDisplay(patch: Partial<PracticeUiSettings>) {
    setUiSettings(previous => ({ ...previous, ...patch }));
  }
  const [tournamentKey, setTournamentKey] = useState(() => tournamentSetup?.startId
    ? JSON.stringify({ tournamentId: tournamentSetup.tournamentId, startId: tournamentSetup.startId }) : '');
  const [trainingTitle, setTrainingTitle] = useState('');
  const tournamentOptions = (tournaments ?? []).filter(item => !item.completed && (!tournamentSetup || item.id === tournamentSetup.tournamentId)).flatMap(item =>
    item.starts.flatMap((start, index) => {
      if (start.status === 'absent' || (tournamentSetup && start.status !== 'planned' && start.id !== tournamentSetup.startId)) return [];
      const choice = { tournamentId: item.id, startId: start.id };
      return [{ key: JSON.stringify(choice), choice, label: `${tournamentTitle(item)} · ${start.category || `Старт ${index + 1}`}` }];
    }));
  const tournamentChoice = tournamentOptions.find(option => option.key === tournamentKey)?.choice;
  const hasNumberedSet = equipment?.arrows.numberedCount !== undefined;
  const regularRound=useRef({unit:rule.unit,limit:String(rule.limit??30)});
  const [goal,setGoal]=useState(initialGoal);
  const [goalOpen,openGoal]=useState(false);
  const [roundUnit, setRoundUnit] = useState(tournamentSetup ? 'arrows' as const : rule.unit);
  const [roundLimit, setRoundLimit] = useState(String(tournamentSetup ? plan?.limit??30 : rule.limit ?? 30));
  const [sheet, setSheet] = useState<'target' | 'equipment' | 'round' | 'presets' | 'preset' | 'guide' | null>(null);
  const [editEquipment, setEditEquipment] = useState(false);
  const [presetState, setPresetState] = useState(readPresets);
  const [presetName, setPresetName] = useState('');
  const [presetQuery, setPresetQuery] = useState('');
  const [removingPreset, setRemovingPreset] = useState<TrainingPreset | null>(null);
  const [error, setError] = useState('');
  const [help, setHelp] = useState(false);
  const [touched, setTouched] = useState<ReadonlySet<keyof Conditions>>(() => new Set());
  const [preview, setPreview] = useState<{ source: Practice; result: ReturnType<typeof preparePracticeConditionsCorrection> } | null>(null);
  const [savingCorrection, setSavingCorrection] = useState(false);
  const [applying, setApplying] = useState(false);
  const [review, setReview] = useState<ConditionsCorrectionReview | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const correctionSeries = correction?.rounds.flatMap(round => round.series) ?? [];
  const markTouched = (field: keyof Conditions) => { if (correction) setTouched(previous => new Set([...previous, field])); };
  const mixed = (field: keyof Conditions) => correctionSeries.some(series => JSON.stringify(series.conditions[field]) !== JSON.stringify(initial[field]));
  const profile = getTargetProfile(profileId)!;
  const mm = Number(diameter.replace(',', '.')) * 10;
  const meters = Number(distance.replace(',', '.'));
  const distanceValid = distance.trim() !== '' && Number.isFinite(meters) && meters > 0;
  const diameterValid = diameter.trim() !== '' && Number.isInteger(mm / 10) && mm <= 10_000 && acceptsDiameter(profile, mm);
  const nextConditions: Conditions = {
    distanceMeters: meters, targetProfileId: profileId, targetDiameterMm: mm, equipment,
  };
  const nextRule: RoundRule = editableRule
    ? { unit: roundUnit, limit: roundUnit === 'unlimited' ? null : Number(roundLimit) } : rule;
  const valid = distanceValid && diameterValid && isConditions(nextConditions) && isRoundRule(nextRule);
  const correctionChanged = !!correction && ([...touched].some(field => correctionSeries.some(series =>
    JSON.stringify(series.conditions[field]) !== JSON.stringify(nextConditions[field]))) ||
    correction.savedAt === null && (numberedArrows !== initialNumbering || nextRule.unit !== rule.unit || nextRule.limit !== rule.limit));

  function beginFutureChange() {
    setDistance(String(initial.distanceMeters));
    setDiameter(String(initial.targetDiameterMm / 10));
    setProfileId(initial.targetProfileId);
    setEquipment(initial.equipment);
    setNumberedArrows(initialNumbering);
    setRoundUnit(rule.unit);
    setRoundLimit(String(rule.limit ?? 30));
    setTouched(new Set());
    setError('');
    onFuture?.();
  }

  function showCorrectionPreview(choices: Readonly<Record<string, string>> = {}) {
    if (!correction) return;
    try {
      const patch = Object.fromEntries([...touched].map(field => [field, nextConditions[field]])) as Partial<Conditions>;
      const result = preparePracticeConditionsCorrection(correction, patch, choices);
      if (goal!==initialGoal) result.practice={...result.practice,goal};
      if (displayChanged) result.practice = withPracticeDisplay(result.practice, display);
      if (correction.savedAt === null && editableRule && (nextRule.unit !== rule.unit || nextRule.limit !== rule.limit)) {
        result.practice = { ...result.practice, roundRule: nextRule };
      }
      if (correction.savedAt === null && numberedArrows !== initialNumbering) {
        result.practice = { ...result.practice, numberedArrows };
      }
      setError('');
      setReview(null);
      setPreview({ source: correction, result });
    } catch (cause) {
      if (cause instanceof ConditionsCorrectionReview) {
        setPreview(null);
        setReview(cause);
        setAnswers({ ...choices });
      } else setError(cause instanceof Error ? cause.message : 'Не удалось подготовить изменения.');
    }
  }

  function selectPreset(preset: TrainingPreset): boolean {
    let selectedEquipment = preset.conditions.equipment;
    try {
      if (selectedEquipment) {
        const library = loadEquipment();
        if (library.kits.some(kit => kit.id === selectedEquipment!.id)) {
          selectedEquipment = equipmentSnapshot(library, selectedEquipment.id);
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось прочитать комплект.');
      return false;
    }
    setDistance(String(preset.conditions.distanceMeters));
    setDiameter(String(preset.conditions.targetDiameterMm / 10));
    setProfileId(preset.conditions.targetProfileId);
    setEquipment(selectedEquipment);
    setNumberedArrows(selectedEquipment?.arrows.numberedCount === undefined ? null : preset.numberedArrows ?? null);
    setUiSettings(preset.uiSettings ?? DEFAULT_PRACTICE_UI);
    setLensShaftGuide(preset.lensShaftGuide);
    if (editableRule) {
      setRoundUnit(preset.rule.unit);
      setRoundLimit(String(preset.rule.limit ?? 30));
    }
    return true;
  }

  async function writePreset() {
    try {
      const presets = await savePreset(presetName.trim(), nextConditions, nextRule, hasNumberedSet ? numberedArrows : null, display);
      setPresetState({ presets, error: '' });
      setPresetName('');
      setError('');
      setSheet(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Не удалось сохранить избранное.'); }
  }

  async function deletePreset(id: string) {
    try {
      setPresetState({ presets: await removePreset(id), error: '' });
      setError('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Не удалось удалить набор.'); }
  }

  return <main className="conditions-page" data-testid="journal-setup">
    <header className="topbar">
      <button type="button" className="icon-button" aria-label="Назад" onClick={onBack}><Icon name="back" /></button>
      <h1>{correction ? 'Исправить условия' : 'Условия тренировки'}</h1>
    </header>
    <div className="conditions-content">
      {trainingTitles && <div className="training-title-field">
        <input aria-label="Название тренировки" placeholder="Название (необязательно)" maxLength={5000} value={trainingTitle}
          onChange={event => setTrainingTitle(event.currentTarget.value)} />
        <TrainingTitleSuggestions titles={trainingTitles} onChoose={setTrainingTitle} />
      </div>}
      {correction ? <div className="correction-scope">
        <span>Вся тренировка · серий {correctionSeries.length}</span>
        {onFuture && <button type="button" className="text-action" data-testid="conditions-future" onClick={beginFutureChange}>Сменить со следующей серии</button>}
      </div> : <div className="preset-strip" aria-label="Избранные условия">
        <button type="button" className="preset-open" data-testid="training-presets" onClick={() => { setError(''); setSheet('presets'); }}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z" /></svg>
          Избранные условия
        </button>
        <button type="button" className="icon-button preset-add" aria-label="Сохранить условия в избранное" disabled={!valid || !!presetState.error}
          onClick={() => { setError(''); setSheet('preset'); }}>+</button>
      </div>}
      {!correction && presetState.error && <p className="conditions-error" role="alert">{presetState.error}</p>}
      <div className="condition-number-grid">
        <ConditionNumber title={mixed('distanceMeters') && !touched.has('distanceMeters') ? 'Дистанция · разные' : 'Дистанция'} unit="м" tag="distance" value={distance} choices={[10, 18, 30]}
          invalid={!distanceValid} onChange={value => { setDistance(value); markTouched('distanceMeters'); }} />
        <ConditionNumber title={mixed('targetDiameterMm') && !touched.has('targetDiameterMm') ? 'Диаметр · разный' : 'Диаметр'} unit="см" tag="diameter" value={diameter} choices={profile.diameters.length ? profile.diameters.slice(0, 3).map(value => value / 10) : [40, 60, 80]}
          invalid={!diameterValid} onChange={value => { setDiameter(value); markTouched('targetDiameterMm'); }} />
      </div>
      <ConditionRow title="Мишень" value={mixed('targetProfileId') && !touched.has('targetProfileId') ? 'Разные мишени' : profile.title} icon="target" tag="target-profile-choice" onClick={() => setSheet('target')} />
      <ConditionRow title="Комплект" value={mixed('equipment') && !touched.has('equipment') ? 'Разные комплекты' : equipment?.name ?? 'Без комплекта'} icon="kit" tag="conditions-equipment"
        onClick={() => { setEditEquipment(false); setSheet('equipment'); }}
        onEdit={equipment && !correction ? () => { setEditEquipment(true); setSheet('equipment'); } : undefined} />
      <ConditionRow title="Раунд" value={ruleText(nextRule)} icon="round" tag="conditions-options"
        onClick={editableRule ? () => setSheet('round') : undefined} />
      {allowGoal && <ConditionRow title="Цель" icon="target" tag="conditions-goal" value={goal?goal.points+' за '+goal.volume+' стр.'+(goal.rank?' · '+goal.rank:''):'Не задана'} onClick={()=>openGoal(true)}/>}
      {goalOpen && <BottomSheet title="Цель тренировки" onClose={()=>openGoal(false)}>
        <div className="ts-block competition-options"><GoalFields goal={goal} busy={false}
          exercises={category && valid?matchingRankExercises(nextConditions,category):[]}
          target={g=>{setGoal(g);openGoal(false)}}/></div>
      </BottomSheet>}
      {(!correction || correction.savedAt === null) && <details className="conditions-advanced" open={tournamentSetup ? true : undefined}>
        <summary data-testid="conditions-advanced"><Icon name="settings" /><span>Дополнительно</span><Icon name="right" /></summary>
        <div className="conditions-advanced-content">
          <section className="conditions-advanced-group" aria-labelledby="conditions-technique-title">
            <h2 id="conditions-technique-title">Техника</h2>
            <button type="button" className="technique-condition-link" data-testid="conditions-technique" onClick={onTechnique}>
              <Icon name="notes" /><span><strong>Памятка и фокус</strong><small>{techniqueTitle}</small></span><Icon name="right" />
            </button>
            <PracticeSwitch title="Отображать фокус тренировки" checked={uiSettings.showFocus}
              testId="practice-show-focus" onChange={showFocus => patchDisplay({ showFocus })} />
          </section>
          <section className="conditions-advanced-group" aria-labelledby="conditions-input-title">
            <h2 id="conditions-input-title">Ввод попаданий</h2>
            {hasNumberedSet && <PracticeSwitch title="Нумерация стрел" checked={numberedArrows ?? true}
              testId="numbered-arrows-toggle" onChange={setNumberedArrows} />}
            <PracticeSwitch title="Скрывать очки" checked={uiSettings.hideScores}
              testId="setting-hide-scores" onChange={hideScores => patchDisplay({ hideScores })} />
            <button type="button" className="conditions-guide-row" data-testid="conditions-reduced-target"
              aria-haspopup="dialog" onClick={() => setSheet('guide')}>
              <span>Уменьшенная мишень</span><small>{guideStatus}</small><Icon name="right" />
            </button>
          </section>
          {profile.vertical && <section className="conditions-advanced-group" aria-labelledby="conditions-triple-title">
            <h2 id="conditions-triple-title">Светофор</h2>
            <TripleTargetControls value={uiSettings} onChange={patchDisplay} />
          </section>}
          {tournamentOptions.length > 0 && <section className="conditions-advanced-group" aria-labelledby="conditions-tournament-title">
            <h2 id="conditions-tournament-title">Турнир</h2>
            <ChoicePicker label="Турнирный старт" value={tournamentKey} onChange={key => {
              setTournamentKey(key);
              if (!editableRule) return;
              if (key) {
                if(!tournamentKey)regularRound.current={unit:roundUnit,limit:roundLimit};
                const choice=tournamentOptions.find(t=>t.key===key)?.choice;
                const target=hostedPlan(tournaments?.find(t=>t.id===choice?.tournamentId),choice?.startId);
                if(target?.conditions){
                  setDistance(String(target.conditions.distanceMeters));
                  setDiameter(String(target.conditions.targetDiameterMm/10));
                  setProfileId(target.conditions.targetProfileId);
                }
                setRoundUnit('arrows'); setRoundLimit(String(target?.limit??30));
              } else if (!key && tournamentKey) {
                setRoundUnit(regularRound.current.unit); setRoundLimit(regularRound.current.limit);
              }
            }} placeholder="Выбрать старт"
              options={[...(!tournamentSetup ? [{ value: '', label: 'Обычная тренировка' }] : []),
                ...tournamentOptions.map(option => ({ value: option.key, label: option.label }))]} />
          </section>}
        </div>
      </details>}
      {error && <p className="conditions-error" role="alert">{error}</p>}
    </div>
    <footer className="conditions-footer">
      <button type="button" className="primary" data-testid="start-training" disabled={!valid || applying} onClick={async () => {
        if (correction && correctionChanged) { showCorrectionPreview(); return; }
        if (tournamentSetup && !tournamentKey) { setError('Выбери турнирный старт в разделе «Дополнительно».'); return; }
        if (tournamentKey && !tournamentChoice) { setError('Этот турнирный старт больше недоступен. Выбери другой.'); return; }
        setApplying(true);
        try {
          if (correction) {
            if(goal!==initialGoal) {
              const next={...correction,goal};
              if(!await onCorrection?.(correction,displayChanged?withPracticeDisplay(next,display):next)) setError('Не удалось сохранить цель.');
            } else if (!displayChanged || await onDisplaySave(display)) onBack();
            else setError('Не удалось сохранить параметры отображения.');
          } else if (!await onApply(nextConditions, nextRule, numberedArrows,
            displayChanged ? display : undefined, tournamentChoice, trainingTitle.trim() || undefined,goal)) {
            setError('Не удалось применить условия. Повтори действие.');
          }
        } finally { setApplying(false); }
      }}>{correction ? correctionChanged ? 'Проверить изменения' : 'Готово' : editableRule ? 'Начать тренировку' : 'Применить условия'}</button>
    </footer>
    {sheet === 'guide' && <BottomSheet title="Уменьшенная мишень" tag="conditions-guide-sheet"
      onClose={() => setSheet(null)} startAtTop headerAction={<button type="button" className="icon-button"
        aria-label="Закрыть калибровку" onClick={() => setSheet(null)}><Icon name="close" /></button>}>
      <LensShaftGuideControls initial={lensShaftGuide} onApply={guide => {
        setLensShaftGuide(guide);
        setSheet(null);
      }} />
    </BottomSheet>}
    {review && <BottomSheet title="Сопоставить попадания" tag="conditions-correction-review" onClose={() => setReview(null)}>
      {review.choices.some(choice => choice.inOrder !== undefined) && <button type="button" className="text-action" onClick={() => setAnswers(previous => ({ ...previous,
        ...Object.fromEntries(review.choices.filter(choice => choice.inOrder !== undefined).map(choice => [choice.key, String(choice.inOrder! + 1)])) }))}>Пятна 1–2–3 по порядку стрел</button>}
      <div className="correction-review">
        {review.choices.map(choice => <div key={choice.key}><span>{choice.label}</span>
          <ChoicePicker label={choice.label} value={answers[choice.key] ?? ''} onChange={value => setAnswers({ ...answers, [choice.key]: value })}
            options={[{ value: '', label: 'Выбрать' }, ...choice.codes.map(code => ({ value: code, label: code }))]} />
        </div>)}
      </div>
      <button type="button" className="primary" disabled={review.choices.some(choice => !answers[choice.key])}
        onClick={() => showCorrectionPreview(answers)}>Проверить изменения</button>
    </BottomSheet>}
    {preview && <BottomSheet title="Применить ко всей тренировке?" tag="conditions-correction-preview" onClose={() => { if (!savingCorrection) setPreview(null); }}>
      <p>Серий с изменениями {preview.result.changedSeriesIds.length} из {correctionSeries.length}</p>
      <p>Очки {preview.result.preview.before} → {preview.result.preview.after}</p>
      {preview.result.preview.preservedScores > 0 && <p>Сохранены исходные оценки стрел · {preview.result.preview.preservedScores}</p>}
      {error && <p className="conditions-error" role="alert">{error}</p>}
      <button type="button" className="primary" data-testid="conditions-correction-save" disabled={savingCorrection} onClick={async () => {
        setSavingCorrection(true);
        try {
          if (correction !== preview.source) { showCorrectionPreview(); return; }
          if (!await onCorrection?.(preview.source, preview.result.practice)) setError('Не удалось сохранить условия. Проверь изменения и повтори.');
        } finally { setSavingCorrection(false); }
      }}>Сохранить условия</button>
    </BottomSheet>}
    {sheet === 'equipment' && <EquipmentPicker selected={equipment} onSelect={value => { setEquipment(value); markTouched('equipment'); }}
      onClose={() => setSheet(null)} editSelected={editEquipment} selectionOnly={!!correction} />}
    {sheet === 'target' && <BottomSheet title="Мишень" onClose={() => setSheet(null)} tag="target-profile-sheet">
      <div className="target-profile-list">
        {TARGET_PROFILES.map(candidate => <button type="button" key={candidate.id} className="target-profile-option"
          data-testid={`target-profile-${candidate.id}`} aria-pressed={candidate.id === profileId} onClick={() => {
            setProfileId(candidate.id);
            markTouched('targetProfileId');
            if (!acceptsDiameter(candidate, mm)) {
              setDiameter(String((candidate.diameters[0] ?? mm) / 10));
              markTouched('targetDiameterMm');
            }
            setSheet(null);
          }}>
          <TargetPreview profileId={candidate.id} />
          <span><strong>{candidate.title}</strong><small>{candidate.diameters.length ? `${candidate.diameters.map(value => value / 10).join(' / ')} см` : 'Свой диаметр'}</small></span>
        </button>)}
      </div>
    </BottomSheet>}
    {sheet === 'round' && <BottomSheet title="Ограничение раунда" onClose={() => setSheet(null)} tag="conditions-options-sheet">
      <div className="round-options">
        <div className="inline-heading round-options-heading"><h3>Формат</h3><button type="button" className="help-icon" aria-label="О формате раунда" onClick={() => setHelp(true)}><span className="design-help-glyph" aria-hidden="true">?</span></button></div>
        <div className="condition-tabs design-segments design-segments-three" role="group" aria-label="Формат раунда">
          {(['arrows', 'series', 'unlimited'] as const).map(unit => <button type="button" key={unit}
            data-testid={unit === 'arrows' ? 'volume-arrows' : unit === 'series' ? 'volume-fixed' : 'volume-free'}
            aria-pressed={roundUnit === unit} onClick={() => {
              setRoundUnit(unit);
              if (unit === 'series') setRoundLimit('10');
              else if (unit === 'arrows') setRoundLimit('30');
            }}>{unit === 'arrows' ? 'Стрелы' : unit === 'series' ? 'Серии' : 'Без лимита'}</button>)}
        </div>
        {roundUnit !== 'unlimited' && <ConditionNumber title={roundUnit === 'arrows' ? 'Стрел в раунде' : 'Серий в раунде'}
          tag={roundUnit === 'arrows' ? 'round-arrows' : 'round-series'} value={roundLimit}
          choices={roundUnit === 'arrows' ? [30, 60, 72] : [6, 10, 12]} invalid={!isRoundRule(nextRule)} onChange={setRoundLimit} />}
        <button type="button" className="primary" data-testid="conditions-options-done" onClick={() => setSheet(null)}>Готово</button>
      </div>
    </BottomSheet>}
    {sheet === 'presets' && <BottomSheet title="Избранные условия" onClose={() => { setSheet(null); setError(''); }} tag="training-presets-sheet">
      <div className="preset-editor">
        {presetState.presets.length > 0 && <label className="condition-input"><span>Поиск</span><input aria-label="Поиск избранных условий" value={presetQuery} onChange={event => setPresetQuery(event.target.value)} /></label>}
        {presetState.presets.length === 0 && <p className="round-help">Сначала задай условия тренировки и сохрани их кнопкой «+».</p>}
        {presetState.presets.filter(preset => preset.name.toLocaleLowerCase('ru-RU').includes(presetQuery.trim().toLocaleLowerCase('ru-RU'))).map(preset => <div className="saved-preset" key={preset.id}>
          <button type="button" className="preset-choice" onClick={() => { if (selectPreset(preset)) setSheet(null); }}>
            <strong>{preset.name}</strong><small>{preset.conditions.distanceMeters} м · {preset.conditions.targetDiameterMm / 10} см · {ruleText(preset.rule)}</small>
          </button>
          <button type="button" className="icon-button" aria-label={`Удалить набор ${preset.name}`} onClick={() => setRemovingPreset(preset)}><Icon name="delete" /></button>
        </div>)}
        {error && <p className="conditions-error" role="alert">{error}</p>}
      </div>
    </BottomSheet>}
    {sheet === 'preset' && <BottomSheet title="Сохранить условия" onClose={() => { setSheet(null); setError(''); }}>
      <div className="preset-editor">
        <label className="condition-input"><span>Название</span><input autoFocus aria-label="Название набора" value={presetName} maxLength={60} onChange={event => setPresetName(event.target.value)} /></label>
        {error && <p className="conditions-error" role="alert">{error}</p>}
        <button type="button" className="primary" disabled={!presetName.trim() || !valid} onClick={writePreset}>Сохранить</button>
      </div>
    </BottomSheet>}
    {removingPreset && <BottomSheet title={`Удалить набор «${removingPreset.name}»?`} onClose={() => setRemovingPreset(null)}>
      <div className="confirm-actions"><button type="button" onClick={() => setRemovingPreset(null)}>Отмена</button>
        <button type="button" className="primary" onClick={() => { deletePreset(removingPreset.id); setRemovingPreset(null); }}>Удалить</button>
      </div>
    </BottomSheet>}
    {help && <BottomSheet title="О формате раунда" onClose={() => setHelp(false)}>
      <p className="round-help">По стрелам — вводи серии любой длины до лимита. После лимита кнопка «Следующий раунд» откроет первую серию нового раунда. По сериям — переход после выбранного числа серий. Без ограничения — начинай новый раунд вручную. Невнесённые стрелы не становятся промахами. Формат сохраняется для этой тренировки.</p>
    </BottomSheet>}
  </main>;
}
