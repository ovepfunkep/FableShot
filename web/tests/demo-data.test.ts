import assert from 'node:assert/strict';
import test from 'node:test';
import { generateDemoFixture } from '../src/demo-fixture.ts';
import { isPreset, targetSpecForConditions } from '../src/conditions.ts';
import { importantNotesForSeries, isDiaryNote, NOTE_FIELD_LIMITS } from '../src/diary-notes.ts';
import { isLibrary } from '../src/equipment.ts';
import { isRoomHistory, roomClassicTable } from '../src/group-leaderboard.ts';
import { compactProgress, progressConditionKey } from '../src/progress-scoring.ts';
import { lineCutScore, scorePoint, summarize } from '../src/target.ts';
import { isTechniqueLibrary, isTechniqueSelection } from '../src/technique.ts';

const today = '2026-12-04';
const fixture = () => generateDemoFixture(today);

test('demo fixture uses the current equipment, preset and technique schemas', () => {
  const { equipment, presets, techniques } = fixture();
  assert.ok(isLibrary(equipment));
  assert.ok(presets.length >= 3 && presets.every(isPreset));
  assert.ok(isTechniqueLibrary(techniques));
});

test('seed and calendar are deterministic with chronological, completed sessions', () => {
  const { diary } = fixture();
  assert.deepEqual(fixture().diary, diary);
  assert.notDeepEqual(generateDemoFixture(today, 5).diary.entries[0].practice, diary.entries[0].practice);
  const tomorrow = generateDemoFixture('2026-12-05').diary.entries;
  assert.ok(diary.entries.length >= 24 && diary.entries.length <= 30);
  assert.equal(new Set(diary.entries.map(entry => entry.id)).size, diary.entries.length);
  assert.ok(new Set(diary.entries.map(entry => new Date(entry.startedAt).getHours())).size > 5);
  for (const [index, entry] of diary.entries.entries()) {
    assert.match(entry.id, /^demo-training-/);
    assert.equal(tomorrow[index].id, entry.id);
    assert.equal(Date.parse(tomorrow[index].localDate!) - Date.parse(entry.localDate!), 86_400_000);
    assert.ok(Date.parse(today) - Date.parse(entry.localDate!) <= 29 * 86_400_000 && entry.localDate! < today);
    assert.ok(Date.parse(entry.startedAt) < Date.parse(entry.practice.savedAt!));
    if (index > 0) assert.ok(Date.parse(diary.entries[index - 1].practice.savedAt!) < Date.parse(entry.startedAt));
  }
});

test('targets, geometry, numbers, partial ends and imported scores use real scoring rules', () => {
  const { diary } = fixture();
  const sizes = new Set<number>(), profiles = new Set<string>(), distances = new Set<number>(), bows = new Set<string>();
  let numbered = 0, lineCuts = 0, misses = 0, missing = 0;
  for (const entry of diary.entries) for (const round of entry.practice.rounds) for (const series of round.series) {
    const spec = targetSpecForConditions(series.conditions);
    sizes.add(series.shots.length);
    profiles.add(spec.profileId);
    distances.add(series.conditions.distanceMeters);
    bows.add(series.conditions.equipment!.bow.category!);
    const numbers = new Set<number>();
    for (const shot of series.shots) {
      if (shot.physicalArrowNumber !== undefined) {
        assert.ok(!numbers.has(shot.physicalArrowNumber));
        assert.ok(shot.physicalArrowNumber <= series.conditions.equipment!.arrows.numberedCount!);
        numbers.add(shot.physicalArrowNumber);
        numbered++;
      }
      const location = shot.point ?? shot.missPoint;
      if (location) assert.deepEqual(scorePoint(location, spec), { points: shot.points, code: shot.code });
      if (!location && shot.points) {
        assert.ok(shot.imported && entry.source);
        missing++;
      }
      if (lineCutScore(shot, spec) !== null) lineCuts++;
      if (!shot.points) misses++;
    }
  }
  assert.ok([2, 3, 6].every(count => sizes.has(count)));
  assert.ok(profiles.size >= 4 && distances.size >= 3 && bows.size >= 3);
  assert.ok(numbered > 100 && lineCuts > 0 && misses > 0 && missing > 0);
  assert.equal(diary.entries.filter(entry => entry.deletedAt).length, 1);
  assert.ok(diary.entries.some(entry => entry.practice.rounds.length >= 2));
});

