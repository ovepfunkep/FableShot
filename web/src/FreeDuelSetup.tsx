import { useState } from 'react';
import { BottomSheet } from './BottomSheet.tsx';
import type { DiaryEntry } from './persistence.ts';
import type { FreeDuel } from './free-duel.ts';
import type { Sparring } from './competition-practice.ts';
import { Icon } from './TrainingChrome.tsx';

export function FreeDuelSetup({
  initial,
  entries,
  active,
  room,
  start,
  onClose,
}: {
  initial: FreeDuel;
  entries: readonly DiaryEntry[];
  active?: Sparring;
  room?: () => void;
  start: (request: FreeDuel) => Promise<boolean>;
  onClose: () => void;
}) {
  const [request, setRequest] = useState(initial);
  const [joining, setJoining] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const recent = new Map<string, Sparring>();
  history: for (const entry of entries)
    for (const m of [...(entry.practice.sparrings ?? [])].reverse()) {
      if (
        !m.opponent ||
        m.active ||
        m.teamMatch ||
        m.competitive ||
        !m.opponent.toLowerCase().includes(request.name.toLowerCase())
      )
        continue;
      const key = m.opponentId ?? m.id;
      if (!recent.has(key)) recent.set(key, m);
      if (recent.size >= 4) break history;
    }
  async function submit() {
    if (busy) return;
    if (joining && room) {
      room();
      return;
    }
    setBusy(true);
    try {
      if (!(await start(request))) setError('Не удалось начать дуэль. Проверь комплект и условия тренировки.');
    } catch {
      setError('Не удалось начать дуэль. Проверь текущую серию.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <BottomSheet title="Свободная дуэль" onClose={onClose} onDismissRequest={() => !busy} tag="cup-spar" startAtTop>
      <div className="cup-data">
        {active ? (
          <>
            <small>Дуэль уже идёт</small>
            <h2>{active.opponent || 'Соперник'}</h2>
          </>
        ) : (
          <>
            <h2>С кем стреляем?</h2>
            {room && (
              <div className="cup-tabs">
                <button type="button" aria-pressed={!joining} onClick={() => setJoining(false)}>
                  Один телефон
                </button>
                <button type="button" aria-pressed={joining} onClick={() => setJoining(true)}>
                  В одном зале
                </button>
              </div>
            )}
            {!joining && (
              <>
                <label>
                  Имя соперника
                  <input
                    maxLength={120}
                    value={request.name}
                    placeholder="Можно указать позже"
                    onChange={(e) => setRequest({ ...request, name: e.target.value, id: undefined })}
                  />
                </label>
                <div className="cup-tabs">
                  <button
                    type="button"
                    aria-pressed={request.format === 'sets'}
                    onClick={() => setRequest({ ...request, format: 'sets' })}
                  >
                    Сеты
                  </button>
                  <button
                    type="button"
                    aria-pressed={request.format === 'total'}
                    onClick={() => setRequest({ ...request, format: 'total' })}
                  >
                    Сумма
                  </button>
                </div>
              </>
            )}
          </>
        )}
        <button type="button" className="primary" disabled={busy} onClick={() => void submit()}>
          {active ? 'Продолжить дуэль' : joining ? 'Открыть комнату' : 'Начать спарринг'}
        </button>
        {error && <p role="alert">{error}</p>}
        {!joining &&
          !active &&
          [...recent].slice(0, 4).map(([key, m]) => (
            <button
              type="button"
              className="cup-row"
              key={key}
              onClick={() => setRequest({ ...request, name: m.opponent, id: m.opponentId })}
            >
              {m.opponent}
              <Icon name="right" />
            </button>
          ))}
      </div>
    </BottomSheet>
  );
}
