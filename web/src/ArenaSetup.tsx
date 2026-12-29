import { useState } from 'react';
import { ChoicePicker } from './ChoicePicker.tsx';
import { Icon } from './TrainingChrome.tsx';
import { DEFAULT_TARGET, getTargetProfile, TARGET_PROFILES } from './target.ts';
import { BOW_CATEGORIES, bowCategoryName } from './equipment.ts';
import type { Category } from './arena.ts';
import type { ArenaConditions } from './arena-scoring.ts';
import type { QualificationRound } from './arena-qualification.ts';

export const formats = { combined: 'Квалификация и дуэли', qualification: 'Только квалификация', duels: 'Только дуэли' };
const initial = { distanceMeters: 18, targetProfileId: DEFAULT_TARGET.profileId, targetDiameterMm: DEFAULT_TARGET.diameterMm };
const firstRound = { ...initial, series: 10, arrowsPerSeries: 3 };

export function conditionsLabel(c: ArenaConditions) {
  return `${c.distanceMeters} м · ${getTargetProfile(c.targetProfileId)!.title} · Ø ${c.targetDiameterMm} мм`;
}

export function Plan({ config }: { config: Category }) {
  return <details>
    <summary>{bowCategoryName(config.bow)} · {formats[config.mode]}</summary>
    {config.rounds.map((r, i) => <p key={i}>Раунд {i + 1} · {r.series} × {r.arrowsPerSeries} · {conditionsLabel(r)}</p>)}
    {config.duelConditions && <p>Дуэли · {conditionsLabel(config.duelConditions)}
      {config.bronze ? ' · Матч за бронзу от 4 участников' : ' · Без матча за бронзу'}</p>}
  </details>;
}

function Quantity({ label, value, change, distance, max }: {
  label: string; value: number; change: (n: number) => void; distance?: boolean; max?: number;
}) {
  return <label>{label}<input type="number" inputMode={distance ? 'decimal' : 'numeric'}
    min={distance ? 0 : 1} step={distance ? 'any' : 1} max={max} required value={Number.isNaN(value) ? '' : value}
    onChange={event => change(event.target.valueAsNumber)} /></label>;
}

function Conditions({ value, update }: { value: ArenaConditions; update: (patch: Partial<ArenaConditions>) => void }) {
  const profile = getTargetProfile(value.targetProfileId)!;
  return <>
    <div className="tournament-wide">Мишень
      <ChoicePicker label="Мишень" options={TARGET_PROFILES.map(p => ({ value: p.id, label: p.title }))}
        value={profile.id} onChange={id => update({ targetProfileId: id,
          targetDiameterMm: getTargetProfile(id)!.diameters[0] ?? value.targetDiameterMm })} />
    </div>
    <Quantity label="Дистанция, м" value={value.distanceMeters} distance change={distanceMeters => update({ distanceMeters })} />
    {profile.diameters.length ? <div>Диаметр, мм
      <ChoicePicker label="Диаметр, мм" options={profile.diameters.map(mm => ({ value: String(mm), label: String(mm) }))}
        value={String(value.targetDiameterMm)} onChange={mm => update({ targetDiameterMm: Number(mm) })} />
    </div> : <Quantity label="Диаметр, мм" max={10000} value={value.targetDiameterMm}
      change={targetDiameterMm => update({ targetDiameterMm })} />}
  </>;
}

