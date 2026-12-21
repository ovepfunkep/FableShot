import type { FrameGeometry } from './vision/contracts.ts';
import type { Diary, DiaryEntry } from './persistence.ts';
import type { Series } from './practice.ts';
import type { TrainingPreferences } from './preferences.ts';
import { scoringProfileId, summarize } from './target.ts';

export const PHOTO_TTL_MS = 7 * 86400000;
export const MAX_PHOTO_CHARS = 1000000;
export type SeriesPhoto = { seriesId: number; capturedAt: number; jpeg: string; liked: boolean; geometry?: FrameGeometry };
export type GalleryItem = { entry: DiaryEntry; series: Series; photo?: SeriesPhoto; roundNumber: number; seriesNumber: number };
export const galleryEnabled = (p: TrainingPreferences) => p.galleryEnabled !== false;
export const autoLikeEnabled = (p: TrainingPreferences) => p.galleryAutoLike !== false;
export const autoDeleteEnabled = (p: TrainingPreferences) => p.galleryAutoDelete !== false;

function validPhotoGeometry(value: FrameGeometry | undefined): boolean {
  if (value === undefined) return true;
  if (!value || !value.crop || ![0,90,180,270].includes(value.orientation) ||
      ![value.width,value.height,value.crop.width,value.crop.height].every(n => Number.isSafeInteger(n) && n > 0) ||
      ![value.crop.x,value.crop.y].every(n => Number.isSafeInteger(n) && n >= 0)) return false;
  const rotated = value.orientation === 90 || value.orientation === 270;
  if (value.crop.x + value.crop.width > (rotated ? value.height : value.width) || value.crop.y + value.crop.height > (rotated ? value.width : value.height)) return false;
  const matrix = (v: unknown) => Array.isArray(v) && v.length === 9 && v.every(Number.isFinite);
  return (value.originalToPaper === null || matrix(value.originalToPaper)) && (value.spotMatrices === undefined ||
    Array.isArray(value.spotMatrices) && value.spotMatrices.length === 3 && value.spotMatrices.every(matrix));
}
export function validSeriesPhotos(value: unknown, seriesIds: Set<number>): value is SeriesPhoto[] {
  return Array.isArray(value) && value.every(photo => photo && Number.isSafeInteger(photo.seriesId) &&
    seriesIds.has(photo.seriesId) && Number.isSafeInteger(photo.capturedAt) && photo.capturedAt > 0 &&
    typeof photo.liked === 'boolean' && validPhotoGeometry(photo.geometry) && typeof photo.jpeg === 'string' && photo.jpeg.length <= MAX_PHOTO_CHARS &&
    /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(photo.jpeg) &&
    (photo.jpeg.length - 'data:image/jpeg;base64,'.length) % 4 === 0) &&
    new Set(value.map(photo => photo.seriesId)).size === value.length;
}
export function photoBytes(photo: SeriesPhoto): number {
  return (photo.jpeg.length - 'data:image/jpeg;base64,'.length) / 4 * 3 -
    (photo.jpeg.endsWith('==') ? 2 : photo.jpeg.endsWith('=') ? 1 : 0);
}
export function seriesItems(entry: DiaryEntry): GalleryItem[] {
  const photos = new Map(entry.galleryPhotos?.map(photo => [photo.seriesId, photo]));
  return entry.practice.rounds.flatMap((round, ri) => round.series.flatMap((series, si) => series.shots.length
    ? [{ entry, series, photo: photos.get(series.id), roundNumber: ri + 1, seriesNumber: si + 1 }] : []));
}
function compareBest(a: GalleryItem, b: GalleryItem) {
  const sa = summarize(a.series.shots), sb = summarize(b.series.shots);
  return (sb.average ?? 0) - (sa.average ?? 0) || b.series.shots.length - a.series.shots.length;
}
export function bestSeries(entry: DiaryEntry): GalleryItem | undefined {
  return seriesItems(entry).sort(compareBest)[0];
}
function comparisonKey(series: Series) {
  const c = series.conditions;
  return JSON.stringify([c.distanceMeters, scoringProfileId(c.targetProfileId), c.targetDiameterMm,
    c.equipment?.bow.category ?? null, series.shots.length]);
}
export function seriesStanding(item: GalleryItem, entries: readonly DiaryEntry[]) {
  const key = comparisonKey(item.series);
  const score = summarize(item.series.shots).points;
  const peers = entries.filter(entry => !entry.deletedAt && entry.practice.savedAt !== null)
    .flatMap(seriesItems).filter(peer => comparisonKey(peer.series) === key);
  const included = peers.some(peer => peer.entry.id === item.entry.id && peer.series.id === item.series.id);
  const totals = peers.map(peer => summarize(peer.series.shots).points);
  if (!included) totals.push(score);
  return { rank: 1 + totals.filter(value => value > score).length, total: totals.length,
    gap: totals.reduce((gap,value) => Math.max(gap, value-score), 0) };
}
export function setPhoto(entry: DiaryEntry, photo: SeriesPhoto): DiaryEntry {
  return { ...entry, galleryPhotos: [...(entry.galleryPhotos ?? []).filter(old => old.seriesId !== photo.seriesId), photo] };
}
export function togglePhotoLike(diary: Diary, entryId: string, seriesId: number): Diary {
  let changed = false;
  const entries = diary.entries.map(entry => {
    if (entry.id !== entryId || !entry.galleryPhotos?.some(photo => photo.seriesId === seriesId)) return entry;
    changed = true;
    return { ...entry, galleryPhotos: entry.galleryPhotos.map(photo => photo.seriesId === seriesId ? { ...photo, liked: !photo.liked } : photo) };
  });
  return changed ? { ...diary, entries } : diary;
}
export function finalizeGallery(previous: Diary, next: Diary, p: TrainingPreferences): Diary {
  let changed = false;
  const old = new Map(previous.entries.map(entry => [entry.id, entry]));
  const entries = next.entries.map(entry => {
    const before = old.get(entry.id);
    const photos = entry.galleryPhotos;
    if (!photos?.length) return entry;
    const valid = new Set(seriesItems(entry).map(item => item.series.id));
    const remaining = photos.filter(photo => valid.has(photo.seriesId));
    let current = remaining.length === photos.length ? entry : { ...entry, galleryPhotos: remaining };
    if (before && !before.practice.savedAt && entry.practice.savedAt && !entry.galleryBestEvaluated) {
      const best = bestSeries(current);
      current = { ...current, galleryBestEvaluated: true, galleryPhotos: remaining.map(photo =>
        galleryEnabled(p) && autoLikeEnabled(p) && best?.series.id === photo.seriesId ? { ...photo, liked: true } : photo) };
    }
    if (current !== entry) changed = true;
    return current;
  });
  return changed ? { ...next, entries } : next;
}
export function cleanGallery(diary: Diary, now: number, allUnliked = false): Diary {
  let changed = false;
  const entries = diary.entries.map(entry => {
    const photos = entry.galleryPhotos;
    if (!photos?.length) return entry;
    const kept = photos.filter(photo => photo.liked || (!allUnliked && (entry.practice.savedAt === null ||
      now - Math.max(photo.capturedAt, Date.parse(entry.practice.savedAt)) < PHOTO_TTL_MS)));
    if (kept.length === photos.length) return entry;
    changed = true;
    return { ...entry, galleryPhotos: kept };
  });
  return changed ? { ...diary, entries } : diary;
}
export function galleryItems(entries: readonly DiaryEntry[], filter: 'best' | 'liked' | 'all'): GalleryItem[] {
  const active = entries.filter(entry => !entry.deletedAt);
  const items = filter === 'best' ? active.filter(entry => entry.practice.savedAt !== null).flatMap(entry => {
    const best = bestSeries(entry); return best?.photo ? [best] : [];
  }) : active.flatMap(seriesItems).filter(item => item.photo && (filter === 'all' || item.photo.liked));
  return items.sort((a,b) => (b.photo?.capturedAt ?? 0) - (a.photo?.capturedAt ?? 0));
}
export function galleryStorage(entries: readonly DiaryEntry[]) {
  const photos = entries.flatMap(entry => entry.galleryPhotos ?? []);
  const liked = photos.filter(photo => photo.liked);
  const unliked = photos.filter(photo => !photo.liked);
  const bytes = (items: SeriesPhoto[]) => items.reduce((sum, photo) => sum + photoBytes(photo), 0);
  return { liked: liked.length, unliked: unliked.length, likedBytes: bytes(liked), unlikedBytes: bytes(unliked) };
}
export function formatPhotoBytes(bytes: number) {
  return bytes < 1024 ? bytes + ' Б' : bytes < 1024 * 1024 ? Math.round(bytes / 1024) + ' КБ' :
    (bytes / (1024 * 1024)).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' МБ';
}

/** Copy the actual frame before the native Vision session releases its file.
 * The compressed gallery image never feeds back into the detector. */
export async function captureSeriesPhoto(url: string, seriesId: number, liked: boolean, geometry?: FrameGeometry): Promise<SeriesPhoto> {
  const image = new Image();
  image.src = url;
  await image.decode();
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('Пустой кадр');
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Не удалось подготовить фотографию');
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  let jpeg = canvas.toDataURL('image/jpeg', .82);
  if (jpeg.length > MAX_PHOTO_CHARS) jpeg = canvas.toDataURL('image/jpeg', .6);
  const photo = { seriesId, capturedAt: Date.now(), liked, jpeg, ...(geometry && validPhotoGeometry(geometry) ? { geometry } : {}) };
  if (!validSeriesPhotos([photo], new Set([seriesId]))) throw new Error('Не удалось сохранить кадр');
  return photo;
}
