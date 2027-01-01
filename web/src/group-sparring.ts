import { calculateDuel, type DiaryDuel } from './duel.ts';
import { roomShotLabel, type RoomHistory, type RoomSeries } from './group-leaderboard.ts';
import type { TournamentStage } from './tournament-stages.ts';

// Round-trip the mode through the existing room metadata, including QR joins.
export const sparRoomName = 'Спарринг · Каждый с каждым';
export function groupMatches(history: RoomHistory | undefined, me: string, all = false) {
  const people = new Map<string,string>();
  const series = new Map<string,Map<number,RoomSeries>>();
  const add = (id:string,name?:string) => {
    if (!people.has(id)) people.set(id,id===me?'Вы':name || 'Участник '+id.slice(0,5));
  };
  add(me);
  for (const p of history?.participants ?? []) add(p.entryId,p.displayName);
  for (const row of history?.series ?? []) {
    add(row.entryId,row.displayName);
    const ends = series.get(row.entryId) ?? new Map<number,RoomSeries>();
    if ((ends.get(row.ordinal)?.revision ?? -1) <= (row.revision ?? 0)) ends.set(row.ordinal,row);
    series.set(row.entryId,ends);
  }
  function value(id:string,n:number) {
    const row=series.get(id)?.get(n)?.result;
    if (!row || row.arrows !== (n<=5?3:1)) return;
    return row.scores ? Array.from(row.scores,roomShotLabel).join(' ') : String(row.points);
  }
  const ids = [...people.keys()];
  const rows = [];
  for (let i=0;i<(all?ids.length:1);i++) for(let j=i+1;j<ids.length;j++){
    const a=ids[i], b=ids[j];
    const duel:DiaryDuel={version:1,format:'sets',ends:Array.from({length:5},()=>({})),attempts:[]};
    let result=calculateDuel(duel);
    // Keep an ordinal gap pending. Never count a later end before a possible early win.
    for(let n=1;n<=105 && !result.winner;n++){
      const us=value(a,n), them=value(b,n);
      if(us===undefined || them===undefined) break;
      if(n<=5) duel.ends[n-1]={us,them};
      else duel.attempts.push({us,them});
      result=calculateDuel(duel);
    }
    const stage:TournamentStage={id:'group-'+b,kind:'duel',opponent:people.get(b)!,entryId:null,seriesIds:[],place:null,result:'',duel};
    rows.push({stage,result,who:people.get(a)!,a,b});
  }
  return rows;
}
