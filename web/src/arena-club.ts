import { seedSlots } from './arena-bracket.ts';
import { check } from './arena-scoring.ts';
import type { ArenaBow } from './arena-scoring.ts';

export const marks = ['M','1','2','3','4','5','6','7','8','9','10','X'] as const;
export type Mark = typeof marks[number];
export type Mapping = Record<Mark, number>;
export const identity = Object.fromEntries(marks.map(mark => [mark, mark === 'X' ? 10 : mark === 'M' ? 0 : Number(mark)])) as Mapping;
export const compoundExample: Mapping = { ...identity, 1:0, 2:0, 3:0, 4:0, 5:0, 6:0, 7:0, 8:0, 10:9 };
export const bows: ArenaBow[] = ['recurve','barebow','compound'];
export type Rules = {
  coefficients?:Partial<Record<ArenaBow,number>>; bronze?:boolean; earlyWin?:boolean;
  size: number; format: 'combined' | 'qualification'; warmups: number; ends: number; arrows: number;
  seconds: number; duelEnds: number; duelArrows: number; duelSeconds: number;
  scoring: 'sets' | 'total'; tie: 'decision' | 'seed'; maps: Record<ArenaBow, Mapping>;
};
export const defaultRules: Rules = { size:2, format:'combined', warmups:2, ends:3, arrows:2, seconds:120,
  duelEnds:4, duelArrows:2, duelSeconds:120, scoring:'total', tie:'decision',
  maps:{ recurve:identity, barebow:identity, compound:identity } };
export type Athlete = { coefficient?:number; id:string; name:string; team:string; bow:ArenaBow; captain:boolean; shield:string; face:string; override?:Mapping };
export type Card = { rawTotal?:number; announced?:number; stage:string; end:number; athlete:string; shots:Mark[] };
export type QualificationMode = 'cards' | 'aggregate' | 'skip';
export type SeedSource = 'scores' | 'manual' | 'random';
export type Result = { match:string; winner:string; reason?:string; confirmed:true } & (
  | { source:'winner'; score?:never }
  | { source:'total'|'sets'; score:[number,number] }
);
export type RoomBinding = { training:string; device:string; athlete:string; stage:string; first:number };
export type Review={
  qualification?:{seeds:string[];source:SeedSource;people:Athlete[];totals:{id:string;total:number|null}[];
    decisions:{match:string;winner:string;reason:string}[]};
  match:string;reason:string;affected:string[];previous:ClubMatch[];cards:Card[];results:Result[];closed:boolean};
export type ClubCommand =
  | {kind:'team';team:string}
  | {kind:'invite';target:string}
  | {kind:'join';invite:string}
  | {kind:'score';match:string;score:[number,number]}
  | {kind:'shots';card:Card};
export type Submission={device:string;training:string;token:string;revision:number;command:ClubCommand};
export type Action =
  | {type:'submit';request:Submission}
  | {type:'reopenQualification';revision:number;seeds:string[];reason:string}
  | {type:'review';match:string;reason:string;expected:string[];revision:number}
  | {type:'bind'; binding:RoomBinding}
  | {type:'unbind'; binding:RoomBinding}
  | {type:'disconnect'}
  | {type:'confirmCards'; match:string; expected:string; reason:string}
  | {type:'receive'; binding:RoomBinding; end:number; shots:Mark[]; revision:number; seriesId?:number}
  | {type:'resolve'; athlete:string; stage:string; end:number; accept:boolean; reason:string}
  | { type:'lineup'; groups:{id:string;team:string;captain:boolean}[] }
  | { type:'individualStart' }
  | { type:'auto'; part:'teams'|'shields' }
  | { type:'qualification'; mode:QualificationMode }
  | { type:'aggregate'; entrant:string; total:number; reason?:string }
  | ({ type:'result' } & Result)
  | { type:'athlete'; person:Athlete; pendingTeam?:true }
  | { type:'rules'; rules:Rules }
  | { type:'remove'; athlete:string }
  | { type:'assign'; athlete:string; shield:string; face:string }
  | { type:'finish' }
  | { type:'start' }
  | { type:'card'; card:Card; reason?:string }
  | { type:'seed'; order:string[]; reason?:string; source?:SeedSource }
  | { type:'decide'; match:string; winner:string; reason:string };
export type Club = {
  disconnects?:number;
  awaiting?:string[];
  submissions?:{device:string;token:string;error?:string}[];
  invitations?:{token:string;from:string;target:string;team:string}[];
  votes?:{match:string;side:string;score:[number,number]}[]; reviews?:Review[]; bindings?:RoomBinding[]; received?:(Card & {revision:number; conflict:boolean; locked?:true; seriesId?:number})[]; name:string; rules:Rules; people:Athlete[]; started:boolean; finished:boolean; cards:Card[]; seeds:string[];
  qualification?:QualificationMode; aggregates?:{entrant:string;total:number}[]; seedSource?:SeedSource; results?:Result[];
  decisions:{match:string;winner:string;reason:string}[] };
