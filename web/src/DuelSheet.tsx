import { duelFormats, earlyFinish, endSide, keepDuelRevision, type DiaryDuel, type DuelFormat, type Outcome, type TieAttempt } from './duel.ts';
import { DuelTrend } from './DuelTrend.tsx';
import { decisions, linkedScores, stageOutcome, type TournamentStage } from './tournament-stages.ts';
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

export function DuelHistory({ stage, series }: { stage: TournamentStage; series: Series[] }) {
  const duel = stage.duel;
  if (!duel) return null;
  const rules = duelFormats[duel.format];
  const own = linkedScores(stage, series);
  const stop = earlyFinish(duel,own,stage.result)?.revised.stopAfter;
  const last = Math.max(own.map(n=>n!=null).lastIndexOf(true),duel.ends.map(row=>
    !!(row.us || row.them || row.outcome || row.members?.some(Boolean) || row.rivals?.some(Boolean))).lastIndexOf(true));
  return <div className="ts-history">
    <DuelTrend stage={stage} series={series} />
    {Array.from({length:last+1},(_,i) => {
      const row = duel.ends[i] ?? {};
      const a = endSide(row,"us",rules.arrows,rules.tieArrows === 1 ? own[i] : null);
      const b = endSide(row,"them",rules.arrows);
      return <div key={i} className="ts-line"><span>{rules.target ? 'Сет' : 'Серия'} {i+1}</span>
        <b>{Number.isFinite(a) ? a : '—'} : {Number.isFinite(b) ? b : '—'}</b>
        {(row.us?.trim().includes(' ') || row.them?.trim().includes(' ') || stage.seriesIds[i] && !stage.tripleSizes && !stage.joined?.length) &&
          <small className="match-arrows">{row.us?.trim().includes(' ')?row.us:!stage.tripleSizes && !stage.joined?.length?series.find(s=>s.id===stage.seriesIds[i])?.shots.map(s=>s.code).join(' ')||'—':'—'} · {row.them?.trim().includes(' ')?row.them:'—'}</small>}
        {stop && i>=stop ? <span>Вне зачёта</span> : row.outcome ? <span>{outcomes[row.outcome]}</span> :
          i<last && (a==null || b==null) && <span>Пропуск</span>}
      </div>;
    })}
    {duel.attempts.map((a,i) => <div key={i}>
      <div className="ts-line"><span>Перестрелка {i+1}</span><b>{a.us || '—'} : {a.them || '—'}</b></div>
      {(a.ourMm != null || a.theirMm != null) && <small>{a.ourMm ?? '—'} / {a.theirMm ?? '—'} мм</small>}
      {a.decision && <p>{a.decision === 'draw' ? 'Повтор' : outcomes[a.decision]} · {a.reason}</p>}
    </div>)}
    <DuelVersions duel={duel}/>
  </div>;
}

export function DuelSheet({ stage, series, update, live=false }: {
  stage: TournamentStage; series: Series[]; update: (patch: Partial<TournamentStage>) => void; live?:boolean;
}) {
  const duel = stage.duel;
  const {ask,confirmation}=useConfirmation();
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
            <label>Соперник<input aria-label={`Очки соперника ${i+1}`} value={row.them ?? ''} maxLength={48}
              placeholder="—" onChange={e => edit({ them: e.target.value })} /></label>
          </div>
          {linked != null && row.us && <small>По дневнику · {linked}</small>}
          <details><summary>{rules.tieArrows>1?'Участники и штрафы':'Штрафы'}</summary>
            {rules.tieArrows>1 && (['members','rivals'] as const).map(key=><div key={key} className="tournament-fields">
              {Array.from({length:rules.tieArrows},(_,j)=><label key={j}>{key==='members'?'Наш':'Соперник'} №{j+1}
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
          <label>Их очки<input maxLength={48} value={a.them ?? ''} onChange={e => attempt(i,{ them: e.target.value })} /></label>
          <label>Наши мм<input type="number" min={0} step="any" value={a.ourMm ?? ''} onChange={e => attempt(i,{ ourMm: e.target.value ? e.target.valueAsNumber : undefined })} /></label>
          <label>Их мм<input type="number" min={0} step="any" value={a.theirMm ?? ''} onChange={e => attempt(i,{ theirMm: e.target.value ? e.target.valueAsNumber : undefined })} /></label>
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
