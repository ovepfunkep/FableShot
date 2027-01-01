import { setPhoto, validSeriesPhotos } from '../gallery.ts';
import type { SeriesPhoto } from '../gallery.ts';
import { targetSpecForConditions } from '../conditions.ts';
import type { Diary, DiaryEntry } from '../persistence.ts';
import { appendShotBatch, currentSeries, findSeries, isRoundFull, roundShots, startRound } from '../practice.ts';
import { supportsScore06Profile } from './contracts.ts';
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
  roundSplitSlotCount?: number;
  nextRoundCapacity?: number;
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
  if (!supportsScore06Profile(spec) || (series.plannedCount ?? 3) > 12) return null;
  // A deferred series has no official shots, but the next scan must leave
  // enough slots for it, including overflow from the preceding round.
  const previous = practice.rounds[practice.rounds.indexOf(round) - 1];
  let heldArrows = 0, heldSeries = 0;
  for (const draft of entry.visionDrafts ?? []) {
    const slots = draft.snapshot.roundSplitSlotCount ?? draft.snapshot.capacity;
    if (draft.snapshot.roundId === round.id) {
      heldArrows += Math.min(slots, Math.max(draft.snapshot.expectedCount, draft.marks.length));
      heldSeries++;
    } else if (draft.snapshot.roundId === previous?.id && draft.marks.length > slots) {
      heldArrows += Math.min(draft.marks.length - slots, draft.snapshot.nextRoundCapacity ?? 0);
      heldSeries++;
    }
  }
  const capacity = practice.roundRule.unit === 'arrows'
    ? Math.min(12, practice.roundRule.limit! - roundShots(round).length - heldArrows) : 12;
  if (capacity < 1) return null;
  const last = practice.rounds.flatMap(item => item.series).reverse().find(item => item.shots.length > 0);
  const numberedCount = practice.numberedArrows === false ? 0 : series.conditions.equipment?.arrows.numberedCount ?? 0;
  const expectedCount = Math.min(capacity, series.plannedCount ?? last?.shots.length ?? 3);
  const splitSlots = practice.roundRule.unit === 'arrows' && capacity < 12 ? capacity
    : practice.roundRule.unit === 'series' && round.series.filter(item => item.shots.length).length + heldSeries + 1 === practice.roundRule.limit
      ? expectedCount : undefined;
  return { entryId: entry.id, roundId: round.id, seriesId: series.id, spec, numberedCount, capacity,
    expectedCount,
    ...(splitSlots !== undefined && splitSlots < 12 && { roundSplitSlotCount: splitSlots,
      nextRoundCapacity: practice.roundRule.unit === 'arrows' ? Math.min(12, practice.roundRule.limit!) : 12 }),
    revision: JSON.stringify([entry.id, entry.startedAt, entry.trainingTime, practice.nextId, practice.roundRule,
      practice.numberedArrows ?? null, round]) };
}

export type VisionCommit = 'saved' | 'conflict' | 'invalid' | 'failed';

// A scanned batch has no observed release order. Sort its complete shot records
// by score; equal scores keep their relative order and all metadata stays attached.
export function compareScanScore(a: Shot, b: Shot): number { return b.points - a.points; }

export async function commitVisionReview(snapshot: VisionSnapshot, marks: readonly DraftMark[],
  write: (change: (diary: Diary) => Diary, entryId: string) => Promise<boolean>,
  read: () => Diary | null, active: () => boolean, photo?: SeriesPhoto,
  currentRoundMarks?: ReadonlySet<string>): Promise<VisionCommit> {
  const shots: Shot[] = [];
  const ids = new Set<string>();
  const numbers = new Set<number>();
  const followingShots: Shot[] = [];
  const followingNumbers = new Set<number>();
  if (!marks.length || marks.length > (currentRoundMarks ? 12 : snapshot.capacity)) return 'invalid';
  if (currentRoundMarks && (snapshot.roundSplitSlotCount === undefined || snapshot.nextRoundCapacity === undefined ||
      currentRoundMarks.size !== snapshot.roundSplitSlotCount || marks.length <= currentRoundMarks.size ||
      marks.length - currentRoundMarks.size > snapshot.nextRoundCapacity)) return 'invalid';
  for (const mark of marks) {
    const shot = reviewShot(mark, snapshot.spec);
    if (!shot || needsReview(mark, snapshot.spec) || ids.has(mark.id)) return 'invalid';
    ids.add(mark.id);
    const following = currentRoundMarks && !currentRoundMarks.has(mark.id);
    const groupNumbers = following ? followingNumbers : numbers;
    if (mark.number !== undefined) {
      if (!Number.isInteger(mark.number) || mark.number < 1 || mark.number > snapshot.numberedCount || groupNumbers.has(mark.number)) return 'invalid';
      groupNumbers.add(mark.number);
    }
    (following ? followingShots : shots).push(shot);
  }
  if (currentRoundMarks && shots.length !== currentRoundMarks.size) return 'invalid';
  shots.sort(compareScanScore);
  followingShots.sort(compareScanScore);
  if (photo && !validSeriesPhotos([photo], new Set([snapshot.seriesId]))) return 'invalid';
  let applied = false;
  let followingSeriesId: number | undefined;
  const markedAt = Date.now();
  try {
    const saved = await write(diary => {
      if (!active()) return diary;
      const entry = diary.entries.find(item => item.id === snapshot.entryId);
      if (!entry || visionSnapshot(diary, entry)?.revision !== snapshot.revision) return diary;
      let next = appendShotBatch(entry.practice, shots);
      if (!next) return diary;
      if (currentRoundMarks) {
        if (!isRoundFull(next)) return diary;
        const following = startRound(next);
        if (following === next) return diary;
        const completed = appendShotBatch(following, followingShots);
        const series = completed && currentSeries(completed)?.series;
        if (!completed || !series) return diary;
        followingSeriesId = series.id;
        next = completed;
      }
      let updated = recordTrainingShot(entry, next, markedAt);
      if (photo) {
        updated = setPhoto(updated, photo);
        if (followingSeriesId !== undefined) updated = setPhoto(updated, { ...photo, seriesId: followingSeriesId });
      }
      applied = true;
      return { ...diary, entries: diary.entries.map(item => item === entry ? updated : item) };
    }, snapshot.entryId);
    if (!saved) return 'failed';
    if (!applied) return 'conflict';
    const entry = read()?.entries.find(item => item.id === snapshot.entryId);
    const original = entry && findSeries(entry.practice, snapshot.seriesId);
    const current = entry && currentSeries(entry.practice);
    const sameShots = (actual: readonly Shot[], expected: readonly Shot[]) =>
      actual.length === expected.length && actual.every((shot, index) => shot === expected[index]);
    if (original?.round.id !== snapshot.roundId || !sameShots(original.series.shots, shots)) return 'conflict';
    if (!currentRoundMarks) return current?.series.id === snapshot.seriesId ? 'saved' : 'conflict';
    return current && current.round.id !== snapshot.roundId && current.series.id === followingSeriesId &&
      sameShots(current.series.shots, followingShots) ? 'saved' : 'conflict';
  } catch {
    return 'failed';
  }
}
