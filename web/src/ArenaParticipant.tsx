import { useConfirmation } from './BottomSheet.tsx';
import { useCallback, useEffect, useState } from 'react';
import { createRoomMembership, loadRoomMembership, membershipsInRoom, roomSnapshot,
  saveRoomMembership, signedRoomRequest } from './group-room-membership.ts';
import { invitationRoomId } from './room-signing.ts';
import { InviteScanner } from './RoomInvitation.tsx';
import { advertisedArena } from './arena-room.ts';
import type { ArenaScope, ArenaView } from './arena-room.ts';
import { arenaClient, sameSlot } from './arena-client.ts';
import { roster } from './arena-organizer.ts';
import type { Series } from './arena.ts';
import { ScorePad, SeriesLine } from './ArenaInput.tsx';
import { scoreSeries } from './arena-scoring.ts';
import { conditionsLabel } from './ArenaSetup.tsx';

const transport = { snapshot: roomSnapshot, send: signedRoomRequest };
const lastRoom = 'app.fableshot.arena-last.v1';
const issues: Record<string, string> = {
  locked: 'Приём закрыт или карточка уже подтверждена.',
  unbound: 'Организатор ещё не привязал эту карточку к твоему коду.',
  stale: 'У организатора есть более новая версия серии. Сверь значения перед удалением из очереди.',
  conflict: 'Данные расходятся с записью организатора. Проверь имя или версию серии.',
};
type Session = { client: ReturnType<typeof arenaClient>; entryId: string };

function resume(): Session | null {
  try {
    const saved = JSON.parse(localStorage.getItem(lastRoom) ?? 'null') as { scope: ArenaScope; entryId: string } | null;
    const member = saved && loadRoomMembership(saved.entryId);
    if (!saved || !member) return null;
    const client = arenaClient(member, saved.scope, transport);
    client.current();
    return { client, entryId: saved.entryId };
  } catch { return null; }
}

