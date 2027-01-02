import { useState } from 'react';
import { Icon } from './TrainingChrome.tsx';
import { BottomSheet, useConfirmation } from './BottomSheet.tsx';
import { duelFormats, duelTimeline, endValue, type DuelEnd, type DuelResult, type Outcome } from './duel.ts';
import { linkedScores, type TournamentStage } from './tournament-stages.ts';
import type { Series } from './practice.ts';
import type { Sparring } from './competition-practice.ts';

const outcomes={win:'Победа',draw:'Ничья',loss:'Поражение'};
const symbols={win:'▲',draw:'=',loss:'▼'};
const mark=(value:number|null|undefined)=>Number.isFinite(value)?String(value):'?';

export function LiveBoard({pastId,match,all,score,hidden,openMatch,openEnd}:{
  pastId?:number; match:Sparring; all:Series[]; score:DuelResult; hidden:boolean;
  openMatch:()=>void; openEnd:(index:number)=>void;
}){
  const duel=match.duel!,rules=duelFormats[duel.format],sets=!!rules.target;
  const rows=duelTimeline(duel,linkedScores(match,all));
  const count=pastId===undefined?match.seriesIds.length:match.seriesIds.indexOf(pastId)+1,index=count-1;
  const current=rows[index];
  const shots=all.find(s=>s.id===match.seriesIds[index])?.shots??[];
  const name=match.opponent.trim()||'Соперник';
  const gap=rows.slice(0,index).some(r=>r.gap)||(!current && index>rows.length)||!!current?.gap&&!!duel.ends[index]?.them;
  const conflict=score.state==='conflict';
  const deciding=sets && count===rules.ends && !gap && !hidden && !conflict && score.state==='partial';
  const title=hidden?'Дуэль':pastId!==undefined?(sets?'Сет ':'Серия ')+count:conflict?'Сверить':score.state==='tie'?'Перестрелка':
    score.state==='complete'?score.message:deciding?'Решающий':gap?'Неполный':(sets?'Сет ':'Серия ')+count;
  const mine=rules.tieArrows>1?mark(current?.us):shots.length?shots.reduce((a,b)=>a+b.points,0):'—';
  const theirs=current?.them!=null && Number.isFinite(current.them)?'Сумма '+current.them:
    current?.outcome?outcomes[current.outcome]:'Ввести';
  const number=(side:0|1)=>{
    if(hidden)return '•';
    if(conflict)return '—';
    if(pastId!==undefined)return current?current.score[side]+(current.gap?'+':''):'—';
    if(sets)return rows.length && !rows.some(r=>r.outcome)?'—':score.score[side];
    const missing=rows.filter(r=>r[side?'them':'us']==null).length;
    return missing===0?score.score[side]:missing===rows.length?'—':score.score[side]+'+';
  };
  const description='Дуэль · серия '+count+(hidden?'':conflict?' · Сверить':' · '+number(0)+':'+number(1)+(gap?' · неполный':''));
  return <section className="live-board" data-total={!sets||undefined} aria-label="Табло дуэли">
    <div className="live-halves">
      <button type="button" onClick={openMatch} aria-label={description} data-testid="sparring">
        <span className="live-reader">{description}</span>
        <span className="live-who"><b>{rules.tieArrows>1?'Мы':'Вы'}</b><small>{hidden?shots.length:mine} / {hidden?rules.arrows:10*rules.arrows}</small></span>
        <strong key={String(number(0))}>{number(0)}</strong>
      </button>
      <span className="live-caption" data-deciding={deciding||undefined}>{title}</span>
      <button type="button" onClick={()=>openEnd(index)} aria-label={'Ввести результат · '+name+(hidden?'':' · '+number(1))} data-testid="opponent-entry">
        <strong key={String(number(1))}>{number(1)}</strong>
        <span className="live-who"><b>{name}</b><small>{hidden?'Ввод':theirs}<Icon name="right"/></small></span>
      </button>
    </div>
    <div className="live-ends">
      {Array.from({length:rules.ends},(_,i)=>{
        const row=rows[i],outcome=hidden?undefined:row?.outcome,now=i===index;
        const text=hidden?(now?'Сейчас':i<index?'✓':'—'):
          !row&&now?'Сейчас':!row&&i>index?'—':outcome && (row.us==null||row.them==null)?
          ({win:'Выигр.',draw:'Ничья',loss:'Уступ.'})[outcome]:mark(row?.us)+':'+mark(row?.them);
        return <button type="button" key={i} onClick={()=>openEnd(i)} disabled={i>index&&!row}
          data-value={sets?outcome:undefined} aria-current={now?'step':undefined}
          aria-label={(sets?'Сет ':'Серия ')+(i+1)+' · '+text+(outcome?' · '+outcomes[outcome]:'')}>
          <span>{i+1} {sets&&outcome?symbols[outcome]:''}</span><b>{text}</b>
        </button>;
      })}
    </div>
  </section>;
}

