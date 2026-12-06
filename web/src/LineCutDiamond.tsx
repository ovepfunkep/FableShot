import { zoneColor } from './target.ts';

export function LineCutDiamond({ x, y, radius, score }: { x: number; y: number; radius: number; score: number }) {
  return <path d={`M${x} ${y - radius} L${x + radius} ${y} ${x} ${y + radius} ${x - radius} ${y} Z`}
    fill={zoneColor(score)} stroke={score === 3 || score === 4 ? '#fff' : '#182018'}
    strokeWidth={radius * .19} pointerEvents="none" aria-hidden="true" data-testid="line-cut-diamond" />;
}
