import { spotPoint, targetInput } from '../target.ts';
import type { Point, TargetSpot } from '../target.ts';
import type { FrameGeometry, Homography } from './contracts.ts';

type Size = { width: number; height: number };
type Rect = Size & Point;

export function project(matrix: Homography, { x, y }: Point): Point | null {
  const [a, b, c, d, e, f, g, h, i] = matrix;
  const w = g * x + h * y + i;
  const point = { x: (a * x + b * y + c) / w, y: (d * x + e * y + f) / w };
  return Number.isFinite(point.x) && Number.isFinite(point.y) ? point : null;
}

export function inverse(matrix: Homography): Homography | null {
  const [a, b, c, d, e, f, g, h, i] = matrix;
  const adjugate = [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g,
    c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d] as const;
  const determinant = a * adjugate[0] + b * adjugate[3] + c * adjugate[6];
  // The adjugate already gives the same projective transform as inverse / det.
  return Number.isFinite(determinant) && determinant !== 0 && adjugate.every(Number.isFinite) ? adjugate : null;
}

export function uprightSize({ width, height, orientation }: FrameGeometry): Size {
  return orientation === 90 || orientation === 270 ? { width: height, height: width } : { width, height };
}

function originalToUpright({ width, height, orientation }: FrameGeometry, { x, y }: Point): Point {
  switch (orientation) {
    case 90: return { x: height - y, y: x };
    case 180: return { x: width - x, y: height - y };
    case 270: return { x: y, y: width - x };
    default: return { x, y };
  }
}

function uprightToOriginal({ width, height, orientation }: FrameGeometry, { x, y }: Point): Point {
  switch (orientation) {
    case 90: return { x: y, y: height - x };
    case 180: return { x: width - x, y: height - y };
    case 270: return { x: width - y, y: x };
    default: return { x, y };
  }
}

export function contain(frame: Size, viewport: Size): Rect {
  const scale = Math.min(viewport.width / frame.width, viewport.height / frame.height);
  const width = frame.width * scale;
  const height = frame.height * scale;
  return { x: (viewport.width - width) / 2, y: (viewport.height - height) / 2, width, height };
}

function inside({ x, y }: Point, width: number, height: number) {
  return x >= 0 && x <= width && y >= 0 && y <= height;
}

export function previewToPaper(frame: FrameGeometry, rect: Rect, position: Point): Point | null {
  if (!frame.originalToPaper || rect.width <= 0 || rect.height <= 0) return null;
  const { crop } = frame;
  const x = position.x - rect.x;
  const y = position.y - rect.y;
  if (!inside({ x, y }, rect.width, rect.height)) return null;
  const original = uprightToOriginal(frame, {
    x: crop.x + x * crop.width / rect.width,
    y: crop.y + y * crop.height / rect.height,
  });
  if (!frame.spotMatrices) return project(frame.originalToPaper, original);
  let nearest: Point | null = null, distance = Infinity;
  frame.spotMatrices.forEach((matrix, index) => {
    const local = project(matrix, original);
    if (!local) return;
    const d = Math.hypot(local.x, local.y);
    if (d >= distance) return;
    const global = spotPoint(local, index as TargetSpot);
    if (targetInput(global, { vertical: true }).spot !== index) return;
    nearest = global;
    distance = d;
  });
  return nearest;
}

export function paperToPreview(frame: FrameGeometry, rect: Rect, point: Point): Point | null {
  const local = frame.spotMatrices ? targetInput(point, { vertical: true }) : { point };
  const transform = frame.spotMatrices?.[local.spot ?? 1] ?? frame.originalToPaper;
  const matrix = transform && inverse(transform);
  const original = matrix && project(matrix, local.point);
  if (!original || rect.width <= 0 || rect.height <= 0) return null;
  return originalToPreview(frame, rect, original);
}

export function originalToPreview(frame: FrameGeometry, rect: Rect, original: Point): Point | null {
  const upright = originalToUpright(frame, original);
  const { crop } = frame;
  const local = { x: upright.x - crop.x, y: upright.y - crop.y };
  if (!inside(local, crop.width, crop.height)) return null;
  return { x: rect.x + local.x * rect.width / crop.width, y: rect.y + local.y * rect.height / crop.height };
}