const integer = (n:number, min:number, max:number) => Number.isSafeInteger(n) && n >= min && n <= max;
const label = (s:string) => typeof s === 'string' && s === s.trim() && s.length > 0 && s.length <= 80;
function validateMap(map:Mapping) {
  check(map && Object.keys(map).length === marks.length && marks.every(m => Object.hasOwn(map,m) && integer(map[m],0,10)) && map.M === 0,
    'Таблица очков должна содержать все отметки. M всегда равен нулю.');
}
export function createClub(name:string, rules:Rules):Club {
  check((rules.earlyWin===undefined || typeof rules.earlyWin==="boolean") && (rules.bronze === undefined || typeof rules.bronze === "boolean") && label(name) && integer(rules.size,1,3) && ['combined','qualification'].includes(rules.format) &&
    integer(rules.warmups,0,20) && [rules.ends,rules.duelEnds,rules.arrows,rules.duelArrows].every(n => integer(n,1,30)) &&
    [rules.seconds,rules.duelSeconds].every(n => integer(n,1,3600)) && ['total','sets'].includes(rules.scoring) &&
    ['seed','decision'].includes(rules.tie), 'Проверь название, формат и длительности.');
  check(rules.coefficients===undefined || !!rules.coefficients && typeof rules.coefficients==='object' &&
    !Array.isArray(rules.coefficients) && Object.entries(rules.coefficients).every(([key,value])=>bows.includes(key as ArenaBow) && integer(value,1,1000)),
    'Проверь коэффициенты классов.');
  bows.forEach(b => validateMap(rules.maps[b]));
  return {name,rules:structuredClone(rules),people:[],started:false,finished:false,cards:[],seeds:[],decisions:[]};
}
export function entry(club:Club,p:Athlete) { return club.rules.size === 1 ? p.id : p.team; }
export function entries(club:Club) { return [...new Set(club.people.map(p => entry(club,p)))]; }
export function members(club:Club,id:string) { return club.people.filter(p => entry(club,p) === id); }
// The organizer and the action log must agree on when registration can close.
export function clubStartIssue(club:Club, individual=false):string {
  const {size,format}=club.rules;
  const count=club.people.length, minimum=format==='combined'?2:1;
  if(club.started)return 'Турнир уже начался.';
  if(individual && size===1)return 'Личный старт до распределения доступен только для команд.';
  if(count<minimum*size)return 'До старта осталось добавить '+(minimum*size-count)+' '+(minimum*size-count===1?'участника.':'участников.');
  if(count%size)return 'Для команд по '+size+' добавь ещё '+(size-count%size)+' или измени состав.';
  if(individual)return '';
  const field=entries(club);
  for(const id of field){
    if(!label(id))return 'Распредели участников по командам или начни с личной квалификации.';
    const team=members(club,id);
    if(team.length!==size)return 'Команда «'+id+'» · '+team.length+' из '+size+'. Проверь состав.';
    if(team.filter(p=>p.captain).length>1)return 'В команде «'+id+'» оставь одного капитана.';
  }
  return field.length<minimum?'Для дуэлей нужны две команды.':'';
}

const factor=(club:Club,p:Athlete)=>p.coefficient??club.rules.coefficients?.[p.bow]??100;
export function points(club:Club, person:Athlete, shots:Mark[]) {
  const map = person.override ?? club.rules.maps[person.bow];
  return shots.reduce((sum,m) => sum + map[m],0) * factor(club,person)/100;
}
export function cardPoints(club:Club,p:Athlete,c:Card) {
  if(c.announced!==undefined) return c.announced;
  if(c.rawTotal===undefined) return points(club,p,c.shots);
  const map=p.override??club.rules.maps[p.bow];
  return marks.every(m=>map[m]===identity[m])?c.rawTotal*factor(club,p)/100:null;
}
export function personalTable(club:Club) {
  return club.people.map(p => {
    const cards = club.cards.filter(c => c.stage === 'Q' && c.athlete === p.id);
    const raw = cards.some(c=>c.announced!==undefined && c.rawTotal===undefined)?null:
      cards.reduce((s,c) => s+(c.rawTotal??c.shots.reduce((v,m) => v+identity[m],0)),0);
    const values=cards.map(c=>cardPoints(club,p,c));
    const total = values.includes(null)?null:values.reduce<number>((s,n)=>s+Math.round(n!*100),0)/100;
    return {p, raw, total, count:cards.length};
  }).sort((a,b) => (b.total??-1)-(a.total??-1));
}

