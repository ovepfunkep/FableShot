import { useState } from 'react';
import { useConfirmation } from './BottomSheet.tsx';
import type { DiaryEntry } from './persistence.ts';
import { summarize } from './target.ts';
import { stageNames, stageSeries, stageParts, stageView, type TournamentStage } from './tournament-stages.ts';
import { Icon } from './TrainingChrome.tsx';
import { formatAverage } from './preferences.ts';
import { DuelHistory, DuelSheet, DuelScoreLine, stageScore } from './DuelSheet.tsx';
import { useTrainingPreferences } from './TrainingPreferences.tsx';

type Session = { entry: DiaryEntry; label: string };
const title = (stage: TournamentStage) => [stage.title?.trim() || stageNames[stage.kind],
  stage.kind === 'duel' && stage.opponent.trim()].filter(Boolean).join(' · ');

export function StageEditor({ stages, sessions, onChange }: {
  stages: TournamentStage[]; sessions: Session[]; onChange: (stages: TournamentStage[]) => void;
}) {
  const {ask,confirmation}=useConfirmation();
  const entries = sessions.map(({ entry, label }) => ({ id: entry.id, label, series: stageSeries(entry),
    matches:entry.practice.sparrings?.flatMap(m=>m.seriesIds)??[] }));
  const occupied = (id: string, except?: string) => new Set([
    ...entries.find(e=>e.id===id)?.matches??[],
    ...stages.flatMap(stage=>stage.id===except?[]:stageParts(stage).find(p=>p.entryId===id)?.seriesIds??[])
  ]);
  const free = entries.map(entry => {
    const taken = occupied(entry.id);
    return { ...entry, available: entry.series.filter(s => !taken.has(s.id)) };
  });
  function add(kind: TournamentStage['kind']) {
    const entry = free.find(item => item.available.length);
    onChange([...stages, { id: crypto.randomUUID(), kind, opponent: '', result: '', place: null,
      entryId: entry?.id ?? null, seriesIds: entry ? [entry.available[0].id] : [] }]);
  }
  return <section className="ts-editor">
    {confirmation}
    {stages.map((stage, i) => {
      const update = (patch: Partial<TournamentStage>) =>
        onChange(stages.map(item => item === stage ? { ...stage, ...(patch.seriesIds && {joined:undefined,additional:patch.entryId!==undefined?undefined:stage.additional}), ...((patch.seriesIds || patch.additional) && {tripleSizes:undefined}), ...patch } : item));
      const entry = entries.find(item => item.id === stage.entryId);
      const series = entry?.series ?? [];
      const used = occupied(stage.entryId ?? '', stage.id);
      const ids = new Set(stage.seriesIds);
      const picked = series.filter(s => ids.has(s.id));
      const from = series.indexOf(picked[0]), to = series.indexOf(picked[picked.length - 1]);
      const setRange = (a: number, b: number) => update({ seriesIds: series.slice(a, b + 1).map(s => s.id) });
      const stop = series.findIndex((s, index) => index > from && used.has(s.id));
      const view=stageView(stage,new Map(sessions.map(s=>[s.entry.id,s.entry])));
      const shots = view.series.flatMap(s => s.shots);
      const sizes=view.series.map(s=>s.shots.length);
      const extra=stage.additional??[];
      return <section className="ts-block" key={stage.id} data-testid="stage-editor">
        <div className="ts-head"><strong>{i + 1}. {stageNames[stage.kind]}</strong>
          <button type="button" className="icon-button" aria-label={`Убрать этап ${i + 1}`}
            onClick={() => ask({title:'Убрать этап '+(i+1)+'?',detail:'Стрелы останутся в тренировке.',action:'Убрать',
              accept:()=>onChange(stages.filter(item=>item!==stage))})}><Icon name="delete" /></button>
        </div>
        {!!entries.length && <label>Тренировка
          <select value={entry?.id ?? ''} onChange={e => {
            const next = free.find(item => item.id === e.target.value);
            const change=()=>update(next ? { entryId: next.id, seriesIds: [next.available[0].id] } : { entryId: null, seriesIds: [] });
            if(extra.length || stage.tripleSizes || stage.joined?.length)
              ask({title:'Сменить привязку этапа?',detail:'Выбор серий и их разбиение сбросятся. Стрелы останутся в дневнике.',action:'Сменить',accept:change});
            else change();
          }}>
            <option value="">Без привязки</option>
            {free.filter(item=>!extra.some(p=>p.entryId===item.id)).map(item => <option key={item.id} value={item.id} disabled={!item.available.length && item.id !== entry?.id}>{item.label}</option>)}
          </select>
        </label>}
        {entry && <div className="tournament-fields">
          <label>С серии<select value={from} onChange={e => {
            const a = Number(e.target.value);
            const blocked = series.slice(a, to + 1).some(s => used.has(s.id));
            setRange(a, blocked ? a : Math.max(a, to));
          }}>
            {from < 0 && <option value={-1} disabled>Нет серии</option>}
            {series.map((s, n) => <option value={n} key={s.id} disabled={used.has(s.id)}>{n + 1}</option>)}
          </select></label>
          <label>По серию<select value={to} disabled={from < 0} onChange={e => setRange(from, Number(e.target.value))}>
            {series.map((s, n) => <option value={n} key={s.id} disabled={n < from || (stop >= 0 && n >= stop)}>{n + 1}</option>)}
          </select></label>
        </div>}
        {entry && entries.length>1 && <details>
          <summary>Другие тренировки этапа · {extra.length}</summary>
          {entries.filter(e=>e.id!==entry.id).map(e=>{
            const part=extra.find(p=>p.entryId===e.id);
            const used=occupied(e.id,stage.id);
            return <details key={e.id}>
              <summary>{e.label} · {part?.seriesIds.length??0} сер.</summary>
              {e.series.map((s,n)=><label key={s.id}><input type="checkbox" disabled={used.has(s.id)}
                checked={!!part?.seriesIds.includes(s.id)} onChange={event=>{
                  const ids=new Set(part?.seriesIds);
                  if(event.target.checked)ids.add(s.id);else ids.delete(s.id);
                  const next={entryId:e.id,seriesIds:e.series.filter(row=>ids.has(row.id)).map(row=>row.id)};
                  update({additional:part?extra.flatMap(p=>p!==part?[p]:ids.size?[next]:[]):[...extra,next]});
                }}/>Серия {n+1} · {s.shots.length} стр. · {summarize(s.shots).points} очк.</label>)}
            </details>;
          })}
        </details>}
        {entry && <small>{view.series.length} сер. · {shots.length} стр. · {summarize(shots).points} очк.</small>}
        {stage.kind==='duel' && (stage.tripleSizes || !stage.joined?.length && shots.length<=15 && sizes.some(n=>n>3) &&
          sizes.every(n=>n>=3 && n%3===0) && sizes.length===view.stage.seriesIds.length &&
          (!stage.duel || ['sets','total'].includes(stage.duel.format))) &&
          <label><input type="checkbox" checked={!!stage.tripleSizes}
            onChange={e=>update({tripleSizes:e.target.checked?sizes:undefined})}/>Разделить по 3 стрелы в порядке ввода</label>}
        {stage.kind==='duel' && !stage.tripleSizes && stage.seriesIds.map((id,n)=>{
          const a=series.findIndex(s=>s.id===id), b=series.findIndex(s=>s.id===stage.seriesIds[n+1]);
          const joined=stage.joined??[], checked=joined.includes(id);
          if(!checked && (a<0 || b!==a+1 || series[a].shots.length+series[b].shots.length!==3 ||
            joined.includes(stage.seriesIds[n-1]) || joined.includes(stage.seriesIds[n+1]) ||
            stage.duel && !['sets','total'].includes(stage.duel.format))) return null;
          return <label key={id}><input type="checkbox" checked={checked} onChange={e=>update({
            joined:e.target.checked?[...joined,id]:joined.filter(i=>i!==id)
          })}/>{a<0 || b<0?'Разъединить недоступные серии':`Серии ${a+1} и ${b+1} в один сет · ${series[a].shots.length} + ${series[b].shots.length}`}</label>;
        })}
        {view.series.length !== view.stage.seriesIds.length && <small role="alert">Часть серий недоступна. Проверь привязку.</small>}
        {stage.kind === 'duel' && <label>Соперник<input maxLength={160} value={stage.opponent} onChange={e => update({ opponent: e.target.value })} /></label>}
        {stage.kind !== 'warmup' && <div className="tournament-fields">
          <label>Результат<input value={stage.result} maxLength={240} placeholder="По протоколу"
            onChange={e => update({ result: e.target.value })} /></label>
          <label>Место этапа<input type="number" inputMode="numeric" min={1} value={stage.place ?? ''}
            onChange={e => update({ place: e.target.value ? e.target.valueAsNumber : null })} /></label>
        </div>}
        {stage.kind==='duel' && <label><input type="checkbox" checked={!!stage.goldFinal} onChange={e=>update({goldFinal:e.target.checked?true:undefined})}/>Матч за золото по сетке</label>}
        {stage.kind === 'duel' && <DuelSheet stage={view.stage} series={view.series} update={update} />}
        <details><summary>{stage.title || stage.date ? [stage.title, stage.date?.split('-').reverse().join('.')].filter(Boolean).join(' · ') : 'Название и дата'}</summary>
          <label>Название этапа<input maxLength={160} value={stage.title ?? ''} placeholder={stage.kind === 'duel' ? '1/8 финала' : stageNames[stage.kind]}
            onChange={e => update({ title: e.target.value || undefined })} /></label>
          <div className="tournament-fields">
            <label>Дата этапа<input type="date" value={stage.date ?? ''} onChange={e => update({ date: e.target.value || undefined })} /></label>
            <label>Время<input type="time" value={stage.time??''} onChange={e=>update({time:e.target.value||undefined})}/></label>
            {(['shift','target','position'] as const).map((field,i)=><label key={field}>{['Смена','Щит','Позиция'][i]}
              <input value={stage[field]??''} maxLength={48} onChange={e=>update({[field]:e.target.value||undefined})}/></label>)}
          </div>
        </details>
      </section>;
    })}
    {!!stages.length && free.map(item => <small key={item.id}>{free.length > 1 && item.label + ' · '}
      Без этапа — {item.available.length} сер. · {item.available.reduce((sum, s) => sum + s.shots.length, 0)} стр.</small>)}
    <div className="ts-add">{(Object.keys(stageNames) as TournamentStage['kind'][]).map(kind =>
      <button key={kind} className="text-action" type="button" onClick={() => add(kind)}>+ {stageNames[kind]}</button>)}</div>
  </section>;
}

