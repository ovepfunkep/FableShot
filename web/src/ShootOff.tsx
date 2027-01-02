import { useState } from 'react';
import { BottomSheet } from './BottomSheet.tsx';
import { TargetBoard } from './TargetBoard.tsx';
import { targetSpecForConditions } from './conditions.ts';
import type { Series } from './practice.ts';
import type { TieAttempt } from './duel.ts';
import type { Shot } from './target.ts';

export function ShootOff({series, initial, number, opponent, receive, send, close, save, busy, error}:{
  series:Series; initial?:TieAttempt; number:number; opponent:string; receive?:string;
  send?:(points:string)=>void; close:()=>void; save:(attempt:TieAttempt)=>void; busy:boolean; error:string;
}){
  const [ours,setOurs]=useState(initial?.us??'');
  const [theirs,setTheirs]=useState(initial?.them);
  const [shot,setShot]=useState<Shot>();
  const [details,setDetails]=useState(false);
  const [mm,setMm]=useState([initial?.ourMm?.toString()??'',initial?.theirMm?.toString()??'']);
  const other=theirs??receive??'';
  const valid=[ours,other].every(v=>/^(10|[0-9])$/.test(v)) && mm.every(v=>!v || Number.isFinite(+v)&&+v>=0);
  function confirm(decision?:TieAttempt['decision']){
    if(!valid || busy)return;
    const reason=decision==='draw'?'Назначен повтор':decision?'Ближе к центру':undefined;
    save({us:ours,them:other,decision,reason,ourMm:mm[0]?+mm[0]:undefined,theirMm:mm[1]?+mm[1]:undefined});
  }
  return <BottomSheet title={'Перестрелка '+number} startAtTop onClose={close} onDismissRequest={()=>!busy}>
    <div className="ts-block competition-options">
      <div className="tie-board">
        <TargetBoard inputEnabled={!busy} spec={targetSpecForConditions(series.conditions)} shots={shot?[shot]:[]}
          showZoom={false} onShot={hit=>{setShot(hit);setOurs(String(hit.points));}}/>
      </div>
      <div className="tie-grid">
        <label>Вы<input inputMode="numeric" maxLength={2} value={ours} onChange={e=>{setShot(undefined);setOurs(e.target.value)}}/></label>
        <label>{opponent.trim()||'Соперник'}<input inputMode="numeric" maxLength={2} value={other} onChange={e=>setTheirs(e.target.value)}/></label>
      </div>
      {send && <button className="text-action" disabled={!/^(10|[0-9])$/.test(ours)||busy} onClick={()=>send(ours)}>Отправить свою стрелу</button>}
      {receive && theirs!==undefined && theirs!==receive && <button onClick={()=>setTheirs(undefined)}>Из комнаты · {receive}</button>}
      {valid && ours===other ? <>
        <strong>Кто ближе к центру?</strong>
        <div className="tie-grid">
          <button type="button" disabled={busy} onClick={()=>confirm('win')}>Вы</button>
          <button type="button" disabled={busy} onClick={()=>confirm('loss')}>{opponent.trim()||'Соперник'}</button>
        </div>
        <button type="button" disabled={busy} onClick={()=>confirm('draw')}>Повторить перестрелку</button>
      </> : <button type="button" className="primary" disabled={!valid||busy} onClick={()=>confirm()}>
        {valid?(+ours>+other?'Победа':'Поражение')+' · Сохранить':'Укажи очки от 0 до 10'}
      </button>}
      <button className="text-action" onClick={()=>setDetails(!details)}>Расстояние до центра · мм</button>
      {details && <div className="tie-grid">{mm.map((v,i)=><label key={i}>{(i?opponent.trim()||'Соперник':'Вы')+' · мм'}
        <input type="number" min="0" step="any" value={v} onChange={e=>setMm(mm.map((m,j)=>j===i?e.target.value:m))}/></label>)}</div>}
      {error && <p role="status">{error}</p>}
    </div>
  </BottomSheet>
}
