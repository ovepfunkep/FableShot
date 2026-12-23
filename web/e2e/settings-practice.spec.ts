import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { DEFAULT_CONDITIONS, DEFAULT_ROUND_RULE } from '../src/conditions.ts';
import { DEFAULT_PRACTICE_UI } from '../src/practice-ui-settings.ts';
import { progressConditionKey } from '../src/progress-scoring.ts';
import { openTraining } from './journal-navigation.ts';
import { readDiary, readStoredJournal } from './stored-journal.ts';

const preferencesKey = 'app.fableshot.training-preferences.v1';

async function openAdvanced(page: Page) {
  await page.getByRole('button', { name: 'Условия тренировки', exact: true }).click();
  await expect(page.getByTestId('conditions-reduced-target')).toBeHidden();
  await page.getByTestId('conditions-advanced').click();
}

async function openCalibration(page: Page) {
  await page.getByTestId('conditions-reduced-target').click();
  await expect(page.getByTestId('conditions-guide-sheet')).toBeVisible();
}

test('favorite presets restore or clear practice display, while the next ordinary training inherits only focus visibility', async ({ page }) => {
  const legacyPreset = { id: 'plain', name: 'Рубеж', conditions: DEFAULT_CONDITIONS, rule: DEFAULT_ROUND_RULE };
  await page.addInitScript(preset => {
    if (sessionStorage.getItem('settings-fixture')) return;
    sessionStorage.setItem('settings-fixture', '1');
    localStorage.setItem('app.fableshot.training-presets.v1', JSON.stringify({ version: 1, presets: [preset] }));
    localStorage.setItem('app.fableshot.equipment.v1', JSON.stringify({
      bows: [{ id: 'bow', name: 'Лук', category: 'barebow' }],
      arrows: [{ id: 'arrows', name: 'Стрелы', diameterMm: 6, numberedCount: 6 }],
      kits: [{ id: 'kit', name: 'Комплект', bowId: 'bow', arrowsId: 'arrows' }],
    }));
  }, legacyPreset);
  await page.goto('./');
  await page.getByTestId('home-change-conditions').click();
  const setup = page.getByTestId('journal-setup');
  const focus = setup.getByTestId('practice-show-focus');
  const hide = setup.getByTestId('setting-hide-scores');
  const guide = setup.getByTestId('conditions-reduced-target');
  const auto = setup.getByTestId('practice-triple-auto');
  const numbering = setup.getByTestId('numbered-arrows-toggle');
  const order = setup.getByRole('button', { name: 'Позиция 1 в порядке мишеней', exact: true });
  const switchFavorite = async (name: RegExp) => {
    await setup.getByTestId('training-presets').click();
    await page.getByRole('button', { name }).click();
  };
  await setup.getByTestId('conditions-advanced').click();
  await expect(setup.getByRole('heading', { name: 'Техника', exact: true })).toBeVisible();
  await expect(setup.getByRole('heading', { name: 'Ввод попаданий', exact: true })).toBeVisible();
  await expect(setup.getByRole('heading', { name: 'Турнир', exact: true })).toHaveCount(0);
  await expect(auto).toHaveCount(0);
  await expect(numbering).toHaveCount(0);
  for (const tag of ['fatigue-warnings', 'achievement-notices', 'achievements-during-input', 'average-hundredths',
    'slow-aim-on-ring', 'animations', 'score-flight', 'celebration-effects', 'haptics', 'keep-awake', 'training-lock-screen']) {
    await expect(setup.getByTestId('setting-' + tag)).toHaveCount(0);
  }

  await setup.getByTestId('target-profile-choice').click();
  await page.getByTestId('target-profile-wa-indoor-triple-outer-v1').click();
  await expect(setup.getByRole('heading', { name: 'Светофор', exact: true })).toBeVisible();
  await expect(order).toHaveCount(0);
  await auto.click();
  await order.click();
  await page.getByRole('button', { name: 'Нижняя', exact: true }).click();
  await setup.getByTestId('conditions-equipment').click();
  await page.getByTestId('equipment-select-kit').click();
  await expect(numbering).toBeChecked();
  await numbering.click();
  await focus.click();
  await hide.click();
  await openCalibration(page);
  await page.getByTestId('setting-lens-shaft-guide').click();
  await page.getByRole('button', { name: 'Вручную', exact: true }).click();
  await page.getByTestId('lens-guide-percent').fill('240');
  await page.getByTestId('lens-guide-apply').click();
  await setup.getByRole('button', { name: 'Сохранить условия в избранное' }).click();
  await page.getByRole('textbox', { name: 'Название набора' }).fill('Домашний рубеж');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();

  await switchFavorite(/^Рубеж/);
  await expect(focus).toBeChecked();
  await expect(hide).not.toBeChecked();
  await expect(guide).toContainText('Выключена');
  await expect(auto).toHaveCount(0);
  await expect(numbering).toHaveCount(0);
  await switchFavorite(/^Домашний рубеж/);
  await expect(numbering).not.toBeChecked();
  await expect(focus).not.toBeChecked();
  await expect(hide).toBeChecked();
  await expect(auto).toBeChecked();
  await expect(order).toHaveAttribute('data-choice-value', '2');
  await expect(guide).toContainText('240%');
  const before = (await readStoredJournal(page)).records[preferencesKey];
  await setup.getByTestId('start-training').click();
  const training = page.getByTestId('training-screen');
  const target = training.getByTestId('target');
  await expect(target).toHaveAttribute('data-focused-spot', '2');
  await expect(training.getByTestId('series-score')).toHaveCount(0);
  await expect(training.getByTestId('technique-target-focus')).toHaveCount(0);
  await target.tap();
  await expect(training.getByTestId('shot-1')).toHaveAccessibleName('Стрела 1: отмечена');
  await expect(target).toHaveAttribute('data-focused-spot', '1');

  await page.reload();
  await openTraining(page);
  await expect(target).toHaveAttribute('data-focused-spot', '1');
  await expect(training.getByTestId('series-score')).toHaveCount(0);
  await expect(training.getByTestId('technique-target-focus')).toHaveCount(0);
  await training.getByRole('button', { name: 'Завершить тренировку', exact: true }).click();
  await page.getByTestId('training-confirm').click();
  const report = page.getByTestId('journal-report');
  await expect(report.getByTestId('report-round-total-1')).toHaveText('Раунд 1 · 10/10 · 10,0');
  await report.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByTestId('home-change-conditions').click();
  await setup.getByTestId('conditions-advanced').click();
  await expect(focus).not.toBeChecked();
  await expect(hide).not.toBeChecked();
  await expect(guide).toContainText('Выключена');
  await expect(auto).not.toBeChecked();
  await setup.getByTestId('start-training').click();
  await expect(training.getByTestId('series-score')).toHaveText('0/0');
  const { diary, records } = await readStoredJournal(page);
  expect(diary?.entries[0].practice.numberedArrows).toBe(false);
  expect(diary?.entries[1].practice.uiSettings).toEqual({ ...DEFAULT_PRACTICE_UI, showFocus: false });
  expect(diary?.entries[1].practice.lensShaftGuide).toBeUndefined();
  expect(diary?.lastSetup).not.toHaveProperty('uiSettings');
  const beforePreferences = JSON.parse(before!).preferences;
  expect(JSON.parse(records[preferencesKey]!).preferences).toEqual({ ...beforePreferences, showPracticeFocus: false,
    seenTargetGuide: { ...beforePreferences.seenTargetGuide, triple: true } });
});

