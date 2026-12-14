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
  size: number; format: 'combined' | 'qualification'; warmups: number; ends: number; arrows: number;
  seconds: number; duelEnds: number; duelArrows: number; duelSeconds: number;
  scoring: 'sets' | 'total'; tie: 'decision' | 'seed'; maps: Record<ArenaBow, Mapping>;
};
export const defaultRules: Rules = { size:2, format:'combined', warmups:2, ends:3, arrows:2, seconds:120,
  duelEnds:4, duelArrows:2, duelSeconds:120, scoring:'total', tie:'decision',
  maps:{ recurve:identity, barebow:identity, compound:identity } };
export type Athlete = { id:string; name:string; team:string; bow:ArenaBow; captain:boolean; shield:string; face:string; override?:Mapping };
export type Card = { stage:string; end:number; athlete:string; shots:Mark[] };
export type QualificationMode = 'cards' | 'aggregate' | 'skip';
export type SeedSource = 'scores' | 'manual' | 'random';
export type Result = { match:string; winner:string; reason?:string; confirmed:true } & (
  | { source:'winner'; score?:never }
  | { source:'total'|'sets'; score:[number,number] }
);
export type Action =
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
export type Club = { name:string; rules:Rules; people:Athlete[]; started:boolean; finished:boolean; cards:Card[]; seeds:string[];
  qualification?:QualificationMode; aggregates?:{entrant:string;total:number}[]; seedSource?:SeedSource; results?:Result[];
  decisions:{match:string;winner:string;reason:string}[] };
