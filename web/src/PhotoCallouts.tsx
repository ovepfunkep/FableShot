import { scoreColor } from './score-appearance.ts';
import type { Point } from './target.ts';

export type PhotoCallout = { id: string; point: Point; score?: number | string | null; number?: number; uncertain?: boolean; selected?: boolean };
export function layoutPhotoCallouts(marks: readonly PhotoCallout[], width: number, height: number) {
  const boxWidth = 34, boxHeight = 19;
  const placed: Point[] = [];
  return marks.filter(({ point: p }) => p.x >= 0 && p.y >= 0 && p.x <= width && p.y <= height).map(mark => {
    const { point: p } = mark;
    const clamp = (x: number, y: number) => ({
      x: Math.max(boxWidth / 2, Math.min(width - boxWidth / 2, x)),
      y: Math.max(boxHeight / 2, Math.min(height - boxHeight / 2, y)),
    });
    let best = clamp(p.x + 30, p.y - 20), cost = Infinity;
    for (const distance of [25, 43, 62, 82]) for (const [dx,dy] of [[1,-1],[-1,-1],[1,1],[-1,1],[0,-1],[0,1],[1,0],[-1,0]]) {
      const q = clamp(p.x + dx * distance, p.y + dy * distance);
      const overlaps = placed.filter(v => Math.abs(v.x-q.x) < boxWidth+3 && Math.abs(v.y-q.y) < boxHeight+3).length;
      const covers = marks.filter(({ point: v }) => Math.abs(v.x-q.x) < boxWidth/2+3 && Math.abs(v.y-q.y) < boxHeight/2+3).length;
      const next = overlaps * 1000 + covers * 1500 + Math.hypot(p.x-q.x, p.y-q.y);
      if (next < cost) { cost = next; best = q; }
    }
    placed.push(best); return { ...mark, label: best };
  });
}
function scoreColors(score: PhotoCallout['score'], uncertain: boolean | undefined, hidden: boolean) {
  if (hidden) return ['#192422','#fff'];
  if (uncertain) return ['#503613','#fff6db'];
  const n = score === 'X' ? 10 : Number(score);
  const value = Number.isFinite(n) ? n : 0;
  return [scoreColor(value), [0, 3, 4].includes(value) ? '#fff' : '#111811'];
}
export function PhotoCallouts({ marks, width, height, hideScores = false, showContactDot = true }: { marks: readonly PhotoCallout[]; width: number; height: number; hideScores?: boolean; showContactDot?: boolean }) {
  if (width < 35 || height < 20) return null;
  return <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} style={{position:'absolute',inset:0,width:'100%',height:'100%',pointerEvents:'none'}} data-testid="photo-callouts">
    {layoutPhotoCallouts(marks, width, height).map(mark => {
      const {x,y} = mark.point, label = mark.label;
      const hidden = hideScores && !mark.uncertain && !mark.number;
      const text = hideScores && !mark.uncertain ? '' : mark.uncertain ? (hideScores ? '?' : String(mark.score ?? '?')) : String(mark.score ?? '·');
      const [fill, foreground] = scoreColors(mark.score, mark.uncertain, hideScores);
      const outline = mark.selected ? '#b5ff79' : mark.uncertain ? '#ffd178' : '#fff';
      return <g key={mark.id} data-selected={mark.selected || undefined} data-conflict={mark.uncertain || undefined}>
        {!hidden && <><line x1={x} y1={y} x2={label.x} y2={label.y} stroke="#202522" strokeWidth="2.6" />
          <line x1={x} y1={y} x2={label.x} y2={label.y} stroke={outline} strokeWidth="1.25" />
          <rect x={label.x-17} y={label.y-9.5} width="34" height="19" rx="5" fill={fill} stroke={outline} strokeWidth={mark.selected ? 2 : 1} style={{ filter: 'drop-shadow(0 1px 2px #0008)' }} />
          <text x={label.x} y={label.y+.5} fill={foreground} textAnchor="middle" dominantBaseline="middle" fontSize={mark.number ? 10 : text.length > 3 ? 11 : 13} fontWeight="700">{text}{mark.number ? (text ? ' · ' : '№') + mark.number : ''}</text></>}
        {(showContactDot || hidden) && <circle cx={x} cy={y} r={mark.selected ? 4 : 3} fill={fill} stroke={outline} strokeWidth="1.5" />}
      </g>;
    })}
  </svg>;
}