type PlanInput = Omit<Category, 'arenaId' | 'categoryId' | 'organizerId'>;
export function ArenaSetup({ create, name, setName, visible }: {
  create: (name: string, plan: PlanInput) => void; name:string; setName:(s:string)=>void; visible:boolean;
}) {
  const [mode, setMode] = useState<Category['mode']>('combined');
  const [bow, setBow] = useState<Category['bow']>('recurve');
  const [rounds, setRounds] = useState<QualificationRound[]>([firstRound, firstRound]);
  const [bronze, setBronze] = useState(true);
  const [separate, setSeparate] = useState(false);
  const [duel, setDuel] = useState(initial);
  if(!visible) return null;
  const qualifying = mode !== 'duels';
  const matches = mode !== 'qualification';
  function updateRound(index: number, patch: Partial<QualificationRound>) {
    setRounds(rounds.map((r, i) => i === index ? { ...r, ...patch } : r));
  }
  return <form className="tournament-form arena-setup" onInvalid={event => {
    const field = event.target as HTMLInputElement;
    const details = field.closest('details');
    if (details) details.open = true;
  }} onSubmit={event => {
    event.preventDefault();
    const { distanceMeters, targetProfileId, targetDiameterMm } = separate || !qualifying ? duel : rounds[0];
    create(name, { mode, bow, rounds: qualifying ? rounds : [], ...(matches && {
      bronze, duelConditions: { distanceMeters, targetProfileId, targetDiameterMm } }) });
  }}>
    <section className="arena-form-section">
      <label>Название турнира<input required placeholder="Например, Кубок клуба" value={name} onChange={e => setName(e.target.value)} /></label>
      <div className="arena-form-fields">
        <div>Формат<ChoicePicker label="Формат" value={mode}
          options={Object.entries(formats).map(([value, label]) => ({ value, label }))}
          onChange={value => setMode(value as Category['mode'])} /></div>
        <div>Тип лука<ChoicePicker label="Тип лука" value={bow}
          options={BOW_CATEGORIES.filter(c => ['barebow', 'compound', 'recurve'].includes(c.value))}
          onChange={value => setBow(value as Category['bow'])} /></div>
      </div>
    </section>
    {qualifying && <>
      <div className="arena-section-heading"><h2>Квалификация</h2><small>{rounds.reduce((sum,r) => sum + (r.series || 0)*(r.arrowsPerSeries || 0),0)} стрел</small></div>
      {rounds.map((r, i) => <div className="arena-round-card" key={i}>
        <details className="arena-round">
          <summary><span><strong>Раунд {i + 1}</strong><small className="arena-round-meta">{r.series} × {r.arrowsPerSeries} · {r.distanceMeters} м · Ø {r.targetDiameterMm} мм</small></span></summary>
          <div className="tournament-fields arena-round-fields">
            <Quantity label="Серий" value={r.series} change={series => updateRound(i, { series })} />
            <Quantity label="Стрел в серии" value={r.arrowsPerSeries} change={arrowsPerSeries => updateRound(i, { arrowsPerSeries })} />
            <Conditions value={r} update={patch => updateRound(i, patch)} />
          </div>
        </details>
        {rounds.length > 1 && <button type="button" className="arena-icon-action arena-round-remove" aria-label={'Убрать раунд '+(i+1)}
          onClick={() => setRounds(rounds.filter((_, n) => n !== i))}><Icon name="delete"/></button>}
      </div>)}
      <button type="button" className="arena-add" onClick={() => setRounds([...rounds, rounds.at(-1)!])}>+ Добавить раунд</button>
    </>}
    {matches && <fieldset className="arena-form-section tournament-fields">
      <legend>Дуэли</legend>
      <small className="tournament-wide">{bow === 'compound' ? 'Сумма за 5 серий по 3 стрелы' : 'До 6 сетовых очков · до 5 серий по 3 стрелы'}</small>
      {qualifying && <label className="arena-check tournament-wide"><input type="checkbox" checked={separate}
        onChange={e => { setSeparate(e.target.checked); if (e.target.checked) setDuel(rounds[0]); }} />Условия отличаются от раунда 1</label>}
      {(!qualifying || separate) && <Conditions value={duel} update={patch => setDuel({ ...duel, ...patch })} />}
      <label className="arena-check tournament-wide"><input type="checkbox" checked={bronze}
        onChange={e => setBronze(e.target.checked)} />Матч за бронзу от 4 участников</label>
    </fieldset>}
    <div className="arena-form-footer"><button className="primary" disabled={!name.trim()}>Создать турнир</button></div>
  </form>;
}
