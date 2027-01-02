import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from './TrainingChrome.tsx';
import { BottomSheet, useConfirmation } from './BottomSheet.tsx';
import { ArenaStorageError, localArenas, encode } from './arena-local.ts';
import type { LocalArena } from './arena-local.ts';
import { isLocalDate } from './import-source.ts';
import { localToday } from './progress-timeline.ts';
import { ArenaSetup, Plan } from './ArenaSetup.tsx';
import { ClubSetup } from './ArenaClubSetup.tsx';
import { ClubTournament } from './ArenaClub.tsx';
import { clubLibrary, newClub, sendClub, importClub, removeClub, setClubDate } from './arena-club-local.ts';
import type { LocalClub } from './arena-club-local.ts';
import { Registration, Standings, SeedEditor } from './ArenaQualification.tsx';
import { ArenaBracket } from './ArenaBracket.tsx';
import { roster } from './arena-organizer.ts';
import { bracket, qualification } from './arena.ts';
import type { Controls } from './ArenaInput.tsx';
import { supportsLocalRoom } from './group-room-membership.ts';
import './arena.css';
import './arena-dispatch.css';
import { publicResults, arenaCsv, arenaArchive, unpackArena } from './arena-archive.ts';
import { exportDocument } from './document-export.ts';

const ArenaRoom = lazy(() => import('./ArenaRoom.tsx').then(m => ({ default: m.ArenaRoom })));
const Participant = lazy(() => import('./ArenaParticipant.tsx').then(m => ({ default: m.ArenaParticipant })));

const phases = { registration: 'Регистрация', qualification: 'Квалификация', seeded: 'Посев',
  matches: 'Дуэли', finalized: 'Итоги' };

import type { DiaryEntry } from './persistence.ts';
import { ClubRoom } from './ClubRoom.tsx';
import { athletes, eventDate, eventName, type SavedEvent } from './hosted-tournament.ts';
import { bows, personalTable, type Rules } from './arena-club.ts';
import { bowCategoryName } from './equipment.ts';
import type { Category } from './arena.ts';
import type { ArenaBow } from './arena-scoring.ts';

export function library() {
  try { return {...localArenas().list(), club:clubLibrary()}; }
  catch { return null; }
}

const displayDate=(day:string)=>day ? day.split('-').reverse().join('.') : 'Без даты';
export function EventActions({item,close,refresh,linked}:{item:SavedEvent;close:()=>void;refresh:(date?:string)=>void;linked:boolean}) {
  const name=eventName(item), initial=eventDate(item);
  const [day,setDay]=useState(initial);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const {ask,confirmation}=useConfirmation();
  async function apply(remove:boolean){
    if(busy)return;
    setBusy(true);
    setError('');
    try {
      if ('log' in item) {
        if(remove)await removeClub(item);
        else await setClubDate(item,day);
      } else {
        const store=localArenas();
        if(remove)await store.remove(item);
        else await store.setDate(item,day);
      }
      refresh(remove?undefined:day);
      close();
    } catch (cause) {
      setError(cause instanceof Error && !(cause instanceof DOMException) ? cause.message :
        'Не удалось изменить турнир. Проверь доступ к хранилищу и обнови список.');
      setBusy(false);
    }
  }
  return <BottomSheet title={name} className="arena-event-actions" startAtTop onClose={close}
    onDismissRequest={()=>{
      if(busy)return false;
      if(day===initial)return true;
      ask({title:'Не сохранять дату?',action:'Не сохранять',accept:close});
      return false;
    }}>
    <form className="arena-stack" onSubmit={e=>{e.preventDefault();if(isLocalDate(day) && day!==initial)void apply(false);}}>
      <label>Дата турнира<input type="date" required disabled={busy} value={day} onChange={e=>setDay(e.target.value)}/></label>
      {day!==initial && <button className="primary" disabled={busy || !isLocalDate(day)}>Сохранить дату</button>}
      {error && <p role="alert">{error}</p>}
      <button type="button" className="text-action tournament-danger" disabled={busy} onClick={()=>ask({
        title:linked?'Удалить данные организатора?':'Удалить турнир?',
        detail:'«'+name+'» · '+displayDate(initial)+'. Состав, сетка и результаты будут удалены с этого устройства. Личные старты и тренировки останутся. Восстановить турнир можно только из сохранённого ZIP.',
        action:'Удалить турнир',accept:()=>void apply(true)
      })}><Icon name="delete"/>Удалить турнир</button>
    </form>
    {confirmation}
  </BottomSheet>;
}

