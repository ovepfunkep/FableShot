/** One atomic record after restoration; untouched legacy keys remain a recovery source. */
import { openIndexedJournal } from './indexed-journal.ts';
import type { JournalSnapshot } from './indexed-journal.ts';
import type { Diary } from './persistence.ts';
import { demoMode } from './demo-mode.ts';

export const ACTIVE_DATA_KEY = 'app.fableshot.active-data.v1';
export const RECOVERY_DATA_KEY = 'app.fableshot.recovery-data.v1';
export const CORE_DATA_KEYS = [
  'app.fableshot.practice-diary.v1', 'app.fableshot.equipment.v1', 'app.fableshot.training-presets.v1',
  'app.fableshot.techniques.v1', 'app.fableshot.training-preferences.v1',
  'app.fableshot.technique-settings.v1', 'app.fableshot.timer-settings.v1',
] as const;
export const VIEW_DATA_KEYS = [
  'app.fableshot.report-views.v1', 'app.fableshot.target-zoom.training.v1',
  'app.fableshot.target-zoom.editor.v1', 'app.fableshot.target-zoom-position.v1',
] as const;
export type ViewDataKey = typeof VIEW_DATA_KEYS[number];
export const DATA_KEYS = [...CORE_DATA_KEYS, ...VIEW_DATA_KEYS] as const;
export const LEGACY_DATA_KEYS = ['app.fableshot.practice-pilot.v1', 'app.fableshot.practice-pilot.v2', 'app.fableshot.practice-pilot.v3'] as const;
export type DataRecords = Record<string, string | null>;
export type StoredData = { version: 1; epoch: string; records: DataRecords };
// Optional local-only event history, outside the existing ZIP schema.
export const FATIGUE_DATA_KEY = 'app.fableshot.fatigue.v1';
const allowed = new Set<string>([...DATA_KEYS, ...LEGACY_DATA_KEYS, FATIGUE_DATA_KEY]);

export function isViewDataKey(key: string): key is ViewDataKey {
  return (VIEW_DATA_KEYS as readonly string[]).includes(key);
}

export function validViewRecord(key: ViewDataKey, raw: string): boolean {
  try {
    const value: unknown = JSON.parse(raw);
    if (key === VIEW_DATA_KEYS[0]) {
      return Array.isArray(value) && value.length <= 20 && value.every(item =>
        item && typeof item.id === 'string' && item.id.length <= 256 &&
        item.fields && typeof item.fields === 'object' && !Array.isArray(item.fields) &&
        Object.keys(item.fields).length <= 64 &&
        Object.entries(item.fields).every(([name, field]) => name.length <= 80 &&
          (field === null || typeof field === 'number' && Number.isFinite(field) ||
            typeof field === 'string' && field.length <= 2048))) &&
        new Set(value.map(item => item.id)).size === value.length;
    }
    if (key === VIEW_DATA_KEYS[3]) {
      if (!value || typeof value !== 'object') return false;
      const { x, y } = value as { x?: number; y?: number };
      return typeof x === 'number' && typeof y === 'number' &&
        Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1;
    }
    return typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 8;
  } catch { return false; }
}

function legacyViewValue(source: Pick<Storage, 'getItem'>, key: ViewDataKey): string | null {
  try {
    const raw = source.getItem(key);
    return raw !== null && validViewRecord(key, raw) ? raw : null;
  } catch { return null; }
}

export function decodeStoredData(raw: string): StoredData {
  const value = JSON.parse(raw) as Partial<StoredData> | null;
  if (!value || value.version !== 1 || typeof value.epoch !== 'string' || !value.epoch || !value.records ||
    typeof value.records !== 'object' || Array.isArray(value.records) ||
    Object.entries(value.records).some(([key, value]) => !allowed.has(key) || (value !== null && typeof value !== 'string')) ||
    !CORE_DATA_KEYS.every(key => Object.hasOwn(value.records!, key))) throw new Error('Не удалось прочитать выбранный дневник. Исходные данные сохранены.');
  return value as StoredData;
}

