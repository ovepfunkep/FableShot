import { useRef, useState } from 'react';
import { clubStartIssue, bows, compoundExample, defaultRules, identity, marks, previewRoster } from './arena-club.ts';
import type { Action, Athlete, Club, Mapping, Rules } from './arena-club.ts';
import { bowCategoryName } from './equipment.ts';
import { scoreColor } from './score-appearance.ts';
import { useConfirmation } from './BottomSheet.tsx';
import { Icon } from './TrainingChrome.tsx';
export type Dispatch = (action:Action)=>Promise<boolean>;

function Quantity({label,short,value,min=1,max=30,change}:{label:string;short?:string;value:number;min?:number;max?:number;change:(n:number)=>void}) {
  return <label>{short ?? label}<input aria-label={label} required type="number" inputMode="numeric" min={min} max={max} value={Number.isNaN(value) ? '' : value}
    onChange={e => change(e.target.valueAsNumber)}/></label>;
}
function MapEditor({value,change}:{value:Mapping;change:(m:Mapping)=>void}) {
  return <div className="arena-map-grid">{marks.map(mark => {
    const points = mark === 'M' ? 0 : mark === 'X' ? 10 : Number(mark);
    return <label key={mark} className="arena-map-cell"><span className="arena-mark-chip" style={{background:scoreColor(points),color:[0,3,4].includes(points) ? '#fff' : '#111811'}}>{mark}</span><span aria-hidden="true">→</span>
      <input aria-label={'Очки за '+mark} required type="number" inputMode="numeric" min="0" max="10" value={Number.isNaN(value[mark]) ? '' : value[mark]} disabled={mark === 'M'}
        onChange={e => change({...value,[mark]:e.target.valueAsNumber})}/></label>;
  })}</div>;
}

export function ClubSetup({create,current,draft}:{create:(name:string,rules:Rules)=>void;current?:Club;
  draft?:{name:string;setName:(s:string)=>void;visible:boolean}}) {
  const [rules,setRules] = useState(current?.rules ?? defaultRules);
  if(draft && !draft.visible) return null;
  const name=current?.name??draft?.name??'';
  function patch(change:Partial<Rules>) { setRules({...rules,...change}); }
  return <form className="tournament-form arena-setup" onSubmit={e => { e.preventDefault(); create(name.trim(),rules); }}>
    <section className="arena-form-section">
      <label>Название турнира<input required readOnly={!!current} placeholder="Например, Кубок клуба" maxLength={80} value={name} onChange={e => draft?.setName(e.target.value)}/></label>
      <div className="arena-form-fields">
        <label>Участники<select disabled={!!current?.people.length} value={rules.size} onChange={e => patch({size:Number(e.target.value)})}>
          <option value="1">Личный зачёт</option><option value="2">Команды · 2</option><option value="3">Команды · 3</option></select></label>
        <label>Формат<select value={rules.format} onChange={e => patch({format:e.target.value as Rules['format']})}>
          <option value="combined">Квал. + дуэли</option><option value="qualification">Квалификация</option></select></label>
      </div>
    </section>
    <section className="arena-form-section">
      <h2>Квалификация</h2>
      <div className="arena-form-fields">
        <Quantity label="Разминочных серий" short="Разминка, серий" min={0} max={20} value={rules.warmups} change={warmups => patch({warmups})}/>
        <Quantity label="Серий квалификации" short="Зачётных серий" value={rules.ends} change={ends => patch({ends})}/>
        <Quantity label="Стрел на участника в серии" short="Стрел / участник" value={rules.arrows} change={arrows => patch({arrows})}/>
        <Quantity label="Время серии, с" short="Время, с" max={3600} value={rules.seconds} change={seconds => patch({seconds})}/>
      </div>
    </section>
    <details className="arena-advanced"><summary data-testid="arena-advanced">Расширенные настройки</summary>
      {rules.format === 'combined' && <fieldset className="arena-form-section tournament-fields"><legend>Дуэли</legend>
        <div className="arena-presets tournament-wide">
          <button type="button" aria-pressed={rules.scoring==='sets' && rules.duelEnds===3 && rules.duelArrows===2 && rules.duelSeconds===90 && rules.tie==='decision'} onClick={() => patch({scoring:'sets',duelEnds:3,duelArrows:2,duelSeconds:90,tie:'decision'})}>
            <strong>Короткая</strong><small>3 × 2 · 90 с</small></button>
          <button type="button" aria-pressed={rules.scoring==='total' && rules.duelEnds===4 && rules.duelArrows===2 && rules.duelSeconds===120 && rules.tie==='decision'} onClick={() => patch({scoring:'total',duelEnds:4,duelArrows:2,duelSeconds:120,tie:'decision'})}>
            <strong>На сумму</strong><small>4 × 2 · 120 с</small></button>
        </div>
        <label>Подсчёт<select value={rules.scoring} onChange={e => patch({scoring:e.target.value as Rules['scoring']})}>
          <option value="total">Сумма</option><option value="sets">Сеты (2/1/0)</option></select></label>
        <Quantity label="Серий дуэли" value={rules.duelEnds} change={duelEnds => patch({duelEnds})}/>
        <Quantity label="Стрел на участника в дуэли за серию" short="Стрел / участник" value={rules.duelArrows} change={duelArrows => patch({duelArrows})}/>
        <Quantity label="Время серии дуэли, с" short="Время, с" max={3600} value={rules.duelSeconds} change={duelSeconds => patch({duelSeconds})}/>
        <label className="tournament-wide">При равенстве<select value={rules.tie} onChange={e => patch({tie:e.target.value as Rules['tie']})}>
          <option value="decision">Решение судьи</option><option value="seed">Выше в посеве</option></select></label>
      </fieldset>}
      {bows.map(bow => <details className="arena-score-map" key={bow}><summary data-testid={'arena-score-map-'+bow}>Турнирные очки · {bowCategoryName(bow)}</summary>
        {bow === 'compound' && <button className="arena-action" type="button" onClick={() => patch({maps:{...rules.maps,compound:compoundExample}})}>
          Клубный пример · вне жёлтого 0, 9 → 9, 10 → 9, X → 10</button>}
        <Quantity label={'Коэффициент, % · '+bowCategoryName(bow)} max={1000} value={rules.coefficients?.[bow]??100}
          change={value=>patch({coefficients:{...rules.coefficients,[bow]:value}})}/>
        <MapEditor value={rules.maps[bow]} change={m => patch({maps:{...rules.maps,[bow]:m}})}/>
        <button className="arena-add" type="button" onClick={() => patch({maps:{...rules.maps,[bow]:identity}})}>Вернуть обычные очки</button>
      </details>)}
    </details>
    <div className="arena-form-footer"><button className="primary" disabled={!name.trim()}>{current ? 'Сохранить правила' : 'Создать клубный турнир'}</button></div>
  </form>;
}