export function HostedRow({item,linked,open,actions}:{item:SavedEvent;linked:boolean;open:()=>void;actions:()=>void}) {
  const isClub='log' in item;
  const phase=isClub ? item.state.finished?'finalized':!item.state.started?'registration':
    item.state.seeds.length && item.state.rules.format==='combined'?'matches':'qualification' : item.state.phase;
  const count=isClub?item.state.people.length:item.state.participants.filter(p=>!p.exit).length;
  return <div className="arena arena-library-item" role={linked?"group":"article"}
    aria-label={eventName(item)}>
    <button type="button" className="arena-event-row" onClick={open}>
      <span className="arena-event-icon"><Icon name={isClub?'group':'trophy'}/></span>
      <span className="arena-event-info">
        <strong>{linked?'Управление':eventName(item)}</strong>
        <small>{!linked&&displayDate(eventDate(item))+' · '}{isClub?'Клубный':'Стандартный'} · {count} уч.</small>
        <span className="arena-status" data-done={phase==='finalized'}>
          {phase==='registration'?'Подготовить старт':phase==='finalized'?'Итоги':'Продолжить · '+phases[phase]}<Icon name="right"/>
        </span>
      </span>
    </button>
    <button type="button" className="arena-icon-action" aria-label="Действия с турниром" aria-haspopup="dialog"
      onClick={actions}><Icon name="more"/></button>
  </div>;
}

export type OrganizerView='host'|'both'|'join'|SavedEvent;

export function RestoreEvent({open}:{open:(event:SavedEvent)=>void}) {
  const [error,setError]=useState('');
  return <details className="tournament-link-picker cup-legacy"><summary>Восстановить турнир из ZIP</summary>
    <input type="file" accept=".zip" aria-label="Копия турнира" onChange={async e=>{
      const file=e.target.files?.[0];e.target.value='';
      if(!file)return;
      setError('');
      try {
        if(file.size>32*1024*1024)throw Error();
        const item=unpackArena(new Uint8Array(await file.arrayBuffer()));
        open(item.mode==='club'?await importClub(item.raw):await localArenas().importEvent(item.raw));
      } catch {setError('Проверь ZIP до 32 МБ. Турнир с таким же идентификатором уже может быть в списке.');}
    }}/>
    {error && <p role="alert">{error}</p>}
  </details>;
}

