import { Capacitor, registerPlugin } from '@capacitor/core';
import { exchangeBrowserRoom } from './browser-room-probe.ts';
import { demoMode } from './demo-mode.ts';
import type { GroupSeriesRevision, GroupSeriesTransport } from './group-series.ts';

import { signRoomRequest } from './room-signing.ts';
import type { RoomCapabilities, RoomMembership } from './room-signing.ts';
export { createRoomMembership } from './room-signing.ts';
export type { RoomMembership } from './room-signing.ts';
export type RoomStatus = RoomCapabilities & { clubBoardV1?:boolean; invitation?: string; roomId?: string; checks?: number; acceptedSeries?: number;
  participantCount?: number; finishedCount?: number; roomName?: string; restorable?: boolean; finalizedAt?: number; trainingCompletion?: true };
export const roomBridge = registerPlugin<{
  addresses(): Promise<{ addresses: string[] }>;
  start(options: { address: string; roomName?: string }): Promise<RoomStatus>;
  status(): Promise<RoomStatus>;
  clubBoard(options:{roomId:string;text:string;contest?:string}):Promise<void>;
  check(options: { invitation: string }): Promise<{ milliseconds: number }>;
  stop(): Promise<void>;
  finalizeResults(options?: { roomId: string }): Promise<unknown>;
  publish(options: { invitation: string; payload: string; publicKey: string; signature: string }): Promise<unknown>;
  snapshot(options: { invitation: string }): Promise<unknown>;
}>('LocalRoomProbe');

export function supportsLocalRoom() {
  return !demoMode && (Capacitor.isPluginAvailable('LocalRoomProbe') ||
    ['https://ovepfunkep.github.io', 'http://localhost:4173'].includes(window.location.origin));
}

const storageKey = 'app.fableshot.room-membership.v1';

export function saveRoomMembership(value: RoomMembership) {
  localStorage.setItem(`${storageKey}.${value.entryId}`, JSON.stringify(value));
}

export function loadRoomMembership(entryId: string): RoomMembership | null {
  return JSON.parse(localStorage.getItem(`${storageKey}.${entryId}`) ?? 'null') as RoomMembership | null;
}

export function membershipsInRoom(roomId: string) {
  const entries: RoomMembership[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(storageKey + '.')) continue;
    const id = key.slice(storageKey.length + 1);
    try {
      const membership = loadRoomMembership(id);
      if (membership?.roomId === roomId && membership.entryId === id) entries.push(membership);
    } catch { /* Leave unreadable membership records untouched. */ }
  }
  return entries;
}

export function roomSnapshot(invitation: string) {
  if (demoMode) return Promise.reject(new Error('Подключение к комнатам недоступно в демо.'));
  return Capacitor.isPluginAvailable('LocalRoomProbe') ? roomBridge.snapshot({ invitation }) : exchangeBrowserRoom(invitation, { action: 'snapshot' });
}

export function readRoomName(snapshot: unknown): string | undefined {
  if (!snapshot || typeof snapshot !== 'object' || !('roomName' in snapshot)) return undefined;
  return typeof snapshot.roomName === 'string' && snapshot.roomName.length <= 60 ? snapshot.roomName.trim() || undefined : undefined;
}

export async function signedRoomRequest(value: RoomMembership, operation: object) {
  const request = await signRoomRequest(value, operation);
  return Capacitor.isPluginAvailable('LocalRoomProbe')
    ? roomBridge.publish({ invitation: value.invitation, ...request }) : exchangeBrowserRoom(value.invitation, request);
}

export async function announceRoomEntry(value: RoomMembership, bowCategory: string | null, category?: 'male' | 'female') {
  const receipt = await signedRoomRequest(value, { action: 'join', displayName: value.displayName, bowCategory,
    ...(value.tableV2 && category ? { category } : {}) });
  if (!receipt || typeof receipt !== 'object' || !('joined' in receipt) || receipt.joined !== value.entryId) {
    throw new Error('Комната не подтвердила вход.');
  }
}

export async function finishRoomTraining(value: RoomMembership, revisionTotal: number) {
  const receipt = await signedRoomRequest(value, { action: 'finish', revisionTotal });
  if (!receipt || typeof receipt !== 'object' || !('finished' in receipt) || receipt.finished !== value.entryId) {
    throw new Error('Комната ещё не подтвердила завершение тренировки.');
  }
}

export function roomTransport(entryId: string): GroupSeriesTransport {
  return { async publish(roomId: string, id: string, operation: GroupSeriesRevision) {
    const value = loadRoomMembership(entryId);
    if (!value || value.roomId !== roomId || value.entryId !== id) throw new Error('Приглашение в комнату недоступно.');
    const result = operation.result;
    return signedRoomRequest(value, { ...operation, result: result && { ...result, spread: value.cg3 ? result.spread : undefined,
      progressBase: value.pg1 ? result.progressBase : undefined,
      shotPositions: value.shotPositions ? result.shotPositions : undefined,
      table: value.tableV2 ? result.table : undefined },
      ...(value.roomName && value.displayName ? { displayName: value.displayName } : {}) });
  } };
}
