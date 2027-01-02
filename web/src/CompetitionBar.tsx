import { ShootOff } from './ShootOff.tsx';
import { receivedTie } from './contest.ts';
import { createPortal } from 'react-dom';
import type { RoomHistory } from './group-leaderboard.ts';
import { roomShotLabel } from './group-leaderboard.ts';
import {roomMail,paired,type Letter,type Mailbox} from './contest.ts';
import {enqueue,flushLetters,pendingLetters} from './contest-outbox.ts';
import {loadRoomMembership,roomSnapshot} from './group-room-membership.ts';
import {readRoomHistory} from './group-leaderboard.ts';
import {useEffect, useEffectEvent, useRef, useState } from 'react';
import { BottomSheet, useConfirmation } from './BottomSheet.tsx';
import { DuelHistory, DuelSheet, stageScore } from './DuelSheet.tsx';
import { DuelKeypad, LiveBoard } from './LiveBoard.tsx';
import { advanceSeries, currentSeries, type Practice } from './practice.ts';
import { duelFormats, earlyFinish, endValue, keepDuelRevision, type DuelEnd, type Outcome } from './duel.ts';
import { endSparring, hasMatchData, qualification, type Goal, type Sparring } from './competition-practice.ts';
import { matchingRankExercises, RANK_REVISION, type RankCategory } from './sport-ranks.ts';
import { linkedScores, type TournamentStage } from './tournament-stages.ts';
import './tournaments.css';
import './competition-live.css';

function withRoom(m:Sparring,room?:RoomHistory):Sparring {
  const b=m.remote;
  if(!b?.offer || !m.duel || !room) return m;
  const ends=m.duel.ends.map((r,i)=>{
    if (i>=m.seriesIds.length) return r;
    const shots=room.series.find(s=>s.entryId===b.device && s.ordinal===b.first+i)?.result?.scores;
    return !r.them && !r.outcome && shots?.length===3?{...r,them:[...shots].map(roomShotLabel).join(' ')}:r;
  });
  return ends.some((r,i)=>r!==m.duel!.ends[i]) ? {...m,duel:{...m.duel,ends}} : m;
}

