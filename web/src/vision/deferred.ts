import { targetSpecForConditions } from '../conditions.ts';
import { currentSeries, deleteSeries, findSeries, roundShots } from '../practice.ts';
import type { Practice } from '../practice.ts';
import { validSeriesPhotos, setPhoto } from '../gallery.ts';
import type { SeriesPhoto } from '../gallery.ts';
import type { Shot } from '../target.ts';
import type { Diary, DiaryEntry } from '../persistence.ts';
import { recordTrainingShot } from '../training-time.ts';
import { localFrameUrl } from './adapter.ts';
import { isVisionResult } from './contracts.ts';
import type { VisionResult } from './contracts.ts';
import { compareScanScore, visionSnapshot } from './commit.ts';
import type { VisionCommit, VisionSnapshot } from './commit.ts';
import { reviewShot, needsReview } from './review.ts';
import type { DraftMark, RejectedPrediction } from './review.ts';

export type DeferredReview = { result: VisionResult; marks: DraftMark[]; rejected: RejectedPrediction[]; roundMarkIds?: string[]; skippedNumberIds?: string[] };
export type StoredVisionDraft = DeferredReview & { snapshot: VisionSnapshot; capturedAt: number };
const MAX_RASTER_LENGTH = 8 * 1024 * 1024;
const MAX_TRAINING_RASTERS = 40 * 1024 * 1024;
const dataRaster = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;

export const isStoredRaster = (url: string) => url.length <= MAX_RASTER_LENGTH && dataRaster.test(url);

export function validVisionDrafts(value: unknown): value is StoredVisionDraft[] {
  return Array.isArray(value) && value.length <= 30 &&
    new Set(value.map(v => v?.snapshot?.seriesId)).size === value.length &&
    value.every((v: StoredVisionDraft) => v && Number.isSafeInteger(v.capturedAt) && v.capturedAt > 0 &&
      typeof v.snapshot?.entryId === 'string' && Number.isSafeInteger(v.snapshot.roundId) && Number.isSafeInteger(v.snapshot.seriesId) &&
      typeof v.snapshot.revision === 'string' && Number.isSafeInteger(v.snapshot.capacity) && v.snapshot.capacity >= 1 && v.snapshot.capacity <= 12 &&
      Number.isSafeInteger(v.snapshot.expectedCount) && v.snapshot.expectedCount >= 1 && v.snapshot.expectedCount <= 12 &&
      Number.isSafeInteger(v.snapshot.numberedCount) && v.snapshot.numberedCount >= 0 &&
      typeof v.snapshot.spec?.profileId === 'string' &&
      Number.isFinite(v.snapshot.spec.diameterMm) && Number.isFinite(v.snapshot.spec.shaftDiameterMm) &&
      typeof v.result?.sessionId === 'string' && isVisionResult(v.result, v.result.sessionId) &&
      v.result.frames.length > 0 && v.result.frames.length <= 4 && v.result.frames.every(f => isStoredRaster(f.url)) &&
      Array.isArray(v.marks) && v.marks.length <= 64 && new Set(v.marks.map(mark => mark?.id)).size === v.marks.length &&
      v.marks.every(mark => mark && typeof mark.id === 'string' &&
        typeof mark.miss === 'boolean' && (mark.point === null || (Number.isFinite(mark.point?.x) && Number.isFinite(mark.point?.y)))) &&
      Array.isArray(v.rejected) && v.rejected.length <= 256 && v.rejected.every(r => r && typeof r.sessionId === 'string' && typeof r.trackId === 'string') &&
      (v.skippedNumberIds === undefined || Array.isArray(v.skippedNumberIds) && v.skippedNumberIds.length <= 64 && v.skippedNumberIds.every(id => typeof id === 'string')) &&
      (v.roundMarkIds === undefined || Array.isArray(v.roundMarkIds) && v.roundMarkIds.length <= 12 && v.roundMarkIds.every(id => typeof id === 'string'))) &&
    value.reduce((n, d: StoredVisionDraft) => n + d.result.frames.reduce((m, f) => m + f.url.length, 0), 0) <= MAX_TRAINING_RASTERS;
}

