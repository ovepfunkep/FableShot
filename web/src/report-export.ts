import { conditionsKey, practiceCompositeGroups, calculateCompositeScore, displayCompositeScore } from './composite-scoring.ts';
import { confirmedExerciseRanks, exerciseRankCoverage, trainingRankPace } from './exercise-rank.ts';
import { hitGeometry, maximumSpread } from './hit-map.ts';
import type { DiaryEntry } from './persistence.ts';
import { formatAverage } from './preferences.ts';
import type { RankCategory } from './sport-ranks.ts';
import { getTargetProfile, summarize } from './target.ts';
import { currentSeries } from './practice.ts';
import { calculateProgress } from './progress-scoring.ts';
import { rankDisplayLabel, roundRank } from './sport-ranks.ts';
import { buildNumberedArrowAnalysis } from './numbered-arrow-analysis.ts';
import { elapsedTrainingTime, formatTrainingTime, reportedTrainingStart } from './training-time.ts';
import { groupAchievementGrants } from './achievement-ledger.ts';
import type { AchievementGrant } from './achievement-ledger.ts';
import type { StatisticFeature } from './statistics-visibility.ts';
import { techniqueFocusItems } from './technique.ts';
import { distributionLineCuts } from './shot-distribution-layout.ts';

export const REPORT_CSV_COLUMNS = ['format', 'record_type', 'session_id', 'session_revision', 'title', 'local_date',
  'time_zone', 'time_source', 'source', 'block_id', 'block_number', 'mode', 'distance_m', 'target_profile',
  'target_version', 'target_diameter_mm', 'target_snapshot', 'equipment_snapshot', 'end_id', 'end_number',
  'end_role', 'end_state', 'planned_arrows', 'shot_id', 'input_order', 'points', 'zone', 'automatic_points',
  'automatic_rule', 'x', 'y', 'face_id', 'score_source', 'position_source', 'position_status',
  'physical_arrow_number', 'shot_created_ms', 'shot_updated_ms', 'shot_revision', 'count', 'round_number', 'series_number',
  'source_x', 'source_y', 'source_coordinate_system', 'target_spot'] as const;

