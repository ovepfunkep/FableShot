import { useLayoutEffect, useRef, useState } from 'react';
import { accentForeground, DEFAULT_THEME_ACCENT, isThemeAccent } from './web-theme.ts';
import { appStorage } from './app-storage.ts';
import type { CSSProperties, ReactNode, PointerEvent as ReactPointerEvent } from 'react';
import { DEFAULT_TARGET, getTargetProfile, isOnTargetInput, lineCutScore, markTargetPoint, MISS_RING_WIDTH, outerRadius, scorePoint, shaftRadius, scoringRing, spotOffsets, spotPoint, targetInput, zoneColor } from './target.ts';
import type { Point, Shot, TargetSpec, TargetSpot } from './target.ts';
import { clampTargetZoom, MAX_TARGET_ZOOM, MovableTargetZoom, TargetZoom } from './TargetZoom.tsx';
import { useTrainingPreferences } from './TrainingPreferences.tsx';
import { AIM_SPEED_SETTING, DEFAULT_SHOT_MOTION_STYLE, LENS_ZOOM_SETTING, lensShaftGuideScale } from './preferences.ts';
import type { LensShaftGuide, TrainingPreferences } from './preferences.ts';
import type { ShotMotionEvent } from './ShotMotion.tsx';
import { Icon } from './TrainingChrome.tsx';

type Size = { width: number; height: number };
type View = { zoom: number; x: number; y: number };
type ZoomScope = 'training' | 'editor';
type Aim = { point: Point; spot?: TargetSpot; screen: Point };
type AimAnchor = { position: Point; point: Point; screen: Point };
type AimMovement = { anchor: AimAnchor; last: AimAnchor; contact: string | null;
  contactSince: number; slowUntil: number; slowed: boolean };
type Gesture = { pointers: Map<number, Point>; multi: boolean; timer: number | null;
  aim: { id: number; origin: Point; startsOnFace: boolean; movement: AimMovement | null } | null;
  touchTap: { id: number; origin: Point; startedAt: number } | null;
  pan: { id: number; origin: Point; firstTap: (() => void) | null } | null;
  blocked: { id: number; origin: Point } | null };

const initialView: View = { zoom: 1, x: 0, y: 0 };
const AIM_SPEED = 1.92;
const RING_AIM_SPEED_FACTOR = .5;
const RING_CONTACT_MS = 500;
const RING_RELEASE_MS = 1000;
const TAP_SLOP = 8;
const DOUBLE_TAP_MS = 240;
const DOUBLE_TAP_DISTANCE = 32;
const LENS_WIDTH = 264;
const LENS_HEIGHT = 236;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const radiusOf = (size: Size) => Math.max(1, Math.min(size.width, size.height) * .44);

const zoomKey = (scope: ZoomScope) => `app.fableshot.target-zoom.${scope}.v1` as const;

function initialTargetView(scope?: ZoomScope): View {
  if (scope) {
    try {
      const zoom = Number(appStorage.getItem(zoomKey(scope)));
      if (Number.isFinite(zoom) && zoom >= 1 && zoom <= MAX_TARGET_ZOOM) return { ...initialView, zoom };
    } catch { /* The target remains usable without local storage. */ }
  }
  return initialView;
}

function circle(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
}

function paintShaftDiamond(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, points: number) {
  ctx.beginPath();
  ctx.moveTo(x, y - size);
  ctx.lineTo(x + size, y);
  ctx.lineTo(x, y + size);
  ctx.lineTo(x - size, y);
  ctx.closePath();
  ctx.fillStyle = zoneColor(points);
  ctx.fill();
  if (points === 3 || points === 4) {
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = Math.min(.7, size / 3);
    ctx.stroke();
  }
}

