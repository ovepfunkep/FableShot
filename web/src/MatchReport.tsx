import { stageView } from './tournament-stages.ts';
import type { DiaryEntry } from './persistence.ts';
import { useState } from 'react';
import { BottomSheet } from './BottomSheet.tsx';
import { DuelHistory, DuelScoreLine, stageScore } from './DuelSheet.tsx';
import { groupMatches } from './group-sparring.ts';
import type { RoomHistory } from './group-leaderboard.ts';
import type { Practice } from './practice.ts';
import type { TournamentStage } from './tournament-stages.ts';
import './match-report.css';

export function GroupMatches({me, history, live, ordinal=1, hidden}:{
  me:string;history?:RoomHistory;live?:boolean;ordinal?:number;hidden?:boolean;
}){
  const [open,setOpen]=useState(false);
  const [all,setAll]=useState(false);
  const rows=groupMatches(history,me,all && (!live||open));
  const standings=new Map<string,{name:string;wins:number;losses:number}>();
  if(all && (!live||open))for(const {stage,result,a,b,who} of rows){
    const first=standings.get(a)??{name:who,wins:0,losses:0};
    const second=standings.get(b)??{name:stage.opponent,wins:0,losses:0};
    if(result.winner==='win'){first.wins++;second.losses++;}
    if(result.winner==='loss'){second.wins++;first.losses++;}
    standings.set(a,first);standings.set(b,second);
  }
  const mine=rows.filter(m=>m.a===me);
  const title=mine.length && mine.every(m=>m.result.winner)?'Мои встречи завершены':
    mine.some(m=>m.result.state==='tie')?'Перестрелка · 1 стрела':
    ordinal>5?'Ждём результаты':'Сет '+ordinal+' из 5';
  const content=<section className="match-review">
    {!live && <strong>Групповой спарринг</strong>}
    <div className="cup-tabs">{['Мои встречи','Все пары'].map((name,i)=>
      <button key={name} type="button" aria-pressed={all===!!i} onClick={()=>setAll(!!i)}>{name}</button>)}</div>
    {all && !hidden && <div className="spar-table">{[...standings].sort((a,b)=>b[1].wins-a[1].wins).map(([id,s])=>
      <div key={id}><span>{s.name}</span><b>{s.wins} В · {s.losses} П</b></div>)}</div>}
    {!rows.length && <p>Ждём участников комнаты</p>}
    {rows.map(({stage,result,who,a,b})=><details key={a+b}>
      <summary><span>{all?who+' · ':''}{stage.opponent}</span>
        <b>{hidden?'•':result.state==='empty'?'Ждём':result.score.join(' : ')}</b></summary>
      {!hidden && <><DuelScoreLine stage={stage} series={[]}/><DuelHistory stage={stage} series={[]} first={who} /></>}
    </details>)}
  </section>;
  if(!live)return content;
  return <><button className="group-spar-live" type="button" onClick={()=>setOpen(true)}>
    <b>{hidden?'Групповой спарринг':title}</b><span>{mine.length?'Соперников · '+mine.length:'Ждём участников'} ›</span>
    {!hidden && mine.length>0 && <small>{mine.map(m=>m.stage.opponent+' '+(m.result.state==='empty'?'—':m.result.score.join(':'))).join(' · ')}</small>}
  </button>{open && <BottomSheet title="Каждый с каждым" startAtTop onClose={()=>setOpen(false)}>{content}</BottomSheet>}</>;
}

export function MatchReport({practice,official,entries}:{practice:Practice;official:TournamentStage[];entries:readonly DiaryEntry[]}) {
  const local=practice.rounds.flatMap(r=>r.series);
  const matches=[...practice.sparrings??[],...official.filter(s=>s.kind==='duel')];
  if(!matches.length)return null;
  return <section className="match-review">
     {matches.map(original=>{
      const view=original.additional?.length?stageView(original,new Map(entries.map(e=>[e.id,e]))):undefined;
      const stage=view?.stage??original, series=view?.series??local;
      const result=stageScore(stage,series);
      return <details key={stage.id} open={matches.length===1}>
        <summary><span><small>{'active' in stage?'Спарринг':'Турнирная дуэль'}</small>{stage.opponent||'Без имени'}</span>
        <b>{result && result.state!=='empty' && result.state!=='conflict'?result.score.join(' : '):stage.result||'—'}</b></summary>
        <DuelScoreLine stage={stage} series={series}/><DuelHistory stage={stage} series={series}/>
      </details>
    })}
  </section>;
}
