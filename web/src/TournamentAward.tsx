import { useId, useState } from 'react';
import { BottomSheet } from './BottomSheet.tsx';
import { Icon } from './TrainingChrome.tsx';
import { tournamentTitle, type Tournament, type TournamentStart } from './tournaments.ts';
import { cupId, tournamentAwards, trophies, type Trophy } from './tournament-awards.ts';
import './tournament-award.css';

type Medal = NonNullable<TournamentStart['medal']>;
const metals = {
  gold: ['#975011','#f2ad3f','#fff4ba','#623509','#27343a'],
  silver: ['#46556c','#bbd3e2','#f8fdff','#223748','#22384f'],
  bronze: ['#833a1a','#de8756','#ffdeb0','#612614','#432726'],
};
const medalTitle = { gold: 'Золото', silver: 'Серебро', bronze: 'Бронза' };
const medalNumber = { gold: 1, silver: 2, bronze: 3 };
const title: Record<Trophy,string> = {
  start:'Первый старт', win:'Первая победа', tie:'Победа в перестрелке', comeback:'Камбэк с 0:4',
  final:'Первый финал', medal:'Первая медаль', gold:'Первое золото', record:'Личный рекорд', host:'Турнир проведён',
};

// Small list tokens intentionally omit the engraved face and the moving pendant.
export function TournamentMedal({medal, large = false}: {medal:Medal; large?:boolean}) {
  const id = useId();
  const fill = (name:string) => 'url(#'+id+name+')';
  const [edge,metal,shine,shadow,enamel] = metals[medal];
  return <svg className={large?'cup-medal cup-medal-large':'cup-medal'} data-metal={medal} role="img"
    aria-label={medalTitle[medal]} viewBox={large?'-180 -175 360 330':'-108 -166 216 280'} width={large?360:32} height={large?330:40}>
    <defs>
      <linearGradient id={id+'alloy'} x2=".8" y2="1">
        {[edge,shine,metal,edge,metal,shine,metal].map((c,i)=><stop key={i} offset={i/6} stopColor={c}/>)}
      </linearGradient>
      <linearGradient id={id+'edge'} x2=".35" y2="1">
        <stop stopColor={shine}/><stop offset=".62" stopColor={metal}/><stop offset="1" stopColor={edge}/>
      </linearGradient>
      <radialGradient id={id+'mid'} cx=".4" cy=".2" r=".9">
        <stop stopColor={enamel}/><stop offset="1" stopColor="#081622"/>
      </radialGradient>
      <linearGradient id={id+'silk'}>
        <stop stopColor="#0a222f"/><stop offset=".4" stopColor="#34526a"/><stop offset=".63" stopColor="#1b364c"/><stop offset="1" stopColor="#091a2b"/>
      </linearGradient>
      {large && <><linearGradient id={id+'light'}>
        <stop stopColor="#fff" stopOpacity="0"/><stop offset=".63" stopColor="#fff" stopOpacity=".4"/><stop offset="1" stopColor="#fff" stopOpacity="0"/>
      </linearGradient><clipPath id={id+'cut'}><circle r="102"/></clipPath></>}
    </defs>
    <g transform={large?'translate(0 26)':undefined}>
      {large && <>
        <g fill="none" stroke="currentColor">
          {[116,134,152].map((r,i)=><circle key={r} className="cup-arc" style={{animationDelay:i*90+'ms'}} r={r}
            strokeDasharray={i===1?'1 6':'42 14 2 4 120 22'} opacity={i===1?.71:.36}/>)}
        </g>
        <g className="cup-rays" stroke="currentColor">
          {Array.from({length:72},(_,i)=><path key={i} d={'M0 -107V-'+(110+(i%6===0?54:(i%4)*12))}
            transform={'rotate('+i*5+')'} strokeWidth={i%6===0?2:1}/>)}
        </g>
      </>}
      <g className="cup-pendant">
        {[1,-1].map(side=><g key={side} transform={'scale('+side+' 1)'}>
          <path d="M-112 -198H-53L22 -98H-35Z" fill={fill('silk')}/>
          <path d="M-105 -198L-31 -101M-60 -198L11 -101" stroke={metal} strokeWidth="2"/>
          <path d="M-99 -198L-26 -101M-66 -198L6 -101" stroke={shine}/>
        </g>)}
        <rect x="-32" y="-119" width="64" height="22" rx="7" stroke={fill('alloy')} strokeWidth="7" fill="none"/>
        <g className="cup-face">
          <circle r="103" cy="4" fill={shadow}/><circle r="103" fill={fill('alloy')} stroke={shine}/>
          <circle r="97" fill="none" stroke={shadow} strokeWidth="6" strokeDasharray="1 3" opacity=".6"/>
          <circle r={large?91:82} fill={fill('mid')} stroke={shadow} strokeWidth="2"/>
          {large && <>
            <circle r="87" fill="none" stroke={fill('edge')} strokeWidth="1.5"/>
            {[24,36,48,60,72].map(r=><circle key={r} r={r} stroke={metal} opacity=".16" fill="none"/>)}
            {[1,-1].map(side=><g key={side} transform={'scale('+side+' 1)'} fill={fill('edge')}>
              {Array.from({length:9},(_,j)=><path key={j} d="M13 68Q16 57 29 54Q26 65 13 68M14 69Q24 77 36 67Q28 66 14 69" transform={'rotate('+(-j*13)+')'}/>)}
            </g>)}
            <g fill="none" stroke={shine} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" transform="translate(-16 -78)">
              <path d="M25 15a11.5 11.5 0 1 1-10-10M14 17 26 5m-6 6 1-6 8-3-2 8-7 1Z"/><circle cx="14" cy="17" r="3" fill={shine}/>
            </g>
            <path d="M-48 54L-28 39L-15 47L0 34L14 47L26 40L46 55L26 44L10 55L0 39L-13 55L-29 44Z" fill={fill('edge')}/>
            <path d="M0 63L6 69L0 75L-6 69Z" fill={shine}/>
          </>}
          <text textAnchor="middle" y={large?26:44} fill={fill('edge')} fontSize={large?81:128} fontWeight="800" stroke={shine} strokeWidth=".7">{medalNumber[medal]}</text>
          {large && <g clipPath={fill('cut')}><path className="cup-glint" d="M-111 121L8 -121H111L-8 121Z" fill={fill('light')}/></g>}
        </g>
      </g>
    </g>
  </svg>;
}

