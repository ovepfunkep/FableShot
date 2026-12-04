import { useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { Icon } from './TrainingChrome.tsx';
import { techniqueFocusItems } from './technique.ts';
import type { TechniqueSelection } from './technique.ts';
import { useTechniqueSettings } from './TechniqueSettings.tsx';

type Point = { x: number; y: number };
type Placement = Point & { scale: number };
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const fraction = (offset: number, travel: number) => travel > 0 ? clamp(offset / travel, 0, 1) : 0;
const fallback: Placement = { x: .66, y: 1, scale: 1 };
let lastPlacement = fallback;

export function TechniqueFocusOverlay({ selection, onOpen, onNote }: {
  selection: TechniqueSelection | null; onOpen: () => void; onNote: () => void;
}) {
  const { settings } = useTechniqueSettings();
  const [placement, setPlacement] = useState(lastPlacement);
  const position = useRef(placement);
  const layer = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLButtonElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const moved = useRef(false);
  const start = useRef<Point | null>(null);
  const offset = useRef<Point>({ x: 0, y: 0 });
  const items = techniqueFocusItems(selection);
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
    if (event.button !== 0 || pointers.current.size >= 2) return;
    event.stopPropagation();
    const point = { x: event.clientX, y: event.clientY };
    if (!pointers.current.size) {
      moved.current = false;
      start.current = point;
      const box = panel.current!.getBoundingClientRect();
      offset.current = { x: point.x - box.left, y: point.y - box.top };
    } else moved.current = true;
    pointers.current.set(event.pointerId, point);
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent<HTMLButtonElement>) {
    const old = pointers.current.get(event.pointerId);
    if (!old) return;
    event.stopPropagation();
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
      update(at(next.x - offset.current.x, next.y - offset.current.y));
    }
  }
  function finish(event: PointerEvent<HTMLButtonElement>, cancelled = false) {
    if (!pointers.current.has(event.pointerId)) return;
    event.stopPropagation();
    pointers.current.delete(event.pointerId);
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
    {settings.techniqueFocus && <button type="button" ref={panel} className="technique-target-focus" data-testid="technique-target-focus"
      aria-label="Выбрать фокус тренировки" title="Тап — выбор фокуса. Перетаскивание — переместить. Два пальца — изменить размер."
      style={{ left: (placement.x * 100) + '%', top: (placement.y * 100) + '%',
        transform: 'translate(' + (-placement.x * 100) + '%, ' + (-placement.y * 100) + '%)',
        fontSize: (13 * placement.scale) + 'px', width: items.length ? 'min(' + (230 * placement.scale) + 'px, 76%)' : 'auto' }}
      onPointerDown={down} onPointerMove={move} onPointerUp={finish as (event: PointerEvent<HTMLButtonElement>) => void}
      onPointerCancel={event => finish(event, true)} onLostPointerCapture={event => finish(event, true)}
      onClick={event => { if (event.detail === 0) onOpen(); }}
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
