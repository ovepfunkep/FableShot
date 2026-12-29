import { matches, type Club, type Mark, type RoomBinding } from './arena-club.ts';
import { roomShotLabel } from './group-leaderboard.ts';
import type { DiaryEntry } from './persistence.ts';

// Number ends across rounds. Round IDs share the same sequence as series IDs.
export function targetInbox(club:Club,entries:readonly DiaryEntry[]) {
  if(club.finished)return [];
  return (club.bindings??[]).flatMap(b=>{
    if(b.device!=='target' || b.stage==='Q' && club.qualification && club.qualification!=='cards')return [];
    const practice=entries.find(e=>e.id===b.training && !e.deletedAt)?.practice;
    if(!practice)return [];
    const total=b.stage==='Q'?club.rules.ends:club.rules.duelEnds;
    const count=b.stage==='Q'?club.rules.arrows:club.rules.duelArrows;
    const series=practice.rounds.flatMap(r=>r.series);
    const mapped=club.received?.filter(c=>c.stage===b.stage && c.athlete===b.athlete && c.seriesId)??[];
    return series.flatMap((s,index)=>{
      const previousEnd=mapped.find(c=>c.seriesId===s.id)?.end;
      const end=previousEnd??index+2-b.first;
      if (!previousEnd && mapped.some(c=>c.end>=end)) return [];
      if(end<1 || end>total || s.shots.length!==count)return [];
      const shots=s.shots.map(s=>s.code==='X'?'X':s.points===0?'M':String(s.points)) as Mark[];
      const previous=club.received?.find(c=>c.stage===b.stage && c.athlete===b.athlete && c.end===end);
      if(previous?.shots.join()===shots.join())return [];
      if(b.stage!=='Q' && end>(matches(club).find(m=>m.id===b.stage)?.ends??0)+1)return [];
      return [{type:'receive' as const,binding:b,end,shots,seriesId:s.id,revision:(previous?.revision??0)+1}];
    });
  });
}
export function clubInbox(club:Club, entries:readonly Pick<DiaryEntry,'id'|'deletedAt'|'groupRoomHistory'>[]) {
  if(club.finished || !club.bindings?.length) return [];
  const sources=entries.filter(e=>!e.deletedAt && e.groupRoomHistory);
  const bracket=matches(club);
  function incoming(b:RoomBinding) {
    if(b.stage==='Q' && club.qualification && club.qualification!=='cards') return [];
    const h=sources.find(e=>e.id===b.training)?.groupRoomHistory;
    return (h?.series??[]).flatMap(s=>{
      const end=s.ordinal-b.first+1;
      if(s.entryId!==b.device || !s.result?.scores || end<1 ||
        end>(b.stage==='Q'?club.rules.ends:club.rules.duelEnds) ||
        s.result.scores.length!==(b.stage==='Q'?club.rules.arrows:club.rules.duelArrows)) return [];
      const revision=s.revision??1;
      if(club.received?.some(c=>c.stage===b.stage && c.athlete===b.athlete && c.end===end && c.revision>=revision)) return [];
      if(b.stage!=='Q' && end>(bracket.find(m=>m.id===b.stage)?.ends??0)+1) return [];
      return [{type:'receive' as const,binding:b,end,revision,shots:[...s.result.scores].map(roomShotLabel) as Mark[]}];
    });
  }
  return club.bindings.flatMap(incoming).sort((a,b)=>a.end-b.end);
}
