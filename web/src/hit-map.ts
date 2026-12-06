import type { Point, Shot, TargetSpec } from './target.ts';
import { acceptsDiameter, getTargetProfile, lineCutScore, scorePoint, spotPoint } from './target.ts';

export const HIT_MAP_GRID_SIZE = 24;
export type HitMarker = Point & { lineCut?: number };

function hasHitPoint(shot: Shot): shot is Shot & { point: Point } {
  return shot.points > 0 && shot.missPoint === undefined && !!shot.point &&
    Number.isFinite(shot.point.x) && Number.isFinite(shot.point.y);
}

export function knownHitPoints(shots: readonly Shot[], layout = false): Point[] {
  return shots.filter(hasHitPoint).map(({ point, spot }) => layout ? spotPoint(point, spot) : point);
}

export function knownHitMarkers(shots: readonly Shot[], spec: TargetSpec, layout = false): HitMarker[] {
  return shots.filter(hasHitPoint).map(shot => {
    const point = layout ? spotPoint(shot.point, shot.spot) : shot.point;
    const lineCut = lineCutScore(shot, spec);
    return lineCut === null ? point : { ...point, lineCut };
  });
}

export function knownMissPoints(shots: readonly Shot[], layout = false): Point[] {
  return shots.flatMap(({ points, point, missPoint, spot }) => points === 0 && point === null && missPoint &&
    Number.isFinite(missPoint.x) && Number.isFinite(missPoint.y) ? [layout ? spotPoint(missPoint, spot) : missPoint] : []);
}

/** Bound only the plotted markers; all original points remain in geometry and scores. */
export function boundedMapMarkers<T extends Point>(points: readonly T[], limit: number): readonly T[] {
  if (!Number.isSafeInteger(limit) || limit < 1) return [];
  if (points.length <= limit) return points;
  return Array.from({ length: limit }, (_, index) => points[Math.floor((index + .5) * points.length / limit)]);
}

export function hitCentroid(points: readonly Point[]): Point | null {
  if (!points.length) return null;
  const sum = points.reduce((total, point) => ({ x: total.x + point.x, y: total.y + point.y }), { x: 0, y: 0 });
  return { x: sum.x / points.length, y: sum.y / points.length };
}

const distanceSquared = (a: Point, b: Point) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const cross = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

function hullHalf(points: readonly Point[]) {
  const half: Point[] = [];
  for (const point of points) {
    while (half.length >= 2 && cross(half[half.length - 2], half[half.length - 1], point) <= 0) half.pop();
    half.push(point);
  }
  return half.slice(0, -1);
}

export function maximumSpread(shots: readonly Shot[], diameterMm: number): number | null {
  if (!Number.isFinite(diameterMm) || diameterMm <= 0) return null;
  const points = knownHitPoints(shots);
  if (points.length < 2) return null;
  let maximum = 0;
  if (points.length <= 200) {
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) maximum = Math.max(maximum, distanceSquared(points[i], points[j]));
    }
  } else {
    const sorted = points.sort((a, b) => a.x - b.x || a.y - b.y)
      .filter((point, index, all) => index === 0 || point.x !== all[index - 1].x || point.y !== all[index - 1].y);
    if (sorted.length < 2) return 0;
    const hull = [...hullHalf(sorted), ...hullHalf([...sorted].reverse())];
    let opposite = 1;
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i], b = hull[(i + 1) % hull.length];
      while (cross(a, b, hull[(opposite + 1) % hull.length]) > cross(a, b, hull[opposite])) {
        opposite = (opposite + 1) % hull.length;
      }
      const next = hull[(opposite + 1) % hull.length];
      maximum = Math.max(maximum, distanceSquared(a, hull[opposite]), distanceSquared(b, hull[opposite]),
        distanceSquared(a, next), distanceSquared(b, next));
    }
  }
  return Math.sqrt(maximum) * diameterMm / 2;
}

export function hitGeometry(shots: readonly Shot[], diameterMm: number): {
  known: number;
  rmsMm: number | null;
  shiftMm: number;
} | null {
  if (!Number.isFinite(diameterMm) || diameterMm <= 0) return null;
  const points = knownHitPoints(shots);
  const center = hitCentroid(points);
  if (!center) return null;

  const radiusMm = diameterMm / 2;
  const squaredDistances = points.reduce((sum, point) =>
    sum + (point.x - center.x) ** 2 + (point.y - center.y) ** 2, 0);
  return {
    known: points.length,
    rmsMm: points.length >= 3 ? radiusMm * Math.sqrt(squaredDistances / points.length) : null,
    shiftMm: radiusMm * Math.hypot(center.x, center.y),
  };
}

/**
 * Translate every recorded arrow by the same vector, using the original
 * scored-hit centroid (the map's existing offset reference).
 * No prediction is made when the recorded score cannot be reproduced.
 */
export function centeredGroup(shots: readonly Shot[], spec: TargetSpec): {
  points: HitMarker[];
  misses: Point[];
  score: number;
  actual: number;
  delta: number;
} | null {
  const profile = getTargetProfile(spec.profileId);
  if (!profile || !acceptsDiameter(profile, spec.diameterMm) ||
    !Number.isFinite(spec.shaftDiameterMm) || spec.shaftDiameterMm < 1 || spec.shaftDiameterMm > 20) return null;
  const positions: Point[] = [];
  const hits: Point[] = [];
  let actual = 0;
  for (const shot of shots) {
    if (shot.points === 0 ? shot.point !== null : shot.missPoint !== undefined) return null;
    const point = shot.points > 0 ? shot.point : shot.missPoint;
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
      scorePoint(point, spec).points !== shot.points) return null;
    positions.push(point);
    if (shot.points > 0) hits.push(point);
    actual += shot.points;
  }
  if (hits.length < 3) return null;
  const center = hitCentroid(hits)!;
  const points: HitMarker[] = [], misses: Point[] = [];
  let score = 0;
  for (const point of positions) {
    const shifted = { x: point.x - center.x, y: point.y - center.y };
    const result = scorePoint(shifted, spec);
    score += result.points;
    if (result.points > 0) {
      const lineCut = lineCutScore({ ...result, point: shifted }, spec);
      points.push(lineCut === null ? shifted : { ...shifted, lineCut });
    } else misses.push(shifted);
  }
  return { points, misses, score, actual, delta: score - actual };
}

export function hitMapLimit(points: readonly Point[], minimum = 1.15): number {
  return points.reduce((limit, { x, y }) => Number.isFinite(x) && Number.isFinite(y)
    ? Math.max(limit, Math.max(Math.abs(x), Math.abs(y)) + .1) : limit, minimum);
}

export function hitDensity(points: readonly Point[], limit: number) {
  const cells = new Map<number, { column: number; row: number; count: number }>();
  const axisCell = (value: number) =>
    Math.min(HIT_MAP_GRID_SIZE - 1, Math.max(0, Math.floor((value + limit) / (2 * limit) * HIT_MAP_GRID_SIZE)));

  let peak = 0;
  for (const point of points) {
    const column = axisCell(point.x);
    const row = axisCell(point.y);
    const index = row * HIT_MAP_GRID_SIZE + column;
    const existing = cells.get(index);
    const cell = existing ?? { column, row, count: 0 };
    if (!existing) cells.set(index, cell);
    cell.count += 1;
    peak = Math.max(peak, cell.count);
  }
  return { cells: [...cells.values()], peak };
}
