import { useState } from 'react';
import { BottomSheet, useConfirmation } from './BottomSheet.tsx';
import { bracket, downstream } from './arena.ts';
import type { Match } from './arena-bracket.ts';
import type { DuelCard, Side } from './arena-scoring.ts';
import { duelInput, pairing, roster, undoArrow } from './arena-organizer.ts';
import { ExitForm, ScorePad, exits } from './ArenaInput.tsx';
import type { Controls } from './ArenaInput.tsx';
import { conditionsLabel } from './ArenaSetup.tsx';

const statusText = { bye: 'BYE · Проход без боя', pending: 'Ждём результаты', ready: 'Ввести счёт',
  'in-progress': 'Продолжить', complete: 'Завершён', walkover: 'Техническая победа' };

function stageName(m: Match) {
  return m.stage === 'bronze' ? 'За бронзу' : m.stage === 'final' ? 'Финал'
    : m.field === 4 ? 'Полуфиналы' : '1/' + (m.field / 2) + ' финала';
}

export function ArenaBracket(controls: Controls) {
  const { state } = controls;
  const [selected, setSelected] = useState('');
  const { matches } = bracket(state);
  const name = roster(state);
  const rounds = new Map<string, Match[]>();
  for (const match of matches) {
    const stage = stageName(match);
    if (!rounds.has(stage)) rounds.set(stage, []);
    rounds.get(stage)!.push(match);
  }
  const current = matches.find(m => m.id === selected);
  const seeded = state.phase === 'seeded';
  const decision = [...state.audit].reverse().find(entry => entry.event.type === 'seed')?.event;
  return <section className="arena-stack">
    <h2>Сетка · {state.seeds.length} участников</h2>
    <details>
      <summary>Порядок посева</summary>
      {decision?.type === 'seed' && decision.decision.method !== 'qualification' && <p>{decision.decision.reason}</p>}
      <ol>{state.seeds.map(id => <li key={id}>{name(id)}</li>)}</ol>
    </details>
    <div className="arena-bracket">
      {Array.from(rounds, ([stage, group]) => <section key={stage} className="arena-stage">
        <h3>{stage}</h3>
        {group.map(match => {
          const score = match.record?.score;
          const card = match.record?.card;
          const playable = !seeded && match.players.every(Boolean);
          return <button key={match.id} type="button" className="arena-match" data-testid={'arena-' + match.id}
            disabled={!playable} onClick={() => setSelected(match.id)}>
            <small>{match.id} · {seeded && match.status === 'ready' ? 'Пара готова' : statusText[match.status]}</small>
            {match.players.map((id, i) => <span className="arena-line" key={i} data-winner={!!id && id === match.winner}>
              <strong>{id ? name(id) : match.sources ? (match.stage === 'bronze' ? 'Проигравший ' : 'Победитель ') + match.sources[i] : 'BYE'}</strong>
              {score && <span>{score.setPoints && <b>{score.setPoints[i]} · </b>}{score.totals[i]}</span>}
              {id && id === match.winner && <b aria-label="Победитель">✓</b>}
            </span>)}
            {score && <small>{score.setPoints ? 'Сеты · Очки' : 'Сумма очков'}</small>}
            {card?.shootOff && <small>Перестрелка · {card.shootOff.join(' / ')}{card.closest && ' · Ближе к центру'}</small>}
          </button>;
        })}
      </section>)}
    </div>
    {current && <MatchEditor {...controls} match={current} matches={matches} close={() => setSelected('')} />}
  </section>;
}

