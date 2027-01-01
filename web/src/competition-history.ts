import { groupMatches } from './group-sparring.ts';
import {entryCalendarDate} from './diary-history.ts';
import type { DiaryEntry } from './persistence.ts';
import { duelFormats, duelTimeline, endSide } from './duel.ts';
import { personalBestExerciseCandidates } from './exercise-rank.ts';
import type { RankCategory } from './sport-ranks.ts';
import type { Tournament } from './tournaments.ts';
import { stageParts, stagesForEntry, stageView, linkedScores, stageOutcome, tournamentPortion, type TournamentStage } from './tournament-stages.ts';

import { cupId, type Trophy } from './tournament-awards.ts';
export { trophies } from './tournament-awards.ts';
// Stage IDs are local to a start. A passport imported from another event can reuse them.
export const matchKey=(event:string|null,start:string,stage:string)=>JSON.stringify([event,start,stage]);

export function competitionHistory(tournaments:readonly Tournament[],entries:readonly DiaryEntry[],category:RankCategory|null,excluded:string[]=[]) {
  const awards=new Map<Trophy,string>();
  type Basis=Omit<import('./achievement-ledger.ts').CupEvidence,'revision'>;
  const evidence=new Map<Trophy,Basis>();
  function award(id:Trophy,title:string,basis:Basis) {
    if((evidence.get(id)?.date??'9999-99-99')<=basis.date) return;
    awards.set(id,title);evidence.set(id,basis);
  }
  const sessions=new Map(entries.filter(e=>!e.deletedAt).map(e=>[e.id,e]));
  const matches:{key:string;stage:TournamentStage;view?:ReturnType<typeof stageView>;source:string;entry?:DiaryEntry;
    date:string;winner:'win'|'loss'|null;result:ReturnType<typeof stageOutcome>}[]=[];
  const qualifiers=new Map<string,Tournament>();
  const nonQualification=new Map<string,Set<number>>();
  for (const t of tournaments) for(const start of t.starts) for(const stage of start.stages??[]) {
    if(stage.kind==='qualification' || !stage.entryId) continue;
    for(const part of stageParts(stage)) {
      const ids=nonQualification.get(part.entryId)??new Set<number>();
      for(const id of part.seriesIds) ids.add(id);
      nonQualification.set(part.entryId,ids);
    }
  }
  function match(key:string,stage:TournamentStage,entry:DiaryEntry|undefined,source:string,date:string,eligible:boolean) {
    const duel=stage.duel;
    const series=entry?.practice.rounds.flatMap(r=>r.series)??[];
    const view=stage.additional?.length?stageView(stage,sessions):undefined;
    const own=linkedScores(view?.stage??stage,view?.series??series);
    const result=stageOutcome(stage,own);
    matches.push({key,stage,entry,view,source,date,result,winner:result?.winner??null});
    if(!eligible || stage.teamMatch || duel && duelFormats[duel.format].tieArrows!==1 ||
      result?.state==='conflict' || stage.decision && !result?.winner) return;
    const [event,start]=JSON.parse(key);
    const basis={event,start,stage:stage.id,date,result:JSON.stringify([result?.winner,result?.score,stage.result,own,duel?.attempts.length]).slice(0,1024)};
    if(stage.goldFinal) award('final',source,basis);
    if(!result?.winner) return;
    award('start',source,basis);
    if(result.winner!=='win') return;
    award('win',source,basis);
    if(!duel) return;
    if(result.state==='complete' && duel.attempts.length) award('tie',source,basis);
    if(result.state==='complete' && duel.format==='sets' && [0,1].every(i=>{
      const row=duel.ends[i];
      const a=endSide(row,'us',3,own[i]), b=endSide(row,'them',3);
      return row?.outcome==='loss' || a!==null && b!==null && a<b;
    })) award('comeback',source,basis);
  }
  for(const t of [...tournaments].sort((a,b)=>a.from.localeCompare(b.from))) {
    const eligible=!!t.completed && !excluded.includes(t.id);
    for(const s of t.starts) {
      if(s.status!=='participated') continue;
      const basis={event:t.id,start:s.id,date:t.from,result:JSON.stringify([s.result,s.place,s.medal,s.stages?.find(r=>r.kind==='qualification')?.result]).slice(0,1024)};
      const source=t.title+' · '+t.from;
      const recorded=(value:string)=>!!value.trim() && !/^(?:DNS|BYE|неявка|не стартовал)$/i.test(value.trim());
      const scored=s.sessionIds.some(id=>{
        const entry=sessions.get(id);
        return entry?.practice.savedAt && tournamentPortion(entry,s,'scored')?.practice.rounds.some(r=>r.series.some(row=>row.shots.length));
      });
      if(eligible && (recorded(s.result) || s.place || s.stages?.some(r=>r.kind==='qualification' && recorded(r.result)) || scored))
        award('start',source,basis);
      if(eligible && s.medal && !awards.has('medal')) award('medal',source,basis);
      if(eligible && s.medal==='gold' && !awards.has('gold')) award('gold',source,basis);
      for(const stage of s.stages??[]) {
        if(stage.kind==='duel') match(matchKey(t.id,s.id,stage.id),stage,sessions.get(stage.entryId??''),source,stage.date??(stage.entryId && sessions.get(stage.entryId)?entryCalendarDate(sessions.get(stage.entryId)!):null)??t.from,eligible);
        if(eligible && stage.kind==='qualification') for(const part of stageParts(stage)) qualifiers.set(part.entryId,t);
      }
    }
  }
  const best=new Map<string,number>();
  for(const entry of [...sessions.values()].sort((a,b)=>a.startedAt.localeCompare(b.startedAt))) {
    if(entry.groupSparId) for(const {stage} of groupMatches(entry.groupRoomHistory,entry.groupSparId))
      match(matchKey(null,entry.id,stage.id),stage,entry,'Групповой спарринг',entryCalendarDate(entry)??entry.startedAt.slice(0,10),false);
    for(const stage of entry.practice.sparrings??[]) match(matchKey(null,entry.id,stage.id),stage,entry,'Спарринг',entryCalendarDate(entry)??entry.startedAt.slice(0,10),false);
    if(!entry.practice.savedAt || !category) continue;
    const tournament=qualifiers.get(entry.id);
    const ids=new Set(stagesForEntry(tournament?.starts.flatMap(s=>s.stages??[])??[],entry.id).filter(s=>s.kind==='qualification').flatMap(s=>s.seriesIds));
    const excludedIds=new Set([...(nonQualification.get(entry.id)??[]),...entry.practice.sparrings?.flatMap(m=>m.seriesIds)??[]]);
    const practice={...entry.practice,rounds:entry.practice.rounds.flatMap(r=>{
      const series=r.series.filter(s=>!excludedIds.has(s.id) && (!tournament || ids.has(s.id)));
      return series.length?[{...r,series}]:[];
    })};
    if(!practice.rounds.length) continue;
    for(const rank of personalBestExerciseCandidates(practice,category)) {
      const {exercise,points}=rank.evaluation;
      const previous=best.get(exercise.id);
      if(previous!==undefined && points>previous && tournament && !awards.has('record')) {
        const s=tournament.starts.find(s=>s.sessionIds.includes(entry.id))!;
        award('record',tournament.title,{event:tournament.id,start:s.id,date:tournament.from,
          stage:stagesForEntry(s.stages??[],entry.id).find(r=>r.kind==='qualification')?.id,result:exercise.id+' · '+points});
      }
      best.set(exercise.id,Math.max(previous??0,points));
    }
  }
  return {awards,evidence,matches:matches.sort((a,b)=>b.date.localeCompare(a.date))};
}