const integer = (n:number, min:number, max:number) => Number.isSafeInteger(n) && n >= min && n <= max;
const label = (s:string) => typeof s === 'string' && s === s.trim() && s.length > 0 && s.length <= 80;
function validateMap(map:Mapping) {
  check(map && Object.keys(map).length === marks.length && marks.every(m => Object.hasOwn(map,m) && integer(map[m],0,10)) && map.M === 0,
    'Таблица очков должна содержать все отметки. M всегда равен нулю.');
}
export function createClub(name:string, rules:Rules):Club {
  check(label(name) && integer(rules.size,1,3) && ['combined','qualification'].includes(rules.format) &&
    integer(rules.warmups,0,20) && [rules.ends,rules.duelEnds,rules.arrows,rules.duelArrows].every(n => integer(n,1,30)) &&
    [rules.seconds,rules.duelSeconds].every(n => integer(n,1,3600)) && ['total','sets'].includes(rules.scoring) &&
    ['seed','decision'].includes(rules.tie), 'Проверь название, формат и длительности.');
  bows.forEach(b => validateMap(rules.maps[b]));
  return {name,rules:structuredClone(rules),people:[],started:false,finished:false,cards:[],seeds:[],decisions:[]};
}
export function entry(club:Club,p:Athlete) { return club.rules.size === 1 ? p.id : p.team; }
export function entries(club:Club) { return [...new Set(club.people.map(p => entry(club,p)))]; }
export function members(club:Club,id:string) { return club.people.filter(p => entry(club,p) === id); }
export function points(club:Club, person:Athlete, shots:Mark[]) {
  const map = person.override ?? club.rules.maps[person.bow];
  return shots.reduce((sum,m) => sum + map[m],0);
}
export function standings(club:Club) {
  return entries(club).map(id => {
    if (club.qualification === 'aggregate' || club.qualification === 'skip') {
      const total = club.aggregates?.find(a => a.entrant === id)?.total ?? null;
      return {id,total,count:0,complete:total !== null};
    }
    const group = members(club,id);
    let total = 0, count = 0;
    for (const p of group) for (const c of club.cards) if (c.stage === 'Q' && c.athlete === p.id) {
      total += points(club,p,c.shots); count++;
    }
    return { id,total:count ? total : null,count, complete:count === group.length * club.rules.ends };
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
    for (let i=0;i<slots.length;i+=2) {
      const players = slots.slice(i,i+2), id = 'R'+slots.length+'-'+(i/2+1);
      const totals = [0,0], sets = [0,0];
      let ends = 0;
      if (players.every(Boolean)) {
        const cards = club.cards.filter(c => c.stage === id);
        for (let end=1;end<=club.rules.duelEnds;end++) {
          const series = cards.filter(c => c.end === end);
          if (series.length !== club.rules.size*2) break;
          const values = players.map(player => members(club,player!).reduce((sum,p) =>
            sum + points(club,p,series.find(c => c.athlete === p.id)!.shots),0));
          for (let side=0;side<2;side++) {
            totals[side] += values[side];
            sets[side] += 1 + Math.sign(values[side]-values[1-side]);
          }
          ends++;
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
      const complete = ends === club.rules.duelEnds;
      const tied = complete && score[0] === score[1];
      let winner = first && players.includes(null) ? players.find(Boolean) ?? null : null;
      if (complete && !tied) winner = players[Number(score[1] > score[0])];
      if (tied) winner = club.rules.tie === 'seed'
        ? club.seeds.find(seed => players.includes(seed))! : club.decisions.find(d => d.match === id)?.winner ?? null;
      result.push({id,players,totals:ends ? totals : [],sets:ends ? sets : [],ends,tied,winner}); next.push(winner);
    }
    slots = next; first = false;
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
  if (!champion) return [];
  const places = [{id:champion,place:1}];
  for (const match of bracket.slice().reverse()) {
    const loser = match.players.find(id => id && id !== match.winner);
    if (loser) places.push({id:loser,place:1+Number(match.id.slice(1).split('-')[0])/2});
  }
  return places;
}

export function dependentStarted(club:Club,id:string) {
  const [,field,index] = /^R(\d+)-(\d+)$/.exec(id)!;
  const next = 'R'+(Number(field)/2)+'-'+Math.ceil(Number(index)/2);
  return club.cards.some(c => c.stage === next) || !!club.results?.some(r => r.match === next);
}

function validateReason(reason:string|undefined,required:boolean) {
  check((!required && reason === undefined) || label(reason ?? ''),'Укажи основание решения или исправления.');
}

export function applyClub(club:Club, action:Action):Club {
  const {rules,people} = club;
  check(!club.finished,'Итоги уже зафиксированы.');
  switch (action.type) {
    case 'auto': {
      check(people.length && (action.part === 'shields' || (action.part === 'teams' && !club.started &&
        rules.size > 1 && people.length % rules.size === 0)), 'Проверь состав для расстановки.');
      return {...club,people:previewRoster(club,action.part)};
    }
    case 'qualification':
      check(club.started && !club.seeds.length && !club.cards.length && !club.aggregates?.length &&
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
      check(club.seeds.length && (rules.format === 'qualification' || matches(club).at(-1)?.winner),'Сначала заверши все матчи.');
      return {...club,finished:true};
    case 'athlete': {
      const p = action.person;
      check(!club.started && label(p.id) && label(p.name) && (action.pendingTeam === undefined
        ? (rules.size === 1 ? p.team === '' : label(p.team)) : action.pendingTeam === true && rules.size > 1 && p.team === '') &&
        bows.includes(p.bow) && typeof p.captain === 'boolean' && [p.shield,p.face].every(s => s === '' || label(s)),
        'Проверь данные участника. После старта состав закрыт.');
      if (p.override !== undefined) validateMap(p.override);
      const roster = people.filter(other => other.id !== p.id);
      check(roster.length < 256, 'Слишком много участников.');
      return {...club,people:[...roster,structuredClone(p)]};
    }
    case 'start': {
      const field = entries(club);
      check(!club.started && field.length >= (rules.format === 'combined' ? 2 : 1) && field.every(id => {
        const team = members(club,id);
        return label(id) && team.length === rules.size && team.filter(p => p.captain).length <= 1;
      }), 'Проверь число участников в каждой команде и назначь не более одного капитана.');
      return {...club,started:true};
    }
    case 'card': {
      const c = action.card, p = people.find(p => p.id === c.athlete), qual = c.stage === 'Q';
      check(club.started && p && integer(c.end,1,qual ? rules.ends : rules.duelEnds) &&
        Array.isArray(c.shots) && c.shots.length === (qual ? rules.arrows : rules.duelArrows) &&
        [...c.shots].every(m => marks.includes(m)), 'Проверь номер серии, стрелы и участника.');
      if (qual) check((club.qualification ?? 'cards') === 'cards' && !club.seeds.length,'После посева квалификация закрыта.');
      else {
        const bracket = matches(club), match = bracket.find(m => m.id === c.stage);
        check(match && match.players.every(Boolean) && match.players.includes(entry(club,p)) &&
          c.end <= match.ends+1 && !club.decisions.some(d => d.match === match.id), 'Карточка дуэли закрыта.');
        check(!club.results?.some(r => r.match === match.id) && !dependentStarted(club,match.id),
          'Результат введён вручную или следующий матч уже начался.');
      }
      const previous = club.cards.find(card => card.athlete === c.athlete && card.stage === c.stage && card.end === c.end);
      if (previous) check(label(action.reason ?? ''),'Укажи причину исправления.');
      else check(action.reason === undefined || label(action.reason),'Проверь основание записи.');
      return {...club,cards:[...club.cards.filter(card => card !== previous),structuredClone(c)]};
    }
    case 'seed': {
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
      check(match?.tied && match.ends > 0 && rules.tie === 'decision' && !dependentStarted(club,match.id) &&
        match.players.includes(action.winner) && label(action.reason) && match.winner !== action.winner,
        'Для решения ничьей нужны участник матча и основание.');
      return {...club,decisions:[...club.decisions.filter(d => d.match !== match.id),{match:match.id,winner:action.winner,reason:action.reason}]};
    }
    default: throw new Error('Неизвестная команда турнира.');
  }
}

