import { importantNoteTitle } from './diary-notes.ts';
import type { DiaryNote } from './diary-notes.ts';
import { personalBestExerciseCandidates } from './exercise-rank.ts';
import { buildNoteImpact, compareNoteImpact } from './note-impact.ts';
import { personalRecordGroups } from './personal-record-events.ts';
import type { DiaryEntry } from './persistence.ts';
import type { TrainingPreferences } from './preferences.ts';
import { timelineDate } from './progress-timeline.ts';
import { statisticVisible } from './statistics-visibility.ts';

type NoteChange = {
  difference: number; before: number; after: number;
  beforeCount: number; afterCount: number; scope: 'series' | 'training'; conditions: string;
};
type NoteInsight = { kind: 'note'; title: string; note: DiaryNote; entryId?: string; change?: NoteChange };
type RecordInsight = { kind: 'record'; title: string; context: string; entryId: string; date: string; points: number; maximum: number; improvement: number };
type RankInsight = { kind: 'rank'; title: string; context: string; entryId: string; gap: number; score: string; averageGap: number | null };
export type HomeInsight = NoteInsight | RecordInsight | RankInsight | { kind: 'empty' };

function cutoff(today: string, days: number) {
  return new Date(Date.parse(today + 'T00:00:00Z') - (days - 1) * 86_400_000).toISOString().slice(0, 10);
}

/** Select one explainable observation, never a generic form metric or invented progress. */
export function homeInsight(entries: readonly DiaryEntry[], standalone: readonly DiaryNote[], preferences: TrainingPreferences, today: string): HomeInsight {
  const eligible = entries.filter(entry => !entry.deletedAt && entry.practice.savedAt !== null &&
    (timelineDate(entry) === null || timelineDate(entry)! <= today));
  const notes = [
    ...eligible.flatMap(entry => (entry.notes ?? []).map(note => ({ note, entryId: entry.id as string | undefined }))),
    ...standalone.map(note => ({ note, entryId: undefined as string | undefined })),
  ].filter(({ note }) => note.important === true && note.deletedAtMs == null && note.localDate <= today)
    .sort((a, b) => b.note.localDate.localeCompare(a.note.localDate) || b.note.createdAtMs - a.note.createdAtMs ||
      a.note.id.localeCompare(b.note.id));
  const latest = notes[0];
  const showAverage = !preferences.hideScores && statisticVisible(preferences, 'average');
  function noteCard(): NoteInsight {
    const { note, entryId } = latest!;
    const result: NoteInsight = { kind: 'note', title: importantNoteTitle(note), note, entryId };
    if (!entryId || !showAverage) return result;
    const model = buildNoteImpact(eligible, eligible);
    const event = model.events.find(item => item.id === JSON.stringify([entryId, note.id, note.seriesId ?? null, note.conditionKey ?? null]));
    if (!event || event.conditions.length !== 1) return result;
    const condition = event.conditions[0];
    const impact = compareNoteImpact(model, event, condition.key, 3, true);
    if (!impact || impact.ambiguous || impact.before.points.length < 3 || impact.after.points.length < 3 ||
        impact.before.arrows < 12 || impact.after.arrows < 12) return result;
    const before = impact.before.values.average, after = impact.after.values.average;
    if (before === null || after === null) return result;
    const difference = after - before;
    if (Math.abs(difference) < (preferences.averageHundredths ? .005 : .05)) return result;
    return { ...result, change: { difference, before, after, beforeCount: impact.before.points.length,
      afterCount: impact.after.points.length, scope: event.scope, conditions: condition.label } };
  }
  if (latest && latest.note.localDate >= cutoff(today, 30)) return noteCard();

  if (!preferences.hideScores && statisticVisible(preferences, 'records') && statisticVisible(preferences, 'result')) {
    const records: RecordInsight[] = [];
    for (const stage of ['round', 'series'] as const) {
      for (const group of personalRecordGroups(eligible, stage, 'bow')) {
        const { leader, history } = group;
        const display = leader.display;
        if (!leader.date || leader.date < cutoff(today, 14) || !display || history.length < 2) continue;
        const current = history.at(-1)!;
        if (current.sessionId !== leader.sessionId || current.stageId !== leader.stageId) continue;
        const previous = history.filter(item => item.date && item.date < leader.date!).at(-1);
        if (!previous || previous.value >= leader.value) continue;
        records.push({ kind: 'record', title: stage === 'round' ? 'Рекорд раунда' : 'Рекорд серии',
          context: [group.scopeLabel, display.conditions.distanceMeters + ' м', display.arrows + ' стрел'].join(' · '),
          entryId: leader.sessionId, date: leader.date, points: display.points, maximum: display.maximum,
          improvement: leader.value - previous.value });
      }
    }
    records.sort((a, b) => b.date.localeCompare(a.date) || a.entryId.localeCompare(b.entryId));
    if (records[0]) return records[0];
  }

  if (!preferences.hideScores && preferences.rankCategory && statisticVisible(preferences, 'norms') && statisticVisible(preferences, 'result')) {
    type Candidate = { entryId: string; rank: ReturnType<typeof personalBestExerciseCandidates>[number] };
    const best = new Map<string, Candidate>();
    for (const entry of eligible) {
      for (const rank of personalBestExerciseCandidates(entry.practice, preferences.rankCategory)) {
        const previous = best.get(rank.evaluation.exercise.id);
        if (!previous || rank.evaluation.points > previous.rank.evaluation.points) best.set(rank.evaluation.exercise.id, { entryId: entry.id, rank });
      }
    }
    const possible = [...best.values()].filter(({ rank }) => rank.evaluation.next && rank.evaluation.next.score > rank.evaluation.points);
    possible.sort((a, b) => {
      const ratio = ({ rank }: Candidate) => (rank.evaluation.next!.score - rank.evaluation.points) / rank.evaluation.next!.score;
      return ratio(a) - ratio(b) || a.rank.evaluation.exercise.id.localeCompare(b.rank.evaluation.exercise.id);
    });
    if (possible[0]) {
      const { entryId, rank } = possible[0];
      const { exercise, points, next } = rank.evaluation;
      const gap = next!.score - points;
      return { kind: 'rank', title: 'До норматива ' + next!.label,
        context: [rank.classLabel, exercise.distance + ' м', exercise.arrows + ' стрел'].join(' · '),
        entryId, gap, score: points + '/' + next!.score,
        averageGap: showAverage ? gap / exercise.arrows : null };
    }
  }
  return latest ? noteCard() : { kind: 'empty' };
}
