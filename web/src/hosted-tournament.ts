import { localArenas, type LocalArena } from './arena-local.ts';
import { readClub, sendClub, type LocalClub } from './arena-club-local.ts';
import { matches, entry, finalPlaces, personalTable, standings, type Mark } from './arena-club.ts';
import { fieldSize, isBronze, roundName } from './arena-dispatch.ts';
import { bracket, qualification } from './arena.ts';
import { sameConditions, type Arrow } from './arena-scoring.ts';
import { seriesAt } from './arena-organizer.ts';
import { emptyTournamentStart, type Tournament } from './tournaments.ts';
import { type TournamentStage, stagesForEntry, stageSeries } from './tournament-stages.ts';
import type { DiaryEntry } from './persistence.ts';
import { localToday } from './progress-timeline.ts';

export type SavedEvent = LocalClub | LocalArena;
export const eventKey=(event:SavedEvent)=>'log' in event?'club:'+event.log.id:'standard:'+event.state.config.arenaId;
export const eventName=(event:SavedEvent)=>'log' in event?event.state.name:event.name;
export const athletes=(event:SavedEvent)=>'log' in event?event.state.people:event.state.participants.filter(p=>!p.exit);
export const eventFinished=(event:SavedEvent)=>'log' in event?event.state.finished:event.state.phase==='finalized';
const localDay=new Intl.DateTimeFormat('sv-SE');
export function eventDate(item:SavedEvent) {
  if ('log' in item) return item.log.date ?? '';
  const created=new Date(item.created);
  return item.date ?? (Number.isFinite(created.getTime()) ? localDay.format(created) : '');
}

export function attachPersonal(event:SavedEvent,athlete:string,existing?:Tournament,startId?:string):Tournament {
  const person=athletes(event).find(p=>p.id===athlete);
  if(!person)throw Error('Выбери себя в составе.');
  const fresh={...emptyTournamentStart(),status:'planned' as const,bow:'bow' in person?person.bow:
    'log' in event?null:event.state.config.bow};
  const item=existing??{id:crypto.randomUUID(),title:eventName(event).slice(0,160),from:eventDate(event)||localToday(),
    to:null,venue:'',note:'',protocol:'',starts:[fresh]};
  const start=item.starts.find(s=>s.id===(startId??fresh.id));
  if(!start || start.status==='absent' || existing?.host)throw Error('Выбери свободный старт.');
  return withHostResult({...item,host:{key:eventKey(event),athlete,start:start.id}},event);
}

function ownDuels(event:SavedEvent,id:string) {
  const stages:TournamentStage[]=[];
  function record(key:string,players:readonly (string|null)[],winner:string|null,score:readonly number[],
    own:string,label:(other:string)=>string,team=false) {
    const side=players.indexOf(own);
    if(side<0 || !winner || !players[1-side])return;
    stages.push({id:'host:'+key,kind:'duel',entryId:null,seriesIds:[],place:null,
      title:isBronze(key)?'Матч за бронзу':roundName(fieldSize(key)),
      opponent:label(players[1-side]!).slice(0,160),decision:winner===own?'win':'loss',
      result:score.length===2?score[side]+':'+score[1-side]:'',...(team&&{teamMatch:true})});
  }
  if('log' in event) {
    const club=event.state,person=club.people.find(p=>p.id===id);
    if(!person)return stages;
    const team=club.rules.size>1;
    for(const m of matches(club)) {
      const explicit=club.results?.find(r=>r.match===m.id);
      record(m.id,m.players,m.winner,explicit?.score??(club.rules.scoring==='sets'?m.sets:m.totals),
        entry(club,person),other=>team?other:club.people.find(p=>p.id===other)?.name??'',team);
    }
  } else if(event.state.seeds.length) {
    const state=event.state;
    for(const m of bracket(state).matches) {
      const score=m.record?.score;
      record(m.id,m.players,m.winner,m.record?.walkover?[]:score?.setPoints??score?.totals??[],
        id,other=>state.participants.find(p=>p.id===other)?.name??'');
    }
  }
  return stages;
}

// Copy only the official result. Scores entered by hand and imported protocols retain precedence.
export function withHostResult(item:Tournament,event:SavedEvent):Tournament {
  const link=item.host;
  if(!link || link.key!==eventKey(event) || item.completed)return item;
  const start=item.starts.find(s=>s.id===link.start);
  if(!start || start.imported || start.status==='absent')return item;
  const id=link.athlete;
  let points:number|null=null, place:number|undefined;
  if('log' in event) {
    const club=event.state, row=personalTable(club).find(r=>r.p.id===id);
    if(!row)return item;
    if(row.count===club.rules.ends)points=row.total;
    if(club.rules.size===1) {
      if(club.qualification==='aggregate')points=standings(club).find(r=>r.id===id)?.total??null;
      if(club.finished)place=finalPlaces(club).find(r=>r.id===id)?.place;
    }
  } else {
    const row=qualification(event.state).find(r=>r.id===id);
    if(row?.status==='confirmed')points=row.total;
    place=event.state.result?.places.find(r=>r.id===id)?.place;
  }
  const host={...link}, next={...start};
  if(!start.result || start.result===link.autoResult) {
    next.result=points===null?'':'Квалификация '+points;
    if(next.result)host.autoResult=next.result;
    else delete host.autoResult;
  }
  if((start.place===null || start.place===link.autoPlace) && (!place || !start.participants || place<=start.participants)) {
    next.place=place??null;
    if(place)host.autoPlace=place;
    else delete host.autoPlace;
  }
  // Stop replacing the projection as soon as the athlete edits it or adds a personal duel.
  const duels=start.stages?.filter(s=>s.kind==='duel')??[];
  const previous=JSON.stringify(duels);
  if(!item.book && previous===(link.autoDuels??'[]')) {
    const matches=ownDuels(event,id);
    const snapshot=JSON.stringify(matches);
    if(snapshot!==previous) {
      next.stages=[...(start.stages??[]).filter(s=>s.kind!=='duel'),...matches];
      host.autoDuels=snapshot;
    }
  }
  if(next.place || next.result || next.stages?.some(s=>s.kind==='duel' && s.decision))next.status='participated';
  return next.stages===start.stages && next.place===start.place && next.result===start.result && next.status===start.status?item:
    {...item,host,starts:item.starts.map(s=>s===start?next:s)};
}

