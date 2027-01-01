import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { ArenaDraw, ArenaProgress } from './ArenaDraw.tsx';
import { clubAlerts, feeder, isBronze } from './arena-dispatch.ts';
import { bowCategoryName } from './equipment.ts';
import { Icon } from './TrainingChrome.tsx';
import { scoreColor } from './score-appearance.ts';
import { ArenaClubTimer } from './ArenaClubTimer.tsx';
import { AutoPreview, ClubRoster, ClubSetup } from './ArenaClubSetup.tsx';
import type { Dispatch } from './ArenaClubSetup.tsx';
import { useConfirmation } from './BottomSheet.tsx';
import { commandRevision, confirmedCardsKey, reviewBranch, cardPoints, formTeams, personalTable, dependentStarted, finalPlaces, entries, entry, marks, matches, points, standings } from './arena-club.ts';
import type { Athlete, Club, ClubMatch, Mark, QualificationMode, SeedSource } from './arena-club.ts';
import type { LocalClub } from './arena-club-local.ts';

const PersonalView=createContext('');
function entryName(club:Club,id:string) {
  return club.rules.size === 1 ? club.people.find(p => p.id === id)?.name ?? id : id;
}
function ScoreCard({club,stage,end,p,send}:{club:Club;stage:string;end:number;p:Athlete;send:Dispatch}) {
  const mine=useContext(PersonalView);
  const prior = club.cards.find(c => c.stage === stage && c.end === end && c.athlete === p.id);
  const [rawTotal,setRawTotal]=useState(String(prior?.rawTotal??''));
  const [total,setTotal]=useState(String(prior?.announced??''));
  const [shots,setShots] = useState<Mark[]>(prior?.shots ?? []);
  const [reason,setReason] = useState('');
  const count = stage === 'Q' ? club.rules.arrows : club.rules.duelArrows;
  return <details className="arena-side arena-scorecard" hidden={!!mine && mine!==p.id}><summary><span className="arena-scorecard-person"><strong>{p.name}</strong><small>{[p.team,p.shield && p.shield+'/'+p.face].filter(Boolean).join(' · ')}</small></span><span className="arena-scorecard-score">{prior ? <><small>{prior.shots.join(' · ')}</small><b>→ {cardPoints(club,p,prior)??'Нужно уточнить'}</b></> : <small>Ввод</small>}</span></summary>
    <div className="arena-stack arena-scorecard-body">
      {!shots.length && <label>Фактическая сумма<input type="number" min={0} max={count*10} value={rawTotal} onChange={e=>setRawTotal(e.target.value)}/></label>}
      {!shots.length && <label>Турнирная сумма<input type="number" step="0.01" min={0} placeholder="Или введи стрелы" value={total} onChange={e=>setTotal(e.target.value)}/></label>}
      {!total && !rawTotal && <><div className="arena-line"><div className="arena-shot-chips">{Array.from({length:count},(_,i) => {
        const mark=shots[i], raw=mark === 'M' ? 0 : mark === 'X' ? 10 : Number(mark);
        return <span key={i} style={mark ? {background:scoreColor(raw),color:[0,3,4].includes(raw) ? '#fff' : '#111811'} : undefined}>{mark ?? '—'}</span>;
      })}</div><b className="arena-total">{points(club,p,shots)}</b><button className="arena-icon-action" aria-label="Убрать стрелу" disabled={!shots.length} onClick={() => setShots(shots.slice(0,-1))}><Icon name="undo"/></button></div>
      <div className="arena-pad">{marks.map(m => { const raw=m === 'M' ? 0 : m === 'X' ? 10 : Number(m); return <button key={m} style={{background:scoreColor(raw),color:[0,3,4].includes(raw) ? '#fff' : '#111811'}} disabled={shots.length >= count} onClick={() => setShots([...shots,m])}>{m}</button>; })}</div>
      </>}
      {prior && <label>Причина исправления<input value={reason} maxLength={80} onChange={e => setReason(e.target.value)}/></label>}
      <button className="primary" disabled={(!total && !rawTotal && shots.length !== count) || (!!prior && !reason.trim())}
        onClick={() => void send({type:'card',card:{stage,end,athlete:p.id,shots,...(rawTotal?{rawTotal:+rawTotal}:{}),...(total?{announced:+total}:{})},...(prior && {reason:reason.trim()})})}>Сохранить серию</button>
    </div>
  </details>;
}
function SeedForm({club,send}:{club:Club;send:Dispatch}) {
  const table = standings(club);
  const combined = club.rules.format === 'combined';
  const skipped = club.qualification === 'skip';
  const [source,setSource] = useState<SeedSource>(skipped ? 'manual' : 'scores');
  const [order,setOrder] = useState(() => table.map(r => r.id));
  const [reason,setReason] = useState('');
  const tied = table.some((r,i) => i>0 && r.total === table[i-1].total);
  const needsReason = !skipped && (source !== 'scores' || tied);
  function choose(mode:SeedSource) {
    const next = table.map(r => r.id);
    if (mode === 'random') for (let i=next.length-1;i>0;i--) {
      const j = Math.floor(Math.random()*(i+1));
      [next[i],next[j]] = [next[j],next[i]];
    }
    setSource(mode); setOrder(next); setReason('');
  }
  const preview = matches({...club,seeds:order});
  return <section className="arena-stack arena-form-section arena-seeding">
    {combined || !skipped ? <label>{combined ? 'Посев' : 'Места'}<select value={source} onChange={e => choose(e.target.value as SeedSource)}>
      {!skipped && <option value="scores">Авто по очкам</option>}
      <option value="manual">Вручную</option>
      {combined && <option value="random">Жеребьёвка</option>}
    </select></label> : <h3>Места вручную</h3>}
    {order.map((id,i) => <div key={id} className="arena-line arena-seed-row">
      <b className="arena-rank">{i+1}</b><strong>{entryName(club,id)}</strong>{!skipped && <b>{table.find(r => r.id === id)?.total}</b>}
      {i>0 && (source === 'manual' || (source === 'scores' && table[i].total === table[i-1].total)) &&
        <button className="arena-action" aria-label={'Поднять '+entryName(club,id)} onClick={() => {
          const next = [...order]; [next[i-1],next[i]] = [next[i],next[i-1]]; setOrder(next);
        }}>↑</button>}</div>)}
    {needsReason && <label>{source === 'scores' ? 'Основание порядка при равенстве' : 'Основание изменения порядка'}
      <input value={reason} maxLength={80} onChange={e => setReason(e.target.value)}/></label>}
    {combined && <><h3>Первый круг</h3>
      {preview.filter(m => m.id.split('-')[0] === preview[0].id.split('-')[0]).map(m =>
        <div className="arena-pair-preview" key={m.id}>{m.players.map(id => id ? entryName(club,id) : 'BYE').join(' / ')}</div>)}</>}
    <button className="primary" disabled={needsReason && !reason.trim()}
      onClick={() => void send({type:'seed',source,order,reason:reason.trim()})}>
      {combined ? 'Зафиксировать посев' : 'Зафиксировать итоги'}</button>
  </section>;
}
function Cards({club,stage,people,send,end,setEnd}:{club:Club;stage:string;people:Athlete[];send:Dispatch;end:number;setEnd:(n:number)=>void}) {
  const ends = stage === 'Q' ? club.rules.ends : club.rules.duelEnds;
  return <><label>Серия для записи<select value={end} onChange={e => setEnd(Number(e.target.value))}>
    {Array.from({length:ends},(_,i) => <option key={i} value={i+1}>{i+1}</option>)}</select></label>
    {people.map(p => <ScoreCard key={[stage,end,p.id,club.cards.filter(c => c.stage === stage && c.end === end && c.athlete === p.id).map(c => JSON.stringify([c.announced,c.rawTotal,c.shots]))].join(':')}
      {...{club,stage,end,p,send}}/>)}</>;
}
function parseTotal(value:string) {
  return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

function Aggregate({club,id,send,value,change}:{club:Club;id:string;send:Dispatch;value:string;change:(v:string)=>void}) {
  const prior = club.aggregates?.find(a => a.entrant === id);
  const [reason,setReason] = useState('');
  const total = parseTotal(value);
  const name = entryName(club,id);
  const changed = value !== String(prior?.total ?? '');
  return <div className="arena-stack arena-aggregate">
    <div className="arena-line">
      <strong>{name}</strong>
      <input aria-label={'Итог · '+name} inputMode="numeric" placeholder="—" value={value}
        className="club-total" onChange={e => change(e.target.value)}/>
      <button className="arena-action" aria-label={'Сохранить итог · '+name}
        disabled={total === null || !changed || (!!prior && !reason.trim())}
        onClick={() => void send({type:'aggregate',entrant:id,total:total!,...(prior && {reason:reason.trim()})})}>✓</button>
    </div>
    {prior && changed && <label>Причина исправления · {name}
      <input maxLength={80} value={reason} onChange={e => setReason(e.target.value)}/></label>}
  </div>;
}

function Teams({club,send}:{club:Club;send:Dispatch}) {
  const [rows,setRows] = useState(()=>club.people.map(({id,team,captain})=>({id,team,captain})));
  const table = personalTable(club);
  const [division,setDivision]=useState('');
  const ready = table.every(r=>r.count===club.rules.ends && r.total!==null);
  return <details className="arena-advanced arena-operations"><summary>Личный зачёт и составы</summary>
    <label>Личный зачёт<select value={division} onChange={e=>setDivision(e.target.value)}>
      <option value="">Общий · турнирные очки</option>
      {[...new Set(club.people.map(p=>p.bow))].map(bow=><option key={bow} value={bow}>{bowCategoryName(bow)} · фактические</option>)}
    </select></label>
    {table.filter(({p})=>!division || p.bow===division).sort((a,b)=>division?(b.raw??-1)-(a.raw??-1):0).map(({p,raw,total,count})=><div key={p.id} className="arena-line">
      <strong>{p.name}</strong><span>{count ? division?raw??'Нужно уточнить':(raw??'—')+' → '+(total??'Нужно уточнить') : '—'}</span><small>{p.team}</small></div>)}
    {!club.seeds.length && club.rules.size>1 && <>
      <button onClick={()=>setRows(formTeams(club,'random'))}>Жеребьёвка команд</button>
      <button disabled={!ready} onClick={()=>setRows(formTeams(club,'balanced'))}>Баланс по очкам</button>
      {rows.map((r,i)=><div key={r.id}>
        <label>{club.people.find(p=>p.id===r.id)?.name}<input value={r.team} maxLength={80}
          onChange={e=>setRows(rows.map((s,j)=>i===j?{...s,team:e.target.value}:s))}/></label>
        <label className="arena-check"><input type="checkbox" checked={r.captain}
          onChange={()=>setRows(rows.map((s,j)=>i===j?{...s,captain:!s.captain}:s))}/>Капитан</label>
      </div>)}
      <button className="primary" onClick={()=>void send({type:'lineup',groups:rows})}>Применить составы</button>
    </>}
  </details>;
}
function Qualification({club,send}:{club:Club;send:Dispatch}) {
  const assigned=club.rules.size===1 || club.people.every(p=>p.team);
  const table = assigned?standings(club):personalTable(club).map(({p,total,count})=>({id:p.id,total,count,complete:count===club.rules.ends}));
  const [end,setEnd] = useState(1);
  const [drafts,setDrafts] = useState(new Map<string,string>());
  const mode = club.qualification ?? 'cards';
  if (club.finished && club.rules.format === 'qualification') return null;
  if (club.seeds.length) return <details className="arena-operations">
    <summary>{club.rules.format === 'combined' ? 'Посев' : 'Места'} · {
      {scores:'по очкам',manual:'вручную',random:'жеребьёвка'}[club.seedSource ?? 'scores']}</summary>
    <ol>{club.seeds.map(id => <li key={id}>{entryName(club,id)}
      {mode !== 'skip' && ' · '+table.find(row => row.id === id)?.total+' очк.'}</li>)}</ol>
  </details>;
  const complete=table.every(row=>row.complete);
  const tie=complete && table.some((row,i)=>i>0 && row.total===table[i-1].total);
  return <>
    {mode!=='skip' && <ArenaProgress label={assigned && club.rules.size>1?'Готовые команды':'Карточки готовы'}
      marks={table.map(r=>r.complete && r.total!==null?'done':r.count && r.total===null?'issue':'pending')}/>}
    {tie && mode!=='skip' && <strong className="arena-attention">Равенство очков · укажи порядок и основание</strong>}
    {assigned && !club.cards.length && !club.aggregates?.length && <label>Ввод квалификации
      <select value={mode} disabled={drafts.size > 0} onChange={e => void send({type:'qualification',mode:e.target.value as QualificationMode})}>
        <option value="cards">По стрелам</option><option value="aggregate">Итоговые очки</option>
        <option value="skip">Без очков</option>
      </select></label>}
    {mode === 'aggregate' && <><h3>Итоговые очки</h3>
      {entries(club).map(id => {
        const saved = club.aggregates?.find(a => a.entrant === id)?.total;
        const update = (value?:string) => setDrafts(previous => {
          const next = new Map(previous);
          if (value === undefined || value === String(saved ?? '')) next.delete(id);
          else next.set(id,value);
          return next;
        });
        return <Aggregate key={JSON.stringify([id,saved])} club={club} id={id}
          value={drafts.get(id) ?? String(saved ?? '')} change={update} send={async action => {
            const ok = await send(action);
            if (ok) update();
            return ok;
          }}/>;
      })}</>}
    {mode === 'cards' && <>
      <div className="arena-scoreboard">{table.map((r,i) => <div key={r.id} className="arena-line arena-table-row"><b className="arena-rank">{table.every(row => row.complete) ? 1+table.findIndex(row=>row.total===r.total) : '—'}</b><span className="arena-table-name"><strong>{assigned?entryName(club,r.id):club.people.find(p=>p.id===r.id)?.name}</strong><small>{r.count}/{club.rules.ends*(assigned?club.rules.size:1)} карточек</small></span><b className="arena-score-value">{r.count ? r.total??'Нужно уточнить' : '—'} очк.</b></div>)}</div>
      <ArenaClubTimer phase="Квалификация" ends={club.rules.ends} seconds={club.rules.seconds} onEndChange={setEnd}/>
      <Cards club={club} stage="Q" people={club.people} send={send} end={end} setEnd={setEnd}/>
    </>}
    {(mode === 'skip' || (table.every(r => r.complete) && !drafts.size)) && assigned && <SeedForm key={JSON.stringify(table)} club={club} send={send}/>}
  </>;
}
function MatchEditor({club,match,send}:{club:Club;match:ClubMatch;send:Dispatch}) {
  const prior = club.results?.find(r => r.match === match.id);
  const detailed = club.cards.some(c => c.stage === match.id);
  const decided = club.decisions.some(d => d.match === match.id);
  const preferred = club.results?.at(-1)?.source ?? (club.qualification === 'skip' || club.qualification === 'aggregate' ? 'winner' : 'cards');
  const [mode,setMode] = useState<string>(detailed ? 'cards' : prior?.source ?? preferred);
  const [values,setValues] = useState(prior?.score?.map(String) ?? ['','']);
  const [choice,choose] = useState('');
  const [reason,setReason] = useState('');
  const [end,setEnd] = useState(Math.min(match.ends+1,club.rules.duelEnds));
  const [a,b] = values.map(parseTotal);
  const direct = mode === 'winner';
  const tied = a !== null && a === b;
  const decision = tied && club.rules.tie === 'decision';
  const needReason = !!prior || (!direct && decision);
  const unchanged = prior && mode === prior.source && (direct ? choice === prior.winner :
    a === prior.score?.[0] && b === prior.score?.[1] && (!decision || choice === prior.winner));
  const winner = direct || decision ? choice : a === null || b === null ? null :
    tied ? club.seeds.find(id => match.players.includes(id)) : match.players[Number(b>a)];
  const players = match.players.filter((id):id is string => id !== null);
  const scoring = club.rules.scoring;
  const pending=club.awaiting?.includes(match.id) && !match.tied && !match.winner &&
    (match.ends===club.rules.duelEnds || club.rules.earlyWin && scoring==='sets' && Math.max(...match.sets)>club.rules.duelEnds);
  const expected=confirmedCardsKey(club,match.id);
  return <section className="arena-stack arena-form-section arena-match-editor">
    <h3>{players.map(id => entryName(club,id)).join(' / ')}</h3>
    {!detailed && <label>Результат дуэли<select value={mode} onChange={e => {
      setMode(e.target.value); choose(''); setReason('');
    }}>
      {!prior && <option value="cards">По стрелам</option>}
      <option value={scoring}>{scoring === 'sets' ? 'Сетовые очки' : 'Итоговый счёт'}</option>
      <option value="winner">Только победитель</option>
    </select></label>}
    {mode === 'cards' ? <>
      {!decided && <><ArenaClubTimer phase={'Дуэли · '+match.id.split('-')[0]} ends={club.rules.duelEnds} seconds={club.rules.duelSeconds} onEndChange={setEnd}/>
      <Cards stage={match.id} club={club} people={club.people.filter(p => players.includes(entry(club,p)))} send={send} end={end} setEnd={setEnd}/>
      </>}
      {pending && !club.received?.some(c=>c.stage===match.id && c.conflict) && <>
        <label>Основание подтверждения<input maxLength={80} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        <button className="arena-action" disabled={!reason.trim()} onClick={()=>void send({
          type:'confirmCards',match:match.id,expected,reason:reason.trim()
        })}>Подтвердить по сериям · {(scoring==='sets'?match.sets:match.totals).join(':')}</button>
      </>}
      {match.tied && (decided || !match.winner) && <><label>Основание решения судьи<input maxLength={80} value={reason} onChange={e => setReason(e.target.value)}/></label>
        {players.filter(id => id !== match.winner).map(id => <button className="arena-action" key={id} disabled={!reason.trim()}
          onClick={() => void send({type:'decide',match:match.id,winner:id,reason:reason.trim()})}>Победа · {entryName(club,id)}</button>)}</>}
    </> : <>
      {!direct && <div className="tournament-fields">{players.map((id,i) => <label key={id}>{entryName(club,id)}
        <input inputMode="numeric" value={values[i]} onChange={e => {
          const next = [...values]; next[i] = e.target.value; setValues(next); choose('');
        }}/></label>)}</div>}
      {(direct || decision) && <label>Победитель<select value={choice} onChange={e => choose(e.target.value)}>
        <option value="">Выбрать</option>
        {players.map(id => <option value={id} key={id}>{entryName(club,id)}</option>)}
      </select></label>}
      {needReason && <label>{prior ? 'Причина исправления' : 'Основание решения судьи'}
        <input maxLength={80} value={reason} onChange={e => setReason(e.target.value)}/></label>}
      <button className="primary" disabled={unchanged || !winner || (needReason && !reason.trim())} onClick={() => {
        if (!winner) return;
        const base = {type:'result',match:match.id,winner,confirmed:true,...(needReason && {reason:reason.trim()})} as const;
        if (direct) void send({...base,source:'winner'});
        else if (a !== null && b !== null) void send({...base,source:scoring,score:[a,b]});
      }}>Подтвердить победу{winner && ' · '+entryName(club,winner)}</button>
    </>}
  </section>;
}

function Revision({club,send}:{club:Club;send:Dispatch}) {
  const [id,choose]=useState('');
  const [reason,explain]=useState('');
  const {ask,confirmation}=useConfirmation();
  const options=matches(club).filter(m=>m.players.every(Boolean) && (m.winner || m.ends));
  const affected=options.some(m=>m.id===id)?reviewBranch(club,id):[];
  const seeded=club.seeds.length>0;
  const combined=club.rules.format==='combined';
  return <details className="arena-advanced"><summary>Пересмотр {combined?'сетки':'мест'} · версия {(club.reviews?.length??0)+1}</summary>
    {confirmation}
    {club.reviews?.map((rev,i)=><details key={i}><summary>Версия {i+1} · {rev.reason}</summary>
      {rev.qualification && <ol>{rev.qualification.seeds.map(seed=>{
        const total=rev.qualification!.totals.find(t=>t.id===seed)?.total;
        return <li key={seed}>{entryName(club,seed)}{total!=null?' · '+total+' очк.':''}</li>;
      })}</ol>}
      {rev.previous.map(m=><p key={m.id}>{m.id} · {m.players.map(p=>p?entryName(club,p):'—').join(' / ')} · {m.winner?entryName(club,m.winner):'—'}</p>)}
      {rev.results.map(r=><p key={r.match}>{r.match} · {r.score?.join(':')??entryName(club,r.winner)} {r.reason}</p>)}
      {rev.qualification?.decisions.map(d=><p key={d.match}>{d.match} · {entryName(club,d.winner)} · {d.reason}</p>)}
      {rev.cards.map((c,j)=><p key={j}>{c.stage} · {club.people.find(p=>p.id===c.athlete)?.name} · {c.end} · {c.shots.join(' ')||c.rawTotal||c.announced||0}</p>)}
    </details>)}
    {seeded && <label>Что пересмотреть<select aria-label="Матч" value={id} onChange={e=>{choose(e.target.value);explain('');}}>
      <option value="">Выбрать</option><option value="Q">{combined?'Весь посев и квалификацию':'Итоги квалификации'}</option>{options.map(m=><option key={m.id} value={m.id}>{m.id} · {m.players.map(p=>entryName(club,p!)).join(' / ')}</option>)}
    </select></label>}
    {id==='Q' && seeded && <>
      <p>Квалификация останется доступной для исправления. {combined?'Все дуэли останутся в прежней версии. Пары и привязки матчей нужно будет создать заново.':'Предыдущие места сохранятся в истории.'}</p>
      <ol>{club.seeds.map(seed=><li key={seed}>{entryName(club,seed)}</li>)}</ol>
      {matches(club).filter(m=>m.players.every(Boolean)).map(m=><p key={m.id}>{m.id} · {m.players.map(p=>entryName(club,p!)).join(' / ')}</p>)}
      <label>Основание пересмотра<input maxLength={80} value={reason} onChange={e=>explain(e.target.value)}/></label>
      <button disabled={!reason.trim()} onClick={()=>ask({title:'Открыть квалификацию заново?',
        detail:combined?'В текущей сетке больше нельзя будет продолжать матчи. Сохранится её копия.':'Зафиксированные места перейдут в историю.',
        action:'Открыть',accept:async()=>{
          if(await send({type:'reopenQualification',seeds:club.seeds,revision:commandRevision(club),reason:reason.trim()})){
            choose('');explain('');
          }
        }})}>Вернуться к квалификации</button>
    </>}
    {!!affected.length && <><p>В прежней версии останутся карточки и решения этих встреч. В новой версии их нужно заполнить заново.</p>
      {affected.map(m=><p key={m.id}>{m.id} · {m.players.map(p=>p?entryName(club,p):'—').join(' / ')}</p>)}
      <label>Основание пересмотра<input maxLength={80} value={reason} onChange={e=>explain(e.target.value)}/></label>
      <button disabled={!reason.trim()} onClick={async()=>{if(await send({type:'review',match:id,reason:reason.trim(),
        revision:club.reviews?.length??0,expected:affected.map(m=>m.id)})){choose('');explain('');}}}>Создать новую версию сетки</button></>}
  </details>;
}
function Duels({club,send,self}:{club:Club;send:Dispatch;self:string}) {
  const personal=useContext(PersonalView);
  const person=club.people.find(p=>p.id===self);
  const mine=person && entry(club,person);
  const bracket=matches(club).filter(m=>!personal || !!mine && m.players.includes(mine));
  const [selected,select] = useState('');
  const panel=useRef<HTMLDivElement>(null);
  const match=bracket.find(m=>m.id===selected);
  const attention=clubAlerts(club);
  const locked = (m:ClubMatch) => m.players.includes(null) || club.finished || dependentStarted(club,m.id);
  useLayoutEffect(()=>{
    if (selected) panel.current?.scrollIntoView({block:'start'});
  },[selected]);
  return <>
    <ArenaDraw games={bracket} attention={attention} mine={mine} personal={!!personal} renderMatch={m=>{
      const votes=club.votes?.filter(v=>v.match===m.id)??[];
      const score=club.rules.scoring==='sets'?m.sets:m.totals;
      const title=m.id==='R2-1'?'Финал':isBronze(m.id)?'За бронзу':m.id;
      const hint=m.winner ? (m.players.includes(null)?'Свободный проход':'Победа: '+entryName(club,m.winner))
        : locked(m) ? 'Ожидание' : attention.has(m.id)?'Сверить результат':m.tied?'Решение судьи'
        : club.awaiting?.includes(m.id)?'Предварительно':m.ends?'Серий · '+m.ends:'Ввести результат';
      const names=m.players.map((id,i)=>id ? entryName(club,id) : m.winner ? 'BYE' :
        (isBronze(m.id)?'Проигравший ':'Победитель ')+feeder(m.id,i));
      return <button type="button" className="arena-match arena-club-match" data-active={m.id===selected}
        aria-label={m.id+' · '+names.map((n,i)=>m.players[i]?n:m.winner?'BYE':'Ожидание').join(' / ')+' · '+hint+(score.length?' · '+score.join(' : '):'')}
        disabled={locked(m)} onClick={()=>select(selected===m.id?'':m.id)}>
        <small>{title} · {hint}</small>
        {names.map((name,i)=><span className="arena-line" key={i} data-winner={!!m.players[i] && m.players[i]===m.winner}>
          <strong>{name}</strong>{score[i]!=null && <b>{score[i]}</b>}
          {m.players[i] && m.players[i]===m.winner && <Icon name="check"/>}
        </span>)}
        {!m.winner && votes.length>0 && <small>{votes.length>1?'Сверить':'Одна сторона'} · {votes.map(v=>v.score.join(':')).join(' / ')}</small>}
      </button>;
    }}/>
    {match && !locked(match) && <div ref={panel} className="arena-draw-editor">
      <MatchEditor key={match.id} club={club} match={match} send={async action=>{
        const ok=await send(action);
        if(ok && (action.type==='result' || action.type==='decide' || action.type==='confirmCards')) select('');
        return ok;
      }}/>
    </div>}
  </>;
}
function Assignments({club,send}:{club:Club;send:Dispatch}) {
  const [auto,setAuto] = useState(false);
  return <details className="arena-operations"><summary>Участники и расстановка</summary>
    <label>Расстановка по щитам<select value={auto ? 'auto' : 'manual'} onChange={e => setAuto(e.target.value === 'auto')}>
      <option value="manual">Вручную</option><option value="auto">Авто</option></select></label>
    {auto ? <AutoPreview club={club} part="shields" send={async action => {
      const ok = await send(action);
      if (ok) setAuto(false);
      return ok;
    }}/> : club.people.map(p => <form key={p.id} className="tournament-fields" onSubmit={e => {
      e.preventDefault();
      const values = new FormData(e.currentTarget);
      void send({type:'assign',athlete:p.id,shield:String(values.get('shield')).trim(),face:String(values.get('face')).trim()});
    }}>
      <strong>{p.name} · {p.team}{p.captain && ' · капитан'}</strong>
      <label>Щит<input name="shield" maxLength={80} defaultValue={p.shield}/></label>
      <label>Мишень на щите<input name="face" maxLength={80} defaultValue={p.face}/></label>
      <button className="arena-action">Сохранить расстановку</button>
    </form>)}</details>;
}
export function ClubTournament({event,send,target,attached}:{event:LocalClub;send:Dispatch;
  target?:{training:string;first:number;open:()=>void};attached?:{self:string;back:()=>void}}) {
  const club = event.state;
  const [editing,setEditing] = useState(false);
  const [self,setSelf]=useState(attached?.self??'');
  const [first,chooseFirst]=useState(target?.first??1);
  const own=club.people.find(p=>p.id===self);
  const stage=!club.seeds.length?'Q':own?matches(club).find(m=>!m.winner && m.players.every(Boolean) && m.players.includes(entry(club,own)))?.id:undefined;
  const bound=club.bindings?.find(b=>b.athlete===self && b.stage===stage);
  const [personal,setPersonal]=useState(false);
  const conflicts=club.received?.filter(c=>c.conflict).length??0;
  const mine=club.started && !club.finished && personal ? self : '';
  const table = club.finished && club.rules.format === 'qualification' ? standings(club) : [];
  return <PersonalView.Provider value={mine}>
    {club.started && !club.finished && <details className="arena-advanced"><summary>{self ? 'Я · '+club.people.find(p=>p.id===self)?.name : 'Участвую в турнире'}</summary>
      <label>Моя карточка<select value={self} onChange={e=>{setSelf(e.target.value); setPersonal(!!e.target.value);}}>
        <option value="">Только организатор</option>
        {club.people.map(p=><option key={p.id} value={p.id}>{p.name} · {p.team}</option>)}
      </select></label>
    </details>}
    {self && stage && target && !club.finished && !bound && <details className="arena-advanced">
      <summary>Стрелять на мишени · {stage==='Q'?'Квалификация':stage}</summary>
      <small>В зачёт идут полные серии по {stage==='Q'?club.rules.arrows:club.rules.duelArrows} стр.</small>
      <label>Первая серия текущей тренировки<input type="number" min={1} value={first} onChange={e=>chooseFirst(Number(e.target.value))}/></label>
      <button onClick={async()=>{if(await send({type:'bind',binding:{athlete:self,device:'target',training:target.training,stage,first}}))target.open();}}>
        Связать и открыть мишень</button>
    </details>}
    {self && target && !attached && bound?.device==='target' && bound.training===target.training && <button onClick={target.open}>Вернуться на мишень</button>}
    <div className="arena-event-stage"><span className="arena-stage-label">{club.finished ? 'Завершён' : club.seeds.length && club.rules.format === 'combined' ? 'Дуэли' : club.started ? 'Квалификация' : 'Регистрация'}</span><small>{club.rules.size === 1 ? 'Личный зачёт' : 'Команды · '+club.rules.size}</small></div>
    <details className={'arena-advanced'+(club.started?' arena-operations':'')}><summary>Условия турнира</summary>
      <p>{club.rules.size === 1 ? 'Индивидуально' : 'В команде '+club.rules.size+' участника'} · разминка {club.rules.warmups} сер.</p>
      <p>Квалификация · {club.rules.ends} сер. × {club.rules.arrows} стр. на участника · {club.rules.seconds} с</p>
      {club.rules.format === 'combined' && <p>Дуэли · {club.rules.duelEnds} сер. × {club.rules.duelArrows} стр. на участника · {club.rules.duelSeconds} с ·
        {club.rules.scoring === 'sets' ? ' сетовые очки' : ' сумма'} · при равенстве {club.rules.tie === 'seed' ? 'выше в посеве' : 'решение судьи'}</p>}
      {!club.started && <button className="arena-add arena-edit-rules" onClick={() => setEditing(!editing)}><Icon name="settings"/>{editing ? 'Закрыть настройки' : 'Изменить правила'}</button>}
      {!club.started && editing && <ClubSetup current={club} create={async (_,rules) => { if (await send({type:'rules',rules})) setEditing(false); }}/>}
    </details>
    {!club.started ? <>
      <ClubRoster club={club} send={send}/>
      {club.rules.warmups > 0 && <ArenaClubTimer key={club.rules.seconds+'-'+club.rules.warmups} phase="Разминка без записи" ends={club.rules.warmups} seconds={club.rules.seconds}/>}
      {club.rules.format==='combined' && club.rules.scoring==='sets' && <label className="arena-check"><input type="checkbox" checked={!!club.rules.earlyWin}
        onChange={e=>void send({type:'rules',rules:{...club.rules,earlyWin:e.target.checked}})}/>Досрочная победа при {club.rules.duelEnds+1} очках</label>}
      {club.rules.format==='combined' && <label className="arena-check"><input type="checkbox" checked={!!club.rules.bronze}
        onChange={e=>void send({type:'rules',rules:{...club.rules,bronze:e.target.checked}})}/>Матч за бронзу</label>}
      {club.rules.size>1 && <button onClick={()=>void send({type:'individualStart'})}>Личная квалификация до формирования команд</button>}
      <button className="primary" onClick={() => void send({type:'start'})}>Закрыть состав и начать квалификацию</button>
    </> : <>{!club.finished && <Assignments club={club} send={send}/>}{(club.qualification ?? "cards")==="cards" && <Teams club={club} send={send}/>}<Qualification club={club} send={send}/>
      {club.rules.format === 'combined' && !!club.seeds.length && <Duels club={club} send={send} self={self}/>}
      {club.finished ? <h2>Итоги зафиксированы</h2> : !!club.seeds.length && (club.rules.format === 'qualification' || finalPlaces(club).length>0) &&
        <button className="primary" onClick={() => void send({type:'finish'})}>Завершить турнир и закрыть карточки</button>}</>}
    {!mine && (!!club.seeds.length || !!club.reviews?.length) && <Revision club={club} send={send}/>}
    {club.finished && <ol className="arena-places" aria-label="Итоговые места">{finalPlaces(club).map(({id,place}) =>
      <li key={id} value={place}>{entryName(club,id)}
        {table.length > 0 && club.qualification !== 'skip' && ' · '+table.find(row => row.id === id)?.total+' очк.'}</li>)}</ol>}
    <details hidden={!!mine} className="arena-audit"><summary>Журнал изменений · {event.log.audit.length}</summary>
      <pre className="club-audit">{JSON.stringify(event.log,null,2)}</pre></details>
    {self && !club.finished && <div className="arena-role" role="group" aria-label="Роль">
      <button aria-pressed={personal} aria-label="Моя стрельба" onClick={()=>attached?attached.back():setPersonal(true)}><Icon name="target"/></button>
      <button aria-pressed={!personal} aria-label="Турнир" onClick={()=>setPersonal(false)}>
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M2 3h7v7H2m7-3.5h6v11H9M2 14h7v7H2m13-9h7"/>
        </svg>{conflicts>0 && <sup>{conflicts}</sup>}</button>
    </div>}
  </PersonalView.Provider>;
}
