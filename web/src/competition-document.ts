import {calculateDuel,validDuel,type DiaryDuel} from './duel.ts';
import {isLocalDate} from './import-source.ts';
import type {TournamentStage} from './tournament-stages.ts';
import type {TournamentStart} from './tournaments.ts';

type Person={team?:true;id:string;name:string;category?:string;members?:string[];points?:number;place?:number;seed?:number};
type Schedule={id:string;date:string;time:string;stage:string;person?:string;shift?:string;target?:string;page?:number};
type Match={id:string;round:string;left:string;right?:string;score?:string;winner?:string;next?:string;page?:number;duel?:DiaryDuel};
export type Sheet={format:'fableshot-protocol';version:1;source:string;revision:string;title?:string;
  people:Person[];schedule:Schedule[];matches:Match[]};
export type Edition={outcomes?:true;sheet:Sheet;me:string;added:string[]};
function requireValue(ok:unknown,message='Проверь поля протокола.'):asserts ok {if(!ok) throw Error(message);}
const text=(v:unknown)=>typeof v==='string' && v.trim().length>0 && v.length<=160;
const optional=(v:unknown)=>v===undefined || text(v);
const positive=(v?:number)=>v===undefined || Number.isSafeInteger(v) && v>0 && v<=100000;
function fields(row:object,keys:string) {
  requireValue(row && typeof row==='object' && !Array.isArray(row) && Object.keys(row).every(k=>keys.split(' ').includes(k)));
}
export function validateSheet(d:Sheet) {
  fields(d,'format version source revision title people schedule matches');
  requireValue(d.format==='fableshot-protocol' && d.version===1 && text(d.source) && text(d.revision) && optional(d.title));
  for(const list of [d.people,d.schedule,d.matches]) {
    requireValue(Array.isArray(list) && list.length<=2000 && list.every(r=>r && text(r.id)) &&
      new Set(list.map(r=>r.id)).size===list.length,'Повтор или пропуск идентификатора строки.');
  }
  const people=new Map(d.people.map(p=>[p.id,p]));
  for(const p of d.people) {
    fields(p,'id name category members points place seed team');
    requireValue(p.team===undefined || p.team===true);
    requireValue(text(p.name) && optional(p.category) && positive(p.place) && positive(p.seed) &&
      (p.points===undefined || Number.isSafeInteger(p.points) && p.points>=0 && p.points<=10000));
    if(p.members!==undefined)requireValue(Array.isArray(p.members) && p.members.length>=2 && p.members.length<=6 &&
      new Set(p.members).size===p.members.length && p.members.every(id=>people.has(id) && !people.get(id)?.members),'Проверь состав команды.');
  }
  for(const s of d.schedule) {
    fields(s,'id date time stage person shift target page');
    requireValue(text(s.date) && isLocalDate(s.date) && text(s.time) && /^([01]\d|2[0-3]):[0-5]\d$/.test(s.time) &&
      text(s.stage) && optional(s.shift) && optional(s.target) && positive(s.page) && (s.person===undefined || people.has(s.person)),'Проверь расписание и щиты.');
  }
  const grid=new Map(d.matches.map(m=>[m.id,m]));
  for(const m of d.matches) {
    fields(m,'id round left right score winner next page duel');
    requireValue(text(m.round) && people.has(m.left) && (m.right===undefined || people.has(m.right) && m.left!==m.right) &&
      positive(m.page) && (m.winner===undefined || m.winner===m.left || m.winner===m.right),'Проверь участников сетки.');
    if(m.score!==undefined) {
      requireValue(m.right && text(m.score) && /^\d{1,4}:\d{1,4}$/.test(m.score),'Проверь счёт матча.');
      const [a,b]=m.score.split(':').map(Number);
      requireValue(!m.winner || a===b || m.winner===(a>b?m.left:m.right),'Счёт расходится с победителем.');
    }
    if(m.duel!==undefined) {
      requireValue(m.right && validDuel(m.duel),'Проверь формат сетов.');
      const r=calculateDuel(m.duel,[],m.score??'');
      if(m.winner) requireValue(calculateDuel({...m.duel,confirmed:m.winner===m.left?'win':'loss'},[],m.score??'').state!=='conflict',
        'Сеты расходятся с победителем.');
      requireValue(r.state!=='conflict' && (!r.winner || !m.winner || (r.winner==='win'?m.left:m.right)===m.winner),'Сеты расходятся с итогом.');
    }
    const seen=new Set([m.id]);
    let cursor=m;
    while(cursor.next!==undefined) {
      const next=grid.get(cursor.next);
      requireValue(next && !seen.has(next.id) && (!cursor.winner || [next.left,next.right].includes(cursor.winner)),'Проверь переходы сетки.');
      seen.add(next.id);cursor=next;
    }
  }
  return d;
}
export function validEditions(list:Edition[]) {
  try {
    return Array.isArray(list) && list.length<=30 && JSON.stringify(list).length<=2000000 && list.every(e=>
      (e.outcomes===undefined || e.outcomes===true) && validateSheet(e.sheet) && (e.me==='' || e.sheet.people.some(p=>p.id===e.me)) && Array.isArray(e.added) && e.added.every(id=>typeof id==='string' && !!id.trim() && id.length<=512));
  } catch {return false;}
}
const reverse=(outcome?:'win'|'loss'|'draw')=>outcome==='win'?'loss':outcome==='loss'?'win':outcome;
function flip(d:DiaryDuel):DiaryDuel {
  return {...d,confirmed:d.confirmed==='loss'?'win':d.confirmed==='win'?'loss':undefined,
    ends:d.ends.map(e=>({us:e.them,them:e.us,members:e.rivals,rivals:e.members,penalty:e.theirPenalty,theirPenalty:e.penalty,outcome:reverse(e.outcome)})),
    attempts:d.attempts.map(a=>({...a,us:a.them,them:a.us,ourMm:a.theirMm,theirMm:a.ourMm,decision:reverse(a.decision)}))};
}
export function documentStages(sheet:Sheet,me:string,outcomes=true):TournamentStage[] {
  return sheet.matches.flatMap(m=>{
    if(!m.right || ![m.left,m.right].includes(me) || !m.score && !m.duel && (!outcomes || !m.winner))return [];
    const right=m.right===me;
    const opponent=sheet.people.find(p=>p.id===(right?m.left:m.right))!.name;
    const result=right?m.score?.split(':').reverse().join(':')??'':m.score??'';
    const duel=right && m.duel?flip(m.duel):m.duel;
    const [a,b]=result.split(':').map(Number);
    const confirmed=!outcomes?undefined:m.winner ? (m.winner===me?'win':'loss') : result && a!==b ? (a>b?'win':'loss') : undefined;
    const teamMatch=outcomes && sheet.people.some(p=>(p.id===m.left || p.id===m.right) && (p.members || p.team));
    return [{kind:'duel' as const,id:'protocol:'+JSON.stringify([sheet.source,m.id]),title:m.round,opponent,entryId:null,seriesIds:[],place:null,
      result,duel:duel && confirmed?{...duel,confirmed}:duel, ...(teamMatch && {teamMatch:true as const}),
      ...(!duel && confirmed && {decision:confirmed})}];
  });
}
export function applySheet(start:TournamentStart,sheet:Sheet,me:string,selected:string[]) {
  validateSheet(sheet);
  const old=start.editions??[];
  requireValue(!me || sheet.people.some(p=>p.id===me),'Выбери участника.');
  const latest=old.filter(e=>e.sheet.source===sheet.source).at(-1);
  const stages=[...start.stages??[]];
  const added:string[]=[];
  for(const row of documentStages(sheet,me)) {
    if(!selected.includes(row.id))continue;
    requireValue(row.id.length<=512,'Сократи идентификаторы источника и матча.');
    const index=stages.findIndex(s=>s.id===row.id);
    if(index>=0) {
      const applied=old.filter(e=>e.added.includes(row.id)).at(-1);
      const before=applied && documentStages(applied.sheet,applied.me,!!applied.outcomes).find(s=>s.id===row.id);
      if(JSON.stringify(stages[index])===JSON.stringify(row))continue;
      requireValue(before && JSON.stringify(stages[index])===JSON.stringify(before),'Этап изменён вручную. Сними отметку и сверь его отдельно.');
      stages[index]=row;
    } else stages.push(row);
    added.push(row.id);
  }
  if(!added.length && latest?.me===me && JSON.stringify(latest.sheet)===JSON.stringify(sheet)) return start;
  const editions=[...old,{me,sheet,added,outcomes:true as const}];
  requireValue(validEditions(editions),'Архив протоколов превышает лимит.');
  return {...start,editions,stages};
}
export function undoSheet(start:TournamentStart):TournamentStart {
  const last=start.editions?.at(-1);
  if(!last)return start;
  const editions=start.editions!.slice(0,-1);
  const current=documentStages(last.sheet,last.me,!!last.outcomes);
  return {...start,editions,stages:start.stages?.flatMap(s=>{
    if(!last.added.includes(s.id) || JSON.stringify(s)!==JSON.stringify(current.find(r=>r.id===s.id)))return [s];
    const prior=editions.filter(e=>e.added.includes(s.id)).at(-1);
    return prior?documentStages(prior.sheet,prior.me,!!prior.outcomes).filter(r=>r.id===s.id):[];
  })};
}