function paintFace(ctx: CanvasRenderingContext2D, center: Point, radius: number, spec: TargetSpec, showMissRing = false) {
  const profile = getTargetProfile(spec.profileId)!;
  if (showMissRing) {
    circle(ctx, center.x, center.y, radius * (outerRadius(spec) + MISS_RING_WIDTH));
    ctx.fillStyle = '#536052';
    ctx.fill();
    ctx.strokeStyle = '#758175';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  for (const zone of [...profile.zones].reverse()) {
    circle(ctx, center.x, center.y, radius * zone.outerRadius);
    ctx.fillStyle = zoneColor(zone.points);
    ctx.fill();
    ctx.strokeStyle = '#30352c';
    ctx.lineWidth = 0.75;
    ctx.stroke();
  }
}

function paintWithSelection(selectedIndex: number | null | undefined, paint: (color: string) => void) {
  if (selectedIndex == null) {
    paint(DEFAULT_THEME_ACCENT);
    return;
  }
  const root = document.documentElement;
  const readColor = () => {
    const value = root.style.getPropertyValue('--action').trim();
    return isThemeAccent(value) ? value : DEFAULT_THEME_ACCENT;
  };
  let color = readColor();
  paint(color);
  // Canvas doesn't repaint itself when the CSS tokens change.
  const observer = new MutationObserver(() => {
    const next = readColor();
    if (next !== color) {
      color = next;
      paint(color);
    }
  });
  observer.observe(root, { attributes: true, attributeFilter: ['style'] });
  return () => observer.disconnect();
}

function strokeSelection(ctx: CanvasRenderingContext2D, color: string) {
  ctx.strokeStyle = accentForeground(color);
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.stroke();
}

function paintSeries(ctx: CanvasRenderingContext2D, center: Point, radius: number, spec: TargetSpec,
  shots: readonly (Shot | null)[], selectedIndex?: number | null, realArrowDiameter = spec.shaftDiameterMm,
  neutralMarks = false, selectionColor: string = DEFAULT_THEME_ACCENT) {
  const profile = getTargetProfile(spec.profileId)!;
  for (const offset of spotOffsets(profile)) paintFace(ctx, { x: center.x, y: center.y + offset * radius }, radius, spec, true);

  function paintShot(shot: Shot, index: number, selected: boolean) {
    const local = shot.point ?? shot.missPoint;
    if (!local) return;
    const position = spotPoint(local, shot.spot);
    const x = center.x + position.x * radius;
    const y = center.y + position.y * radius;
    const lineCut = !neutralMarks && lineCutScore(shot, spec);
    if (realArrowDiameter && !shot.missPoint) {
      const footprint = radius * realArrowDiameter / spec.diameterMm;
      if (selected) {
        circle(ctx, x, y, Math.max(8, footprint + 3));
        strokeSelection(ctx, selectionColor);
      }
      circle(ctx, x, y, footprint);
      ctx.fillStyle = '#14200d';
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = Math.min(1, footprint / 2);
      ctx.stroke();
      if (lineCut) paintShaftDiamond(ctx, x, y, footprint * .75, shot.points);
      return;
    }
    if (selected) {
      circle(ctx, x, y, 13);
      ctx.fillStyle = '#101510';
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    circle(ctx, x, y, 9);
    ctx.fillStyle = shot.missPoint ? '#536052' : '#14200d';
    ctx.fill();
    if (selected) strokeSelection(ctx, selectionColor);
    else {
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
    }
    if (lineCut) paintShaftDiamond(ctx, x, y, 7, shot.points);
    ctx.fillStyle = lineCut && (shot.points <= 2 || shot.points >= 5) ? '#14200d' : '#fff';
    ctx.font = lineCut ? '700 9px system-ui' : '700 11px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(index + 1), x, y);
  }
  shots.forEach((shot, index) => { if (shot && index !== selectedIndex) paintShot(shot, index, false); });
  const selected = selectedIndex == null ? null : shots[selectedIndex];
  if (selected && selectedIndex != null) paintShot(selected, selectedIndex, true);
}

function canvasContext(canvas: HTMLCanvasElement, width: number, height: number) {
  const ratio = Math.min(window.devicePixelRatio || 1, 3);
  const pixelWidth = Math.max(1, Math.round(width * ratio));
  const pixelHeight = Math.max(1, Math.round(height * ratio));
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  const ctx = canvas.getContext('2d');
  ctx?.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx?.clearRect(0, 0, width, height);
  return ctx;
}

export function TargetPreview({ profileId }: { profileId: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const profile = getTargetProfile(profileId)!;
    const ctx = canvas.current && canvasContext(canvas.current, 48, 48);
    if (ctx) for (const offset of spotOffsets(profile)) paintFace(ctx, { x: 24, y: 24 + offset * (profile.vertical ? 13 : 22) }, profile.vertical ? 13 : 22, {
      profileId, diameterMm: profile.diameters[0] ?? 400, shaftDiameterMm: 6,
    });
  }, [profileId]);
  return <canvas ref={canvas} className="target-preview" aria-hidden="true" />;
}

type AimPreferences = Pick<TrainingPreferences, 'aimSpeedPercent' | 'lensZoomPercent' | 'slowAimOnRing'>;

function Lens({ aim, baseRadius, spec, shots, selectedIndex, realArrowDiameter, lensShaftGuide, preferences }: {
  aim: Aim; baseRadius: number; spec: TargetSpec; shots: readonly (Shot | null)[];
  selectedIndex?: number | null; realArrowDiameter?: number; lensShaftGuide?: LensShaftGuide;
  preferences: Pick<TrainingPreferences, 'lensZoomPercent' | 'hideScores'>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const hit = isOnTargetInput(aim.point, spec) ? scorePoint(aim.point, spec) : { code: '—', points: 0 };
  const scale = Number(document.documentElement.style.getPropertyValue('--app-scale')) || 1;
  const fit = Math.max(.1, Math.min(1, (window.innerWidth / scale - 18) / LENS_WIDTH,
    (window.innerHeight / scale - 54) / LENS_HEIGHT));
  const width = LENS_WIDTH * fit;
  const height = LENS_HEIGHT * fit;
  const radius = baseRadius * (preferences.lensZoomPercent ?? LENS_ZOOM_SETTING.default) / 100 / scale;
  const shaft = radius * shaftRadius(spec);
  const guideScale = lensShaftGuideScale(lensShaftGuide);
  useLayoutEffect(() => paintWithSelection(selectedIndex, selectionColor => {
    const ctx = canvas.current && canvasContext(canvas.current, width, height);
    if (!ctx) return;
    const point = spotPoint(aim.point, aim.spot);
    const center = { x: width / 2 - point.x * radius, y: height / 2 - point.y * radius };
    paintSeries(ctx, center, radius, spec, shots, selectedIndex, realArrowDiameter, preferences.hideScores, selectionColor);
    if (guideScale > 1) {
      ctx.save();
      ctx.setLineDash([4, 3]);
      circle(ctx, width / 2, height / 2, shaft * guideScale);
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#152016';
      ctx.stroke();
      ctx.lineWidth = 1.3;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
      ctx.restore();
    }
    circle(ctx, width / 2, height / 2, shaft);
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#152016';
    ctx.stroke();
    ctx.lineWidth = 1.3;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
  }), [aim, radius, shaft, guideScale, spec, shots, selectedIndex, realArrowDiameter, width, height, preferences.hideScores]);
  const left = clamp(aim.screen.x / scale - width / 2 - 1, 8, Math.max(8, window.innerWidth / scale - width - 10));
  const top = Math.max(8, aim.screen.y / scale - height - 28);
  const zone = zoneColor(hit.points);
  const color = hit.points <= 4 ? '#edf5ed' : hit.points <= 6 ? '#76d2ff' : hit.points <= 8 ? '#ff8d7d' : zone;
  const scoreStyle = { '--lens-zone': zone, color, fontSize: width * .125 } as CSSProperties;
  return <div className="lens" data-testid="lens" data-shaft-guide-scale={guideScale}
    data-lens-zoom={preferences.lensZoomPercent ?? LENS_ZOOM_SETTING.default} aria-hidden="true" style={{ left, top, width: width + 2 }}>
    <canvas ref={canvas} className="lens-canvas" style={{ height }} />
    {!preferences.hideScores && <div className="lens-score" style={scoreStyle}><strong>{hit.code}</strong></div>}
  </div>;
}

export function TargetBoard({ shots, inputEnabled, onShot, selectedIndex, onBlockedTap, onOpenLensSettings, panOnly = false, spec = DEFAULT_TARGET, zoomScope, realArrowDiameter, lensShaftGuide, feedback, ringFeedback, removed, showZoom = true, spotNavigation, onOpenGuide, highlightGuide = false, accessory, aimPreferences }: {
  shots: readonly (Shot | null)[]; inputEnabled: boolean; onShot: (shot: Shot, screenPoint: Point) => void;
  selectedIndex?: number | null; onBlockedTap?: () => void; onOpenLensSettings?: () => void;
  spec?: TargetSpec;
  panOnly?: boolean;
  zoomScope?: ZoomScope;
  realArrowDiameter?: number;
  lensShaftGuide?: LensShaftGuide;
  feedback?: ShotMotionEvent;
  ringFeedback?: { id: number; shot: Shot };
  removed?: { id: number; shot: Shot };
  showZoom?: boolean;
  spotNavigation?: { spot: TargetSpot | null; onSpot: (spot: TargetSpot | null) => void; disabled?: boolean };
  onOpenGuide?: () => void;
  highlightGuide?: boolean;
  accessory?: ReactNode;
  aimPreferences?: AimPreferences;
}) {
  const { preferences: storedPreferences } = useTrainingPreferences();
  const preferences = { ...storedPreferences, ...aimPreferences };
  const aimSpeed = AIM_SPEED * (preferences.aimSpeedPercent ?? AIM_SPEED_SETTING.default) / 100;
  const surface = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [view, setView] = useState(() => initialTargetView(zoomScope));
  const viewRef = useRef(view);
  const focusedView = useRef(false);
  const movedManually = useRef(false);
  const [aim, setAim] = useState<Aim | null>(null);
  const gesture = useRef<Gesture>({ pointers: new Map(), aim: null, multi: false, timer: null,
    touchTap: null, pan: null, blocked: null });
  const pendingTap = useRef<{ timer: number; origin: Point; deliver: () => void } | null>(null);
  const actions = useRef({ inputEnabled, panOnly, onShot, onBlockedTap });
  useLayoutEffect(() => { actions.current = { inputEnabled, panOnly, onShot, onBlockedTap }; });
  const profile = getTargetProfile(spec.profileId)!;
  const baseRadius = profile.vertical ? Math.max(1, Math.min(size.width / 1.32, size.height / 3.8)) : radiusOf(size);
  const focusedSpot = profile.vertical ? spotNavigation?.spot ?? null : null;
  const extent = outerRadius(spec) + MISS_RING_WIDTH;

  useLayoutEffect(() => {
    if (!size.width || !size.height) return;
    if (focusedSpot === null && !focusedView.current) return;
    const zoom = clampTargetZoom(Math.min(size.width - 92, size.height - 24) / (2 * extent * baseRadius));
    const next = focusedSpot === null ? initialTargetView(zoomScope)
      : { zoom, x: 0, y: -spotOffsets(profile)[focusedSpot] * baseRadius * zoom };
    focusedView.current = focusedSpot !== null;
    movedManually.current = false;
    viewRef.current = next;
    setView(next);
  }, [focusedSpot, size, extent, baseRadius, profile, zoomScope]);

  useLayoutEffect(() => {
    const element = surface.current!;
    function measure() {
      const { width, height } = element.getBoundingClientRect();
      setSize({ width, height });
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    const track = gesture.current;
    function finishTapOutsideTarget(event: PointerEvent) {
      const tap = pendingTap.current;
      if (!tap || event.composedPath().includes(element)) return;
      window.clearTimeout(tap.timer);
      pendingTap.current = null;
      tap.deliver();
    }
    document.addEventListener('pointerdown', finishTapOutsideTarget, true);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', finishTapOutsideTarget, true);
      if (track.timer !== null) window.clearTimeout(track.timer);
      if (pendingTap.current) window.clearTimeout(pendingTap.current.timer);
      pendingTap.current = null;
    };
  }, []);

  useLayoutEffect(() => paintWithSelection(selectedIndex, selectionColor => {
    if (!size.width || !size.height || !canvas.current) return;
    const ctx = canvasContext(canvas.current, size.width, size.height);
    if (!ctx) return;
    const radius = baseRadius * view.zoom;
    const center = { x: size.width / 2 + view.x, y: size.height / 2 + view.y };
    paintSeries(ctx, center, radius, spec, shots, selectedIndex, realArrowDiameter, preferences.hideScores, selectionColor);
  }), [size, view, shots, selectedIndex, spec, realArrowDiameter, baseRadius, preferences.hideScores]);

  function changeView(zoom: number, x: number, y: number) {
    const limit = baseRadius * (panOnly || movedManually.current || focusedView.current ? zoom : zoom - 1);
    const verticalLimit = limit * (profile.vertical ? 1.8 : 1);
    const next = { zoom, x: clamp(x, -limit, limit), y: clamp(y, -verticalLimit, verticalLimit) };
    viewRef.current = next;
    setView(next);
  }

  function rememberZoom() {
    if (!zoomScope || focusedView.current) return;
    try {
      const zoom = viewRef.current.zoom;
      void appStorage.updateView(zoomKey(zoomScope), () => String(zoom))?.catch(() => {});
    }
    catch { /* Continue with the in-memory zoom when storage is unavailable. */ }
  }

  function local(event: ReactPointerEvent<HTMLDivElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function normalized(point: Point): Point {
    const current = viewRef.current;
    const radius = baseRadius * current.zoom;
    return { x: (point.x - size.width / 2 - current.x) / radius,
      y: (point.y - size.height / 2 - current.y) / radius };
  }

  function aimedPoint(position: Point, anchor: AimAnchor, slowed: boolean): Point {
    const outer = outerRadius(spec) + MISS_RING_WIDTH;
    const verticalOuter = outer + spotOffsets(profile).at(-1)!;
    function steer(delta: number, from: number, limit: number, finger: number, screenSize: number) {
      const towardsEnd = delta > 0;
      const distanceToEdge = towardsEnd ? limit - from : from + limit;
      const travel = towardsEnd ? screenSize - finger : finger;
      // Use the unzoomed radius so aiming stays fast at 8×. Near a screen edge,
      // increase gain only in the direction with too little room to reach the target edge.
      const gain = Math.max(aimSpeed / baseRadius, distanceToEdge / Math.max(1, travel - 2));
      return from + delta * gain * (slowed ? RING_AIM_SPEED_FACTOR : 1);
    }
    return {
      x: steer(position.x - anchor.position.x, anchor.point.x, outer, anchor.screen.x, window.innerWidth),
      y: steer(position.y - anchor.position.y, anchor.point.y, verticalOuter, anchor.screen.y, window.innerHeight),
    };
  }

  function clearAim() {
    const track = gesture.current;
    if (track.timer !== null) window.clearTimeout(track.timer);
    track.timer = null;
    track.aim = null;
    setAim(null);
  }

  function advanceAim(position: Point, movement: AimMovement, screen: Point, now: number): Point {
    if (preferences.slowAimOnRing === false) return aimedPoint(position, movement.anchor, false);
    const slowed = now < movement.slowUntil ||
      (movement.contact !== null && (movement.slowed || now - movement.contactSince >= RING_CONTACT_MS));
    if (slowed !== movement.slowed) {
      // Apply the new gain only to movement after the last recorded aim point.
      movement.anchor = movement.last;
      movement.slowed = slowed;
    }
    const aimPoint = aimedPoint(position, movement.anchor, slowed);
    const { point, spot } = targetInput(aimPoint, profile);
    const radialDistance = Math.hypot(point.x, point.y);
    const shaft = shaftRadius(spec);
    const ring = profile.zones.find(zone => Math.abs(radialDistance - zone.outerRadius) <= shaft);
    const contact = ring ? `${spot ?? 0}:${ring.outerRadius}` : null;
    if (contact !== movement.contact) {
      if (movement.contact !== null && slowed) movement.slowUntil = now + RING_RELEASE_MS;
      movement.contact = contact;
      movement.contactSince = now;
    }
    movement.last = { position, point: aimPoint, screen };
    return aimPoint;
  }

  function showAim(position: Point, movement: AimMovement) {
    const rect = surface.current?.getBoundingClientRect();
    if (!rect) return;
    const screen = { x: rect.left + position.x, y: rect.top + position.y };
    const { point, spot } = targetInput(advanceAim(position, movement, screen, performance.now()), profile);
    setAim({ point, spot, screen });
  }

  function beginAim(anchor: AimAnchor, position: Point): AimMovement {
    const movement = { anchor, last: anchor, contact: null, contactSince: 0, slowUntil: 0, slowed: false };
    showAim(position, movement);
    return movement;
  }

  function start(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !size.width) return;
    const track = gesture.current;
    const position = local(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    track.pointers.set(event.pointerId, position);
    if (track.pointers.size > 1) {
      track.multi = true;
      track.blocked = null;
      track.touchTap = null;
      const firstTap = track.pan?.firstTap;
      track.pan = null;
      clearAim();
      firstTap?.();
      return;
    }
    track.multi = false;
    track.blocked = null;
    const first = pendingTap.current;
    if (first) {
      window.clearTimeout(first.timer);
      pendingTap.current = null;
      if (event.pointerType === 'touch' && !panOnly && distance(first.origin, position) <= DOUBLE_TAP_DISTANCE) {
        track.pan = { id: event.pointerId, origin: position, firstTap: first.deliver };
        return;
      }
      first.deliver();
    }
    track.touchTap = event.pointerType === 'touch' && !panOnly
      ? { id: event.pointerId, origin: position, startedAt: event.timeStamp } : null;
    const startsOnFace = isOnTargetInput(targetInput(normalized(position), profile).point, spec);
    if (!inputEnabled || panOnly) {
      if (startsOnFace && onBlockedTap) track.blocked = { id: event.pointerId, origin: position };
      return;
    }
    const id = event.pointerId;
    track.aim = { id, origin: position, startsOnFace, movement: null };
    track.timer = window.setTimeout(() => {
      track.timer = null;
      const current = track.pointers.get(id);
      const rect = surface.current?.getBoundingClientRect();
      if (!current || !rect || track.multi || track.aim?.id !== id) return;
      track.touchTap = null;
      const anchor = { position: current, point: normalized(current),
        screen: { x: rect.left + current.x, y: rect.top + current.y } };
      track.aim.movement = beginAim(anchor, current);
    }, 115);
  }

  function move(event: ReactPointerEvent<HTMLDivElement>) {
    const track = gesture.current;
    const previous = track.pointers.get(event.pointerId);
    if (!previous) return;
    const position = local(event);
    if (track.touchTap && distance(position, track.touchTap.origin) > TAP_SLOP) track.touchTap = null;
    if (track.blocked && distance(position, track.blocked.origin) > TAP_SLOP) track.blocked = null;
    const before = [...track.pointers.values()];
    track.pointers.set(event.pointerId, position);
    const current = viewRef.current;
    if (before.length >= 2) {
      const after = [...track.pointers.values()];
      const from = midpoint(before[0], before[1]);
      const to = midpoint(after[0], after[1]);
      const zoom = clampTargetZoom(current.zoom * distance(after[0], after[1]) / Math.max(1, distance(before[0], before[1])));
      const ratio = zoom / current.zoom;
      changeView(zoom, to.x - size.width / 2 - (from.x - size.width / 2 - current.x) * ratio,
        to.y - size.height / 2 - (from.y - size.height / 2 - current.y) * ratio);
    } else if (!track.multi) {
      const pan = track.pan;
      if (pan?.id === event.pointerId) {
        let from = previous;
        if (pan.firstTap) {
          if (distance(position, pan.origin) <= TAP_SLOP) return;
          pan.firstTap = null;
          from = pan.origin;
        }
        movedManually.current = true;
        changeView(current.zoom, current.x + position.x - from.x, current.y + position.y - from.y);
        return;
      }
      let panFrom = previous;
      if (track.aim?.id === event.pointerId) {
        const { movement, origin, startsOnFace } = track.aim;
        if (movement) { showAim(position, movement); return; }
        if (startsOnFace && distance(position, origin) > 0) {
          if (track.timer !== null) window.clearTimeout(track.timer);
          track.timer = null;
          track.touchTap = null;
          const rect = event.currentTarget.getBoundingClientRect();
          const immediateAnchor = { position: origin, point: normalized(origin),
            screen: { x: rect.left + origin.x, y: rect.top + origin.y } };
          track.aim.movement = beginAim(immediateAnchor, position);
          return;
        }
        if (distance(position, origin) <= TAP_SLOP) return;
        // A quick drag from outside the face still pans the zoomed view.
        panFrom = origin;
        clearAim();
      }
      if (panOnly || current.zoom > 1) {
        changeView(current.zoom, current.x + position.x - panFrom.x, current.y + position.y - panFrom.y);
      }
    }
  }

  function end(event: ReactPointerEvent<HTMLDivElement>, commit: boolean) {
    const track = gesture.current;
    if (!track.pointers.has(event.pointerId)) return;
    const position = local(event);
    const aiming = track.aim;
    const pan = track.pan?.id === event.pointerId ? track.pan : null;
    const tap = track.touchTap;
    const touchTap = commit && tap?.id === event.pointerId && event.timeStamp - tap.startedAt < DOUBLE_TAP_MS
      && distance(position, tap.origin) <= TAP_SLOP;
    const shouldScore = commit && inputEnabled && !panOnly && !track.multi && aiming?.id === event.pointerId
      && (aiming.startsOnFace || aiming.movement !== null);
    const movement = aiming?.movement;
    const aimPoint = movement
      ? advanceAim(position, movement, { x: event.clientX, y: event.clientY }, performance.now())
      : normalized(position);
    const { point, spot } = targetInput(aimPoint, profile);
    const view = viewRef.current;
    const bounds = event.currentTarget.getBoundingClientRect();
    const screenPoint = { x: bounds.left + size.width / 2 + view.x + aimPoint.x * baseRadius * view.zoom,
      y: bounds.top + size.height / 2 + view.y + aimPoint.y * baseRadius * view.zoom };
    const shouldSuggest = commit && !inputEnabled && !track.multi && track.blocked?.id === event.pointerId
      && distance(position, track.blocked.origin) <= TAP_SLOP && isOnTargetInput(point, spec);
    track.pointers.delete(event.pointerId);
    if (track.pointers.size === 0) {
      if (track.multi) rememberZoom();
      clearAim();
      track.multi = false;
      track.blocked = null;
      track.touchTap = null;
      track.pan = null;
    }
    if (pan) {
      if (!pan.firstTap) return;
      pan.firstTap();
      if (!commit || distance(position, pan.origin) > TAP_SLOP) return;
    }
    const shot = shouldScore || pan ? markTargetPoint(point, spec) : null;
    const deliver = () => {
      const current = actions.current;
      if (shot && current.inputEnabled && !current.panOnly) current.onShot(spot === undefined ? shot : { ...shot, spot }, screenPoint);
      else if ((shouldSuggest || pan && isOnTargetInput(point, spec)) && !current.inputEnabled) current.onBlockedTap?.();
    };
    if (touchTap) {
      const timer = window.setTimeout(() => {
        pendingTap.current = null;
        deliver();
      }, DOUBLE_TAP_MS);
      pendingTap.current = { timer, origin: position, deliver };
    } else deliver();
  }

  function zoomBy(factor: number) {
    const current = viewRef.current;
    const zoom = clampTargetZoom(current.zoom * factor);
    changeView(zoom, current.x * zoom / current.zoom, current.y * zoom / current.zoom);
    rememberZoom();
  }

  function resetZoom() {
    if (focusedSpot !== null && spotNavigation) {
      spotNavigation.onSpot(null);
      return;
    }
    movedManually.current = false;
    changeView(1, 0, 0);
    rememberZoom();
  }

  const Zoom = zoomScope ? MovableTargetZoom : TargetZoom;
  const marked = feedback && !feedback.cleanSeries ? shots[feedback.index] : undefined;
  const flash = marked?.point && spotPoint(marked.point, marked.spot);
  const removedPoint = removed?.shot.point ?? removed?.shot.missPoint;
  const ghost = removedPoint && spotPoint(removedPoint, removed?.shot.spot);
  const markerStyle = (point: Point) => ({ left: size.width / 2 + view.x + point.x * baseRadius * view.zoom,
    top: size.height / 2 + view.y + point.y * baseRadius * view.zoom });
  const goldFlash = feedback?.points === 10 && (feedback.firstTen || (preferences.shotMotionStyle ?? DEFAULT_SHOT_MOTION_STYLE) === 'cards');
  const ring = ringFeedback && scoringRing(profile, ringFeedback.shot.code);
  const ringRadius = baseRadius * view.zoom;
  const ringCenter = markerStyle(spotPoint({ x: 0, y: 0 }, profile.vertical ? ringFeedback?.shot.spot : undefined));
  return <section className="target-stage" aria-label="Отметка попаданий">
    <div ref={surface} className="target-surface" data-testid="target" data-target-profile={spec.profileId} data-focused-spot={focusedSpot ?? undefined}
      data-slow-aim={aimPreferences ? preferences.slowAimOnRing !== false : undefined}
      onPointerDown={start} onPointerMove={move} onPointerUp={event => end(event, true)}
      onPointerCancel={event => end(event, false)} onLostPointerCapture={event => end(event, false)}>
      <canvas ref={canvas} role="img" aria-label="Мишень для отметки попаданий" />
      {ring && ringFeedback && size.width > 0 && size.height > 0 && <svg key={'ring-' + ringFeedback.id}
        className="target-ring-glow" data-testid="target-ring-glow" data-score={ringFeedback.shot.code}
        data-spot={ringFeedback.shot.spot} aria-hidden="true" focusable="false"
        viewBox={`0 0 ${size.width} ${size.height}`}>
        <circle cx={ringCenter.left} cy={ringCenter.top}
          r={ringRadius * (ring.outer + ring.inner) / 2}
          strokeWidth={ringRadius * (ring.outer - ring.inner)}
          fill="none" stroke={ring.points <= 2 ? '#f5bc50' : '#fff8e4'} />
      </svg>}
      {feedback && flash && <span key={'flash-' + feedback.id} className={goldFlash ? 'target-ten-wave' : 'target-shot-pulse'}
        data-testid={goldFlash ? 'target-ten-wave' : 'target-shot-pulse'} aria-hidden="true"
        style={markerStyle(flash)} />}
      {removed && ghost && <span key={'removed-' + removed.id} className="removed-shot-ghost" aria-hidden="true" style={markerStyle(ghost)} />}
    </div>
    {showZoom && <Zoom zoom={view.zoom} onStep={zoomBy} onReset={resetZoom} {...(zoomScope ? { onOpenLensSettings } : {})} />}
    {onOpenGuide && <button type="button" className="target-guide-button" aria-label="Гайд по мишени" data-highlight={highlightGuide || undefined} onClick={onOpenGuide}>
      <Icon name="helpCircle" />{highlightGuide && <span>Гайд</span>}
    </button>}
    {profile.vertical && spotNavigation && <div className="target-spot-navigation" role="group" aria-label="Пятно светофора">
      <button type="button" aria-label="Мишень выше" disabled={spotNavigation.disabled || focusedSpot === 0}
        onClick={() => spotNavigation.onSpot(((focusedSpot ?? 1) - 1) as TargetSpot)}><Icon name="up" /></button>
      <button type="button" aria-label="Мишень ниже" disabled={spotNavigation.disabled || focusedSpot === 2}
        onClick={() => spotNavigation.onSpot(((focusedSpot ?? 1) + 1) as TargetSpot)}><Icon name="down" /></button>
    </div>}
    {accessory}
    {aim && inputEnabled && !panOnly && <Lens aim={aim} baseRadius={baseRadius * view.zoom} spec={spec} shots={shots}
      selectedIndex={selectedIndex} realArrowDiameter={realArrowDiameter} lensShaftGuide={lensShaftGuide} preferences={preferences} />}
  </section>;
}

export function LensTestTarget({ onAchievement, lensShaftGuide, aimPreferences }: {
  onAchievement?: (id: 'APP12' | 'APP14') => void; lensShaftGuide?: LensShaftGuide; aimPreferences?: AimPreferences;
} = {}) {
  const { preferences } = useTrainingPreferences();
  const initial = useRef({ speed: preferences.aimSpeedPercent, zoom: preferences.lensZoomPercent });
  const trail = useRef<number[]>([]);
  const [shots, setShots] = useState<Shot[]>([]);
  return <section className="lens-settings-preview" aria-label="Тестовая мишень" data-testid="lens-settings-preview">
    <h2>Тестовая мишень</h2>
    <p>Удерживай и веди палец, чтобы проверить лупу. Пробные попадания видны только здесь.</p>
    <TargetBoard shots={shots} inputEnabled showZoom={false} lensShaftGuide={lensShaftGuide} aimPreferences={aimPreferences} onShot={shot => {
      setShots([shot]);
      if (!onAchievement) return;
      if (initial.current.speed !== preferences.aimSpeedPercent || initial.current.zoom !== preferences.lensZoomPercent) onAchievement('APP12');
      trail.current = [...trail.current.slice(-2), shot.points];
      if (trail.current.join(',') === '10,9,10') onAchievement('APP14');
    }} />
  </section>;
}
