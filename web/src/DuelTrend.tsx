import { useState, type ReactNode, type PointerEvent } from 'react';
import { duelFormats, duelTimeline } from './duel.ts';
import { linkedScores, stageOutcome, type TournamentStage } from './tournament-stages.ts';
import type { Series } from './practice.ts';
import './duel-trend.css';

// Each chart supplies its own normalized position-to-index mapping. The first
// point on a match-balance chart is the baseline, not a selectable match.
export function ScorePlot({label,value,index,count,pick,onPick,children}: {
  label:string; value:string; index:number; count:number; pick:(fraction:number)=>number;
  onPick:(index:number)=>void; children:ReactNode;
}) {
  const select=(i:number)=>onPick(Math.max(0,Math.min(count-1,i)));
  function move(event:PointerEvent<HTMLDivElement>) {
    const rect=event.currentTarget.getBoundingClientRect();
    if(rect.width) select(pick((event.clientX-rect.left)/rect.width));
  }
  return <div className="duel-plot" role="slider" aria-label={label} aria-valuetext={value}
    aria-valuemin={1} aria-valuemax={count} aria-valuenow={index+1} tabIndex={0}
    onPointerDown={e=>{if(e.isPrimary && e.button===0){e.currentTarget.setPointerCapture(e.pointerId);move(e);}}}
    onPointerMove={e=>{if(e.isPrimary && e.currentTarget.hasPointerCapture(e.pointerId))move(e);}}
    onKeyDown={e=>{
      const target:Record<string,number>={ArrowLeft:index-1,ArrowRight:index+1,ArrowDown:index-1,ArrowUp:index+1,Home:0,End:count-1};
      if(Object.hasOwn(target,e.key)){e.preventDefault();select(target[e.key]);}
    }}>{children}</div>;
}

export function DuelTrend({stage,series}:{stage:TournamentStage;series:readonly Series[]}) {
  const [picked,setPicked]=useState<number>();
  if(!stage.duel || stage.decision) return null;
  const own=linkedScores(stage,series);
  if(stageOutcome(stage,own)?.state==='conflict')return null;
  const rows=duelTimeline(stage.duel,own);
  const count=rows.length;
  if(count<2 || rows.some(r=>r.gap)) return null;
  const sets=!!duelFormats[stage.duel.format].target;
  const index=Math.min(picked??count-1,count-1);
  const max=Math.max(1,...rows.flatMap(r=>r.score));
  const x=(i:number)=>(i+.5)*300/count;
  const y=(n:number)=>69-60*n/max;
  const text=(sets?'Сет ':'Серия ')+(index+1)+' · '+rows[index].score.join(':');
  return <div className="duel-trend">
    <div className="duel-key"><b>{text}</b><span>━ {duelFormats[stage.duel.format].tieArrows===1?'Вы':'Мы'}</span><span>● Соперник</span></div>
    <ScorePlot label={sets?'Счёт по сетам':'Сумма после серии'} value={text} index={index} count={count}
      pick={v=>Math.floor(v*count)} onPick={setPicked}>
      <svg viewBox="0 0 300 94" width="100%" aria-hidden="true">
        {rows.map((r,i)=><g key={i}>
          <line x1={x(i)} x2={x(i)} y1="4" y2="73" stroke="currentColor" strokeDasharray="3 3" opacity={index===i?.65:.18}/>
          <text x={x(i)} y="90" fill="currentColor" textAnchor="middle" fontSize="15" fontWeight={index===i?780:540}>
            {sets?r.score.join(':'):i+1}
          </text>
        </g>)}
        {[1,0].map(side=><g key={side} color={side?'var(--tournament-gold)':'var(--accent)'}>
          <polyline stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={side?2:3} fill="none"
            points={rows.map((r,i)=>x(i)+','+y(r.score[side])).join(' ')}/>
          {rows.map((r,i)=><circle key={i} cx={x(i)} cy={y(r.score[side])} r={(side?5:3)+(index===i?2:0)} fill="currentColor"/>)}
        </g>)}
      </svg>
    </ScorePlot>
  </div>;
}