export function formTeams(club:Club, method:'balanced'|'random'|'order') {
  const size = club.rules.size, count = club.people.length/size;
  check(size > 1 && count >= 1 && Number.isInteger(count),'Нужны полные команды.');
  const order = club.people.slice();
  if (method === 'random') for (let i=order.length-1;i>0;i--) {
    const j = Math.floor(Math.random()*(i+1));
    [order[i],order[j]] = [order[j],order[i]];
  }
  if (method === 'balanced') {
    const rows = personalTable(club);
    check(rows.every(r => r.count === club.rules.ends && r.total!==null),'Закончи личную квалификацию.');
    order.splice(0,order.length,...rows.map(r => r.p));
  }
  return order.map(({id},i) => {
    const team = method === 'balanced' ? (Math.floor(i/count)%2 ? count-1-i%count : i%count) : Math.floor(i/size);
    return {id,team:'Команда '+(team+1),captain:method === 'balanced' ? i<count : i%size===0};
  });
}
export function standings(club:Club) {
  return entries(club).map(id => {
    if (club.qualification === 'aggregate' || club.qualification === 'skip') {
      const total = club.aggregates?.find(a => a.entrant === id)?.total ?? null;
      return {id,total,count:0,complete:total !== null};
    }
    const group = members(club,id);
    let total = 0, count = 0, incomplete=false;
    for (const p of group) for (const c of club.cards) if (c.stage === 'Q' && c.athlete === p.id) {
      const value=cardPoints(club,p,c);
      if(value===null) incomplete=true;
      else total+=Math.round(value*100);
      count++;
    }
    return { id,total:count && !incomplete ? total/100 : null,count, complete:!incomplete && count === group.length * club.rules.ends };
  }).sort((a,b) => (b.total ?? -1)-(a.total ?? -1));
}
export type ClubMatch = { id:string; players:(string|null)[]; totals:number[]; sets:number[]; ends:number; tied:boolean; winner:string|null };
export function matches(club:Club):ClubMatch[] {
  if (club.rules.format === 'qualification') return [];
  let slots = seedSlots(club.seeds);
  const result:ClubMatch[] = [];
  let first = true;
  while (slots.length >= 2) {
    const next:(string|null)[] = [];
    const bronze = slots.length===2 && club.rules.bronze && club.seeds.length>=4;
    for (let i=bronze ? -2 : 0;i<slots.length;i+=2) {
      const players = i<0 ? result.filter(m=>m.id.startsWith('R4-')).map(m=>
        m.winner ? m.players.find(id=>id && id!==m.winner) ?? null : null) : slots.slice(i,i+2);
      const id = i<0 ? 'Бронза' : 'R'+slots.length+'-'+(i/2+1);
      const totals = [0,0], sets = [0,0];
      let ends = 0;
      if (players.every(Boolean)) {
        const cards = club.cards.filter(c => c.stage === id);
        for (let end=1;end<=club.rules.duelEnds;end++) {
          const series = cards.filter(c => c.end === end);
          if (series.length !== club.rules.size*2) break;
          const scores=players.map(player=>members(club,player!).map(p=>
            cardPoints(club,p,series.find(c=>c.athlete===p.id)!)));
          if(scores.some(side=>side.includes(null))) break;
          const values=scores.map(side=>side.reduce<number>((sum,n)=>sum+Math.round(n!*100),0));
          for (let side=0;side<2;side++) {
            totals[side] = (Math.round(totals[side]*100)+values[side])/100;
            sets[side] += 1 + Math.sign(values[side]-values[1-side]);
          }
          ends++;
          if(club.rules.earlyWin && club.rules.scoring==='sets' && Math.max(...sets)>club.rules.duelEnds) break;
        }
      }
      const recorded = club.results?.find(r => r.match === id);
      if (recorded) {
        result.push({id,players,ends,winner:recorded.winner,
          totals:recorded.source === 'total' ? [...recorded.score] : [],
          sets:recorded.source === 'sets' ? [...recorded.score] : [],
          tied:!!recorded.score && recorded.score[0] === recorded.score[1]});
        next.push(recorded.winner);
        continue;
      }
      const score = club.rules.scoring === 'sets' ? sets : totals;
      const complete = ends === club.rules.duelEnds || !!club.rules.earlyWin && club.rules.scoring==='sets' && Math.max(...sets)>club.rules.duelEnds;
      const tied = complete && score[0] === score[1];
      let winner = first && players.includes(null) ? players.find(Boolean) ?? null : null;
      if (complete && !tied) winner = players[Number(score[1] > score[0])];
      if (tied) winner = club.rules.tie === 'seed'
        ? club.seeds.find(seed => players.includes(seed))! : club.decisions.find(d => d.match === id)?.winner ?? null;
      if(winner && !tied && club.awaiting?.includes(id)) {
        const agreed=players.every(side=>club.votes?.some(v=>v.match===id && v.side===side &&
          v.score.every((n,i)=>n===score[i])));
        if(!agreed) winner=null;
      }
      if (club.received?.some(c=>c.stage===id && c.conflict && !c.locked)) winner=null;
      result.push({id,players,totals:ends ? totals : [],sets:ends ? sets : [],ends,tied,winner}); next.push(winner);
    }
    slots = bronze ? [] : next; first = false;
  }
  return result;
}
export function previewRoster(club:Club,part:'teams'|'shields') {
  return club.people.map((p,i) => part === 'teams'
    ? {...p,team:'Команда '+(1+Math.floor(i/club.rules.size))}
    : {...p,shield:String(1+Math.floor(i/4)),face:'ABCD'[i%4]});
}

// Equal places for entrants eliminated in the same round. A bye eliminates nobody.
export function finalPlaces(club:Club) {
  if (club.rules.format === 'qualification') return club.seeds.map((id,i) => ({id,place:i+1}));
  const bracket = matches(club), champion = bracket.at(-1)?.winner;
  const bronze = bracket.find(m=>m.id==='Бронза');
  if (!champion || bronze && !bronze.winner) return [];
  const places = [{id:champion,place:1}];
  for (const match of bracket.slice().reverse()) {
    if (bronze && match.id.startsWith('R4-')) continue;
    if (match.id==='Бронза') {
      places.push({id:match.winner!,place:3},{id:match.players.find(id=>id!==match.winner)!,place:4});
      continue;
    }
    const loser = match.players.find(id => id && id !== match.winner);
    if (loser) places.push({id:loser,place:1+Number(match.id.slice(1).split('-')[0])/2});
  }
  return places;
}

