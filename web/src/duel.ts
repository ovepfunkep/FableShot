// V1 is local to the diary. Existing Arena logs retain their original scorer.
export const duelFormats = {
  sets: { label: 'По сетам · 5 × 3', ends: 5, arrows: 3, target: 6, tieArrows: 1 },
  total: { label: 'По сумме · 5 × 3', ends: 5, arrows: 3, target: 0, tieArrows: 1 },
  pairSets: { label: 'Пары · сеты · 4 × 4', ends: 4, arrows: 4, target: 5, tieArrows: 2 },
  pairTotal: { label: 'Пары · сумма · 4 × 4', ends: 4, arrows: 4, target: 0, tieArrows: 2 },
  teamSets: { label: 'Тройки · сеты · 4 × 6', ends: 4, arrows: 6, target: 5, tieArrows: 3 },
  teamTotal: { label: 'Тройки · сумма · 4 × 6', ends: 4, arrows: 6, target: 0, tieArrows: 3 },
} as const;
export type DuelFormat = keyof typeof duelFormats;
export type Outcome = 'win' | 'draw' | 'loss';
export type DuelEnd = { members?:string[]; rivals?:string[]; penalty?:number; theirPenalty?:number; us?: string; them?: string; outcome?: Outcome };
export type TieAttempt = { us?: string; them?: string; decision?: Outcome; reason?: string; ourMm?: number; theirMm?: number };
type DuelCard = { confirmed?:'win'|'loss'; version: 1; format: DuelFormat; ends: DuelEnd[]; attempts: TieAttempt[]; stopAfter?: number };
export type DuelRevision = DuelCard & { own:(number|null)[]; reported:string };
export type DiaryDuel = DuelCard & { revisions?: DuelRevision[] };
type Pair = [number, number];
export type DuelResult = {
  state: 'empty' | 'partial' | 'tie' | 'complete' | 'conflict';
  score: Pair; winner: 'win' | 'loss' | null; message: string;
};

const short = (s: unknown) => s === undefined || typeof s === 'string' && s.length <= 48;
const outcome = (s: unknown) => s === undefined || s === 'win' || s === 'draw' || s === 'loss';
const mm = (s: unknown) => s === undefined || typeof s === 'number' && Number.isFinite(s) && s >= 0;
export function validDuel(value: unknown): value is DiaryDuel {
  const history=(value as DiaryDuel)?.revisions;
  return validCard(value) && (history===undefined || Array.isArray(history) &&
    history.every(item=>validCard(item) && typeof item.reported==='string' && item.reported.length<=240 &&
      Array.isArray(item.own) && item.own.length<=5 && item.own.every((n:unknown)=>n===null||Number.isSafeInteger(n))));
}

function validCard(value: unknown) {
  const d = value as DiaryDuel;
  if (!d || d.version !== 1 || typeof d.format !== 'string' || !Object.hasOwn(duelFormats, d.format)) return false;
  const row = (e: DuelEnd) => !!e && typeof e === 'object' && !Array.isArray(e) && short(e.us) && short(e.them);
  const team=(data?:string[])=>data===undefined || Array.isArray(data) && data.length===duelFormats[d.format].tieArrows && data.every(short);
  const penalty=(n?:number)=>n===undefined || Number.isSafeInteger(n) && n>=0 && n<=60;
  return (d.stopAfter===undefined || Number.isSafeInteger(d.stopAfter) && d.stopAfter>0 && d.stopAfter<duelFormats[d.format].ends) &&
    (d.confirmed===undefined || d.confirmed==='win' || d.confirmed==='loss') && Array.isArray(d.ends) && d.ends.length <= duelFormats[d.format].ends &&
    d.ends.every(e => row(e) && outcome(e.outcome) && team(e.members) && team(e.rivals) && penalty(e.penalty) && penalty(e.theirPenalty)) &&
    Array.isArray(d.attempts) && d.attempts.length <= 100 && d.attempts.every(a => row(a) && outcome(a.decision) &&
      mm(a.ourMm) && mm(a.theirMm) && (a.reason === undefined || typeof a.reason === 'string' && a.reason.length <= 240));
}

