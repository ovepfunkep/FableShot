import { useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import type { Point } from '../target.ts';
import { contain, originalToPreview, paperToPreview, previewToPaper } from './geometry.ts';
import type { DraftFrame, DraftMark } from './review.ts';

type Gesture = { id: number; origin: Point; offset: Point; moved: boolean; rect: ReturnType<typeof contain> };

export function CalibratedFrame({ frame, marks, selected, editing, zoomed, onPoint, onSelect }: {
  frame: DraftFrame; marks: readonly DraftMark[]; selected: DraftMark | undefined;
  editing: 'view' | 'move' | 'add'; zoomed: boolean; onPoint: (point: Point) => void; onSelect?: (id: string) => void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [preview, setPreview] = useState<Point | null>(null);
  const [imageError, setImageError] = useState(false);
  const { image, calibration } = frame.observation;
  // This frontal fit uses the selected photo as its orientation reference.
  const visibleMarks = frame.observation.engineVersion === 'wa-frontal-nv21-v1'
    ? marks.filter(mark => mark.frame?.sessionId === frame.sessionId && mark.frame.frameId === frame.frameId) : marks;
  const rect = contain(image.crop, size);
  const selectedHere = selected && visibleMarks.includes(selected);
  const selectedPosition = selectedHere && selected.point ? paperToPreview(image, rect, selected.point) : null;
  if (zoomed) {
    const focus = selectedPosition ?? { x: size.width / 2, y: size.height / 2 };
    rect.x = size.width / 2 - (focus.x - rect.x) * 2.5;
    rect.y = size.height / 2 - (focus.y - rect.y) * 2.5;
    rect.width *= 2.5;
    rect.height *= 2.5;
  }
  const prediction = selected?.prediction;
  const ref = prediction && prediction.sessionId === frame.sessionId && !selected?.point
    ? prediction.track.observations.find(ref => ref.frameId === frame.frameId) : undefined;
  const axis = ref && frame.observation.candidates.find(candidate => candidate.id === ref.candidateId)?.axis;
  const endpoints = axis?.map(point => originalToPreview(image, rect, point));
  const editable = editing !== 'view' && calibration.quality === 'usable' && !imageError;
  const region = selectedHere && calibration.quality === 'usable' && !preview && selected.state !== 'confirmed'
    ? selected?.region?.map(point => paperToPreview(image, rect, point)) : undefined;

  useLayoutEffect(() => {
    const element = surface.current!;
    const measure = ({ width, height }: { width: number; height: number }) => {
      gesture.current = null;
      setPreview(null);
      setSize({ width, height });
    };
    const observer = new ResizeObserver(([entry]) => measure(entry.contentRect));
    observer.observe(element);
    measure({ width: element.clientWidth, height: element.clientHeight });
    return () => observer.disconnect();
  }, []);

  function local(event: PointerEvent<HTMLDivElement>): Point {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - box.left) * size.width / box.width, y: (event.clientY - box.top) * size.height / box.height };
  }

  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || gesture.current || (!editable && !onSelect)) return;
    const position = local(event);
    if (!previewToPaper(image, rect, position)) return;
    if (editing !== 'add' && onSelect) {
      const nearest = visibleMarks.map(mark => ({ mark, point: mark.point && paperToPreview(image, rect, mark.point) }))
        .filter(item => item.point && item.mark.id !== selected?.id)
        .sort((a,b) => Math.hypot(a.point!.x-position.x,a.point!.y-position.y)-Math.hypot(b.point!.x-position.x,b.point!.y-position.y))[0];
      if (nearest?.point && Math.hypot(nearest.point.x-position.x,nearest.point.y-position.y) <= 17) { onSelect(nearest.mark.id); return; }
    }
    if (!editable) return;
    const center = editing === 'move' && selectedHere && selected.point && paperToPreview(image, rect, selected.point);
    const offset = center && Math.hypot(center.x - position.x, center.y - position.y) <= 22
      ? { x: center.x - position.x, y: center.y - position.y } : { x: 0, y: 0 };
    gesture.current = { id: event.pointerId, origin: position, offset, moved: false, rect };
    event.currentTarget.setPointerCapture(event.pointerId);
    setPreview({ x: position.x + offset.x, y: position.y + offset.y });
  }

  function move(event: PointerEvent<HTMLDivElement>, done: boolean) {
    const active = gesture.current;
    if (!active || active.id !== event.pointerId) return;
    const position = local(event);
    active.moved ||= Math.hypot(position.x - active.origin.x, position.y - active.origin.y) > 4;
    const next = active.moved ? { x: position.x + active.offset.x, y: position.y + active.offset.y } : position;
    if (done) {
      clear();
      const point = previewToPaper(image, active.rect, next);
      if (point) onPoint(point);
    } else setPreview(next);
  }

  function clear() { gesture.current = null; setPreview(null); }

  return <div ref={surface} className="vision-frame" data-testid="vision-photo" data-editing={editable || undefined}
    onPointerDown={start} onPointerMove={event => move(event, false)} onPointerUp={event => move(event, true)}
    onPointerCancel={clear} onLostPointerCapture={clear}>
    {imageError ? <p role="status">Кадр недоступен. Попадания можно поправить на мишени.</p>
      : <img alt="Кадр мишени" src={frame.url} draggable={false} onError={() => setImageError(true)}
        style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }} />}
    {!imageError && calibration.quality !== 'usable' && <p className="vision-unregistered" role="status">Кадр для просмотра. Отметки доступны на мишени.</p>}
    {!imageError && calibration.quality === 'usable' && <>
      {endpoints?.[0] && endpoints[1] && <svg className="vision-frame-region" aria-label="Предполагаемая ось древка" role="img">
        <line x1={endpoints[0].x} y1={endpoints[0].y} x2={endpoints[1].x} y2={endpoints[1].y}
          stroke="#ffcb62" strokeWidth="3" strokeDasharray="5 3" />
      </svg>}
      {region && region.every(point => point !== null) && <svg className="vision-frame-region" aria-hidden="true">
        <polygon points={region.map(point => `${point!.x},${point!.y}`).join(' ')} />
      </svg>}
      {visibleMarks.map(mark => {
        const active = mark.id === selected?.id;
        const position = active && editing === 'move' && preview ? preview : mark.point && paperToPreview(image, rect, mark.point);
        return position && <span className="vision-photo-mark" key={mark.id} aria-hidden="true"
          data-selected={active || undefined} data-conflict={(mark.state === 'conflict' || mark.state === 'provisional') || undefined} data-confirmed={mark.state === 'confirmed' || undefined}
          style={{ left: position.x, top: position.y }} >{mark.state === 'confirmed' ? '✓' : marks.indexOf(mark) + 1}</span>;
      })}
      {editing === 'add' && preview && <span className="vision-photo-mark" aria-hidden="true" data-selected
        style={{ left: preview.x, top: preview.y }}>+</span>}
    </>}
  </div>;
}
