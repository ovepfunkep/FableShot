import { useState } from 'react';
import { BottomSheet, useConfirmation } from './BottomSheet.tsx';
import { qualification } from './arena.ts';
import { scoreSeries } from './arena-scoring.ts';
import type { QualificationRow } from './arena-qualification.ts';
import { firstOpenSeries, roster, seedingPlan, seriesAt } from './arena-organizer.ts';
import { conditionsLabel } from './ArenaSetup.tsx';
import { exits, ExitForm, ScorePad, SeriesLine } from './ArenaInput.tsx';
import type { Controls } from './ArenaInput.tsx';
import { ArenaProgress } from './ArenaDraw.tsx';

export function Registration({ enough, ...controls }: Controls & { enough: boolean }) {
  const { state, send } = controls;
  const [guest, setGuest] = useState('');
  const name = roster(state);
  const minimum = state.config.mode === 'qualification' ? 1 : 2;
  const count=state.participants.filter(p=>!p.exit).length;
  const duels=state.config.mode==='duels';
  return <>
    <form className="tournament-form arena-form-section" onSubmit={async e => {
      e.preventDefault();
      if (guest.trim() && await send({ type: 'register', entrant: { id: crypto.randomUUID(), name: guest.trim() } })) {
        setGuest('');
      }
    }}>
      <label>Имя участника<input value={guest} onChange={e => setGuest(e.target.value)} required /></label>
      <button className="arena-action" disabled={!guest.trim()}>Добавить участника</button>
    </form>
    <div className="arena-section-heading"><h2>Готовы · {count}</h2>
      {state.participants.some(p=>p.entryId) && <small>Из комнаты · {state.participants.filter(p=>p.entryId && !p.exit).length}</small>}
    </div>
    {(!duels || !enough || !!guest.trim()) && <div className="arena-launch-step">
      <small role="status">{guest.trim()?'Добавь участника или очисти поле имени.':
        !enough?(duels?'Для посева':'Для старта')+' осталось добавить '+(minimum-count)+(minimum-count===1?' участника.':' участников.'):
        'Состав готов. После старта регистрация закроется.'}</small>
      {!duels && <button className="primary" disabled={!enough || !!guest.trim()}
        onClick={() => send({ type: 'open-qualification' })}>Начать квалификацию</button>}
    </div>}
    {duels && enough && <SeedEditor {...controls} key={state.version} pending={!!guest.trim()} />}
    {state.participants.map(p => <div key={p.id} className="arena-row">
      <strong>{name(p.id)}</strong>
      {p.exit ? <small>{exits[p.exit]}</small> : <ExitForm label="Снять" submit={(status, reason) =>
        send({ type: 'exit', participantId: p.id, status, reason })} />}
      {p.entryId && <small>Комната · {p.entryId.slice(0, 12)}</small>}
    </div>)}
  </>;
}

const statuses = { ...exits, incomplete: 'Ввод', unconfirmed: 'На проверке', confirmed: 'Подтверждено' };

export function Standings({ rows, ...controls }: Controls & { rows: QualificationRow[] }) {
  const { state } = controls;
  const [selected, setSelected] = useState('');
  const name = roster(state);
  const planned = state.config.rounds.reduce((sum, r) => sum + r.series * r.arrowsPerSeries, 0);
  const current = rows.find(row => row.id === selected);
  return <section className="arena-stack">
    <ArenaProgress label={'Подтверждено · '+rows.filter(r => r.place !== null).length+' из '+state.participants.filter(p => !p.exit).length}
      marks={rows.filter(r=>['confirmed','incomplete','unconfirmed'].includes(r.status)).map(r=>r.status==='confirmed'?'done':r.status==='unconfirmed'?'issue':'pending')}
      compact/>
    <div className="arena-scoreboard">
    {rows.map(row => <button key={row.id} type="button" className="arena-table-row" onClick={() => setSelected(row.id)}>
      <b className="arena-rank">{row.place ?? '—'}</b><span className="arena-table-name"><strong>{name(row.id)}</strong><small>{statuses[row.status]} · {row.count}/{planned}</small></span>
      <span className="arena-table-points"><b>{row.count?row.total:'—'}</b><small>10: {row.tens} · 9: {row.nines}</small></span>
    </button>)}</div>
    {current && <Card {...controls} row={current} close={() => setSelected('')} />}
  </section>;
}