function MatchEditor({ state, send, busy, error, match, matches, close }: Controls & {
  match: Match; matches: Match[]; close: () => void;
}) {
  const address = pairing(match);
  const { players } = address;
  const name = roster(state);
  const target = state.config.duelConditions!;
  const saved = match.record?.card ?? { ends: [] };
  const [card, setCard] = useState<DuelCard>(saved);
  const [correcting, setCorrecting] = useState(false);
  const [correction, setCorrection] = useState('');
  const [invalidate, setInvalidate] = useState(false);
  const [reason, setReason] = useState('');
  const [closest, setClosest] = useState<Side | null>(null);
  const { score, add, side, number } = duelInput(state, card);
  const { ask, confirmation } = useConfirmation();
  const dirty = JSON.stringify(card) !== JSON.stringify(saved);
  const affected = correcting ? downstream(matches, match.id) : [];
  const walkover = match.record?.walkover;
  const absent = new Set(state.records.flatMap(record => record.matchId !== match.id && record.walkover &&
    players.includes(record.walkover.loser) && !affected.includes(record.matchId) ? [record.walkover.loser] : []));
  const open = state.phase === 'matches' && (!match.winner || correcting);
  const canShoot = open && !absent.size;
  const extra = score.status === 'shoot-off';
  const winner = score.winner === null ? null : players[score.winner];

  async function save() {
    const updated = await send(correcting ? { type: 'correct-match', ...address, card, reason: correction.trim(),
      ...(invalidate && { invalidate: true as const }) } : { type: 'score', ...address, card });
    if (updated && (winner || correcting)) close();
  }

  return <BottomSheet title={stageName(match) + ' · ' + match.id} tag="arena-match-editor" onClose={close}
    onDismissRequest={() => {
      if (busy) return false;
      if (dirty) ask({ title: 'Закрыть без сохранения ввода?', action: 'Не сохранять', accept: close });
      return !dirty;
    }}>
    {confirmation}
    <fieldset className="arena-stack arena-content" disabled={busy}>
      <small>{conditionsLabel(target)}</small>
      <div className="tournament-fields">
        {players.map((id, i) => <section className="arena-side" key={id}
          data-active={canShoot && (score.status === 'incomplete' || extra) && i === side}>
          <strong>{name(id)}</strong>
          <b>{score.setPoints && `Сеты ${score.setPoints[i]} · `}{score.totals[i]} очк.</b>
          {card.ends.map((end, n) => <small key={n}>{n + 1}. {end[i].join(' ') || '—'} · {score.endTotals[n][i]}</small>)}
          {card.shootOff && <b>Перестрелка · {card.shootOff[i] ?? '—'}</b>}
        </section>)}
      </div>
      {card.closest && <p>Ближе к центру · {name(players[card.closest.side])} · {card.closest.reason}</p>}
      {walkover && !correcting && <p>{name(walkover.loser)} · {exits[walkover.status]} · {walkover.reason}</p>}
      {match.winner && !correcting && <strong>Победитель · {name(match.winner)}</strong>}
      {state.phase === 'matches' && match.winner && !correcting &&
        <button className="arena-action" onClick={() => setCorrecting(true)}>Исправить результат</button>}
      {canShoot && <>
        {(score.status === 'incomplete' || extra) && <>
          <strong aria-live="polite">{extra ? 'Перестрелка' : 'Серия ' + number} · {name(players[side])}</strong>
          <ScorePad target={target} add={arrow => setCard(add(arrow))} />
        </>}
        {score.status === 'closest' && <div className="tournament-form">
          <strong>Равные очки. Чья стрела ближе к центру?</strong>
          {players.map((id, i) => <button key={id} className="arena-action" aria-pressed={closest === i}
            onClick={() => setClosest(i as Side)}>{name(id)}</button>)}
          <label>Основание решения<input value={reason} onChange={e => setReason(e.target.value)} /></label>
          <button className="arena-action" disabled={closest === null || !reason.trim()} onClick={() => {
            if (closest !== null) setCard({ ...card, closest: { side: closest, reason: reason.trim() } });
          }}>Применить решение</button>
        </div>}
        <div className="arena-line">
          <button className="text-action" disabled={!card.ends.length} onClick={() => {
            setCard(undoArrow(card)); setReason(''); setClosest(null);
          }}>{card.closest ? 'Отменить решение' : 'Убрать стрелу'}</button>
          {dirty && <button className="text-action" onClick={() => setCard(saved)}>Отменить ввод</button>}
        </div>
        {correcting && <div className="tournament-form">
          <label>Причина исправления<input value={correction} onChange={e => setCorrection(e.target.value)} /></label>
          {!!affected.length && <label className="arena-check"><input type="checkbox" checked={invalidate}
            onChange={e => setInvalidate(e.target.checked)} />Сбросить зависимые матчи · {affected.join(', ')}</label>}
        </div>}
        {(dirty || correcting && walkover) && <button className="primary"
          disabled={correcting && (!correction.trim() || !!affected.length && !invalidate)} onClick={save}>
          {winner ? 'Подтвердить победу · ' + name(winner) : 'Сохранить ход матча'}
        </button>}
      </>}
      {open && absent.size > 0 && <p role="alert">{absent.size === 1
        ? 'Снятый участник не может стрелять. Подтверди техническое поражение.'
        : 'Оба участника сняты. Требуется отдельное решение клуба.'}</p>}
      {open && !dirty && !correcting && players.map(id => (!absent.size || absent.size === 1 && absent.has(id)) &&
        <ExitForm key={id} label={'Техническое поражение · ' + name(id)}
          submit={async (status, reason) => {
            if (await send({ type: 'walkover', ...address, loser: id, status, reason })) close();
          }} />)}
      {error && <p role="alert">{error}</p>}
      <button className="arena-action" disabled={dirty} onClick={close}>К сетке</button>
    </fieldset>
  </BottomSheet>;
}
