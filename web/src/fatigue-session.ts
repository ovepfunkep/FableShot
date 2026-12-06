import { fatigueAfterSeriesClose } from './fatigue-analysis.ts';
import type { FatigueBreak, FatigueComparison } from './fatigue-analysis.ts';
import type { Practice } from './practice.ts';

type Snapshot = { breaks: FatigueBreak[]; event?: FatigueComparison; dismissed?: true };
const empty: Snapshot = { breaks: [] };
function storageKey(id: string) {
  return `app.fableshot.fatigue.v1.${encodeURIComponent(id)}`;
}

function validWindow(window: FatigueComparison['base'] | undefined, minimumKnown: number) {
  return window && Number.isSafeInteger(window.seriesCount) && window.seriesCount >= 3 &&
    Number.isSafeInteger(window.known) && window.known >= minimumKnown &&
    Number.isFinite(window.rmsMm) && window.rmsMm > 1 &&
    Number.isFinite(window.center?.x) && Number.isFinite(window.center?.y);
}

type FatigueStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void | Promise<void>;
};

/** The journal permits registered keys only. Keep per-entry snapshots in one optional local record. */
export function createFatigueStorageAdapter(storage: FatigueStorage, recordKey: string): FatigueStorage {
  function records(): Record<string, string> {
    const raw = storage.getItem(recordKey);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
        Object.entries(parsed).some(([key, value]) => !key.startsWith('app.fableshot.fatigue.v1.') || typeof value !== 'string')) {
      throw new Error('Не удалось прочитать историю признаков утомления.');
    }
    return parsed as Record<string, string>;
  }
  return {
    getItem(key) {
      const current = records();
      return Object.hasOwn(current, key) ? current[key] : null;
    },
    setItem(key, value) {
      return storage.setItem(recordKey, JSON.stringify({ ...records(), [key]: value }));
    },
  };
}

export function createFatigueSessionStore(storage: FatigueStorage) {
  const snapshots = new Map<string, Snapshot | null>();
  const freshEvents = new Set<string>();
  const listeners = new Set<() => void>();
  let writes = Promise.resolve();

  function read(id: string): Snapshot | null {
    const cached = snapshots.get(id);
    if (cached !== undefined) return cached;
    let snapshot: Snapshot | null = null;
    try {
      const raw = storage.getItem(storageKey(id));
      if (raw === null) snapshot = empty;
      else {
        const { breaks, event, dismissed } = JSON.parse(raw) as Snapshot;
        if (Array.isArray(breaks) && breaks.every(item => Number.isSafeInteger(item?.seriesId) && item.seriesId > 0 &&
          typeof item.interrupted === 'boolean') && (dismissed === undefined || dismissed === true) &&
          (event === undefined || event && Number.isSafeInteger(event.seriesId) && event.seriesId > 0 &&
            validWindow(event.base, 18) && validWindow(event.recent, 12) && Number.isFinite(event.shiftMm) && event.shiftMm >= 0 &&
            Number.isFinite(event.relativeChangePercent))) snapshot = { breaks, event, dismissed };
      }
    } catch { /* Leave an unreadable feature record intact and suppress live notices for this entry. */ }
    snapshots.set(id, snapshot);
    return snapshot;
  }

  function save(id: string, snapshot: Snapshot) {
    snapshots.set(id, snapshot);
    writes = writes.then(() => storage.setItem(storageKey(id), JSON.stringify(snapshot))).catch(() => {
      // Keep the in-memory state when the optional local record cannot be saved.
    });
    listeners.forEach(listener => listener());
    return writes;
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  function rememberBreak(id: string, seriesId: number, interrupted = false) {
    const snapshot = read(id);
    const boundary = snapshot?.breaks.find(item => item.seriesId === seriesId);
    if (!snapshot || (boundary && (boundary.interrupted || !interrupted))) return;
    return save(id, { ...snapshot, breaks: [...snapshot.breaks.filter(item => item.seriesId !== seriesId), { seriesId, interrupted }] });
  }

  function recordClose(id: string, before: Practice, after: Practice, seriesId: number, enabled: boolean) {
    if (!enabled) return;
    const snapshot = read(id);
    if (!snapshot || snapshot.dismissed || snapshot.event) return;
    const event = fatigueAfterSeriesClose(before, after, seriesId, enabled, snapshot.breaks);
    if (!event) return;
    freshEvents.add(id);
    return save(id, { ...snapshot, event });
  }

  function dismiss(id: string) {
    const snapshot = read(id);
    if (snapshot && !snapshot.dismissed) return save(id, { ...snapshot, dismissed: true });
  }

  function takeEntrance(id: string, animations: boolean, reducedMotion: boolean) {
    return freshEvents.delete(id) && animations && !reducedMotion;
  }

  return { read, subscribe, rememberBreak, recordClose, dismiss, takeEntrance };
}
