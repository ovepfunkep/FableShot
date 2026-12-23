import { expect, test } from '@playwright/test';
import { advanceSeries, appendShot, applyConditions, emptyPractice } from '../src/practice.ts';
import { DEFAULT_CONDITIONS } from '../src/conditions.ts';
import { openTraining } from './journal-navigation.ts';
import { readStoredJournal, writeStoredSetting } from './stored-journal.ts';

test('rank category is saved, series and round forecasts differ, and the grid opens offline', async ({ page, context }) => {
  const practice = applyConditions(emptyPractice(), { ...DEFAULT_CONDITIONS, equipment: {
    id: 'kit', name: 'Мой комплект', bow: { name: 'Баребоу', category: 'barebow' },
    arrows: { name: 'Стрелы', diameterMm: null },
  } });
  await page.addInitScript(value => localStorage.setItem('app.fableshot.practice-pilot.v3', JSON.stringify(value)), practice);
  await page.goto('./');
  await expect(page.getByTestId('offline-status')).toHaveText('Готово офлайн');
  await context.setOffline(true);
  await openTraining(page);
  await page.getByTestId('rank-round').click();
  await page.getByRole('button', { name: 'Указать пол в профиле' }).click();
  const profile = page.getByTestId('profile-screen');
  await expect(profile.getByRole('group', { name: 'Пол для нормативов' })).toBeInViewport();
  await profile.getByRole('button', { name: 'Пол для нормативов' }).click();
  await page.getByRole('dialog', { name: 'Пол для нормативов' }).getByRole('button', { name: 'Мужской', exact: true }).click();
  await profile.getByRole('button', { name: 'Назад', exact: true }).click();
  await expect(page.getByTestId('rank-details')).toBeVisible();
  await page.getByTestId('rank-category-female').click();
  await expect(page.getByTestId('rank-category-female')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('rank-category-male')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('rank-details').getByText(/Предпросмотр/)).toHaveCount(0);
  const details = page.getByTestId('rank-details');
  await expect(details.getByRole('button', { name: /Закрыть/ })).toHaveCount(0);
  const handle = details.locator('.sheet-handle');
  await expect(handle).toBeVisible();
  const bounds = (await handle.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2 + 100, { steps: 8 });
  await page.mouse.up();
  await expect(details).toBeHidden();
  for (let i = 0; i < 3; i++) await page.getByTestId('target').click();
  await expect(page.getByTestId('rank-round')).toContainText('МСМК');
  await expect(page.getByTestId('rank-round')).not.toContainText('Темп');
  await expect(page.getByTestId('rank-round').locator('.rank-medal')).toBeVisible();
  await expect(page.getByTestId('rank-series')).toContainText('МСМК');
  await page.setViewportSize({ width: 320, height: 640 });
  for (const key of ['round', 'series']) {
    const rank = page.getByTestId('rank-' + key);
    const tile = page.getByTestId(key === 'round' ? 'training-rounds-open' : 'training-series-open');
    await expect(rank.locator(':scope > span')).toHaveCount(0);
    const head = await tile.locator('.tile-heading').boundingBox();
    const points = await tile.locator('.tile-score').boundingBox();
    const mean = await tile.locator('.tile-average').boundingBox();
    const badge = await rank.boundingBox();
    expect(head && points && mean && badge).toBeTruthy();
    expect(badge!.y).toBeLessThan(points!.y);
    expect(points!.x).toBeLessThan(mean!.x);
    expect(points!.x + points!.width).toBeLessThanOrEqual(mean!.x);
    expect(Math.abs(points!.y + points!.height/2 - mean!.y - mean!.height/2)).toBeLessThan(3);
  }
  await page.locator('.stage-summary').screenshot({ path: '../.tools/compact-stage-ranks-320.png' });
  await page.getByTestId('training-rounds-open').click();
  const badge = page.getByTestId('training-round-rank-1');
  await expect(badge).toHaveText('МСМК');
  await expect(page.getByTestId('training-round-volume-1')).toHaveText('1 серия · 3 стрелы');
  const alignment = await badge.evaluate(node => {
    const name = node.parentElement!.querySelector('.stage-picker__name')!.getBoundingClientRect();
    const current = node.closest('.stage-picker__headline')!.querySelector('.stage-picker__current')!.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    return { gap: box.left - name.right, delta: Math.abs(name.y+name.height/2-box.y-box.height/2), currentGap: current.left - box.right };
  });
  expect(alignment.gap).toBeGreaterThanOrEqual(0);
  expect(alignment.delta).toBeLessThan(3);
  expect(alignment.currentGap).toBeGreaterThanOrEqual(0);
  await page.locator('.stage-picker').screenshot({ path: '../.tools/round-rank-320.png' });
  await page.getByTestId('training-select-round-1').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('next-end').click();
  await page.getByRole('button', { name: 'Отметить промах' }).click();
  await expect(page.getByTestId('rank-round')).toContainText('II');
  await expect(page.getByTestId('rank-series').locator('strong')).toHaveText('—');
  await expect(page.getByTestId('rank-series')).toHaveAccessibleName(/ниже порога/);
  await page.getByTestId('rank-series').click();
  await page.getByTestId('rank-open-reference').click();
  await expect(page.getByTestId('rank-reference')).toBeVisible();
  await expect(page.getByTestId('rank-reference').getByRole('button', { name: /Закрыть/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('rank-reference')).toBeHidden();
  await page.reload();
  await openTraining(page);
  await expect(page.getByTestId('rank-round')).toContainText('II');
  await page.getByRole('button', { name: 'Статистика', exact: true }).click();
  const trend = page.getByTestId('training-mean-trend');
  await trend.getByRole('button', { name: 'Показатель по сериям' }).click();
  await page.getByRole('dialog', { name: 'Показатель по сериям' }).locator('[data-choice-value="rank"]').click();
  await expect(trend.getByTestId('training-mean-value')).toHaveText('—');
  await expect(trend.locator('.training-mean-line')).toHaveAttribute('d', /M\s.+\sL\s/);
});

for (const themeMode of ['dark','light'] as const) {
  test('rank title shares the sheet background and stays fixed when scrolling · ' + themeMode, async ({ page }) => {
    const practice = applyConditions(emptyPractice(), { ...DEFAULT_CONDITIONS, equipment: {
      id: 'rank-kit', name: 'Комплект', bow: { name: 'Баребоу', category: 'barebow' },
      arrows: { name: 'Стрелы', diameterMm: null },
    } });
    await page.addInitScript(({ practice, themeMode }) => {
      localStorage.setItem('app.fableshot.practice-pilot.v3', JSON.stringify(practice));
      localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences: {
        hideScores: false, averageHundredths: false, animations: false, haptics: false, keepAwake: true,
        onboardingSeen: true, rankCategory: 'male', themeMode,
      } }));
    }, { practice, themeMode });
    await page.setViewportSize({ width: 390, height: 640 });
    await page.goto('./');
    await openTraining(page);
    await page.getByTestId('target').click();
    await page.getByTestId('rank-series').click();
    const sheet = page.getByTestId('rank-details');
    const header = sheet.locator('.condition-sheet-body > header');
    const content = sheet.locator('.rank-dialog-content');
    await expect(header).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(header).toHaveCSS('background-image', 'none');
    await content.getByTestId('rank-help').click();
    await content.evaluate(node => { node.scrollTop = 0; });
    const initial = await header.boundingBox();
    await content.evaluate(node => { node.scrollTop = node.scrollHeight; });
    await expect.poll(() => content.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    const scrolled = await header.boundingBox();
    expect(scrolled!.y).toBeCloseTo(initial!.y, 0);
    await expect(header).toBeInViewport();
    await content.evaluate(node => { node.scrollTop = 0; });
    await sheet.screenshot({path: '../.tools/rank-header-' + themeMode + '.png'});
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
  });
}

