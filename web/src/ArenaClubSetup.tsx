import { useState } from 'react';
import { bows, compoundExample, defaultRules, identity, marks, previewRoster } from './arena-club.ts';
import type { Action, Athlete, Club, Mapping, Rules } from './arena-club.ts';
import { bowCategoryName } from './equipment.ts';
export type Dispatch = (action:Action)=>Promise<boolean>;

function Quantity({label,value,min=1,max=30,change}:{label:string;value:number;min?:number;max?:number;change:(n:number)=>void}) {
  return <label>{label}<input required type="number" min={min} max={max} value={Number.isNaN(value) ? '' : value}
    onChange={e => change(e.target.valueAsNumber)}/></label>;
}
function MapEditor({value,change}:{value:Mapping;change:(m:Mapping)=>void}) {
  return <div className="tournament-fields">{marks.map(mark => <label key={mark}>{mark}
    <input required type="number" min="0" max="10" value={Number.isNaN(value[mark]) ? '' : value[mark]} disabled={mark === 'M'}
      onChange={e => change({...value,[mark]:e.target.valueAsNumber})}/></label>)}</div>;
}

export function ClubSetup({create,current}:{create:(name:string,rules:Rules)=>void;current?:Club}) {
  const [name,setName] = useState(current?.name ?? '');
  const [rules,setRules] = useState(current?.rules ?? defaultRules);
  function patch(change:Partial<Rules>) { setRules({...rules,...change}); }
  return <form className="tournament-form" onSubmit={e => { e.preventDefault(); create(name.trim(),rules); }}>
    <p>Клубные правила · карточки ведёт организатор на этом устройстве.</p>
    <label>Название турнира<input required readOnly={!!current} maxLength={80} value={name} onChange={e => setName(e.target.value)}/></label>
    <label>Участники<select disabled={!!current?.people.length} value={rules.size} onChange={e => patch({size:Number(e.target.value)})}>
      <option value="1">Индивидуально</option><option value="2">Команды по двое</option><option value="3">Команды по трое</option></select></label>
    <label>Формат<select value={rules.format} onChange={e => patch({format:e.target.value as Rules['format']})}>
      <option value="combined">Квалификация и дуэли</option><option value="qualification">Только квалификация</option></select></label>
    <Quantity label="Разминочных серий" min={0} max={20} value={rules.warmups} change={warmups => patch({warmups})}/>
    <Quantity label="Серий квалификации" value={rules.ends} change={ends => patch({ends})}/>
    <Quantity label="Стрел на участника в серии" value={rules.arrows} change={arrows => patch({arrows})}/>
    <Quantity label="Время серии, с" max={3600} value={rules.seconds} change={seconds => patch({seconds})}/>
    <details><summary>Расширенные настройки</summary>
      {rules.format === 'combined' && <fieldset className="tournament-fields"><legend>Дуэли</legend>
        <button type="button" className="arena-action" onClick={() => patch({scoring:'sets',duelEnds:3,duelArrows:2,duelSeconds:90,tie:'decision'})}>
          Короткая дуэль · 3 сета по 2 стрелы, 90 с</button>
        <button type="button" className="arena-action" onClick={() => patch({scoring:'total',duelEnds:4,duelArrows:2,duelSeconds:120,tie:'decision'})}>
          На сумму · 4 серии по 2 стрелы, 120 с</button>
        <label>Подсчёт<select value={rules.scoring} onChange={e => patch({scoring:e.target.value as Rules['scoring']})}>
          <option value="total">Сумма всех серий</option><option value="sets">Сеты за все серии (2 / 1 / 0)</option></select></label>
        <Quantity label="Серий дуэли" value={rules.duelEnds} change={duelEnds => patch({duelEnds})}/>
        <Quantity label="Стрел на участника в дуэли за серию" value={rules.duelArrows} change={duelArrows => patch({duelArrows})}/>
        <Quantity label="Время серии дуэли, с" max={3600} value={rules.duelSeconds} change={duelSeconds => patch({duelSeconds})}/>
        <label>При равенстве<select value={rules.tie} onChange={e => patch({tie:e.target.value as Rules['tie']})}>
          <option value="decision">Решение судьи с основанием</option><option value="seed">Выше в посеве</option></select></label>
      </fieldset>}
      {bows.map(bow => <details key={bow}><summary>Турнирные очки · {bowCategoryName(bow)}</summary>
        {bow === 'compound' && <button className="arena-action" type="button" onClick={() => patch({maps:{...rules.maps,compound:compoundExample}})}>
          Клубный пример · вне жёлтого 0, 9 → 9, 10 → 9, X → 10</button>}
        <MapEditor value={rules.maps[bow]} change={m => patch({maps:{...rules.maps,[bow]:m}})}/>
        <button type="button" onClick={() => patch({maps:{...rules.maps,[bow]:identity}})}>Вернуть обычные очки</button>
      </details>)}
    </details>
    <button className="primary" disabled={!name.trim()}>{current ? 'Сохранить правила' : 'Создать клубный турнир'}</button>
  </form>;
}