// A single number denotes an announced sum, except in a one-arrow shoot-off.
export function duelMarks(raw:string|undefined,arrows:number) {
  const input=raw?.trim().toUpperCase();
  if(!input || arrows>1 && /^\d+$/.test(input))return [];
  const marks=input.split(/[\s,;]+/);
  if(marks.length>arrows || marks.some(mark=>!/^(?:[0-9]|10|X|Х|M|М)$/.test(mark)))return null;
  return marks.map(code=>({code,points:/[XХ]/.test(code)?10:/[MМ]/.test(code)?0:Number(code)}));
}

export function endValue(raw: string | undefined, arrows: number): number | null {
  const input = raw?.trim();
  if (!input) return null;
  if (/^\d+$/.test(input)) return Number(input) <= arrows * 10 ? Number(input) : NaN;
  const marks=duelMarks(input,arrows);
  if (!marks) return NaN;
  if (marks.length < arrows) return null;
  return marks.reduce((sum, mark) => sum + mark.points, 0);
}

const compare = (a: number, b: number): Outcome => a === b ? 'draw' : a > b ? 'win' : 'loss';
const award = (result: Outcome) => result === 'win' ? 2 : result === 'loss' ? 0 : 1;
const filled = (e?: DuelEnd) => !!(e?.us?.trim() || e?.them?.trim() || e?.outcome || e?.members?.some(Boolean) || e?.rivals?.some(Boolean) || e?.penalty || e?.theirPenalty);

// Explore only possible set scores, never infer missing sets from a reported final.
function possibleFinal(final: Pair | null, known: (Outcome | undefined)[], last: number, target: number, confirmed?:DiaryDuel['confirmed'], shootOff=false) {
  const limit = target - 1;
  if (final?.some(n => n > target + 1)) return false;
  let scores = new Set([0]);
  for (let i = 0; i < limit; i++) {
    const next = new Set<number>();
    const result = known[i];
    for (const score of scores) for (const delta of result ? [award(result)] : [0, 1, 2]) {
      const x = score + delta, y = 2 * (i + 1) - x;
      if (Math.max(x, y) >= target) {
        if (!shootOff && i >= last && (!confirmed || confirmed===compare(x,y)) && (!final || final[0] === x && final[1] === y)) return true;
      } else if (i === limit - 1 && x === y && (!final ||
        final[0]===x && final[1]===y || Math.min(...final) === x && Math.max(...final) === target)) return true;
      else next.add(x);
    }
    scores = next;
  }
  return false;
}

export function endSide(row:DuelEnd|undefined,side:'us'|'them',arrows:number,source?:number|null) {
  const members=side==='us'?row?.members:row?.rivals;
  const deduction=(side==='us'?row?.penalty:row?.theirPenalty)??0;
  let value=endValue(row?.[side],arrows);
  if(source!=null && value!=null && value!==source) return NaN;
  value=source??value;
  if(members?.some(s=>s.trim())) {
    const values=members.map(s=>endValue(s,arrows/members.length));
    if(values.some(Number.isNaN)) return NaN;
    const sum=values.reduce<number>((s,n)=>s+(n??0),0);
    if(value!=null && (sum>value || sum+values.filter(x=>x===null).length*arrows/members.length*10<value)) return NaN;
    if(!values.includes(null)) value=sum;
  }
  return value===null ? null : value-deduction;
}

