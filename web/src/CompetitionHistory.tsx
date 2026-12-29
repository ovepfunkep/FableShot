import {cupId} from './tournament-awards.ts';
import {comparisons,trends} from './rivals.ts';
import { useMemo, useState } from 'react';
import { competitionHistory,duelBalance,matchKey,trophies } from './competition-history.ts';
import type { Tournament } from './tournaments.ts';
import type { DiaryEntry } from './persistence.ts';
import type { RankCategory } from './sport-ranks.ts';
import { DuelHistory,DuelScoreLine } from './DuelSheet.tsx';


import type { Diary } from './persistence.ts';
import type { TournamentStage } from './tournament-stages.ts';
export type WriteHistory=(fn:(d:Diary)=>Diary)=>Promise<boolean>;
export function CompetitionHistory({entries,tournaments,category,excluded,write,cupGrants}:{cupGrants:import('./achievement-ledger.ts').AchievementGrant[];write:WriteHistory;entries:readonly DiaryEntry[];tournaments:readonly Tournament[];category:RankCategory|null;excluded:string[]}) {
  const [profile,setProfile]=useState('');
  const [query,setQuery]=useState('');
  const [selected,setSelected]=useState<string[]>([]);
  const host=cupGrants.find(g=>g.id===cupId('host') && g.valid!==false);
  const {awards,matches}=useMemo(()=>{
    const result=competitionHistory(tournaments,entries,category,excluded);
    if(host) result.awards.set('host',host.competitionSource??'Организация турнира');
    return result;
  },[entries,tournaments,category,excluded,host]);
  const withdrawn=(Object.keys(trophies) as (keyof typeof trophies)[]).filter(id=>
    !awards.has(id) && cupGrants.some(g=>g.id===cupId(id) && g.valid===false && g.competitionChanges?.length));
  const filtered=matches.filter(m=>(!profile || (m.stage.opponentId??m.key)===profile) && m.stage.opponent.toLowerCase().includes(query.toLowerCase()));
  const chosen=filtered.filter(m=>selected.includes(m.key));
  const profiles=new Map(matches.map(m=>[m.stage.opponentId??m.key,m.stage.opponent||'Без имени']));
  const shared=useMemo(()=>comparisons(tournaments),[tournaments]);
  for(const row of shared) profiles.set(row.id,row.name);
  const visible=shared.filter(r=>(!profile || r.id===profile) && r.name.toLowerCase().includes(query.toLowerCase()));
  const picked=visible.filter(r=>selected.includes(JSON.stringify([r.key,r.id])));
  const sign=(n:number)=>n>0?'+'+n:String(n);
  async function patch(ids:string[],change:Partial<TournamentStage>) {
    const apply=(event:string|null,start:string)=><T extends TournamentStage>(s:T)=>
      ids.includes(matchKey(event,start,s.id))?{...s,...change}:!s.rivals || !change.opponentId?s:
      {...s,rivals:s.rivals.map(r=>ids.includes(JSON.stringify([matchKey(event,start,s.id),r.id]))?{...r,id:change.opponentId!}:r)};
    const ok=await write(d=>({...d,entries:d.entries.map(e=>!e.practice.sparrings?e:{...e,practice:{...e.practice,sparrings:e.practice.sparrings.map(apply(null,e.id))}}),
      tournaments:d.tournaments?.map(t=>({...t,starts:t.starts.map(s=>s.stages?{...s,stages:s.stages.map(apply(t.id,s.id))}:s)}))}));
    if(ok) {setSelected([]);setProfile('');}
  }
  const balance=duelBalance(chosen.length?chosen:filtered);
  const known=chosen.filter(m=>m.winner);
  const seen=new Set<string>();
  const shots=chosen.flatMap(m=>m.view?m.view.series.flatMap(s=>s.shots):m.entry?.practice.rounds.flatMap(r=>r.series.flatMap(s=>{
    const key=JSON.stringify([m.entry!.id,s.id]);
    if(seen.has(key)||!m.stage.seriesIds.includes(s.id))return [];
    seen.add(key);return s.shots;
  }))??[]);
  const points=shots.reduce((n,s)=>n+s.points,0);
  return <>
    {(!!matches.length || !!shared.length) && <details className="tournament-card"><summary>{matches.length?'Дуэли · '+matches.length:'Соперники'}</summary>
      <input type="search" aria-label="Поиск соперника" placeholder="Соперник" value={query} onChange={e=>setQuery(e.target.value)}/>
      <select aria-label="Карточка соперника" value={profile} onChange={e=>{setProfile(e.target.value);setSelected([]);}}>
        <option value="">Все соперники</option>{[...profiles].map(([id,name],i)=><option key={id} value={id}>{name} · №{i+1}</option>)}
      </select>
      {profile && !filtered.length && <p>Личных встреч пока нет</p>}
      {profile && trends(visible).map(({first,delta,n})=><p key={first.group}>{first.conditions} · {first.arrows} стр. · стартов {n}
        {delta!==null && ' · изменение разницы '+sign(delta)+' очк.'}</p>)}
      {[...visible].reverse().map(r=>{
        const id=JSON.stringify([r.key,r.id]);
        return <section className="ts-block" key={id}>
          <label><input type="checkbox" checked={selected.includes(id)} onChange={e=>setSelected(e.target.checked?[...selected,id]:selected.filter(k=>k!==id))}/>
            {r.name} · {r.date}</label>
          <small>{r.title} · {r.conditions} · {r.arrows} стр.</small>
          <strong>{r.own??'—'} против {r.points}{r.gap!==null && ' · '+sign(r.gap)}</strong>
          {profile && (filtered.length>0 || visible.length>1) && <button className="text-action" onClick={()=>void patch([id],{opponentId:crypto.randomUUID()})}>Отдельная карточка</button>}
        </section>;
      })}
      {profile && ['Спарринги','Турнирные дуэли'].map((title,i)=>{
        const rows=filtered.filter(m=>(m.source==='Спарринг')===(i===0));
        return rows.length>0 && <p key={title}>{title} · побед {rows.filter(r=>r.winner==='win').length}, поражений {rows.filter(r=>r.winner==='loss').length}, без исхода {rows.filter(r=>!r.winner).length}</p>;
      })}
      {!!chosen.length && <p>Выбрано {chosen.length} · побед {known.filter(m=>m.winner==='win').length} из {known.length} с известным исходом</p>}
      {balance.wins+balance.losses+balance.draws>0 && <p>Известные сеты · побед {balance.wins}, поражений {balance.losses}, ничьих {balance.draws}</p>}
      {balance.ties>0 && <p>Перестрелки · побед {balance.tieWins} из {balance.ties}</p>}
      {balance.technical>0 && <p>Технические исходы и прерванные матчи · {balance.technical}</p>}
      {balance.conflicts>0 && <p>Требуют сверки · {balance.conflicts}</p>}
      {!!shots.length && <p>{points} за {shots.length} стр. · среднее {(points/shots.length).toFixed(2).replace('.',',')} · 7+ {shots.filter(s=>s.points>=7).length}/{shots.length} · с координатами {shots.filter(s=>s.point || s.missPoint).length}</p>}
      {chosen.length+picked.length>1 && <button className="text-action" disabled={new Set(picked.map(r=>r.key)).size!==picked.length} onClick={()=>void patch([...chosen.map(m=>m.key),...picked.map(r=>JSON.stringify([r.key,r.id]))],{opponentId:crypto.randomUUID()})}>Объединить выбранные встречи в карточку</button>}
      {filtered.map(({key,stage,source,date,entry,view})=>{
        const series=entry?.practice.rounds.flatMap(r=>r.series)??[];
        return <section className="ts-block" key={key}>
          <label><input type="checkbox" checked={selected.includes(key)} onChange={e=>setSelected(e.target.checked?[...selected,key]:selected.filter(id=>id!==key))}/>
            {stage.opponent || 'Соперник'} · {date}</label>
          <small>{source} {stage.result}</small>
          <DuelScoreLine stage={view?.stage??stage} series={view?.series??series}/>
          <DuelHistory stage={view?.stage??stage} series={view?.series??series}/>
          <details><summary>Соперник и заметка</summary>
            {stage.opponentId && <button className="text-action" onClick={()=>void patch([key],{opponentId:crypto.randomUUID()})}>Отдельная карточка</button>}
            <form onSubmit={e=>{e.preventDefault();void patch([key],{opponentNote:String(new FormData(e.currentTarget).get('note')??'')});}}>
              <textarea name="note" aria-label="Заметка о встрече" maxLength={1000} defaultValue={stage.opponentNote}/>
              <button className="text-action">Сохранить заметку</button>
            </form>
          </details>
        </section>;
      })}
    </details>}
    {(awards.size>0 || withdrawn.length>0) && <details className="tournament-card"><summary>Турнирные достижения · {awards.size}</summary>
      {[...awards.keys(),...withdrawn].map(id=>{
        const source=awards.get(id)??'Основание отозвано';
        const grant=cupGrants.find(g=>g.id===cupId(id));
        const changes=grant?.competitionChanges;
        return <div key={id}><p><strong>{trophies[id]}</strong><br/>{source}</p>
          {!!changes?.length && <details><summary>История подтверждений · {changes.length}</summary>
            {changes.map((c,i)=><p key={i}>{c.at.slice(0,10)} · {c.source} · {c.valid?'Подтверждено':'Отозвано'} · версия {c.evidence.revision}</p>)}
          </details>}
        </div>;
      })}
    </details>}
  </>;
}