const blank = ():Athlete => ({id:crypto.randomUUID(),name:'',team:'',bow:'recurve',shield:'',face:'',captain:false});
export function AutoPreview({club,part,send}:{club:Club;part:'teams'|'shields';send:Dispatch}) {
  if (!club.people.length) return null;
  const teams = part === 'teams';
  const incomplete = teams && club.people.length % club.rules.size !== 0;
  return <section className="arena-stack">
    <h3>{teams ? 'По порядку регистрации' : 'По четыре на щит'}</h3>
    {previewRoster(club,part).map(p => <div className="arena-line" key={p.id}>
      <strong>{p.name}</strong><span>{teams ? p.team : p.shield+' / '+p.face}</span></div>)}
    <button className="arena-action" disabled={incomplete} onClick={() => void send({type:'auto',part})}>
      {teams ? 'Применить составы' : 'Применить расстановку'}</button>
  </section>;
}

export function ClubRoster({club,send}:{club:Club;send:Dispatch}) {
  const [p,set] = useState(blank);
  const [teams,setTeams] = useState(club.rules.size > 1 && club.people.some(person => !person.team));
  const [shields,setShields] = useState(false);
  const editing = club.people.some(m => m.id === p.id);
  const pendingTeam = teams && club.rules.size > 1 && !editing;
  const autoShield = shields && !editing;
  function assignment(label:string,auto:boolean,change:(value:boolean)=>void) {
    return <label>{label}<select value={auto ? 'auto' : 'manual'} onChange={e => change(e.target.value === 'auto')}>
      <option value="manual">Вручную</option><option value="auto">Авто</option></select></label>;
  }
  const patch = (change:Partial<Athlete>) => set({...p,...change});
  return <><h2>Состав</h2>
    {!editing && club.rules.size > 1 && assignment('Составы команд',teams,setTeams)}
    {!editing && assignment('Расстановка по щитам',shields,setShields)}
    {pendingTeam && <AutoPreview club={club} part="teams" send={async action => {
      const ok = await send(action);
      if (ok) { setTeams(false); patch({team:''}); }
      return ok;
    }}/>}
    {autoShield && <AutoPreview club={club} part="shields" send={async action => {
      const ok = await send(action);
      if (ok) { setShields(false); patch({shield:'',face:''}); }
      return ok;
    }}/>}
    {club.people.map(person => <button key={person.id} className="arena-row" onClick={() => set(person)}>
      <strong>{person.name}{person.captain && ' · капитан'}</strong>{person.team}
      <small>{bowCategoryName(person.bow)} · Щит {person.shield || '—'} · Мишень {person.face || '—'}</small></button>)}
    <form className="tournament-form" onSubmit={async e => { e.preventDefault();
      if (await send({type:'athlete',...(pendingTeam && {pendingTeam:true as const}),person:{...p,name:p.name.trim(),team:pendingTeam ? '' : p.team.trim(),shield:autoShield ? '' : p.shield.trim(),face:autoShield ? '' : p.face.trim()}}))
        set({...blank(),team:p.team,shield:p.shield,bow:p.bow});
    }}>
      <label>Имя участника<input required maxLength={80} value={p.name} onChange={e => patch({name:e.target.value})}/></label>
      <label>Тип лука<select value={p.bow} onChange={e => patch({bow:e.target.value as Athlete['bow']})}>
        {bows.map(b => <option key={b} value={b}>{bowCategoryName(b)}</option>)}</select></label>
      {club.rules.size > 1 && !pendingTeam && <><label>Команда<input required list="club-teams" maxLength={80} value={p.team} onChange={e => patch({team:e.target.value})}/></label>
        <datalist id="club-teams">{[...new Set(club.people.map(m => m.team))].map(t => <option key={t}>{t}</option>)}</datalist>
        <label className="arena-check"><input type="checkbox" checked={p.captain} onChange={e => patch({captain:e.target.checked})}/>Капитан</label></>}
      {!autoShield && <><label>Щит<input maxLength={80} value={p.shield} onChange={e => patch({shield:e.target.value})}/></label>
      <label>Мишень на щите<input maxLength={80} value={p.face} onChange={e => patch({face:e.target.value})}/></label></>}
      <details><summary>Личная таблица очков</summary>
        <label className="arena-check"><input type="checkbox" checked={!!p.override}
          onChange={e => patch({override:e.target.checked ? club.rules.maps[p.bow] : undefined})}/>Задать для участника</label>
        {p.override && <MapEditor value={p.override} change={override => patch({override})}/>}</details>
      <button className="primary">{club.people.some(m => m.id === p.id) ? 'Сохранить участника' : 'Добавить участника'}</button>
      {club.people.some(m => m.id === p.id) && <><button type="button" onClick={() => set(blank())}>Отменить правку</button>
        <button type="button" onClick={async () => { if (await send({type:'remove',athlete:p.id})) set(blank()); }}>Убрать из состава</button></>}
    </form>
  </>;
}
