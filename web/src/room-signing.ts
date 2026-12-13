import { demoMode } from './demo-mode.ts';

export type RoomCapabilities = { cg3?: boolean; pg1?: boolean; shotPositions?: boolean; tableV2?: boolean; arenaV1?: boolean };
export type RoomMembership = RoomCapabilities & { roomId: string; entryId: string; invitation: string; publicKey: string; privateKey: string; displayName?: string; roomName?: string };

const encode = (buffer: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buffer)));
const decode = (value: string) => Uint8Array.from(atob(value), char => char.charCodeAt(0));
const hex = (buffer: ArrayBuffer) => Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');

function derSignature(raw: ArrayBuffer) {
  function integer(bytes: Uint8Array) {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start++;
    const value = bytes.subarray(start);
    return value[0] & 0x80 ? [2, value.length + 1, 0, ...value] : [2, value.length, ...value];
  }
  const values = [...integer(new Uint8Array(raw, 0, 32)), ...integer(new Uint8Array(raw, 32, 32))];
  return Uint8Array.of(0x30, values.length, ...values);
}

export async function invitationRoomId(invitation: string) {
  const fields = /^FS1:[\d.]+:\d+:([\w-]{32})$/.exec(invitation);
  if (!fields) throw new Error('Нужен код приглашения из комнаты FableShot.');
  const secret = decode(fields[1].replace(/-/g, '+').replace(/_/g, '/'));
  return hex(await crypto.subtle.digest('SHA-256', secret));
}

export async function createRoomMembership(invitation: string, name = '', roomName?: string, capabilities: RoomCapabilities = {}): Promise<RoomMembership> {
  if (demoMode) throw new Error('Подключение к комнатам недоступно в демо.');
  const roomId = await invitationRoomId(invitation);
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const [publicKey, privateKey] = await Promise.all([
    crypto.subtle.exportKey('spki', pair.publicKey),
    crypto.subtle.exportKey('pkcs8', pair.privateKey),
  ]);
  return { roomId, entryId: hex(await crypto.subtle.digest('SHA-256', publicKey)), invitation,
    publicKey: encode(publicKey), privateKey: encode(privateKey), displayName: name.trim().slice(0, 60) || undefined, roomName,
    cg3: capabilities.cg3, pg1: capabilities.pg1, shotPositions: capabilities.shotPositions, tableV2: capabilities.tableV2,
    ...(capabilities.arenaV1 === true && { arenaV1: true }) };
}

export async function signRoomRequest(value: RoomMembership, operation: object) {
  if (demoMode) throw new Error('Подключение к комнатам недоступно в демо.');
  if (Object.hasOwn(operation, 'roomId') || Object.hasOwn(operation, 'entryId')) throw new Error('Reserved room fields');
  const payload = JSON.stringify({ roomId: value.roomId, entryId: value.entryId, ...operation });
  const key = await crypto.subtle.importKey('pkcs8', decode(value.privateKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(payload));
  return { payload, publicKey: value.publicKey, signature: encode(derSignature(signature)) };
}

export type RoomFrame = Awaited<ReturnType<typeof signRoomRequest>>;

// Android's SHA256withECDSA uses DER. Web Crypto expects two fixed-width integers.
function rawSignature(der: Uint8Array) {
  const raw = new Uint8Array(64);
  let offset = 2;
  for (const start of [0, 32]) {
    const length = der[offset + 1];
    if (!length || length > 33) throw new Error('Invalid ECDSA integer');
    offset += 2 + length;
    const size = Math.min(32, length);
    raw.set(der.subarray(offset - size, offset), start + 32 - size);
  }
  const canonical = derSignature(raw.buffer);
  if (canonical.length !== der.length || !canonical.every((byte, i) => byte === der[i])) throw new Error('Invalid DER');
  return raw;
}

export async function verifyRoomRequest(roomId: string, { publicKey, signature, payload }: RoomFrame) {
  if (typeof publicKey !== 'string' || publicKey.length > 180 || typeof signature !== 'string' ||
      signature.length > 96 || typeof payload !== 'string') throw new Error('Invalid room frame');
  const bytes = decode(publicKey);
  const key = await crypto.subtle.importKey('spki', bytes, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key,
    rawSignature(decode(signature)), new TextEncoder().encode(payload));
  if (!valid) throw new Error('Invalid room signature');
  const entryId = hex(await crypto.subtle.digest('SHA-256', bytes));
  const data = JSON.parse(payload);
  if (data?.roomId !== roomId || data.entryId !== entryId) throw new Error('Invalid room or entry');
  return { entryId, data };
}