export function currentEvent(key:string,storage:Storage=localStorage) {
  if(key.startsWith('club:'))return readClub(key.slice(5),storage);
  if(key.startsWith('standard:'))return localArenas(storage).read(key.slice(9));
  throw Error('Неизвестный формат турнира.');
}

export function hostedPlan(item?:Tournament,startId?:string) {
  if(!item?.host || item.host.start!==startId)return;
  try {
    const event=currentEvent(item.host.key);
    if('log' in event)return {limit:event.state.rules.ends*event.state.rules.arrows};
    const round=event.state.config.rounds[0];
    if(round) {
      const {distanceMeters,targetDiameterMm,targetProfileId}=round;
      return {limit:round.series*round.arrowsPerSeries,conditions:{distanceMeters,targetDiameterMm,targetProfileId}};
    }
  } catch { /* The personal diary also works without the organizer archive. */ }
}

export function personalEnds(item:Tournament,entries:readonly DiaryEntry[]) {
  const start=item.starts.find(s=>s.id===item.host?.start);
  if(!start || start.status==='absent')return [];
  return start.sessionIds.flatMap(id=>{
    const entry=entries.find(e=>e.id===id);
    if(!entry || entry.deletedAt)return [];
    const stages=stagesForEntry(start.stages??[],id);
    const allowed=new Set(stages.filter(s=>s.kind==='qualification').flatMap(s=>s.seriesIds));
    const duels=new Set(entry.practice.sparrings?.flatMap(s=>s.seriesIds));
    return stageSeries(entry).filter(s=>stages.length?allowed.has(s.id):!duels.has(s.id));
  });
}

// Never overwrite a card entered by an official or shift a conflicting end into a free slot.
export async function publishEnds(event:SavedEvent,item:Tournament,entries:readonly DiaryEntry[],storage:Storage=localStorage) {
  const link=item.host;
  if(!link || eventKey(event)!==link.key || item.completed || eventFinished(event))return '';
  const athlete=link.athlete;
  if(!athletes(event).some(p=>p.id===athlete))return 'Выбери себя заново в составе турнира.';
  const start=item.starts.find(s=>s.id===link.start);
  if(start?.sessionIds.some(id=>!entries.some(e=>e.id===id && !e.deletedAt)))return 'Проверь удалённые тренировки перед обновлением зачёта.';
  const ends=personalEnds(item,entries);
  if(!ends.length)return '';
  let conflict='';
  for(const [index,end] of ends.entries()) {
    const arrows=end.shots.map(s=>s.code==='X'?'X':s.points===0?'M':s.points) as Arrow[];
    const n=index+1;
    const message='Серия '+n+' отличается от зачёта. Проверь обе записи.';
    if('log' in event) {
      const club=event.state;
      if(!club.started || club.seeds.length || (club.qualification??'cards')!=='cards' || n>club.rules.ends)break;
      const card=club.cards.find(c=>c.stage==='Q' && c.end===n && c.athlete===athlete);
      if(card) { if(card.shots.join()!==arrows.join())conflict=message; continue; }
      if(arrows.length!==club.rules.arrows)return 'Серия '+n+' · нужно стрел — '+club.rules.arrows;
      event=await sendClub(event,{type:'card',card:{stage:'Q',athlete,end:n,shots:arrows.map(String) as Mark[]}},storage);
    } else {
      const state=event.state;
      if(state.phase!=='qualification')break;
      let pos=n;
      let round=0;
      const rounds=state.config.rounds;
      while(round<rounds.length && pos>rounds[round].series)pos-=rounds[round++].series;
      if(round===rounds.length)break;
      const plan=state.config.rounds[round];
      if(!sameConditions(plan,end.conditions))return 'Серия '+n+' · проверь дистанцию и мишень.';
      const series=seriesAt(state,athlete,round+1,pos);
      if(series.revision>1) { if(series.arrows.join()!==arrows.join())conflict=message; continue; }
      if(arrows.length!==plan.arrowsPerSeries)return 'Серия '+n+' · нужно стрел — '+plan.arrowsPerSeries;
      if(state.participants.find(p=>p.id===athlete)?.confirmedAtVersion)return message;
      event=await localArenas(storage).send(event,{type:'series',item:{...series,arrows}});
    }
  }
  return conflict;
}
