import { getNativeSource,putNativeSource } from './native-source-store.ts';
import { zipSync } from 'fflate';
import { exportDocument } from './document-export.ts';
import type { OriginalProtocol } from './protocol.ts';
import { useState } from 'react';
import { acceptProtocol,revertProtocol,protocolText, protocolRows, type ProtocolRow } from './protocol.ts';
import type { TournamentStart } from './tournaments.ts';

import {ProtocolPage} from './ProtocolPage.tsx';
import {RivalEditor} from './RivalEditor.tsx';
export function ProtocolImport({start,onChange}:{start:TournamentStart;onChange:(s:TournamentStart)=>void}) {
  const [file,setFile]=useState<File>();
  const [page,setPage]=useState(1);
  const [showPages,setShowPages]=useState(false);
  const [keep,setKeep]=useState(false);
  const [text,setText]=useState('');
  const [source,setSource]=useState('Вставка');
  const [rows,setRows]=useState<ProtocolRow[]>([]);
  const [query,setQuery]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [mapping,map]=useState('');
  const last=start.imported;
  function conflicts(row:ProtocolRow) {
    const target=row.qualification?start.stages?.find(s=>s.kind==='qualification'):start;
    if(!target) return false;
    let previous=last;
    while(previous && !!previous.row.qualification!==!!row.qualification) previous=previous.previous;
    return !!(row.place!==null && target.place!==null && target.place!==previous?.row.place && target.place!==row.place ||
      row.result && target.result && target.result!==previous?.row.result && target.result!==row.result);
  }
  const qualifier=start.stages?.find(s=>s.kind==='qualification');
  const [replace,setReplace]=useState(false);
  const prompt='Извлеки таблицу протокола как JSON-массив [{"name":"ФИО","place":1,"result":"560"}]. Не угадывай пропуски. Для неизвестного места укажи null, для отсутствующего результата — пустую строку. Сохрани DNF и DSQ.';
  async function choose(row:ProtocolRow) {
    if(busy) return;
    let original:OriginalProtocol|undefined;
    if(file && keep) {
      setBusy(true);
      try {
        const extension=file.name.split('.').at(-1)?.toLowerCase();
        if(extension!=='xlsx' && extension!=='pdf' && extension!=='csv' && extension!=='json') throw Error();
        const estimate=await navigator.storage?.estimate?.();
        if(estimate?.quota && estimate.usage!==undefined && estimate.quota-estimate.usage<file.size) throw Error();
        original={...await putNativeSource(new Uint8Array(await file.arrayBuffer())),extension};
      } catch {
        setError('Не удалось сохранить оригинал. Проверь свободное место или сними отметку.');
        return;
      } finally {setBusy(false);}
    }
    try {onChange(acceptProtocol(start,row,source,original));}
    catch(cause) {setError(cause instanceof Error?cause.message:'Проверь этап.');return;}
    setFile(undefined);setKeep(false);setReplace(false);
  }
  async function download(original:OriginalProtocol) {
    try {
      const data=await getNativeSource(original.sha256);
      await exportDocument({name:'FableShot-Protocol.zip',mimeType:'application/zip',
        bytes:zipSync({['protocol.'+original.extension]:data})});
    } catch {setError('Не удалось прочитать или сохранить оригинал.');}
  }
  function preview(value:string) {
    setRows([]); setError(''); setReplace(false);
    try {
      const cols=mapping.trim().split(/[,; ]+/).map(v=>Number(v)-1);
      if(mapping && (cols.length!==3 || new Set(cols).size!==3 || !cols.every(n=>Number.isSafeInteger(n)&&n>=0&&n<100)))throw Error();
      setRows(protocolRows(value,mapping?cols as [number,number,number]:undefined));
    }
    catch { setError('Проверь таблицу или JSON. Нужны место, имя и результат.'); }
  }
  return <><details className="tournament-link-picker">
    <summary>Импорт результата{last && ' · '+last.source}</summary>
    {last && <><p>{last.row.name} · {last.row.place ?? '—'} · {last.row.result}</p>
      {last.original && <button type="button" onClick={()=>void download(last.original!)}>Сохранить оригинал в ZIP</button>}
      <button type="button" onClick={()=>onChange(revertProtocol(start))}>Отменить импорт</button></>}
    <input type="file" aria-label="Таблица протокола" accept=".xlsx,.csv,.pdf,.json" disabled={busy} onChange={async e=>{
      const file=e.target.files?.[0]; e.target.value='';
      if(!file) return;
      setBusy(true);setError('');setRows([]);setText('');setFile(undefined);setPage(1);
      try {
        const value=await protocolText(file);
        if(value.length>1000000) throw Error();
        setFile(file);setShowPages(!value.trim());setKeep(false);setText(value);setSource(file.name.slice(0,160));
        if(!value.trim() && /\.pdf$/i.test(file.name))setError('Нет строк для автоматического разбора. Перенеси нужную строку со страницы.');
        else preview(value);
      } catch {setError('Не удалось прочитать таблицу. Проверь формат и размер до 64 МБ.');}
      finally { setBusy(false); }
    }}/>
    <button type="button" className="text-action" onClick={async()=>{
      try { await navigator.clipboard.writeText(prompt);setError('Запрос скопирован'); }
      catch {setError(prompt);}
    }}>Скопировать запрос для GPT</button>
    {file && /\.pdf$/i.test(file.name) && <details open={showPages} onToggle={e=>setShowPages(e.currentTarget.open)}><summary>Страницы протокола</summary>
      <label>Страница протокола<input type="number" min={1} value={page} onChange={e=>setPage(Number(e.target.value))}/></label>
      <ProtocolPage file={file} page={page}/>
    </details>}
    <label>Таблица или JSON<textarea placeholder="1; Имя; 540" value={text} disabled={busy} maxLength={1000000} onChange={e=>{
      if(!file || !/\.pdf$/i.test(file.name)){setFile(undefined);setSource('Вставка');}
      setText(e.target.value);setRows([]);setError('');
    }}/></label>
    <button type="button" disabled={busy || !text} onClick={()=>preview(text)}>{busy?'Читаю…':'Сверить строки'}</button>
    {text && !text.trim().startsWith('[') && <details>
      <summary>Столбцы таблицы</summary><label>Место, имя, очки<input placeholder="1 2 3" value={mapping} onChange={e=>{map(e.target.value);setRows([]);}}/></label>
    </details>}
    {error && <p role="status">{error}</p>}
    {!!rows.length && <>
      {file && <label><input type="checkbox" checked={keep} disabled={busy} onChange={e=>setKeep(e.target.checked)}/>Сохранить оригинал · {Math.ceil(file.size/1024)} КБ</label>}
      <p>Сейчас · {start.place??'—'} место · {start.result||'—'}</p>
      <label>Найти себя<input value={query} onChange={e=>setQuery(e.target.value)}/></label>
      {qualifier && <p>Квалификация · {qualifier.place??'—'} место · {qualifier.result||'—'}</p>}
      {rows.some(conflicts) && <label><input type="checkbox" checked={replace} onChange={e=>setReplace(e.target.checked)}/>Заменить ручной результат</label>}
      {rows.map((row,i)=>({row,i})).filter(({row})=>row.name.toLowerCase().includes(query.toLowerCase())).slice(0,100).map(({row,i})=>
        <button key={i} type="button" disabled={busy || conflicts(row) && !replace ||
          !!last && row.qualification===last.row.qualification && row.place===last.row.place && row.result===last.row.result && row.name===last.row.name}
          onClick={()=>void choose(row)}>
          №{i+1} · {row.qualification?'Квалификация · ':''}{row.name} · {row.place ?? '—'} · {row.result || '—'}
        </button>)}
    </>}
  </details><RivalEditor start={start} rows={rows} source={source} onChange={onChange}/></>;
}