test('applying visual changes after a shot preserves series, score, coordinates and fatigue state', async ({ page }) => {
  await page.goto('./');
  await openTraining(page);
  await page.getByTestId('target').tap();
  await expect(page.getByTestId('series-score')).toHaveText('10/10');
  const before = await readStoredJournal(page);
  const original = before.diary!.entries[0];

  await openAdvanced(page);
  await openCalibration(page);
  await page.getByTestId('setting-lens-shaft-guide').click();
  await page.getByTestId('lens-guide-actual').fill('0');
  await expect(page.getByTestId('lens-guide-apply')).toBeDisabled();
  await page.getByRole('button', { name: 'Закрыть калибровку', exact: true }).click();
  await expect(page.getByTestId('conditions-guide-sheet')).toHaveCount(0);
  await expect(page.getByTestId('conditions-reduced-target')).toContainText('Выключена');

  await openCalibration(page);
  await page.getByTestId('setting-lens-shaft-guide').click();
  await page.getByTestId('lens-guide-apply').click();
  await page.getByTestId('setting-hide-scores').click();
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await expect(page.getByTestId('series-score')).toHaveText('10/10');
  expect((await readDiary(page)).entries[0].practice).toEqual(original.practice);

  await openAdvanced(page);
  await openCalibration(page);
  await page.getByTestId('setting-lens-shaft-guide').click();
  await page.getByTestId('lens-guide-apply').click();
  await page.getByTestId('setting-hide-scores').click();
  await expect(page.getByTestId('start-training')).toHaveText('Готово');
  await page.getByTestId('start-training').click();
  await expect(page.getByTestId('series-score')).toHaveCount(0);
  await expect(page.getByTestId('conditions-correction-preview')).toHaveCount(0);

  await openAdvanced(page);
  await page.getByTestId('practice-show-focus').click();
  await page.getByTestId('conditions-future').click();
  await page.getByTestId('start-training').click();
  await expect(page.getByTestId('training-screen')).toBeVisible();
  await expect(page.getByTestId('technique-target-focus')).toHaveCount(0);
  const after = await readStoredJournal(page);
  const updated = after.diary!.entries[0];
  expect(updated.practice.uiSettings).toMatchObject({ showFocus: false, hideScores: true });
  expect(updated.practice.lensShaftGuide?.enabled).toBe(true);
  expect(updated.practice.rounds).toEqual(original.practice.rounds);
  expect(updated.practice.progressBaselines).toEqual(original.practice.progressBaselines);
  expect(progressConditionKey(updated.practice.rounds[0].series[0].conditions)).toEqual(progressConditionKey(original.practice.rounds[0].series[0].conditions));
  expect(updated.trainingTime).toEqual(original.trainingTime);
  expect(after.records['app.fableshot.fatigue.v1']).toEqual(before.records['app.fableshot.fatigue.v1']);
  expect(JSON.parse(after.records[preferencesKey]!).preferences).toEqual({ ...JSON.parse(before.records[preferencesKey]!).preferences, showPracticeFocus: false });
});

