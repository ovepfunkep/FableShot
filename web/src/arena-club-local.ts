import { applyClub, createClub } from './arena-club.ts';
import type { Action, Club, Rules } from './arena-club.ts';
import { freeze } from './arena.ts';

const prefix = 'app.fableshot.arena.club.v1.';
type Log = { schema:1; id:string; name:string; rules:Rules; audit:Action[] };
export type LocalClub = { log:Log; state:Club; raw:string };
export function replayClub(id:string, raw:string):LocalClub {
  const {log,checkpoint}:{log:Log;checkpoint:Club} = JSON.parse(raw);
  if (log.schema !== 1 || log.id !== id || !Array.isArray(log.audit)) throw new Error('Неизвестная запись клуба.');
  const state = log.audit.reduce(applyClub,createClub(log.name,log.rules));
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
export function newClub(name:string,rules:Rules,storage:Storage = localStorage) {
  const state = createClub(name,rules);
  return commit({schema:1,id:crypto.randomUUID(),name,rules:state.rules,audit:[]},state,null,storage);
}
export function sendClub(current:LocalClub,action:Action,storage:Storage = localStorage) {
  const state = applyClub(current.state,action);
  return commit({...current.log,audit:[...current.log.audit,structuredClone(action)]},state,current.raw,storage);
}