function Card({ state, send, busy, error, row, close }: Controls & { row: QualificationRow; close: () => void }) {
  const id = row.id;
  const [draft, setDraft] = useState(() => firstOpenSeries(state, id));
  const [reason, setReason] = useState('');
  const { round, series, arrows, conditions } = draft;
  const saved = seriesAt(state, id, round, series);
  const { ask, confirmation } = useConfirmation();
  const dirty = saved.arrows.join() !== arrows.join();
  const rounds = state.config.rounds;
  const plan = rounds[round - 1];
  const score = scoreSeries(conditions, arrows, plan.arrowsPerSeries);
  const confirmed = row.status === 'confirmed';
  const editable = !state.result && (confirmed || row.status === 'unconfirmed' || row.status === 'incomplete');
  const hasNext = series < plan.series || round < rounds.length;
  const [review, setReview] = useState(false);
  const recorded = state.series.filter(s => s.participantId === id)
    .sort((a, b) => a.round - b.round || a.series - b.series);

  async function save() {
    const next = await send(confirmed ? { type: 'correct-series', item: draft, reason: reason.trim(),
      ...(state.phase === 'seeded' ? { impact: 'reopen-qualification' as const }
        : state.phase === 'matches' ? { impact: 'retain-seeds' as const } : {}) }
      : { type: 'series', item: draft });
    if (!next) return;
    if (confirmed) return close();
    const incomplete = qualification(next).find(r => r.id === id)?.status === 'incomplete';
    setDraft(score.complete && incomplete ? firstOpenSeries(next, id) : seriesAt(next, id, round, series));
  }

  return <BottomSheet title={roster(state)(id)} onClose={close} tag="arena-card"
    onDismissRequest={() => {
      if (busy) return false;
      if (dirty) ask({ title: 'Закрыть без сохранения серии?', action: 'Не сохранять', accept: close });
      return !dirty;
    }}>
    {confirmation}
    <fieldset className="arena-content arena-stack" disabled={busy}>
      <div className="arena-line">
        <button className="arena-action" disabled={dirty || (round === 1 && series === 1)} aria-label="Предыдущая серия"
          onClick={() => setDraft(series > 1 ? seriesAt(state, id, round, series - 1)
            : seriesAt(state, id, round - 1, rounds[round - 2].series))}>‹</button>
        <strong>Раунд {round}/{rounds.length} · Серия {series}/{plan.series}</strong>
        <button className="arena-action" disabled={dirty || !hasNext} aria-label="Следующая серия"
          onClick={() => setDraft(series < plan.series ? seriesAt(state, id, round, series + 1)
            : seriesAt(state, id, round + 1, 1))}>›</button>
      </div>
      <small>{conditionsLabel(conditions)} · Стрел {arrows.length}/{plan.arrowsPerSeries}</small>
      <SeriesLine number={series} arrows={arrows} total={score.total} target={conditions} />
      {editable && <>
        {!score.complete && <ScorePad target={conditions} add={arrow => setDraft({ ...draft, arrows: [...arrows, arrow] })} />}
        <div className="arena-line">
          <button type="button" className="text-action" disabled={!arrows.length}
            onClick={() => setDraft({ ...draft, arrows: arrows.slice(0, -1) })}>Убрать стрелу</button>
          {dirty && <button className="text-action" onClick={() => setDraft(saved)}>Отменить ввод</button>}
        </div>
      </>}
      {dirty && confirmed && <div className="tournament-form">
        <label>Причина исправления<input value={reason} onChange={e => setReason(e.target.value)} /></label>
        {state.phase === 'seeded' && <strong>Посев будет отменён. Сетку придётся построить заново.</strong>}
        {state.phase === 'matches' && <strong>Результат изменится, действующий посев сохранится.</strong>}
      </div>}
      {dirty && <button className="primary" disabled={confirmed && (!reason.trim() || !score.complete)} onClick={save}>
        {confirmed ? 'Подтвердить исправление' : score.complete ? 'Сохранить серию' : 'Сохранить черновик'}
      </button>}
      <small>{statuses[row.status]} · Сохранено {row.count} стрел · {row.total} очк. · 10 × {row.tens} · 9 × {row.nines}</small>
      {recorded.length > 1 && <details open={review} onToggle={e => setReview(e.currentTarget.open)}>
        <summary>Проверить серии · {recorded.length}</summary>
        {review && <div className="arena-stack">{recorded.map(s => {
          const target = rounds[s.round - 1];
          return <button className="arena-row" key={s.round + '/' + s.series} disabled={dirty}
            onClick={() => { setDraft(seriesAt(state, id, s.round, s.series)); setReview(false); }}>
            <strong>Раунд {s.round} · Серия {s.series}</strong>
            <b>{scoreSeries(target, s.arrows, target.arrowsPerSeries).total} очк.</b>
            <small>{s.arrows.join(' · ') || 'Нет стрел'}</small>
          </button>;
        })}</div>}
      </details>}
      {!dirty && row.status === 'unconfirmed' && <button className="primary" onClick={async () => {
        if (await send({ type: 'confirm', participantId: id })) close();
      }}>Подтвердить карточку</button>}
      {!dirty && state.phase === 'qualification' && editable && <ExitForm label="Снять участника"
        submit={async (status, reason) => { if (await send({ type: 'exit', participantId: id, status, reason })) close(); }} />}
      {error && <p role="alert">{error}</p>}
      <button className="arena-action" disabled={dirty} onClick={close}>К таблице</button>
    </fieldset>
  </BottomSheet>;
}

