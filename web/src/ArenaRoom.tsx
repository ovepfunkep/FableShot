import { useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { roomBridge, roomSnapshot } from './group-room-membership.ts';
import { invitationRoomId } from './room-signing.ts';
import { roomRoster } from './arena-room.ts';
import type { RoomEntrant } from './arena-room.ts';
import { ArenaStorageError, localArenas } from './arena-local.ts';
import type { LocalArena } from './arena-local.ts';
import { InvitationQr } from './RoomInvitation.tsx';

async function hostRoom(expected?: string) {
  const { invitation, roomId, roomName, arenaV1 } = await roomBridge.status();
  if (!invitation || !roomId) throw new Error('Сначала открой комнату на этом телефоне в разделе групповой тренировки.');
  if (roomId !== await invitationRoomId(invitation) || (expected && expected !== roomId)) {
    throw new Error('Открыта другая комната. Привязка турнира сохранена.');
  }
  const members = roomRoster(await roomSnapshot(invitation));
  return { invitation, roomId, roomName, arenaV1, members };
}

export function ArenaRoom({ event, save }: {
  event: LocalArena;
  save: (action: () => Promise<LocalArena>) => Promise<unknown>;
}) {
  const [room, setRoom] = useState<Awaited<ReturnType<typeof hostRoom>>>();
  if (!Capacitor.isPluginAvailable('LocalRoomProbe')) return null;
  const registering = event.state.phase === 'registration';
  if (!registering && !event.room) return null;
  const candidates = new Map<string, RoomEntrant>();
  for (const p of [...(room?.members ?? []), ...(event.room?.requests ?? [])]) candidates.set(p.entryId, p);
  for (const p of event.state.participants) if (p.entryId) candidates.delete(p.entryId);

  function refresh() {
    setRoom(undefined);
    return save(async () => {
      try {
        const latest = localArenas().read(event.state.config.arenaId);
        setRoom(await hostRoom(latest.room?.roomId));
        return latest;
      } catch (e) {
        throw new ArenaStorageError(e instanceof Error ? e.message : 'Нет связи с комнатой.');
      }
    });
  }
  return <details>
    <summary>Комната организатора{event.room && ' · ' + event.room.roomId.slice(0, 8)}</summary>
    <div className="arena-stack">
      <small>Используется открытая на этом телефоне комната. Проверь имя и код участника перед регистрацией.
        Результаты групповой тренировки останутся отдельно.</small>
      <button className="arena-action" onClick={refresh}>Обновить из комнаты</button>
      {room && <>
        <strong>{room.roomName}</strong>
        {room.arenaV1 !== true
          ? <small>Эта версия комнаты передаёт только список участников. Серии вводит организатор.
              QR открывает комнату групповой тренировки.</small>
          : registering && !event.room && <button className="arena-action" onClick={() =>
              save(() => localArenas().attach(event, room.roomId))}>Привязать турнир к комнате</button>}
        {registering && <InvitationQr invitation={room.invitation} />}
        {registering && !candidates.size && <small>Новых участников нет.</small>}
        {registering && Array.from(candidates.values(), member =>
          <button key={member.entryId} className="arena-row" onClick={() => save(async () => {
            const active = await hostRoom(room.roomId);
            if (!active.members.some(m => m.entryId === member.entryId && m.name === member.name) &&
                !event.room?.requests.some(m => m.entryId === member.entryId && m.name === member.name)) {
              throw new Error('Состав изменился');
            }
            return localArenas().registerMember(event, active.roomId, member);
          })}>
            <strong>Добавить · {member.name}</strong><b>{member.entryId.slice(0, 12)}</b>
          </button>)}
      </>}
    </div>
  </details>;
}