export async function retainVisionDraft(snapshot: VisionSnapshot, draft: DeferredReview, capturedAt = Date.now()): Promise<StoredVisionDraft> {
  const frames = await Promise.all(draft.result.frames.map(async frame => {
    if (isStoredRaster(frame.url)) return frame;
    const url = localFrameUrl(frame.url, { available: true, source: 'camera' }, window.location.origin);
    if (!url) throw new Error('Исходное фото недоступно.');
    const response = await fetch(url, { redirect: 'error', credentials: 'same-origin', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('Исходное фото недоступно.');
    const blob = await response.blob();
    if (blob.size > 6 * 1024 * 1024) throw new Error('Фото слишком большое для черновика.');
    const header = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
    const mime = [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => header[i] === v) ? 'image/png'
      : header[0] === 255 && header[1] === 216 && header[2] === 255 ? 'image/jpeg' : null;
    if (!mime) throw new Error('Не удалось прочитать исходное фото.');
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(Error('Фото недоступно.'));
      reader.onerror = reader.onabort = () => reject(Error('Фото недоступно.'));
      reader.readAsDataURL(new Blob([blob], { type: mime }));
    });
    return { ...frame, url: data };
  }));
  const saved = { ...draft, snapshot, capturedAt, result: { ...draft.result, frames } };
  if (!validVisionDrafts([saved])) throw new Error('Не удалось сохранить черновик Vision.');
  return saved;
}

function reserveNext(practice: Practice, drafts: readonly StoredVisionDraft[]): Practice {
  const current = currentSeries(practice)!;
  const local = drafts.filter(d => d.snapshot.roundId === current.round.id);
  const held = (d: StoredVisionDraft) =>
    Math.min(d.snapshot.roundSplitSlotCount ?? d.snapshot.capacity, Math.max(d.snapshot.expectedCount, d.marks.length));
  const previousRound = practice.rounds.at(-2);
  const overflow = drafts.filter(d => d.snapshot.roundId === previousRound?.id &&
    d.snapshot.roundSplitSlotCount !== undefined && d.marks.length > d.snapshot.roundSplitSlotCount);
  const reserved = overflow.reduce((n, d) => n + d.marks.length - d.snapshot.roundSplitSlotCount!, 0);
  const nextRound = practice.roundRule.unit === 'arrows'
    ? roundShots(current.round).length + reserved + local.reduce((sum, d) => sum + held(d), 0) >= practice.roundRule.limit!
    : practice.roundRule.unit === 'series' && current.round.series.filter(s => s.shots.length).length + local.length + overflow.length >= practice.roundRule.limit!;
  const nextSeries = { id: practice.nextId + (nextRound ? 1 : 0), shots: [], conditions: current.series.conditions,
    ...(current.series.progressBaselineId !== undefined && { progressBaselineId: current.series.progressBaselineId }) };
  const rounds = nextRound ? [...practice.rounds, { id: practice.nextId, series: [nextSeries] }]
    : [...practice.rounds.slice(0, -1), { ...current.round, series: [...current.round.series, nextSeries] }];
  const fillsFollowing = nextRound && local.some(d => d.snapshot.roundSplitSlotCount !== undefined &&
    d.marks.length > d.snapshot.roundSplitSlotCount && (practice.roundRule.unit === 'arrows'
      ? d.marks.length - d.snapshot.roundSplitSlotCount >= (practice.roundRule.limit ?? Infinity)
      : practice.roundRule.unit === 'series' && practice.roundRule.limit === 1));
  if (fillsFollowing) rounds.push({ id: practice.nextId + 2, series: [{ ...nextSeries, id: practice.nextId + 3 }] });
  return { ...practice, rounds, nextId: practice.nextId + (fillsFollowing ? 4 : nextRound ? 2 : 1) };
}