export function SeedEditor({ state, send, pending }: Controls & { pending?: boolean }) {
  const { method, order: initial, places } = seedingPlan(state);
  const [order, setOrder] = useState(initial);
  const [reason, setReason] = useState('');
  const name = roster(state);
  const manual = method !== 'qualification';
  function move(i: number, j: number) {
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    setOrder(next);
  }
  return <section className="arena-stack tournament-form arena-form-section">
    <h2>{method === 'manual' ? 'Ручной посев' : method === 'tie-decision' ? 'Равенство результатов' : 'Посев по квалификации'}</h2>
    {manual && <>
      <small>{method === 'manual' ? 'Построй сетку, чтобы закрыть регистрацию и перейти к запуску дуэлей.'
        : 'Определи порядок внутри каждого общего места и запиши решение.'}</small>
      {order.map((id, i) => <div className="arena-line" key={id}>
        <strong>{i + 1}. {name(id)}{places.has(id) && <small> · {places.get(id)} место</small>}</strong>
        {[-1, 1].map(step => {
          const j = i + step;
          return <button key={step} className="arena-action" aria-label={(step < 0 ? 'Выше ' : 'Ниже ') + name(id)}
            disabled={!order[j] || places.get(order[j]) !== places.get(id)}
            onClick={() => move(i, j)}>{step < 0 ? '↑' : '↓'}</button>;
        })}
      </div>)}
      <label>Основание посева<input placeholder="Например, жеребьёвка" value={reason} onChange={e => setReason(e.target.value)} /></label>
    </>}
    <button className="primary" disabled={pending || manual && !reason.trim()} onClick={() => send({ type: 'seed',
      decision: method === 'qualification' ? { method } : { method, order, reason: reason.trim() } })}>Построить сетку</button>
  </section>;
}
