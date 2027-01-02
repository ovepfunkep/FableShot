import { duelFormats, duelMarks, duelTimeline, earlyFinish, endSide, endValue, keepDuelRevision, type DiaryDuel, type DuelFormat, type Outcome, type TieAttempt } from './duel.ts';
import { Fragment } from 'react';
import { ReportHit } from './SeriesResult.tsx';
import type { Hit } from './target.ts';
import { DuelTrend } from './DuelTrend.tsx';
import { decisions, linkedEnds, linkedScores, stageOutcome, type TournamentStage } from './tournament-stages.ts';
import type { Series } from './practice.ts';
import { useConfirmation } from './BottomSheet.tsx';
import { Icon } from './TrainingChrome.tsx';

export function stageScore(stage: TournamentStage, series: Series[]) {
  return stageOutcome(stage, linkedScores(stage, series));
}

export function DuelScoreLine({ stage, series }: { stage: TournamentStage; series: Series[] }) {
  const result = stageScore(stage, series);
  if (!result) return null;
  const display = result.state !== 'conflict' && result.state !== 'empty' &&
    (result.state !== 'partial' || result.score.some(Boolean));
  return <div className="ts-score" role="status" data-state={result.state}>
    {display && <strong>{result.score.join(' : ')}</strong>}<span>{result.message}</span>
  </div>;
}

const outcomes = { win: 'Победа', draw: 'Ничья', loss: 'Поражение' };
const formats = Object.keys(duelFormats) as DuelFormat[];

function DuelVersions({duel}:{duel:DiaryDuel}){
  if(!duel.revisions?.length)return null;
  return <details className="duel-revisions"><summary>Прежние версии · {duel.revisions.length}</summary>
    {duel.revisions.map((v,i)=><section key={i}>
      <strong>Версия {i+1} · {duelFormats[v.format].label}</strong>
      {v.reported && <p>Протокол · {v.reported}</p>}
      {v.confirmed && <p>{outcomes[v.confirmed]}</p>}
      {v.ends.map((r,j)=><div key={j}>{j+1} · {r.us || r.members?.join(' / ') || (duelFormats[v.format].tieArrows===1?v.own[j]:null) || (v.own[j]===0?'0':'—')}
        {' : '}{r.them || r.rivals?.join(' / ') || '—'}{r.outcome && ' · '+outcomes[r.outcome]}
        {!!(r.penalty||r.theirPenalty) && ' · штрафы '+(r.penalty??0)+' / '+(r.theirPenalty??0)}</div>)}
      {v.attempts.map((a,j)=><div key={j}>Перестрелка {j+1} · {a.us || '—'} : {a.them || '—'} {a.decision && outcomes[a.decision]} {a.reason}</div>)}
    </section>)}
  </details>;
}

function SideCell({total, hits, penalty}:{
  total:number|null; hits?:readonly Hit[]|null; penalty?:number;
}) {
  return <td>
    <div className="duel-side">
      {!!hits?.length && <span className="duel-hits">
        {hits.map((shot,i)=><ReportHit key={i} shot={shot}/>)}
      </span>}
      <b>{Number.isFinite(total)?total:'—'}</b>
    </div>
    {!!penalty && <small>Штраф −{penalty}</small>}
  </td>;
}

function TieCell({raw,arrows,closer,mm}:{raw?:string;arrows:number;closer:boolean;mm?:number}) {
  const hits=duelMarks(raw,arrows);
  return <td>
    {hits?.length ? <span className="duel-hits">
      {hits.map((shot,i)=><ReportHit key={i} shot={shot} closer={closer}/>)}
    </span> : raw?.trim() || '—'}
    {mm!=null && <small>{mm} мм</small>}
  </td>;
}

