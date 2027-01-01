import type { competitionHistory } from './competition-history.ts';
import { duelFormats } from './duel.ts';
import type { DiaryEntry } from './persistence.ts';
import { stageParts } from './tournament-stages.ts';

export type Meeting = ReturnType<typeof competitionHistory>['matches'][number];
export const personal = (m:Meeting) => !m.stage.teamMatch && (!m.stage.duel || duelFormats[m.stage.duel.format].tieArrows===1);
export const sign = (n:number) => n>0?'+'+n:String(n);

export function rivalry(rows:readonly Meeting[]) {
  // A passport's stage order or the sparring log resolves equal dates only within that start.
  const ordered=[...rows].sort((a,b)=>a.date.localeCompare(b.date));
  const wins=ordered.filter(m=>m.winner==='win').length;
  const losses=ordered.filter(m=>m.winner==='loss').length;
  const unknown=ordered.length-wins-losses;
  const ambiguous=ordered.some((m,i)=>{
    const prior=ordered[i-1];
    if(!prior || prior.date!==m.date)return false;
    const [event,start]=JSON.parse(m.key);
    const [before,other]=JSON.parse(prior.key);
    return event!==before || start!==other;
  });
  const steps:number[]=[];
  if(!unknown && !ambiguous && ordered.length>=4) {
    steps.push(0);
    for(const m of ordered)steps.push(steps.at(-1)!+(m.winner==='win'?1:-1));
  }
  return {ordered,steps,wins,losses,unknown};
}

export function selectedShots(matches:readonly Meeting[],entries:readonly DiaryEntry[]) {
  const sources=new Map<string,Set<number>>();
  for(const match of matches){
    const parts=stageParts(match.stage);
    if(!parts.length && match.entry)parts.push({entryId:match.entry.id,seriesIds:match.stage.seriesIds});
    for(const part of parts){
      const ids=sources.get(part.entryId)??new Set<number>();
      part.seriesIds.forEach(id=>ids.add(id));
      sources.set(part.entryId,ids);
    }
  }
  return entries.flatMap(e=>{
    const ids=sources.get(e.id);
    return !ids || e.deletedAt ? [] : e.practice.rounds.flatMap(r=>r.series.flatMap(s=>ids.has(s.id)?s.shots:[]));
  });
}
