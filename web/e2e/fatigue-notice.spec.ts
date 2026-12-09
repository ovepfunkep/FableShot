import { expect, test } from '@playwright/test';
import { openTraining } from './journal-navigation.ts';
import { DEFAULT_PREFERENCES } from '../src/preferences.ts';
import { readDiary, readStoredJournal } from './stored-journal.ts';

test('sustained widening raises one fatigue notice, preserves dismissal and report marker', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('./');
  await openTraining(page);
  const target = page.getByTestId('target');
  const box = await target.boundingBox();
  if (!box) throw new Error('Target is not laid out');
  const indicator = page.getByTestId('fatigue-indicator');
  for (let series = 0; series < 10; series++) {
    // All series use the same conditions; the late groups are much wider.
    const delta = Math.round(box.width * (series < 6 ? .035 : .16));
    for (const offset of [-delta, 0, delta]) {
      await target.click({ position: { x: box.width / 2 + offset, y: box.height / 2 } });
    }
    await page.getByTestId('next-end').click();
    if (series < 9) await expect(indicator).toHaveCount(0);
  }
  await expect(indicator).toBeVisible();
  await indicator.click();
  const notice = page.getByTestId('fatigue-notice');
  await expect(notice).toBeVisible();
  await expect(notice.getByRole('button', { name: 'Закрыть' })).toHaveCount(0);
  await expect(notice.locator('header .sheet-handle')).toBeVisible();
  expect(await notice.locator('header').evaluate(el => el.getBoundingClientRect().height)).toBeLessThan(32);
  await expect(notice.getByRole('heading', { name: 'Даже стрелам нужен отдых' })).toBeVisible();
  await expect(notice.locator('img')).toHaveJSProperty('naturalWidth', 480);
  await expect(notice.getByTestId('fatigue-comparison')).toContainText('RMS');
  await notice.getByRole('button', { name: 'Понятно' }).click();
  await expect(indicator).toHaveCount(0);
  await expect.poll(async () => {
    const { records } = await readStoredJournal(page);
    const raw = records['app.fableshot.fatigue.v1'];
    if (!raw) return false;
    return Object.values(JSON.parse(raw) as Record<string, string>).some(value => JSON.parse(value).dismissed === true);
  }).toBe(true);
  await page.reload();
  await openTraining(page);
  await expect(indicator).toHaveCount(0);
  await page.getByRole('button', { name: 'Завершить тренировку' }).click();
  await page.getByTestId('training-confirm').click();
  await expect(page.getByTestId('fatigue-trend-marker')).toBeVisible();
});

for (const scenario of ['widening', 'offset only', 'disabled'] as const) {
  test(`six-arrow groups across an automatic round boundary: ${scenario}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(preferences => {
      localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences }));
    }, { ...DEFAULT_PREFERENCES, onboardingSeen: true });
    await page.goto('./');
    const back = page.getByRole('button', { name: 'Назад', exact: true });
    const notifications = async () => {
      await page.getByTestId('open-settings').click();
      await page.getByTestId('settings-notifications').click();
    };
    await notifications();
    const warning = page.getByTestId('setting-fatigue-warnings');
    await expect(warning).toBeChecked();
    await back.click();
    await back.click();
    await page.getByTestId('home-start-training').click();

    const target = page.getByTestId('target');
    await expect(target).toBeVisible();
    const next = page.getByTestId('next-end');
    const indicator = page.getByTestId('fatigue-indicator');
    for (let series = 0; series < 9; series++) {
      const box = (await target.boundingBox())!;
      const radius = box.width * (series >= 6 && scenario !== 'offset only' ? .16 : .035);
      const shift = series >= 5 ? box.width * .15 : 0;
      const shotCount = series === 8 ? 5 : 6;
      for (let index = 0; index < shotCount; index++) {
        const angle = index * Math.PI / 3;
        await target.click({ position: {
          x: Math.round(box.width / 2 + shift + Math.cos(angle) * radius),
          y: Math.round(box.height / 2 + Math.sin(angle) * radius),
        } });
        await expect(page.getByTestId('series-score')).toContainText(`/${(index + 1) * 10}`);
      }
      if (series === 0 && scenario === 'disabled') {
        await page.getByRole('button', { name: 'Завершить тренировку', exact: true }).click();
        await page.getByRole('button', { name: 'На главную', exact: true }).click();
        await notifications();
        await warning.click();
        await expect(warning).not.toBeChecked();
        await back.click();
        await back.click();
        await page.getByTestId('home-start-training').click();
      }
      if (series === 4) await expect(next).toHaveText('Следующий раунд');
      await next.click();
      await expect(page.getByTestId('series-score')).toHaveText('0/0');
      if (series === 4) await expect(page.getByTestId('training-rounds-open')).toContainText('Раунд 2');
      if (series < 7 || scenario !== 'widening') await expect(indicator).toHaveCount(0);
      else await expect(indicator).toBeVisible();
    }
    const { entries } = await readDiary(page);
    const rounds = entries[0].practice.rounds;
    expect(rounds.map(round => round.series.map(series => series.shots.length))).toEqual([[6, 6, 6, 6, 6], [6, 6, 6, 5, 0]]);
    expect(rounds[1].series[0].conditions).toEqual(rounds[0].series[4].conditions);
    expect(rounds[1].series[0].plannedCount).toBe(6);
    const key = 'app.fableshot.fatigue.v1';
    if (scenario === 'widening') {
      await expect.poll(async () => {
        const raw = (await readStoredJournal(page)).records[key];
        if (!raw) return undefined;
        return Object.values(JSON.parse(raw) as Record<string, string>).map(value => JSON.parse(value).event);
      }).toMatchObject([{ seriesId: rounds[1].series[2].id,
        base: { seriesCount: 3, known: 18 }, recent: { seriesCount: 3, known: 18 } }]);
    } else {
      expect((await readStoredJournal(page)).records[key] ?? null).toBeNull();
    }
    if (scenario === 'disabled') {
      await page.reload();
      await notifications();
      await expect(warning).not.toBeChecked();
    }
  });
}
