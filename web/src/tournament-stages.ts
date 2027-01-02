import { summarize } from './target.ts';
import type { Series } from './practice.ts';
import type { DiaryEntry } from './persistence.ts';
import type { TournamentStart } from './tournaments.ts';
import { isLocalDate } from './import-source.ts';
import { calculateDuel, validDuel, type DuelResult, type DiaryDuel } from './duel.ts';

export const stageNames = { warmup: 'Пристрелка', qualification: 'Квалификация', duel: 'Дуэль' };
import {validRivals,type Rival} from './rivals.ts';
export const decisions = {
  win:'Победа по протоколу', loss:'Поражение по протоколу', bye:'Свободный проход', dns:'Неявка',
  dnf:'Снятие', dsq:'Дисквалификация', technical:'Технический исход', interrupted:'Матч прерван',
} as const;
export type StagePart={entryId:string;seriesIds:number[]};
export type TournamentStage = {
  additional?:StagePart[];
  tripleSizes?:number[];
  decision?:keyof typeof decisions;
  // First series of each explicitly combined pair, in seriesIds order.
  joined?:number[];
  teamMatch?:true;
  rivals?:Rival[];
  id: string; kind: keyof typeof stageNames; entryId: string | null; seriesIds: number[];
  opponent: string; result: string; place: number | null;
  date?: string; title?: string;
  time?:string; shift?:string; target?:string; position?:string;
  duel?: DiaryDuel;
  goldFinal?:true;
  opponentId?:string;
  opponentNote?:string;
};

