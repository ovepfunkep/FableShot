import { setPhoto, validSeriesPhotos } from '../gallery.ts';
import type { SeriesPhoto } from '../gallery.ts';
import { targetSpecForConditions } from '../conditions.ts';
import type { Diary, DiaryEntry } from '../persistence.ts';
import { appendShotBatch, currentSeries, isRoundFull, roundShots } from '../practice.ts';
import { DEFAULT_TARGET, scoringProfileId } from '../target.ts';
import type { Shot, TargetSpec } from '../target.ts';
import { recordTrainingShot } from '../training-time.ts';
import { needsReview, reviewShot } from './review.ts';
import type { DraftMark } from './review.ts';

export type VisionSnapshot = {
  entryId: string;
  roundId: number;
  seriesId: number;
  spec: TargetSpec;
  numberedCount: number;
  capacity: number;
  expectedCount: number;
  revision: string;
};

export function visionSnapshot(diary: Diary, entry: DiaryEntry): VisionSnapshot | null {
  const { practice } = entry;
  if (entry.paused || entry.deletedAt || practice.savedAt !== null || entry.groupRoomName || entry.groupRoomHistory ||
    diary.groupSeries?.some(journal => (journal.trainingId ?? journal.entryId) === entry.id)) return null;
  const current = currentSeries(practice);
  if (!current || current.series.shots.length || isRoundFull(practice)) return null;
  const { round, series } = current;
  const spec = targetSpecForConditions(series.conditions);
  if (scoringProfileId(spec.profileId) !== DEFAULT_TARGET.profileId || spec.diameterMm !== 400 || (series.plannedCount ?? 3) > 12) return null;
  const capacity = practice.roundRule.unit === 'arrows'
    ? Math.min(12, practice.roundRule.limit! - roundShots(round).length) : 12;
  if (capacity < 1) return null;
  const last = practice.rounds.flatMap(item => item.series).reverse().find(item => item.shots.length > 0);
  const numberedCount = practice.numberedArrows === false ? 0 : series.conditions.equipment?.arrows.numberedCount ?? 0;
  return { entryId: entry.id, roundId: round.id, seriesId: series.id, spec, numberedCount, capacity,
    expectedCount: Math.min(capacity, series.plannedCount ?? last?.shots.length ?? 3),
    revision: JSON.stringify([entry.id, entry.startedAt, entry.trainingTime, practice.nextId, practice.roundRule,
      practice.numberedArrows ?? null, round]) };
}

export type VisionCommit = 'saved' | 'conflict' | 'invalid' | 'failed';

export async function commitVisionReview(snapshot: VisionSnapshot, marks: readonly DraftMark[],
  write: (change: (diary: Diary) => Diary, entryId: string) => Promise<boolean>,
  read: () => Diary | null, active: () => boolean, photo?: SeriesPhoto): Promise<VisionCommit> {
  const shots: Shot[] = [];
  const ids = new Set<string>();
  const numbers = new Set<number>();
  if (!marks.length || marks.length > snapshot.capacity) return 'invalid';
  for (const mark of marks) {
    const shot = reviewShot(mark, snapshot.spec);
    if (!shot || needsReview(mark, snapshot.spec) || ids.has(mark.id)) return 'invalid';
    ids.add(mark.id);
    if (mark.number !== undefined) {
      if (!Number.isInteger(mark.number) || mark.number < 1 || mark.number > snapshot.numberedCount || numbers.has(mark.number)) return 'invalid';
      numbers.add(mark.number);
    }
    shots.push(shot);
  }
  if (photo && !validSeriesPhotos([photo], new Set([snapshot.seriesId]))) return 'invalid';
  let applied = false;
  const markedAt = Date.now();
  try {
    const saved = await write(diary => {
      if (!active()) return diary;
      const entry = diary.entries.find(item => item.id === snapshot.entryId);
      if (!entry || visionSnapshot(diary, entry)?.revision !== snapshot.revision) return diary;
      const next = appendShotBatch(entry.practice, shots);
      if (!next) return diary;
      applied = true;
      const updated = recordTrainingShot(entry, next, markedAt);
      return { ...diary, entries: diary.entries.map(item => item === entry ? (photo ? setPhoto(updated, photo) : updated) : item) };
    }, snapshot.entryId);
    if (!saved) return 'failed';
    if (!applied) return 'conflict';
    const entry = read()?.entries.find(item => item.id === snapshot.entryId);
    const current = entry && currentSeries(entry.practice);
    return current?.round.id === snapshot.roundId && current.series.id === snapshot.seriesId &&
      current.series.shots.length === shots.length && current.series.shots.every((shot, index) => shot === shots[index])
      ? 'saved' : 'conflict';
  } catch {
    return 'failed';
  }
}
