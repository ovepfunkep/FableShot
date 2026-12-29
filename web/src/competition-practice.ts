import type { Practice, Series } from './practice.ts';
import { sameScoringProfile, summarize } from './target.ts';
import type { TournamentStage } from './tournament-stages.ts';
import { linkedScores, stageOutcome, stagesForEntry, validStages } from './tournament-stages.ts';
import { duelFormats } from './duel.ts';

export type Goal = { points: number; volume: number; exercise?: string; rank?: string; revision?: string };
export type Sparring = TournamentStage & { active: boolean; competitive?:boolean; remote?:{device:string;first:number;offer?:string} };

export function validCompetitionPractice(p: Partial<Practice>) {
  const g = p.goal;
  if (g !== undefined && (!g || !Number.isSafeInteger(g.volume) || g.volume < 1 || g.volume > 1000 ||
    !Number.isSafeInteger(g.points) || g.points < 1 || g.points > g.volume * 10 ||
    ![g.exercise,g.rank,g.revision].every(s => s === undefined || typeof s === 'string' && s.length <= 160))) return false;
  const list = p.sparrings;
  return list === undefined || Array.isArray(list) && list.every((s,i) => s && s.kind === 'duel' && !s.additional && !s.tripleSizes && (s.entryId === 'local' || !s.active && s.entryId===null) &&
    (s.competitive===undefined || typeof s.competitive==='boolean') &&
    (s.remote===undefined || s.remote && typeof s.remote.device==='string' && s.remote.device.length<=256 &&
      (s.remote.offer===undefined || typeof s.remote.offer==='string' && /^[a-z0-9-]{36}$/.test(s.remote.offer)) &&
      Number.isSafeInteger(s.remote.first) && s.remote.first>0) && typeof s.active === 'boolean' && (!s.active || i === list.length-1)) &&
    validStages({ stages: list, sessionIds: ['local'] });
}

export function hasMatchData(match:Sparring,p:Practice) {
  const d=match.duel;
  return !!(match.result.trim() || match.decision || d?.confirmed || d?.attempts.length ||
    d?.ends.some(e=>e.us?.trim() || e.them?.trim() || e.outcome || e.members?.some(Boolean) ||
      e.rivals?.some(Boolean) || e.penalty || e.theirPenalty) ||
    p.rounds.some(r=>r.series.some(s=>match.seriesIds.includes(s.id) && s.shots.length)));
}

export function endSparring(match:Sparring,p:Practice):Sparring {
  // The empty input row is reused by advanceSeries. Never reserve it in a closed match.
  const tail=p.rounds.at(-1)?.series.at(-1);
  const seriesIds=(tail && !tail.shots.length && match.seriesIds.at(-1)===tail.id ||
    p.savedAt && !p.rounds.some(r=>r.series.some(s=>s.id===match.seriesIds.at(-1)))) ? match.seriesIds.slice(0,-1):match.seriesIds;
  return {...match,active:false,seriesIds,entryId:seriesIds.length?'local':null};
}

export function linkNextEnd(previous: Practice, next: Practice): Practice {
  const match = previous.sparrings?.at(-1);
  const id = next.rounds.at(-1)?.series.at(-1)?.id;
  if (!match?.active || !id || match.seriesIds.includes(id) || next === previous) return next;
  const limit = match.duel ? duelFormats[match.duel.format].ends : 5;
  const source=previous.rounds.flatMap(r=>r.series);
  const own=linkedScores(match,source);
  const result=stageOutcome(match,own);
  const patch = own.length >= limit || result?.winner || match.decision ? endSparring(match,previous) : { seriesIds: [...match.seriesIds, id] };
  return { ...next, sparrings: [...previous.sparrings!.slice(0,-1), { ...match, ...patch }] };
}

