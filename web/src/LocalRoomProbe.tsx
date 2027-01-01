import { sparRoomName } from './group-sparring.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { InvitationQr, InviteScanner } from './RoomInvitation.tsx';
import { checkBrowserRoom } from './browser-room-probe.ts';
import { createRoomMembership, readRoomName, roomBridge as probe, roomSnapshot } from './group-room-membership.ts';
import type { RoomMembership, RoomStatus } from './group-room-membership.ts';
import { readRoomHistory } from './group-leaderboard.ts';
import './local-room-probe.css';
import { BottomSheet } from './ConditionsScreen.tsx';
import { Icon } from './TrainingChrome.tsx';
import { ChoicePicker } from './ChoicePicker.tsx';


export default function LocalRoomProbe({ groupSpar, native, onTraining, unavailableReason, displayName, onFinalResults }: {
  groupSpar?:boolean; native: boolean; onTraining?: (membership: RoomMembership) => void; unavailableReason?: string; displayName?: string;
  onFinalResults?: () => Promise<void>;
}) {
  const [addresses, setAddresses] = useState<string[]>([]);
  const [address, setAddress] = useState('');
  const [room, setRoom] = useState<RoomStatus>({});
  const [invitation, setInvitation] = useState('');
  const [verified, setVerified] = useState('');
  const [name, setName] = useState(displayName ?? '');
  const [roomTitle, setRoomTitle] = useState(groupSpar?sparRoomName:'');
  const [joinedRoom, setJoinedRoom] = useState<{ code: string; title?: string; cg3: boolean; pg1: boolean; shotPositions: boolean; tableV2: boolean; finalized: boolean }>();
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);
  const [confirmResults, setConfirmResults] = useState(false);
  const [flow, setFlow] = useState<'host' | 'join'>(native ? 'host' : 'join');
  const alive = useRef(false);
  const acceptScan = useCallback((value: string) => {
    setInvitation(value);
    setVerified('');
    setJoinedRoom(undefined);
    setMessage('');
    setScanning(false);
  }, []);
  const failScan = useCallback((value: string) => {
    setError(value);
    setScanning(false);
  }, []);

  useEffect(() => {
    alive.current = true;
    if (native) void probe.status().then(result => { if (alive.current) setRoom(result); }, () => {
      if (alive.current) setError('Не удалось прочитать состояние комнаты.');
    });
    return () => { alive.current = false; };
  }, [native]);

  useEffect(() => {
    if (!room.invitation) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void probe.status().then(result => {
        if (!cancelled) setRoom(current => current.invitation !== room.invitation ||
          current.finalizedAt && result.invitation === current.invitation && !result.finalizedAt ? current : result);
      }, () => {
        if (!cancelled) setError('Не удалось прочитать состояние комнаты.');
      });
    }, 1200);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [room.invitation]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    setError('');
    try { await action(); }
    catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : 'Не удалось выполнить проверку.'); }
    finally { if (alive.current) setBusy(false); }
  }

  const nameField = <label>Имя для комнаты<input maxLength={60} value={name} onChange={event => setName(event.target.value)}
    placeholder="Стрелок" /></label>;
  return <section className="room-probe">
    {native && !room.invitation && !room.restorable && <div className="room-entry-flow" role="group" aria-label="Действие с комнатой">
      <button type="button" disabled={busy} aria-pressed={flow === 'host'} onClick={() => {
        setFlow('host'); setScanning(false); setError(''); setMessage('');
      }}><Icon name="group" />Создать комнату</button>
      <button type="button" disabled={busy} aria-pressed={flow === 'join'} onClick={() => {
        setFlow('join'); setError(''); setMessage('');
      }}><Icon name="right" />Войти по коду</button>
    </div>}
    {confirmResults && <BottomSheet title="Зафиксировать итоги?" onClose={() => setConfirmResults(false)}>
      <p>Подождите, пока все отправят серии. После фиксации участники смогут открыть и сохранить таблицу, а приём новых серий завершится.</p>
      <button type="button" className="primary" disabled={busy} onClick={() => void run(async () => {
        await onFinalResults?.();
        setRoom(await probe.status());
        setConfirmResults(false);
      })}>Зафиксировать итоги</button>
      {error && <p role="alert">{error}</p>}
    </BottomSheet>}
    {confirmClose && <BottomSheet title={room.finalizedAt ? 'Отключить выдачу итогов?' : 'Закрыть комнату?'} onClose={() => setConfirmClose(false)}>
      <p>{room.finalizedAt ? 'Дайте участникам получить итоги, прежде чем отключать обмен. Уже полученные таблицы останутся в истории.' :
        'Участники больше не смогут обновлять результат в комнате. В итогах останутся уже полученные серии.'}</p>
      <button type="button" className="primary" disabled={busy} onClick={() => void run(async () => {
        if (room.invitation && room.trainingCompletion && !room.finalizedAt && onFinalResults) {
          await onFinalResults();
          setRoom(await probe.status());
        } else {
          await probe.stop();
          setRoom({});
        }
        setConfirmClose(false);
      })}>{room.finalizedAt ? 'Отключить' : 'Закрыть для всех'}</button>
      <button type="button" className="room-pill" disabled={busy} onClick={() => setConfirmClose(false)}>Оставить открытой</button>
      {error && <p role="alert">{error}</p>}
    </BottomSheet>}
    {native && (flow === 'host' || room.invitation || room.restorable) && <div className="settings-panel room-probe-panel">
      <h2>{room.roomName || 'Создать комнату'}</h2>
      {room.invitation ? <>
        {!room.finalizedAt && <><p>Подключите участника к той же сети Wi-Fi. Покажите QR или передайте код.</p>
        <InvitationQr invitation={room.invitation} />
        <label>Код приглашения<input readOnly value={room.invitation} onFocus={event => event.currentTarget.select()} /></label>
        <button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => {
          await navigator.clipboard.writeText(room.invitation!);
          setMessage('Код скопирован.');
        })}>Скопировать код</button></>}
        <div className="room-entry-state" role="status">
          <span>{room.finalizedAt ? 'Комната закрыта · итоги доступны' : 'Комната открыта'}</span>
          {room.participantCount !== undefined ? <span>Участников · {room.participantCount}</span> : <span>Серий · {room.acceptedSeries ?? 0}</span>}
          {!room.finalizedAt && !!room.finishedCount && <span>Завершили · {room.finishedCount}</span>}
        </div>
        {onTraining && !room.finalizedAt && <>{nameField}<small>В табло видны имя, тип лука, спортивная категория и результаты.</small></>}
        {onTraining && !room.finalizedAt && <button type="button" className="primary" disabled={busy} onClick={() => void run(async () => {
          const membership = await createRoomMembership(room.invitation!, name, room.roomName, room);
          if (alive.current) onTraining(membership);
        })}>Начать групповую тренировку</button>}
        {onFinalResults && <button type="button" className="secondary" disabled={busy} onClick={() => {
          if (room.finalizedAt) void run(onFinalResults);
          else setConfirmResults(true);
        }}>{room.finalizedAt ? 'Открыть итоги' : 'Подвести итоги'}</button>}
        <button type="button" className="room-pill" disabled={busy} onClick={() => setConfirmClose(true)}>{room.finalizedAt ? 'Отключить выдачу итогов' : 'Закрыть комнату'}</button>
      </> : <>
        {!room.restorable && groupSpar && <p>Каждый с каждым · 5 сетов по 3 стрелы. Начните вместе с первой серии.</p>}
        {!room.restorable && !groupSpar && <label>Название комнаты<input maxLength={60} placeholder="Групповая тренировка" value={roomTitle}
          onChange={event => setRoomTitle(event.target.value)} /></label>}
        {room.restorable && <p>Комната сохранена. Выберите текущий адрес точки доступа, чтобы восстановить обмен.</p>}
        <p>Включите точку доступа в настройках телефона и вернитесь сюда.</p>
        <button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => {
          const result = await probe.addresses();
          setAddresses(result.addresses);
          setAddress(result.addresses[0] ?? '');
          if (!result.addresses.length) setError('Локальный адрес не найден. Включите точку доступа и повторите.');
        })}>Найти адрес</button>
        {addresses.length > 1 && <ChoicePicker label="Адрес телефона" value={address} onChange={setAddress}
          options={addresses.map(value => ({ value, label: value }))} />}
        <button type="button" className="primary" disabled={busy || !address} onClick={() => void run(async () => {
          const created = await probe.start({ address, roomName: roomTitle });
          if (alive.current) setRoom(created);
        })}>{room.restorable ? 'Восстановить комнату' : 'Создать'}</button>
        {room.restorable && <button type="button" className="room-pill" disabled={busy} onClick={() => setConfirmClose(true)}>Закрыть комнату</button>}
      </>}
    </div>}
    {!room.invitation && !room.restorable && flow === 'join' && <div className="settings-panel room-probe-panel">
      <h2>Войти в комнату</h2>
      <p>Сначала подключитесь к Wi-Fi создателя.</p>
      {!native && <p>Разрешите Chrome доступ к локальной сети, когда он попросит.</p>}
      <button type="button" className="secondary" disabled={busy} onClick={() => { setError(''); setScanning(!scanning); }}>
        {scanning ? 'Закрыть камеру' : 'Сканировать QR'}
      </button>
      {scanning && <InviteScanner onScan={acceptScan} onError={failScan} />}
      <label>Код приглашения<input autoCapitalize="none" spellCheck={false} value={invitation} disabled={busy}
        onChange={event => { setInvitation(event.target.value); setVerified(''); setJoinedRoom(undefined); setMessage(''); setError(''); }} /></label>
      {(!verified || verified !== invitation.trim()) && <button type="button" className="primary" disabled={busy || !invitation.trim()} onClick={() => {
        setScanning(false);
        void run(async () => {
          const code = invitation.trim();
          setVerified('');
          await (native ? probe.check({ invitation: code }) : checkBrowserRoom(code));
          try {
            const snapshot = await roomSnapshot(code);
            const title = readRoomName(snapshot);
            const cg3 = !!snapshot && typeof snapshot === 'object' && 'cg3' in snapshot && snapshot.cg3 === true;
            const pg1 = !!snapshot && typeof snapshot === 'object' && 'pg1' in snapshot && snapshot.pg1 === true;
            const shotPositions = !!snapshot && typeof snapshot === 'object' && 'shotPositions' in snapshot && snapshot.shotPositions === true;
            const tableV2 = !!snapshot && typeof snapshot === 'object' && 'tableV2' in snapshot && snapshot.tableV2 === true;
            const finalized = !!readRoomHistory(snapshot).finalizedAt;
            if (alive.current) setJoinedRoom({ code, title, cg3, pg1, shotPositions, tableV2, finalized });
          } catch { /* Old hosts can answer the connectivity check without room metadata. */ }
          setVerified(code);
          if (alive.current) setMessage('Связь установлена');
        });
      }}>Проверить связь</button>}
      {message && <p role="status" className="room-entry-state">{message}</p>}
      {error && <p role="alert" className="room-probe-error">{error}</p>}
      {joinedRoom?.code === verified && joinedRoom.finalized && <p>Итоги уже зафиксированы. Участники могут открыть таблицу из своей тренировки.</p>}
      {onTraining && verified && verified === invitation.trim() && !(joinedRoom?.code === verified && joinedRoom.finalized) && <>{nameField}
        {joinedRoom?.code === verified && joinedRoom.title && <strong>{joinedRoom.title}</strong>}
        <p>Участники увидят ваше имя, тип лука, выбранную спортивную категорию, результаты и мишени закрытых серий.</p>
        <button type="button" className="primary" disabled={busy} onClick={() => void run(async () => {
        const metadata = joinedRoom?.code === verified ? joinedRoom : undefined;
        const membership = await createRoomMembership(verified, name, metadata?.title, metadata);
        if (alive.current) onTraining(membership);
      })}>Войти в тренировку</button></>}
      {unavailableReason && verified === invitation.trim() && verified && <p role="alert">{unavailableReason}</p>}
    </div>}
    {(flow === 'host' || room.invitation) && message && <p role="status">{message}</p>}
    {(flow === 'host' || room.invitation) && error && <p role="alert" className="room-probe-error">{error}</p>}
  </section>;
}