test('progress windows, condition snapshots, note boundaries and technique links are coherent', () => {
  const { diary, equipment, techniques } = fixture();
  const entries = new Map(diary.entries.map(entry => [entry.id, entry]));
  const versions = techniques.documents.flatMap(document => document.versions);
  const notes = [...diary.notes!, ...diary.entries.flatMap(entry => entry.notes ?? [])];
  assert.equal(new Set(notes.map(note => note.id)).size, notes.length);
  assert.ok(notes.every(isDiaryNote));
  assert.ok(notes.some(note => note.body.length > 300 && note.body.length <= NOTE_FIELD_LIMITS.body));
  assert.ok(!isDiaryNote({ ...notes[0], body: 'x'.repeat(NOTE_FIELD_LIMITS.body + 1) }));
  const pivot = diary.entries.find(entry => entry.notes?.some(note => note.important))!;
  const conditionKey = progressConditionKey(pivot.practice.rounds[0].series[0].conditions)!;
  const cohort = diary.entries.filter(entry => !entry.source && !entry.deletedAt &&
    progressConditionKey(entry.practice.rounds[0].series[0].conditions) === conditionKey);
  assert.ok(cohort.length >= 12);
  const before = cohort.filter(entry => entry.startedAt < pivot.startedAt).slice(-5);
  const after = cohort.filter(entry => entry.startedAt > pivot.startedAt).slice(0, 5);
  assert.equal(before.length, 5);
  assert.equal(after.length, 5);
  const avg = (entries: typeof cohort) => summarize(entries.flatMap(entry =>
    entry.practice.rounds.flatMap(round => round.series.flatMap(series => series.shots)))).average!;
  assert.ok(avg(after) > avg(before));
  assert.ok(cohort.some((entry, index) => index > 0 && avg([entry]) < avg([cohort[index - 1]])));
  assert.ok(cohort.some(entry => compactProgress(entry.practice)));

  for (const entry of entries.values()) {
    const series = entry.practice.rounds.flatMap(round => round.series);
    for (const end of series) assert.ok(equipment.kits.some(kit => kit.id === end.conditions.equipment!.id));
    for (const note of entry.notes ?? []) {
      assert.equal(note.localDate, entry.localDate);
      assert.ok(note.seriesId === undefined || series.some(end => end.id === note.seriesId));
      if (note.important) {
        assert.equal(importantNotesForSeries([note], series.map(end => ({ id: end.id, conditionKey }))).length, 1);
        assert.equal(importantNotesForSeries([note], [{ id: -1, conditionKey }]).length, 0);
      }
    }
    for (const use of entry.practice.techniqueUses ?? []) {
      assert.ok(isTechniqueSelection(use.selection));
      assert.ok(versions.some(version => version.id === use.selection.versionId && version.createdAtMs <= Date.parse(entry.practice.savedAt!)));
      assert.ok(series.some(end => end.id === use.seriesId && use.arrowsBefore! < end.shots.length));
    }
    for (const baseline of Object.values(entry.practice.progressBaselines ?? {})) {
      assert.ok(baseline.sources.every(source => entries.has(source.sessionId) && source.completedAt < entry.startedAt));
    }
  }
  assert.ok(diary.entries.some(entry => entry.practice.techniqueReflections));
});

test('stored rooms are finalized with distinct results and tournament qualification is linked', () => {
  const { diary } = fixture();
  const rooms = diary.entries.flatMap(entry => entry.groupRoomHistory ? [entry.groupRoomHistory] : []);
  assert.equal(diary.groupSeries, undefined);
  assert.equal(rooms.length, 2);
  for (const room of rooms) {
    assert.ok(isRoomHistory(room) && room.finalizedAt! <= room.receivedAt && room.trainingCompletion);
    const ordinal = Math.max(...room.series.map(end => end.ordinal));
    const results = roomClassicTable(room.series, room.participants, {
      ordinal, sort: 'total', division: 'all', sameConditions: true, ownId: room.participants[0].entryId,
    });
    assert.equal(results.length, 3);
    assert.ok(room.series.some(end => end.revision === 2));
    assert.ok(room.series.every(end => room.participants.some(person => person.entryId === end.entryId) &&
      end.result?.shotPositions?.some(point => point !== null)));
  }
  const starts = diary.tournaments!.flatMap(tournament => tournament.starts);
  assert.deepEqual(new Set(starts.map(start => start.status)), new Set(['participated', 'planned', 'absent']));
  const completed = diary.tournaments!.find(tournament => tournament.completed)!;
  const result = completed.starts[0];
  const qualifier = diary.entries.find(entry => entry.id === result.sessionIds[0])!;
  assert.deepEqual(qualifier.practice.rounds.map(round => round.series.reduce((count, end) => count + end.shots.length, 0)), [30, 30]);
  assert.equal(qualifier.localDate, completed.from);
});