export function DuelHistory({ stage, series, first }: { stage: TournamentStage; series: Series[]; first?:string }) {
  const duel = stage.duel;
  if (!duel) return null;
  const rules = duelFormats[duel.format];
  const sets=!!rules.target, solo=rules.tieArrows===1;
  const left=first || (solo?'Вы':'Мы'), right=stage.opponent.trim() || 'Соперник';
  const own=linkedScores(stage,series);
  const shots=solo?linkedEnds(stage,series):null;
  const result=stageOutcome(stage,own);
  const valid=!stage.decision && result?.state!=='conflict';
  const timeline=valid?duelTimeline(duel,own):[];
  const stop=earlyFinish(duel,own,stage.result)?.revised.stopAfter;
  const last=Math.max(own.map(n=>n!=null).lastIndexOf(true),duel.ends.map(row=>
    !!(row.us || row.them || row.outcome || row.members?.some(Boolean) || row.rivals?.some(Boolean) ||
      row.penalty || row.theirPenalty)).lastIndexOf(true));
  return <div className="ts-history">
    <DuelTrend rows={timeline} sets={sets} first={left} second={right}/>
    {(last>=0 || !!duel.attempts.length) && <table className="duel-table" aria-label="Ход встречи" data-total={!sets || undefined}>
      <thead><tr>
        <th scope="col">{sets?'Сет':'Серия'}</th>
        <th scope="col">{left}</th><th scope="col">{right}</th>
        <th scope="col">{sets?'Счёт':'Сумма'}</th>
      </tr></thead>
      <tbody>{Array.from({length:last+1},(_,i)=>{
        const row=duel.ends[i]??{};
        const a=endSide(row,'us',rules.arrows,solo?own[i]:null);
        const b=endSide(row,'them',rules.arrows);
        const step=timeline[i];
        const excluded=stop!=null && i>=stop;
        const note=excluded?'Вне зачёта':row.outcome?outcomes[row.outcome]:
          i<last && (a==null || b==null)?'Пропуск':null;
        const ours=duelMarks(row.us,rules.arrows);
        return <Fragment key={i}>
          <tr data-excluded={excluded || undefined}>
            <th scope="row">{i+1}</th>
            <SideCell total={a} hits={ours?.length?ours:shots?.[i]} penalty={row.penalty}/>
            <SideCell total={b} hits={duelMarks(row.them,rules.arrows)} penalty={row.theirPenalty}/>
            <td>{!excluded && step && !step.gap?step.score.join(':'):'—'}</td>
          </tr>
          {note && <tr className="duel-note"><td colSpan={4}>{note}</td></tr>}
        </Fragment>;
      })}</tbody>
      {!!duel.attempts.length && <tbody className="duel-ties">
        <tr><th colSpan={4} scope="rowgroup">Перестрелка</th></tr>
        {duel.attempts.map((a,i)=>{
          const us=endValue(a.us,rules.tieArrows), them=endValue(a.them,rules.tieArrows);
          const equal=solo && us!=null && us===them;
          const final=valid && i===duel.attempts.length-1 && result?.state==='complete';
          const plus=equal && final && a.decision===result.winner;
          const note=a.decision==='draw'?'Повтор':a.decision && !plus?outcomes[a.decision]:null;
          return <Fragment key={i}>
            <tr>
              <th scope="row">{i+1}</th>
              <TieCell raw={a.us} arrows={rules.tieArrows} closer={plus && a.decision==='win'} mm={a.ourMm}/>
              <TieCell raw={a.them} arrows={rules.tieArrows} closer={plus && a.decision==='loss'} mm={a.theirMm}/>
              <td>{final && sets?result.score.join(':'):a.decision==='draw'?'↻':'—'}</td>
            </tr>
            {(note || a.reason && !(plus && a.reason==='Ближе к центру')) &&
              <tr className="duel-note"><td colSpan={4}>{[note,a.reason].filter(Boolean).join(' · ')}</td></tr>}
          </Fragment>;
        })}
      </tbody>}
    </table>}
    <DuelVersions duel={duel}/>
  </div>;
}

