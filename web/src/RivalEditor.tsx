import { useState } from 'react';
import {validRivals} from './rivals.ts';
import type {TournamentStart} from './tournaments.ts';
import type {ProtocolRow} from './protocol.ts';

export function RivalEditor({start,rows,source,onChange}:{start:TournamentStart;rows:ProtocolRow[];source:string;onChange:(s:TournamentStart)=>void}) {
  const [selected,setSelected]=useState('');
  const [name,setName]=useState('');
  const [score,setScore]=useState('');
  const [arrows,setArrows]=useState('60');
  const [conditions,setConditions]=useState('');
  const [ref,setRef]=useState('');
  const stages=start.stages?.filter(s=>s.kind==='qualification')??[];
  const stage=stages.find(s=>s.id===selected)??stages[0];
  if(!stage) return null;
  const rivals=stage.rivals??[];
  const item={id:'new',name:name.trim(),points:Number(score),arrows:Number(arrows),conditions:conditions.trim(),source:ref||'Вручную'};
  function save(list:typeof rivals) {
    onChange({...start,stages:start.stages?.map(s=>s===stage?{...s,rivals:list}:s)});
    setName('');setScore('');setRef('');
  }
  return <details className="tournament-link-picker">
    <summary>Соперники в квалификации · {rivals.length}</summary>
    {stages.length>1 && <select aria-label="Общая квалификация" value={stage.id} onChange={e=>setSelected(e.target.value)}>
      {stages.map((s,i)=><option key={s.id} value={s.id}>{s.title||'Квалификация '+(i+1)} · {s.result}</option>)}</select>}
    {rivals.map(r=><p key={r.id}>{r.name} · {r.points} · {r.conditions} · {r.arrows} стр.
      <button type="button" className="text-action" onClick={()=>save(rivals.filter(x=>x!==r))}>Убрать из сравнения</button></p>)}
    {rows.length>0 && <select aria-label="Строка соперника" value="" onChange={e=>{
      if(!e.target.value)return;
      const r=rows[+e.target.value];setName(r.name);setScore(r.result);setRef(source.slice(0,142)+' · №'+(+e.target.value+1));
    }}><option value="">Из таблицы</option>{rows.map((r,i)=>/^\d+$/.test(r.result) && <option key={i} value={i}>№{i+1} · {r.name} · {r.result}</option>)}</select>}
    <label>Имя соперника<input maxLength={160} value={name} onChange={e=>{setName(e.target.value);setRef('');}}/></label>
    <label>Очки соперника<input type="number" min="0" value={score} onChange={e=>{setScore(e.target.value);setRef('');}}/></label>
    <label>Стрел у каждого<input type="number" min="1" value={arrows} onChange={e=>setArrows(e.target.value)}/></label>
    <label>Дистанция, мишень и правила<input placeholder="18 м · 40 см · 10 зон" maxLength={160} value={conditions} onChange={e=>setConditions(e.target.value)}/></label>
    <button type="button" disabled={!score || rivals.length>=200 || !validRivals([item])}
      onClick={()=>save([...rivals,{...item,id:crypto.randomUUID()}])}>Добавить сравнение</button>
  </details>;
}