export function storeVisionDraft(diary: Diary, draft: StoredVisionDraft, replacing = false): Diary {
  const entry = diary.entries.find(x => x.id === draft.snapshot.entryId);
  if (!entry || entry.practice.savedAt || entry.paused || entry.deletedAt) return diary;
  const previous = entry.visionDrafts ?? [];
  if (replacing ? !previous.some(d => d.snapshot.seriesId === draft.snapshot.seriesId)
    : visionSnapshot(diary, entry)?.revision !== draft.snapshot.revision) return diary;
  const visionDrafts = [...previous.filter(d => d.snapshot.seriesId !== draft.snapshot.seriesId), draft];
  if (!validVisionDrafts(visionDrafts)) throw new Error('Не хватает места для черновика Vision.');
  const practice = replacing ? entry.practice : reserveNext(entry.practice, visionDrafts);
  return { ...diary, entries: diary.entries.map(x => x === entry ? { ...entry, practice, visionDrafts } : x) };
}

export function dropVisionDraft(diary: Diary, entryId: string, seriesId: number): Diary {
  const entry = diary.entries.find(x => x.id === entryId);
  if (!entry?.visionDrafts?.some(d => d.snapshot.seriesId === seriesId)) return diary;
  const target = findSeries(entry.practice, seriesId);
  const practice = target && !target.series.shots.length ? deleteSeries(entry.practice, seriesId) : entry.practice;
  return { ...diary, entries: diary.entries.map(x => x === entry ? { ...entry, practice,
    visionDrafts: entry.visionDrafts!.filter(d => d.snapshot.seriesId !== seriesId) } : x) };
}

