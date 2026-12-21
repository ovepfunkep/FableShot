import { useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { PhotoCallouts } from '../PhotoCallouts.tsx';
import type { Point } from '../target.ts';
import { contain, originalToPreview, paperToPreview, previewToPaper } from './geometry.ts';
import type { DraftFrame, DraftMark } from './review.ts';

type Gesture = { id: number; origin: Point; offset: Point; moved: boolean; rect: ReturnType<typeof contain> };

export function CalibratedFrame({ frame, currentRound, marks, selected, editing, zoomed, onPoint, onSelect, scoreFor, hideScores, onlySelected }: {
  frame: DraftFrame; currentRound?: ReadonlySet<string>; marks: readonly DraftMark[]; selected: DraftMark | undefined;
  editing: 'view' | 'move' | 'add'; zoomed: boolean; scoreFor?: (mark: DraftMark) => string | number | null; hideScores?: boolean; onlySelected?: boolean; onPoint: (point: Point) => void; onSelect?: (id: string) => void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [preview, setPreview] = useState<Point | null>(null);
  const [imageError, setImageError] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [transform, setTransform] = useState({ scale: 1, x: 0, y: 0 });
  const transformRef = useRef(transform);
  const fingers = useRef(new Map<number, Point>());
  const viewMoved = useRef(false);
  const viewStart = useRef<Point | null>(null);
  const { image, calibration } = frame.observation;
  // This frontal fit uses the selected photo as its orientation reference.
  const cam05 = frame.observation.cam05;
  const paper = frame.observation.score06;
  const frameMarks = (frame.observation.engineVersion === 'wa-frontal-nv21-v1' || cam05 || paper)
    ? marks.filter(mark => mark.frame?.sessionId === frame.sessionId && mark.frame.frameId === frame.frameId) : marks;
  const visibleMarks = onlySelected ? frameMarks.filter(mark => mark.id === selected?.id) : frameMarks;
  const rect = contain(image.crop, size);
  const candidateFor = (mark: DraftMark | undefined) => {
    const prediction = mark?.prediction;
    if (prediction?.sessionId !== frame.sessionId) return undefined;
    const ref = prediction.track.observations.find(ref => ref.frameId === frame.frameId);
    return frame.observation.candidates.find(candidate => candidate.id === ref?.candidateId);
  };
  const positionOf = (mark: DraftMark) => {
    const contact = mark.state !== 'confirmed' && candidateFor(mark)?.cam05?.contact;
    return contact ? originalToPreview(image, rect, contact) : mark.point && paperToPreview(image, rect, mark.point);
  };
  const selectedHere = selected && visibleMarks.includes(selected);
  const selectedPosition = selectedHere ? positionOf(selected) : null;
  if (zoomed) {
    const focus = selectedPosition ?? { x: size.width / 2, y: size.height / 2 };
    rect.x = size.width / 2 - (focus.x - rect.x) * 2.5;
    rect.y = size.height / 2 - (focus.y - rect.y) * 2.5;
    rect.width *= 2.5;
    rect.height *= 2.5;
  }
  const originalRect = { ...rect };
  if (editing === 'view') {
    rect.x = size.width / 2 + (rect.x - size.width / 2) * transform.scale + transform.x;
    rect.y = size.height / 2 + (rect.y - size.height / 2) * transform.scale + transform.y;
    rect.width *= transform.scale; rect.height *= transform.scale;
  }
  function applyView(from: Point, to: Point, ratio: number) {
    const old = transformRef.current;
    const min = zoomed ? .4 : 1;
    const scale = Math.max(min, Math.min(zoomed ? 3.2 : 8, old.scale * ratio));
    const k = scale / old.scale;
    const cx = size.width / 2, cy = size.height / 2;
    const x = to.x - cx - (from.x - cx - old.x) * k;
    const y = to.y - cy - (from.y - cy - old.y) * k;
    // Keep at least a portion of the frame on screen.
    const limitX = Math.max(0, originalRect.width * scale / 2);
    const limitY = Math.max(0, originalRect.height * scale / 2);
    const next = { scale, x: Math.max(-limitX, Math.min(limitX, x)), y: Math.max(-limitY, Math.min(limitY, y)) };
    transformRef.current = next; setTransform(next);
  }
  function fingerCenter(points: Point[]) {
    const a = points[0], b = points[1];
    return { point: b ? { x: (a.x+b.x)/2, y: (a.y+b.y)/2 } : a,
      distance: b ? Math.hypot(a.x-b.x,a.y-b.y) : 0 };
  }
  const selectedCandidate = candidateFor(selected);
  const shownAxes = selected ? [selectedCandidate] : cam05
    ? visibleMarks.filter(mark => !mark.point && mark.state !== 'confirmed').map(candidateFor) : [];
  const axes = shownAxes.flatMap(candidate => {
    if (!candidate || selected?.point || candidate.cam05?.contact) return [];
    const [a, b] = candidate.axis.map(point => originalToPreview(image, rect, point));
    return a && b ? [{ id: candidate.id, a, b }] : [];
  });
  const showEvidence = !imageError && ((!cam05 && !paper) || imageLoaded);
  const editable = editing !== 'view' && calibration.quality === 'usable' && showEvidence;
  const rawRegion = selectedCandidate?.cam05?.region;
  const region = selectedHere && !preview && selected.state !== 'confirmed'
    ? rawRegion?.map(point => originalToPreview(image, rect, point)) ??
      (calibration.quality === 'usable' ? selected.region?.map(point => paperToPreview(image, rect, point)) : undefined)
    : undefined;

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
    if (editing === 'view' && event.button === 0) {
      const position = local(event);
      if (!fingers.current.size) { viewMoved.current = false; viewStart.current = position; }
      else viewMoved.current = true;
      fingers.current.set(event.pointerId, position);
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (event.button !== 0 || gesture.current || (!editable && !onSelect)) return;
    const position = local(event);
    if (!previewToPaper(image, rect, position)) return;
    if (editing !== 'add' && onSelect) {
      const nearest = visibleMarks.map(mark => ({ mark, point: positionOf(mark) }))
        .filter(item => item.point && item.mark.id !== selected?.id)
        .sort((a,b) => Math.hypot(a.point!.x-position.x,a.point!.y-position.y)-Math.hypot(b.point!.x-position.x,b.point!.y-position.y))[0];
      if (nearest?.point && Math.hypot(nearest.point.x-position.x,nearest.point.y-position.y) <= 17) { onSelect(nearest.mark.id); return; }
    }
    if (!editable) return;
    const center = editing === 'move' && selectedHere && positionOf(selected);
    const offset = center && Math.hypot(center.x - position.x, center.y - position.y) <= 22
      ? { x: center.x - position.x, y: center.y - position.y } : { x: 0, y: 0 };
    gesture.current = { id: event.pointerId, origin: position, offset, moved: false, rect };
    event.currentTarget.setPointerCapture(event.pointerId);
    setPreview({ x: position.x + offset.x, y: position.y + offset.y });
  }

  function move(event: PointerEvent<HTMLDivElement>, done: boolean) {
    if (editing === 'view' && fingers.current.has(event.pointerId)) {
      const before = fingerCenter([...fingers.current.values()]);
      const position = local(event);
      fingers.current.set(event.pointerId, position);
      const after = fingerCenter([...fingers.current.values()]);
      if (fingers.current.size > 1 || viewStart.current && Math.hypot(position.x-viewStart.current.x, position.y-viewStart.current.y) > 5)
        viewMoved.current = true;
      if (!done && viewMoved.current) applyView(before.point, after.point, before.distance > 0 && after.distance > 0 ? after.distance / before.distance : 1);
      if (done) {
        fingers.current.delete(event.pointerId);
        if (!fingers.current.size && !viewMoved.current && onSelect) {
          const nearest = visibleMarks.map(mark => ({ mark, point: positionOf(mark) }))
            .filter(item => item.point && item.mark.id !== selected?.id)
            .sort((a,b) => Math.hypot(a.point!.x-position.x,a.point!.y-position.y)-Math.hypot(b.point!.x-position.x,b.point!.y-position.y))[0];
          if (nearest?.point && Math.hypot(nearest.point.x-position.x,nearest.point.y-position.y) <= 22) onSelect(nearest.mark.id);
        }
      }
      return;
    }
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
  function cancelPointer(event: PointerEvent<HTMLDivElement>) { fingers.current.delete(event.pointerId); clear(); }

  return <div ref={surface} className="vision-frame" data-testid="vision-photo" data-editing={editable || undefined}
    onPointerDown={start} onPointerMove={event => move(event, false)} onPointerUp={event => move(event, true)}
    onPointerCancel={cancelPointer} onLostPointerCapture={cancelPointer}
    onWheel={event => { if (editing === 'view') {
      const box = event.currentTarget.getBoundingClientRect();
      const p = { x: event.clientX-box.left, y: event.clientY-box.top };
      applyView(p,p,Math.exp(-event.deltaY * .0025));
    } }}> 
    {imageError ? <p role="status">Кадр недоступен. Попадания можно поправить на мишени.</p>
      : <img alt="Кадр мишени" src={frame.url} draggable={false} onError={() => setImageError(true)}
        onLoad={() => setImageLoaded(true)}
        style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }} />}
    {!imageError && calibration.quality !== 'usable' && <p className="vision-unregistered" role="status">Кадр для просмотра. Отметки доступны на мишени.</p>}
    {showEvidence && (calibration.quality === 'usable' || cam05) && <>
      {axes.length > 0 && <svg className="vision-frame-region" aria-label="Предполагаемая ось древка" role="img">
        {axes.map(({ id, a, b }) => <line key={id} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
          stroke="#ffcb62" strokeWidth={selected ? 3 : 2} strokeDasharray="5 3" />)}
      </svg>}
      {region && region.every(point => point !== null) && <svg className="vision-frame-region" aria-hidden="true">
        <polygon points={region.map(point => `${point!.x},${point!.y}`).join(' ')} />
      </svg>}
      <PhotoCallouts width={size.width} height={size.height} hideScores={hideScores} marks={visibleMarks.flatMap(mark => {
        const active = mark.id === selected?.id;
        const point = active && editing === 'move' && preview ? preview : positionOf(mark);
        return point ? [{ id: mark.id, point, selected: active || currentRound?.has(mark.id), score: scoreFor?.(mark), number: mark.number,
          uncertain: mark.state === 'conflict' || mark.state === 'provisional' }] : [];
      })} />
      {!onlySelected && cam05?.unassigned.map(item => {
        const position = originalToPreview(image, rect, item.point);
        return position && <span key={item.id} className="vision-photo-mark vision-unassigned-mark"
          role="img" aria-label="Видимый контакт без привязки" style={{ left: position.x, top: position.y }}>◇</span>;
      })}
      {editing === 'add' && preview && <span className="vision-photo-mark" aria-hidden="true" data-selected
        style={{ left: preview.x, top: preview.y }}>+</span>}
    </>}
  </div>;
}