export function reviewBranch(club:Club,id:string) {
  const branch=new Set([id]);
  let current=id;
  while(current.startsWith('R') && !current.startsWith('R2-')) {
    const [field,index]=current.slice(1).split('-').map(Number);
    if(!field || !index) break;
    if(field===4) branch.add('Бронза');
    current='R'+field/2+'-'+Math.ceil(index/2);
    branch.add(current);
  }
  return matches(club).filter(m=>branch.has(m.id));
}

export function dependentStarted(club:Club,id:string) {
  if (id==='Бронза') return false;
  if (id.startsWith('R4-') && (club.cards.some(c=>c.stage==='Бронза') || club.results?.some(r=>r.match==='Бронза'))) return true;
  const [,field,index] = /^R(\d+)-(\d+)$/.exec(id)!;
  const next = 'R'+(Number(field)/2)+'-'+Math.ceil(Number(index)/2);
  return club.cards.some(c => c.stage === next) || !!club.results?.some(r => r.match === next);
}

function validateReason(reason:string|undefined,required:boolean) {
  check((!required && reason === undefined) || label(reason ?? ''),'Укажи основание решения или исправления.');
}

export function commandBinding(club:Club,training:string,device:string,stage:string) {
  const local=club.bindings?.filter(b=>b.training===training && b.device===device);
  const direct=local?.find(b=>b.stage===stage);
  if(direct) return direct;
  const general=local?.find(b=>b.stage==='Q');
  if(general && !club.bindings?.some(b=>b.stage===stage && b.athlete===general.athlete)) return general;
}
function validClubScore(club:Club,m:ClubMatch,score:number[]) {
  const {duelEnds,duelArrows,scoring,earlyWin}=club.rules;
  if(scoring==='sets') {
    const played=(score[0]+score[1])/2;
    if(!Number.isInteger(played) || played>duelEnds) return false;
    if(!earlyWin) return played===duelEnds;
    const high=Math.max(...score);
    return high<=duelEnds+2 && (high>duelEnds || played===duelEnds);
  }
  return score.every((n,i)=>n*100<=members(club,m.players[i]!).reduce((sum,p)=>
    sum+duelEnds*duelArrows*Math.max(...Object.values(p.override??club.rules.maps[p.bow]))*factor(club,p),0));
}

export function commandRevision(club:Club) {
  return (club.reviews?.length??0)+(club.disconnects??0);
}

function awaitConfirmations(club:Club,stage:string) {
  return stage==='Q' || club.awaiting?.includes(stage)?club:{...club,awaiting:[...club.awaiting??[],stage]};
}
export function confirmedCardsKey(club:Club,id:string) {
  return JSON.stringify([club.cards.filter(c=>c.stage===id),club.votes?.filter(v=>v.match===id)??[]]);
}
function submit(club:Club,r:Submission,legacy:boolean):Club {
  check(r.revision===commandRevision(club),'Сетка изменилась.');
  const stage=r.command.kind==='score'?r.command.match:r.command.kind==='shots'?r.command.card?.stage:'Q';
  const binding=legacy ? club.bindings?.find(b=>b.training===r.training && b.device===r.device && b.stage==='Q')
    : commandBinding(club,r.training,r.device,stage);
  const actor=club.people.find(p=>p.id===binding?.athlete);
  check(actor,'Нужна привязка участника.');
  const cmd=r.command, side=entry(club,actor);
  if(cmd.kind==='team' || cmd.kind==='invite' || cmd.kind==='join') {
    check(!club.seeds.length && club.rules.size>1 && !club.aggregates?.length,'Состав закрыт.');
    if(cmd.kind==='invite') {
      check(actor.captain && actor.team && club.people.some(p=>p.id===cmd.target && !p.team) &&
        members(club,actor.team).length<club.rules.size,'Проверь капитана и место.');
      return {...club,invitations:[...club.invitations??[],{token:r.token,from:actor.id,target:cmd.target,team:actor.team}]};
    }
    check(!actor.team,'Уже в команде.');
    let team:string;
    if(cmd.kind==='team') {
      check(label(cmd.team) && !members(club,cmd.team).length,'Название занято или пустое.');
      team=cmd.team;
    } else {
      const offer=club.invitations?.find(i=>i.token===cmd.invite && i.target===actor.id);
      check(offer && members(club,offer.team).some(p=>p.id===offer.from && p.captain) &&
        members(club,offer.team).length<club.rules.size,'Место занято или приглашение устарело.');
      team=offer.team;
    }
    return {...club,people:club.people.map(p=>p===actor?{...p,team,captain:cmd.kind==='team'}:p)};
  }
  check(club.rules.size===1 || actor.captain && actor.team,'Требуются права капитана.');
  if(cmd.kind==='shots') {
    const card=cmd.card;
    check(card && members(club,side).some(p=>p.id===card.athlete) && Array.isArray(card.shots) &&
      Object.keys(card).every(k=>['athlete','stage','end','shots'].includes(k)) &&
      !club.cards.some(c=>c.stage===card.stage && c.athlete===card.athlete && c.end===card.end),'Чужая или уже заполненная карточка.');
    return reduceClub(legacy?club:awaitConfirmations(club,card.stage),{type:'card',card},legacy);
  }
  check(cmd.kind==='score','Неизвестная команда.');
  const m=matches(club).find(m=>m.id===cmd.match);
  check(m && !m.winner && m.players.every(Boolean) && m.players.includes(side) &&
    Array.isArray(cmd.score) && cmd.score.length===2 && cmd.score.every(v=>integer(v,0,100000)) &&
    cmd.score[0]!==cmd.score[1],'Проверь участников и счёт. Ничью решает судья.');
  const score:[number,number]=m.players[0]===side?[...cmd.score]:[cmd.score[1],cmd.score[0]];
  check(legacy || validClubScore(club,m,score),'Счёт невозможен по регламенту.');
  const votes=[...(club.votes??[]).filter(v=>v.match!==m.id || v.side!==side),{match:m.id,side,score}];
  const next={...(legacy?club:awaitConfirmations(club,m.id)),votes};
  const other=votes.find(v=>v.match===m.id && v.side!==side);
  if(!other || other.score.join()!==score.join()) return next;
  if(club.cards.some(c=>c.stage===m.id))return next;
  return reduceClub(next,{type:'result',match:m.id,winner:m.players[Number(score[1]>score[0])]!,score,source:club.rules.scoring,confirmed:true},legacy);
}

