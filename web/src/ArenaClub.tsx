import { useState } from 'react';
import { ArenaClubTimer } from './ArenaClubTimer.tsx';
import { AutoPreview, ClubRoster, ClubSetup } from './ArenaClubSetup.tsx';
import type { Dispatch } from './ArenaClubSetup.tsx';
import { dependentStarted, finalPlaces, entries, entry, marks, matches, points, standings } from './arena-club.ts';
import type { Athlete, Club, ClubMatch, Mark, QualificationMode, SeedSource } from './arena-club.ts';
import type { LocalClub } from './arena-club-local.ts';

function entryName(club:Club,id:string) {
  return club.rules.size === 1 ? club.people.find(p => p.id === id)?.name ?? id : id;
}
function ScoreCard({club,stage,end,p,send}:{club:Club;stage:string;end:number;p:Athlete;send:Dispatch}) {
  const prior = club.cards.find(c => c.stage === stage && c.end === end && c.athlete === p.id);
  const [shots,setShots] = useState<Mark[]>(prior?.shots ?? []);
  const [reason,setReason] = useState('');
  const count = stage === 'Q' ? club.rules.arrows : club.rules.duelArrows;
  return <details className="arena-side"><summary>{p.name} · {p.team} · {p.shield}/{p.face} · {prior ? prior.shots.join(' ')+' → '+points(club,p,prior.shots) : 'Ввести стрелы'}</summary>
    <div className="arena-stack"><strong>{shots.join(' · ') || 'Стрелы'} ({shots.length}/{count}) → {points(club,p,shots)} очк.</strong>
      <div className="arena-pad">{marks.map(m => <button key={m} disabled={shots.length >= count} onClick={() => setShots([...shots,m])}>{m}</button>)}</div>
      <button className="arena-action" disabled={!shots.length} onClick={() => setShots(shots.slice(0,-1))}>Убрать стрелу</button>
      {prior && <label>Причина исправления<input value={reason} maxLength={80} onChange={e => setReason(e.target.value)}/></label>}
      <button className="primary" disabled={shots.length !== count || (!!prior && !reason.trim())}
        onClick={() => void send({type:'card',card:{stage,end,athlete:p.id,shots},...(prior && {reason:reason.trim()})})}>Сохранить серию</button>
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
  return <section className="arena-stack">
    {combined || !skipped ? <label>{combined ? 'Посев' : 'Места'}<select value={source} onChange={e => choose(e.target.value as SeedSource)}>
      {!skipped && <option value="scores">Авто по очкам</option>}
      <option value="manual">Вручную</option>
      {combined && <option value="random">Жеребьёвка</option>}
    </select></label> : <h3>Места вручную</h3>}
    {order.map((id,i) => <div key={id} className="arena-line">
      <strong>{i+1}. {entryName(club,id)}</strong>{!skipped && table.find(r => r.id === id)?.total}
      {i>0 && (source === 'manual' || (source === 'scores' && table[i].total === table[i-1].total)) &&
        <button className="arena-action" aria-label={'Поднять '+entryName(club,id)} onClick={() => {
          const next = [...order]; [next[i-1],next[i]] = [next[i],next[i-1]]; setOrder(next);
        }}>↑</button>}</div>)}
    {needsReason && <label>{source === 'scores' ? 'Основание порядка при равенстве' : 'Основание изменения порядка'}
      <input value={reason} maxLength={80} onChange={e => setReason(e.target.value)}/></label>}
    {combined && <><h3>Первый круг</h3>
      {preview.filter(m => m.id.split('-')[0] === preview[0].id.split('-')[0]).map(m =>
        <div key={m.id}>{m.players.map(id => id ? entryName(club,id) : 'BYE').join(' / ')}</div>)}</>}
    <button className="primary" disabled={needsReason && !reason.trim()}
      onClick={() => void send({type:'seed',source,order,reason:reason.trim()})}>
      {combined ? 'Зафиксировать посев' : 'Зафиксировать итоги'}</button>
  </section>;
}
function Cards({club,stage,people,send,end,setEnd}:{club:Club;stage:string;people:Athlete[];send:Dispatch;end:number;setEnd:(n:number)=>void}) {
  const ends = stage === 'Q' ? club.rules.ends : club.rules.duelEnds;
  return <><label>Серия для записи<select value={end} onChange={e => setEnd(Number(e.target.value))}>
    {Array.from({length:ends},(_,i) => <option key={i} value={i+1}>{i+1}</option>)}</select></label>
    {people.map(p => <ScoreCard key={[stage,end,p.id,club.cards.filter(c => c.stage === stage && c.end === end && c.athlete === p.id).map(c => c.shots.join(','))].join(':')}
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
  return <div className="arena-stack">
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

function Qualification({club,send}:{club:Club;send:Dispatch}) {
  const table = standings(club);
  const [end,setEnd] = useState(1);
  const [drafts,setDrafts] = useState(new Map<string,string>());
  const mode = club.qualification ?? 'cards';
  if (club.finished && club.rules.format === 'qualification') return null;
  if (club.seeds.length) return <details>
    <summary>{club.rules.format === 'combined' ? 'Посев' : 'Места'} · {
      {scores:'по очкам',manual:'вручную',random:'жеребьёвка'}[club.seedSource ?? 'scores']}</summary>
    <ol>{club.seeds.map(id => <li key={id}>{entryName(club,id)}
      {mode !== 'skip' && ' · '+table.find(row => row.id === id)?.total+' очк.'}</li>)}</ol>
  </details>;
  return <><h2>Квалификация</h2>
    {!club.cards.length && !club.aggregates?.length && <label>Ввод квалификации
      <select value={mode} disabled={drafts.size > 0} onChange={e => void send({type:'qualification',mode:e.target.value as QualificationMode})}>
        <option value="cards">По стрелам</option><option value="aggregate">Итоговые очки</option>
        <option value="skip">Без очков</option>
      </select></label>}
    {mode === 'aggregate' && <><h3>Суммы с учётом поправок</h3>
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
      {table.map(r => <div key={r.id} className="arena-line"><strong>{entryName(club,r.id)}</strong>{r.count ? r.total : '—'} очк. · {r.count}/{club.rules.ends*club.rules.size} карточек</div>)}
      <ArenaClubTimer phase="Квалификация" ends={club.rules.ends} seconds={club.rules.seconds} onEndChange={setEnd}/>
      <Cards club={club} stage="Q" people={club.people} send={send} end={end} setEnd={setEnd}/>
    </>}
    {(mode === 'skip' || (table.every(r => r.complete) && !drafts.size)) && <SeedForm key={JSON.stringify(table)} club={club} send={send}/>}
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
  const [end,setEnd] = useState(1);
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
  return <section className="arena-stack">
    <h3>{match.id} · {players.map(id => entryName(club,id)).join(' / ')}</h3>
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

function Duels({club,send}:{club:Club;send:Dispatch}) {
  const bracket = matches(club);
  const [selected,select] = useState('');
  const match = bracket.find(m => m.id === selected);
  const locked = (m:ClubMatch) => m.players.includes(null) || club.finished || dependentStarted(club,m.id);
  return <><h2>Дуэли</h2>
    {bracket.map(m => {
      const result = club.results?.find(r => r.match === m.id);
      return <button className="arena-row" key={m.id} disabled={locked(m)} onClick={() => select(m.id)}>
        <strong>{m.id} · {m.players.map(id => id ? entryName(club,id) : m.winner ? 'BYE' : '…').join(' / ')}</strong>
        {(m.ends > 0 || m.winner) && <small>
          {result?.score && result.score.join(' : ')+(result.source === 'sets' ? ' по сетам · ' : ' очк. · ')}
          {m.ends > 0 && m.totals.join(' : ')+' очк. · '}
          {m.ends > 0 && club.rules.scoring === 'sets' && 'сеты '+m.sets.join(' : ')+' · '}
          {m.winner && 'Победа: '+entryName(club,m.winner)}</small>}
      </button>;
    })}
    {match && !locked(match) && <MatchEditor key={match.id} club={club} match={match} send={async action => {
      const ok = await send(action);
      if (ok && (action.type === 'result' || action.type === 'decide')) select('');
      return ok;
    }}/>}
  </>;
}
function Assignments({club,send}:{club:Club;send:Dispatch}) {
  const [auto,setAuto] = useState(false);
  return <details><summary>Участники и расстановка</summary>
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
export function ClubTournament({event,send}:{event:LocalClub;send:Dispatch}) {
  const club = event.state;
  const [editing,setEditing] = useState(false);
  const table = club.finished && club.rules.format === 'qualification' ? standings(club) : [];
  return <><h2>{club.name}</h2><p>Клубный турнир · устройство организатора</p>
    <details><summary>Условия турнира</summary>
      <p>{club.rules.size === 1 ? 'Индивидуально' : 'В команде '+club.rules.size+' участника'} · разминка {club.rules.warmups} сер.</p>
      <p>Квалификация · {club.rules.ends} сер. × {club.rules.arrows} стр. на участника · {club.rules.seconds} с</p>
      {club.rules.format === 'combined' && <p>Дуэли · {club.rules.duelEnds} сер. × {club.rules.duelArrows} стр. на участника · {club.rules.duelSeconds} с ·
        {club.rules.scoring === 'sets' ? ' сетовые очки' : ' сумма'} · при равенстве {club.rules.tie === 'seed' ? 'выше в посеве' : 'решение судьи'}</p>}
    </details>
    {!club.started ? <><button className="arena-action" onClick={() => setEditing(!editing)}>{editing ? 'Закрыть настройки' : 'Изменить правила'}</button>
      {editing && <ClubSetup current={club} create={async (_,rules) => { if (await send({type:'rules',rules})) setEditing(false); }}/>}
      <ClubRoster club={club} send={send}/>
      {club.rules.warmups > 0 && <ArenaClubTimer key={club.rules.seconds+'-'+club.rules.warmups} phase="Разминка без записи" ends={club.rules.warmups} seconds={club.rules.seconds}/>}
      <button className="primary" onClick={() => void send({type:'start'})}>Закрыть состав и начать квалификацию</button>
    </> : <>{!club.finished && <Assignments club={club} send={send}/>}<Qualification club={club} send={send}/>
      {club.rules.format === 'combined' && !!club.seeds.length && <Duels club={club} send={send}/>}
      {club.finished ? <h2>Итоги зафиксированы</h2> : !!club.seeds.length && (club.rules.format === 'qualification' || matches(club).at(-1)?.winner) &&
        <button className="primary" onClick={() => void send({type:'finish'})}>Завершить турнир и закрыть карточки</button>}</>}
    {club.finished && <ol aria-label="Итоговые места">{finalPlaces(club).map(({id,place}) =>
      <li key={id} value={place}>{entryName(club,id)}
        {table.length > 0 && club.qualification !== 'skip' && ' · '+table.find(row => row.id === id)?.total+' очк.'}</li>)}</ol>}
    <details><summary>Снимок правил и журнал изменений · {event.log.audit.length}</summary>
      <pre className="club-audit">{JSON.stringify(event.log,null,2)}</pre></details>
  </>;
}
