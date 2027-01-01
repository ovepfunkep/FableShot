import { zipSync } from 'fflate';
import { withSessions } from './tournament-stages.ts';
import { checkedUnzip } from './checked-zip.ts';
import { ACTIVE_DATA_KEY, CORE_DATA_KEYS, DATA_KEYS, LEGACY_DATA_KEYS, RECOVERY_DATA_KEY, VIEW_DATA_KEYS, appStorage, isViewDataKey, validViewRecord } from './app-storage.ts';
import type { DataRecords, StoredData } from './app-storage.ts';
import { DIARY_KEY, isDiary, loadDiary, NATIVE_ARCHIVE_BYTE_LIMIT } from './persistence.ts';
import type { Diary, NativeArchiveReference } from './persistence.ts';
import { isLibrary, selectableEquipment } from './equipment.ts';
import type { EquipmentLibrary } from './equipment.ts';
import { isPreset } from './conditions.ts';
import { isTechniqueLibrary } from './technique.ts';
import type { TechniqueLibrary } from './technique.ts';
import { valid as validPreferences } from './preferences.ts';
import type { TrainingPreferences } from './preferences.ts';
import { isTechniqueDisplaySettings } from './technique-settings.ts';
import { isSettings as isTimerSettings } from './timer.ts';
import { getNativeSource, putNativeSource } from './native-source-store.ts';
import { achievementValidity, dependsOnTraining } from './achievement-validity.ts';

// No product-wide size ceiling for current backups. Bound expansion relative
// to the actual ZIP size; new backups store their JSON payload without deflate.
const legacyExpansionFloor = 32 * 1024 * 1024;
const payloadPath = 'data/web/records.json';
const nativePath = 'sources/android.zip';
const decoder = new TextDecoder('utf-8', { fatal: true });
const encoder = new TextEncoder();
type WebManifest = { format: 'fableshot-web-archive'; version: 1 | 2 | 3 | 4 | 5; appVersion: string; createdAt: string;
  payloads: { path: string; bytes: number; sha256: string }[] };
export type WebArchivePreview = { manifest: WebManifest; records: DataRecords; summary: ArchiveSummary; nativeSource?: Uint8Array; protocols?:Record<string,Uint8Array> };
export type ArchiveSummary = { trainings: number; arrows: number; bows: number; arrowSets: number; kits: number; techniques: number; notes: number; archivedNotes: number; rooms: number; tournaments: number; viewSettings: number };

