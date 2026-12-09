import { isLocalDate } from './import-source.ts';
import type { DiaryEntry } from './persistence.ts';
import type { Practice } from './practice.ts';

export type TrainingTime = {
  closedMs: number | null; activeSinceMs: number | null; partial: boolean;
  endedAt?: string;
  elapsedAtEndMs?: number;
  // Read older local data without changing its measured duration.
  startOffsetMs?: number;
};

const reportDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short' });
const reportClock = new Intl.DateTimeFormat('ru-RU', { timeStyle: 'short' });

export function reportedTrainingStart(entry: Pick<DiaryEntry, 'startedAt' | 'localDate' | 'source'>) {
  if (entry.source?.kind === 'mytargets' || isLocalDate(entry.startedAt)) {
    const localDate = entry.localDate ?? entry.startedAt;
    return isLocalDate(localDate) ? { iso: localDate, label: reportDate.format(new Date(`${localDate}T12:00:00`)) } : null;
  }
  const instant = new Date(entry.startedAt);
  if (!Number.isFinite(instant.getTime())) return null;
  return { iso: instant.toISOString(), label: `${reportDate.format(instant)} · ${reportClock.format(instant)}` };
}

const validMs = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

// Timing is stored on the training, never on a shot.

export function isTrainingTime(value: unknown, active: boolean): value is TrainingTime {
  if (!value || typeof value !== 'object') return false;
  const time = value as Partial<TrainingTime>;
  return (time.closedMs === null || validMs(time.closedMs)) &&
    (time.activeSinceMs === null || active && validMs(time.activeSinceMs)) &&
    (time.endedAt === undefined ? time.elapsedAtEndMs === undefined
      : typeof time.endedAt === 'string' && Number.isFinite(Date.parse(time.endedAt)) && validMs(time.elapsedAtEndMs)) &&
    (time.startOffsetMs === undefined || validMs(time.startOffsetMs)) && typeof time.partial === 'boolean';
}

export function startTrainingTime(now: number, previous?: TrainingTime, partial = false): TrainingTime {
  return { ...previous, closedMs: previous?.closedMs ?? null, activeSinceMs: now, partial: previous?.partial ?? partial };
}

export function stopTrainingTime(time: TrainingTime, now: number): TrainingTime {
  if (time.activeSinceMs === null) return time;
  if (now < time.activeSinceMs) return { ...time, activeSinceMs: null, partial: true };
  return { ...time, closedMs: Math.min(Number.MAX_SAFE_INTEGER, (time.closedMs ?? 0) + now - time.activeSinceMs), activeSinceMs: null };
}

export function finishTrainingTime(time: TrainingTime, now: number): TrainingTime {
  return time.elapsedAtEndMs === undefined ? stopTrainingTime(time, now)
    : { ...time, closedMs: time.elapsedAtEndMs, activeSinceMs: null };
}

export function elapsedTrainingTime(time: TrainingTime, now: number): number | null {
  const elapsed = time.elapsedAtEndMs ?? stopTrainingTime(time, now).closedMs;
  return elapsed === null ? null : Math.max(0, elapsed - (time.startOffsetMs ?? 0));
}

export function hasTrainingShots(practice: Practice): boolean {
  return practice.rounds.some(round => round.series.some(series => series.shots.length > 0));
}

export function recordTrainingShot(entry: DiaryEntry, practice: Practice, now: number): DiaryEntry {
  if (entry.source || entry.nativeArchiveSession) return { ...entry, practice };
  const at = new Date(now).toISOString();
  const first = !hasTrainingShots(entry.practice);
  const time = first ? startTrainingTime(now) : entry.trainingTime ?? startTrainingTime(now, undefined, true);
  return { ...entry, practice, ...(first ? { startedAt: at, createdAt: entry.createdAt ?? entry.startedAt } : {}),
    trainingTime: { ...time, endedAt: at, elapsedAtEndMs: stopTrainingTime(time, now).closedMs ?? 0 } };
}

export function resetEmptyTrainingTime(entry: DiaryEntry): DiaryEntry {
  if (entry.source || entry.nativeArchiveSession || entry.practice.savedAt !== null || !entry.trainingTime ||
      hasTrainingShots(entry.practice)) return entry;
  const { trainingTime: _trainingTime, ...draft } = entry;
  return { ...draft, startedAt: entry.createdAt ?? entry.startedAt };
}

export function formatTrainingTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} сек`;
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} ч ${minutes % 60} мин` : `${minutes} мин`;
}
