import { bestSeries } from './gallery.ts';
import type { SeriesPhoto } from './gallery.ts';
import type { Diary, DiaryEntry } from './persistence.ts';
import type { Series } from './practice.ts';
import { getTargetProfile, spotOffsets, spotPoint, zoneColor } from './target.ts';

const PHOTO_BUDGET = 3_000_000;
const MAX_DEMO_PHOTO_CHARS = 72_000;
const MAX_RECENT_SERIES = 12;
const RECENT_ENTRIES = 5;
type DemoPhotoFactory = (entry: DiaryEntry, series: Series, liked: boolean) => SeriesPhoto | null;

/** A deliberately synthetic gallery preview, never used as camera/detector input. */
export function drawDemoPhoto(entry: DiaryEntry, series: Series, liked: boolean): SeriesPhoto | null {
  const profile = getTargetProfile(series.conditions.targetProfileId);
  if (!profile || !entry.practice.savedAt) return null;
  const canvas = document.createElement('canvas');
  canvas.width = profile.vertical ? 260 : 400;
  canvas.height = profile.vertical ? 480 : 400;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const { width, height } = canvas;
  const cx = width / 2, cy = height / 2 - 9;
  const radius = profile.vertical ? 116 : 166;
  const surface = ctx.createLinearGradient(0, 0, width, height);
  surface.addColorStop(0, '#aba79c');
  surface.addColorStop(1, '#807d74');
  ctx.fillStyle = surface;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#e6e2d4';
  ctx.fillRect(11, 10, width - 22, height - 31);
  ctx.lineWidth = .75;
  for (const offset of spotOffsets(profile)) {
    for (const zone of [...profile.zones].reverse()) {
      ctx.fillStyle = zoneColor(zone.points);
      ctx.strokeStyle = zone.points <= 4 ? '#777' : '#38342a';
      ctx.beginPath();
      ctx.arc(cx, cy + offset * radius, zone.outerRadius * radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  for (const shot of series.shots) {
    const contact = shot.point ?? shot.missPoint;
    if (!contact) continue;
    const point = spotPoint(contact, shot.spot);
    const x = cx + point.x * radius, y = cy + point.y * radius;
    const hole = Math.max(2, Math.min(4, radius * (series.conditions.equipment?.arrows.diameterMm ?? 6) / series.conditions.targetDiameterMm));
    ctx.beginPath();
    ctx.arc(x, y, hole + 1, 0, Math.PI * 2);
    ctx.fillStyle = '#eee8d7';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, hole, 0, Math.PI * 2);
    ctx.fillStyle = '#39342c';
    ctx.fill();
  }
  // Raster watermark distinguishes the mock photo from an actual saved image.
  ctx.fillStyle = '#272b2c';
  ctx.font = 'bold 10px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('ДЕМО · СИНТЕТИЧЕСКОЕ ФОТО', cx, height - 7);
  const jpeg = canvas.toDataURL('image/jpeg', .72);
  if (!jpeg.startsWith('data:image/jpeg;base64,/9j/') || jpeg.length > MAX_DEMO_PHOTO_CHARS) return null;
  return { seriesId: series.id, capturedAt: Date.parse(entry.practice.savedAt), jpeg, liked,
    geometry: { width, height, orientation: 0, crop: { x: 0, y: 0, width, height },
      originalToPaper: [1 / radius, 0, -cx / radius, 0, 1 / radius, -cy / radius, 0, 0, 1] } };
}

/** Enrich only the known fictional seed sessions. GalleryBestEvaluated makes this
 * one-shot per entry: after a tester unlikes/deletes seeded photos, don't recreate them.
 * Keep earlier photos, all scores and journal metadata unchanged. */
export function addDemoPhotos(diary: Diary, render: DemoPhotoFactory = drawDemoPhoto): Diary {
  const eligible = diary.entries.filter(entry => /^demo-training-\d{2}$/.test(entry.id) &&
    !entry.deletedAt && !!entry.practice.savedAt && !entry.galleryBestEvaluated);
  const recent = new Set([...eligible].sort((a, b) => b.practice.savedAt!.localeCompare(a.practice.savedAt!))
    .slice(0, RECENT_ENTRIES).map(entry => entry.id));
  let budget = PHOTO_BUDGET;
  const plans = eligible.flatMap(entry => {
    const series = entry.practice.rounds.flatMap(round => round.series).filter(end => end.shots.length);
    const best = bestSeries(entry)?.series;
    return best && series.length ? [{
      entry, series, best, photos: [...(entry.galleryPhotos ?? [])],
      present: new Set(entry.galleryPhotos?.map(photo => photo.seriesId)), added: 0,
    }] : [];
  });
  function add(plan: typeof plans[number], end: Series) {
    if (plan.present.has(end.id)) return;
    const photo = render(plan.entry, end, end.id === plan.best.id);
    if (!photo || photo.jpeg.length > MAX_DEMO_PHOTO_CHARS || photo.jpeg.length > budget) return;
    plan.photos.push(photo);
    plan.present.add(end.id);
    budget -= photo.jpeg.length;
    plan.added++;
  }
  // Ensure each fictional training receives a preview before adding extras.
  for (const plan of plans) add(plan, plan.series[0]);
  for (const plan of plans) add(plan, plan.best);
  for (const plan of plans.filter(plan => recent.has(plan.entry.id))) {
    for (const end of plan.series.slice(0, MAX_RECENT_SERIES)) add(plan, end);
  }
  const changed = new Map(plans.filter(plan => plan.added).map(plan => [plan.entry.id, plan]));
  if (!changed.size) return diary;
  const entries = diary.entries.map(entry => {
    const plan = changed.get(entry.id);
    return plan ? { ...entry, galleryPhotos: plan.photos, galleryBestEvaluated: true as const } : entry;
  });
  return { ...diary, entries };
}