export function validStages(start: Pick<TournamentStart,'sessionIds'|'stages'>): boolean {
  if (start.stages === undefined) return true;
  if (!Array.isArray(start.stages) || start.stages.length > 2000) return false;
  const ids = new Set<string>();
  const used = new Map<string, Set<number>>();
  for (const stage of start.stages) {
    if (!stage || typeof stage.id !== 'string' || !stage.id.trim() || stage.id.length > 512 || ids.has(stage.id) ||
      typeof stage.kind !== 'string' || !Object.hasOwn(stageNames, stage.kind) ||
      (stage.rivals!==undefined && (stage.kind!=='qualification' || !validRivals(stage.rivals))) ||
      (stage.opponentId!==undefined && (typeof stage.opponentId!=='string' || !stage.opponentId || stage.opponentId.length>512)) ||
      (stage.opponentNote!==undefined && (typeof stage.opponentNote!=='string' || stage.opponentNote.length>1000)) ||
      (stage.decision!==undefined && (stage.kind!=='duel' || typeof stage.decision!=='string' ||
        !Object.hasOwn(decisions,stage.decision) || stage.duel && ['win','loss'].includes(stage.decision))) ||
      (stage.teamMatch!==undefined && (stage.teamMatch!==true || stage.kind!=='duel')) ||
      (stage.goldFinal!==undefined && (stage.goldFinal!==true || stage.kind!=='duel')) ||
      (stage.duel !== undefined && (stage.kind !== 'duel' || !validDuel(stage.duel))) ||
      (stage.time!==undefined && (typeof stage.time!=='string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(stage.time))) ||
      [stage.shift,stage.target,stage.position].some(v=>v!==undefined && (typeof v!=='string' || v.length>48)) ||
      (stage.date !== undefined && !isLocalDate(stage.date)) ||
      (stage.title !== undefined && (typeof stage.title !== 'string' || stage.title.length > 160)) ||
      typeof stage.opponent !== 'string' || stage.opponent.length > 160 ||
      typeof stage.result !== 'string' || stage.result.length > 240 ||
      (stage.place !== null && (!Number.isSafeInteger(stage.place) || stage.place < 1)) ||
      !Array.isArray(stage.seriesIds)) return false;
    if(stage.joined!==undefined) {
      if(stage.kind!=='duel' || !Array.isArray(stage.joined) || new Set(stage.joined).size!==stage.joined.length) return false;
      const joins=new Set(stage.joined);
      if(stage.joined.some(id=>{
        const i=stage.seriesIds.indexOf(id);
        return i<0 || i+1>=stage.seriesIds.length || joins.has(stage.seriesIds[i+1]);
      })) return false;
    }
    ids.add(stage.id);
    if(stage.entryId!==null && (typeof stage.entryId!=='string' || !stage.entryId)) return false;
    if(stage.additional!==undefined && (!stage.entryId || !Array.isArray(stage.additional) ||
      stage.additional.length>start.sessionIds.length || stage.additional.some(p=>!p || typeof p.entryId!=='string' ||
      !Array.isArray(p.seriesIds) || !p.seriesIds.length))) return false;
    if(stage.tripleSizes!==undefined && (stage.kind!=='duel' || !stage.entryId || stage.joined?.length ||
      (stage.duel && !['sets','total'].includes(stage.duel.format)) || !Array.isArray(stage.tripleSizes) || stage.tripleSizes.length!==stageParts(stage).reduce((n,p)=>n+p.seriesIds.length,0) ||
      stage.tripleSizes.some(n=>!Number.isSafeInteger(n) || n<3 || n%3) || stage.tripleSizes.reduce((a,b)=>a+b,0)>15)) return false;
    if (stage.entryId === null) {
      if (stage.seriesIds.length) return false;
      continue;
    }
    const entries=new Set<string>();
    for(const part of stageParts(stage)) {
      if (!start.sessionIds.includes(part.entryId) || !part.seriesIds.length || entries.has(part.entryId)) return false;
      entries.add(part.entryId);
      const taken = used.get(part.entryId) ?? new Set<number>();
      for (const id of part.seriesIds) {
        if (!Number.isSafeInteger(id) || id < 1 || taken.has(id)) return false;
        taken.add(id);
      }
      used.set(part.entryId,taken);
    }
  }
  return true;
}

export function stageParts(stage:TournamentStage):StagePart[] {
  return stage.entryId?[{entryId:stage.entryId,seriesIds:stage.seriesIds},...stage.additional??[]]:[];
}

export function stagesForEntry(stages:readonly TournamentStage[],id:string|null|undefined) {
  return stages.flatMap(stage=>{
    if(!id)return [];
    if(stage.entryId===id)return [stage];
    const part=stage.additional?.find(p=>p.entryId===id);
    return part?[{...stage,...part,joined:undefined}]:[];
  });
}

// Series IDs are local to each practice. Negative keys exist only in this read-only view.
// Reserve a key even when an entry is missing so later sets never slide forward.
export function stageView(stage:TournamentStage,sessions:ReadonlyMap<string,DiaryEntry>) {
  const series:Series[]=[], ids:number[]=[];
  for(const [i,part] of stageParts(stage).entries()){
    const entry=sessions.get(part.entryId);
    const rows=new Map(entry && !entry.deletedAt?stageSeries(entry).map(s=>[s.id,s]):[]);
    for(const id of part.seriesIds){
      const key=i?-(ids.length+1):id;
      ids.push(key);
      const row=rows.get(id);
      if(row)series.push(i?{...row,id:key}:row);
    }
  }
  return {stage:stage.additional?.length?{...stage,seriesIds:ids,additional:undefined}:stage,series};
}

type EndTotal={count:number;points:number};

// Never close a gap after editing or deleting a linked series.
function mapEnds<T>(stage:TournamentStage, single:(i:number)=>T, combine:(i:number)=>T) {
  const values:T[]=[];
  const joined=new Set(stage.joined);
  for(let i=0;i<stage.seriesIds.length;i++) {
    if(joined.has(stage.seriesIds[i])) values.push(combine(i++));
    else values.push(single(i));
  }
  return values;
}

export function groupEndScores(stage:TournamentStage, totals:readonly (EndTotal|undefined)[]) {
  return mapEnds(stage,i=>totals[i]?.count===3?totals[i]!.points:null,i=>{
    const a=totals[i], b=totals[i+1];
    return a && b && a.count>0 && b.count>0 && a.count+b.count===3?a.points+b.points:NaN;
  });
}

// Preserve original codes (including X) for the report. An invalid split requires review.
export function linkedEnds(stage:TournamentStage,series:readonly Series[]) {
  const index=new Map(series.map(s=>[s.id,s.shots]));
  const shots=stage.seriesIds.map(id=>index.get(id));
  if(!stage.tripleSizes) return mapEnds(stage,i=>shots[i]??null,i=>{
    const a=shots[i], b=shots[i+1];
    return a?.length && b?.length && a.length+b.length===3?[...a,...b]:null;
  });
  const groups:(Series['shots']|null)[]=[];
  for(const [i,count] of stage.tripleSizes.entries()){
    const row=shots[i];
    if(row && row.length!==count)return null;
    for(let j=0;j<count;j+=3)groups.push(row?.slice(j,j+3)??null);
  }
  return groups;
}

export function linkedScores(stage:TournamentStage,series:readonly Series[]) {
  if(stage.tripleSizes) return linkedEnds(stage,series)?.map(shots=>shots?summarize(shots).points:null)??[NaN];
  const index=new Map(series.map(s=>[s.id,s]));
  return groupEndScores(stage,stage.seriesIds.map(id=>{
    const row=index.get(id);
    return row && {count:row.shots.length,points:summarize(row.shots).points};
  }));
}

export function stageOutcome(stage:TournamentStage, own:readonly (number|null)[]):DuelResult|null {
  if (own.some(Number.isNaN)) return {winner:null,state:'conflict',score:[0,0],message:stage.tripleSizes?'Состав серий изменился. Проверь деление по 3 стрелы.':'Проверь объединённые серии'};
  const d=stage.decision;
  if (!d) return stage.duel ? calculateDuel(stage.duel,own,stage.result) : null;
  const winner=d==='win'||d==='loss'?d:null;
  const final=stage.result.trim().match(/^(\d+)\s*[:–-]\s*(\d+)$/);
  if(winner && final && +final[1]!==+final[2] && (+final[1]>+final[2])!==(winner==='win'))
    return {winner:null,state:'conflict',score:[0,0],message:'Проверь подтверждённый исход'};
  return {winner,state:'empty',score:[0,0],message:decisions[d]};
}

export function withSessions(start: TournamentStart, sessionIds: string[]): TournamentStart {
  const next = { ...start, sessionIds };
  if (start.stages) next.stages = start.stages.map(stage =>
    stageParts(stage).some(p=>!sessionIds.includes(p.entryId)) ? {
      ...stage, entryId:null, seriesIds:[], additional:undefined, joined:undefined, tripleSizes:undefined
    } : stage);
  return next;
}

export function stageSeries(entry: DiaryEntry) {
  return entry.practice.rounds.flatMap(round => round.series).filter(series => series.shots.length);
}

// An unmarked session keeps the original whole-session link. A marked one uses stable IDs only.
export function tournamentPortion(entry: DiaryEntry, start: TournamentStart, part: 'scored' | 'linked' | 'rest') {
  const stages = stagesForEntry(start.stages??[],entry.id);
  const friendly = new Set(entry.practice.sparrings?.filter(m=>!m.competitive).flatMap(m=>m.seriesIds));
  if (!stages?.length && !friendly.size) return part === 'rest' ? null : entry;
  const selected = stages?.length
    ? new Set(stages.flatMap(stage => part === 'scored' && stage.kind === 'warmup' ? [] : stage.seriesIds))
    : new Set(stageSeries(entry).filter(s=>!friendly.has(s.id)).map(s=>s.id));
  const rounds = entry.practice.rounds.flatMap(round => {
    const series = round.series.filter(s => s.shots.length && selected.has(s.id) !== (part === 'rest'));
    return series.length ? [{ ...round, series }] : [];
  });
  return rounds.length ? { ...entry, practice: { ...entry.practice, rounds } } : null;
}

export function tournamentView(entries: readonly DiaryEntry[], links: ReadonlyMap<string, { start: TournamentStart }>,
  filter?: 'linked' | 'ordinary') {
  const ids = new Set(links.keys());
  if (!filter) return { entries, ids };
  const portion = filter === 'linked' ? 'linked' : 'rest';
  const visible = entries.flatMap(entry => {
    const link = links.get(entry.id);
    if (!link) return [entry];
    const slice = tournamentPortion(entry, link.start, portion);
    if (slice && portion === 'rest') ids.delete(entry.id);
    return slice ? [slice] : [];
  });
  return { entries: visible, ids };
}
