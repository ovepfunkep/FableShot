import { useEffect, useEffectEvent, useState } from 'react';
import { matches, cardPoints, identity, type Card, type Club } from './arena-club.ts';
import { BottomSheet, useConfirmation } from './BottomSheet.tsx';
import { Icon } from './TrainingChrome.tsx';
import { clubBoard } from './club-board.ts';
import { readRoomHistory, type RoomHistory } from './group-leaderboard.ts';
import { roomBridge, roomSnapshot, supportsLocalRoom, type RoomStatus } from './group-room-membership.ts';
import { clubInbox,targetInbox } from './club-room-inbox.ts';
import type { DiaryEntry } from './persistence.ts';
import type { Dispatch } from './ArenaClubSetup.tsx';

import {desk,nextCommand,roomMail,type Mailbox} from './contest.ts';
type Conflict = NonNullable<Club['received']>[number];
type ReviewProps = { club:Club; send:Dispatch; busy:boolean; error:string };

function SeriesReview({club,send,busy,error,row,local,close}:ReviewProps & {
  row:Conflict;local:Card;close:()=>void;
}) {
  const [accept,choose]=useState<boolean>();
  const [reason,setReason]=useState('');
  const {ask,confirmation}=useConfirmation();
  const person=club.people.find(p=>p.id===row.athlete)!;
  const target=club.bindings?.some(b=>b.athlete===person.id && b.stage===row.stage && b.device==='target');
  const label=row.stage==='Q'?'Квалификация':row.stage;
  function option(card:Card,other:Card,incoming:boolean) {
    const total=cardPoints(club,person,card);
    const raw=card.rawTotal??(card.shots.length?card.shots.reduce((n,m)=>n+identity[m],0):null);
    return <button type="button" className="arena-variant" aria-pressed={accept===incoming}
      disabled={incoming && row.locked} onClick={()=>choose(incoming)}>
      <span>{incoming ? target?'Моя мишень':'Из комнаты' : 'У организатора'}</span>
      <b>{total??'—'}</b>
      <span className="arena-variant-marks">{card.shots.length ? card.shots.map((m,i)=>
        <span key={i} data-changed={!!other.shots.length && other.shots[i]!==m}>{m}</span>) : 'Только сумма'}</span>
      {raw!==null && raw!==total && <small>Фактические · {raw}</small>}
      {accept===incoming && <Icon name="check"/>}
    </button>;
  }
  return <BottomSheet title={'Сверка · серия '+row.end} startAtTop tag="arena-conflict"
    onClose={close} onDismissRequest={()=>{
      if(busy)return false;
      if(reason.trim())ask({title:'Выйти без решения?',action:'Выйти',accept:close});
      return !reason.trim();
    }}>
    {confirmation}
    <fieldset className="arena-stack arena-content" disabled={busy}>
      <strong>{person.name}{person.team && ' · '+person.team}</strong>
      <small>{label}{person.shield && ' · Щит '+person.shield+' '+person.face} · Редакция {row.revision}</small>
      {option(local,row,false)}
      {option(row,local,true)}
      {row.locked && <p className="arena-attention">Поздняя правка. {row.stage==='Q'
        ?'Для её принятия пересмотри посев и вернись к квалификации.'
        :'Для изменения результата открой пересмотр ветки.'}</p>}
      <label>Основание решения<input value={reason} maxLength={80} onChange={e=>setReason(e.target.value)}/></label>
      <button type="button" className="primary" disabled={accept===undefined || !reason.trim()} onClick={async()=>{
        if(accept!==undefined && await send({type:'resolve',stage:row.stage,end:row.end,athlete:row.athlete,reason:reason.trim(),accept})) close();
      }}>Зафиксировать решение</button>
      {error && <p role="alert">{error}</p>}
    </fieldset>
  </BottomSheet>;
}

