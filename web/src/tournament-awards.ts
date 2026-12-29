import type { AchievementDefinition } from './achievement-catalog.ts';
export const trophies = {
  start:'Добровольно пришёл нервничать',win:'Счёт открыт',tie:'Кардиолог одобрил бы другой вид спорта',
  comeback:'Дал человеку помечтать',final:'Не зря помыл голову',medal:'Новый герой на пьедестале',
  gold:'Укуси. Это важно',record:'А дома хуже получалось',host:'Сам себе организовал проблемы'
};
export type Trophy = keyof typeof trophies;
const ids:Record<Trophy,string>={start:'CUP01',win:'CUP02',tie:'CUP03',comeback:'CUP04',final:'CUP05',
  medal:'CUP06',gold:'CUP07',record:'CUP08',host:'CUP09'};
export const cupId=(key:Trophy)=>ids[key];
const conditions:Record<Trophy,string>={
  start:'Завершить выступление с подтверждённым личным результатом.',
  win:'Выиграть личную дуэль на турнире.',
  tie:'Победить в личной перестрелке.',
  comeback:'Выиграть личную дуэль после 0:4 по сетам.',
  final:'Сыграть в личном матче за золото.',
  medal:'Получить медаль в итоговом зачёте турнира.',
  gold:'Получить золото в итоговом зачёте турнира.',
  record:'Улучшить прежний личный максимум полного упражнения в квалификации турнира.',
  host:'Провести турнир с результатами участников.'
};
export const tournamentAwards:AchievementDefinition[]=(Object.keys(trophies) as Trophy[]).map(key=>({
  id:cupId(key),title:trophies[key],description:conditions[key],plainCondition:conditions[key],flavor:'Турниры',
  family:key==='gold' || key==='medal'?'cup.podium':'cup.'+key,
  rarity:key==='gold' || key==='comeback'?'Epic':key==='start'?'Common':'Rare',
  target:1,categorySpecific:false,performanceFormat:false,priority:key==='gold'?2:1
}));
