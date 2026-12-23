import { useLayoutEffect, useRef, useState } from 'react';
import type { historyOutlineSegments } from './score-appearance.ts';

export function HistoryScoreBorder({ segments }: { segments: ReturnType<typeof historyOutlineSegments> }) {
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0, radius: 0 });
  useLayoutEffect(() => {
    const element = svg.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth, height = element.clientHeight;
      const radius = parseFloat(getComputedStyle(element.parentElement!).borderTopLeftRadius) || 0;
      setSize(old => old.width === width && old.height === height && old.radius === radius ? old : { width, height, radius });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const inset = 1.25, width = Math.max(0, size.width - 2*inset), height = Math.max(0, size.height - 2*inset);
  const radius = Math.max(0, Math.min(size.radius - inset, width/2, height/2));
  const x = inset, y = inset, right = x+width, bottom = y+height, center = x+width/2;
  const perimeter = 2*(width+height-4*radius)+2*Math.PI*radius;
  const path = `M ${center} ${y} H ${right-radius} A ${radius} ${radius} 0 0 1 ${right} ${y+radius} V ${bottom-radius} A ${radius} ${radius} 0 0 1 ${right-radius} ${bottom} H ${x+radius} A ${radius} ${radius} 0 0 1 ${x} ${bottom-radius} V ${y+radius} A ${radius} ${radius} 0 0 1 ${x+radius} ${y} H ${center} Z`;
  let offset = 0;
  return <svg ref={svg} className="history-score-border" aria-hidden="true" data-testid="history-score-border">
    {width > 0 && height > 0 && segments.map(segment => {
      const span = segment.share * perimeter;
      const stroke = Math.min(2.4, span*.45);
      const gap = Math.min(4.5, span*.3);
      const spacing = gap + stroke;
      const dash = span - spacing;
      const start = offset + spacing/2;
      offset += span;
      return <path key={segment.score} d={path} pathLength={perimeter} fill="none"
        stroke={segment.color} strokeWidth={stroke} strokeLinecap="round"
        strokeDasharray={segments.length > 1 ? `${dash} ${perimeter-dash}` : undefined}
        strokeDashoffset={segments.length > 1 ? -start : undefined}
        data-score={segment.score} data-share={segment.share} />;
    })}
  </svg>;
}