export function duelTimeline(duel:DiaryDuel,own:readonly(number|null)[]=[]) {
  const {arrows,tieArrows,target,ends}=duelFormats[duel.format];
  const rows:{us:number|null;them:number|null;outcome?:Outcome;score:Pair;gap:boolean}[]=[];
  let gap=false;
  const score:Pair=[0,0];
  for(let i=0;i<ends;i++){
    const row=duel.ends[i];
    if(!duel.ends.slice(i).some(filled) && !(tieArrows===1 && own.slice(i).some(n=>n!=null)))break;
    const us=endSide(row,'us',arrows,tieArrows===1?own[i]:null);
    const them=endSide(row,'them',arrows);
    const outcome=us!=null && them!=null && Number.isFinite(us+them)?compare(us,them):target?row?.outcome:undefined;
    if(!outcome)gap=true;
    if(target && outcome){score[0]+=award(outcome);score[1]+=2-award(outcome);}
    if(!target){score[0]+=us??0;score[1]+=them??0;}
    rows.push({us,them,outcome,gap,score:[...score]});
    if(target && !gap && Math.max(...score)>=target)break;
  }
  return rows;
}

// Keep every linked series and the excluded rows. Acknowledgement is valid only
// while the recalculated deciding set still has the same index.
export function earlyFinish(duel:DiaryDuel,own:readonly(number|null)[],reported='') {
  const {target,ends,tieArrows}=duelFormats[duel.format];
  if(!target)return null;
  const timeline=duelTimeline(duel,own),last=timeline.at(-1),stopAfter=timeline.length;
  if(!last || last.gap || Math.max(...last.score)<target || stopAfter>=ends ||
    !duel.ends.slice(stopAfter).some(filled) && !(tieArrows===1 && own.slice(stopAfter,ends).some(n=>n!=null)))return null;
  const revised={...duel,stopAfter};
  const result=calculateDuel(revised,own,reported);
  return result.state==='complete'?{revised,result}:null;
}

export function keepDuelRevision(next:DiaryDuel,previous:DiaryDuel,own:readonly(number|null)[],reported:string):DiaryDuel {
  const {revisions=[],...card}=previous;
  return {...next,revisions:[...revisions,{...card,own:own.slice(0,5).map(n=>Number.isFinite(n)?n:null),reported}]};
}

export function calculateDuel(duel:DiaryDuel,own:readonly(number|null)[]=[],reported=''):DuelResult {
  const result=calculateEnds(duel,own,reported);
  if(!duel.confirmed || result.state==='conflict') return result;
  const final=reported.trim().match(/^(\d+)\s*[:–-]\s*(\d+)$/);
  if(result.winner && result.winner!==duel.confirmed || final && +final[1]!==+final[2] &&
      (+final[1]>+final[2])!==(duel.confirmed==='win')) return {...result,state:'conflict',winner:null,message:'Проверь подтверждённый исход'};
  if(!result.winner) return {...result,winner:duel.confirmed,message:duel.confirmed==='win'?'Победа по протоколу':'Поражение по протоколу'};
  return result;
}