export function duelBalance(rows:ReturnType<typeof competitionHistory>['matches']) {
  let wins=0,losses=0,draws=0,technical=0,ties=0,tieWins=0,conflicts=0;
  for(const {stage,entry,view} of rows) {
    if(stage.decision && stage.decision!=='win' && stage.decision!=='loss') {technical++;continue;}
    const d=stage.duel;
    const series=entry?.practice.rounds.flatMap(r=>r.series)??[];
    const own=linkedScores(view?.stage??stage,view?.series??series);
    const result=stageOutcome(stage,own);
    if(result?.state==='conflict') {conflicts++;continue;}
    if(!d) continue;
    if(d.attempts.length && result?.state==='complete') {
      ties++;
      if(result.winner==='win')tieWins++;
    }
    const rules=duelFormats[d.format];
    if(!rules.target)continue;
    for(const {outcome} of duelTimeline(d,own)) {
      if(outcome==='win') wins++;
      if(outcome==='loss') losses++;
      if(outcome==='draw') draws++;
    }
  }
  return {wins,losses,draws,technical,ties,tieWins,conflicts};
}

import { earnAchievements } from './achievement-ledger.ts';
import type { Diary } from './persistence.ts';
import type {AchievementGrant,CupEvidence,CupChange} from './achievement-ledger.ts';