export function ArenaParticipant() {
  const [session, setSession] = useState<Session | null>(null);
  const [last] = useState(resume);
  const [code, setCode] = useState('');
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [choices, setChoices] = useState<ReturnType<typeof membershipsInRoom>>([]);
  const change = useCallback((value: string) => {
    setCode(value);
    setChoices([]);
    setError('');
    setScanning(false);
  }, []);
  const fail = useCallback((message: string) => { setError(message); setScanning(false); }, []);

  async function connect(entryId?: string) {
    setScanning(false);
    setError('');
    setBusy(true);
    try {
      const invitation = code.trim();
      const roomId = await invitationRoomId(invitation);
      const scope = advertisedArena(await roomSnapshot(invitation), roomId);
      const known = membershipsInRoom(roomId);
      if (known.length > 1 && !entryId) { setChoices(known); return; }
      const existing = entryId ? known.find(m => m.entryId === entryId) : known[0];
      const member = existing ? { ...existing, invitation, arenaV1: true }
        : await createRoomMembership(invitation, '', undefined, { arenaV1: true });
      const client = arenaClient(member, scope, transport);
      client.current();
      saveRoomMembership(member);
      localStorage.setItem(lastRoom, JSON.stringify({ scope, entryId: member.entryId }));
      setSession({ client, entryId: member.entryId });
    } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось войти в турнир.'); }
    finally { setBusy(false); }
  }
  if (session) return <ParticipantTable {...session} />;
  return <section className="room-probe">
    <h2>Турнир в комнате</h2>
    <small>Подключись к Wi-Fi организатора. В браузере разреши доступ к локальной сети.
      Для обмена организатору нужна версия приложения с поддержкой турниров.</small>
    {last && <button className="arena-action" disabled={busy} onClick={() => setSession(last)}>Последняя комната</button>}
    <button className="arena-action" disabled={busy} onClick={() => setScanning(!scanning)}>
      {scanning ? 'Закрыть камеру' : 'Сканировать QR'}</button>
    {scanning && <InviteScanner onScan={change} onError={fail} />}
    <label>Код приглашения<input disabled={busy} value={code} autoCapitalize="none" spellCheck={false}
      onChange={e => change(e.target.value)} /></label>
    {choices.length ? choices.map(m => <button key={m.entryId} disabled={busy} className="arena-action"
      onClick={() => connect(m.entryId)}>{m.displayName || 'Участник'} · {m.entryId.slice(0, 12)}</button>)
      : <button className="primary" disabled={!code.trim() || busy} onClick={() => connect()}>Войти в турнир</button>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

function ParticipantTable({ client, entryId }: Session) {
  const { ask, confirmation } = useConfirmation();
  const [data, setData] = useState(client.current);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const { view, pending, stale } = data;
  const refresh = useCallback(async (join?: string) => {
    setBusy(true);
    setMessage('');
    try {
      const issue = await client.sync(join);
      setMessage(issue ? issues[issue]
        : join ? 'Заявка передана организатору.' : '');
    } catch { setMessage('Нет подтверждения от комнаты. Проверь Wi-Fi и повтори обновление.'); }
    finally {
      setBusy(false);
      setData(client.current());
    }
  }, [client]);
  useEffect(() => {
    void refresh();
    function offline() { setData(previous => ({ ...previous, stale: true })); }
    function retry() { void refresh(); }
    window.addEventListener('offline', offline);
    window.addEventListener('online', retry);
    return () => {
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', retry);
    };
  }, [refresh]);
  useEffect(() => {
    if (busy || stale) return;
    const timer = window.setTimeout(() => setData(previous => ({ ...previous, stale: true })), 30_000);
    return () => window.clearTimeout(timer);
  }, [busy, stale, data]);
  const names = view && roster(view);
  const label = (id: string | null) => id && names ? names(id) : '—';
  const own = view?.standings.find(row => row.id === view.ownId);
  return <fieldset className="arena-stack arena-content" disabled={busy}>
    <h2>{view?.name || 'Турнир в комнате'}</h2>
    <small role="status">{busy ? 'Обмен…' : stale ? 'Данные устарели' : 'Данные получены'}
      {view && ' · v' + view.version} · В очереди {pending.length}</small>
    <button className="arena-action" onClick={() => refresh()}>Обновить и повторить отправку</button>
    {message && <p role="status">{message}</p>}
    <small>Мой код · {entryId.slice(0, 12)}</small>
    {view && !view.ownId && view.phase === 'registration' && <div className="room-probe">
      <label>Имя в турнире<input maxLength={60} value={name} onChange={e => setName(e.target.value)} /></label>
      <button className="primary" disabled={!name.trim()} onClick={() => refresh(name.trim())}>Подать заявку</button>
      <small>Покажи код организатору. После регистрации обнови таблицу.</small>
    </div>}
    {confirmation}
    {pending.map(({ eventId, item }) => <div key={eventId} className="arena-line">
      <strong>Раунд {item.round} · Серия {item.series} · {item.arrows.join(' ')}</strong>
      <button className="text-action" onClick={() => ask({
        title: 'Убрать серию из очереди?', action: 'Убрать',
        detail: 'Уже принятая серия останется у организатора.',
        accept: async () => {
          try { await client.discard(eventId); setData(client.current()); }
          catch { setMessage('Не удалось изменить очередь.'); }
        },
      })}>Убрать из очереди</button>
    </div>)}
    {view?.ownId && <strong>Моя карточка · {label(view.ownId)}</strong>}
    {!!view?.ownSeries.length && <details>
      <summary>Серии у организатора · {view.ownSeries.length}</summary>
      {view.ownSeries.map(s => <p key={s.round + '/' + s.series}>
        Раунд {s.round} · Серия {s.series} · v{s.revision} · {s.arrows.join(' ')}
      </p>)}
    </details>}
    {view?.phase === 'qualification' && own && (own.status === 'incomplete' || own.status === 'unconfirmed') &&
      <OwnSeries view={view} pending={pending.map(p => p.item)} submit={async item => {
        try { await client.enqueue(item); }
        catch { setMessage('Серия не сохранена. Проверь хранилище и обнови таблицу.'); return; }
        await refresh();
      }} />}
    {!!view?.places.length && <h2>Итоговые места</h2>}
    {view?.places.map(p => <strong key={p.id}>{p.place} · {label(p.id)}</strong>)}
    {!!view?.standings.length && <h2>Квалификация</h2>}
    {view?.standings.map(r => <div className="arena-line" key={r.id}>
      <strong>{label(r.id)}{r.id === view.ownId && ' · Я'}</strong>
      <b>{r.place !== null ? r.place + ' место · ' + r.total + ' очк.'
        : r.status === 'unconfirmed' ? 'На проверке' : r.status === 'incomplete' ? 'Ввод' : r.status}</b>
    </div>)}
    {!!view?.matches.length && <h2>Дуэли · результаты вводит организатор</h2>}
    {view?.matches.map(m => <div className="arena-row" key={m.id}>
      <strong>{view.ownId && m.players.includes(view.ownId) && 'Мой матч · '}{m.id}</strong>
      <b>{m.sets ? 'Сеты ' + m.sets.join(' : ') : m.totals?.join(' : ')}</b>
      <small>{m.players.map(label).join(' — ')}{m.winner && ' · Победитель ' + label(m.winner)}</small>
    </div>)}
  </fieldset>;
}

function OwnSeries({ view, pending, submit }: {
  view: ArenaView; pending: Series[]; submit: (item: Series) => Promise<void>;
}) {
  const [round, setRound] = useState(1);
  const [series, setSeries] = useState(1);
  const plan = view.rounds[round - 1];
  const saved = view.ownSeries.find(s => s.round === round && s.series === series);
  const { distanceMeters, targetDiameterMm, targetProfileId } = plan;
  const item: Series = { participantId: view.ownId!, round, series, revision: (saved?.revision ?? 0) + 1,
    conditions: { distanceMeters, targetDiameterMm, targetProfileId }, arrows: saved?.arrows ?? [] };
  return <section className="arena-stack">
    <div className="arena-line">
      <button className="arena-action" disabled={round === 1 && series === 1} aria-label="Предыдущая серия"
        onClick={() => {
          if (series > 1) setSeries(series - 1);
          else { setRound(round - 1); setSeries(view.rounds[round - 2].series); }
        }}>‹</button>
      <strong>Раунд {round} · Серия {series}/{plan.series}</strong>
      <button className="arena-action" disabled={round === view.rounds.length && series === plan.series}
        aria-label="Следующая серия" onClick={() => {
          if (series < plan.series) setSeries(series + 1);
          else { setRound(round + 1); setSeries(1); }
        }}>›</button>
    </div>
    <small>{conditionsLabel(plan)}</small>
    {pending.some(p => sameSlot(p, item)) ? <small>Серия в очереди</small> :
      <Draft key={[round, series, item.revision].join('/')} item={item} planned={plan.arrowsPerSeries} submit={submit} />}
  </section>;
}

function Draft({ item, planned, submit }: { item: Series; planned: number; submit: (item: Series) => Promise<void> }) {
  const [arrows, setArrows] = useState(item.arrows);
  const score = scoreSeries(item.conditions, arrows, planned);
  return <>
    <SeriesLine number={item.series} arrows={arrows} total={score.total} target={item.conditions} />
    {!score.complete && <ScorePad target={item.conditions} add={arrow => setArrows([...arrows, arrow])} />}
    <button className="text-action" disabled={!arrows.length} onClick={() => setArrows(arrows.slice(0, -1))}>Убрать стрелу</button>
    <button className="primary" disabled={!score.complete || arrows.join() === item.arrows.join()}
      onClick={() => submit({ ...item, arrows })}>Отправить серию · версия {item.revision}</button>
  </>;
}
