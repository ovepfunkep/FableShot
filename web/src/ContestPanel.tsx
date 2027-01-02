import {useState} from 'react';
import {marks,type ClubCommand,type Mark} from './arena-club.ts';
import {readDesk} from './contest.ts';
import {enqueue,flushLetters,pendingLetters} from './contest-outbox.ts';

export function ContestPanel({device,table}:{device:string;table:NonNullable<ReturnType<typeof readDesk>>}) {
  const [name,setName]=useState('');
  const [athlete,setAthlete]=useState('');
  const [shots,setShots]=useState('');
  const [score,setScore]=useState('');
  const [error,setError]=useState('');
  const [sent,setSent]=useState('');
  const me=table.roster.find(p=>p.device===device);
  if(!me) return <p>Ожидание привязки карточки организатором</p>;
  const match=table.matches.find(m=>m.players.includes(me.side));
  const rival=match && table.roster.find(p=>p.side!==me.side && match.players.includes(p.side));
  const team=table.roster.filter(p=>p.side===me.side);
  const receipt=table.receipts.filter(r=>r.device===device && (!sent || r.token===sent)).at(-1);
  const ready=table.size===1 || me.captain;
  const votes=table.votes.filter(v=>v.match===match?.id);
  function send(command:ClubCommand) {
    try {
      setSent(enqueue(device,{kind:'club',command,event:table.event,revision:table.revision}));
      setError('На устройстве');
      void flushLetters(device).then(()=>setError('Отправлено в комнату')).catch(()=>setError('На устройстве · ждём связь'));
    } catch {setError('Не удалось записать команду');}
  }
  const parsed=shots.trim().toUpperCase().replaceAll('М','M').replaceAll('Х','X').split(/\s+/) as Mark[];
  return <section className="ts-block">
    <strong>{me.name} · {me.team||'Личный зачёт'}{me.captain && ' · капитан'}</strong>
    {table.open && table.size>1 && !me.team && <>
      {table.invitations.filter(i=>i.target===me.id && table.roster.filter(p=>p.team===i.team).length<table.size).map(i=>
        <button key={i.token} onClick={()=>send({kind:'join',invite:i.token})}>Вступить · {i.team}</button>)}
      <label>Команда<input maxLength={80} value={name} onChange={e=>setName(e.target.value)}/></label>
      <button disabled={!name.trim()} onClick={()=>send({kind:'team',team:name.trim()})}>Создать команду</button>
    </>}
    {table.open && me.captain && team.length<table.size && table.roster.filter(p=>!p.team && p.device).map(p=>
      <button key={p.id} disabled={table.invitations.some(i=>i.target===p.id && i.team===me.team)} onClick={()=>send({kind:'invite',target:p.id})}>Пригласить · {p.name}</button>)}
    {ready && (match || table.open && me.captain) && <details><summary>Стрелы команды</summary>
      <select aria-label="Стрелок команды" value={athlete} onChange={e=>setAthlete(e.target.value)}>
        <option value="">Выбрать</option>{team.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <form key={(match?.id??'Q')+'-'+(match?.end??1)} onSubmit={e=>{e.preventDefault();send({kind:'shots',card:{stage:match?.id??'Q',end:Number(new FormData(e.currentTarget).get('end')),athlete,shots:parsed}});}}>
        <label>Серия<input name="end" type="number" defaultValue={match?.end??1} min="1" required/></label>
        <label>Стрелы<input placeholder="10 9 8" maxLength={80} value={shots} onChange={e=>setShots(e.target.value)}/></label>
        <button disabled={!athlete || !parsed.every(s=>marks.includes(s))}>Передать серию</button>
      </form>
    </details>}
    {match && ready && <>
      <label>{match.id} · {table.size===1?'Вы':'Мы'} : {rival?.team||rival?.name||'Соперник'}<input placeholder="6:4" value={score} onChange={e=>setScore(e.target.value)}/></label>
      <button disabled={!/^\d{1,5}:\d{1,5}$/.test(score)} onClick={()=>send({kind:'score',match:match.id,score:score.split(':').map(Number) as [number,number]})}>Подтвердить счёт</button>
      {votes.length>0 && <p>{votes.length===1?'Ждём вторую сторону':'Сверить'} · {votes.map(v=>v.score.join(':')).join(' / ')}</p>}
    </>}
    <small role="status">{pendingLetters(device).length?'На устройстве':receipt?.error?'Сверить · '+receipt.error:receipt?'Принято':error}</small>
  </section>;
}