/** Same safe quoting as AnalyticsCsv.kt. Numeric cells must not become escaped strings. */
export function reportCsvCell(value: unknown): string {
  let text = value == null ? '' : String(value);
  if (typeof value === 'string' && (/^[\t\r\n]/.test(text) || /^[=+\-@]/.test(text.trimStart()))) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function reportCsv(entry: DiaryEntry | readonly DiaryEntry[]): Uint8Array {
  const rows = [REPORT_CSV_COLUMNS.map(reportCsvCell).join(';')];
  for (const session of 'id' in entry ? [entry] : entry) appendCsvRows(session, rows);
  return new TextEncoder().encode(`\uFEFF${rows.join('\r\n')}\r\n`);
}

function appendCsvRows(entry: DiaryEntry, rows: string[]) {
  const date = new Date(entry.startedAt);
  const knownDate = Number.isFinite(date.getTime());
  const localDate = knownDate ? [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-') : null;
  const base = { format: 'fableshot-shots-v1', session_id: entry.id, title: 'Тренировка',
    local_date: entry.localDate !== undefined ? entry.localDate : localDate,
    time_zone: knownDate && !entry.source ? Intl.DateTimeFormat().resolvedOptions().timeZone : null,
    source: entry.source?.kind ?? 'native_web', time_source: entry.source ? entry.localDate ? 'source_date_only' : 'import_unknown' : knownDate ? 'recorded' : 'unknown' };
  function emit(row: Record<string, unknown>) {
    rows.push(REPORT_CSV_COLUMNS.map(key => reportCsvCell(row[key])).join(';'));
  }
  let blockNumber = 0;
  entry.practice.rounds.forEach((round, r) => {
    let lastConditions: string | null = null;
    let blockId = '';
    let endNumber = 0;
    round.series.forEach((series, s) => {
    const conditions = series.conditions;
    const key = conditionsKey(conditions);
    if (key !== lastConditions) {
      blockNumber++; blockId = `${round.id}:${series.id}`; endNumber = 0; lastConditions = key;
    }
    endNumber++;
    const fields = { ...base, block_id: blockId, block_number: blockNumber,
      mode: 'scored', distance_m: conditions.distanceMeters, target_profile: conditions.targetProfileId,
      target_version: 1, target_diameter_mm: conditions.targetDiameterMm,
      target_snapshot: JSON.stringify(getTargetProfile(conditions.targetProfileId)),
      equipment_snapshot: conditions.equipment ? JSON.stringify(conditions.equipment) : null,
      end_id: series.id, end_number: endNumber, end_role: 'scored', round_number: r + 1, series_number: s + 1,
      end_state: entry.practice.savedAt === null && round === entry.practice.rounds.at(-1) && series === round.series.at(-1) ? 'open' : 'closed',
      planned_arrows: series.plannedCount ?? Math.max(3, series.shots.length) };
    if (!series.shots.length) emit({ ...fields, record_type: 'empty_end' });
    series.shots.forEach((shot, index) => {
      const position = shot.point ?? shot.missPoint;
      emit({ ...fields, record_type: 'shot', shot_id: `${series.id}:${index + 1}`,
      input_order: index + 1, points: shot.points, zone: shot.code,
      // External FableShot coordinates are Y-up; React stores screen coordinates Y-down.
      x: position?.x, y: position ? -position.y : null, score_source: shot.imported ? 'imported' : 'manual',
      position_source: position ? shot.imported && !shot.missPoint ? 'imported' : 'target' : null, position_status: position ? 'confirmed' : 'missing',
      physical_arrow_number: shot.physicalArrowNumber, source_x: shot.sourcePoint?.x, source_y: shot.sourcePoint?.y,
      source_coordinate_system: shot.sourcePoint ? 'mytargets-raw-y-down' : null,
      target_spot: shot.spot === undefined ? null : shot.spot + 1 });
    });
    });
  });
}

import { bestSeries, seriesStanding } from './gallery.ts';

export function reportSnapshot(entry: DiaryEntry, category: RankCategory | null, hundredths: boolean,
  details: { grants?: readonly AchievementGrant[]; disabledStatistics?: readonly StatisticFeature[]; maximumSpread?: boolean; distributionView?: DistributionView; entries?: readonly DiaryEntry[]; includeBestPhoto?: boolean } = {}) {
  const practice = entry.practice;
  const rounds = practice.rounds.flatMap((round, r) => {
    const series = round.series.flatMap((series, s) => series.shots.length ? [{ ...series, number: s + 1 }] : []);
    return series.length ? [{ number: r + 1, series, result: summarize(series.flatMap(series => series.shots)), rank: roundRank(practice, round.id, category) }] : [];
  });
  const shots = rounds.flatMap(round => round.series.flatMap(series => series.shots));
  if (!shots.length) throw new Error('Сначала отметь хотя бы одну стрелу.');
  const conditions = [...new Map(rounds.flatMap(round => round.series).map(series => [conditionsKey(series.conditions), series.conditions])).values()];
  const trainingPace = trainingRankPace(practice, category);
  const confirmedExercise = confirmedExerciseRanks(practice, category)[0] ?? null;
  const groups = practiceCompositeGroups(practice);
  const analysis = conditions.map(condition => {
    const key = conditionsKey(condition);
    const series = rounds.flatMap(round => round.series).filter(series => conditionsKey(series.conditions) === key);
    const shots = series.flatMap(series => series.shots);
    const group = groups.find(group => group.key === key);
    const baselineIds = new Set(series.flatMap(series => series.progressBaselineId === undefined ? [] : [series.progressBaselineId]));
    const progress = [...baselineIds].flatMap(id => {
      const baseline = practice.progressBaselines?.[id];
      if (!baseline || baseline.status !== 'ready') return [];
      const result = calculateProgress(baseline, series.filter(series => series.progressBaselineId === id),
        practice.savedAt === null ? currentSeries(practice)?.series.id : undefined);
      return result ? [result] : [];
    });
    const geometry = hitGeometry(shots, condition.targetDiameterMm);
    return { conditions: condition, result: summarize(shots), geometry,
      spread: details.maximumSpread ? maximumSpread(shots, condition.targetDiameterMm) : geometry?.rmsMm ?? null,
      composite: group ? calculateCompositeScore(group.ends, group.ends.length, group.maximumPerArrow, group.geometryVerified) : null,
      progress, shots, series: series.map(series => summarize(series.shots)),
      distribution: Array.from({ length: 11 }, (_, zone) => shots.filter(shot => shot.points === zone).length),
      lineCuts: distributionLineCuts(series) };
  });
  const composite = conditions.length === 1 && groups.length === 1
    ? calculateCompositeScore(groups[0].ends, groups[0].ends.length, groups[0].maximumPerArrow, groups[0].geometryVerified) : null;
  const result = summarize(shots);
  const geometry = conditions.length === 1 ? hitGeometry(shots, conditions[0].targetDiameterMm) : null;
  const spread = details.maximumSpread && conditions.length === 1 ? maximumSpread(shots, conditions[0].targetDiameterMm)
    : geometry?.rmsMm ?? null;
  const final = confirmedExercise?.evaluation;
  const lower = final?.result;
  const upper = final?.next;
  const duration = entry.trainingTime ? elapsedTrainingTime(entry.trainingTime, Date.now()) : null;
  const focus = practice.techniqueUses?.at(-1)?.selection;
  const best = practice.savedAt !== null && !entry.deletedAt ? bestSeries(entry) : undefined;
  const bestResult = best ? summarize(best.series.shots) : null;
  return { bestSeries: best && bestResult ? { ...bestResult, ...seriesStanding(best, details.entries ?? [entry]),
    roundNumber: best.roundNumber, seriesNumber: best.seriesNumber, series: best.series, photo: details.includeBestPhoto ? best.photo : undefined } : null, entryId: entry.id, startedAt: entry.startedAt, startLabel: reportedTrainingStart(entry)?.label,
    completed: practice.savedAt !== null, rounds, result, analysis,
    title: entry.title?.trim() || 'Тренировка', hundredths, trainingPace,
    trainingPaceLabel: rankDisplayLabel(trainingPace.label), confirmedExercise,
    distributionView: details.distributionView === 'pie' ? 'pie' as const : 'mosaic' as const,
    confirmedExerciseCoverage: confirmedExercise ? exerciseRankCoverage(confirmedExercise) : null,
    duration: duration === null ? null : `${formatTrainingTime(duration)}${entry.trainingTime?.partial ? ' · учтённое время' : ''}`,
    focus: techniqueFocusItems(focus).map(item => item.text),
    records: entry.personalRecords ?? [], achievements: groupAchievementGrants(details.grants ?? []),
    numberedArrows: buildNumberedArrowAnalysis(rounds.flatMap(round => round.series)),
    disabledStatistics: details.disabledStatistics ?? [],
    average: formatAverage(result.average, hundredths),
    conditions: conditions.map(condition => [`${condition.distanceMeters} м`, `${condition.targetDiameterMm / 10} см`,
      getTargetProfile(condition.targetProfileId)?.title, condition.equipment?.name].filter(Boolean).join(' · ')),
    confirmedExerciseInterval: final && final.average !== null ? {
      lower: lower?.label ?? 'Начало', upper: upper?.label ?? 'Максимум',
      lowerScore: lower?.score ?? 0, upperScore: upper?.score ?? final.exercise.arrows * 10, points: final.points,
    } : null,
    composite: composite?.total === undefined ? null : displayCompositeScore(composite.total),
    grouping: spread == null ? null : `${formatAverage(spread, hundredths)} мм`,
    spreadLabel: details.maximumSpread ? 'МАКС. РАЗБРОС' : 'РАЗБРОС RMS',
  };
}

export type ReportSnapshot = ReturnType<typeof reportSnapshot>;
import type { DistributionView } from './report-composition.ts';

const arrowPlural = new Intl.PluralRules('ru');
export function reportArrowCount(count: number) {
  const form = arrowPlural.select(count);
  return count + ' ' + (form === 'one' ? 'стрела' : form === 'few' ? 'стрелы' : 'стрел');
}
