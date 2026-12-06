import { packMosaicGroups } from './mosaic-layout.ts';
import { targetSpecForConditions } from './conditions.ts';
import type { Conditions } from './conditions.ts';
import { lineCutScore } from './target.ts';
import type { Shot } from './target.ts';

export type Zone = { score: number; count: number; label: string };
export const mosaicLimit = 120;
export const center = 110;
export const outer = 104;
export const inner = 58;

export function distributionLineCuts(series: readonly { conditions: Conditions; shots: readonly Shot[] }[]): number[] {
  const counts = Array<number>(11).fill(0);
  for (const { conditions, shots } of series) {
    const spec = targetSpecForConditions(conditions);
    for (const shot of shots) {
      if (lineCutScore(shot, spec) !== null) counts[shot.points]++;
    }
  }
  return counts;
}

export function mosaicLineCutTiles(cuts: number, count: number, tiles: number): number {
  if (!cuts || !count || !tiles) return 0;
  return Math.max(1, Math.round(cuts * tiles / count));
}

export function mosaicDiamond(x: number, y: number, side: number, score: number, labeled: boolean) {
  const cx = x + side * (labeled ? .81 : .5);
  const cy = y + side * (labeled ? .19 : .5);
  const radius = side * (labeled ? .13 : .2);
  const points: [number, number][] = [[cx, cy - radius], [cx + radius, cy], [cx, cy + radius], [cx - radius, cy]];
  return { points, color: score === 3 || score === 4 ? '#ffffff' : '#182018' };
}

export function distributionMosaic(zones: readonly Zone[], total: number) {
  const exact = total <= mosaicLimit;
  const extra = mosaicLimit - zones.length;
  let seen = 0;
  const weighted = zones.map(({ score, count }) => {
    const before = seen;
    seen += count;
    return { score, tiles: exact ? count : 1 + Math.round(extra * seen / total) - Math.round(extra * before / total) };
  });
  return packMosaicGroups(weighted);
}

export function ringLabels(zones: readonly Zone[], total: number) {
  let angle = -Math.PI / 2;
  const sectors = zones.map(zone => {
    const start = angle;
    angle += 2 * Math.PI * zone.count / total;
    const middle = (start + angle) / 2;
    const left = Math.cos(middle) < 0;
    const fontSize = Math.min(14, Math.floor((outer + inner) * (angle - start) / (2 * zone.label.length * .8)));
    return { ...zone, start, end: angle, middle, left, fontSize, y: center + Math.sin(middle) * (outer + 15) };
  });
  for (const left of [true, false]) {
    const side = sectors.filter(sector => sector.left === left).sort((a, b) => a.y - b.y);
    let limit = -8;
    for (const sector of side) {
      sector.y = Math.max(sector.y, limit);
      limit = sector.y + 16;
    }
    limit = 228;
    for (const sector of [...side].reverse()) {
      sector.y = Math.min(sector.y, limit);
      limit = sector.y - 16;
    }
  }
  return sectors;
}
