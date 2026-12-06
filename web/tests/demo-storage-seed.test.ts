import assert from 'node:assert/strict';
import test from 'node:test';
import { isPreset } from '../src/conditions.ts';
import { demoStorageSeed, generateDemoData } from '../src/demo-data.ts';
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
