import { useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { Icon } from './TrainingChrome.tsx';
import { techniqueFocusItems } from './technique.ts';
import type { TechniqueSelection } from './technique.ts';

type Point = { x: number; y: number };
type Placement = Point & { scale: number };
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const fraction = (offset: number, travel: number) => travel > 0 ? clamp(offset / travel, 0, 1) : 0;
const fallback: Placement = { x: .66, y: 1, scale: 1 };
let lastPlacement = fallback;

const HOLD_MS = 600;
const CRUSH_MS = 180;
type PressPhase = 'idle' | 'holding' | 'crushing';

export function TechniqueFocusOverlay({ selection, showFocus, onOpen, onNote, onDismiss }: {
  selection: TechniqueSelection | null; showFocus: boolean; onOpen: () => void; onNote: () => void;
  onDismiss: () => Promise<boolean>;
}) {
  const [placement, setPlacement] = useState(lastPlacement);
  const position = useRef(placement);
  const layer = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLButtonElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const moved = useRef(false);
  const start = useRef<Point | null>(null);
  const offset = useRef<Point>({ x: 0, y: 0 });
  const [press, setPress] = useState<PressPhase>('idle');
  const phase = useRef<PressPhase>('idle');
  const holdTimer = useRef<number | undefined>(undefined);
  const crushTimer = useRef<number | undefined>(undefined);
  const animation = useRef<Animation | undefined>(undefined);
  const mounted = useRef(false);
  const items = techniqueFocusItems(selection);
  function setPhase(next: PressPhase) {
    phase.current = next;
    setPress(next);
  }
  function stopHold() {
    window.clearTimeout(holdTimer.current);
    holdTimer.current = undefined;
    animation.current?.cancel();
    animation.current = undefined;
    panel.current?.style.removeProperty('transform-origin');
    setPhase('idle');
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(holdTimer.current);
      window.clearTimeout(crushTimer.current);
      animation.current?.cancel();
    };
  }, []);
  const baseTransform = () => 'translate(' + (-position.current.x * 100) + '%, ' + (-position.current.y * 100) + '%)';
  function startHold() {
    const node = panel.current;
    if (!node) return;
    const motion = document.documentElement.dataset.motion !== 'off' &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setPhase('holding');
    const base = baseTransform();
    node.style.transformOrigin = offset.current.x + 'px ' + offset.current.y + 'px';
    if (motion) animation.current = node.animate([
      { transform: base + ' scale(1)' }, { transform: base + ' scale(.94,.82)' },
    ], { duration: HOLD_MS, easing: 'cubic-bezier(.22,.71,.24,1)', fill: 'forwards' });
    holdTimer.current = window.setTimeout(() => {
      if (phase.current !== 'holding' || moved.current || pointers.current.size !== 1) return;
      moved.current = true;
      setPhase('crushing');
      animation.current?.cancel();
      if (motion) animation.current = node.animate([
        { transform: base + ' scale(.94,.82)', opacity: 1 },
        { transform: base + ' scale(.35,.15)', opacity: .8, offset: .65 },
        { transform: base + ' scale(.05,.025)', opacity: 0 },
      ], { duration: CRUSH_MS, easing: 'cubic-bezier(.4,0,.8,1)', fill: 'forwards' });
      crushTimer.current = window.setTimeout(async () => {
        let saved = false;
        try { saved = await onDismiss(); }
        catch { /* The active practice stays visible if saving failed. */ }
        if (mounted.current && !saved) stopHold();
      }, motion ? CRUSH_MS : 0);
    }, HOLD_MS);
  }
  function update(next: Placement) {
    position.current = next;
    lastPlacement = next;
    setPlacement(next);
  }
  function at(left: number, top: number, scale = position.current.scale): Placement {
    const bounds = layer.current!.getBoundingClientRect();
    const box = panel.current!.getBoundingClientRect();
    return { x: fraction(left - bounds.left, bounds.width - box.width),
      y: fraction(top - bounds.top, bounds.height - box.height), scale };
  }
  function down(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || pointers.current.size >= 2 || phase.current === 'crushing') return;
    event.stopPropagation();
    const point = { x: event.clientX, y: event.clientY };
    const first = !pointers.current.size;
    if (first) {
      moved.current = false;
      start.current = point;
      const box = panel.current!.getBoundingClientRect();
      offset.current = { x: point.x - box.left, y: point.y - box.top };
    } else {
      moved.current = true;
      stopHold();
    }
    pointers.current.set(event.pointerId, point);
    event.currentTarget.setPointerCapture(event.pointerId);
    if (first) startHold();
  }
  function move(event: PointerEvent<HTMLButtonElement>) {
    const old = pointers.current.get(event.pointerId);
    if (!old) return;
    event.stopPropagation();
    if (phase.current === 'crushing') return;
    const next = { x: event.clientX, y: event.clientY };
    const other = [...pointers.current.entries()].find(([id]) => id !== event.pointerId)?.[1];
    pointers.current.set(event.pointerId, next);
    if (other) {
      const before = Math.hypot(old.x - other.x, old.y - other.y);
      const after = Math.hypot(next.x - other.x, next.y - other.y);
      moved.current = true;
      if (before > 2) update({ ...position.current, scale: clamp(position.current.scale * after / before, .75, 1.65) });
    } else if (moved.current || (start.current && Math.hypot(next.x - start.current.x, next.y - start.current.y) >= 6)) {
      moved.current = true;
      if (phase.current === 'holding') stopHold();
      update(at(next.x - offset.current.x, next.y - offset.current.y));
    }
  }
  function finish(event: PointerEvent<HTMLButtonElement>, cancelled = false) {
    if (!pointers.current.has(event.pointerId)) return;
    event.stopPropagation();
    pointers.current.delete(event.pointerId);
    if (phase.current === 'crushing') return;
    if (phase.current === 'holding') stopHold();
    const remaining = [...pointers.current.values()][0];
    if (remaining) {
      const box = panel.current!.getBoundingClientRect();
      offset.current = { x: remaining.x - box.left, y: remaining.y - box.top };
    } else {
      start.current = null;
      if (!cancelled && !moved.current) onOpen();
      moved.current = true;
    }
  }
  return <div ref={layer} className="technique-target-layer">
    <button type="button" className="technique-quick-note" aria-label="Новая заметка к серии" data-testid="training-quick-note" onClick={onNote}><Icon name="notes" /></button>
    {showFocus && <button type="button" ref={panel} className="technique-target-focus" data-testid="technique-target-focus"
      aria-label="Выбрать фокус тренировки" data-focus-press={press} title="Тап — выбор фокуса. Удержание — скрыть. Перетаскивание — переместить. Два пальца — изменить размер."
      style={{ left: (placement.x * 100) + '%', top: (placement.y * 100) + '%',
        transform: 'translate(' + (-placement.x * 100) + '%, ' + (-placement.y * 100) + '%)',
        fontSize: (13 * placement.scale) + 'px', width: items.length ? 'min(' + (230 * placement.scale) + 'px, 76%)' : 'auto' }}
      onPointerDown={down} onPointerMove={move} onPointerUp={finish as (event: PointerEvent<HTMLButtonElement>) => void}
      onPointerCancel={event => finish(event, true)} onLostPointerCapture={event => finish(event, true)}
      onContextMenu={event => event.preventDefault()}
      onClick={event => { if (event.detail === 0 && phase.current !== 'crushing') onOpen(); }}
      onKeyDown={event => {
        const box = panel.current!.getBoundingClientRect();
        if (event.key === '+' || event.key === '-') update({ ...position.current, scale: clamp(position.current.scale + (event.key === '+' ? .1 : -.1), .75, 1.65) });
        else if (event.key === 'ArrowLeft') update(at(box.left - 16, box.top));
        else if (event.key === 'ArrowRight') update(at(box.left + 16, box.top));
        else if (event.key === 'ArrowUp') update(at(box.left, box.top - 16));
        else if (event.key === 'ArrowDown') update(at(box.left, box.top + 16));
        else return;
        event.preventDefault();
      }}>
      <small>Фокус {items.length > 0 ? '· ' + items.length : '· выбрать'}</small>
      {items.length > 0 ? items.slice(0, 4).map(item => <span key={item.key}>{item.text}</span>) : <span>Выбрать подсказки</span>}
      {items.length > 4 && <small>Ещё {items.length - 4} · открыть</small>}
    </button>}
  </div>;
}