/** A stale tab must reload, rather than write its old form into a newly restored diary. */
export function createAppStorage(source: () => Pick<Storage, 'getItem' | 'setItem'>) {
  let openedEpoch: string | undefined;
  function current() {
    const raw = source().getItem(ACTIVE_DATA_KEY);
    const state = raw === null ? null : decodeStoredData(raw);
    const epoch = state?.epoch ?? 'legacy';
    if (openedEpoch !== undefined && openedEpoch !== epoch) throw new Error('Дневник заменён в другом окне. Обнови приложение.');
    openedEpoch = epoch;
    return state;
  }
  function checkKey(key: string) { if (!allowed.has(key)) throw new Error('Этот раздел не зарегистрирован в хранилище.'); }
  return {
    getItem(key: string): string | null {
      checkKey(key);
      const state = current();
      if (isViewDataKey(key) && (!state || !Object.hasOwn(state.records, key))) return legacyViewValue(source(), key);
      return state ? state.records[key] ?? null : source().getItem(key);
    },
    setItem(key: string, value: string): void {
      checkKey(key);
      const state = current();
      if (state) source().setItem(ACTIVE_DATA_KEY, JSON.stringify({ ...state, records: { ...state.records, [key]: value } }));
      else source().setItem(key, value);
    },
  };
}

const legacyStorage = createAppStorage(() => localStorage);
let indexed: Awaited<ReturnType<typeof openIndexedJournal>> | null = null;
let active: JournalSnapshot | null = null;
let pending: Promise<unknown> = Promise.resolve();
let replaced = false;
let revisionPrefix = '';
const newRevision = () => revisionPrefix + crypto.randomUUID();
const journalChanges = new EventTarget();

export function onJournalCommit(listener: () => void) {
  journalChanges.addEventListener('commit', listener);
  return () => journalChanges.removeEventListener('commit', listener);
}

export async function initializeAppStorage(isDiary: (value: unknown) => value is Diary): Promise<void> {
  const storage = await openIndexedJournal();
  try {
    let loaded = await storage.read();
    if (!loaded) {
      const records = Object.fromEntries([...DATA_KEYS, ...LEGACY_DATA_KEYS].map(key => [key, legacyStorage.getItem(key)]));
      const raw = records[DATA_KEYS[0]];
      let diary: Diary | null = null;
      if (raw !== null) {
        try {
          const parsed: unknown = JSON.parse(raw);
          if (isDiary(parsed)) diary = parsed;
        } catch { /* Keep the original unreadable record available for recovery. */ }
      }
      if (diary) records[DATA_KEYS[0]] = null;
      loaded = { revision: newRevision(), records, diary, recovery: localStorage.getItem(RECOVERY_DATA_KEY) };
      await storage.write(loaded, null);
    }
    if (loaded.diary && !isDiary(loaded.diary)) {
      throw new Error('Хранилище содержит неверный дневник. Исходные данные сохранены.');
    }
    // Import previous local view settings once, not after a full archive restore.
    if (VIEW_DATA_KEYS.some(key => !Object.hasOwn(loaded!.records, key))) {
      const records = { ...loaded.records };
      for (const key of VIEW_DATA_KEYS) if (!Object.hasOwn(records, key)) records[key] = legacyViewValue(localStorage, key);
      const migrated = { ...loaded, records, revision: newRevision() };
      await storage.write(migrated, loaded);
      loaded = migrated;
    }
    indexed = storage;
    active = loaded;
  } catch (cause) {
    storage.close();
    throw cause;
  }
}

export const DEMO_DATABASE = 'fableshot-demo-journal-v1';
const demoRevisionPrefix = 'fableshot-demo:';

