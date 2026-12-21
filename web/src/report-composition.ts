import type { ReportSnapshot } from './report-export.ts';
import type { ReportFormat } from './report-share-session.ts';
import { REPORT_BLOCKS } from './statistics-visibility.ts';
import type { ReportBlock, StatisticFeature } from './statistics-visibility.ts';

export type ExportSection = ReportBlock | 'best_series' | 'focus' | 'achievements';
export type ReportComposition = { sections: readonly ExportSection[]; showShots: boolean };
export type DistributionView = 'mosaic' | 'pie';

export const posterSections = new Set<string>(['result', 'series', 'distribution', 'norms', 'general_score', 'best_series']);
const sections = new Set<string>([...REPORT_BLOCKS.map(([id]) => id), 'best_series', 'focus', 'achievements']);

export function readReportComposition(value: unknown, _format: ReportFormat): ReportComposition | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const data = value as Partial<ReportComposition>;
  if (!Array.isArray(data.sections) || typeof data.showShots !== 'boolean') return undefined;
  return { sections: [...new Set(data.sections.filter(id => typeof id === 'string' && sections.has(id)))], showShots: data.showShots };
}

export function exportSectionOptions(snapshot: ReportSnapshot, _format: ReportFormat, order: readonly ReportBlock[]) {
  const available: Record<ExportSection, boolean> = {
    result: true,
    series: snapshot.rounds.length > 0,
    hit_map: snapshot.analysis.some(scope => scope.shots.some(shot => shot.point || shot.missPoint)),
    distribution: true,
    norms: snapshot.trainingPace.evaluation !== null || snapshot.confirmedExercise !== null,
    mean_trend: true,
    general_score: snapshot.analysis.some(scope => scope.composite?.total !== undefined),
    records: snapshot.records.length > 0,
    progress_score: snapshot.analysis.some(scope => scope.progress.length > 0),
    numbered_arrows: snapshot.numberedArrows.length > 0,
    best_series: snapshot.bestSeries !== null,
    focus: snapshot.focus.length > 0,
    achievements: snapshot.achievements.length > 0,
  };
  const labels = new Map<ExportSection, string>([...REPORT_BLOCKS, ['best_series', 'Лучшая серия'], ['focus', 'Фокус тренировки'], ['achievements', 'Достижения']]);
  const ordered = [...order] as ExportSection[];
  ordered.splice(order.includes('records') ? order.indexOf('records') + 1 : ordered.length, 0, 'best_series');
  return [...ordered, 'focus', 'achievements'].filter((id): id is ExportSection => labels.has(id as ExportSection))
    .map(id => ({ id, label: labels.get(id)!, available: available[id] }));
}

export function defaultComposition(snapshot: ReportSnapshot, format: ReportFormat, order: readonly ReportBlock[]): ReportComposition {
  const disabled = new Set<string>(snapshot.disabledStatistics);
  return { sections: exportSectionOptions(snapshot, format, order)
    .filter(option => option.available && !disabled.has(option.id) && (format !== 'png' || (posterSections.has(option.id) && option.id !== 'distribution')))
    .map(option => option.id), showShots: !disabled.has('result') };
}

export function reportSectionShown(snapshot: ReportSnapshot, composition: ReportComposition | undefined, section: ExportSection) {
  return composition ? composition.sections.includes(section) : !snapshot.disabledStatistics.includes(section as StatisticFeature);
}