for (const mode of ['Сразу', 'После выхода из ввода', 'Выключены']) {
  test('achievement notifications · ' + mode, async ({ page }) => {
    await page.addInitScript(() => {
      if (sessionStorage.getItem('settings-achievement-fixture')) return;
      sessionStorage.setItem('settings-achievement-fixture', '1');
      localStorage.setItem('app.fableshot.equipment.v1', JSON.stringify({
        bows: [{ id: 'bow', name: 'Лук', category: 'barebow' }],
        arrows: [{ id: 'arrows', name: 'Стрелы', diameterMm: 6 }],
        kits: [{ id: 'kit', name: 'Комплект', bowId: 'bow', arrowsId: 'arrows' }],
      }));
    });
    await page.goto('./');
    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-notifications').click();
    const settings = page.getByTestId('setting-achievement-notices');
    await settings.click();
    await page.getByRole('button', { name: mode, exact: true }).click();
    await expect(settings).toHaveText(mode);
    await page.reload();
    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-notifications').click();
    await expect(settings).toHaveText(mode);
    await page.getByRole('button', { name: 'Назад', exact: true }).click();
    await page.getByRole('button', { name: 'Назад', exact: true }).click();

    await page.getByTestId('home-change-conditions').click();
    await page.getByTestId('conditions-equipment').click();
    await page.getByTestId('equipment-select-kit').click();
    await page.getByTestId('start-training').click();
    const notice = page.getByTestId('achievement-notice');
    await page.getByTestId('target').tap();
    const earned = async () => (await readDiary(page)).achievementLedger?.grants.find(grant => grant.id === 'START02');
    await expect.poll(async () => !!await earned()).toBe(true);
    if (mode === 'Сразу') {
      await expect(notice).toBeVisible();
    } else {
      await expect(notice).toHaveCount(0);
      await page.getByTestId('next-end').click();
      await expect(page.getByTestId('series-score')).toHaveText('0/0');
      await expect(notice).toHaveCount(0);
      await page.getByRole('button', { name: 'Статистика', exact: true }).click();
      if (mode === 'После выхода из ввода') await expect(notice).toBeVisible();
      else {
        await expect(page.getByTestId('journal-report')).toBeVisible();
        await expect(notice).toHaveCount(0);
        expect((await earned())?.notifiedAt).toBeTruthy();
      }
    }
  });
}

test('focus visibility can be restored and survives direct starts after reload', async ({ page }) => {
  await page.goto('./');
  await openTraining(page);
  await openAdvanced(page);
  const focus = page.getByTestId('practice-show-focus');
  await expect(focus).toBeChecked();
  await focus.click();
  await page.getByTestId('start-training').click();
  await page.getByTestId('target').tap();
  await page.getByRole('button', { name: 'Завершить тренировку', exact: true }).click();
  await page.getByTestId('training-confirm').click();
  await page.reload();
  await openTraining(page);
  await openAdvanced(page);
  await expect(focus).not.toBeChecked();
  await focus.click();
  await page.getByTestId('start-training').click();
  await page.getByTestId('target').tap();
  await page.getByRole('button', { name: 'Завершить тренировку', exact: true }).click();
  await page.getByTestId('training-confirm').click();
  await page.reload();
  await openTraining(page);
  await openAdvanced(page);
  await expect(focus).toBeChecked();
});