function changesOf(grant:AchievementGrant):CupChange[] {
  return grant.competitionChanges??(grant.competitionEvidence?[{at:grant.earnedAt,source:grant.competitionSource??'',
    evidence:grant.competitionEvidence,valid:grant.valid!==false}]:[]);
}

export type HostResult={event:string;name:string;version:number;finished:boolean};
export type OnHosted=(result:HostResult)=>Promise<boolean>;
export function grantHost(diary:Diary,now:string,host?:HostResult):Diary {
  const prior=diary.achievementLedger??{epoch:crypto.randomUUID(),grants:[]};
  const id=cupId('host');
  if(host && prior.excludedCompetitions?.includes(host.event))return diary;
  const {ledger}=earnAchievements(prior,host && !host.finished?[]:[{id,scope:'global',progress:1}],now);
  if(!host)return ledger===prior?diary:{...diary,achievementLedger:ledger};
  const grant=ledger.grants.find(g=>g.id===id);
  if(!grant)return diary;
  const history=changesOf(grant);
  const events=new Map(history.map(c=>[c.evidence.event,c]));
  const before=events.get(host.event);
  if(!before && !host.finished || before && Number(before.evidence.result)>=host.version)return diary;
  const evidence:CupEvidence={event:host.event,start:'organizer',date:now.slice(0,10),result:String(host.version),
    revision:(history.at(-1)?.evidence.revision??0)+1};
  const change={source:host.name.slice(0,200),at:now,valid:host.finished,evidence};
  events.set(host.event,change);
  const current=[...events.values()].find(c=>c.valid);
  const next={...grant,valid:!!current,competitionSource:(current??change).source,competitionEvidence:(current??change).evidence,
    competitionChanges:[...history,change]};
  return {...diary,achievementLedger:{...ledger,grants:ledger.grants.map(g=>g===grant?next:g)}};
}
export function reconcileTournamentAwards(diary:Diary,category:RankCategory|null,now:string):Diary {
  const prior=diary.achievementLedger??{epoch:crypto.randomUUID(),grants:[]};
  const {awards,evidence}=competitionHistory(diary.tournaments??[],diary.entries,category,prior.excludedCompetitions);
  const facts=new Map([...evidence].map(([key,basis])=>[cupId(key),basis]));
  const ids=new Map([...awards].map(([key,title])=>[cupId(key),title]));
  const {ledger}=earnAchievements(prior,[...ids.keys()].map(id=>({id,scope:'global',progress:1})),now);
  let changed=ledger!==prior;
  const grants=ledger.grants.map(g=>{
    if(!g.id.startsWith('CUP') || g.id===cupId('host')) return g;
    const valid=ids.has(g.id);
    const competitionSource=ids.get(g.id)??g.competitionSource;
    const fact=facts.get(g.id), old=g.competitionEvidence;
    const updated=fact && (!old || old.event!==fact.event || old.start!==fact.start || old.stage!==fact.stage ||
      old.date!==fact.date || old.result!==fact.result);
    const competitionEvidence=updated?{...fact,revision:(old?.revision??0)+1}:old;
    if((g.valid!==false)===valid && competitionSource===g.competitionSource && !updated) return g;
    changed=true;
    const changes=changesOf(g);
    return {...g,valid,competitionSource,competitionEvidence,...(competitionEvidence && {
      competitionChanges:[...changes,{at:now,evidence:competitionEvidence,source:competitionSource??'',valid}]
    })};
  });
  return changed?{...diary,achievementLedger:{...ledger,grants}}:diary;
}