export async function initializeDemoStorage(isDiary: (value: unknown) => value is Diary,
  seed: () => { diary: Diary; records: DataRecords } | Promise<{ diary: Diary; records: DataRecords }>): Promise<void> {
  if (!demoMode) throw new Error('Тестовый дневник доступен только на локальном адресе демо.');
  const refuse = () => new Error('На адресе демо уже есть сторонние данные. Открой демо в отдельном профиле браузера.');
  if (typeof indexedDB.databases !== 'function') {
    throw new Error('Для проверки изоляции демо нужен современный браузер с поддержкой IndexedDB.databases().');
  }
  const databases = await indexedDB.databases();
  if (databases.some(database => database.name !== DEMO_DATABASE)) throw refuse();
  // Inspect storage presence only. The demo never migrates legacy data or imports view settings.
  if (!databases.some(database => database.name === DEMO_DATABASE) && localStorage.length) throw refuse();
  const storage = await openIndexedJournal(DEMO_DATABASE);
  try {
    let loaded = await storage.read();
    if (!loaded) {
      if (localStorage.length) throw refuse();
      const fixture = await seed();
      if (localStorage.length) throw refuse();
      if (!isDiary(fixture.diary)) throw new Error('Не удалось проверить тестовый дневник.');
      const { addDemoPhotos } = await import('./demo-photos.ts');
      const diary = addDemoPhotos(fixture.diary);
      if (!isDiary(diary)) throw new Error('Не удалось проверить тестовые фотографии.');
      loaded = { ...fixture, diary, revision: demoRevisionPrefix + crypto.randomUUID(), recovery: null };
      await storage.write(loaded, null, true);
    } else if (typeof loaded.revision !== 'string' || !loaded.revision.startsWith(demoRevisionPrefix) || !isDiary(loaded.diary)) {
      throw refuse();
    } else {
      const { addDemoPhotos } = await import('./demo-photos.ts');
      const diary = addDemoPhotos(loaded.diary);
      if (diary !== loaded.diary) {
        if (!isDiary(diary)) throw new Error('Не удалось проверить тестовые фотографии.');
        const enriched = { ...loaded, diary, revision: demoRevisionPrefix + crypto.randomUUID() };
        await storage.write(enriched, loaded);
        loaded = enriched;
      }
    }
    indexed = storage;
    active = loaded;
    revisionPrefix = demoRevisionPrefix;
  } catch (cause) {
    storage.close();
    throw cause;
  }
}

function commit(change: (previous: JournalSnapshot) => JournalSnapshot): Promise<void> {
  const operation = pending.then(async () => {
    if (replaced) throw new Error('Дневник заменён. Открой приложение заново.');
    const previous = active!;
    const next = change(previous);
    await indexed!.write(next, previous);
    active = next;
    journalChanges.dispatchEvent(new Event('commit'));
  });
  pending = operation.catch(() => {});
  return operation;
}

export const appStorage = {
  getItem(key: string): string | null {
    if (!active) return legacyStorage.getItem(key);
    if (key === DATA_KEYS[0] && active.diary) return JSON.stringify(active.diary);
    return active.records[key] ?? null;
  },
  setItem(key: string, value: string): Promise<void> | void {
    if (!active) return legacyStorage.setItem(key, value);
    if (!allowed.has(key) || key === DATA_KEYS[0]) throw new Error('Этот раздел записывается отдельно.');
    const expected = active.records[key];
    return commit(previous => {
      if (key !== DATA_KEYS[4] && previous.records[key] !== expected) throw new Error('Данные изменились. Повтори действие.');
      return { ...previous, revision: newRevision(), records: { ...previous.records, [key]: value } };
    });
  },
  updateView(key: ViewDataKey, update: (raw: string | null) => string): Promise<void> | void {
    const validate = (raw: string | null) => {
      const next = update(raw);
      if (!validViewRecord(key, next)) throw new Error('Недопустимые настройки отображения.');
      return next;
    };
    if (!active) return legacyStorage.setItem(key, validate(legacyStorage.getItem(key)));
    return commit(previous => {
      const value = validate(previous.records[key] ?? null);
      return { ...previous, revision: newRevision(), records: { ...previous.records, [key]: value } };
    });
  },
  readDiary(): Diary | null { return active?.diary ?? null; },
  writeDiary(diary: Diary, expected: Diary): Promise<void> | void {
    if (!active) return legacyStorage.setItem(DATA_KEYS[0], JSON.stringify(diary));
    return commit(previous => {
      if (previous.diary && previous.diary !== expected) throw new Error('Дневник изменился. Повтори действие.');
      return { ...previous, revision: newRevision(), diary, records: { ...previous.records, [DATA_KEYS[0]]: null } };
    });
  },
  revision(): string | null { return active?.revision ?? null; },
  recovery(): string | null { return active ? active.recovery : localStorage.getItem(RECOVERY_DATA_KEY); },
  saveRecovery(recovery: string, revision: string): Promise<void> {
    return commit(previous => {
      if (previous.revision !== revision) throw new Error('Дневник изменился во время подготовки. Повтори действие.');
      return { ...previous, revision: newRevision(), recovery };
    });
  },
  replace(records: DataRecords, recovery: string, revision: string): Promise<void> {
    const diary: Diary = JSON.parse(records[DATA_KEYS[0]]!);
    return commit(previous => {
      if (previous.revision !== revision) throw new Error('Данные изменились после предпросмотра. Открой архив заново.');
      return { revision: newRevision(), records: { ...records, [DATA_KEYS[0]]: null }, diary, recovery };
    }).then(() => { replaced = true; });
  },
};