export function applyClub(club:Club, action:Action):Club {
  return reduceClub(club,action,false);
}

// Legacy checkpoints replay with the rules under which they were recorded.
export function reduceClub(club:Club, action:Action,legacy:boolean):Club {
  const next=applyAction(club,action,legacy);
  if(!next.awaiting?.length || next===club) return next;
  const bracket=matches(next);
  const awaiting=next.awaiting.filter(id=>!bracket.find(m=>m.id===id)?.winner);
  return awaiting.length===next.awaiting.length?next:{...next,awaiting};
}
function applyAction(club:Club,action:Action,legacy:boolean):Club {
  const {rules,people} = club;
  const stage=action.type==='card'?action.card.stage:action.type==='result'||action.type==='decide'||action.type==='confirmCards'?action.match:null;
  if(stage && club.received?.some(row=>row.locked && row.conflict &&
    (row.stage==='Q' || reviewBranch(club,row.stage).some(m=>m.id===stage))))
    throw Error('Сначала сверь запоздалое исправление.');
  if(action.type==='disconnect') {
    // Preserve the scoring log, never restore live room authority from a file.
    return {...club,disconnects:(club.disconnects??0)+1,bindings:[],invitations:[],votes:[],
      received:club.received?.filter(c=>c.conflict)};
  }
  if(action.type==='reopenQualification') {
    check(club.started && club.seeds.length && label(action.reason) && action.revision===commandRevision(club) &&
      JSON.stringify(action.seeds)===JSON.stringify(club.seeds),'Сверь текущий посев и основание пересмотра.');
    const previous=matches(club);
    const revision:Review={match:'Q',reason:action.reason,affected:previous.map(m=>m.id),previous,closed:club.finished,
      cards:club.cards,results:club.results??[],qualification:{seeds:club.seeds,source:club.seedSource??'scores',
        people:club.people,totals:standings(club).map(({id,total})=>({id,total})),decisions:club.decisions}};
    // Reused match IDs refer to different pairs after reseeding. Keep only qualification sources.
    return {...club,seeds:[],seedSource:undefined,finished:false,decisions:[],results:[],votes:[],awaiting:[],invitations:[],
      cards:club.cards.filter(c=>c.stage==='Q'),bindings:club.bindings?.filter(b=>b.stage==='Q'),
      received:club.received?.filter(c=>c.stage==='Q').map(({locked,...row})=>row),
      reviews:[...club.reviews??[],revision]};
  }
  if(action.type==='review') {
    const previous=reviewBranch(club,action.match);
    const affected=previous.map(m=>m.id);
    check(previous[0]?.id===action.match && previous[0].players.every(Boolean) &&
      (previous[0].winner || previous[0].ends) && label(action.reason) &&
      action.revision===(club.reviews?.length??0) && JSON.stringify(action.expected)===JSON.stringify(affected),
      'Сетка изменилась. Сверь зависимые встречи и основание.');
    const revision:Review={match:action.match,reason:action.reason,affected,previous,closed:club.finished,
      cards:club.cards.filter(c=>affected.includes(c.stage)),results:club.results?.filter(r=>affected.includes(r.match))??[]};
    return {...club,finished:false,...(club.awaiting && {awaiting:club.awaiting.filter(id=>!affected.includes(id))}),votes:club.votes?.filter(v=>!affected.includes(v.match)),reviews:[...club.reviews??[],revision],
      cards:club.cards.filter(c=>!affected.includes(c.stage)),results:club.results?.filter(r=>!affected.includes(r.match)),
      decisions:club.decisions.filter(r=>!affected.includes(r.match)),received:club.received?.filter(r=>!affected.includes(r.stage)),
      bindings:club.bindings?.filter(r=>!affected.includes(r.stage))};
  }
  check(!club.finished,'Итоги уже зафиксированы.');
  switch (action.type) {
    case 'confirmCards': {
      const id=action.match;
      check(club.awaiting && club.awaiting.includes(id) && label(action.reason) && confirmedCardsKey(club,id)===action.expected,
        'Данные изменились. Сверь счёт и укажи основание.');
      const next={...club,awaiting:club.awaiting.filter(m=>m!==id)};
      check(matches(next).find(m=>m.id===id)?.winner,'Сначала заполни и сверь все серии.');
      return next;
    }
    case 'submit': {
      const r=action.request;
      check(r && label(r.training) && label(r.device) && label(r.token) && r.command && typeof r.command==='object','Неверное сообщение.');
      if(club.submissions?.some(s=>s.device===r.device && s.token===r.token)) return club;
      const receipt={device:r.device,token:r.token};
      try {
        return {...submit(club,r,legacy),submissions:[...club.submissions??[],receipt]};
      } catch(error) {
        return {...club,submissions:[...club.submissions??[],{...receipt,error:error instanceof Error?error.message:'Сверить'}]};
      }
    }
    case 'unbind': {
      const b=action.binding;
      const bound=club.bindings?.find(x=>x.stage===b.stage && x.athlete===b.athlete &&
        x.device===b.device && x.training===b.training && x.first===b.first);
      check(bound && !club.received?.some(c=>c.stage===b.stage && c.athlete===b.athlete && c.conflict),
        'Сначала сверь спорные серии.');
      const side=entry(club,people.find(p=>p.id===b.athlete)!);
      return {...club,bindings:club.bindings!.filter(x=>x!==bound),disconnects:(club.disconnects??0)+1,
        invitations:club.invitations?.filter(i=>i.from!==b.athlete && i.target!==b.athlete),
        votes:club.votes?.filter(v=>v.side!==side || b.stage!=='Q' && v.match!==b.stage),
        received:club.received?.filter(c=>c.stage!==b.stage || c.athlete!==b.athlete)};
    }
    case 'bind': {
      const b=action.binding;
      check(club.started && label(b.training) && label(b.device) && people.some(p=>p.id===b.athlete) &&
        integer(b.first,1,100000) && (b.stage==='Q' ? !club.seeds.length && (club.qualification??'cards')==='cards'
          : matches(club).some(m=>m.id===b.stage && !m.winner && m.players.includes(entry(club,people.find(p=>p.id===b.athlete)!)))),
        'Проверь комнату и участника.');
      check(!club.received?.some(c=>c.conflict && c.athlete===b.athlete && c.stage===b.stage),'Сначала сверь спорные серии.');
      check(!club.bindings?.some(x=>x.stage===b.stage && (x.athlete===b.athlete ||
        x.training===b.training && x.device===b.device)),'Участник уже связан.');
      return {...club,bindings:[...club.bindings??[],{...b}]};
    }
    case 'receive': {
      const b=action.binding;
      check(club.bindings?.some(x=>x.device===b.device && x.training===b.training && x.stage===b.stage &&
        x.athlete===b.athlete && x.first===b.first) && integer(action.revision,1,Number.MAX_SAFE_INTEGER),'Неизвестный источник.');
      const card={athlete:b.athlete,stage:b.stage,end:action.end,shots:action.shots};
      const same=(c:Card)=>c.athlete===b.athlete && c.stage===b.stage && c.end===action.end;
      const prior=club.received?.find(same);
      if(prior && prior.revision>=action.revision) {
        check(prior.revision!==action.revision || prior.shots.join()===action.shots.join(),'Разные результаты с одной версией.');
        return club;
      }
      const existing=club.cards.find(same);
      const locked=!legacy && (b.stage==='Q'?!!club.seeds.length:dependentStarted(club,b.stage) ||
        !!club.results?.some(r=>r.match===b.stage) || club.decisions.some(d=>d.match===b.stage));
      const source=legacy || existing || b.device==='target'?club:awaitConfirmations(club,b.stage);
      const next=locked?club:reduceClub(source,{type:'card',card,reason:'Из комнаты'},legacy);
      if(locked) check(existing && Array.isArray(action.shots) && action.shots.length===(b.stage==='Q'?rules.arrows:rules.duelArrows) &&
        action.shots.every(m=>marks.includes(m)),'Серия не соответствует закрытому этапу.');
      if(action.seriesId!==undefined) check(b.device==='target' && integer(action.seriesId,1,Number.MAX_SAFE_INTEGER) &&
        (!prior?.seriesId || prior.seriesId===action.seriesId),'Изменился порядок серий. Обнови привязку.');
      const conflict=!!existing && (existing.shots.length>0 && existing.shots.join()!==action.shots.join() ||
        existing.announced!==undefined && existing.announced!==points(club,people.find(p=>p.id===b.athlete)!,card.shots) ||
        existing.rawTotal!==undefined && existing.rawTotal!==card.shots.reduce((n,m)=>n+identity[m],0));
      return {...(conflict?club:next),received:[...(club.received??[]).filter(c=>!same(c)),
        {...structuredClone(card),revision:action.revision,conflict,...(locked && conflict && {locked:true as const}),
          ...(action.seriesId && {seriesId:action.seriesId})}]};
    }
    case 'resolve': {
      const row=club.received?.find(c=>c.conflict && c.athlete===action.athlete && c.stage===action.stage && c.end===action.end);
      check(row && label(action.reason) && typeof action.accept==='boolean','Проверь расхождение и основание.');
      check(!action.accept || !row.locked,'Сначала пересмотри зависимые результаты.');
      const {revision,conflict,locked,seriesId,...card}=row;
      const next=action.accept?applyClub(club,{type:'card',card,reason:action.reason}):club;
      return {...next,received:club.received!.map(c=>c===row?{...row,conflict:false}:c)};
    }
    case 'individualStart': {
      const problem=clubStartIssue(club,true);
      check(!problem,problem);
      return {...club, started:true,qualification:'cards',people:people.map(p=>({...p,team:'',captain:false}))};
    }
    case 'lineup': {
      check(rules.size>1 && !club.seeds.length && !club.aggregates?.length &&
        Array.isArray(action.groups) && action.groups.length===people.length,'Составы зафиксированы.');
      const next = {...club,people:people.map(p=>{
        const row = action.groups.find(g=>g.id===p.id);
        check(row && label(row.team) && typeof row.captain==='boolean','Проверь команду.');
        return {...p,team:row.team,captain:row.captain};
      })};
      check(entries(next).every(id=>members(next,id).length===rules.size &&
        members(next,id).filter(p=>p.captain).length<=1),'Проверь размеры команд и капитанов.');
      return club.invitations?.length?{...next,invitations:[]}:next;
    }
    case 'auto': {
      check(people.length && (action.part === 'shields' || (action.part === 'teams' && !club.started &&
        rules.size > 1 && people.length % rules.size === 0)), 'Проверь состав для расстановки.');
      return {...club,people:previewRoster(club,action.part)};
    }
    case 'qualification':
      check(club.started && entries(club).every(label) && !club.seeds.length && !club.cards.length && !club.aggregates?.length &&
        ['cards','aggregate','skip'].includes(action.mode),'Способ ввода уже зафиксирован.');
      return {...club,qualification:action.mode};
    case 'aggregate': {
      const prior = club.aggregates ?? [];
      check(club.started && !club.seeds.length && club.qualification === 'aggregate' &&
        entries(club).includes(action.entrant) && integer(action.total,0,Number.MAX_SAFE_INTEGER),
        'Нужна итоговая сумма участника или команды.');
      validateReason(action.reason,prior.some(a => a.entrant === action.entrant));
      return {...club,aggregates:[...prior.filter(a => a.entrant !== action.entrant),
        {entrant:action.entrant,total:action.total}]};
    }
    case 'result': {
      const m = matches(club).find(row => row.id === action.match);
      check(m && m.players.every(Boolean) && m.players.includes(action.winner) && action.confirmed === true &&
        !club.cards.some(c => c.stage === m.id) && !dependentStarted(club,m.id),'Матч недоступен для записи.');
      let needsReason = !!club.results?.some(r => r.match === m.id);
      if (action.source === 'winner') check(action.score === undefined,'Укажи только победителя.');
      else {
        const score = action.score;
        check(action.source === rules.scoring && Array.isArray(score) && score.length === 2 &&
          [...score].every(n => integer(n,0,Number.MAX_SAFE_INTEGER)), 'Проверь счёт и формат матча.');
        check(legacy || validClubScore(club,m,score),'Счёт невозможен по регламенту.');
        const [a,b] = score;
        if (a === b && rules.tie === 'decision') needsReason = true;
        else check(action.winner === (a === b ? club.seeds.find(id => m.players.includes(id)) : m.players[Number(b>a)]),
          'Победитель не соответствует счёту или посеву.');
      }
      validateReason(action.reason,needsReason);
      const {type,...result} = action;
      check(Object.keys(result).every(key => ['source','match','score','winner','confirmed','reason'].includes(key)),
        'Лишние данные в результате матча.');
      return {...club,results:[...(club.results ?? []).filter(r => r.match !== m.id),structuredClone(result)]};
    }
    case 'rules':
      check(!club.started && (!people.length || action.rules.size === rules.size),'Размер состава зафиксирован после регистрации, правила — после старта.');
      return {...club,rules:createClub(club.name,action.rules).rules};
    case 'remove':
      check(!club.started && people.some(p => p.id === action.athlete),'Нельзя удалить участника.');
      return {...club,people:people.filter(p => p.id !== action.athlete)};
    case 'assign':
      check(people.some(p => p.id === action.athlete) && [action.shield,action.face].every(s => s === '' || label(s)),
        'Проверь участника, щит и мишень.');
      return {...club,people:people.map(p => p.id === action.athlete ? {...p,shield:action.shield,face:action.face} : p)};
    case 'finish':
      check(!club.received?.some(c=>c.conflict),'Сначала сверь спорные серии.');
      check(club.seeds.length && (rules.format === 'qualification' || finalPlaces(club).length),'Сначала заверши все матчи.');
      return {...club,finished:true};
    case 'athlete': {
      const p = action.person;
      check((p.coefficient===undefined || integer(p.coefficient,1,1000)) && !club.started && label(p.id) && label(p.name) && (action.pendingTeam === undefined
        ? (rules.size === 1 ? p.team === '' : label(p.team)) : action.pendingTeam === true && rules.size > 1 && p.team === '') &&
        bows.includes(p.bow) && typeof p.captain === 'boolean' && [p.shield,p.face].every(s => s === '' || label(s)),
        'Проверь данные участника. После старта состав закрыт.');
      if (p.override !== undefined) validateMap(p.override);
      const roster = people.filter(other => other.id !== p.id);
      check(roster.length < 256, 'Слишком много участников.');
      return {...club,people:[...roster,structuredClone(p)]};
    }
    case 'start': {
      const problem=clubStartIssue(club);
      check(!problem,problem);
      return {...club,started:true};
    }
    case 'card': {
      const c = action.card, p = people.find(p => p.id === c.athlete), qual = c.stage === 'Q';
      check(club.started && p && integer(c.end,1,qual ? rules.ends : rules.duelEnds) &&
        Array.isArray(c.shots) && (c.announced===undefined && c.rawTotal===undefined ? c.shots.length === (qual ? rules.arrows : rules.duelArrows) :
          !c.shots.length && (c.rawTotal===undefined || integer(c.rawTotal,0,(qual?rules.arrows:rules.duelArrows)*10)) &&
          (c.announced===undefined || Number.isFinite(c.announced) && Number(c.announced.toFixed(2))===c.announced &&
            c.announced>=0 && c.announced<=(qual?rules.arrows:rules.duelArrows)*10*factor(club,p)/100)) &&
        [...c.shots].every(m => marks.includes(m)), 'Проверь номер серии, стрелы и участника.');
      if (qual) check((club.qualification ?? 'cards') === 'cards' && !club.seeds.length,'После посева квалификация закрыта.');
      else {
        const bracket = matches(club), match = bracket.find(m => m.id === c.stage);
        check(match && match.players.every(Boolean) && match.players.includes(entry(club,p)) &&
          c.end <= match.ends+1 && (!rules.earlyWin || !match.winner && !(club.awaiting?.includes(c.stage) &&
            rules.scoring==='sets' && Math.max(...match.sets)>rules.duelEnds) || c.end<=match.ends) && !club.decisions.some(d => d.match === match.id), 'Карточка дуэли закрыта.');
        check(!club.results?.some(r => r.match === match.id) && !dependentStarted(club,match.id),
          'Результат введён вручную или следующий матч уже начался.');
      }
      const previous = club.cards.find(card => card.athlete === c.athlete && card.stage === c.stage && card.end === c.end);
      if (previous) check(label(action.reason ?? ''),'Укажи причину исправления.');
      else check(action.reason === undefined || label(action.reason),'Проверь основание записи.');
      const next={...club,cards:[...club.cards.filter(card => card !== previous),structuredClone(c)]};
      const received=club.received?.find(r=>r.stage===c.stage && r.end===c.end && r.athlete===c.athlete);
      if(received) {
        const conflict=c.shots.length>0 && c.shots.join()!==received.shots.join() ||
          c.announced!==undefined && c.announced!==points(club,p,received.shots) ||
          c.rawTotal!==undefined && c.rawTotal!==received.shots.reduce((n,m)=>n+identity[m],0);
        next.received=club.received!.map(row=>row===received?{...row,conflict}:row);
      }
      if(!qual && rules.earlyWin) {
        const match=matches(next).find(m=>m.id===c.stage)!;
        check(!match.winner || !next.cards.some(r=>r.stage===c.stage && r.end>match.ends),'Есть серии после досрочной победы.');
      }
      return next;
    }
    case 'seed': {
      check(!club.received?.some(c=>c.stage==='Q' && c.conflict),'Сначала сверь серии квалификации.');
      check(entries(club).every(id => label(id) && members(club,id).length === rules.size),'Сначала собери команды.');
      const table = standings(club);
      const source = action.source === undefined ? 'scores' : action.source;
      const skipped = club.qualification === 'skip';
      check(club.started && !club.seeds.length && Array.isArray(action.order) &&
        action.order.length === table.length && new Set(action.order).size === table.length &&
        [...action.order].every(id => table.some(row => row.id === id)) &&
        (action.reason === undefined || action.reason === '' || label(action.reason)), 'Проверь состав посева.');
      check(skipped || table.every(r => r.complete),'Заполни все результаты.');
      if (source === 'scores') {
        check(!skipped && action.order.every((id,i) => table.find(r => r.id === id)?.total === table[i].total),
          'Посев должен соответствовать итоговым очкам.');
        if (table.some((r,i) => i>0 && r.total === table[i-1].total)) validateReason(action.reason,true);
      } else {
        check(source === 'manual' || (source === 'random' && rules.format === 'combined'),'Проверь способ посева.');
        if (!skipped) validateReason(action.reason,true);
      }
      return {...club,seeds:[...action.order],...(action.source !== undefined && {seedSource:source})};
    }
    case 'decide': {
      const match = matches(club).find(m => m.id === action.match);
      check(!club.received?.some(c=>c.stage===action.match && c.conflict) && match?.tied && match.ends > 0 && rules.tie === 'decision' && !dependentStarted(club,match.id) &&
        match.players.includes(action.winner) && label(action.reason) && match.winner !== action.winner,
        'Для решения ничьей нужны участник матча и основание.');
      return {...club,decisions:[...club.decisions.filter(d => d.match !== match.id),{match:match.id,winner:action.winner,reason:action.reason}]};
    }
    default: throw new Error('Неизвестная команда турнира.');
  }
}