export function StageReports({ stages, sessions }: { stages: TournamentStage[]; sessions: DiaryEntry[] }) {
  const { preferences } = useTrainingPreferences();
  const [selected, setSelected] = useState<string[]>([]);
  const rows = [...stages].sort((a,b)=>
    (a.date??'9999').localeCompare(b.date??'9999') || (a.time??'99').localeCompare(b.time??'99')).map(original => {
    const {stage,series}=stageView(original,new Map(sessions.map(s=>[s.id,s])));
    const ids = new Set(stage.seriesIds);
    const match = stageScore(stage, series);
    const summary = match?.state === 'conflict' ? 'Сверить' : stage.result || (match?.state === 'complete' ? match.score.join(':') : '');
    return { stage, series, summary, shots: series.flatMap(s => s.shots), missing: ids.size !== series.length };
  });
  const duels = rows.filter(row => row.stage.kind === 'duel');
  const chosen = duels.filter(row => selected.includes(row.stage.id));
  const stats = (shots: typeof rows[number]['shots']) => {
    const score = summarize(shots);
    return score.average === null ? 'Нет записанных стрел' :
      `${score.points}/${score.maximum} · ${shots.length} стр. · ср. ${formatAverage(score.average, preferences.averageHundredths)}`;
  };
  return <div className="ts-reports">
    {rows.map(({ stage, series, shots, missing, summary }) => <details key={stage.id}>
      <summary><span>{title(stage)}</span> <b>{summary || (shots.length ? summarize(shots).points + ' очк.' : '—')}</b></summary>
      {summary === 'Сверить' && stage.result && <p>По протоколу · {stage.result}</p>}
      <DuelScoreLine stage={stage} series={series} />
      <DuelHistory stage={stage} series={series} />
      {(stage.date || stage.time || stage.shift || stage.target || stage.position) && <p>
        {[stage.date?.split('-').reverse().join('.'),stage.time,stage.shift && 'Смена '+stage.shift,
          stage.target && 'Щит '+stage.target,stage.position && 'Позиция '+stage.position].filter(Boolean).join(' · ')}</p>}
      {stage.place !== null && <p>Место — {stage.place}</p>}
      {missing && <p>Часть серий недоступна</p>}
      {shots.length ? <><strong>{stats(shots)}</strong>
        {series.map((s, n) => <div key={s.id} className="ts-line"><span>{n + 1}</span><span>{s.shots.map(shot => shot.code).join(' · ')}</span><b>{summarize(s.shots).points}</b></div>)}
      </> : <p>Нет записанных стрел</p>}
    </details>)}
    {duels.length > 1 && <details><summary>Сводка дуэлей</summary>
      {duels.map(({ stage, summary }, i) => <label key={stage.id}><input type="checkbox" checked={selected.includes(stage.id)}
        onChange={e => setSelected(e.target.checked ? [...selected, stage.id] : selected.filter(id => id !== stage.id))} />
        {i + 1}. {title(stage)} · {summary || '—'}</label>)}
      {chosen.some(row => row.missing || !row.shots.length) && <p>Учтены только доступные стрелы</p>}
      {!!chosen.length && <output>{stats(chosen.flatMap(row => row.shots))}</output>}
    </details>}
  </div>;
}
