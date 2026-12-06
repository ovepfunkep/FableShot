import './important-note-marker.css';

export function ImportantNoteIcon({ size = 17, x, y, active }: { size?: number; x?: number; y?: number; active?: boolean }) {
  return <svg className="important-note-glyph" data-active={active} x={x} y={y} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    {active && <path d="M9 16v-1.1c0-1-.5-1.7-1.2-2.4a5.8 5.8 0 1 1 8.4 0c-.7.7-1.2 1.4-1.2 2.4V16H9Z" fill="currentColor" />}
    <path d="M9 16v-1.1c0-1-.5-1.7-1.2-2.4a5.8 5.8 0 1 1 8.4 0c-.7.7-1.2 1.4-1.2 2.4V16H9Zm0 3h6m-5 3h4M2 9h1.5m17 0H22M4 3l1.2 1.2m13.6 0L20 3"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}

export function ImportantNoteMarker({ x, y, distance, label, testId, selected, onSelect }: {
  x: number; y: number; distance: number; label: string; testId: string; selected: boolean; onSelect: () => void;
}) {
  const hitWidth = Math.max(1, Math.min(24, 2 * distance - 2));
  const radius = Math.max(2.5, Math.min(7, distance - 4));
  const iconSize = radius * 11 / 7;
  return <g className="important-note-marker" role="button" tabIndex={0} aria-label={label} aria-pressed={selected} data-testid={testId}
    onClick={onSelect}
    onKeyDown={event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      onSelect();
    }}>
    <rect x={x - hitWidth / 2} y={y - 12} width={hitWidth} height={24} className="important-note-hit" />
    <circle cx={x} cy={y} r={radius} className="important-note-dot" />
    <ImportantNoteIcon size={iconSize} x={x - iconSize / 2} y={y - iconSize / 2} active={selected} />
  </g>;
}
