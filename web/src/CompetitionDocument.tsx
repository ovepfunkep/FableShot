import {readGrid,protocolText} from './protocol.ts';
import {pastedMatches} from './match-table.ts';
import {ProtocolPage} from './ProtocolPage.tsx';
import {useState} from 'react';
import {documentStages,applySheet,undoSheet,validateSheet,type Sheet} from './competition-document.ts';
import type {TournamentStart} from './tournaments.ts';

const prompt='Верни только JSON. Сохрани ID источника и строк при исправлениях. Не додумывай неизвестные поля. Для пустого раздела используй []. Счёт всегда слева направо. Пример '+JSON.stringify({
  format:'fableshot-protocol',version:1,source:'протокол-1',revision:'1',title:'Название',people:[{id:'a',name:'А',category:'Класс',points:500,seed:1,place:1},{id:'b',name:'Б'}],
  schedule:[{id:'s',date:'2026-01-01',time:'10:00',stage:'Квалификация',person:'a',target:'1A',shift:'2',page:1}],
  matches:[{id:'m',round:'Финал',left:'a',right:'b',winner:'a',score:'6:4',page:2}]
})+' Для команд укажи members со списком ID участников. В матче next — ID следующего матча. При известных сетах добавь duel с version 1, format sets или total, ends массив объектов с us и them (строки сумм), attempts массив перестрелок.';

