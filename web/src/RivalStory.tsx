import { useState } from 'react';
import { ScorePlot } from './DuelTrend.tsx';
import { rivalry, sign, type Meeting } from './rival-story.ts';
import { Icon } from './TrainingChrome.tsx';
import type { trends } from './rivals.ts';

export function RivalStory({name,rows,onOpen,onSpar}:{
  name:string; rows:Meeting[]; onOpen:(m:Meeting)=>void; onSpar?:(opponent?:string)=>void;
}){
  const [picked,setPicked]=useState<string>();
  const {ordered,steps,wins,losses,unknown}=rivalry(rows);
  const known=wins+losses, count=ordered.length;
  const at=ordered.findIndex(m=>m.key===picked);
  const index=at<0?count-1:at;
  const match=ordered[index];
  const max=steps.reduce((n,t)=>Math.max(n,Math.abs(t)),2);
  const x=(i:number)=>14+302*i/count,y=(v:number)=>66-43*v/max;
  const rival=name.trim() || 'Соперник';
  const score=match?.result?.state==='complete'?match.result.score.join(' : '):match?.stage.result;
  return <section className="rival-story" aria-label="Личные встречи">
    <div className="rival-vs">
      <span>Вы</span><span>{name || 'Без имени'}</span>
      <b>{wins}</b><span>:</span><b>{losses}</b>
    </div>
    {!!known && <div className="rival-meter"><i style={{width:100*wins/known+'%'}}/></div>}
    <small>{!count?'Личных встреч пока нет':'Победы в личных встречах · '+known+' с итогом'+(unknown?' · без исхода '+unknown:'')}</small>
    {!!steps.length && <>
      <h3>Перевес по победам</h3>
      <ScorePlot index={index} count={count} label="Перевес по победам"
        value={match.date+' · '+sign(steps[index+1])} onPick={i=>setPicked(ordered[i].key)}
        pick={v=>Math.round((v*330-14)/302*count)-1}>
        <svg viewBox="0 0 330 138" aria-hidden="true">
          <path d="M10 66H322" stroke="currentColor" opacity=".36" strokeDasharray="3 4"/>
          {steps.slice(1).map((v,i)=>{
            const a=x(i),b=x(i+1),prev=steps[i];
            const line='M'+a+' '+y(prev)+'L'+b+' '+y(v);
            return <g key={i}>
              <path d={line+'V66H'+a+'Z'} fill={v+prev<0?'var(--tournament-gold)':'var(--accent)'} opacity=".19"/>
              <path d={line} fill="none" stroke={v<prev?'var(--tournament-gold)':'var(--accent)'} strokeWidth="2.75" strokeLinecap="round"/>
            </g>;
          })}
          {steps.map((v,i)=><circle key={i} cx={x(i)} cy={y(v)} r={i===index+1?6:Math.min(3,120/count)}
            fill="currentColor" stroke="var(--orbit-base)" strokeWidth={count>50?0:1.5}/>)}
          <g fontSize="14" fill="currentColor">
            <text x="12" y="14">Вы впереди</text><text x="12" y="132">{rival.length>20?rival.slice(0,19)+'…':rival} впереди</text>
            <text x="318" y="14" textAnchor="end" fontWeight="750">{sign(steps[index+1])}</text>
          </g>
        </svg>
      </ScorePlot>
      <button type="button" className="rival-focus" onClick={()=>onOpen(match)}>
        <span>{match.source}<small>{match.date}{match.stage.title?' · '+match.stage.title:''}</small></span>
        <b>{score || (match.winner==='win'?'Победа':'Поражение')}</b><Icon name="right"/>
      </button>
    </>}
    {count>0 && <>
      <h3>Последние встречи</h3>
      <div className="rival-recent">
        {ordered.slice(-6).map(m=><button type="button" key={m.key} data-result={m.winner}
          aria-label={m.date+' · '+(m.winner==='win'?'Победа':m.winner==='loss'?'Поражение':'Без исхода')}
          aria-pressed={steps.length?m===match:undefined} onClick={()=>steps.length?setPicked(m.key):onOpen(m)}>
          {m.winner==='win'?'В':m.winner==='loss'?'П':'?'}
        </button>)}
      </div>
    </>}
    {onSpar && count>0 && <button type="button" className="primary" onClick={()=>onSpar(name || undefined)}>Реванш</button>}
  </section>;
}

export function QualificationTrend({group}:{group:ReturnType<typeof trends>[number]}) {
  const [picked,setPicked]=useState<number>();
  const {first,n,delta,rows}=group;
  const index=Math.min(picked??n-1,n-1),row=rows[index];
  const max=rows.reduce((v,r)=>Math.max(v,Math.abs(r.gap!)),1);
  const x=(i:number)=>14+272*i/(n-1);
  const y=(v:number)=>46-35*v/max;
  return <section className="rival-qualification">
    <b>{first.conditions} · {first.arrows} стр. · стартов {n}</b>
    {delta!==null && <small>Изменение разницы {sign(delta)} очк.</small>}
    {n>1 && <>
      <ScorePlot label="Разница в квалификациях" value={row.date+' · '+sign(row.gap!)} index={index} count={n}
        pick={v=>Math.round((v*300-14)/272*(n-1))} onPick={setPicked}>
        <svg viewBox="0 0 300 92" aria-hidden="true">
          <path d="M8 46H292" stroke="currentColor" opacity=".4" strokeDasharray="3 3"/>
          <polyline stroke="var(--accent)" strokeLinejoin="round" fill="none" strokeWidth="3"
            points={rows.map((r,i)=>x(i)+','+y(r.gap!)).join(' ')}/>
          {rows.map((r,i)=><circle key={r.key} cx={x(i)} cy={y(r.gap!)} r={i===index?6:Math.min(3,100/n)} fill="currentColor"/>)}
        </svg>
      </ScorePlot>
      <span>{row.date} · {row.own} − {row.points} = {sign(row.gap!)}</span>
    </>}
  </section>;
}
