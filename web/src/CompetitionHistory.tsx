import { useMemo, useRef, useState } from 'react';
import { cupId, type Trophy } from './tournament-awards.ts';
import { comparisons, trends } from './rivals.ts';
import { competitionHistory, duelBalance, matchKey, trophies } from './competition-history.ts';
import type { Tournament } from './tournaments.ts';
import type { Diary, DiaryEntry } from './persistence.ts';
import type { RankCategory } from './sport-ranks.ts';
import type { AchievementGrant } from './achievement-ledger.ts';
import { DuelHistory, DuelScoreLine } from './DuelSheet.tsx';
import type { TournamentStage } from './tournament-stages.ts';
import { useConfirmation } from './BottomSheet.tsx';
import { Icon } from './TrainingChrome.tsx';
import { TournamentAward, TournamentMedal } from './TournamentAward.tsx';
import { QualificationTrend, RivalStory } from './RivalStory.tsx';
import { personal, selectedShots, sign, type Meeting } from './rival-story.ts';
import './competition-history.css';

export type WriteHistory=(fn:(d:Diary)=>Diary)=>Promise<boolean>;
const opponentKey=(m:Meeting)=>m.stage.opponentId??m.key;
const qualificationKey=(r:{key:string;id:string})=>JSON.stringify([r.key,r.id]);