export function DuelSheet({ stage, series, update, live=false }: {
  stage: TournamentStage; series: Series[]; update: (patch: Partial<TournamentStage>) => void; live?:boolean;
}) {
  const duel = stage.duel;
  const {ask,confirmation}=useConfirmation();
  const opponent=stage.opponent.trim()||'Соперник';
  const rules = duel && duelFormats[duel.format];
  const own = linkedScores(stage, series);
  const result = stageScore(stage, series);
  const early=duel && !stage.decision && earlyFinish(duel,own,stage.result);
  const hasData = duel && (duel.ends.some(e => e.us || e.them || e.outcome || e.members?.some(Boolean) || e.rivals?.some(Boolean) || e.penalty || e.theirPenalty) || duel.attempts.length > 0);
  function attempt(index: number, patch: Partial<TieAttempt>) {
    if (duel) update({ duel: { ...duel, attempts: duel.attempts.map((a,i) => i === index ? { ...a, ...patch } : a) } });
  }
  return <>{confirmation}<details className="ts-duel">
    <summary>Расчёт матча{result && result.state !== 'empty' && result.state !== 'conflict' && result.score.some(Boolean)
    ? ' · ' + result.score.join(':') : ''}</summary>
    <label>Формат матча<select value={duel?.format ?? ''} disabled={!!hasData} onChange={event => {
      const format = event.target.value as DuelFormat;
      const outcome=duel?.confirmed ?? (stage.decision==='win'||stage.decision==='loss'?stage.decision:undefined);
      update({ decision:outcome?(format?undefined:outcome):stage.decision,
        duel: format ? { version: 1, format, confirmed:outcome, ends: Array.from({ length: duelFormats[format].ends }, () => ({})), attempts: [] } : undefined });
    }}>
      <option value="">Только итог</option>
      {formats.filter(key=>!stage.tripleSizes || key==='sets' || key==='total').map(key => <option key={key} value={key}>{duelFormats[key].label}</option>)}
    </select></label>
    <label>Подтверждённый исход<select value={stage.decision??duel?.confirmed??''} onChange={e=>{
      const value=(e.target.value||undefined) as TournamentStage['decision'];
      const confirmed=duel && (value==='win'||value==='loss')?value:undefined;
      update({decision:confirmed?undefined:value,duel:duel && {...duel,confirmed}});
    }}>
      <option value="">{duel?'По сериям':'Не указан'}</option>
      {Object.entries(decisions).map(([id,label])=><option key={id} value={id}>{label}</option>)}
    </select></label>
    <DuelScoreLine stage={stage} series={series} />
    {early && duel && (duel.stopAfter===early.revised.stopAfter
      ? <small>Зачёт до сета {duel.stopAfter} включительно. Остальные серии сохранены.</small>
      : !live && <button type="button" onClick={()=>ask({title:'Пересчитать результат?',
        detail:'Зачесть первые '+early.revised.stopAfter+' сета. Остальные серии останутся в дневнике.',
        action:'Пересчитать',accept:()=>update({duel:keepDuelRevision(early.revised,duel,own,stage.result)})})}>
        До досрочной победы · {early.result.score.join(' : ')}</button>)}
    {duel && <DuelVersions duel={duel}/>}
    {duel && rules && <>
      <small>Сумма или стрелы через пробел. X — 10, M — промах.</small>
      {Array.from({ length: rules.ends }, (_, i) => {
        const row = duel.ends[i] ?? {};
        const linked = rules.tieArrows === 1 && Number.isFinite(own[i]) ? own[i] : null;
        const edit = (patch: Partial<typeof row>) => update({ duel: { ...duel, ends: Array.from({ length: rules.ends },
          (_, n) => n === i ? { ...row, ...patch } : duel.ends[n] ?? {}) } });
        return <section className="ts-end" key={i}>
          <strong>{rules.target ? 'Сет' : 'Серия'} {i + 1}</strong>
          <div className="tournament-fields">
            {linked != null && !row.us ? <label>По дневнику<input readOnly value={linked} /></label> :
              <label>{rules.tieArrows > 1 ? 'Наша команда' : 'Мои очки'}<input aria-label={`Наши очки ${i+1}`} maxLength={48}
                placeholder="—" value={row.us ?? ''} onChange={e => edit({ us: e.target.value })} /></label>}
            <label>{opponent}<input aria-label={`${opponent} · очки ${i+1}`} value={row.them ?? ''} maxLength={48}
              placeholder="—" onChange={e => edit({ them: e.target.value })} /></label>
          </div>
          {linked != null && row.us && <small>По дневнику · {linked}</small>}
          <details><summary>{rules.tieArrows>1?'Участники и штрафы':'Штрафы'}</summary>
            {rules.tieArrows>1 && (['members','rivals'] as const).map(key=><div key={key} className="tournament-fields">
              {Array.from({length:rules.tieArrows},(_,j)=><label key={j}>{key==='members'?'Наш':opponent} №{j+1}
                <input maxLength={48} value={row[key]?.[j]??''} onChange={e=>edit({[key]:Array.from({length:rules.tieArrows},(_,n)=>j===n?e.target.value:row[key]?.[n]??'')})}/>
              </label>)}
            </div>)}
            <div className="tournament-fields">{(['penalty','theirPenalty'] as const).map(k=><label key={k}>
              {k==='penalty'?'Наш штраф':'Их штраф'}<input type="number" min={0} max={rules.arrows*10} value={row[k]??''}
                onChange={e=>edit({[k]:e.target.value?Math.min(rules.arrows*10,Math.max(0,Math.floor(+e.target.value))):undefined})}/>
            </label>)}</div>
          </details>
          {!!rules.target && <select aria-label={`Исход сета ${i+1}`} value={row.outcome ?? ''}
            onChange={e => edit({ outcome: (e.target.value || undefined) as Outcome | undefined })}>
            <option value="">По очкам</option>
            {Object.entries(outcomes).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
          </select>}
        </section>;
      })}
    </>}
  </details>
  {duel && <>
      {duel.attempts.map((a,i) => <section key={i} className="ts-end">
        <div className="ts-head"><strong>Перестрелка {i+1}</strong>
          <button type="button" className="icon-button" aria-label="Убрать попытку"
            onClick={() => {
              const remove=()=>update({duel:{...duel,attempts:duel.attempts.filter((_,n)=>n!==i)}});
              if(a.us || a.them || a.reason || a.ourMm!=null || a.theirMm!=null || a.decision)
                ask({title:'Убрать перестрелку '+(i+1)+'?',action:'Убрать',accept:remove});
              else remove();
            }}><Icon name="delete" /></button></div>
        <div className="tournament-fields">
          <label>Наши очки<input maxLength={48} value={a.us ?? ''} onChange={e => attempt(i,{ us: e.target.value })} /></label>
          <label>{opponent} · очки<input maxLength={48} value={a.them ?? ''} onChange={e => attempt(i,{ them: e.target.value })} /></label>
          <label>Наши мм<input type="number" min={0} step="any" value={a.ourMm ?? ''} onChange={e => attempt(i,{ ourMm: e.target.value ? e.target.valueAsNumber : undefined })} /></label>
          <label>{opponent} · мм<input type="number" min={0} step="any" value={a.theirMm ?? ''} onChange={e => attempt(i,{ theirMm: e.target.value ? e.target.valueAsNumber : undefined })} /></label>
        </div>
        <label>Решение судьи<select value={a.decision ?? ''} onChange={e => attempt(i,{ decision: (e.target.value || undefined) as Outcome | undefined })}>
          <option value="">По очкам</option><option value="win">Победа</option><option value="loss">Поражение</option><option value="draw">Повтор</option>
        </select></label>
        {a.decision && <label>Основание<input value={a.reason ?? ''} maxLength={240} onChange={e => attempt(i,{ reason: e.target.value })} /></label>}
      </section>)}
      {result?.state === 'tie' && duel.attempts.length < 100 && <button className="text-action" type="button"
        onClick={() => update({ duel: { ...duel, attempts: [...duel.attempts, {}] } })}>+ Перестрелка</button>}
  </>}
  </>;
}
