import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from './TrainingChrome.tsx';
import { BottomSheet } from './BottomSheet.tsx';
import { ArenaStorageError, localArenas } from './arena-local.ts';
import type { LocalArena } from './arena-local.ts';
import { ArenaSetup, formats, Plan } from './ArenaSetup.tsx';
import { Registration, Standings, SeedEditor } from './ArenaQualification.tsx';
import { ArenaBracket } from './ArenaBracket.tsx';
import { roster } from './arena-organizer.ts';
import { bracket, qualification } from './arena.ts';
import type { Controls } from './ArenaInput.tsx';
import { supportsLocalRoom } from './group-room-membership.ts';
import './arena.css';

const ArenaRoom = lazy(() => import('./ArenaRoom.tsx').then(m => ({ default: m.ArenaRoom })));
const Participant = lazy(() => import('./ArenaParticipant.tsx').then(m => ({ default: m.ArenaParticipant })));

const phases = { registration: 'Регистрация', qualification: 'Квалификация', seeded: 'Посев',
  matches: 'Дуэли', finalized: 'Итоги' };

export function ArenaLauncher() {
  const [open, setOpen] = useState(false);
  return <>
    <button className="arena-launch" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Icon name="trophy" />Провести турнир
    </button>
    {open && <ArenaScreen close={() => setOpen(false)} />}
  </>;
}

function library() {
  try { return localArenas().list(); }
  catch { return null; }
}