export function ClubRoom({event,club,entries,send,busy,error,visible}:ReviewProps & {
  event:string;entries:readonly DiaryEntry[];visible:boolean;
}) {
  const [mail,setMail]=useState<Mailbox>();
  const [host,setHost]=useState<RoomStatus>();
  const [live,setLive]=useState<RoomHistory>();
  const [sharing,setSharing]=useState(false);
  const [networkError,setNetworkError]=useState('');
  const [boardError,setBoardError]=useState('');
  const hostId=host?.roomId?'room:'+host.roomId:'';
  const sources:Pick<DiaryEntry,'id'|'startedAt'|'groupRoomHistory'|'groupRoomName'>[]=entries.filter(e=>!e.deletedAt && e.groupRoomHistory);
  if(hostId && live) sources.unshift({id:hostId,startedAt:'',groupRoomHistory:live,groupRoomName:host?.roomName||'Текущая комната'});
  useEffect(()=>{
    if(!supportsLocalRoom()) return;
    let cancelled=false;
    void roomBridge.status().then(value=>{
      if(!cancelled && value.invitation && value.roomId) setHost(value);
    }).catch(()=>{});
    return ()=>{cancelled=true;};
  },[]);
  useEffect(()=>{
    const invitation=host?.invitation;
    if(!invitation || club.finished) return;
    let cancelled=false,loading=false;
    async function refresh() {
      if(loading || document.visibilityState!=='visible') return;
      loading=true;
      try {
        const snapshot=await roomSnapshot(invitation!);
        const value=readRoomHistory(snapshot);
        if(!cancelled) setMail(roomMail(snapshot));
        if(!cancelled) {setLive(value);setNetworkError('');}
      } catch { if(!cancelled) setNetworkError('Не удалось обновить комнату. Повторяю подключение…'); }
      finally {loading=false;}
    }
    void refresh();
    const timer=setInterval(refresh,4000);
    return ()=>{cancelled=true;clearInterval(timer);};
  },[host?.invitation,club.finished]);
  const contest=sharing && mail?JSON.stringify(desk(club,event,hostId)):undefined;
  const board=sharing?clubBoard(club):'';
  useEffect(()=>{
    if(!sharing || !host?.roomId) return;
    const roomId=host.roomId;
    function refreshBoard() {
      if(document.visibilityState!=='visible') return;
      void roomBridge.clubBoard({roomId,text:board,contest}).then(()=>setBoardError('')).catch(()=>setBoardError('Табло не обновлено. Проверь комнату.'));
    }
    refreshBoard();
    const timer=setInterval(refreshBoard,8000);
    return ()=>clearInterval(timer);
  },[board,contest,sharing,host?.roomId]);
  useEffect(()=>{
    const roomId=host?.roomId;
    if(!sharing || !roomId) return;
    return ()=>{void roomBridge.clubBoard({roomId,text:''}).catch(()=>setBoardError('Не удалось убрать табло. Закрой комнату.'));};
  },[sharing,host?.roomId]);
  const [training,setTraining]=useState('');
  const [device,setDevice]=useState('');
  const [athlete,setAthlete]=useState('');
  const [stage,setStage]=useState('');
  const [first,setFirst]=useState(1);
  const [review,setReview]=useState('');
  const [retry,setRetry]=useState(0);
  const [deferred,setDeferred]=useState<string[]>([]);
  const history=sources.find(e=>e.id===training)?.groupRoomHistory;
  const bracket=matches(club);
  const stages=club.seeds.length?bracket.filter(m=>!m.winner && m.players.every(Boolean)).map(m=>m.id):['Q'];
  const request=sharing && mail && !club.finished?nextCommand(mail,club,event,hostId):undefined;
  const pending=[...targetInbox(club,entries),...clubInbox(club,sources)].find(item=>!deferred.includes(JSON.stringify(item))) ??
    (request?{type:'submit' as const,request}:undefined);
  const deliver=useEffectEvent(send);
  const key=JSON.stringify(pending);
  useEffect(()=>{
    if(!pending || deferred.includes(key)) return;
    const timer=setTimeout(async()=>{
      if(!await deliver(pending)) setDeferred(prev=>[...prev,key]);
    },250);
    return ()=>clearTimeout(timer);
  },[key,retry]);
  const conflicts=club.received?.filter(c=>c.conflict)??[];
  if(!host && !club.bindings?.length && !deferred.length && (!sources.length || club.finished) && !conflicts.length) return null;
  return <>
    {conflicts.map(c=>{
      const person=club.people.find(p=>p.id===c.athlete);
      const local=club.cards.find(r=>r.stage===c.stage && r.athlete===c.athlete && r.end===c.end);
      if(!local || !person)return <p key={JSON.stringify(c)} role="alert">Проверь журнал · нет исходной серии {c.end}</p>;
      const a=cardPoints(club,person,local), b=cardPoints(club,person,c);
      const id=JSON.stringify([c.stage,c.end,c.athlete]);
      return <div key={id} className="arena-dispute">
        <button type="button" aria-haspopup="dialog" onClick={()=>setReview(id)}>
          <span><strong>{a===b?'Сверить стрелы':'Сверить '+(a??'—')+' и '+b}</strong>
            <small>{person.name} · {c.stage==='Q'?'Квалификация':c.stage} · серия {c.end}</small></span>
          <Icon name="right"/>
        </button>
        {visible && review===id && <SeriesReview key={JSON.stringify([c,local])} row={c} local={local}
          club={club} send={send} busy={busy} error={error} close={()=>setReview('')}/>}
      </div>;
    })}
    {(networkError||boardError) && <p role="alert">{networkError||boardError}</p>}
    <details className="arena-advanced arena-room-links"><summary>Серии из комнаты · {club.received?.length??0}
      {sharing && ' · Табло включено'}{deferred.length>0 && ' · Повторить '+deferred.length}</summary>
    {host?.clubBoardV1 && <label className="arena-check"><input type="checkbox" checked={sharing}
      onChange={e=>setSharing(e.target.checked)}/>Показывать имена, счёт и сетку в комнате «{host.roomName}», пока открыт турнир</label>}
    {sharing && live && !mail && <p>Старая комната · доступны только серии и табло</p>}
    {sharing && mail && <p>Для команд нужна привязка к квалификации. Для подтверждения счёта подойдёт и привязка к матчу.</p>}
    {deferred.length>0 && <button className="arena-action" onClick={()=>{setDeferred([]);setRetry(retry+1);}}>Повторить приём · {deferred.length}</button>}
    {club.bindings?.map(b=><p key={JSON.stringify([b.stage,b.athlete])}>
      {b.stage} · {club.people.find(p=>p.id===b.athlete)?.name} · {b.device.slice(-6)} · с серии {b.first}
      {!club.finished && <button className="text-action" onClick={()=>void send({type:'unbind',binding:b})}>Отвязать</button>}
    </p>)}
    {!club.finished && <label>Комната<select value={training} onChange={e=>{setTraining(e.target.value);setDevice('');}}>
      <option value="">Выбрать</option>{sources.map(s=><option key={s.id} value={s.id}>{s.groupRoomName} · {s.startedAt.slice(0,10)}</option>)}
    </select></label>}
    {!club.finished && history && <>
      <label>Подключение<select value={device} onChange={e=>setDevice(e.target.value)}>
        <option value="">Выбрать</option>{history.participants.map(p=><option key={p.entryId} value={p.entryId}>{p.displayName} · {p.entryId.slice(-6)}</option>)}
      </select></label>
      <label>Участник<select value={athlete} onChange={e=>setAthlete(e.target.value)}>
        <option value="">Выбрать</option>{club.people.map(p=><option key={p.id} value={p.id}>{p.name} · {p.team}</option>)}
      </select></label>
      <label>Этап<select value={stage} onChange={e=>setStage(e.target.value)}>
        <option value="">Выбрать</option>{stages.map(s=><option key={s} value={s}>{s==='Q'?'Квалификация':s}</option>)}
      </select></label>
      <label>Номер первой серии в комнате<input type="number" min={1} value={first} onChange={e=>setFirst(Number(e.target.value))}/></label>
      <button disabled={!device||!athlete||!stages.includes(stage)} onClick={()=>void send({type:'bind',binding:{device,training,athlete,stage,first}})}>Связать и принимать серии</button>
    </>}
    </details>
  </>;
}
