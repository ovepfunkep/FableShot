import { useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import type { SeriesPhoto } from './gallery.ts';
import { spotPoint } from './target.ts';
import type { Shot } from './target.ts';
import { PhotoCallouts } from './PhotoCallouts.tsx';
import { paperToPreview } from './vision/geometry.ts';

export function SeriesPhotoView({ photo, shots, view, hideScores, interactive = false }: {
  photo: SeriesPhoto; shots: readonly Shot[]; view: 'original' | 'processed'; hideScores?: boolean; interactive?: boolean;
}) {
  const geometry = photo.geometry;
  const width = interactive ? 320 : 224;
  const height = geometry ? width * geometry.crop.height / geometry.crop.width : 360;
  const marks = view === 'processed' && geometry ? shots.flatMap((shot, index) => {
    const contact = shot.point ?? shot.missPoint;
    const point = contact && paperToPreview(geometry, {x: 0, y: 0, width, height}, spotPoint(contact, shot.spot));
    return point ? [{ id: String(index), point, score: shot.code === 'X' ? 'X' : shot.points, number: shot.physicalArrowNumber }] : [];
  }) : [];
  const [pose, setPose] = useState({scale: 1, x: 0, y: 0});
  const current = useRef(pose);
  const pointers = useRef(new Map<number, {x: number; y: number}>());
  const center = () => {
    const [a,b] = [...pointers.current.values()];
    return !a ? null : b ? { x:(a.x+b.x)/2, y:(a.y+b.y)/2, spread:Math.hypot(a.x-b.x,a.y-b.y) } : {...a,spread:0};
  };
  function transform(from: {x:number;y:number}, to: {x:number;y:number}, factor: number, element: HTMLElement) {
    const old = current.current, box = element.getBoundingClientRect();
    const scale = Math.max(1,Math.min(6,old.scale * factor));
    const k = scale / old.scale;
    const x = to.x - box.left - box.width/2 - (from.x - box.left - box.width/2 - old.x) * k;
    const y = to.y - box.top - box.height/2 - (from.y - box.top - box.height/2 - old.y) * k;
    const cx = box.width * (scale-1)/2, cy = box.height * (scale-1)/2;
    const next = {scale,x:Math.max(-cx,Math.min(cx,x)),y:Math.max(-cy,Math.min(cy,y))};
    current.current = next; setPose(next);
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    const before = center()!;
    pointers.current.set(event.pointerId, {x:event.clientX,y:event.clientY});
    const after = center()!;
    transform(before,after,before.spread > 0 && after.spread > 0 ? after.spread/before.spread : 1,event.currentTarget);
  }
  return <div style={{position:'relative',width:'fit-content',
    ...(geometry && !interactive && { width: '100%', maxHeight: '100%', aspectRatio: width / height }),
    maxWidth:geometry && interactive ? `min(100%, ${100 * width / height}cqh)` : geometry ? `${Math.min(100, 75 * width / height)}%` : '100%',margin:'0 auto',
    overflow:'hidden',touchAction:interactive ? 'none' : undefined}} data-testid="saved-series-photo"
    onPointerDown={interactive ? event => {
      if (event.button !== 0) return;
      pointers.current.set(event.pointerId,{x:event.clientX,y:event.clientY});
      event.currentTarget.setPointerCapture(event.pointerId);
    } : undefined}
    onPointerMove={interactive ? move : undefined}
    onPointerUp={event => pointers.current.delete(event.pointerId)}
    onPointerCancel={event => pointers.current.delete(event.pointerId)}
    onLostPointerCapture={event => pointers.current.delete(event.pointerId)}
    onWheel={interactive ? event => {
      const p={x:event.clientX,y:event.clientY};
      transform(p,p,Math.exp(-event.deltaY*.0025),event.currentTarget);
    } : undefined}
    onDoubleClick={interactive ? event => {
      const p={x:event.clientX,y:event.clientY};
      transform(p,p,pose.scale > 1 ? 1/pose.scale : 2,event.currentTarget);
    } : undefined}>
    <div style={{position:'relative',transform:`translate(${pose.x}px,${pose.y}px) scale(${pose.scale})`}}>
      <img className="gallery-editor-photo" draggable={false} style={{display:'block',maxWidth:'100%',height:'auto',maxHeight:geometry ? undefined : interactive ? '100cqh' : '55dvh',width:geometry ? '100%' : 'auto'}} src={photo.jpeg} alt="Фотография мишени" />
      {marks.length > 0 && <PhotoCallouts marks={marks} width={width} height={height} hideScores={hideScores} />}
    </div>
  </div>;
}

export type SeriesPhotoMode = 'original' | 'processed' | 'target';
const SERIES_PHOTO_KEY = 'app.fableshot.series-photo-mode.v1';
export function loadSeriesPhotoMode(): SeriesPhotoMode {
  try {
    const mode = localStorage.getItem(SERIES_PHOTO_KEY);
    if (mode === 'original' || mode === 'target' || mode === 'processed') return mode;
  } catch { /* use the default without persistent storage */ }
  return 'processed';
}
export function saveSeriesPhotoMode(mode: SeriesPhotoMode) {
  try { localStorage.setItem(SERIES_PHOTO_KEY, mode); } catch { /* current selection still applies */ }
}
export function SeriesPhotoSwitch({mode,onMode}: {mode: SeriesPhotoMode; onMode: (mode: SeriesPhotoMode) => void}) {
  const options = [['original','Оригинал'],['processed','Обработка'],['target','Мишень']] as const;
  return <div className="gallery-segments" aria-label="Вид серии">{options.map(([key,label]) =>
    <button type="button" key={key} aria-pressed={mode === key} onClick={() => onMode(key)}>{label}</button>)}</div>;
}