const blank = ():Athlete => ({id:crypto.randomUUID(),name:'',team:'',bow:'recurve',shield:'',face:'',captain:false});
export function AutoPreview({club,part,send}:{club:Club;part:'teams'|'shields';send:Dispatch}) {
  if (!club.people.length) return null;
  const teams = part === 'teams';
  const incomplete = teams && club.people.length % club.rules.size !== 0;
  return <section className="arena-stack arena-preview">
    <h3>{teams ? 'Составы по порядку регистрации' : 'По четыре на щит'}</h3>
    {previewRoster(club,part).map(p => <div className="arena-line" key={p.id}>
      <strong>{p.name}</strong><span>{teams ? p.team : p.shield+' / '+p.face}</span></div>)}
    <button className="arena-action" disabled={incomplete} onClick={() => void send({type:'auto',part})}>
      {teams ? 'Применить составы' : 'Применить расстановку'}</button>
  </section>;
}

export function ClubRoster({club,send,editingRules}:{club:Club;send:Dispatch;editingRules:boolean}) {
  const {ask,confirmation}=useConfirmation();
  const [p,set] = useState(blank);
  const form = useRef<HTMLFormElement>(null);
  const [teams,setTeams] = useState(club.rules.size > 1 && club.people.some(person => !person.team));
  const [shields,setShields] = useState(false);
  const editing = club.people.some(m => m.id === p.id);
  const pending=editingRules?'Заверши настройку правил.':editing?'Сохрани участника или отмени правку.':
    p.name.trim()?'Добавь участника или очисти поле имени.':'';
  const issue=pending || clubStartIssue(club);
  const individualIssue=pending || clubStartIssue(club,true);
  function individualStart(){
    const start=()=>void send({type:'individualStart'});
    if(club.people.some(p=>p.team || p.captain))ask({title:'Начать без команд?',
      detail:'Текущие составы и капитаны будут сброшены. После квалификации можно собрать команды заново.',
      action:'Начать без команд',accept:start});
    else start();
  }
  const pendingTeam = teams && club.rules.size > 1 && !editing;
  const autoShield = shields && !editing;
  function assignment(label:string,auto:boolean,change:(value:boolean)=>void) {
    return <label>{label}<select value={auto ? 'auto' : 'manual'} onChange={e => change(e.target.value === 'auto')}>
      <option value="manual">Вручную</option><option value="auto">Авто</option></select></label>;
  }
  const patch = (change:Partial<Athlete>) => set({...p,...change});
  const assigned=club.people.filter(person=>person.shield);
  const teamsReady=club.people.filter(person=>person.team);
  return <><div className="arena-team-meter">
    <span><small>Участники</small><b>{club.people.length}</b></span>
    {club.rules.size>1 && <span><small>В командах</small><b>{teamsReady.length}</b></span>}
    <span><small>Со щитом</small><b>{assigned.length}</b></span>
  </div>
    {confirmation}
    <div className="arena-launch-step">
      <small role="status">{issue || 'Состав готов. После старта регистрация закроется.'}</small>
      <button className="primary" disabled={!!issue} onClick={()=>void send({type:'start'})}>Начать квалификацию</button>
      {club.rules.size>1 && !individualIssue && <button type="button" className="text-action" onClick={individualStart}>Личная квалификация до формирования команд</button>}
    </div>
    {!editing && <div className="arena-form-fields arena-form-section">
      {club.rules.size > 1 && assignment('Составы команд',teams,setTeams)}
      {assignment('Расстановка по щитам',shields,setShields)}
    </div>}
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
    <form ref={form} className="tournament-form arena-form-section arena-roster-form" onSubmit={async e => { e.preventDefault();
      if (await send({type:'athlete',...(pendingTeam && {pendingTeam:true as const}),person:{...p,name:p.name.trim(),team:pendingTeam ? '' : p.team.trim(),shield:autoShield ? '' : p.shield.trim(),face:autoShield ? '' : p.face.trim()}}))
        set({...blank(),team:p.team,shield:p.shield,bow:p.bow});
    }}>
      <label>Имя участника<input required maxLength={80} value={p.name} onChange={e => patch({name:e.target.value})}/></label>
      <div className="arena-form-fields"><label>Тип лука<select value={p.bow} onChange={e => patch({bow:e.target.value as Athlete['bow']})}>
        {bows.map(b => <option key={b} value={b}>{bowCategoryName(b)}</option>)}</select></label>
      {club.rules.size > 1 && !pendingTeam && <><label>Команда<input required list="club-teams" maxLength={80} value={p.team} onChange={e => patch({team:e.target.value})}/></label>
        <datalist id="club-teams">{[...new Set(club.people.map(m => m.team))].map(t => <option key={t}>{t}</option>)}</datalist>
        <label className="arena-check tournament-wide"><input type="checkbox" checked={p.captain} onChange={e => patch({captain:e.target.checked})}/>Капитан</label></>}
      {!autoShield && <><label>Щит<input maxLength={80} value={p.shield} onChange={e => patch({shield:e.target.value})}/></label>
      <label>Мишень на щите<input maxLength={80} value={p.face} onChange={e => patch({face:e.target.value})}/></label></>}</div>
      <details className="arena-advanced"><summary>Личная таблица очков</summary>
        <label>Личный коэффициент, %<input type="number" min={1} max={1000} placeholder={String(club.rules.coefficients?.[p.bow]??100)} value={p.coefficient ?? ''}
          onChange={e=>patch({coefficient:e.target.value?Number(e.target.value):undefined})}/></label>
        <label className="arena-check"><input type="checkbox" checked={!!p.override}
          onChange={e => patch({override:e.target.checked ? club.rules.maps[p.bow] : undefined})}/>Задать для участника</label>
        {p.override && <MapEditor value={p.override} change={override => patch({override})}/>}</details>
      <button className="primary">{club.people.some(m => m.id === p.id) ? 'Сохранить участника' : 'Добавить участника'}</button>
      {club.people.some(m => m.id === p.id) && <><button type="button" onClick={() => set(blank())}>Отменить правку</button>
        <button type="button" onClick={async () => { if (await send({type:'remove',athlete:p.id})) set(blank()); }}>Убрать из состава</button></>}
    </form>
    {club.people.length > 0 && <div className="arena-roster-list">
    {club.people.map(person => <button key={person.id} className="arena-row arena-person-row" onClick={() => {set(person);form.current?.scrollIntoView({block:'start'});}}>
      <strong>{person.name}{person.captain && ' · капитан'}</strong>{person.team}
      <small>{bowCategoryName(person.bow)}{person.shield && ' · Щит '+person.shield+' / '+(person.face || '—')}</small><Icon name="right"/></button>)}
    </div>}
  </>;
}
