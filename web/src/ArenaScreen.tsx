import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from './TrainingChrome.tsx';
import { BottomSheet, useConfirmation } from './BottomSheet.tsx';
import { ArenaStorageError, localArenas, encode } from './arena-local.ts';
import type { LocalArena } from './arena-local.ts';
import { ArenaSetup, Plan } from './ArenaSetup.tsx';
import { ClubSetup } from './ArenaClubSetup.tsx';
import { ClubTournament } from './ArenaClub.tsx';
import { clubLibrary, newClub, sendClub, importClub } from './arena-club-local.ts';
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
export function ArenaLauncher({entries=[],onHosted,onTarget}:{onTarget?:(event:string)=>void;onHosted?:import('./competition-history.ts').OnHosted;entries?:readonly DiaryEntry[]}) {
  const [open, setOpen] = useState<'host'|'join'>();
  return <>
    <button className="arena-launch" type="button" aria-haspopup="dialog" onClick={() => setOpen('host')}>
      <Icon name="trophy" />Провести турнир
    </button>
    <button className="cup-join" type="button" aria-label="Присоединиться" aria-haspopup="dialog" onClick={()=>setOpen('join')}>
      <Icon name="group"/>Присоединиться
    </button>
    {open && <ArenaScreen directJoin={open==='join'} onTarget={onTarget} onHosted={onHosted} entries={entries} close={() => setOpen(undefined)} />}
  </>;
}

function library() {
  try { return {...localArenas().list(), club:clubLibrary()}; }
  catch { return null; }
}