function calculateEnds(duel: DiaryDuel, own: readonly (number | null)[] = [], reported = ''): DuelResult {
  const rules = duelFormats[duel.format];
  const { target, ends, arrows, tieArrows } = rules;
  const score: Pair = [0, 0];
  const conflict = (message: string): DuelResult => ({ state: 'conflict', score, winner: null, message });
  const known: (Outcome | undefined)[] = [];
  let last = -1, count = 0, decided = false;
  const missing: Pair = [0, 0];
  for (let i = 0; i < ends; i++) {
    const row = duel.ends[i];
    const source = tieArrows === 1 ? own[i] : null;
    if (source != null || filled(row)) {
      last = i;
    }
    const manual = endValue(row?.us, arrows);
    if (source != null && manual !== null && manual !== source) return conflict(`Серия ${i + 1} расходится с дневником`);
    const a = endSide(row,'us',arrows,source), b = endSide(row,'them',arrows);
    if ([a,b,manual].some(n => n !== null && (!Number.isInteger(n) || n < 0 || n > arrows * 10)))
      return conflict(`Проверь очки серии ${i + 1}`);
    const calculated = a !== null && b !== null ? compare(a,b) : undefined;
    if (row?.outcome && (!target || calculated && row.outcome !== calculated ||
        row.outcome === 'loss' && (a === arrows * 10 || b === 0) ||
        row.outcome === 'win' && (b === arrows * 10 || a === 0)))
      return conflict(`Проверь исход серии ${i + 1}`);
    const result = calculated ?? row?.outcome;
    known.push(result);
    if (target) {
      if (!result) continue;
      const points = award(result);
      score[0] += points;
      score[1] += 2 - points;
      count++;
      decided = count === i + 1 && Math.max(...score) >= target;
      if (decided) break;
    } else {
      if (a === null) missing[0]++; else score[0] += a;
      if (b === null) missing[1]++; else score[1] += b;
      if (calculated) count++;
    }
  }
  if (decided && duel.stopAfter!==last+1 && (duel.ends.slice(last + 1).some(filled) || tieArrows === 1 && own.slice(last + 1, ends).some(n => n != null)))
    return conflict('Есть серии после досрочной победы');
  const match = reported.trim().match(/^(\d+)\s*[:–-]\s*(\d+)$/);
  const final: Pair | null = match && [Number(match[1]), Number(match[2])];
  if (target && !possibleFinal(null, known, last, target, duel.confirmed, !!duel.attempts.length)) return conflict('Проверь порядок сетов и досрочную победу');
  if (final && (target ? !possibleFinal(final, known, last, target, duel.confirmed, !!duel.attempts.length) :
    final.some((n, i) => n < score[i] || n > score[i] + missing[i] * arrows * 10)))
    return conflict('Итог по протоколу расходится с сериями или форматом');
  if (!target) {
    const max = score.map((n,i)=>n+missing[i]*arrows*10);
    if (duel.confirmed==='loss' && score[0]>max[1] || duel.confirmed==='win' && score[1]>max[0])
      return conflict('Проверь подтверждённый исход');
    if (duel.attempts.length && (final && final[0]!==final[1] || score[0]>max[1] || score[1]>max[0]))
      return conflict('Перестрелка при неравном счёте');
  }
  if (!decided && count < ends) {
    const state = last < 0 ? 'empty' : 'partial';
    return { state, score, winner: null, message: state === 'empty' ? 'Нет данных' : 'Неполный счёт' };
  }
  const complete = (winner: 'win' | 'loss'): DuelResult =>
    ({ state: 'complete', score, winner, message: winner === 'win' ? 'Победа' : 'Поражение' });
  const main = compare(...score);
  if (main !== 'draw') return duel.attempts.length ? conflict('Перестрелка при неравном счёте') : complete(main);
  for (const [i, attempt] of duel.attempts.entries()) {
    const a = endValue(attempt.us, tieArrows), b = endValue(attempt.them, tieArrows);
    if (Number.isNaN(a) || Number.isNaN(b)) return conflict(`Проверь перестрелку ${i + 1}`);
    const result = a !== null && b !== null ? compare(a,b) : undefined;
    if (attempt.decision && !attempt.reason?.trim()) return conflict('Укажи основание решения судьи');
    const winner = attempt.decision ?? result;
    if (!winner) {
      if (i + 1 < duel.attempts.length) return conflict(`Уточни попытку ${i+1}`);
      break;
    }
    if (winner === 'draw') continue;
    if (i !== duel.attempts.length - 1) return conflict('Есть попытки после решающей');
    if (target) score[winner === 'win' ? 0 : 1]++;
    if (target && final && final.some((n,i) => n !== score[i])) return conflict('Итог расходится с перестрелкой');
    return { ...complete(winner), message: winner === 'win' ? 'Победа в перестрелке' : 'Поражение в перестрелке' };
  }
  return { state: 'tie', winner: null, score, message: 'Нужна перестрелка' };
}