export async function archiveDigest(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Check declared sizes and paths before allowing the ZIP inflater to allocate a payload. */
export function unpackArchive(bytes: Uint8Array): Record<string, Uint8Array> {
  if (!bytes.length) throw new Error('Выбранный архив пуст. Сохрани его на телефон и выбери повторно.');
  const expandedBudget = Math.max(legacyExpansionFloor, bytes.length * 32);
  try {
    return checkedUnzip(bytes, { maxInputBytes: bytes.length, maxExpandedBytes: expandedBudget + NATIVE_ARCHIVE_BYTE_LIMIT,
      maxEntries: 1003, allowedName: name => name === 'manifest.json' || name === payloadPath || name === nativePath || /^sources\/protocols\/[0-9a-f]{64}$/.test(name),
      maxEntryBytes: name => name === nativePath ? NATIVE_ARCHIVE_BYTE_LIMIT : name === payloadPath ? expandedBudget : name.startsWith("sources/protocols/") ? NATIVE_ARCHIVE_BYTE_LIMIT : 1024 * 1024 });
  } catch (cause) {
    const code = cause instanceof Error ? cause.message : '';
    throw new Error(code === 'archive_too_large' ? 'Распакованный архив слишком большой.'
      : code === 'archive_unsafe_path' || code === 'archive_duplicate_entry' ? 'В архиве небезопасные или повторяющиеся пути.'
      : 'ZIP повреждён или содержит неподдерживаемые разделы. Данные не изменены.', { cause });
  }
}

/** Legacy archives have the seven core sections; newer copies also carry views. */
function normalizeRecords(records: unknown): DataRecords {
  if (!records || typeof records !== 'object' || Array.isArray(records)) throw new Error('Неверный состав данных архива.');
  const values = records as DataRecords;
  if (!CORE_DATA_KEYS.every(key => Object.hasOwn(values, key)) ||
    Object.keys(values).some(key => !(DATA_KEYS as readonly string[]).includes(key)) ||
    Object.values(values).some(raw => raw !== null && typeof raw !== 'string')) throw new Error('Неизвестный раздел или неполный состав архива.');
  return Object.fromEntries(DATA_KEYS.map(key => [key, values[key] ?? null]));
}

export function validateArchiveRecords(records: unknown): ArchiveSummary {
  const values = normalizeRecords(records);
  const decoded = new Map<string, any>();
  for (const [key, raw] of Object.entries(values)) {
    if (raw === null) continue;
    if (isViewDataKey(key)) {
      if (!validViewRecord(key, raw)) throw new Error(`Данные раздела ${key} не прошли проверку.`);
      continue;
    }
    let value: any;
    try { value = JSON.parse(raw); } catch { throw new Error(`Не удалось прочитать раздел ${key}.`); }
    decoded.set(key, value);
    let valid = false;
    if (key === DIARY_KEY) valid = isDiary(value);
    else if (key === 'app.fableshot.equipment.v1') valid = isLibrary(value);
    else if (key === 'app.fableshot.techniques.v1') valid = isTechniqueLibrary(value);
    else if (key === 'app.fableshot.training-preferences.v1') valid = value?.version === 1 && validPreferences(value.preferences);
    else if (key === 'app.fableshot.technique-settings.v1') valid = value?.version === 1 && isTechniqueDisplaySettings(value.settings);
    else if (key === 'app.fableshot.timer-settings.v1') valid = value?.version === 1 && isTimerSettings(value.settings);
    else if (key === 'app.fableshot.training-presets.v1') valid = value?.version === 1 && Array.isArray(value.presets) && value.presets.length <= 64 &&
      Array.from(value.presets).every(isPreset) && new Set(value.presets.map((item: { id: string }) => item.id)).size === value.presets.length &&
      new Set(value.presets.map((item: { name: string }) => item.name.toLocaleLowerCase('ru-RU'))).size === value.presets.length;
    if (!valid) throw new Error(`Данные раздела ${key} не прошли проверку.`);
  }
  const diary = decoded.get(DIARY_KEY);
  if (!diary || !isDiary(diary)) throw new Error('В архиве отсутствует дневник.');
  const equipment = decoded.get('app.fableshot.equipment.v1');
  const notes = [...(diary.notes ?? []), ...diary.entries.flatMap(entry => entry.notes ?? [])];
  return { trainings: diary.entries.length,
    arrows: diary.entries.reduce((total, entry) => total + entry.practice.rounds.reduce((sum, round) => sum + round.series.reduce((sum, series) => sum + series.shots.length, 0), 0), 0),
    bows: equipment?.bows.length ?? 0, arrowSets: equipment?.arrows.length ?? 0, kits: equipment?.kits.length ?? 0,
    techniques: decoded.get('app.fableshot.techniques.v1')?.documents.length ?? 0,
    notes: notes.length, archivedNotes: notes.filter(note => note.deletedAtMs != null).length,
    rooms: diary.entries.filter(entry => entry.groupRoomHistory || entry.groupRoomName).length,
    tournaments: diary.tournaments?.length ?? 0, viewSettings: VIEW_DATA_KEYS.filter(key => values[key] !== null).length };
}

export function captureArchiveRecords(): DataRecords {
  const records = Object.fromEntries(DATA_KEYS.map(key => [key, appStorage.getItem(key)]));
  // Normalize the read-only legacy fallback, without modifying its original key.
  records[DIARY_KEY] = JSON.stringify(loadDiary());
  return records;
}

/** Projects validated data for transfer. Local rollback snapshots bypass this function. */
export function projectArchiveRecords(records: DataRecords, includeArchived: boolean): DataRecords {
  const projected = normalizeRecords(records);
  const [, equipmentKey, , techniqueKey, preferencesKey] = DATA_KEYS;
  const current = JSON.parse(records[DIARY_KEY]!) as Diary;
  const { groupSeries: _roomOperations, ...diary } = current;

  if (!includeArchived) {
    delete diary.nativeArchive;
    diary.entries = diary.entries.filter(entry => entry.deletedAt == null).map(entry =>
      entry.notes ? { ...entry, notes: entry.notes.filter(note => note.deletedAtMs == null) } : entry);
    if (diary.notes) diary.notes = diary.notes.filter(note => note.deletedAtMs == null);
    const activeIds = new Set(diary.entries.map(entry => entry.id));
    if (diary.tournaments) diary.tournaments = diary.tournaments.map(tournament => ({
      ...tournament, starts: tournament.starts.map(start => withSessions(start, start.sessionIds.filter(id => activeIds.has(id)))),
    }));
    if (diary.achievementLedger) {
      const removedIds = new Set(current.entries.filter(entry => entry.deletedAt != null).map(entry => entry.id));
      let validity: ReturnType<typeof achievementValidity> | undefined;
      diary.achievementLedger = { ...diary.achievementLedger, grants: diary.achievementLedger.grants.flatMap(grant => {
        if (!grant.sessionId || !removedIds.has(grant.sessionId)) return [grant];
        if (grant.stageRank || grant.seriesSwing) return [];
        if (dependsOnTraining(grant.id)) {
          if (grant.nativeSnapshot) return [];
          validity ??= achievementValidity(diary);
          if (!validity.get(`${grant.id}:${grant.scope}`)) return [];
        }
        const { sessionId: _removedSession, ...independentGrant } = grant;
        return [independentGrant];
      }) };
    }

    const equipment = JSON.parse(records[equipmentKey] ?? 'null') as EquipmentLibrary | null;
    if (equipment) {
      const available = selectableEquipment(equipment);
      if (available.bows.length + available.arrows.length + available.kits.length <
        equipment.bows.length + equipment.arrows.length + equipment.kits.length) {
        projected[equipmentKey] = JSON.stringify({ ...equipment, ...available });
      }
    }
    const techniques = JSON.parse(records[techniqueKey] ?? 'null') as TechniqueLibrary | null;
    if (techniques?.documents.some(document => document.archived)) {
      projected[techniqueKey] = JSON.stringify({ ...techniques, documents: techniques.documents.filter(document => !document.archived) });
    }
    const saved = JSON.parse(records[preferencesKey] ?? 'null') as { version: 1; preferences: TrainingPreferences } | null;
    if (saved?.preferences.rankAssignments?.some(assignment => assignment.deletedAtMs != null)) {
      projected[preferencesKey] = JSON.stringify({ ...saved, preferences: { ...saved.preferences,
        rankAssignments: saved.preferences.rankAssignments.filter(assignment => assignment.deletedAtMs == null) } });
    }
  }
  const serialized = JSON.stringify(diary);
  if (serialized !== JSON.stringify(current)) projected[DIARY_KEY] = serialized;
  return projected;
}

export function projectArchivePreview(preview: WebArchivePreview, includeArchived: boolean): WebArchivePreview {
  const records = projectArchiveRecords(preview.records, includeArchived);
  return { manifest: preview.manifest, ...(preview.protocols && {protocols:preview.protocols}), records, summary: validateArchiveRecords(records),
    ...(includeArchived && preview.nativeSource ? { nativeSource: preview.nativeSource } : {}) };
}

export function nativeArchiveReference(records: DataRecords): NativeArchiveReference | undefined {
  return (JSON.parse(records[DIARY_KEY] ?? 'null') as Diary | null)?.nativeArchive;
}

function protocolRefs(records:DataRecords) {
  const d=JSON.parse(records[DIARY_KEY]??'null') as Diary|null;
  const refs=new Map<string,number>();
  function add(ref?: {sha256:string; bytes:number}) {
    if (!ref) return;
    const {sha256,bytes}=ref;
    if(refs.has(sha256) && refs.get(sha256)!==bytes) throw Error('Размеры протокола расходятся.');
    refs.set(sha256,bytes);
  }
  for(const t of d?.tournaments??[]) {
    for(const file of t.attachments ?? []) add(file.original);
    for(const doc of t.book?.docs ?? []) add(doc.original);
    for(const start of t.starts) for(let item=start.imported;item;item=item.previous) add(item.original);
  }
  return refs;
}
export async function preserveArchiveSource(records: DataRecords, bytes?: Uint8Array,protocols?:Record<string,Uint8Array>): Promise<void> {
  for(const [hash,size] of protocolRefs(records)) {
    const data=protocols?.[hash]??await getNativeSource(hash);
    if(data.length!==size || await archiveDigest(data)!==hash) throw Error('Протокол повреждён.');
    if(protocols?.[hash]) await putNativeSource(data);
  }
  const reference = nativeArchiveReference(records);
  if (!reference) return;
  const source = bytes ?? await getNativeSource(reference.sha256);
  if (source.length !== reference.bytes || (bytes && await archiveDigest(bytes) !== reference.sha256)) {
    throw new Error('Контрольная сумма исходного архива Android не совпадает.');
  }
  if (bytes) await putNativeSource(bytes);
}

export async function createWebArchive(records: DataRecords, appVersion: string, createdAt = new Date().toISOString(),
  loadProtocol:(hash:string)=>Promise<Uint8Array>=getNativeSource): Promise<Uint8Array> {
  records = normalizeRecords(records);
  validateArchiveRecords(records);
  const payload = encoder.encode(JSON.stringify(records));
  const reference = nativeArchiveReference(records);
  const original = reference ? await getNativeSource(reference.sha256) : undefined;
  if (original && original.length !== reference!.bytes) throw new Error('Размер исходного архива Android не совпадает.');
  const manifest: WebManifest = { format: 'fableshot-web-archive', version: original ? 4 : 3, appVersion, createdAt,
    payloads: [{ path: payloadPath, bytes: payload.byteLength, sha256: await archiveDigest(payload) }] };
  if (original) manifest.payloads.push({ path: nativePath, bytes: original.length, sha256: reference!.sha256 });
  const originals:Record<string,[Uint8Array,{level:0}]>={};
  for(const [hash,size] of protocolRefs(records)) {
    const path='sources/protocols/'+hash;
    const source=await loadProtocol(hash);
    if(source.length!==size) throw Error('Изменился размер протокола.');
    manifest.version=5;
    manifest.payloads.push({path,bytes:size,sha256:hash});
    originals[path]=[source,{level:0}];
  }
  const bytes = zipSync({ ...originals,'manifest.json': encoder.encode(JSON.stringify(manifest)), [payloadPath]: [payload, { level: 0 }] as const,
    ...(original ? { [nativePath]: [original, { level: 0 }] as const } : {}) }, { level: 6 });
  await inspectWebArchive(bytes);
  return bytes;
}

export async function inspectWebArchive(bytes: Uint8Array): Promise<WebArchivePreview> {
  const files = unpackArchive(bytes);
  if (!Object.hasOwn(files, 'manifest.json') || files['manifest.json'].length > 1024 * 1024) throw new Error('Не найден допустимый manifest.json.');
  const manifest = JSON.parse(decoder.decode(files['manifest.json'])) as WebManifest;
  if (typeof manifest !== 'object' || manifest === null) throw new Error('Неверный манифест архива.');
  if ('formatVersion' in manifest) throw new Error('Это архив Android. Его перенос подключается отдельно; текущие данные не изменены.');
  const hasNative = manifest.version === 2 || manifest.version === 4 || manifest.version===5 && !!files[nativePath];
  const paths=Object.keys(files).filter(name=>name.startsWith('sources/protocols/'));
  const payloadCount = (hasNative ? 2 : 1)+(manifest.version===5?paths.length:0);
  if (manifest.format !== 'fableshot-web-archive' || (![1, 2, 3, 4, 5].includes(manifest.version)) || typeof manifest.appVersion !== 'string' ||
    typeof manifest.createdAt !== 'string' || !Number.isFinite(Date.parse(manifest.createdAt)) ||
    !Array.isArray(manifest.payloads) || manifest.payloads.length !== payloadCount || Object.keys(files).length !== payloadCount + 1) throw new Error('Неподдерживаемый формат архива.');
  const payload = manifest.payloads[0];
  const content = files[payloadPath];
  if (!content || payload?.path !== payloadPath || payload.bytes !== content.length || payload.sha256 !== await archiveDigest(content)) throw new Error('Размер или контрольная сумма архива не совпадают.');
  const rawRecords: unknown = JSON.parse(decoder.decode(content));
  if (manifest.version >= 3 &&
    (!rawRecords || typeof rawRecords !== 'object' || !DATA_KEYS.every(key => Object.hasOwn(rawRecords, key)))) {
    throw new Error('Неполный состав нового архива.');
  }
  const records = normalizeRecords(rawRecords);
  const summary = validateArchiveRecords(records);
  const reference = nativeArchiveReference(records as DataRecords);
  const nativeSource = files[nativePath];
  const sourcePayload = manifest.payloads[1];
  if (hasNative !== !!reference || hasNative !== !!nativeSource || (hasNative &&
    (sourcePayload?.path !== nativePath || sourcePayload.bytes !== nativeSource.length || reference!.bytes !== nativeSource.length ||
      sourcePayload.sha256 !== reference!.sha256 || await archiveDigest(nativeSource) !== reference!.sha256))) {
    throw new Error('В резервной копии отсутствует целый исходный архив Android.');
  }
  const refs=protocolRefs(records as DataRecords);
  if(paths.length!==refs.size || (manifest.version===5)!==(refs.size>0)) throw Error('Неполный комплект протоколов.');
  const protocols:Record<string,Uint8Array>={};
  const declarations=new Map(manifest.payloads.slice(hasNative?2:1).map(item=>[item.path,item]));
  for(const [hash,size] of refs) {
    const path='sources/protocols/'+hash;
    const source=files[path], declared=declarations.get(path);
    if(source?.length!==size || declared?.bytes!==size || declared.sha256!==hash || await archiveDigest(source)!==hash)
      throw Error('Оригинал протокола повреждён.');
    protocols[hash]=source;
  }
  return { manifest, records: records as DataRecords, summary, ...(refs.size && {protocols}), ...(nativeSource ? { nativeSource } : {}) };
}

export function archiveSourceToken(source?: Pick<Storage, 'getItem'>): string {
  if (!source) {
    const revision = appStorage.revision();
    if (revision) return revision;
  }
  return JSON.stringify([ACTIVE_DATA_KEY, ...DATA_KEYS, ...LEGACY_DATA_KEYS].map(key => (source ?? localStorage).getItem(key)));
}

export function captureArchiveState(allowInvalid = false): { records: DataRecords; token: string } {
  const token = archiveSourceToken();
  const records = Object.fromEntries(DATA_KEYS.map(key => [key, appStorage.getItem(key)]));
  if (records[DIARY_KEY] === null) {
    try { records[DIARY_KEY] = JSON.stringify(loadDiary()); }
    catch (error) { if (!allowInvalid) throw error; }
  }
  if (!allowInvalid) validateArchiveRecords(records);
  if (archiveSourceToken() !== token) throw new Error('Дневник изменился во время подготовки. Повтори действие.');
  return { records, token };
}

export function replaceArchiveRecords(records: DataRecords, expected: { records: DataRecords; token: string }, source?: Pick<Storage, 'getItem' | 'setItem'>): Promise<void> | void {
  records = normalizeRecords(records);
  validateArchiveRecords(records);
  if (Object.keys(expected.records).length !== DATA_KEYS.length || !DATA_KEYS.every(key => Object.hasOwn(expected.records, key)) ||
    Object.values(expected.records).some(value => value !== null && typeof value !== 'string')) throw new Error('Неверный снимок текущих данных.');
  if (archiveSourceToken(source) !== expected.token) throw new Error('Данные изменились после предпросмотра. Открой архив заново.');
  const state: StoredData = { version: 1, epoch: crypto.randomUUID(), records: structuredClone(records) };
  // Restoring a receipt preserves the award and its evidence without replaying a live celebration.
  const diary = state.records[DIARY_KEY] ? JSON.parse(state.records[DIARY_KEY]) as Diary : null;
  const grants = diary?.achievementLedger?.grants;
  if (diary && grants?.some(grant => grant.stageRank && !grant.notifiedAt)) {
    for (const grant of grants) if (grant.stageRank && !grant.notifiedAt) grant.notifiedAt = grant.earnedAt;
    state.records[DIARY_KEY] = JSON.stringify(diary);
  }
  const previous = { version: 1, savedAt: new Date().toISOString(), records: structuredClone(expected.records) };
  if (!source && appStorage.revision()) return appStorage.replace(state.records, JSON.stringify(previous), expected.token);
  source ??= localStorage;
  // Failure of either write leaves the old active data intact. No old keys are deleted.
  source.setItem(RECOVERY_DATA_KEY, JSON.stringify({ ...previous, originalSource: expected.token }));
  if (archiveSourceToken(source) !== expected.token) throw new Error('Дневник изменился при резервировании. Повтори действие.');
  source.setItem(ACTIVE_DATA_KEY, JSON.stringify(state));
}

export async function saveArchiveRecovery(expected: { records: DataRecords; token: string }): Promise<void> {
  validateArchiveRecords(expected.records);
  await appStorage.saveRecovery(JSON.stringify({ version: 1, savedAt: new Date().toISOString(), records: expected.records }), expected.token);
}

export function lastRecovery(source?: Pick<Storage, 'getItem'>): { savedAt: string; records: DataRecords; summary: ArchiveSummary } | null {
  const raw = source ? source.getItem(RECOVERY_DATA_KEY) : appStorage.recovery();
  if (raw === null) return null;
  const value = JSON.parse(raw);
  if (value?.version !== 1 || typeof value.savedAt !== 'string' || !Number.isFinite(Date.parse(value.savedAt))) throw new Error('Резервная копия повреждена.');
  return { savedAt: value.savedAt, records: normalizeRecords(value.records), summary: validateArchiveRecords(value.records) };
}
