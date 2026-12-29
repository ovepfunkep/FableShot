import { applyClub, createClub, reduceClub } from './arena-club.ts';
import type { Action, Club, Rules } from './arena-club.ts';
import { freeze } from './arena.ts';

const prefix = 'app.fableshot.arena.club.v1.';
type Log = { schema:1; checkedFrom?:number; id:string; name:string; rules:Rules; audit:Action[] };
export type LocalClub = { log:Log; state:Club; raw:string };
export function replayClub(id:string, raw:string):LocalClub {
  const {log,checkpoint}:{log:Log;checkpoint:Club} = JSON.parse(raw);
  if (log.schema !== 1 || log.id !== id || !Array.isArray(log.audit)) throw new Error('Неизвестная запись клуба.');
  const checkedFrom=log.checkedFrom??log.audit.length;
  if(!Number.isSafeInteger(checkedFrom) || checkedFrom<0 || checkedFrom>log.audit.length) throw Error('Проверь версию журнала.');
  const state = log.audit.reduce((s,a,i)=>reduceClub(s,a,i<checkedFrom),createClub(log.name,log.rules));
  if (JSON.stringify(state) !== JSON.stringify(checkpoint)) throw new Error('Журнал расходится с сохранёнными результатами.');
  return freeze({log,state,raw});
}
export function clubLibrary(storage:Storage = localStorage) {
  const clubs:LocalClub[] = [], damaged:string[] = [];
  for (let i=0;i<storage.length;i++) {
    const key = storage.key(i);
    if (!key?.startsWith(prefix)) continue;
    const id = key.slice(prefix.length);
    try { clubs.push(replayClub(id,storage.getItem(key)!)); }
    catch { damaged.push(id); }
  }
  return {clubs,damaged};
}
async function commit(log:Log,state:Club, previous:string|null,storage:Storage) {
  const key = prefix+log.id, raw = JSON.stringify({log,checkpoint:state});
  function write() {
    if (storage.getItem(key) !== previous) throw new Error('Турнир изменился в другом окне. Открой его заново.');
    storage.setItem(key,raw);
    return freeze({log,state,raw});
  }
  return navigator.locks ? navigator.locks.request(key,write) : write();
}
export function importClub(raw:string,storage:Storage=localStorage) {
  const id=JSON.parse(raw)?.log?.id;
  if(typeof id!=='string' || !id || id.length>512) throw new Error('Проверь идентификатор клуба.');
  const event=replayClub(id,raw);
  if(!event.state.bindings?.length) return commit(event.log,event.state,null,storage);
  const action:Action={type:'disconnect'};
  const log={...event.log,checkedFrom:event.log.checkedFrom??event.log.audit.length,audit:[...event.log.audit,action]};
  return commit(log,applyClub(event.state,action),null,storage);
}
export function newClub(name:string,rules:Rules,storage:Storage = localStorage) {
  const state = createClub(name,rules);
  return commit({schema:1,checkedFrom:0,id:crypto.randomUUID(),name,rules:state.rules,audit:[]},state,null,storage);
}
export function sendClub(current:LocalClub,action:Action,storage:Storage = localStorage) {
  const state = applyClub(current.state,action);
  return commit({...current.log,checkedFrom:current.log.checkedFrom??current.log.audit.length,audit:[...current.log.audit,structuredClone(action)]},state,current.raw,storage);
}
