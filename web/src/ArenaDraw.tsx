import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './TrainingChrome.tsx';
import { BottomSheet } from './BottomSheet.tsx';
import { dispatch, drawLayout, fieldSize, isBronze, roundName, type DrawMatch } from './arena-dispatch.ts';

export function ArenaProgress({ label, marks, compact }: {label: string; marks: ('done'|'pending'|'issue')[]; compact?:boolean}) {
  const count = marks.filter(m => m === 'done').length;
  return <section className="arena-progress">
    <div><h2>{label}</h2>{!compact && <strong>{count}<small> / {marks.length}</small></strong>}</div>
    {!!marks.length && <div className="arena-track" aria-hidden="true">
      {marks.length <= 64 ? marks.map((m,i) => <i key={i} data-state={m}/>) :
        <i data-state="done" style={{width:count / marks.length * 100 + '%',flex:'none'}}/>}
    </div>}
  </section>;
}

type Props<T extends DrawMatch> = {
  games: readonly T[]; attention?: ReadonlySet<string>; mine?: string; personal?: boolean;
  renderMatch: (game:T) => ReactNode;
};
export function ArenaDraw<T extends DrawMatch>({games, attention = new Set(), mine, personal, renderMatch}: Props<T>) {
  const [map,setMap] = useState(false);
  const {field, round, live, waiting, closed, hasBronze} = dispatch(games,attention);
  const stage = roundName(field,hasBronze);
  const simple = personal || games.length < 2;
  const row = (game:T) => <div key={game.id} className="arena-fixture" data-issue={attention.has(game.id)}
    data-medal={fieldSize(game.id) === 2 ? isBronze(game.id) ? 'bronze' : 'gold' : undefined}>
    {renderMatch(game)}
  </div>;
  if (!games.length) return <p>Пока нет назначенных встреч.</p>;
  return <section className="arena-bracket arena-dispatch">
    <ArenaProgress label={stage} marks={round.map(m => attention.has(m.id) && !m.winner ? 'issue' : m.winner ? 'done' : 'pending')}/>
    {!simple && <div className="arena-mode-switch" role="group" aria-label="Вид сетки">
      <button type="button" aria-pressed={!map} onClick={() => setMap(false)}>Сейчас</button>
      <button type="button" aria-pressed={map} onClick={() => setMap(true)}>Вся сетка</button>
    </div>}
    {map && !simple ? <DrawMap games={games} mine={mine} attention={attention} renderMatch={row}/> : <>
      {!!live.length && <div className="arena-fixtures">{live.map(row)}</div>}
      {!!waiting.length && <details className="arena-draw-group" open={games.length <= 8}>
        <summary>Ждут соперников · {waiting.length}</summary>
        <div className="arena-fixtures">{waiting.map(row)}</div>
      </details>}
      {!!closed.length && <details className="arena-draw-group" open={!live.length || games.length <= 8}>
        <summary>Завершены · {closed.length}</summary>
        <div className="arena-fixtures">{[...closed].reverse().map(row)}</div>
      </details>}
    </>}
  </section>;
}