function ArenaScreen({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [saved, setSaved] = useState(library);
  const [setup, setSetup] = useState(false);
  const [joining, setJoining] = useState(false);
  const [event, setEvent] = useState<LocalArena | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  function back() {
    if (busy) return;
    if (!setup && !event && !joining) return close();
    setError('');
    setJoining(false);
    setEvent(null);
    setSetup(false);
    setSaved(library());
  }

  async function save(change: () => Promise<LocalArena>) {
    if (busy) return null;
    setBusy(true);
    setError('');
    try {
      const updated = await change();
      setEvent(updated);
      setSetup(false);
      return updated.state;
    } catch (cause) {
      setError(cause instanceof ArenaStorageError ? cause.message : setup
        ? 'Не удалось создать турнир. Проверь условия и доступ к хранилищу.'
        : 'Изменение не принято. Проверь данные и текущий этап турнира.');
      return null;
    } finally { setBusy(false); }
  }
  const title = event ? phases[event.state.phase] : setup ? 'Новый турнир' : joining ? 'Войти в турнир' : 'FableShot Arena';
  return <dialog className="arena" ref={dialog} aria-label="FableShot Arena" data-testid="arena-screen"
    onCancel={e => { if (e.target === e.currentTarget) { e.preventDefault(); back(); } }}>
    <div className="conditions-page">
      <header className="topbar">
        <button type="button" className="icon-button" aria-label="Назад" disabled={busy} onClick={back}><Icon name="back" /></button>
        <h1>{title}</h1>
        {event && <small>{busy ? 'Сохранение…' : 'На устройстве · v' + event.state.version}</small>}
      </header>
      {error && <p className="arena-error" role="alert">{error}</p>}
      <div className="conditions-content" key={title}>
        <fieldset className="arena-stack arena-content" disabled={busy}>
          {event ? <>
            {supportsLocalRoom() && <Suspense fallback={null}><ArenaRoom event={event} save={save} /></Suspense>}
            <Tournament event={event} error={error} busy={busy}
              send={action => save(() => localArenas().send(event, action))} />
          </>
            : joining ? <Suspense fallback={<p>Открываем комнату…</p>}><Participant /></Suspense>
            : setup ? <ArenaSetup create={(name, plan) => void save(() => localArenas().create(name, plan))} />
            : <>
              <section className="tournament-card">
                <header><Icon name="trophy" /><h2>Клубный турнир</h2></header>
                <p>Одна открытая категория. Организатор ведёт все карточки на этом устройстве. Без сети и записи в личный дневник.</p>
              </section>
              {saved && <button className="primary" onClick={() => setSetup(true)}>Новый турнир</button>}
              {saved && supportsLocalRoom() && <button className="arena-action" onClick={() => setJoining(true)}>
                Войти по приглашению</button>}
              {!saved && <p role="alert">Нет доступа к локальному хранилищу. Проверь разрешения браузера.</p>}
              {saved?.damaged.map(id => <p role="alert" key={id}>Турнир {id} повреждён или имеет неизвестную версию. Исходная запись сохранена.</p>)}
              {!!saved?.events.length && <h2>На этом устройстве</h2>}
              {saved?.events.map(item => <button key={item.state.config.arenaId} className="arena-row" onClick={() => setEvent(item)}>
                <strong>{item.name}</strong><b>{phases[item.state.phase]}</b>
                <small>{new Date(item.created).toLocaleDateString('ru-RU')} · {formats[item.state.config.mode]} · Участников {item.state.participants.length}</small>
              </button>)}
              <button className="text-action" onClick={() => setSaved(library())}>Обновить список</button>
            </>}
        </fieldset>
      </div>
    </div>
  </dialog>;
}

function Tournament({ event, ...actions }: { event: LocalArena } & Omit<Controls, 'state'>) {
  const [finishing, setFinishing] = useState(false);
  const { state } = event;
  const { phase, participants, config, result } = state;
  const controls = { ...actions, state };
  const name = roster(state);
  const active = participants.filter(p => !p.exit);
  const enough = active.length >= (config.mode === 'qualification' ? 1 : 2);
  const confirmed = enough && active.every(p => p.confirmedAtVersion);
  const done = phase === 'qualification' ? confirmed && config.mode === 'qualification'
    : phase === 'matches' && bracket(state).matches.every(m => m.winner);
  return <>
    <section className="tournament-card">
      <header><Icon name="trophy" /><h2>{event.name}</h2></header>
      <Plan config={config} />
    </section>
    {result && <section className="arena-stack" data-testid="arena-places">
      <h2>Итоговые места</h2>
      {result.places.map(p => <div key={p.id} className="arena-line">
        <b>{p.place}</b><strong>{name(p.id)}</strong>
        {config.mode === 'qualification' && <span>{result.qualification.find(row => row.id === p.id)?.total} очк.</span>}
      </div>)}
      <small>Результаты зафиксированы · версия {result.version}</small>
    </section>}
    {phase === 'registration' && <Registration {...controls} enough={enough} />}
    {phase === 'qualification' && <>
      <Standings {...controls} rows={qualification(state)} />
      {!enough && <p role="alert">Для продолжения недостаточно участников. Создай новый турнир с полным составом.</p>}
    </>}
    {phase === 'qualification' && confirmed && config.mode === 'combined' &&
      <SeedEditor {...controls} key={state.version} />}
    {phase === 'seeded' && <button className="primary" onClick={() => actions.send({ type: 'start-matches' })}>Начать дуэли</button>}
    {state.seeds.length > 0 && <ArenaBracket {...controls} />}
    {phase !== 'registration' && phase !== 'qualification' && config.mode !== 'duels' &&
      <details><summary>Квалификация</summary><Standings {...controls} rows={qualification(state)} /></details>}
    {done && <button className="primary" onClick={() => setFinishing(true)}>Завершить турнир</button>}
    {done && finishing && <BottomSheet title="Зафиксировать итоговые места?" onClose={() => setFinishing(false)}>
      <div className="arena-stack">
        <p>После завершения изменить результаты нельзя. Турнир останется в списке на этом устройстве.</p>
        {actions.error && <p role="alert">{actions.error}</p>}
        <button className="primary" onClick={() => actions.send({ type: 'finalize' })}>Подтвердить итоги</button>
        <button className="arena-action" onClick={() => setFinishing(false)}>Вернуться</button>
      </div>
    </BottomSheet>}
  </>;
}
