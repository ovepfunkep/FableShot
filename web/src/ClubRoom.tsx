import { useEffect, useEffectEvent, useState } from 'react';
import { matches, type Club } from './arena-club.ts';
import { clubBoard } from './club-board.ts';
import { readRoomHistory, type RoomHistory } from './group-leaderboard.ts';
import { roomBridge, roomSnapshot, supportsLocalRoom, type RoomStatus } from './group-room-membership.ts';
import { clubInbox,targetInbox } from './club-room-inbox.ts';
import type { DiaryEntry } from './persistence.ts';
import type { Dispatch } from './ArenaClubSetup.tsx';

import {desk,nextCommand,roomMail,type Mailbox} from './contest.ts';
export function ClubRoom({event,club,entries,send}:{event:string;club:Club;entries:readonly DiaryEntry[];send:Dispatch}) {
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
  const [reason,setReason]=useState('');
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
  return <details className="arena-advanced"><summary>Серии из комнаты · {club.received?.length??0}{!!conflicts.length && ' · Сверить '+conflicts.length}</summary>
    {host?.clubBoardV1 && <label className="arena-check"><input type="checkbox" checked={sharing}
      onChange={e=>setSharing(e.target.checked)}/>Показывать имена, счёт и сетку в комнате «{host.roomName}», пока открыт турнир</label>}
    {sharing && live && !mail && <p>Старая комната · доступны только серии и табло</p>}
    {sharing && mail && <p>Для команд нужна привязка к квалификации. Для подтверждения счёта подойдёт и привязка к матчу.</p>}
    {(networkError||boardError) && <p role="alert">{networkError||boardError}</p>}
    {deferred.length>0 && <button onClick={()=>{setDeferred([]);setRetry(retry+1);}}>Повторить приём · {deferred.length}</button>}
    {club.bindings?.map(b=><p key={JSON.stringify([b.stage,b.athlete])}>
      {b.stage} · {club.people.find(p=>p.id===b.athlete)?.name} · {b.device.slice(-6)} · с серии {b.first}
      {!club.finished && <button className="text-action" onClick={()=>void send({type:'unbind',binding:b})}>Отвязать</button>}
    </p>)}
    {conflicts.map(c=>{
      const local=club.cards.find(r=>r.stage===c.stage && r.athlete===c.athlete && r.end===c.end);
      return <div key={JSON.stringify([c.stage,c.end,c.athlete])}>
        <strong>{club.people.find(p=>p.id===c.athlete)?.name} · {c.stage} · {c.end}</strong>
        <label>Основание<input value={reason} maxLength={80} onChange={e=>setReason(e.target.value)}/></label>
        {c.locked && <p>Поздняя правка · {c.shots.join(' ')}. {c.stage==='Q'?'Чтобы принять, открой пересмотр посева и вернись к квалификации.':'Для смены результата открой пересмотр ветки.'}</p>}
        {(c.locked?[false]:[false,true]).map(accept=><button key={String(accept)} disabled={!reason.trim()} onClick={()=>void send({
          type:'resolve',stage:c.stage,end:c.end,athlete:c.athlete,reason:reason.trim(),accept
        })}>{accept?'Принять из комнаты '+c.shots.join(' '):'Оставить '+(local?.announced??local?.rawTotal??local?.shots.join(' '))}</button>)}
      </div>;
    })}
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
  </details>;
}
