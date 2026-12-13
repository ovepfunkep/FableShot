import { useState } from 'react';
import { scoreColor } from './score-appearance.ts';
import { SeriesResult } from './SeriesResult.tsx';
import { getTargetProfile } from './target.ts';
import type { Arena } from './arena.ts';
import type { LocalAction } from './arena-local.ts';
import type { Exit } from './arena-bracket.ts';
import type { ArenaConditions, Arrow } from './arena-scoring.ts';

export type Controls = {
  state: Arena;
  busy: boolean;
  error: string;
  send: (action: LocalAction) => Promise<Arena | null>;
};

export function SeriesLine({ number, arrows, total, target }: {
  number: number; arrows: readonly Arrow[]; total: number; target: ArenaConditions;
}) {
  const profile = getTargetProfile(target.targetProfileId)!;
  const shots = arrows.map(arrow => {
    const code = String(arrow);
    return { point: null, code, points: profile.zones.find(zone => zone.code === code)?.points ?? 0 };
  });
  return <div className="report-series">
    <SeriesResult number={number} shots={shots} score={String(total)} showHits />
  </div>;
}

export function ScorePad({ target, add }: { target: ArenaConditions; add: (arrow: Arrow) => void }) {
  const profile = getTargetProfile(target.targetProfileId)!;
  return <div className="arena-pad" aria-label="Оценка стрелы" role="group">
    {[...profile.zones, { code: 'M', points: 0 }].map(({ code, points }) =>
      <button key={code} type="button" data-score-ten={points === 10 || undefined}
        style={{ backgroundColor: scoreColor(points), color: [0, 3, 4].includes(points) ? '#fff' : '#111811' }}
        onClick={() => add(code === 'M' || code === 'X' ? code : points as Arrow)}>{code}</button>)}
  </div>;
}

export const exits = { DNS: 'Не стартовал', DNF: 'Не финишировал', withdrawn: 'Снят' };

export function ExitForm({ label, submit }: {
  label: string; submit: (status: Exit, reason: string) => void;
}) {
  const [status, setStatus] = useState<Exit>('DNS');
  const [reason, setReason] = useState('');
  return <details>
    <summary>{label}</summary>
    <form className="tournament-form" onSubmit={e => { e.preventDefault(); submit(status, reason.trim()); }}>
      <label>Статус<select value={status} onChange={e => setStatus(e.target.value as Exit)}>
        {Object.entries(exits).map(([id, title]) => <option value={id} key={id}>{title}</option>)}
      </select></label>
      <label>Причина<input required value={reason} onChange={e => setReason(e.target.value)} /></label>
      <button className="arena-action" disabled={!reason.trim()}>Подтвердить снятие</button>
    </form>
  </details>;
}
