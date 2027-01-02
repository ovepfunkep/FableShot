import {isTournament, isTournamentList, type Tournament} from './tournaments.ts';
import type {DiaryEntry} from './persistence.ts';
import {summarize} from './target.ts';
import {linkedScores,stageView,stageParts,stageOutcome} from './tournament-stages.ts';

export function prepareTournament(text:string,events:readonly Tournament[],entries:readonly DiaryEntry[]) {
  if(text.length>512000) throw Error('Файл паспорта больше 500 КБ.');
  const input=JSON.parse(text);
  if(input?.format!=='fableshot-tournament-v1' || !isTournament(input.tournament) || !Array.isArray(input.sessions))
    throw Error('Неизвестный формат паспорта.');
  const item:Tournament=input.tournament;
  // A shared passport cannot authorize writing to a local organizer's scorecard.
  delete item.host;
  if(item.starts.length!==1 || item.attachments || item.starts[0].imported || !item.starts[0].stages?.length)
    throw Error('Нужен один старт с этапами без вложений.');
  const source=item.starts[0];
  const previous=events.find(t=>t.id===item.id);
  const old=previous?.starts.find(s=>s.id===source.id);
  if(previous && !old) throw Error('Не найден исходный старт. Проверь паспорт.');
  if(old?.stages?.length) throw Error('В старте уже есть этапы. Автоматическая замена отключена.');
  if(old?.editions?.length || old?.status==='absent' || old?.imported || old?.medal) throw Error('Проверь прежнюю отметку участия и протокол.');
  const warnings:string[]=[];
  if(new Set(input.sessions.map((s:{id:string})=>s?.id)).size!==input.sessions.length)
    throw Error('Повтор идентификатора тренировки.');
  const sessions=new Map(entries.filter(e=>!e.deletedAt).map(e=>[e.id,e]));
  const links=new Set(old?.sessionIds??[]);
  const stages=source.stages!.map(stage=>{
    if(stageOutcome(stage,[])?.state==='conflict') throw Error('Проверь результат дуэли.');
    if(!stage.entryId) return stage;
    const parts=stageParts(stage);
    for(const {entryId:id,seriesIds} of parts) {
      const rows=sessions.get(id)?.practice.rounds.flatMap(r=>r.series);
      const expected=input.sessions.find((e:{id:string})=>e?.id===id);
      if(!expected || !Array.isArray(expected.ends)) throw Error('Нет контрольных сумм серий.');
      if(new Set(expected.ends.map((r:{id:number})=>r?.id)).size!==expected.ends.length)
        throw Error('Повтор идентификатора серии.');
      for(const seriesId of seriesIds){
        const end=expected.ends.find((r:{id:number})=>r?.id===seriesId);
        if(!end || !Number.isSafeInteger(end.count) || end.count<1 || !Number.isSafeInteger(end.points) ||
          end.points<0 || end.points>10*end.count) throw Error('Проверь контрольные суммы.');
        if(rows) {
          const s=rows.find(s=>s.id===seriesId);
          if(!s || s.shots.length!==end.count || summarize(s.shots).points!==end.points)
            throw Error('Серия изменилась в дневнике. Сверь исходные попадания перед привязкой.');
        }
      }
    }
    if(parts.every(p=>sessions.has(p.entryId))) {
      const view=stageView(stage,sessions);
      if(stageOutcome(stage,linkedScores(view.stage,view.series))?.state==='conflict')
        throw Error('Стрелы расходятся с итогом матча.');
      parts.forEach(p=>links.add(p.entryId));
      return stage;
    }
    warnings.push((stage.title||stage.kind)+' · нет тренировки, только протокол');
    return {...stage,entryId:null,seriesIds:[],joined:undefined,additional:undefined,tripleSizes:undefined};
  });
  const start={...source,category:old?.category||source.category,bow:old?.bow??source.bow,participants:old?.participants??source.participants,
    status:old?.status==='participated'?'participated' as const:source.status,
    place:source.place??old?.place??null,result:source.result||old?.result||'',
    sessionIds:[...links],stages};
  if(old && (old.place!==start.place || old.result!==start.result))
    warnings.push('Итог · '+(old.result||'—')+' → '+(start.result||'—')+' · место '+(old.place??'—')+' → '+(start.place??'—'));
  if(previous && (previous.from!==item.from || previous.to!==item.to)) warnings.push('Обновятся даты турнира.');
  const value:Tournament=previous?{...previous,from:item.from,to:item.to,venue:previous.venue||item.venue,
    completed:item.completed||previous.completed,starts:previous.starts.map(s=>s===old?start:s)}:{...item,starts:[start]};
  if(!isTournamentList([...events.filter(t=>t!==previous),value],new Set(entries.map(e=>e.id))))
    throw Error('Проверь ссылки на тренировки и другие старты.');
  return {value,warnings,stages};
}