export function CompetitionDocument({start,onChange}:{start:TournamentStart;onChange:(s:TournamentStart)=>void}) {
  const [page,setPage]=useState(1);
  const [lines,setLines]=useState('');
  const [teams,setTeams]=useState(false);
  const [tableName,setTableName]=useState('Матчи');
  function resetPreview(){setSheet(undefined);identify('');select([]);setError('');}
  const [pdf,setPdf]=useState<File>();
  const [loading,setLoading]=useState(false);
  const [sheet,setSheet]=useState<Sheet>();
  const [me,identify]=useState('');
  const [text,setText]=useState('');
  const [error,setError]=useState('');
  const [selected,select]=useState<string[]>([]);
  function preview(value:string) {
    setSheet(undefined);identify('');select([]);setError('');
    try {
      if(value.length>1000000) throw Error('Больше миллиона символов');
      setSheet(validateSheet(JSON.parse(value)));
    } catch(e){setError(e instanceof SyntaxError?'Проверь JSON.':(e as Error).message);}
  }
  return <details className="tournament-link-picker"><summary>Программа и сетка{start.editions?.length?' · '+start.editions.length:''}</summary>
    {[...start.editions??[]].reverse().map(({sheet:d,me},i)=>{
      const people=new Map(d.people.map(p=>[p.id,p.name]));
      return <details key={i}><summary>{d.title??d.source} · {d.revision}</summary>
        {d.schedule.filter(s=>!me || !s.person || s.person===me).map(s=><p key={s.id}>{s.date} · {s.time} · {s.stage}{s.shift && ' · смена '+s.shift}{s.target && ' · щит '+s.target}</p>)}
        {d.people.map(p=><p key={p.id}>{p.name} {p.category} {p.members?.map(id=>people.get(id)).join(', ')} {p.points??''}{p.place && ' · место '+p.place}</p>)}
        {d.matches.map(m=><p key={m.id}>{m.round} · {people.get(m.left)} / {m.right?people.get(m.right):'—'} · {m.score??'—'}{m.winner && ' · победа '+people.get(m.winner)}</p>)}
      </details>;
    })}
    {!!start.editions?.length && <button type="button" onClick={()=>onChange(undoSheet(start))}>Отменить последнюю редакцию</button>}
    <button type="button" className="text-action" onClick={async()=>{
      try {await navigator.clipboard.writeText(prompt);setError('Запрос скопирован');}catch {setError(prompt);}
    }}>Запрос для программы и сетки</button>
    <input type="file" aria-label="Программа или сетка" accept=".pdf,.json,.xlsx,.csv" disabled={loading} onChange={async e=>{
      const file=e.target.files?.[0];e.target.value='';if(!file)return;
      resetPreview();setText('');setLines('');setTeams(false);setPage(1);setTableName(file.name);
      setPdf(undefined);
      if(/\.pdf$/i.test(file.name)){setPdf(file);return;}
      setLoading(true);
      try {
        if(/\.(xlsx|csv)$/i.test(file.name)){
          const rows=await protocolText(file);
          if(rows.length>500000)throw Error('Слишком много строк.');
          setLines(rows);
          setSheet(pastedMatches(rows,file.name,1,false));
        } else {
          if(file.size>2000000)throw Error('Проверь файл до 2 МБ.');
          preview(await file.text());
        }
      } catch(err) {setError((err as Error).message);}
      finally {setLoading(false);}
    }}/>
    {pdf && <><label>Страница сетки<input type="number" min={1} value={page} disabled={loading}
      onChange={e=>{resetPreview();setPage(Number(e.target.value));}}/></label>
      <ProtocolPage file={pdf} page={page}/>
      <button type="button" disabled={loading} onClick={async()=>{
        setLoading(true);setError('');setSheet(undefined);identify('');select([]);
        try{setSheet(await readGrid(pdf,page));}catch(e){setError((e as Error).message);}finally{setLoading(false);}
      }}>{loading?'Читаю…':'Распознать сетку'}</button></>}
    <details open={lines?true:undefined}><summary>Матчи по строкам</summary>
      <label>Этап, стороны и счёт через точку с запятой<textarea value={lines} disabled={loading} maxLength={500000}
        placeholder="Финал; Север; Юг; 5:3" onChange={e=>{resetPreview();setLines(e.target.value);}}/></label>
      <label><input type="checkbox" checked={teams} onChange={e=>{resetPreview();setTeams(e.target.checked);}}/>Командные встречи</label>
      <button type="button" disabled={loading || !lines.trim()} onClick={()=>{
        resetPreview();
        try {setSheet(pastedMatches(lines,tableName,page,teams));}catch(e){setError((e as Error).message);}
      }}>Сверить матчи</button>
    </details>
    <label>JSON программы или сетки<textarea disabled={loading} value={text} maxLength={1000000} onChange={e=>{resetPreview();setText(e.target.value);}}/></label>
    {text && <button type="button" onClick={()=>preview(text)}>Сверить документ</button>}
    {sheet && <>
      <strong>{sheet.title??sheet.source} · {sheet.revision}</strong>
      <label>Моя строка<select value={me} onChange={e=>{identify(e.target.value);select([]);}}>
        <option value="">Только программа и сетка</option>{sheet.people.map(p=><option key={p.id} value={p.id}>{p.name}{p.category?' · '+p.category:''} · {p.id}</option>)}
      </select></label>
      <p>В расписании {sheet.schedule.length} · матчей {sheet.matches.length}{sheet.people.some(p=>p.members || p.team)?' · командная сетка':''}</p>
      {!!sheet.matches.length && <details><summary>Проверить пары</summary>{sheet.matches.map(m=><p key={m.id}>{m.round} · {sheet.people.find(p=>p.id===m.left)?.name} / {sheet.people.find(p=>p.id===m.right)?.name??'—'} · {m.score??'—'}</p>)}</details>}
      {start.status==='participated' && documentStages(sheet,me).map(row=><label key={row.id}><input type="checkbox" checked={selected.includes(row.id)}
        onChange={e=>select(e.target.checked?[...selected,row.id]:selected.filter(id=>id!==row.id))}/>
        {row.title} · {row.opponent} · {row.result}{start.stages?.some(s=>s.id===row.id) && ' · обновить'}</label>)}
      <button type="button" onClick={()=>{
        try {const next=applySheet(start,sheet,me,selected);onChange(next);resetPreview();setText('');setLines('');setPdf(undefined);setTableName('Матчи');setPage(1);setTeams(false);setError(next===start?'Без изменений':'');}
        catch(e){setError((e as Error).message);}
      }}>Применить к старту</button>
    </>}
    {error && <p role="status">{error}</p>}
  </details>;
}
