import type { ReportSnapshot } from './report-export.ts';
import { getTargetProfile, spotOffsets, spotPoint, targetMapMinimum, zoneColor } from './target.ts';
import { paperToPreview } from './vision/geometry.ts';

export async function bestSeriesArt(best: NonNullable<ReportSnapshot['bestSeries']>, showScores: boolean) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 360;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const photo = best.photo;
  if (photo) {
    try {
      const img = new Image();
      img.src = photo.jpeg;
      await img.decode();
      const scale = Math.min(360 / img.naturalWidth, 360 / img.naturalHeight);
      const width = img.naturalWidth * scale, height = img.naturalHeight * scale;
      const x = (360 - width) / 2, y = (360 - height) / 2;
      ctx.drawImage(img, x, y, width, height);
      if (photo.geometry) {
        const { layoutPhotoCallouts } = await import('./PhotoCallouts.tsx');
        const geometry = photo.geometry;
        const marks = best.series.shots.flatMap((shot, index) => {
          const contact = shot.point ?? shot.missPoint;
          const point = contact && paperToPreview(geometry, { x, y, width, height }, spotPoint(contact, shot.spot));
          return point ? [{ id: String(index), point, score: shot.code, number: shot.physicalArrowNumber }] : [];
        });
        for (const mark of layoutPhotoCallouts(marks, 360, 360)) {
          const { point, label } = mark;
          if (showScores) {
            ctx.beginPath(); ctx.moveTo(point.x, point.y); ctx.lineTo(label.x, label.y);
            ctx.strokeStyle = '#252c28'; ctx.lineWidth = 3; ctx.stroke();
            ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.3; ctx.stroke();
            const color = zoneColor(mark.score === 'X' ? 10 : Number(mark.score));
            ctx.fillStyle = color; ctx.beginPath(); ctx.roundRect(label.x - 17, label.y - 9.5, 34, 19, 5); ctx.fill(); ctx.stroke();
            ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.strokeStyle = '#121713'; ctx.lineWidth = 2.7;
            const score = mark.number === undefined ? String(mark.score) : `${mark.score} · ${mark.number}`;
            ctx.strokeText(score, label.x, label.y); ctx.fillStyle = '#fff'; ctx.fillText(score, label.x, label.y);
          }
          ctx.beginPath(); ctx.arc(point.x, point.y, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = '#fff'; ctx.fill(); ctx.strokeStyle = '#111'; ctx.lineWidth = 2; ctx.stroke();
        }
      }
      return canvas;
    } catch { /* An unreadable saved photo should not block exporting the report. */ }
  }
  const profile = getTargetProfile(best.series.conditions.targetProfileId);
  if (!profile) return null;
  const scale = 165 / targetMapMinimum(profile);
  const position = (x: number, y: number) => [180 + x * scale, 180 + y * scale] as const;
  for (const spot of spotOffsets(profile)) {
    for (const ring of [...profile.zones].reverse()) {
      ctx.beginPath(); ctx.arc(...position(0, spot), ring.outerRadius * scale, 0, Math.PI * 2);
      ctx.fillStyle = zoneColor(ring.points); ctx.fill(); ctx.lineWidth = 1; ctx.strokeStyle = '#50504a'; ctx.stroke();
    }
  }
  for (const shot of best.series.shots) {
    const point = shot.point ?? shot.missPoint;
    if (!point) continue;
    const p = spotPoint(point, shot.spot), [x, y] = position(p.x, p.y);
    ctx.beginPath(); ctx.arc(x, y, showScores ? 8 : 4, 0, Math.PI * 2);
    ctx.fillStyle = '#202020'; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.stroke();
    if (showScores) {
      ctx.fillStyle = '#fff'; ctx.font = 'bold 9px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(shot.code, x, y);
    }
  }
  return canvas;
}