export function DuelKeypad({stage,index,save,close,busy,problem}:{
  stage:TournamentStage; index:number; save:(value:DuelEnd)=>void; close:()=>void; busy:boolean; problem:string;
}){
  const duel=stage.duel!,rules=duelFormats[duel.format],row=duel.ends[index]??{};
  const [mode,setMode]=useState(row.outcome?'Исход':row.them?.trim().match(/^\d+$/)?'Сумма':'Стрелы');
  const [raw,setRaw]=useState(row.them?.trim()??'');
  const [changed,setChanged]=useState(false);
  const {ask,confirmation}=useConfirmation();
  const hits=raw?raw.split(/[\s,;]+/):[];
  const arrows=mode==='Стрелы';
  const total=arrows&&hits.length!==rules.arrows?null:endValue(raw,rules.arrows);
  const limit=rules.arrows*10;
  function key(value:string){
    setChanged(true);
    if(value==='undo')setRaw(arrows?hits.slice(0,-1).join(' '):raw.slice(0,-1));
    else if(arrows && hits.length<rules.arrows)setRaw([...hits,value].join(' '));
    else if(!arrows && raw.length+value.length<=2)setRaw(raw+value);
  }
  function submit(them?:string,outcome?:Outcome){
    const commit=()=>save({...row,them,outcome});
    if((row.them||row.outcome)&&!them&&!outcome)ask({title:'Снять результат'+(stage.opponent.trim()?' · '+stage.opponent.trim():' соперника')+'?',action:'Снять',accept:commit});
    else commit();
  }
  return <BottomSheet title={(rules.target?'Сет ':'Серия ')+(index+1)+' · '+(stage.opponent.trim()||'Соперник')} startAtTop
    className="live-entry" onClose={close} onDismissRequest={()=>{
      if(busy)return false;
      if(!changed)return true;
      ask({title:'Закрыть дуэль без сохранения?',action:'Не сохранять',accept:close});
      return false;
    }}>
    {confirmation}
    <div className="competition-options ts-block">
      <div className="live-modes">
        {['Стрелы','Сумма',...(rules.target?['Исход']:[]),'Пропуск'].map(t=>
          <button key={t} aria-pressed={mode===t} onClick={()=>{if(mode!==t){setMode(t);setRaw('');}}}>{t}</button>)}
      </div>
      {mode==='Пропуск'?<>
        <span>Результат останется неизвестным. Его можно дополнить позже.</span>
        <button className="primary" disabled={busy} onClick={()=>submit()}>Пропустить</button>
      </>:mode==='Исход'?<>
        <span>Ваш исход сета</span>
        {(Object.keys(outcomes) as Outcome[]).map(k=><button key={k} disabled={busy} onClick={()=>submit(undefined,k)}>{outcomes[k]}</button>)}
      </>:<>
        <div className="live-entry-total" aria-live="polite">
          <strong>{arrows?Array.from({length:rules.arrows},(_,i)=>hits[i]??'·').join(' '):raw||'—'}</strong>
          <span>{mark(total)==='?'?'—':total} / {limit}</span>
        </div>
        <div className="live-keys">
          {['10','9','8','7','6','5','4','3','2','1',arrows?'М':'0','undo'].map(k=>
            <button type="button" key={k} disabled={busy||(k==='undo'?!raw:arrows?hits.length>=rules.arrows:raw.length+k.length>2)}
              aria-label={k==='undo'?'Стереть':undefined} onClick={()=>key(k)}>{k==='undo'?<Icon name="undo"/>:k}</button>)}
        </div>
        {Number.isNaN(total)&&<span role="alert">Допустимо от 0 до {limit}</span>}
        <button className="primary" disabled={busy||!Number.isFinite(total)} onClick={()=>submit(raw)}>Записать{Number.isFinite(total)?' '+total:''}</button>
      </>}
      {problem && <p role="alert">{problem}</p>}
    </div>
  </BottomSheet>;
}