export function CompetitionHistory({entries,tournaments,category,excluded,write,cupGrants,onSpar,showMeetings}:{
  showMeetings?:boolean;
  cupGrants:AchievementGrant[]; write:WriteHistory; entries:readonly DiaryEntry[];
  tournaments:readonly Tournament[]; category:RankCategory|null; excluded:string[];
  onSpar?:(opponent?:string,opponentId?:string)=>void;
}) {
  const [profile,setProfile]=useState('');
  const [query,setQuery]=useState('');
  const [selected,setSelected]=useState<string[]>([]);
  const [award,setAward]=useState<Trophy>();
  const [saving,setSaving]=useState(false);
  const [problem,setProblem]=useState('');
  const [notes,setNotes]=useState<Record<string,string>>({});
  const {ask,confirmation}=useConfirmation();
  const sections=useRef(new Map<string,HTMLElement>());
  const host=cupGrants.find(g=>g.id===cupId('host') && g.valid!==false);
  const {awards,matches,evidence}=useMemo(()=>{
    const result=competitionHistory(tournaments,entries,category,excluded);
    if(host) result.awards.set('host',host.competitionSource??'Организация турнира');
    return result;
  },[entries,tournaments,category,excluded,host]);
  const withdrawn=(Object.keys(trophies) as Trophy[]).filter(id=>
    !awards.has(id) && cupGrants.some(g=>g.id===cupId(id) && g.valid===false && g.competitionChanges?.length));
  const shared=useMemo(()=>comparisons(tournaments),[tournaments]);
  const profiles=new Map<string,string>();
  for(const m of matches) if(!profiles.get(opponentKey(m)))profiles.set(opponentKey(m),m.stage.opponent);
  for(const row of shared) if(!profiles.get(row.id))profiles.set(row.id,row.name);
  const includes=(name:string)=>name.toLowerCase().includes(query.trim().toLowerCase());
  const filtered=matches.filter(m=>profile?opponentKey(m)===profile:includes(m.stage.opponent));
  const visible=shared.filter(r=>profile?r.id===profile:includes(r.name));
  const individual=filtered.filter(personal);
  const chosen=matches.filter(m=>selected.includes(m.key));
  const picked=shared.filter(r=>selected.includes(qualificationKey(r)));
  const duplicate=new Set(picked.map(r=>r.key)).size!==picked.length;
  const balance=duelBalance(chosen.length?chosen:filtered);
  const known=chosen.filter(m=>m.winner);
  const shots=chosen.length?selectedShots(chosen,entries):[];
  const points=shots.reduce((n,s)=>n+s.points,0);
  const basis=award && evidence.get(award);
  const event=basis && tournaments.find(t=>t.id===basis.event);
  function openMatch(m:Meeting) {
    const section=sections.current.get(m.key);
    if(!section)return;
    const details=section.querySelector('details.match-history');
    details?.setAttribute('open','');
    section.focus({preventScroll:true});
    section.scrollIntoView({block:'start'});
  }
  async function patch(ids:string[],change:Partial<TournamentStage>) {
    if(saving)return;
    setSaving(true);setProblem('');
    const apply=(event:string|null,start:string)=><T extends TournamentStage>(s:T)=>
      ids.includes(matchKey(event,start,s.id))?{...s,...change}:!s.rivals || !change.opponentId?s:
      {...s,rivals:s.rivals.map(r=>ids.includes(JSON.stringify([matchKey(event,start,s.id),r.id]))?{...r,id:change.opponentId!}:r)};
    try {
      const ok=await write(d=>({...d,entries:d.entries.map(e=>!e.practice.sparrings?e:{...e,practice:{...e.practice,sparrings:e.practice.sparrings.map(apply(null,e.id))}}),
        tournaments:d.tournaments?.map(t=>({...t,starts:t.starts.map(s=>s.stages?{...s,stages:s.stages.map(apply(t.id,s.id))}:s)}))}));
      if(!ok){setProblem('Не удалось сохранить изменения. Повтори попытку.');return;}
      if(change.opponentId){
        setSelected([]);setQuery('');setProfile(ids.length>1?change.opponentId:'');
      }
    } catch {setProblem('Не удалось сохранить изменения. Повтори попытку.');}
    finally {setSaving(false);}
  }
  function checkbox(id:string){
    return <input type="checkbox" checked={selected.includes(id)} onChange={e=>setSelected(e.target.checked?[...selected,id]:selected.filter(k=>k!==id))}/>;
  }
  function split(id:string){
    return <button type="button" className="text-action" disabled={saving} onClick={()=>void patch([id],{opponentId:crypto.randomUUID()})}>Отдельная карточка</button>;
  }
  return <>
    {(!!matches.length || !!shared.length) && <details open={showMeetings} className="tournament-card rival-book"><summary>{matches.length?'Дуэли · '+matches.length:'Соперники'}</summary>
      <div className="rival-body">
        {!profile && <input type="search" aria-label="Поиск соперника" placeholder="Поиск соперника" value={query} onChange={e=>setQuery(e.target.value)}/>}
        <select aria-label="Карточка соперника" value={profile} onChange={e=>{setProfile(e.target.value);setQuery('');setSelected([]);}}>
          <option value="">Все соперники</option>{[...profiles].map(([id,name],i)=>
            (profile || includes(name)) && <option key={id} value={id}>{name||'Без имени'} · №{i+1}</option>)}
        </select>
        {profile && <RivalStory key={profile} name={profiles.get(profile)??''} rows={individual} onOpen={openMatch}
          onSpar={onSpar && (name=>onSpar(name,individual[0]?.stage.opponentId))}/>}
        {profile && ['Спарринги','Турнирные дуэли'].map((title,i)=>{
          const rows=individual.filter(m=>(m.source==='Спарринг'||m.source==='Групповой спарринг')===(i===0));
          return rows.length>0 && <div className="rival-stat" key={title}>
            <span>{title}</span><b>{rows.filter(r=>r.winner==='win').length} В · {rows.filter(r=>r.winner==='loss').length} П</b>
            {rows.some(r=>!r.winner) && <small>Без исхода · {rows.filter(r=>!r.winner).length}</small>}
          </div>;
        })}
        {selected.length>0 && <div className="rival-stat">
          <b>Выбрано · {selected.length}</b><button type="button" className="text-action" onClick={()=>setSelected([])}>Снять выбор</button>
          {!!chosen.length && <small>Побед {known.filter(m=>m.winner==='win').length} из {known.length} с известным исходом</small>}
        </div>}
        {balance.wins+balance.losses+balance.draws>0 && <div className="rival-stat">
          <span>Известные сеты</span><b>{balance.wins} В · {balance.losses} П · {balance.draws} Н</b>
        </div>}
        {balance.ties>0 && <div className="rival-stat"><span>Перестрелки</span><b>Побед {balance.tieWins} из {balance.ties}</b></div>}
        {balance.technical>0 && <small>Технические исходы и прерванные матчи · {balance.technical}</small>}
        {balance.conflicts>0 && <small>Требуют сверки · {balance.conflicts}</small>}
        {!!shots.length && <small>{points} за {shots.length} стр. · среднее {(points/shots.length).toFixed(2).replace('.',',')} · 7+ {shots.filter(s=>s.points>=7).length}/{shots.length} · с координатами {shots.filter(s=>s.point || s.missPoint).length}</small>}
        {chosen.length+picked.length>1 && !profile && (duplicate?<small>Нельзя объединить двух участников одной квалификации.</small>:
          <button type="button" className="text-action" disabled={saving} onClick={()=>ask({title:'Объединить в одну карточку?',
            detail:[...new Set([...chosen.map(m=>m.stage.opponent||'Без имени'),...picked.map(r=>r.name)])].join(' · '),
            action:'Объединить',accept:()=>void patch([...chosen.map(m=>m.key),...picked.map(qualificationKey)],{opponentId:crypto.randomUUID()})})}>
            Объединить выбранные встречи в карточку</button>)}
        {problem && <span role="alert">{problem}</span>}
        {!filtered.length && !visible.length && <small>Нет совпадений</small>}
        {!!visible.length && <h3>Общие квалификации</h3>}
        {profile && trends(visible).map(group=><QualificationTrend key={profile+group.first.group} group={group}/>)}
        {[...visible].reverse().map(r=>{
          const id=qualificationKey(r);
          return <section className="ts-block" key={id}>
            <label>{checkbox(id)}{r.name} · {r.date}</label>
            <small>{r.title} · {r.conditions} · {r.arrows} стр. · {r.source}</small>
            <strong>{r.own??'—'} против {r.points}{r.gap!==null && ' · '+sign(r.gap)}</strong>
            {profile && (filtered.length>0 || visible.length>1) && split(id)}
          </section>;
        })}
        {!!filtered.length && <h3>Все встречи · {filtered.length}</h3>}
        {filtered.map(({key,stage,source,date,entry,view,result})=>{
          const series=view?.series??entry?.practice.rounds.flatMap(r=>r.series)??[];
          const note=notes[key]??stage.opponentNote??'';
          return <section className="ts-block" key={key} tabIndex={-1}
            ref={node=>{if(node)sections.current.set(key,node);else sections.current.delete(key);}}>
            <label>{source!=='Групповой спарринг' && checkbox(key)}{stage.opponent || 'Соперник'} · {date}</label>
            <small>{source}{stage.title?' · '+stage.title:''}</small>
            {stage.result && (result?.state!=='complete'||stage.result.replaceAll(' ','')!==result.score.join(':')) && <strong>Протокол · {stage.result}</strong>}
            <DuelScoreLine stage={view?.stage??stage} series={series}/>
            {stage.duel && <details className="match-history"><summary>Ход встречи</summary>
              <DuelHistory stage={view?.stage??stage} series={series}/>
            </details>}
            {source!=='Групповой спарринг' && <details><summary>{stage.opponent.trim()||'Соперник'} · заметка</summary>
              {stage.opponentId && split(key)}
              <form onSubmit={e=>{e.preventDefault();void patch([key],{opponentNote:note});}}>
                <textarea aria-label="Заметка о встрече" maxLength={1000} value={note} onChange={e=>setNotes({...notes,[key]:e.target.value})}/>
                <button className="text-action" disabled={saving || note===(stage.opponentNote??'')}>Сохранить заметку</button>
              </form>
            </details>}
          </section>;
        })}
      </div>
    </details>}
    {(awards.size>0 || withdrawn.length>0) && <details className="tournament-card rival-cups"><summary>Турнирные достижения · {awards.size}</summary>
      {[...awards.keys(),...withdrawn].map(id=>{
        const source=awards.get(id)??'Основание отозвано';
        const grant=cupGrants.find(g=>g.id===cupId(id));
        const changes=grant?.competitionChanges;
        const proof=evidence.get(id);
        const medal=proof && (id==='medal'||id==='gold') && tournaments.find(t=>t.id===proof.event)?.starts.find(s=>s.id===proof.start)?.medal;
        const body=<>{medal?<TournamentMedal medal={medal}/>:<Icon name={id==='host'?'group':'trophy'}/>}
          <span><strong>{trophies[id]}</strong><small>{source}</small></span></>;
        return <div key={id} data-revoked={!awards.has(id) || undefined}>
          {proof?<button type="button" className="rival-focus" onClick={()=>setAward(id)}>{body}<Icon name="right"/></button>:<div className="rival-focus">{body}</div>}
          {!!changes?.length && <details><summary>История подтверждений · {changes.length}</summary>
            {changes.map((c,i)=><p key={i}>{c.at.slice(0,10)} · {c.source} · {c.valid?'Подтверждено':'Отозвано'} · версия {c.evidence.revision}</p>)}
          </details>}
        </div>;
      })}
    </details>}
    {event && basis && <TournamentAward tournament={event} start={event.starts.find(s=>s.id===basis.start)}
      trophy={award} stageId={basis.stage} onClose={()=>setAward(undefined)}/>}
    {confirmation}
  </>;
}
