import type { Tournament } from './tournaments.ts';

export type Rival = { id:string; name:string; points:number; arrows:number; conditions:string; source:string };
export function validRivals(list:Rival[]) {
  return Array.isArray(list) && list.length<=200 && list.every(r=>r &&
    [r.name,r.conditions,r.id,r.source].every(v=>typeof v==='string' && v.trim() && v.length<=160) &&
    Number.isSafeInteger(r.arrows) && r.arrows>0 && r.arrows<=1000 &&
    Number.isSafeInteger(r.points) && r.points>=0 && r.points<=r.arrows*10) &&
    new Set(list.map(r=>r.id)).size===list.length;
}

export function comparisons(tournaments:readonly Tournament[]) {
  return tournaments.flatMap(t=>t.starts.flatMap(s=>s.status!=='participated'?[]:(s.stages??[]).flatMap(stage=>
    (stage.rivals??[]).map(r=>{
      const own=/^\d+$/.test(stage.result.trim()) && +stage.result<=10*r.arrows?Number(stage.result):null;
      return {...r,own,gap:own===null?null:own-r.points,title:t.title,date:stage.date??t.from,
        key:JSON.stringify([t.id,s.id,stage.id]),group:JSON.stringify([r.arrows,r.conditions.trim().toLowerCase(),s.bow])};
    })))).sort((a,b)=>a.date.localeCompare(b.date));
}
export function trends(rows:ReturnType<typeof comparisons>) {
  const groups=new Map<string,typeof rows>();
  for(const row of rows) if(row.gap!==null) {
    const key=JSON.stringify([row.id,row.group]);
    const group=groups.get(key)??[];
    group.push(row);groups.set(key,group);
  }
  return [...groups.values()].map(group=>({first:group[0],rows:group,n:group.length,
    delta:group.length>1 && group.at(-1)!.date!==group[0].date ? group.at(-1)!.gap!-group[0].gap!:null}));
}