export function TournamentAward({ tournament, start, onClose, premiere=false, trophy, stageId }: {
  tournament:Tournament; start?:TournamentStart; onClose:()=>void; premiere?:boolean; trophy?:Trophy; stageId?:string;
}) {
  const [chosen,setChosen]=useState(start?.id);
  const medals = tournament.starts.filter(s=>s.status==='participated' && s.medal)
    .sort((a,b)=>medalNumber[a.medal!]-medalNumber[b.medal!]);
  const focus = start ?? medals.find(s=>s.id===chosen) ?? medals[0];
  const medal = (!trophy || trophy==='gold' || trophy==='medal') && focus?.status==='participated' ? focus.medal : undefined;
  const heading = trophy ? title[trophy] : medal ? medalTitle[medal] : 'Турнир завершён';
  const stage = stageId && focus?.stages?.find(s=>s.id===stageId);
  const path = focus?.stages?.filter(s=>s.kind==='duel' && (s.result || s.decision==='win' || s.decision==='loss')) ?? [];
  const played = stage ? [stage] : medal ? path : [];
  return <BottomSheet title={heading} onClose={onClose} tag="cup-award" className="cup-award" handleOnly startAtTop>
    <div className="cup-scene" data-premiere={premiere && !chosen || undefined}>
      <strong>{tournamentTitle(tournament)}</strong>
      <small>{[new Date((tournament.to || tournament.from)+'T12:00:00').toLocaleDateString('ru-RU',{dateStyle:'long'}), focus?.category].filter(Boolean).join(' · ')}</small>
      {medal ? <TournamentMedal medal={medal} large/> : <div className="cup-symbol">
        {trophy==='final' ? <svg viewBox="0 0 160 110" aria-hidden="true"><path d="M5 22H58V88H5M58 55H114" fill="none" stroke="currentColor" strokeWidth="4"/><circle cx="126" cy="55" r="13" fill="currentColor"/></svg>
          : trophy==='record' && stage && stage.result ? <b>{stage.result}</b> : <Icon name={trophy==='start'?'target':trophy==='host'?'group':'trophy'}/>}
      </div>}
      <div className="cup-caption">
        <h2>{heading}</h2>
        {medal && focus.place!=null && <strong>{focus.place} место{focus.participants?' из '+focus.participants:''}</strong>}
        {focus?.result && medal && <span>{focus.result}</span>}
        {trophy && <small>{trophies[trophy]}</small>}
      </div>
      {!start && medals.length>1 && <div className="cup-choices">
        {medals.map((s,i)=><button type="button" key={s.id} aria-pressed={focus===s} onClick={()=>setChosen(s.id)}>
          <TournamentMedal medal={s.medal!}/>{s.category || 'Старт '+(i+1)}</button>)}
      </div>}
    </div>
    {played.map(s=><div key={s.id} className="cup-stage">
      <span>{s.title || (s.goldFinal?'Финал':'')}{s.title && s.opponent?' · ':''}{s.opponent}</span>
      <b>{s.result || (s.decision==='win'?'Победа':s.decision==='loss'?'Поражение':'')}</b>
    </div>)}
    {trophy && <small>{tournamentAwards.find(a=>a.id===cupId(trophy))?.description}</small>}
  </BottomSheet>;
}
