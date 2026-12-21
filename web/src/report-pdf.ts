import { reportArrowCount } from './report-export.ts';
import { bestSeriesArt } from './best-series-art.ts';
import { PDFDocument, rgb } from 'pdf-lib';
import type { PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { wrapPdfText } from './technique-pdf.ts';
import type { ReportSnapshot } from './report-export.ts';
import { formatAverage } from './preferences.ts';
import { getTargetProfile, MISS_RING_WIDTH, spotOffsets, summarize, targetMapMinimum, zoneColor } from './target.ts';
import { targetSpecForConditions } from './conditions.ts';
import type { Point } from './target.ts';
import { HIT_MAP_GRID_SIZE, hitDensity, hitMapLimit, knownHitMarkers, knownMissPoints } from './hit-map.ts';
import type { HitMarker } from './hit-map.ts';
import { numberedArrowMapExtent } from './numbered-arrow-analysis.ts';
import { achievementRarityFor, ACHIEVEMENT_RARITY_LABELS, getAchievementDefinition } from './achievement-catalog.ts';
import type { StatisticFeature } from './statistics-visibility.ts';
import { reportSectionShown } from './report-composition.ts';
import type { ExportSection, ReportComposition } from './report-composition.ts';
import { chartScale } from './chart-metrics.ts';
import { rankDisplayLabel } from './sport-ranks.ts';
import { distributionHeight, distributionWidth, reportDistribution } from './report-distribution.ts';

const hex = (value: string) => rgb(parseInt(value.slice(1, 3), 16) / 255, parseInt(value.slice(3, 5), 16) / 255, parseInt(value.slice(5, 7), 16) / 255);
const ink = hex('#101b43'), muted = hex('#485779'), accent = hex('#334dc3'), dark = hex('#111632');
const paper = hex('#f3f6ff'), edge = hex('#d8e0f6'), frost = hex('#bddaff');
const zones = ['#455347', '#f6f5eb', '#f6f5eb', '#242b2e', '#242b2e', '#359ac3', '#359ac3', '#e94c40', '#e94c40', '#f6d544', '#f6d544'];
const arrowColors = ['#005a9c', '#c34700', '#007c6d', '#8c3d99', '#9a6600', '#b02d50', '#445569', '#476c00'];

/** A standalone A4 report: vector statistics and complete series, never the PNG poster. */
export async function createReportPdf(snapshot: ReportSnapshot, fonts: { regular: Uint8Array; bold: Uint8Array }, composition?: ReportComposition): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle('FableShot — тренировка'); pdf.setAuthor('FableShot'); pdf.setSubject('Подробная статистика тренировки');
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(fonts.regular, { subset: true });
  const bold = await pdf.embedFont(fonts.bold, { subset: true });
  const supported = new Set(font.getCharacterSet());
  const left = 42, width = 511, bottom = 52;
  let page!: PDFPage, y = 0, section = '';
  const shown = (feature: StatisticFeature) => !snapshot.disabledStatistics.includes(feature);
  const includes = (section: ExportSection) => reportSectionShown(snapshot, composition, section);
  const showShots = composition?.showShots ?? shown('result');
  const decimal = (value: number | null | undefined, precise = snapshot.hundredths) => value == null ? '—' : formatAverage(value, precise);
  function text(value: string, x: number, top: number, size = 10, heavy = false, color = ink) {
    const printable = Array.from(value, char => supported.has(char.codePointAt(0)!) ? char : '□').join('');
    page.drawText(printable, { x, y: top - size, size, font: heavy ? bold : font, color });
  }
  function lines(value: string, maxWidth: number, size = 10, heavy = false) {
    return value.split(/\r?\n/).flatMap(line => line ? wrapPdfText(line, maxWidth, part => (heavy ? bold : font).widthOfTextAtSize(part, size)) : ['']);
  }
  function box(x: number, top: number, w: number, h: number, fill = rgb(1, 1, 1)) {
    const r = 10;
    page.drawSvgPath(`M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`,
      { x, y: top, color: fill, borderColor: edge, borderWidth: .6 });
  }
  function newPage(title: string) {
    section = title; page = pdf.addPage([595, 842]);
    page.drawRectangle({ x: 0, y: 0, width: 595, height: 842, color: paper });
    page.drawRectangle({ x: 0, y: 774, width: 595, height: 68, color: dark });
    for (const radius of [30, 52, 77]) page.drawCircle({ x: 560, y: 834, size: radius, borderColor: frost, borderWidth: .8, borderOpacity: .12 });
    text('FABLESHOT', left, 819, 16, true, frost);
    text(title, 205, 814, 10, false, rgb(.9, .94, .88));
    y = 752;
  }
  function ensure(height: number) {
    if (y - height >= bottom) return false;
    newPage(section);
    return true;
  }
  function heading(title: string, keep = 100) {
    const wrapped = lines(title, width, 16, true);
    ensure(Math.max(keep, wrapped.length * 23 + 45));
    for (const line of wrapped) { text(line, left, y, 16, true); y -= 23; }
    y -= 8;
  }
  function paragraph(value: string, size = 10, color = muted, indent = 0) {
    for (const line of lines(value, width - indent, size)) { ensure(size + 7); text(line, left + indent, y, size, false, color); y -= size + 6; }
    y -= 5;
  }
  function metrics(values: { label: string; value: string }[]) {
    if (!values.length) return;
    const columns = Math.min(values.length, 3), gap = 10, w = (width - gap * (columns - 1)) / columns;
    for (let start = 0; start < values.length; start += columns) {
      ensure(84);
      values.slice(start, start + columns).forEach((metric, index) => {
        const x = left + index * (w + gap);
        box(x, y, w, 68); text(metric.label, x + 13, y - 10, 8, false, muted);
        let size = 21;
        while (bold.widthOfTextAtSize(metric.value, size) > w - 26 && size > 10) size--;
        text(metric.value, x + 13, y - 29, size, true);
      }); y -= 82;
    }
  }
  function trend(values: { label: string; value: number }[], title: string) {
    for (let start = 0; start < values.length; start += 24) {
      const samples = values.slice(start, start + 24);
      ensure(225); text(`${title}${values.length > 24 ? ` · ${start + 1}–${start + samples.length}` : ''}`, left, y, 12, true); y -= 24;
      box(left, y, width, 172);
      const x0 = left + 29, x1 = left + width - 18, top = y - 20, base = y - 139;
      const { lower, upper, ticks } = chartScale(samples.map(sample => sample.value), 'average');
      const position = (value: number) => base + (value - lower) * (top - base) / (upper - lower);
      for (const value of ticks) {
        const at = position(value);
        page.drawLine({ start: { x: x0, y: at }, end: { x: x1, y: at }, color: edge, thickness: .6 });
        text(decimal(value, false), left + 7, at + 4, 7, false, muted);
      }
      const points = samples.map((sample, index) => ({ x: samples.length === 1 ? (x0 + x1) / 2 : x0 + index * (x1 - x0) / (samples.length - 1), y: position(sample.value) }));
      points.forEach((point, index) => {
        if (index) page.drawLine({ start: points[index - 1], end: point, color: accent, thickness: 1.6 });
        page.drawCircle({ ...point, size: 2.4, color: accent });
        const label = decimal(samples[index].value);
        text(label, point.x - font.widthOfTextAtSize(label, 7) / 2, point.y + 14, 7, true, accent);
        if (samples.length <= 12 || index % 3 === 0 || index === samples.length - 1) text(samples[index].label, point.x - 8, base - 10, 7, false, muted);
      }); y -= 190;
    }
  }
  function target(conditions: ReportSnapshot['analysis'][number]['conditions'], center: Point, radius: number, extent: number, showMissRing = false, showLayout = false) {
    const profile = getTargetProfile(conditions.targetProfileId);
    if (!profile) return;
    for (const offset of showLayout ? spotOffsets(profile) : [0]) {
      const y = center.y - offset * radius / extent;
      if (showMissRing) page.drawCircle({ x: center.x, y,
        size: radius * (profile.zones.at(-1)!.outerRadius + MISS_RING_WIDTH) / extent, color: hex('#536052') });
      for (const zone of [...profile.zones].reverse()) page.drawCircle({ x: center.x, y, size: radius * zone.outerRadius / extent,
        color: hex(zones[zone.points]), borderColor: muted, borderWidth: .3 });
    }
  }
  function dot(point: HitMarker, center: Point, radius: number, extent: number, color = ink) {
    const x = center.x + point.x * radius / extent, y = center.y - point.y * radius / extent;
    page.drawCircle({ x, y, size: 2.1, color, borderColor: rgb(1, 1, 1), borderWidth: .6 });
    if (point.lineCut) page.drawSvgPath('M 0 -1.8 L 1.8 0 L 0 1.8 L -1.8 0 Z', {
      x, y, color: hex(zoneColor(point.lineCut)), borderColor: point.lineCut === 3 || point.lineCut === 4 ? paper : ink, borderWidth: .35,
    });
  }

  newPage('ПОДРОБНЫЙ ОТЧЁТ');
  heading(snapshot.title);
  if (snapshot.startLabel) paragraph(snapshot.startLabel, 10);
  snapshot.conditions.forEach((condition, i) => paragraph(`${snapshot.conditions.length > 1 ? `${i + 1}. ` : ''}${condition}`, 10));
  if (includes('result')) metrics([
    { label: 'РЕЗУЛЬТАТ', value: `${snapshot.result.points} / ${snapshot.result.maximum}` },
    ...(shown('average') ? [{ label: 'СРЕДНИЙ БАЛЛ', value: snapshot.average }] : []),
    ...(shown('volume') ? [{ label: 'СТРЕЛ', value: String(snapshot.result.maximum / 10) }] : []),
    ...(shown('training_time') && snapshot.duration ? [{ label: 'ДЛИТЕЛЬНОСТЬ', value: snapshot.duration }] : []),
  ]);
  if (includes('focus') && snapshot.focus.length) { heading('Фокус тренировки'); snapshot.focus.forEach(focus => paragraph(focus)); }
  if (includes('norms')) {
    heading('Нормативы', 145);
    const rank = snapshot.trainingPace, evaluation = rank.evaluation;
    const coverage = snapshot.confirmedExerciseCoverage;
    if (!evaluation) paragraph(rank.reason ?? 'Нет данных для сравнения.');
    else {
      ensure(85); box(left, y, width, 72);
      text(`Уровень по среднему · ${snapshot.trainingPaceLabel}`, left + 15, y - 12, 19, true, accent);
      const sample = [rank.classLabel, shown('volume') && reportArrowCount(evaluation.entered),
        shown('average') && `средний ${decimal(evaluation.average)}`, `сетка на ${evaluation.exercise.arrows} стрел`];
      text(sample.filter(Boolean).join(' · '), left + 15, y - 38, 9, false, muted);
      const next = evaluation.next;
      text(next ? `Следующий: ${next.label} · от ${decimal(next.score / evaluation.exercise.arrows, true)} за стрелу` : 'Высший доступный уровень по этой сетке', left + 15, y - 56, 9, true, accent);
      y -= 86;
    }
    const confirmed = snapshot.confirmedExercise;
    if (confirmed) {
      const evidence = ['Подтверждённое упражнение', confirmed.label, confirmed.classLabel,
        shown('result') && `${confirmed.evaluation.points} очков`, shown('volume') && coverage?.label];
      paragraph(evidence.filter(Boolean).join(' · '), 10, accent);
      if (shown('volume') && coverage?.explanation) paragraph(coverage.explanation, 8);
    }
    if (evaluation || confirmed) paragraph('Официальное присвоение разряда требует выполнения условий ЕВСК.', 8);
  }
  if (includes('mean_trend')) trend(snapshot.rounds.flatMap(round => round.series.map(series => ({ label: `${round.number}.${series.number}`, value: summarize(series.shots).average ?? 0 }))), 'Средний балл по сериям');

  if (includes('records') && snapshot.records.length) {
    heading('Личные рекорды');
    snapshot.records.forEach(record => { ensure(45); text(record.label, left, y, 11, true); y -= 19; paragraph(`${record.previousValue} → ${record.value}`, 11, accent); });
  }
  if (includes('best_series') && snapshot.bestSeries) {
    const best = snapshot.bestSeries;
    heading('Лучшая серия');
    const art = await bestSeriesArt(best, showShots);
    if (art) {
      ensure(125);
      const image = await pdf.embedPng(art.toDataURL('image/png'));
      page.drawImage(image, { x: left + width - 112, y: y - 104, width: 112, height: 112 });
    }
    paragraph(`Раунд ${best.roundNumber} · серия ${best.seriesNumber} · ${best.points}/${best.maximum}`, 11, accent);
    paragraph(`Средний ${decimal(best.average)} · Топ ${best.rank} из ${best.total}`, 10);
    if (art) y -= 85;
  }
  if (includes('achievements') && snapshot.achievements.length) {
    heading('Достижения тренировки');
    for (const group of snapshot.achievements) {
      const rule = getAchievementDefinition(group.leading.id);
      if (!rule) continue;
      const title = lines(rule.title, width, 12, true);
      ensure(title.length * 21 + 32);
      for (const line of title) { text(line, left, y, 12, true, accent); y -= 21; }
      paragraph(`${ACHIEVEMENT_RARITY_LABELS[achievementRarityFor(rule, group.leading.scope)]} · ${rule.flavor}`, 9);
      for (const grant of group.additional) {
        const tier = getAchievementDefinition(grant.id);
        if (tier) paragraph(`• ${tier.title} · ${ACHIEVEMENT_RARITY_LABELS[achievementRarityFor(tier, grant.scope)]}`, 9, muted, 14);
      }
    }
  }

  if (includes('series')) {
    for (const round of snapshot.rounds) {
      const seriesHeader = () => {
        box(left, y, width, 24, paper);
        text('Серия', left + 10, y - 6, 9, true);
        if (showShots) text('Попадания', left + 108, y - 6, 9, true);
        text('Очки', left + 366, y - 6, 9, true);
        text('Ср.', left + 422, y - 6, 9, true);
        text('Σ', left + 480, y - 6, 9, true);
        y -= 26;
      };
      const firstCard = showShots ? Math.max(38, Math.ceil(Math.min(round.series[0].shots.length, 90) / 11) * 18 + 7) : 38;
      heading(`Раунд ${round.number}`, firstCard + 100);
      const summary = [shown('result') && `${round.result.points}/${round.result.maximum}`,
        shown('average') && `средний ${decimal(round.result.average)}`,
        shown('volume') && reportArrowCount(round.result.maximum / 10),
        includes('norms') && round.rank.label && `${round.rank.finalResult ? 'По очкам' : 'Темп'} · ${rankDisplayLabel(round.rank.label)}`].filter(Boolean).join(' · ');
      if (summary) paragraph(summary, 11, accent);
      seriesHeader();
      let cumulative = 0;
      for (const series of round.series) {
        const result = summarize(series.shots);
        cumulative += result.points;
        for (let start = 0; start < series.shots.length; start += showShots ? 90 : series.shots.length) {
          const shots = series.shots.slice(start, start + 90);
          const last = !showShots || start + shots.length === series.shots.length;
          const showVolume = last && shown('volume');
          const height = Math.max(start && showVolume ? 36 : 25, showShots ? Math.ceil(shots.length / 11) * 18 + 7 : 25);
          if (ensure(height + 2)) {
            text(`Раунд ${round.number} · продолжение`, left, y, 12, true);
            y -= 24;
            seriesHeader();
          }
          box(left, y, width, height);
          text(`Р${round.number} · Серия ${series.number}`, left + 10, y - 7, 9, true);
          if (start) text('продолжение', left + 10, y - 19, 7, false, muted);
          if (last) {
            if (showVolume) text(reportArrowCount(series.shots.length), left + 10, y - (start ? 27 : 17), 8, false, muted);
            if (shown('result')) {
              text(`${result.points}/${result.maximum}`, left + 366, y - 7, 9, true);
              text(String(cumulative), left + 480, y - 7, 9, true, accent);
            }
            if (shown('average')) text(decimal(result.average), left + 422, y - 7, 9);
          }
          if (showShots) shots.forEach((shot, i) => {
            const x = left + 106 + (i % 11) * 22, top = y - 4 - Math.floor(i / 11) * 18;
            page.drawRectangle({ x, y: top - 16, width: 18, height: 16, color: hex(zones[shot.points]) });
            text(shot.code, x + (18 - bold.widthOfTextAtSize(shot.code, 8)) / 2, top - 3, 8, true, shot.points === 0 || shot.points === 3 || shot.points === 4 ? rgb(1, 1, 1) : ink);
          });
          y -= height + 2;
        }
      }
      y -= 8;
    }
  }

  for (const [index, scope] of snapshot.analysis.entries()) {
    const general = includes('general_score') && scope.composite?.total !== undefined;
    const progress = includes('progress_score') && scope.progress.length > 0;
    const map = includes('hit_map') && scope.shots.some(shot => shot.point || shot.missPoint);
    const distribution = includes('distribution');
    if (!general && !progress && !map && !distribution) continue;
    heading(snapshot.analysis.length > 1 ? `Аналитика · условия ${index + 1}` : 'Аналитика', 125);
    if (snapshot.analysis.length > 1) paragraph(snapshot.conditions[index], 10);
    if (includes('result') && snapshot.analysis.length > 1) metrics([
      ...(shown('result') ? [{ label: 'ОЧКИ', value: `${scope.result.points}/${scope.result.maximum}` }] : []),
      ...(shown('average') ? [{ label: 'СРЕДНИЙ', value: decimal(scope.result.average) }] : []),
      ...(shown('grouping') ? [{ label: snapshot.spreadLabel, value: scope.spread === null ? '—' : `${decimal(scope.spread)} мм` }] : []),
      ...(shown('offset') && scope.geometry ? [{ label: 'СМЕЩЕНИЕ ОТ ЦЕНТРА', value: `${decimal(scope.geometry.shiftMm)} мм` }] : []),
      ...(shown('zone_trend') ? [{ label: 'ДОЛЯ ДЕСЯТОК', value: `${decimal(scope.distribution[10] / scope.shots.length * 100)}%` }] : []),
      ...(shown('volume') ? [{ label: 'СТРЕЛ', value: String(scope.shots.length) }] : []),
    ]);
    const composite = scope.composite;
    function drawGeneralScore() {
      if (!general || composite?.total === undefined) return;
      heading('Общие очки');
      metrics([{ label: 'CG3', value: `${decimal(composite.total, true)} / 105` }]);
      const components = [
        { label: 'За попадания', value: composite.base, max: 100 },
        ...(shown('grouping') ? [{ label: 'За кучность', value: composite.groupBonus, max: 4 }] : []),
        ...(shown('stability') ? [{ label: 'За стабильность', value: composite.stabilityBonus, max: 1 }] : []),
      ];
      ensure(components.length * 37 + 20);
      for (const component of components) {
        text(component.label, left, y, 10); text(`${decimal(component.value, true)} / ${component.max}`, left + 403, y, 10, true, accent);
        page.drawRectangle({ x: left, y: y - 23, width, height: 4, color: edge });
        if (component.value !== undefined) page.drawRectangle({ x: left, y: y - 23, width: width * Math.max(0, Math.min(1, component.value / component.max)), height: 4, color: accent });
        y -= 37;
      } y -= 10;
    }
    function drawProgress() {
      if (!progress) return;
      heading('Прогресс в этих условиях');
      scope.progress.forEach(progress => {
        const value = progress.relativePercent == null ? `${decimal(progress.rawIncrease, true)} балла`
          : `${progress.relativePercent >= 0 ? '+' : ''}${decimal(progress.relativePercent, true)}%`;
        paragraph(`${value}${progress.fullRankAvailable ? '' : ' · предварительно'} · средний ${decimal(progress.baselineAverage)} → ${decimal(progress.currentAverage)}`, 12, accent);
      });
    }
    function drawMap() {
      if (!map) return;
      ensure(295); heading('Карта попаданий');
      const points = knownHitMarkers(scope.shots, targetSpecForConditions(scope.conditions), true), misses = knownMissPoints(scope.shots, true);
      const profile = getTargetProfile(scope.conditions.targetProfileId);
      const extent = hitMapLimit([...points, ...misses], profile && targetMapMinimum(profile)), radius = 95;
      const centers = [{ x: left + 124, y: y - 117 }, { x: left + 387, y: y - 117 }];
      text('Попадания', left + 88, y, 10, true); text('Плотность', left + 355, y, 10, true);
      centers.forEach(center => target(scope.conditions, center, radius, extent, !!misses.length, true));
      points.forEach(point => dot(point, centers[0], radius, extent));
      const density = hitDensity(points, extent), cell = radius * 2 / HIT_MAP_GRID_SIZE;
      for (const value of density.cells) {
        const level = Math.min(3, Math.ceil(value.count / density.peak * 4) - 1);
        page.drawRectangle({ x: centers[1].x - radius + value.column * cell, y: centers[1].y + radius - (value.row + 1) * cell,
          width: cell, height: cell, color: hex(['#c3d987', '#9fbe64', '#689548', '#315c34'][level]), opacity: .6 });
      }
      for (const center of centers) for (const point of misses) {
        const x = center.x + point.x * radius / extent;
        const y = center.y - point.y * radius / extent;
        for (const direction of [-1, 1]) page.drawLine({ start: { x: x - 2.4, y: y - direction * 2.4 },
          end: { x: x + 2.4, y: y + direction * 2.4 }, color: rgb(1, 1, 1), thickness: 1.3 });
      }
      if (misses.length) text('×  Промах с координатами', left + 25, y - 227, 8, false, muted);
      text('Редко', left + 304, y - 227, 8, false, muted); text('Часто', left + 444, y - 227, 8, false, muted);
      for (let step = 0; step < 4; step++) page.drawRectangle({ x: left + 341 + step * 23, y: y - 234, width: 21, height: 8, color: hex(['#c3d987', '#9fbe64', '#689548', '#315c34'][step]), opacity: .7 });
      y -= 259;
    }
    function drawDistribution() {
      if (!distribution) return;
      heading('Распределение попаданий', distributionHeight + 32);
      const start = left + (width - distributionWidth) / 2;
      for (const mark of reportDistribution(scope.distribution, snapshot.distributionView, scope.lineCuts)) {
        if (mark.type === 'tile') {
          page.drawRectangle({ x: start + mark.x, y: y - mark.y - mark.side, width: mark.side, height: mark.side, color: hex(mark.color) });
        } else if (mark.type === 'path') {
          const path = mark.points.map(([x, y], i) => `${i ? 'L' : 'M'} ${x} ${y}`).join(' ');
          page.drawSvgPath(mark.color ? `${path} Z` : path, { x: start, y,
            borderWidth: mark.fillOnly ? 0 : .8, borderColor: mark.fillOnly ? undefined : mark.color ? paper : muted,
            color: mark.color ? hex(mark.color) : undefined });
        } else {
          text(mark.text, start + mark.x - bold.widthOfTextAtSize(mark.text, mark.size) / 2,
            y - mark.y + mark.size * .64, mark.size, true, mark.color ? hex(mark.color) : ink);
        }
      }
      y -= distributionHeight;
    }
    const drawSections = new Map<ExportSection, () => void>([
      ['general_score', drawGeneralScore], ['progress_score', drawProgress], ['hit_map', drawMap], ['distribution', drawDistribution],
    ]);
    for (const key of composition?.sections ?? drawSections.keys()) drawSections.get(key)?.();
  }

  if (includes('numbered_arrows')) for (const group of snapshot.numberedArrows) {
    heading('По номерам стрел', 160); paragraph(group.label, 10); heading('Сравнение попаданий');
    ensure(300);
    const center = { x: 297, y: y - 118 }, radius = 110, extent = numberedArrowMapExtent(group, shown('grouping'));
    target(group.conditions, center, radius, extent);
    group.arrows.forEach((arrow, i) => {
      const color = hex(arrowColors[i % arrowColors.length]);
      if (shown('grouping') && arrow.centroid && arrow.rmsMm !== null) page.drawCircle({
        x: center.x + arrow.centroid.x * radius / extent, y: center.y - arrow.centroid.y * radius / extent,
        size: arrow.rmsMm / (group.conditions.targetDiameterMm / 2) * radius / extent, color, opacity: .16, borderColor: color, borderWidth: .8,
      });
      arrow.points.forEach(point => dot(point, center, radius, extent, color));
    }); y -= 262;
    ensure(36); text('Стрела', left + 15, y, 9, true); text('Выстрелы', 165, y, 9, true); text('Средний', 262, y, 9, true); text('RMS, мм', 360, y, 9, true); text('Смещение, мм', 440, y, 9, true); y -= 23;
    group.arrows.forEach((arrow, i) => {
      ensure(31); box(left, y, width, 26);
      page.drawCircle({ x: left + 13, y: y - 13, size: 3, color: hex(arrowColors[i % arrowColors.length]) });
      text(`№ ${arrow.number}`, left + 24, y - 6, 9, true);
      text(shown('volume') ? String(arrow.shotCount) : '—', 181, y - 6, 9);
      text(shown('average') ? decimal(arrow.average) : '—', 274, y - 6, 9);
      text(shown('grouping') ? decimal(arrow.rmsMm) : '—', 365, y - 6, 9);
      text(shown('offset') ? decimal(arrow.shiftMm) : '—', 458, y - 6, 9); y -= 31;
    });
  }
  for (const [index, sheet] of pdf.getPages().entries()) {
    page = sheet;
    page.drawLine({ start: { x: left, y: 35 }, end: { x: left + width, y: 35 }, color: edge, thickness: .5 });
    text('Каждая стрела — часть истории.', left, 26, 7, false, muted);
    text(`${index + 1} / ${pdf.getPageCount()}`, 518, 26, 7, false, muted);
  }
  return pdf.save();
}