export function CompetitionBar({ pastId,goalSlot,room:saved,device,openRoom,linked,practice, stages, category, hidden, update, reviseStage }: {
  pastId?:number; goalSlot?:HTMLElement|null; reviseStage:(before:TournamentStage,after:TournamentStage)=>Promise<boolean>;
  openRoom?:()=>void; linked:boolean; room?:RoomHistory; device?:string; practice: Practice; stages: TournamentStage[]; category: RankCategory | null; hidden: boolean;
  update: (fn: (p: Practice) => Practice) => Promise<boolean>;
}) {
  const [open,setOpen] = useState<'goal'|'match'>();
  const [keypad,setKeypad]=useState<number>();
  const {ask,confirmation}=useConfirmation();
  const initialDraft=useRef<Sparring|undefined>(undefined);
  const [source,setSource]=useState<TournamentStage>();
  function editMatch(m:Sparring,stage?:TournamentStage) {
    setProblem('');
    setSource(stage);
    initialDraft.current=m;
    setDraft(m);
  }
  const [draft,setDraft] = useState<Sparring>();
  const [busy,setBusy] = useState(false);
  const [problem,setProblem]=useState('');
  const q = linked || practice.goal ? qualification(practice, stages) : null;
  const matches = practice.sparrings ?? [];
  const previous = pastId===undefined?undefined:matches.find(m=>m.seriesIds.includes(pastId));
  const official = pastId===undefined || previous ? undefined :
    stages.find(s=>s.kind==='duel' && s.seriesIds.includes(pastId) && !s.additional?.length && !s.tripleSizes && !s.joined?.length);
  const active = pastId===undefined?matches.find(m => m.active):previous??(official?{...official,active:false}:undefined);
  const all = practice.rounds.flatMap(r => r.series);
  const [live,setLive]=useState<RoomHistory>();
  const [mail,setMail]=useState<Mailbox>();
  const [status,setStatus]=useState('');
  const room=live??saved;
  const pairs=device?paired(mail??[],device):[];
  const first=draft?Math.max(1,1+all.filter(s=>s.shots.length && s.id<draft.seriesIds[0]).length):1;
  const receive=useEffectEvent((history?:RoomHistory)=>{
    if (pastId!==undefined || !active || withRoom(active,history)===active || draft || keypad!==undefined) return;
    void update(p=>{
      const match=p.sparrings?.at(-1);
      if (!match?.active || match.id!==active.id) return p;
      const next=withRoom(match,history);
      return next===match?p:{...p,sparrings:[...p.sparrings!.slice(0,-1),next]};
    });
  });
  useEffect(()=>{ receive(live); },[live,draft,keypad]);
  useEffect(()=>{
    if(!device) return;
    let cancelled=false,running=false;
    const id=device;
    async function refresh(){
      if(running || document.visibilityState!=='visible') return;
      running=true;
      try {
        const membership=loadRoomMembership(id);
        if(!membership) return;
        const snapshot=await roomSnapshot(membership.invitation);
        if(cancelled)return;
        const messages=roomMail(snapshot);
        setLive(readRoomHistory(snapshot));setMail(messages);
        if(messages) await flushLetters(id);
        if(!cancelled)setStatus(messages?'':'Комната поддерживает только обмен сериями');
      } catch {if(!cancelled)setStatus('Нет связи · повторю автоматически');}
      finally {running=false;}
    }
    void refresh();
    const timer=setInterval(refresh,4500);
    return ()=>{cancelled=true;clearInterval(timer);};
  },[device]);
  function post(letter:Letter) {
    if(!device)return;
    try {
      enqueue(device,letter);setStatus('На устройстве');
      void flushLetters(device).then(()=>setStatus(pendingLetters(device).length?'На устройстве':'Отправлено')).catch(()=>setStatus('На устройстве · ждём связь'));
    } catch {setStatus('Не удалось записать команду');}
  }
  const incoming=pairs.filter(p=>p.incoming && !p.accepted);
  const liveMatch=active && withRoom(active,room);
  const score = liveMatch && stageScore(liveMatch,all);
  const end=active && pastId!==undefined?active.seriesIds.indexOf(pastId)+1:active?.seriesIds.length??0;
  const shots=all.at(-1)?.shots??[];
  const previousSeries=all.filter(s=>s.shots.length).at(-1);
  const recent=!active && !hidden && !shots.length && previousSeries
    ? [...matches,...stages].find(m=>m.kind==='duel' && !m.additional?.length && m.seriesIds.includes(previousSeries.id)) : undefined;
  const lastResult=recent && stageScore(recent,all);
  const summary=lastResult?.state==='complete'?lastResult.message+' · '+lastResult.score.join(':')
    :lastResult?.state==='tie'?'Нужна перестрелка':lastResult?.state==='conflict'?'Сверить дуэль'
    :lastResult?.winner?lastResult.message:recent?.result?'Итог · '+recent.result:'';
  const needsTie=lastResult?.state==='tie';
  const showSummary=!!summary;
  const previousActive=useRef(active?.id);
  const [finished,setFinished]=useState<string>();
  useEffect(()=>{
    // Reopening, importing and amending closed matches do not create a finish.
    setFinished(previousActive.current && previousActive.current===recent?.id && !active && lastResult?.state==='complete'?
      previousActive.current:undefined);
    previousActive.current=active?.id;
  },[active?.id,recent?.id,lastResult?.state]);
  const tied = hidden || pastId!==undefined ? undefined : score?.state==='tie'?liveMatch:needsTie?recent:undefined;
  const tieDuel=tied?.duel;
  const attempts=tieDuel?.attempts??[];
  const previousAttempt=attempts.at(-1);
  const unfinished=previousAttempt && !previousAttempt.decision && (!previousAttempt.us || !previousAttempt.them);
  const attemptIndex=attempts.length-(unfinished?1:0);
  const quickTie=tied && tieDuel && duelFormats[tieDuel.format].tieArrows===1 && attemptIndex<100;
  const tieKey=quickTie?tied.id+'-'+attemptIndex:'';
  const [closedTie,setClosedTie]=useState('');
  const remote=tied && matches.find(m=>m.id===tied.id)?.remote;
  const received=remote?.offer?receivedTie(mail??[],remote.device,remote.offer,attemptIndex):undefined;
  function openMatch() {
    setProblem('');
    if(active) editMatch(withRoom(active,room),official);
    else if(recent && needsTie) {
      // Back from an unresolved tie still offers a new match or a rematch.
      setOpen('match');
      const match=matches.find(m=>m===recent);
      if(match) editMatch(withRoom(match,room));
      else editMatch({...recent,active:false},recent);
    } else if(!matches.length && !openRoom && !device && !recent) begin();
    else setOpen('match');
  }
  const conditions=q?.conditions??all.find(s=>!matches.some(m=>m.seriesIds.includes(s.id)))?.conditions;
  const exercises = category && conditions && (!q || q.compatible) ? matchingRankExercises(conditions,category) : [];
  const goal = practice.goal;
  const applicable = !goal?.exercise || goal.revision === RANK_REVISION && exercises.some(e => e.id === goal.exercise &&
    goal.volume===e.arrows && e.thresholds.some(t=>t.score===goal.points && t.label===goal.rank));
  async function persist(write:()=>Promise<boolean>) {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      if (await write()) { setOpen(undefined); setDraft(undefined); setKeypad(undefined); }
      else setProblem('Не удалось сохранить. Проверь данные и повтори.');
    }
    finally { setBusy(false); }
  }
  function save(change: (p:Practice)=>Practice) { return persist(()=>update(change)); }
  function target(goal?: Goal) { void save(p => ({ ...p, goal })); }
  function begin(last?: Sparring) {
    const next = advanceSeries(practice);
    const id = currentSeries(next)!.series.id;
    if (matches.some(m => m.seriesIds.includes(id))) {
      setProblem('Перейди к следующей серии для нового матча.'); return;
    }
    setProblem('');
    editMatch({ id: crypto.randomUUID(), kind: 'duel', entryId: 'local', seriesIds: [id], active: true, competitive:linked,
      opponentId:last?.opponentId??last?.id, opponent: last?.opponent ?? '', result: '', place: null,
      duel: { version: 1, format: last?.duel?.format ?? 'sets', ends: Array.from({length: last?.duel?.ends.length ?? 5},()=>({})), attempts: [] } });
  }
  function review(m:Sparring,before:Sparring) {
    const own=linkedScores(m,all);
    const early=m.duel && !m.decision && earlyFinish(m.duel,own,m.result);
    const previous=stageScore(before,all);
    const changedResult=previous?.state==='complete' && JSON.stringify(before.duel)!==JSON.stringify(m.duel);
    if(!hidden && m.duel && before.duel && (early && early.revised.stopAfter!==m.duel.stopAfter || changedResult)){
      const next=early?early.revised:m.duel;
      const result=early?early.result:stageScore(m,all);
      const archive=keepDuelRevision(next,before.duel,linkedScores(before,all),before.result);
      const text=result?.state==='complete'?result.message+' · '+result.score.join(':'):result?.message;
      ask({title:'Пересчитать результат?',action:'Пересчитать',
        detail:[previous?.state==='complete'?previous.score.join(':')+' → '+text:text,
          early?'После сета '+next.stopAfter+' серии не идут в зачёт.':'','Прежняя версия и стрелы сохранятся.'].filter(Boolean).join(' '),
        accept:()=>store({...m,duel:archive})});
    }else store(m);
  }
  function writeEnd(value:DuelEnd) {
    if(!liveMatch?.duel || keypad===undefined)return;
    const duel=liveMatch.duel;
    const ends=Array.from({length:duelFormats[duel.format].ends},(_,i)=>i===keypad?value:duel.ends[i]??{});
    const updated={...liveMatch,duel:{...duel,ends}};
    const result=stageScore(updated,all);
    if(result?.state==='conflict'&&!earlyFinish(updated.duel,linkedScores(updated,all),updated.result)){
      setProblem(result.message);return;
    }
    review(updated,liveMatch);
  }
  function store(m: Sparring) {
    if(source || official) { void persist(()=>reviseStage((source??official)!,m)); return; }
    const exists = matches.some(s => s.id === m.id);
    void save(p => {
      const list=p.sparrings??[];
      const synced=withRoom(m,room);
      if(!m.active && active?.id===m.id && !hasMatchData(synced,p))
        return {...p,sparrings:list.filter(s=>s.id!==m.id)};
      const row=m.active?synced:endSparring(synced,p);
      const next=!exists || !m.active && active?.id===m.id ? advanceSeries(p) : p;
      if(exists)return {...next,sparrings:list.map(s=>s.id===row.id?row:s)};
      // The first rematch establishes a shared opponent without merging namesakes.
      const linked=list.map(s=>!s.opponentId && s.id===row.opponentId?{...s,opponentId:s.id}:s);
      return {...next,sparrings:[...linked,row]};
    });
  }
  const draftScore=draft && !hidden?stageScore(draft,all):null;
  const invalid=draftScore?.state==='conflict';
  const rules=draft?.duel && duelFormats[draft.duel.format];
  const quick=draft?.active && end>0 && draft.duel?.ends[end-1];
  const badEntry=!hidden && !!rules && draft?.duel?.ends.some(row=>
    [row.us,row.them].some(value=>Number.isNaN(endValue(value,rules.arrows))));
  const badAttempt=!hidden && !!rules && draft?.duel?.attempts.some(row=>
    [row.us,row.them].some(value=>Number.isNaN(endValue(value,rules.tieArrows))));
  const skipOpponent=!!quick && !hidden && !invalid && !!shots.length && draft===initialDraft.current &&
    !quick.them && !quick.outcome && !quick.rivals?.some(Boolean);
  function openGoal() {
    setProblem('');
    setOpen('goal');
  }
  if(pastId!==undefined && !active?.duel)return null;
  return <>
    {liveMatch?.duel && score && end>0?
      <LiveBoard pastId={pastId} match={liveMatch} all={all} score={score} hidden={hidden} openMatch={openMatch}
        openEnd={i=>{setProblem('');if(hidden||liveMatch.duel?.ends[i]?.rivals?.some(Boolean))openMatch();else setKeypad(i);}}/>:
      (linked || showSummary || !!incoming.length || !!device || !!active) &&
      <div className="competition-bar">
        {linked && q && !active && !showSummary && (hidden ? <span>{q.n} из {q.volume} стрел</span> :
          <button className="live-goal" onClick={openGoal} data-testid="qualification">
            <strong>{q.points} из {q.volume*10}</strong>
            <b>{q.gap?'Есть пропуски':!q.compatible?'Условия изменились':!q.left?'Итог':q.forecast!=null?'Прогноз '+q.forecast:'Прогноз —'}</b>
            <progress value={q.n} max={q.volume}/>
            <span>{q.n} из {q.volume} стрел</span>
            <span>{!goal?'Без цели':!applicable||q.gap||!q.compatible?'Проверить цель':q.needed<=0?'Цель взята':!q.left?'Цель не взята':
              q.pace==null?'Вне досягаемости':'Нужно ср. '+q.pace.toFixed(2).replace('.',',')} ﹀</span>
          </button>)}
        <button onClick={openMatch} className={showSummary?'live-finish':''} data-winner={lastResult?.winner??undefined}
          data-premiere={!!finished && finished===recent?.id || undefined}
          aria-label={active?'Дуэль · серия '+end:showSummary?'Спарринг · '+summary:linked?'Турнирная дуэль':'Матч в комнате'} data-testid="sparring">
          {active?'Дуэль · серия '+end:showSummary?<><small>{recent?.opponent||'Соперник'}</small><strong>{summary}</strong></>:incoming.length?'Приглашения · '+incoming.length:linked?'Дуэль':'Матч'}
        </button>
      </div>}
    {!linked && goal && q && !active && !hidden && !showSummary && goalSlot && createPortal(
      <button className="goal-badge" onClick={openGoal} data-testid="qualification">
        <b>{q.points} / {goal.points}</b>
        <small>{q.gap||!q.compatible||!applicable?'Проверить цель':q.needed<=0?'Цель взята':q.forecast!=null?'Прогноз '+q.forecast:'Цель · '+q.volume+' стр.'}</small>
      </button>,goalSlot)}
    {quickTie && !draft && keypad===undefined && !open && (closedTie===tieKey?
      <div className="tie-entry"><button type="button" onClick={()=>setClosedTie('')}>Перестрелка · 1 стрела</button></div>:
      <ShootOff key={tieKey} initial={unfinished?previousAttempt:undefined} number={attemptIndex+1} opponent={tied.opponent}
        series={all.find(s=>s.id===tied.seriesIds.at(-1))??all.at(-1)!}
        busy={busy} error={problem || (remote?status:'')} close={()=>setClosedTie(tieKey)} receive={received}
        send={remote?.offer && device?points=>post({kind:'shootoff',offer:remote.offer!,attempt:attemptIndex,points}):undefined}
        save={attempt=>{
          const next={...tied,duel:{...tieDuel,attempts:[...attempts.slice(0,attemptIndex),attempt]}};
          const result=stageScore(next,all);
          if(result?.state==='conflict'){setProblem(result.message);return;}
          if(!matches.some(m=>m===tied || m.id===tied.id)) {void persist(()=>reviseStage(tied,next));return;}
          void save(p=>{
            const before=p.sparrings?.find(m=>m.id===tied.id);
            if(!before || JSON.stringify(before.duel?.attempts)!==JSON.stringify(attempts))throw Error('Матч изменился.');
            const after=before.active && result?.winner?advanceSeries(p):p;
            return {...after,sparrings:p.sparrings!.map(m=>m===before?{...m,duel:next.duel,active:m.active&&!result?.winner}:m)};
          });
        }}/>)}
    {keypad!==undefined && liveMatch && !hidden && <>
      <DuelKeypad stage={liveMatch} index={keypad} save={writeEnd} close={()=>setKeypad(undefined)} busy={busy} problem={problem}/>
      {confirmation}
    </>}
    {open==='goal' && !hidden && <BottomSheet title={q?'Квалификация':'Цель тренировки'} onClose={() => setOpen(undefined)}
      startAtTop onDismissRequest={()=>!busy}>
      <div className="ts-block competition-options">
        {q && !hidden && <>
          <strong>{q.points} из {q.n*10} · {q.n ? (q.points/q.n).toFixed(2).replace('.',',') : '—'} за стрелу</strong>
          {q.gap ? <span>Есть незаписанные стрелы</span> : !q.compatible ? <span>Условия изменились</span> :
            q.forecast !== null ? <span>Прогноз ≈{q.forecast} за {q.volume} стрел</span> : !q.left && <span>Итог {q.points}</span>}
          {goal && <span>Цель {goal.points} {goal.rank} · {!applicable ? 'Норматив неприменим' : q.gap || !q.compatible ? 'Проверь серии' :
            q.needed <= 0 ? 'Достигнута' : !q.left ? 'Не достигнута' : q.pace === null ? 'Уже недостижима' :
            'Ещё '+q.needed+' за '+q.left+' стрел · нужен средний '+q.pace.toFixed(2).replace('.',',')}</span>}
        </>}
        {problem && <p role="alert">{problem}</p>}
        <GoalFields goal={goal} fixed={linked && q?q.volume:undefined} exercises={exercises} busy={busy} target={target}/>

      </div>
    </BottomSheet>}
    {open==='match' && !draft && <BottomSheet title="Спарринг" startAtTop onClose={()=>setOpen(undefined)}>
      <div className="ts-block competition-options">
        {recent && !hidden && <div className="live-recap"><strong>{summary}</strong>
          <span>{recent.opponent||'Соперник'}</span><DuelHistory stage={recent} series={all}/></div>}
        {problem && <p role="alert">{problem}</p>}
        <button className="primary" onClick={() => begin()}>Начать спарринг</button>
        {!!matches.length && <button onClick={() => begin(matches.at(-1))}>Реванш</button>}
        {openRoom && <button className="text-action" onClick={openRoom}>Спарринг по локальной сети</button>}
        {pairs.some(p=>p.incoming && !p.accepted) && <span>Есть приглашение в спарринг</span>}
        {recent && stages.includes(recent) && <button onClick={()=>editMatch({...recent,active:false},recent)}>
          {recent.opponent || 'Дуэль'} · {summary || 'В паспорте турнира'}
        </button>}
        {matches.map((m,i) => {
          const result=hidden?null:stageScore(m,all);
          const score=result?.state==='conflict'?'Сверить':hidden?'':m.result ||
            (result?.state==='complete'|| result?.state==='tie'?result.score.join(':'):result?.winner?result.message:'');
          return <button key={m.id} onClick={()=>editMatch(withRoom(m,room))}>
            Матч {i+1} · {m.opponent || 'Соперник'}{score && ' · '+score}
          </button>;
        })}
      </div>
    </BottomSheet>}
    {draft && <BottomSheet title="Дуэль" onClose={() => setDraft(undefined)} startAtTop
      onDismissRequest={()=>{
        if (busy) return false;
        if (JSON.stringify(draft)===JSON.stringify(initialDraft.current)) return true;
        ask({title:'Закрыть дуэль без сохранения?',action:'Не сохранять',accept:()=>setDraft(undefined)});
        return false;
      }}>
      {confirmation}
      <div className="ts-block competition-options">
        {linked && !source && <label><input type="checkbox" checked={!!draft.competitive} onChange={e=>setDraft({...draft,competitive:e.target.checked})}/>Включить в турнир</label>}
        <label>Соперник<input value={draft.opponent} maxLength={120} onChange={e => setDraft({...draft,opponent:e.target.value,opponentId:undefined})} /></label>
        {!hidden && <>
          {room && !source && draft.duel && <details>
            <summary>Серии из комнаты</summary>
            <label>Участник<select value={draft.remote?.device??''} onChange={e=>{
              const p=room.participants.find(p=>p.entryId===e.target.value);
              setDraft({...draft,opponent:p?.displayName??draft.opponent,remote:p?{device:p.entryId,first:1}:undefined});
            }}><option value="">Вручную</option>
              {room.participants.filter(p=>p.entryId!==device).map(p=><option key={p.entryId} value={p.entryId}>{p.displayName} · {p.entryId.slice(-6)}</option>)}
            </select></label>
            {status && <small role="status">{status}</small>}
            {mail && draft.remote && !draft.remote.offer && (draft.duel.format==='sets'||draft.duel.format==='total') &&
              <button onClick={()=>post({kind:'offer',target:draft.remote!.device,first,format:draft.duel!.format as 'sets'|'total'})}>Пригласить в дуэль</button>}
            {pairs.filter(p=>draft.remote?.offer?p.token===draft.remote.offer:
              !matches.some(m=>m.remote?.offer===p.token) && (!draft.remote || draft.remote.device===p.other)).map(p=>{
              const name=room.participants.find(r=>r.entryId===p.other)?.displayName||p.other.slice(-6);
              const result=stageScore(withRoom(draft,room),all);
              if(!p.accepted) return p.incoming?<button key={p.token} onClick={()=>post({kind:'accept',offer:p.token,first})}>
                Принять · {name} · {p.format==='sets'?'сеты':'сумма'}</button>:<small key={p.token}>Ждём · {name}</small>;
              if(!draft.remote?.offer) return <button key={p.token} disabled={draft.duel?.format!==p.format}
                onClick={()=>setDraft(withRoom({...draft,opponent:name,remote:{device:p.other,first:p.first!,offer:p.token}},room))}>
                Связать · {name} · {p.format==='sets'?'сеты':'сумма'}</button>;
              const current=result?.score.join(':');
              return <div key={p.token}>
                <span>{p.agreed && p.own===current?'Обе стороны подтвердили '+current:p.opponent?name+' · '+p.opponent:p.own?'Ждём подтверждения':'Матч связан'}</span>
                {result?.state==='complete' && p.own!==current && <button onClick={()=>post({kind:'confirm',offer:p.token,score:current!})}>Подтвердить {current}</button>}
              </div>;
            })}
            {draft.remote && <>
              <label>Первая серия<input type="number" min={1} disabled={!!draft.remote.offer} value={draft.remote.first}
                onChange={e=>setDraft({...draft,remote:{...draft.remote!,first:Math.max(1,Math.floor(+e.target.value))}})}/></label>
              {draft.duel.ends.map((row,i)=>{
                const data=room.series.find(s=>s.entryId===draft.remote?.device && s.ordinal===draft.remote!.first+i)?.result;
                if(!data?.scores) return null;
                const them=[...data.scores].map(roomShotLabel).join(' ');
                return <button key={i} disabled={row.them===them} onClick={()=>setDraft({...draft,duel:{...draft.duel!,
                  ends:draft.duel!.ends.map((r,j)=>i===j?{...r,them}:r)}})}>
                  Сет {i+1} · {row.them && row.them!==them ? row.them+' → ' : ''}{them}
                </button>;
              })}
            </>}
          </details>}
          {quick && rules && draft.duel && <div className="competition-end">
            <label>{draft.opponent.trim()||'Соперник'} · серия {end}<input inputMode="text" maxLength={48} placeholder={rules.arrows===3?'26 или 9 9 8':'Сумма или стрелы'}
              value={quick.them??''} aria-invalid={Number.isNaN(endValue(quick.them,rules.arrows))}
              onChange={e=>setDraft({...draft,duel:{...draft.duel!,ends:draft.duel!.ends.map((r,i)=>i===end-1?{...r,them:e.target.value}:r)}})}/></label>
            {!!rules.target &&
              <label>Исход сета<select value={quick.outcome??''} onChange={e=>setDraft({...draft,duel:{...draft.duel!,
                  ends:draft.duel!.ends.map((r,i)=>i===end-1?{...r,outcome:(e.target.value||undefined) as Outcome|undefined}:r)}})}>
                <option value="">По очкам</option><option value="win">Победа</option>
                <option value="draw">Ничья</option><option value="loss">Поражение</option>
              </select></label>}
          </div>}
          <DuelSheet stage={draft} series={all} live update={patch => setDraft({...draft,...patch})} />
          <label>Итог<input value={draft.result} maxLength={240} placeholder="По протоколу" onChange={e => setDraft({...draft,result:e.target.value})} /></label>
        </>}
        {problem && <p role="alert">{problem}</p>}
        {badAttempt && rules?<p role="alert">Перестрелка · укажи от 0 до {rules.tieArrows*10} очков.</p>:
          badEntry && rules?<p role="alert">Укажи сумму от 0 до {rules.arrows*10} или стрелы через пробел.</p>:
          invalid?<p role="alert">{draftScore.message}</p>:null}
        <button className="primary duel-submit" disabled={busy || badEntry || badAttempt} onClick={() => skipOpponent?setDraft(undefined):review(draft,initialDraft.current!)}>
          {skipOpponent?'Пропустить':invalid && !badEntry && !badAttempt?'Сохранить для сверки':'Сохранить'}
        </button>
        {pastId===undefined && draft.active && matches.some(m => m.id === draft.id) && <button disabled={busy || invalid || badEntry || badAttempt} onClick={() => store({...draft,active:false})}>{hasMatchData(draft,practice)?'Завершить дуэль':'Отменить дуэль'}</button>}
      </div>
    </BottomSheet>}
  </>;
}