test('round picker labels a completed exercise, leaves an empty round unlabelled and respects hidden norms', async ({ page }) => {
  let practice = applyConditions(emptyPractice(), { ...DEFAULT_CONDITIONS, equipment: {
    id: 'rank-kit', name: 'Комплект', bow: { name: 'Баребоу', category: 'barebow' }, arrows: { name: 'Стрелы', diameterMm: null },
  } }, { unit: 'arrows', limit: 60 });
  for (let i=0; i<10; i++) {
    for (let j=0; j<6; j++) practice = appendShot(practice, { point: null, points: 9, code: '9', imported: true });
    practice = advanceSeries(practice);
  }
  await page.addInitScript(practice => {
    localStorage.setItem('app.fableshot.practice-pilot.v3', JSON.stringify(practice));
    localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences: {
      hideScores: false, averageHundredths: false, animations: false, haptics: false, keepAwake: true,
      onboardingSeen: true, rankCategory: 'male',
    } }));
  }, practice);
  await page.goto('./');
  await openTraining(page);
  await page.getByTestId('training-rounds-open').click();
  const rank = page.getByTestId('training-round-rank-1');
  await expect(rank).toHaveAttribute('data-final', 'true');
  await expect(rank).toHaveText('МС');
  await expect(page.getByTestId('training-round-rank-2')).toHaveCount(0);
  await page.keyboard.press('Escape');
  const key = 'app.fableshot.training-preferences.v1';
  const stored = JSON.parse((await readStoredJournal(page)).records[key]!);
  await writeStoredSetting(page, key, JSON.stringify({ ...stored, preferences: { ...stored.preferences, disabledStatistics: ['norms'] } }));
  await page.reload();
  await openTraining(page);
  await page.getByTestId('training-rounds-open').click();
  await expect(page.getByTestId('training-round-rank-1')).toHaveCount(0);
});