function Overview({item}:{item:SavedEvent}) {
  const [query,search]=useState('');
  const {people,grid}=publicResults(item.state);
  const match=(s:string)=>s.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const roster=athletes(item);
  const results=people.filter(p=>match(p.name+' '+p.team)).sort((a,b)=>(a.place??Infinity)-(b.place??Infinity)||(b.points??-1)-(a.points??-1));
  const names=new Set(results.map(r=>r.name));
  const rounds=grid.filter(r=>names.has(r.left)||names.has(r.right)||match(r.left+' '+r.right));
  return <section className="arena-stack hosted-overview">
    <input type="search" aria-label="Поиск по фамилии" placeholder="Фамилия или команда" value={query} onChange={e=>search(e.target.value)}/>
    <details><summary>Участники · {roster.length}</summary>
      {roster.filter(p=>match(p.name+('team' in p?' '+p.team:''))).map(p=><p key={p.id}>{p.name}{'team' in p&&p.team?' · '+p.team:''}</p>)}
    </details>
    <details open><summary>Квалификация</summary>
      {'log' in item && item.state.rules.size>1 ? personalTable(item.state).filter(r=>match(r.p.name+' '+r.p.team)).map(r=>
        <p key={r.p.id}>{r.p.name}<b>{r.count?r.total??'—':'—'}</b></p>):
        results.map((p,i)=><p key={i}>{p.name}<b>{p.points??'—'}</b></p>)}
    </details>
    <details><summary>Дуэли и сетка</summary>
      {rounds.map((r,i)=><p key={i}><span>{r.round} · {r.left} — {r.right}</span><b>{r.score||'—'}</b></p>)}
      {!rounds.length&&<small>{grid.length?'Нет совпадений':'Сетка ещё не сформирована'}</small>}
    </details>
    <details><summary>Результаты</summary>
      {results.filter(p=>p.place).map((p,i)=><p key={i}>{p.name}<b>{p.place} место</b></p>)}
      {!results.some(p=>p.place)&&<small>{people.some(p=>p.place)?'Нет совпадений':'Итоги ещё не подведены'}</small>}
    </details>
    {!roster.length?<small>Состав пока пуст</small>:!results.length&&!rounds.length&&<small>Нет совпадений</small>}
  </section>;
}