export function GoalFields({goal,exercises,busy,fixed,target}:{
  goal?:Goal;exercises:ReturnType<typeof matchingRankExercises>;busy:boolean;fixed?:number;target:(value?:Goal)=>void;
}){
  const [volume,setVolume]=useState(String(goal?.volume??60));
  const [points,setPoints]=useState(goal?String(goal.points):'');
  const goalVolume=fixed??Number(volume);
  const invalidVolume=!Number.isSafeInteger(goalVolume)||goalVolume<1||goalVolume>1000;
  const invalidGoal=!/^\d+$/.test(points) || +points<1 || +points>goalVolume*10;
  return (<>
          {!fixed && <label>Объём цели в стрелах<input type="number" min={1} max={1000} value={volume} onChange={e=>setVolume(e.target.value)}/></label>}
          <label>Цель в очках<input inputMode="numeric" value={points} maxLength={5} onChange={e => setPoints(e.target.value)} /></label>
          {invalidVolume?<small role="alert">Укажи от 1 до 1000 стрел</small>:
            points && invalidGoal?<small role="alert">Укажи от 1 до {goalVolume*10} очков</small>:null}
          <button className="primary" disabled={busy || invalidGoal || invalidVolume}
            onClick={() => target({ points: +points, volume:goalVolume })}>Задать цель</button>
          {exercises.map(e => <label key={e.id}>Норматив · {e.arrows} стрел<select value="" disabled={busy} onChange={event => {
            const t = e.thresholds[Number(event.target.value)];
            if (t && event.target.value) target({ points:t.score, volume:e.arrows, exercise:e.id, rank:t.label, revision:RANK_REVISION });
          }}><option value="">Выбрать</option>{e.thresholds.map((t,i) => <option key={i} value={i}>{t.label} · {t.score}</option>)}</select></label>)}
          {goal && <button className="text-action" disabled={busy} onClick={() => target()}>Снять цель</button>}
        </>);
}