export function qualification(p: Practice, stages: TournamentStage[] = []) {
  const volume = p.goal?.volume ?? (p.roundRule.unit === 'arrows' && p.roundRule.limit === 30 ? 60 : 0);
  if (!volume) return null;
  const skip = new Set([...stages,...p.sparrings ?? []].flatMap(s => s.kind === 'qualification' ? [] : s.seriesIds));
  const marked = new Set(stages.filter(s=>s.kind==='qualification').flatMap(s=>s.seriesIds));
  let slots = 0, n = 0, points = 0, gap = false, ready = false, compatible = true;
  let first: Series | undefined;
  const series = p.rounds.flatMap(r => r.series);
  for (const s of series) {
    if (skip.has(s.id) || marked.size && !marked.has(s.id) || slots >= volume) continue;
    if (!s.shots.length && s === series.at(-1) && series.length > 1) continue;
    first ??= s;
    const a = first.conditions, b = s.conditions;
    if (a.distanceMeters !== b.distanceMeters || a.targetDiameterMm !== b.targetDiameterMm ||
      a.equipment?.bow.category !== b.equipment?.bow.category || !sameScoringProfile(a.targetProfileId,b.targetProfileId)) compatible = false;
    const shots = s.shots.slice(0,volume-slots);
    points += summarize(shots).points;
    n += shots.length;
    // initialTargetCount is a hint from past practices, not a required end size.
    const expected = Math.min(volume-slots,s.plannedCount ?? 3);
    if (shots.length >= expected) ready = true;
    const incomplete = shots.length < expected && (s !== series.at(-1) || !!p.savedAt);
    if (incomplete) gap = true;
    slots += incomplete ? expected : shots.length;
  }
  const left = volume-slots, needed = (p.goal?.points ?? 0)-points;
  return { volume, n, points, left, needed, compatible, gap, conditions: first?.conditions,
    forecast: ready && n && left && compatible && !gap ? Math.round(points*volume/n) : null,
    pace: needed > 0 && needed <= left*10 && compatible && !gap ? Math.ceil(100*needed/left)/100 : null };
}

import type { Diary } from './persistence.ts';

// Transfer ownership only once, in the same diary write as the end of the match.
export function promoteMatches(diary:Diary,entryId:string,practice:Practice) {
  if(practice.savedAt && practice.sparrings?.some(m=>m.active)) practice={...practice,
    sparrings:practice.sparrings.filter(m=>!m.active || hasMatchData(m,practice))
      .map(m=>m.active?endSparring(m,practice):m)};
  const closed=practice.sparrings?.filter(m=>m.competitive && !m.active) ?? [];
  const event=diary.tournaments?.find(t=>t.starts.some(s=>s.sessionIds.includes(entryId)));
  const start=event?.starts.find(s=>s.sessionIds.includes(entryId));
  if(!event || !start || !closed.length && start.status!=='planned') return {diary,practice};
  const series=practice.rounds.flatMap(r=>r.series);
  const friendly=new Set(practice.sparrings?.filter(m=>!m.competitive).flatMap(m=>m.seriesIds));
  const started=start.status==='planned' && (series.some(s=>s.shots.length && !friendly.has(s.id)) ||
    closed.some(m=>m.result.trim() || m.duel?.confirmed || m.decision==='win' || m.decision==='loss'));
  const moved=new Set<string>();
  const stages=[...start.stages??[]];
  for(const m of closed) {
    if(stages.some(s=>s.id===m.id) || stagesForEntry(stages,entryId).some(s=>s.seriesIds.some(id=>m.seriesIds.includes(id)))) continue;
    const {active,competitive,remote,...stage}=m;
    const hasShots=series.some(s=>s.shots.length && stage.seriesIds.includes(s.id));
    // The first explicit range switches a whole-session link to a list of ranges.
    // Keep the preceding qualification, without taking ownership of other sparrings.
    const q=hasShots && !stagesForEntry(stages,entryId).length && qualification(practice);
    if(q) {
      const first=series.findIndex(s=>stage.seriesIds.includes(s.id));
      const reserved=new Set(practice.sparrings?.flatMap(match=>match.seriesIds));
      const ids:number[]=[];
      let remaining=q.volume;
      for(const row of series.slice(0,first)) {
        if(!row.shots.length || reserved.has(row.id)) continue;
        if(row.shots.length>remaining) break;
        ids.push(row.id);
        remaining-=row.shots.length;
      }
      if(ids.length) stages.push({id:crypto.randomUUID(),kind:'qualification',entryId,seriesIds:ids,
        opponent:'',result:'',place:null});
    }
    stages.push({...stage,entryId:hasShots?entryId:null,seriesIds:hasShots?stage.seriesIds:[]});
    moved.add(stage.id);
  }
  if(!started && !moved.size) return {diary,practice};
  const updated={...start,...(started && {status:'participated' as const}),...(moved.size && {stages})};
  const tournaments=diary.tournaments!.map(t=>t!==event?t:{...t,starts:t.starts.map(s=>s===start?updated:s)});
  return {diary:{...diary,tournaments},practice:moved.size?
    {...practice,sparrings:practice.sparrings!.filter(m=>!moved.has(m.id))}:practice};
}