export function ArenaScreen({ close,entries=[],onHosted,onTarget,attached,directJoin=false }: {
  directJoin?:boolean;
  attached?:{event:string;self:string;visible:boolean;show:()=>void};onTarget?:(event:string)=>void; onHosted?:import('./competition-history.ts').OnHosted; entries?:readonly DiaryEntry[]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [saved, setSaved] = useState(library);
  const [setup, setSetup] = useState(false);
  const [setupName,setSetupName]=useState('');
  const changed=useRef(false);
  const {ask,confirmation}=useConfirmation();
  const [clubMode,setClubMode] = useState(false);
  const [club,setClub] = useState<LocalClub|null>(()=>saved?.club.clubs.find(c=>c.log.id===attached?.event)??null);
  const active=entries.find(e=>!e.deletedAt && !e.paused && !e.practice.savedAt);
  const last=active?.practice.rounds.at(-1)?.series.at(-1);
  const [joining, setJoining] = useState(directJoin);
  const [event, setEvent] = useState<LocalArena | null>(null);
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
    if(attached || directJoin)return close();
    if (!setup && !event && !joining && !club) return close();
    if(setup && changed.current) {
      ask({title:'Выйти без создания турнира?',action:'Выйти',accept:()=>{changed.current=false;back();}});
      return;
    }
    setClub(null);
    setClubMode(false);
    setError('');
    setJoining(false);
    setEvent(null);
    setSetup(false);
    setSaved(library());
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
  const title = club ? club.state.name : event ? phases[event.state.phase] : setup ? 'Новый турнир' : joining ? 'Войти в турнир' : 'FableShot Arena';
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
  <dialog className="arena" ref={dialog} aria-label="FableShot Arena" data-testid="arena-screen"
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
          {(event || club) && <details className="arena-advanced arena-backup"><summary>Резервная копия турнира</summary>
            <button type="button" onClick={async()=>{
              setBusy(true);setError('');
              try {
                const bytes=club?arenaArchive('club',club.raw):arenaArchive('standard',encode(event!));
                await exportDocument({name:'FableShot-Arena.zip',mimeType:'application/zip',bytes});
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
                const data=publicResults((club??event!).state);
                if(format==='PDF')await exportDocument({name:'FableShot-Results.pdf',mimeType:'application/pdf',
                  bytes:await (await import('./arena-pdf.ts')).arenaPdf(data)});
                else await exportDocument({name:'FableShot-Results.json',mimeType:'application/json',
                  bytes:new TextEncoder().encode(JSON.stringify(data,null,2))});
              }catch{setError('Не удалось сохранить протокол '+format+'.');}
              finally{setBusy(false);}
            }}>Протокол {format}</button>)}
          </details>}
          {club?.state.started && <ClubRoom event={club.log.id} club={club.state} entries={entries} busy={busy} error={error}
            visible={!attached || attached.visible} send={action=>saveClub(()=>sendClub(club,action))}/>}
          {club ? <ClubTournament event={club} attached={attached?{self:attached.self,back:close}:undefined}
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
              <ClubSetup draft={{visible:clubMode,name:setupName,setName:setSetupName}}
                create={(name,rules) => void saveClub(() => newClub(name,rules))}/>
              <ArenaSetup visible={!clubMode} name={setupName} setName={setSetupName}
                create={(name, plan) => void save(() => localArenas().create(name, plan))} />
              </>
            : <>
              {saved && <button className="primary arena-create" onClick={() => {setSetupName('');changed.current=false;setSetup(true);}}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Новый турнир</button>}
              {saved && <details className="arena-advanced"><summary>Восстановить турнир</summary>
                <input type="file" accept=".zip" aria-label="Копия турнира" onChange={async e=>{
                  const file=e.target.files?.[0];e.target.value='';
                  if(!file) return;
                  try {
                    if(file.size>32*1024*1024) throw Error();
                    const item=unpackArena(new Uint8Array(await file.arrayBuffer()));
                    if(item.mode==='club') await saveClub(()=>importClub(item.raw));
                    else await save(()=>localArenas().importEvent(item.raw));
                  } catch {setError('Проверь ZIP турнира. Максимум 32 МБ.');}
                }}/>
              </details>}
              {saved && supportsLocalRoom() && <button className="arena-action" onClick={() => setJoining(true)}>
                Войти по приглашению</button>}
              {!saved && <p role="alert">Нет доступа к локальному хранилищу. Проверь разрешения браузера.</p>}
              {saved?.damaged.map(id => <p role="alert" key={id}>Турнир {id} повреждён или имеет неизвестную версию. Исходная запись сохранена.</p>)}
              {saved?.club.damaged.map(id => <p role="alert" key={id}>Не удалось прочитать клубный турнир {id}. Исходная запись сохранена.</p>)}
              {saved && <div className="arena-section-heading"><h2>Мои турниры</h2><button type="button" className="arena-icon-action" aria-label="Обновить список" onClick={() => setSaved(library())}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5M5 10a7 7 0 0 1 12-4l3 6M4 12l3 6a7 7 0 0 0 12-4"/></svg></button></div>}
              {saved && !saved.events.length && !saved.club.clubs.length && <div className="arena-empty"><Icon name="trophy"/><strong>Турниров пока нет</strong></div>}
              {saved?.club.clubs.map(item => <button key={item.log.id} className="arena-event-row" onClick={() => setClub(item)}>
                <span className="arena-event-icon"><Icon name="group"/></span><span className="arena-event-info"><strong>{item.state.name}</strong><small>Клубный · {item.state.people.length} уч.</small></span><span className="arena-status" data-done={item.state.finished}>{item.state.finished ? 'Итоги' : item.state.seeds.length && item.state.rules.format === 'combined' ? 'Дуэли' : item.state.started ? 'Квалификация' : 'Состав'}</span><Icon name="right"/></button>)}
              {saved?.events.map(item => <button key={item.state.config.arenaId} className="arena-event-row" onClick={() => setEvent(item)}>
                <span className="arena-event-icon"><Icon name="trophy"/></span><span className="arena-event-info"><strong>{item.name}</strong><small>{new Date(item.created).toLocaleDateString('ru-RU')} · {item.state.participants.length} уч.</small></span><span className="arena-status" data-done={item.state.phase === 'finalized'}>{phases[item.state.phase]}</span><Icon name="right"/>
              </button>)}
            </>}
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