export async function commitDeferredVisionDraft(draft: StoredVisionDraft, marks: readonly DraftMark[],
  write: (edit: (diary: Diary) => Diary, entryId?: string) => Promise<boolean>, read: () => Diary | null,
  active: () => boolean, photo?: SeriesPhoto, split?: ReadonlySet<string>): Promise<VisionCommit> {
  const snapshot = draft.snapshot;
  let applied: DiaryEntry | undefined;
  const pick = (diary: Diary) => diary.entries.find(item => item.id === snapshot.entryId);
  const matches = (entry: DiaryEntry | undefined) => entry && !entry.deletedAt && !entry.paused && !entry.practice.savedAt &&
    entry.visionDrafts?.some(item => item.snapshot.seriesId === snapshot.seriesId && item.capturedAt === draft.capturedAt);
  const sameSpec = (entry: DiaryEntry, seriesId: number) => {
    const target = findSeries(entry.practice, seriesId);
    return target && target.round.id === snapshot.roundId && !target.series.shots.length &&
      JSON.stringify(targetSpecForConditions(target.series.conditions)) === JSON.stringify(snapshot.spec) &&
      (entry.practice.numberedArrows === false ? 0 : target.series.conditions.equipment?.arrows.numberedCount ?? 0) === snapshot.numberedCount;
  };
  if (split && (snapshot.roundSplitSlotCount === undefined || snapshot.nextRoundCapacity === undefined ||
      split.size !== snapshot.roundSplitSlotCount || marks.length <= split.size ||
      marks.length - split.size > snapshot.nextRoundCapacity)) return 'invalid';
  if (!marks.length || marks.length > (split ? 12 : snapshot.capacity) || new Set(marks.map(mark => mark.id)).size !== marks.length ||
      photo && !validSeriesPhotos([photo], new Set([snapshot.seriesId]))) return 'invalid';
  const shots: Shot[] = [];
  const laterShots: Shot[] = [];
  const numbers = new Set<number>(), laterNumbers = new Set<number>();
  for (const mark of marks) {
    const shot = reviewShot(mark, snapshot.spec);
    if (!shot || needsReview(mark, snapshot.spec)) return 'invalid';
    const later = split && !split.has(mark.id);
    const groupNumbers = later ? laterNumbers : numbers;
    if (mark.number !== undefined) {
      if (!Number.isInteger(mark.number) || mark.number < 1 || mark.number > snapshot.numberedCount || groupNumbers.has(mark.number)) return 'invalid';
      groupNumbers.add(mark.number);
    }
    (later ? laterShots : shots).push(shot);
  }
  if (split && shots.length !== split.size) return 'invalid';
  shots.sort(compareScanScore);
  laterShots.sort(compareScanScore);
  try {
    const saved = await write(diary => {
      const entry = pick(diary);
      if (!active() || !entry || !matches(entry) || !sameSpec(entry, snapshot.seriesId)) return diary;
      const { roundRule } = entry.practice;
      const round = entry.practice.rounds.find(r => r.id === snapshot.roundId)!;
      if (roundRule.unit === 'arrows' && roundShots(round).length + shots.length > roundRule.limit! ||
          roundRule.unit === 'series' && round.series.filter(s => s.shots.length).length >= roundRule.limit!) return diary;
      const planned = (shots: Shot[], previous?: number) => shots.length > (previous ?? 3) ? { plannedCount: shots.length } : {};
      const rounds = entry.practice.rounds.map(r => r === round ? { ...r, series: r.series.map(s => s.id === snapshot.seriesId
        ? { ...s, shots, ...planned(shots, s.plannedCount) } : s) } : r);
      let nextId = entry.practice.nextId;
      let nextSeriesId: number | undefined;
      if (split) {
        const filled = roundRule.unit === 'arrows' ? roundShots(round).length + shots.length === roundRule.limit
          : roundRule.unit === 'series' && round.series.filter(s => s.shots.length).length + 1 === roundRule.limit;
        if (!filled) return diary;
        const ri = entry.practice.rounds.indexOf(round);
        const following = rounds[ri + 1];
        const source = round.series.find(s => s.id === snapshot.seriesId)!;
        if (following && (roundRule.unit === 'arrows' && roundShots(following).length + laterShots.length > roundRule.limit! ||
          roundRule.unit === 'series' && following.series.filter(s => s.shots.length).length + 1 > roundRule.limit!)) return diary;
        const nextSeries = { id: nextId++, conditions: source.conditions, shots: laterShots, ...planned(laterShots) };
        nextSeriesId = nextSeries.id;
        if (following) {
          const reservedEmpty = rounds[ri + 2] && following.series.length === 1 && !following.series[0].shots.length &&
            !entry.visionDrafts?.some(d => d.snapshot.roundId === following.id);
          rounds[ri + 1] = { ...following, series: reservedEmpty ? [nextSeries] : [nextSeries, ...following.series] };
        }
        else rounds.splice(ri + 1, 0, { id: nextId++, series: [nextSeries] });
      }
      const practice = { ...entry.practice, rounds, nextId };
      const next = entry.trainingTime?.endedAt && Date.parse(entry.trainingTime.endedAt) > draft.capturedAt
        ? { ...entry, practice } : recordTrainingShot(entry, practice, draft.capturedAt);
      let withPhoto = photo ? setPhoto(next, photo) : next;
      if (photo && nextSeriesId !== undefined) withPhoto = setPhoto(withPhoto, { ...photo, seriesId: nextSeriesId });
      applied = { ...withPhoto, visionDrafts: entry.visionDrafts!.filter(d => d.snapshot.seriesId !== snapshot.seriesId) };
      return { ...diary, entries: diary.entries.map(x => x === entry ? applied! : x) };
    }, snapshot.entryId);
    if (!saved) return 'failed';
    const liveDiary = read();
    const live = liveDiary && pick(liveDiary);
    return applied && live && findSeries(live.practice, snapshot.seriesId)?.series.shots.length === shots.length &&
      !live.visionDrafts?.some(d => d.snapshot.seriesId === snapshot.seriesId) ? 'saved' : 'conflict';
  } catch { return 'failed'; }
}