export function ArenaScreen({ close,entries=[],onHosted,onTarget,attached,view,link,initialName,personalId }: {
  view?:OrganizerView; initialName?:string; personalId?:string;
  link?:(event:SavedEvent,id?:string)=>Promise<boolean>;
  attached?:{event:string;self:string;visible:boolean;show:()=>void};onTarget?:(event:string)=>void; onHosted?:import('./competition-history.ts').OnHosted; entries?:readonly DiaryEntry[]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const selected=typeof view==='object'?view:undefined;
  const [overview,setOverview]=useState(false);
  const [ownName,setOwnName]=useState(initialName?.slice(0,80)??'');
  const [createdSelf,setCreatedSelf]=useState<string>();
  const selfId=personalId??createdSelf;
  const [bow,setBow]=useState<ArenaBow>('barebow');
  const [setup, setSetup] = useState(view==='host'||view==='both');
  const [setupName,setSetupName]=useState('');
  const [day,setDay]=useState(localToday);
  const changed=useRef(false);
  const {ask,confirmation}=useConfirmation();
  const [clubMode,setClubMode] = useState(false);
  const [club,setClub] = useState<LocalClub|null>(()=>selected && 'log' in selected?selected:
    attached?library()?.club.clubs.find(c=>c.log.id===attached.event)??null:null);
  const active=entries.find(e=>!e.deletedAt && !e.paused && !e.practice.savedAt);
  const last=active?.practice.rounds.at(-1)?.series.at(-1);
  const joining=view==='join';
  const [event, setEvent] = useState<LocalArena | null>(selected && !('log' in selected)?selected:null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    const node = dialog.current!;
    if(attached && !attached.visible)return;
    node.showModal();
    return () => node.close();
  }, [attached?.visible]);

  function back() {
    if (busy) return;
    if(setup && changed.current) {
      ask({title:'Выйти без создания турнира?',action:'Выйти',accept:()=>{changed.current=false;back();}});
      return;
    }
    close();
  }

  async function create(name:string,options:{rules:Rules}|{plan:Omit<Category,'arenaId'|'categoryId'|'organizerId'>}) {
    if(!isLocalDate(day))return setError('Укажи дату турнира.');
    const self=ownName.trim();
    if(view==='both' && !self)return setError('Введи своё имя для списка участников.');
    const id=crypto.randomUUID();
    async function register(item:SavedEvent) {
      if(view!=='both')return item;
      let updated=item;
      try {
        updated='log' in item?await sendClub(item,{type:'athlete',person:{id,name:self,bow,team:'',captain:false,shield:'',face:''},
          ...(item.state.rules.size>1 && {pendingTeam:true})}):await localArenas().send(item,{type:'register',entrant:{id,name:self}});
        if(!await link?.(updated,id))throw Error();
        setCreatedSelf(id);
      } catch {setError('Турнир создан. Проверь состав и выбери себя в «Моё выступление».');}
      return updated;
    }
    if('rules' in options)await saveClub(async()=>await register(await newClub(name,options.rules,localStorage,day)) as LocalClub);
    else await save(async()=>await register(await localArenas().create(name,options.plan,day)) as LocalArena);
  }

  async function save(change: () => Promise<LocalArena>) {
    if (busy) return null;
    setBusy(true);
    setError('');
    try {
      const updated = await change();
      setEvent(updated);
      if(event && event.state.config.arenaId===updated.state.config.arenaId && event.state.phase!=='finalized' && updated.state.phase==='finalized' && updated.state.series.length && onHosted) {
        if(!await onHosted({event:updated.state.config.arenaId,name:updated.name,version:updated.state.version,finished:true})) setError('Турнир сохранён. Не удалось записать достижение.');
      }
      setSetup(false);
      return updated.state;
    } catch (cause) {
      setError(cause instanceof ArenaStorageError ? cause.message : setup
        ? 'Не удалось создать турнир. Проверь условия и доступ к хранилищу.'
        : 'Изменение не принято. Проверь данные и текущий этап турнира.');
      return null;
    } finally { setBusy(false); }
  }
  async function saveClub(change:()=>Promise<LocalClub>) {
    if (busy) return false;
    setBusy(true);
    setError('');
    try {
      const updated=await change();
      setClub(updated);setSetup(false);
      if(club && club.log.id===updated.log.id && club.state.finished!==updated.state.finished && onHosted &&
          (!updated.state.finished || updated.state.cards.length || updated.state.aggregates?.length || updated.state.results?.length)) {
        if(!await onHosted({event:updated.log.id,name:updated.state.name,version:updated.log.audit.length,finished:updated.state.finished})) setError('Турнир сохранён. Не удалось записать достижение.');
      }
      return true;
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Не удалось сохранить турнир.'); return false; }
    finally { setBusy(false); }
  }
  const current=club??event;
  const title = club ? club.state.name : event ? phases[event.state.phase] : setup ? 'Новый турнир' : joining ? 'Войти в турнир' : 'Организатор';
  return <>{attached && !attached.visible && club && !club.state.finished && <div className="arena target-tournament">
    <div className="arena-role" role="group" aria-label="Роль">
      <button type="button" aria-pressed="true" aria-label="Моя стрельба"><Icon name="target"/></button>
      <button type="button" aria-label="Турнир" aria-pressed="false" onClick={()=>attached.show()}>
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M2 3h7v7H2m7-3.5h6v11H9M2 14h7v7H2m13-9h7"/>
        </svg>{!!club.state.received?.some(c=>c.conflict) && <sup>{club.state.received.filter(c=>c.conflict).length}</sup>}</button>
    </div>
    {error && <small role="alert">{error}</small>}
  </div>}
  <dialog className="arena" ref={dialog} aria-label={title} data-testid="arena-screen"
    onCancel={e => { if (e.target === e.currentTarget) { e.preventDefault(); back(); } }}>
    <div className="conditions-page">
      <header className="topbar">
        <button type="button" className="icon-button" aria-label="Назад" disabled={busy} onClick={back}><Icon name="back" /></button>
        <h1>{title}</h1>
        {event && <small>{busy ? 'Сохранение…' : 'На устройстве · v' + event.state.version}</small>}
      </header>
      {confirmation}
      {error && <p className="arena-error" role="alert">{error}</p>}
      <div className="conditions-content" key={title} data-arena-page={setup ? 'setup' : club || event ? 'event' : joining ? 'joining' : 'library'}>
        <fieldset className="arena-stack arena-content" disabled={busy}
          onChange={()=>{if(setup) changed.current=true;}}
          onClick={e=>{if(setup && (e.target as Element).closest('.arena-add,.arena-round-remove,.choice-picker-options button')) changed.current=true;}}>
          {current && !attached && <>
            <div className="arena-mode-switch" role="group" aria-label="Раздел турнира">
              <button type="button" aria-pressed={!overview} onClick={()=>setOverview(false)}>Управление</button>
              <button type="button" aria-pressed={overview} onClick={()=>setOverview(true)}>Обзор</button>
            </div>
            {overview && <Overview item={current}/>}
            {link && (selfId || !!athletes(current).length) && (overview || !selfId) && <button className="arena-action" type="button" onClick={()=>void link(current)}>
              {selfId?'Связь с дневником · '+(athletes(current).find(p=>p.id===selfId)?.name??'Выбрать заново'):'Моё выступление'}
            </button>}
          </>}
          <div className="arena-stack hosted-controls" hidden={overview}>
          {(event || club) && <details className="arena-advanced arena-backup"><summary>Резервная копия турнира</summary>
            <button type="button" onClick={async()=>{
              setBusy(true);setError('');
              try {
                const bytes=club?arenaArchive('club',club.raw):arenaArchive('standard',encode(event!));
                await exportDocument({name:'FableShot-Tournament.zip',mimeType:'application/zip',bytes});
              } catch {setError('Не удалось сохранить копию турнира.');}
              finally {setBusy(false);}
            }}>Сохранить ZIP с составами и результатами</button>
            <button type="button" onClick={async()=>{
              try {await exportDocument({name:'FableShot-Results.csv',mimeType:'text/csv',bytes:arenaCsv((club??event!).state)});}
              catch {setError('Не удалось сохранить таблицу.');}
            }}>Экспорт таблицы CSV</button>
            {(['PDF','JSON'] as const).map(format=><button key={format} type="button" onClick={async()=>{
              setBusy(true);setError('');
              try {
                const item=club??event!;
                const data=publicResults(item.state,eventDate(item),eventName(item));
                if(format==='PDF')await exportDocument({name:'FableShot-Results.pdf',mimeType:'application/pdf',
                  bytes:await (await import('./arena-pdf.ts')).arenaPdf(data)});
                else await exportDocument({name:'FableShot-Results.json',mimeType:'application/json',
                  bytes:new TextEncoder().encode(JSON.stringify(data,null,2))});
              }catch{setError('Не удалось сохранить протокол '+format+'.');}
              finally{setBusy(false);}
            }}>Протокол {format}</button>)}
          </details>}
          </div>
          {club?.state.started && <ClubRoom event={club.log.id} club={club.state} entries={entries} busy={busy} error={error}
            visible={!overview && (!attached || attached.visible)} send={action=>saveClub(()=>sendClub(club,action))}/>}
          <div className="arena-stack hosted-controls" hidden={overview}>
          {club ? <ClubTournament event={club} linkedSelf={selfId} attached={attached?{self:attached.self,back:close}:undefined}
            target={active && last && (onTarget || attached)?{training:active.id,first:active.practice.rounds.reduce((n,r)=>n+r.series.length,0),open:()=>attached?close():onTarget!(club.log.id)}:undefined} send={action => saveClub(() => sendClub(club,action))}/> : event ? <>
            {supportsLocalRoom() && <Suspense fallback={null}><ArenaRoom event={event} save={save} /></Suspense>}
            <Tournament event={event} error={error} busy={busy}
              send={action => save(() => localArenas().send(event, action))} />
          </>
            : joining ? <Suspense fallback={<p>Открываем комнату…</p>}><Participant /></Suspense>
            : setup ? <>
              <div className="arena-mode-switch" role="group" aria-label="Правила турнира">
                <button type="button" aria-pressed={!clubMode} onClick={() => setClubMode(false)}>Стандартный</button>
                <button type="button" aria-pressed={clubMode} onClick={() => setClubMode(true)}>Клубный</button>
              </div>
              <label className="arena-create-day">Дата турнира<input type="date" required value={day} onChange={e=>{setDay(e.target.value);setError('');}}/></label>
              {view==='both' && <><label>Моё имя<input required maxLength={80} value={ownName} onChange={e=>setOwnName(e.target.value)}/></label>
                {clubMode && <label>Мой лук<select value={bow} onChange={e=>setBow(e.target.value as ArenaBow)}>
                  {bows.map(b=><option key={b} value={b}>{bowCategoryName(b)}</option>)}</select></label>}</>}
              <ClubSetup draft={{visible:clubMode,name:setupName,setName:setSetupName}}
                create={(name,rules)=>void create(name,{rules})}/>
              <ArenaSetup visible={!clubMode} name={setupName} setName={setSetupName}
                create={(name,plan)=>void create(name,{plan})}/>
              </>
            : <p role="alert">Турнир недоступен.</p>}
          </div>
        </fieldset>
      </div>
    </div>
  </dialog></>;
}

function Tournament({ event, ...actions }: { event: LocalArena } & Omit<Controls, 'state'>) {
  const [finishing, setFinishing] = useState(false);
  const { state } = event;
  const { phase, participants, config, result } = state;
  const controls = { ...actions, state };
  const name = roster(state);
  const active = participants.filter(p => !p.exit);
  const enough = active.length >= (config.mode === 'qualification' ? 1 : 2);
  const confirmed = enough && active.every(p => p.confirmedAtVersion);
  const done = phase === 'qualification' ? confirmed && config.mode === 'qualification'
    : phase === 'matches' && bracket(state).matches.every(m => m.winner);
  return <>
    <section className="tournament-card">
      <header><Icon name="trophy" /><h2>{event.name}</h2></header>
      <small>{displayDate(eventDate(event))}</small>
      <Plan config={config} />
    </section>
    {result && <section className="arena-stack arena-results" data-testid="arena-places">
      <h2>Итоговые места</h2>
      {result.places.map(p => <div key={p.id} className="arena-line arena-place" data-place={p.place}>
        <b>{p.place}</b><strong>{name(p.id)}</strong>
        {config.mode === 'qualification' && <span>{result.qualification.find(row => row.id === p.id)?.total} очк.</span>}
      </div>)}
      <small>Результаты зафиксированы · версия {result.version}</small>
    </section>}
    {phase === 'registration' && <Registration {...controls} enough={enough} />}
    {phase === 'qualification' && <>
      <Standings {...controls} rows={qualification(state)} />
      {!enough && <p role="alert">Для продолжения недостаточно участников. Создай новый турнир с полным составом.</p>}
    </>}
    {phase === 'qualification' && confirmed && config.mode === 'combined' &&
      <SeedEditor {...controls} key={state.version} />}
    {phase === 'seeded' && <button className="primary" onClick={() => actions.send({ type: 'start-matches' })}>Начать дуэли</button>}
    {state.seeds.length > 0 && <ArenaBracket {...controls} />}
    {phase !== 'registration' && phase !== 'qualification' && config.mode !== 'duels' &&
      <details><summary>Квалификация</summary><Standings {...controls} rows={qualification(state)} /></details>}
    {done && <button className="primary" onClick={() => setFinishing(true)}>Завершить турнир</button>}
    {done && finishing && <BottomSheet title="Зафиксировать итоговые места?" onClose={() => setFinishing(false)}>
      <div className="arena-stack">
        <p>После завершения изменить результаты нельзя. Турнир останется в списке на этом устройстве.</p>
        {actions.error && <p role="alert">{actions.error}</p>}
        <button className="primary" onClick={() => actions.send({ type: 'finalize' })}>Подтвердить итоги</button>
        <button className="arena-action" onClick={() => setFinishing(false)}>Вернуться</button>
      </div>
    </BottomSheet>}
  </>;
}
