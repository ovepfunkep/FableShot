import assert from 'node:assert/strict';
import test from 'node:test';
import { isPreset } from '../src/conditions.ts';
import { demoStorageSeed, generateDemoData } from '../src/demo-data.ts';
import { addDemoPhotos } from '../src/demo-photos.ts';
import { bestSeries } from '../src/gallery.ts';
import type { DiaryEntry } from '../src/persistence.ts';
import type { Series } from '../src/practice.ts';
import { isLibrary } from '../src/equipment.ts';
import { isDiary } from '../src/persistence.ts';
import { valid as isPreferences } from '../src/preferences.ts';
import { isTechniqueLibrary } from '../src/technique.ts';

test('serialized demo seed validates and records and achievements link to existing sessions', () => {
  const today = '2026-12-04';
  const { diary, records } = demoStorageSeed(today);
  assert.ok(isDiary(diary));
  assert.deepEqual(diary, generateDemoData(today).diary);
  assert.ok(isLibrary(JSON.parse(records['app.fableshot.equipment.v1']!)));
  assert.ok(isTechniqueLibrary(JSON.parse(records['app.fableshot.techniques.v1']!)));
  assert.ok(JSON.parse(records['app.fableshot.training-presets.v1']!).presets.every(isPreset));
  const { preferences } = JSON.parse(records['app.fableshot.training-preferences.v1']!);
  assert.ok(isPreferences(preferences) && preferences.onboardingSeen);
  assert.equal(preferences.rankAssignments, undefined);

  const entries = new Map(diary.entries.map(entry => [entry.id, entry]));
  for (const entry of entries.values()) for (const record of entry.personalRecords ?? []) {
    assert.equal(record.sessionId, entry.id);
    assert.ok(entries.get(record.previousSessionId)!.startedAt < entry.startedAt);
  }
  assert.ok(diary.entries.some(entry => entry.personalRecords?.length));
  assert.ok(diary.achievementLedger!.grants.length);
  assert.ok(diary.achievementLedger!.grants.every(grant => !grant.sessionId || entries.has(grant.sessionId)));
});

test('demo gallery adds bounded photos to all fictional history and preserves existing data', () => {
  const { diary } = demoStorageSeed('2026-12-04');
  const first = diary.entries[0];
  const sample = (entry: DiaryEntry, series: Series, liked: boolean) => ({
    seriesId: series.id, capturedAt: Date.parse(entry.practice.savedAt!), liked, jpeg: 'data:image/jpeg;base64,/9j/AAAA',
  });
  // An existing real-valued demo record must not be overwritten or liked by migration.
  const prior = sample(first, first.practice.rounds[0].series[0], false);
  const original = { ...diary, entries: [{ ...first, galleryPhotos: [prior] }, ...diary.entries.slice(1),
    { ...first, id: 'tester-manual-entry' }] };
  const migrated = addDemoPhotos(original, sample);
  assert.ok(isDiary(migrated));
  assert.deepEqual(migrated.entries[0].galleryPhotos?.[0], prior);
  for (const [index, entry] of migrated.entries.entries()) {
    assert.equal(entry.practice, original.entries[index].practice);
    if (entry.deletedAt || entry.id === 'tester-manual-entry') {
      assert.equal(entry, original.entries[index]);
      continue;
    }
    assert.ok(entry.galleryPhotos?.length, entry.id);
    assert.ok(entry.galleryPhotos.some(photo => photo.seriesId === bestSeries(entry)?.series.id), entry.id);
    assert.ok(entry.galleryBestEvaluated);
  }
  assert.equal(addDemoPhotos(migrated, sample), migrated);
  // A tester can remove all photos without them being recreated at the next launch.
  const removed = { ...migrated, entries: migrated.entries.map(entry => entry.id === first.id ? { ...entry, galleryPhotos: [] } : entry) };
  assert.equal(addDemoPhotos(removed, sample), removed);
});
