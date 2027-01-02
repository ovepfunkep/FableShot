import {zipSync} from 'fflate';
import {checkedUnzip} from './checked-zip.ts';
const limit=32*1024*1024;
export function arenaArchive(mode:'club'|'standard',raw:string) {
  const bytes=new TextEncoder().encode(raw);
  if(bytes.length>limit) throw Error('Турнир больше 32 МБ');
  return zipSync({[mode+'.json']:bytes});
}
export function unpackArena(bytes:Uint8Array) {
  const files=checkedUnzip(bytes,{maxInputBytes:limit,maxExpandedBytes:limit,maxEntries:1,
    allowedName:name=>name==='club.json'||name==='standard.json'});
  const name=Object.keys(files)[0];
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(files[name]);
  return {mode:name==='club.json'?'club':'standard',raw};
}

import {personalTable,matches,finalPlaces,members,standings,type Club} from './arena-club.ts';
import {bracket,qualification,type Arena} from './arena.ts';
function csvRow(values:(string|number|undefined|null)[]) {
  return values.map(item=>{
    let text=String(item??'');
    if(/^\s*[=+@-]/.test(text)) text="'"+text;
    return '"'+text.replaceAll('"','""')+'"';
  }).join(';');
}
export function publicResults(event:Club|Arena,date?:string,name?:string) {
  const people:{place?:number;name:string;team:string;points:number|null;seed:number|null;status:string}[]=[];
  const grid:{round:string;left:string;right:string;score:string;winner:string}[]=[];
  if('people' in event) {
    const places=event.finished?finalPlaces(event):[];
    const label=(id:string|null)=>!id?'—':event.rules.size===1?members(event,id)[0]?.name??'—':id;
    if(event.rules.size>1 && event.people.some(p=>!p.team)) {
      for(const row of personalTable(event)) people.push({name:row.p.name,team:row.p.team,points:row.count?row.total:null,
        seed:null,status:'Личная квалификация'});
    } else for(const row of standings(event)) people.push({place:places.find(r=>r.id===row.id)?.place,name:label(row.id),
      team:event.rules.size>1?members(event,row.id).map(p=>p.name).join(', '):'',points:row.total,
      seed:event.seeds.indexOf(row.id)+1||null,status:event.finished?'Итог':row.complete?'Полный результат':'Предварительно'});
    for(const m of matches(event)) grid.push({round:m.id,left:label(m.players[0]),right:label(m.players[1]),
      score:(event.rules.scoring==='sets'?m.sets:m.totals).join(':'),winner:label(m.winner)});
  } else {
    const table=qualification(event);
    const label=(id:string|null)=>event.participants.find(p=>p.id===id)?.name??'—';
    for(const p of event.participants) {
      const row=table.find(r=>r.id===p.id);
      people.push({place:event.result?.places.find(r=>r.id===p.id)?.place,name:p.name,team:'',
        points:row?.count?row.total:null,seed:event.seeds.indexOf(p.id)+1||null,status:event.result?'Итог':'Предварительно'});
    }
    for(const m of event.result?.matches??(event.seeds.length?bracket(event).matches:[]))grid.push({round:m.id,left:label(m.players[0]),right:label(m.players[1]),
      score:(m.record?.score.setPoints??m.record?.score.totals)?.join(':')??'',winner:label(m.winner)});
  }
  return {format:'fableshot-results',version:1,title:name??('people' in event?event.name:'Турнир'),...(date?{date}:{}),
    revision:'people' in event?(event.reviews?.length??0)+1:event.version,people,grid};
}
export function arenaCsv(event:Club|Arena) {
  const lines=[csvRow(['Место','Участник','Состав','Квалификация','Посев','Состояние'])];
  const {people,grid}=publicResults(event);
  for(const p of people) lines.push(csvRow([p.place,p.name,p.team,p.points,p.seed,p.status]));
  if(grid.length)lines.push('',csvRow(['Этап','Сторона 1','Сторона 2','Счёт','Победитель']));
  for(const m of grid) lines.push(csvRow([m.round,m.left,m.right,m.score,m.winner]));
  return new TextEncoder().encode('\uFEFF'+lines.join('\r\n'));
}
