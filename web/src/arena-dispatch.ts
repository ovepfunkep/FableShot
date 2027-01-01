import type { Club } from './arena-club.ts';

export type DrawMatch = { id: string; players: readonly (string | null)[]; winner: string | null };
export const isBronze = (id: string) => id === 'bronze' || id === 'Бронза';
export const fieldSize = (id: string) => isBronze(id) ? 2 : Number(id.split('-')[0].slice(1));
export function roundName(field: number, bronze = false) {
  if (field === 2) return bronze ? 'За медали' : 'Финал';
  return field === 4 ? 'Полуфиналы' : field === 8 ? 'Четвертьфиналы' : '1/' + field / 2 + ' финала';
}

// Keep progress segments in draw order even when the work queue prioritises disputes.
export function dispatch<T extends DrawMatch>(matches: readonly T[], attention: ReadonlySet<string>) {
  const stages = [...new Set(matches.map(m => fieldSize(m.id)))].sort((a,b) => b-a);
  const field = stages.find(n => matches.some(m => fieldSize(m.id) === n && !m.winner)) ?? 2;
  const round = matches.filter(m => fieldSize(m.id) === field);
  const live = matches.filter(m => !m.winner && m.players.every(Boolean));
  const waiting = matches.filter(m => !m.winner && m.players.includes(null));
  const closed = matches.filter(m => !!m.winner);
  return { stages, field, round, live: live.sort((a,b) => Number(attention.has(b.id)) - Number(attention.has(a.id))),
    waiting, closed, done: round.filter(m => m.winner).length, hasBronze: matches.some(m => isBronze(m.id)) };
}

export function clubAlerts(club: Club) {
  const ids = new Set(club.received?.filter(row => row.conflict).map(row => row.stage));
  const first = new Map<string,string>();
  for (const vote of club.votes ?? []) {
    const score = vote.score.join(':');
    if (first.has(vote.match) && first.get(vote.match) !== score) ids.add(vote.match);
    first.set(vote.match, score);
  }
  return ids;
}

// Standard and club draws both number a pair R<field>-<one-based position>.
export function feeder(id: string, side: number) {
  const pair = isBronze(id) ? 1 : Number(id.split('-')[1]);
  return 'R' + fieldSize(id) * 2 + '-' + ((pair - 1) * 2 + side + 1);
}

export function drawLayout(matches: readonly DrawMatch[]) {
  const first = Math.max(2, ...matches.map(m => fieldSize(m.id)));
  const width = 186, gap = 34, row = 132;
  const nodes = matches.map(match => {
    const field = fieldSize(match.id);
    const bronze = isBronze(match.id);
    const i = bronze ? 0 : Number(match.id.split('-')[1]) - 1;
    const step = row * first / field;
    return { id:match.id, x:Math.log2(first / field) * (width + gap), width,
      y:(i + .5) * step + (bronze ? row : 0), step, links:field > 2 && i % 2 === 0 };
  });
  return { nodes, width:Math.max(...nodes.map(n => n.x + width)) + 16,
    height:Math.max(row * first / 2, ...nodes.map(n => n.y + row / 2)) };
}
