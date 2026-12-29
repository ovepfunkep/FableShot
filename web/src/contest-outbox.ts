import {loadRoomMembership,signedRoomRequest} from './group-room-membership.ts';
import type {Letter} from './contest.ts';
const prefix=(id:string)=>'app.fableshot.contest.outbox.'+id+'.';
export function pendingLetters(id:string) {
  return Object.keys(localStorage).filter(k=>k.startsWith(prefix(id))).sort();
}
export function enqueue(id:string,letter:Letter) {
  const token=crypto.randomUUID();
  const body=JSON.stringify(letter);
  if(body.length>900) throw Error('Слишком длинная команда.');
  localStorage.setItem(prefix(id)+Date.now()+'.'+token,JSON.stringify({token,body}));
  return token;
}
const sending=new Set<string>();
export async function flushLetters(id:string) {
  const value=loadRoomMembership(id);
  if(!value || value.entryId!==id || sending.has(id)) return;
  sending.add(id);
  try {
    for(const key of pendingLetters(id)) {
      const item=JSON.parse(localStorage.getItem(key)??'null');
      if(!item) continue;
      const receipt=await signedRoomRequest(value,{action:'contest',token:item.token,body:item.body});
      if((receipt as {accepted?:string})?.accepted!==item.token) return;
      localStorage.removeItem(key);
    }
  } finally {sending.delete(id);}
}
