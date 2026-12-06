import { awardTrainingChange } from './achievement-diary.ts';
import { DATA_KEYS, LEGACY_DATA_KEYS } from './app-storage.ts';
import { isPreset } from './conditions.ts';
import { DEMO_DISPLAY_NAME, generateDemoFixture } from './demo-fixture.ts';
import { isLibrary } from './equipment.ts';
import { calculatePersonalRecordEvents } from './personal-record-events.ts';
import type { Diary, DiaryEntry } from './persistence.ts';
import { applyConditions, emptyPractice } from './practice.ts';
import { DEFAULT_PREFERENCES, valid as isPreferences } from './preferences.ts';
import type { TrainingPreferences } from './preferences.ts';
import { isTechniqueLibrary } from './technique.ts';

export function generateDemoData(today: string, seed?: number) {
  const fixture = generateDemoFixture(today, seed);
  const category = 'female';
  const epoch = 'demo-achievements-v1';
  const preferences: TrainingPreferences = { ...DEFAULT_PREFERENCES, onboardingSeen: true,
    displayName: DEMO_DISPLAY_NAME, rankCategory: category, showAchievementNotices: false, recentPracticeLimit: 12, keepAwake: false };
  let diary: Diary = { ...fixture.diary, entries: [], achievementLedger: { epoch, grants: [] } };
  for (const entry of fixture.diary.entries) {
    if (entry.source || entry.deletedAt) {
      diary.entries.push(entry);
      continue;
    }
    const savedAt = entry.practice.savedAt!;
    const finish = Date.parse(savedAt);
    let record = 0;
    const completed: DiaryEntry = { ...entry, achievementEnrollment: { epoch, rankCategory: category },
      personalRecords: calculatePersonalRecordEvents(entry, diary.entries, category, finish,
        () => `${entry.id}-record-${++record}`).map(event => ({ ...event, notifiedAtMs: finish })) };
    const { roundRule, numberedArrows, rounds } = entry.practice;
    const opened: DiaryEntry = { ...entry, achievementEnrollment: completed.achievementEnrollment,
      practice: applyConditions(emptyPractice(), rounds[0].series[0].conditions, roundRule, numberedArrows) };
    diary = awardTrainingChange({ ...diary, entries: [...diary.entries, opened] },
      { ...diary, entries: [...diary.entries, completed] }, entry.id, category, savedAt).diary;
  }
  return { ...fixture, diary, preferences };
}

export function demoStorageSeed(today: string) {
  const { diary, equipment, presets, preferences, techniques } = generateDemoData(today);
  if (!isLibrary(equipment) || !presets.every(isPreset) || !isPreferences(preferences) || !isTechniqueLibrary(techniques)) {
    throw new Error('Не удалось проверить настройки демо.');
  }
  const records = Object.fromEntries([...DATA_KEYS, ...LEGACY_DATA_KEYS].map(key => [key, null as string | null]));
  records['app.fableshot.equipment.v1'] = JSON.stringify({ version: 1, ...equipment });
  records['app.fableshot.training-presets.v1'] = JSON.stringify({ version: 1, presets });
  records['app.fableshot.techniques.v1'] = JSON.stringify(techniques);
  records['app.fableshot.training-preferences.v1'] = JSON.stringify({ version: 1, preferences });
  return { diary, records };
}