type Zoom = { scale:number; left:number; top:number };
function DrawMap<T extends DrawMatch>({games, mine, attention = new Set(), renderMatch}: Props<T>) {
  const viewport = useRef<HTMLDivElement>(null);
  const [jump,setJump] = useState(false);
  const [zoom,setZoom] = useState<Zoom>({scale:1,left:0,top:0});
  const {scale} = zoom;
  const {nodes,width,height} = drawLayout(games);
  const {stages,hasBronze,live} = dispatch(games,attention);
  const own = mine && (live.find(m => m.players.includes(mine)) ?? [...games].reverse().find(m => m.players.includes(mine)));
  const currentScale = useRef(scale);
  function move(id:string) {
    const node = nodes.find(n => n.id === id);
    const el = viewport.current;
    if (node && el) setZoom({scale:1,left:node.x,top:node.y - el.clientHeight / 2});
    setJump(false);
  }
  useLayoutEffect(() => {
    const el = viewport.current!;
    currentScale.current=zoom.scale;
    el.scrollTo(zoom.left,zoom.top);
  },[zoom]);
  useLayoutEffect(() => {
    const el = viewport.current!;
    let pinch: { distance:number; x:number; y:number } | undefined;
    function gesture(e: TouchEvent) {
      if (e.touches.length !== 2) { pinch=undefined; return; }
      const [a,b] = Array.from(e.touches);
      const distance = Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);
      const rect = el.getBoundingClientRect();
      const x = (a.clientX+b.clientX)/2 - rect.left;
      const y = (a.clientY+b.clientY)/2 - rect.top;
      if (e.cancelable) e.preventDefault();
      if (!pinch) {
        const scale=currentScale.current;
        pinch={distance:Math.max(distance,1)/scale,x:(x+el.scrollLeft)/scale,y:(y+el.scrollTop)/scale};
        return;
      }
      const next = clamp(distance/pinch.distance);
      setZoom({scale:next,left:pinch.x*next-x,top:pinch.y*next-y});
    }
    el.addEventListener('touchstart',gesture,{passive:false});
    el.addEventListener('touchmove',gesture,{passive:false});
    el.addEventListener('touchend',gesture);
    el.addEventListener('touchcancel',gesture);
    return () => {
      el.removeEventListener('touchstart',gesture);
      el.removeEventListener('touchmove',gesture);
      el.removeEventListener('touchend',gesture);
      el.removeEventListener('touchcancel',gesture);
    };
  },[]);
  function clamp(n:number) { return Math.min(1.6,Math.max(.5,n)); }
  function resize(step:number) {
    const el = viewport.current!;
    const next = clamp(scale+step);
    const position = (offset:number, size:number) => (offset + size/2) * next / scale - size/2;
    setZoom({scale:next,left:position(el.scrollLeft,el.clientWidth),top:position(el.scrollTop,el.clientHeight)});
  }
  return <>
    <div className="arena-map-viewport" ref={viewport} tabIndex={0} role="region" aria-label="Турнирная сетка">
      <div style={{width:width*scale,height:height*scale,overflow:'hidden'}}>
        <div className="arena-map-world" style={{width,height,transform:'scale('+scale+')'}}>
          {nodes.map(({id,x,y,width:w,links,step},i) => <div className="arena-map-node" key={id}
            style={{left:x+8,top:y,width:w}} data-mine={!!mine && games[i].players.includes(mine)}>
            {links && <svg aria-hidden="true" width="34" height={step+4}>
              <path d={'M0 2H17V'+(step+2)+'H0M17 '+(step/2+2)+'H34'} fill="none" stroke="currentColor" strokeWidth="2"/>
            </svg>}
            {renderMatch(games[i])}
          </div>)}
        </div>
      </div>
    </div>
    <div className="arena-map-nav">
      <button type="button" aria-label="Отдалить" disabled={scale<=.5} onClick={()=>resize(-.2)}>−</button>
      <button type="button" aria-haspopup="dialog" onClick={()=>setJump(true)}>Этапы<Icon name="down"/></button>
      {own && <button type="button" aria-label="Моя встреча" onClick={()=>move(own.id)}><Icon name="target"/></button>}
      <button type="button" aria-label="Приблизить" disabled={scale>=1.6} onClick={()=>resize(.2)}>+</button>
    </div>
    {jump && <BottomSheet title="Перейти к этапу" onClose={()=>setJump(false)}>
      <div className="arena-stack">{stages.map(n => {
        const round=games.filter(m=>fieldSize(m.id)===n);
        const first=live.find(m=>fieldSize(m.id)===n)??round[0];
        return <button key={n} type="button" className="arena-action" onClick={()=>move(first.id)}>
          {roundName(n,hasBronze)} · {round.filter(m=>m.winner).length} / {round.length}</button>;
      })}</div>
    </BottomSheet>}
  </>;
}
