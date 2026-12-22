import { readStoredJournal, writeStoredSetting } from './stored-journal.ts';
import { expect, test } from '@playwright/test';
import { emptyPractice } from '../src/practice.ts';
import { DEFAULT_CONDITIONS } from '../src/conditions.ts';
import { DEFAULT_PREFERENCES } from '../src/preferences.ts';
import { STATISTIC_SECTIONS } from '../src/statistics-visibility.ts';
import { openHistoryEntry } from './journal-navigation.ts';

test('mosaic and circular view show the same counts and shares without a separate legend', async ({ page }) => {
  const practice = emptyPractice();
  practice.roundRule = { unit: 'unlimited', limit: null };
  const series = practice.rounds[0].series[0];
  series.plannedCount = 40;
  series.shots = [
    ...Array.from({ length: 19 }, () => ({ code: '10', points: 10, point: null, imported: true as const })),
    { code: 'X', points: 10, point: null, imported: true },
    ...Array.from({ length: 18 }, () => ({ code: '9', points: 9, point: null, imported: true as const })),
    { code: '8', points: 8, point: null, imported: true },
    { code: 'M', points: 0, point: null },
  ];
  practice.savedAt = '2026-11-10T12:00:00Z';
  const diary = { version: 1, entries: [{ id: 'distribution', startedAt: '2026-11-10T11:00:00Z', practice }] };
  await page.addInitScript(value => localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify(value)), diary);
  await page.setViewportSize({ width: 320, height: 570 });
  await page.goto('./');
  await openHistoryEntry(page, 'distribution');

  const distribution = page.getByTestId('report-zone-distribution');
  const mosaic = distribution.getByTestId('shot-mosaic');
  const pie = distribution.getByTestId('shot-distribution-pie');
  const reading = distribution.getByTestId('shot-distribution-reading');
  await expect(mosaic.locator('[data-zone]')).toHaveCount(40);
  await expect(mosaic.locator('[data-zone="10"]')).toHaveCount(20);
  await expect(mosaic.locator('rect:not([data-zone])')).toHaveCount(0);
  const boxes = await mosaic.locator('rect[data-zone]').evaluateAll(tiles => tiles.map(tile => {
    const { x, y, width, height } = (tile as SVGRectElement).getBBox();
    return { x, y, width, height };
  }));
  expect(boxes.every(box => box.width === boxes[0].width && box.height === box.width)).toBe(true);
  expect(new Set(boxes.map(box => `${box.x},${box.y}`)).size).toBe(40);
  await expect(pie).toHaveCount(0);
  await distribution.screenshot({ path: '../artifacts/ivan-distribution-mosaic.png' });
  await expect(distribution.locator('.shot-zone-keys')).toHaveCount(0);
  await mosaic.getByRole('button', { name: 'Оценка 10, стрел: 20', exact: true }).press('Enter');
  await expect(reading).toContainText('20 из 40');
  await expect(reading).toContainText('50,0%');
  await distribution.getByRole('button', { name: 'Круговая', exact: true }).click();
  await expect(mosaic).toHaveCount(0);
  await expect(pie.locator('.shot-sector')).toHaveCount(4);
  await expect(pie.getByRole('button', { name: 'Оценка 9, стрел: 18', exact: true })).toBeAttached();
  await expect(reading).toContainText('20 из 40');
  await distribution.screenshot({ path: '../artifacts/ivan-distribution-pie.png' });
  await pie.getByRole('button', { name: 'Промах, стрел: 1', exact: true }).locator('rect').click();
  await expect(reading).toContainText('Промах');
  await expect(reading).toContainText('2,5%');
  const bounds = (await pie.boundingBox())!;
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);

  await expect(distribution).toContainText('Доля 10 50,0%');
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-statistics').click();
  await expect(page.getByLabel('Доля под диаграммой')).toHaveCount(0);
  await page.reload();
  await openHistoryEntry(page, 'distribution');
  await expect(distribution).toContainText('Доля 10+9 95,0%');
});

test('dragging a report block persists its order in the report', async ({ page }) => {
  await page.goto('./');
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-statistics').click();
  await page.getByText('Порядок блоков тренировки', { exact: true }).click();
  const result = page.getByRole('button', { name: 'Перетащить: Результат', exact: true });
  const series = page.locator('[data-report-order="series"]');
  await result.scrollIntoViewIfNeeded();
  const from = (await result.boundingBox())!;
  const to = (await series.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('[data-report-order]').nth(1)).toHaveAttribute('data-report-order', 'result');
  await page.reload();
  await page.getByTestId('home-start-training').click();
  await page.getByTestId('target').click();
  await page.getByRole('button', { name: 'Статистика', exact: true }).click();
  await expect(page.locator('[data-report-block]').first()).toHaveAttribute('data-report-block', 'series');
  await expect(page.locator('[data-report-block]').nth(1)).toHaveAttribute('data-report-block', 'result');
});

for (const themeMode of ['dark', 'light'] as const) test(`confirmed exercise uses two rounds and display switches persist without rewriting the diary (${themeMode})`, async ({ page }) => {
  const practice = emptyPractice();
  const conditions = { ...DEFAULT_CONDITIONS, equipment: {
    id: 'kit', name: 'Комплект', bow: { name: 'Баребоу', category: 'barebow' as const },
    arrows: { name: 'Стрелы', diameterMm: null },
  } };
  practice.rounds = [0, 1].map(round => ({ id: round * 100 + 1,
    series: Array.from({ length: 10 }, (_, series) => ({ id: round * 100 + series + 2,
      conditions, plannedCount: 3,
      shots: Array.from({ length: 3 }, () => ({ code: '9', points: 9, point: { x: .15, y: 0 } })),
    })),
  }));
  practice.nextId = 200;
  practice.savedAt = '2026-11-10T12:00:00Z';
  const partial = structuredClone(practice);
  partial.rounds[1].series.pop();
  const diary = JSON.stringify({ version: 1, entries: [
    { id: 'stats', startedAt: '2026-11-10T11:00:00Z', practice },
    { id: 'partial', startedAt: '2026-11-10T10:00:00Z', practice: partial },
  ] });
  await page.addInitScript(({ diary, preferences }) => {
    if (!localStorage.getItem('app.fableshot.practice-diary.v1')) {
      localStorage.setItem('app.fableshot.practice-diary.v1', diary);
      localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences }));
    }
  }, { diary, preferences: { ...DEFAULT_PREFERENCES, rankCategory: 'male', themeMode } });
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('./');
  await openHistoryEntry(page, 'stats');
  const norms = page.getByTestId('report-exercise-rank');
  await expect(page.getByTestId('exercise-rank-level')).toHaveText('Уровень по среднему · МС');
  await expect(page.getByTestId('report-result-rank')).toHaveText('МС');
  await expect(norms.getByTestId('confirmed-exercise-result')).toHaveText('Подтверждённое упражнение · МС · 540 очков');
  await page.getByTestId('report-result').screenshot({ path: '../artifacts/ivan-result-redesign.png' });
  const rankTable = norms.getByRole('table', { name: 'Пороги за стрелу · сетка на 60 стрел' });
  for (const label of ['Разряд', 'За стрелу']) {
    await expect(rankTable.getByText(label, { exact: true })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  }
  const tableWrap = rankTable.locator('..');
  await tableWrap.evaluate(node => { node.style.maxWidth = '180px'; node.scrollLeft = 30; });
  await expect(tableWrap).toHaveAttribute('data-rank-scrolled', '');
  await expect(rankTable.getByText('Разряд', { exact: true })).toHaveCSS('background-image', /linear-gradient/);
  await tableWrap.evaluate(node => { node.scrollLeft = 0; node.style.maxWidth = ''; });
  await expect(tableWrap).not.toHaveAttribute('data-rank-scrolled', '');
  await expect(rankTable.getByText('Разряд', { exact: true })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(rankTable.getByRole('button', { name: 'МС', exact: true }).locator('..')).toHaveAttribute('data-rank-state', 'reached');
  await expect(rankTable.getByRole('button', { name: 'МСМК', exact: true }).locator('..')).toHaveAttribute('data-rank-state', 'next');
  await expect(norms.getByTestId('exercise-rank-next')).toHaveText('До МСМК · 0,22 балла за стрелу');
  expect(await rankTable.evaluate(table => table.clientWidth <= table.parentElement!.clientWidth)).toBe(true);
  await rankTable.getByRole('button', { name: 'КМС', exact: true }).click();
  await expect(norms.getByTestId('exercise-rank-next')).toHaveText('КМС · выше порога на 0,63 балла за стрелу');
  await rankTable.getByRole('button', { name: 'КМС', exact: true }).click();
  await page.getByTestId('report-exercise-rank').screenshot({ path: '../artifacts/web-0.13.0-exercise-rank.png' });
  await page.getByRole('button', { name: 'Уровень по среднему · МС' }).click();
  const dialog = page.getByTestId('rank-details');
  await expect(dialog.getByRole('table', { name: 'Пороги за стрелу · сетка на 60 стрел' })).toBeVisible();
  await expect(dialog.locator('.rank-scale')).toHaveCount(0);
  await expect(dialog.getByTestId('rank-progress')).toContainText('540 очков');
  await expect(dialog.getByTestId('rank-progress')).toContainText('60 стрел');
  await expect(dialog.getByTestId('rank-coverage')).toHaveText('60 стрел · раунды 1 и 2');
  await dialog.getByText('Пороги подтверждённого упражнения', { exact: true }).click();
  const exerciseTable = dialog.getByRole('table', { name: 'Пороги нормативов за 60 стрел' });
  await expect(exerciseTable).toBeVisible();
  for (const label of ['Разряд', 'Очки', 'За стрелу']) {
    await expect(exerciseTable.getByText(label, { exact: true })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  }
  await expect(dialog.getByText('До МСМК · 13 очков', { exact: true })).toBeVisible();
  await exerciseTable.getByRole('button', { name: 'КМС', exact: true }).click();
  await expect(dialog.getByText('КМС · на 38 очков выше порога', { exact: true })).toBeVisible();
  await page.getByTestId('rank-details').screenshot({ path: '../artifacts/ivan-rank-details-redesign.png' });
  await page.getByTestId('rank-open-reference').click();
  await expect(page.getByTestId('rank-reference')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await openHistoryEntry(page, 'partial');
  await expect(page.getByTestId('exercise-rank-level')).toHaveText('Уровень по среднему · МС');
  await expect(page.getByTestId('report-result-rank')).toHaveText('МС');
  await expect(page.locator('.report-result-rank')).toHaveAttribute('data-training-pace', 'true');
  await expect(norms.getByTestId('confirmed-exercise-result')).toHaveText('Подтверждённое упражнение · I · 270 очков');
  await expect(norms.getByTestId('rank-coverage')).toHaveText('30 стрел · раунд 1');
  await expect(norms.getByTestId('exercise-rank-progress')).toHaveText('57 стрел');
  await page.getByRole('button', { name: 'Уровень по среднему · МС' }).click();
  await dialog.getByText('Пороги подтверждённого упражнения', { exact: true }).click();
  await expect(dialog.getByRole('table', { name: 'Пороги нормативов за 30 стрел' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-statistics').click();
  for (const section of STATISTIC_SECTIONS) for (const [key] of section.items) {
    const toggle = page.getByTestId(`statistic-${key}`);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
  }
  await page.reload();
  await expect(page.getByTestId('home-all-time-totals')).toHaveCount(0);
  await expect(page.getByTestId('home-week')).toHaveCount(0);
  await openHistoryEntry(page, 'stats');
  for (const id of ['report-exercise-rank', 'report-round-1', 'training-mean-trend', 'report-result', 'cg3-card',
    'training-hit-map', 'report-zone-distribution']) await expect(page.getByTestId(id)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('app.fableshot.practice-diary.v1'))).toBe(diary);
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-statistics').click();
  await expect(page.getByTestId('statistic-norms')).toHaveAttribute('aria-checked', 'false');
  await page.getByTestId('statistics-enable-all').click();
  await expect(page.getByTestId('statistic-norms')).toHaveAttribute('aria-checked', 'true');
  await expect.poll(async () => JSON.parse((await readStoredJournal(page)).records['app.fableshot.training-preferences.v1']!).preferences.disabledStatistics).toEqual([]);
  await page.reload();
  await openHistoryEntry(page, 'stats');
  await expect(page.getByTestId('report-exercise-rank')).toBeVisible();
  await expect(page.getByTestId('report-result-average')).toHaveText('9,0');
});

test('history and report show the pace of all arrows alongside a different confirmed exercise result', async ({ page }) => {
  const practice = emptyPractice();
  const conditions = { ...DEFAULT_CONDITIONS, equipment: {
    id: 'rank-kit', name: 'Комплект', bow: { name: 'Баребоу', category: 'barebow' as const },
    arrows: { name: 'Стрелы', diameterMm: null },
  } };
  practice.roundRule = { unit: 'arrows', limit: 30 };
  practice.rounds = [9, 9, 7].map((points, round) => ({ id: round * 100 + 1,
    series: Array.from({ length: 10 }, (_, index) => ({ id: round * 100 + index + 2, conditions, plannedCount: 3,
      shots: Array.from({ length: 3 }, () => ({ code: String(points), points, point: null, imported: true })),
    })),
  }));
  practice.rounds.push({ id: 301, series: [{ id: 302, conditions, plannedCount: 3,
    shots: [{ code: 'M', points: 0, point: null }, { code: '10', points: 10, point: null, imported: true }] }] });
  practice.nextId = 303;
  practice.savedAt = '2026-11-10T12:00:00Z';
  await page.addInitScript(({ practice, preferences }) => {
    localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences }));
    localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries: [
      { id: 'all-arrows', startedAt: '2026-11-10T11:00:00Z', practice },
    ] }));
  }, { practice, preferences: { ...DEFAULT_PREFERENCES, rankCategory: 'male', averageHundredths: true } });
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  await expect(page.getByTestId('history-rank-all-arrows')).toHaveText('I');
  await expect(page.getByTestId('history-rank-all-arrows')).toHaveAttribute('aria-label', 'Уровень по среднему I');
  await page.getByTestId('session-all-arrows').click();
  await expect(page.getByTestId('report-result-rank')).toHaveText('I');
  await expect(page.getByTestId('report-result-average')).toHaveText('8,26');
  await expect(page.getByTestId('report-result-volume')).toHaveText('92');
  const norms = page.getByTestId('report-exercise-rank');
  await expect(norms.getByTestId('exercise-rank-level')).toHaveText('Уровень по среднему · I');
  await expect(norms.locator('.exercise-rank__summary .exercise-rank__score')).toContainText('8,26');
  await expect(norms.getByTestId('exercise-rank-next')).toHaveText('До КМС · 0,11 балла за стрелу');
  await expect(norms.getByTestId('exercise-rank-progress')).toHaveText('92 стрел');
  await expect(norms.getByTestId('confirmed-exercise-result')).toHaveText('Подтверждённое упражнение · МС · 540 очков');
  await expect(norms.getByTestId('rank-coverage')).toHaveText('60 стрел · раунды 1 и 2');

  await page.getByRole('button', { name: 'Уровень по среднему · I' }).click();
  const dialog = page.getByTestId('rank-details');
  await expect(dialog.getByTestId('rank-headline')).toHaveText('I');
  await expect(dialog.getByTestId('rank-average')).toHaveText('8,26');
  await expect(dialog.getByTestId('rank-progress')).toContainText('760 очков');
  await expect(dialog.getByTestId('rank-progress')).toContainText('92 стрел');
  await expect(dialog.getByRole('progressbar')).toHaveCount(0);
  await expect(dialog.getByTestId('rank-coverage')).toHaveText('60 стрел · раунды 1 и 2');
});

test('individual switches hide readings without preventing target input or changing CG3', async ({ page }) => {
  await page.goto('./');
  await page.getByTestId('home-start-training').click();
  for (let i = 0; i < 3; i++) await page.getByTestId('target').click();
  await page.getByRole('button', { name: 'Статистика', exact: true }).click();
  const total = await page.getByTestId('cg3-total').innerText();
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  // Only display preferences change; the same active diary is reopened after reload.
  const key = 'app.fableshot.training-preferences.v1';
  const current = JSON.parse((await readStoredJournal(page)).records[key] ?? '{}');
  await writeStoredSetting(page, key, JSON.stringify({ version: 1, preferences: { ...current.preferences,
    hideScores: false, averageHundredths: false, animations: true, haptics: false, keepAwake: true,
    disabledStatistics: ['result', 'volume', 'grouping', 'offset', 'stability', 'norms', 'distribution'],
  } }));
  await page.reload();
  await page.getByTestId('home-start-training').click();
  await expect(page.getByTestId('series-score')).toHaveCount(0);
  await expect(page.locator('.tile-average').first()).toContainText('10,0');
  await page.getByTestId('target').click();
  await page.getByRole('button', { name: 'Статистика', exact: true }).click();
  await expect(page.getByTestId('report-result-average')).toHaveText('10,0');
  await expect(page.getByTestId('report-result-grouping')).toHaveCount(0);
  await expect(page.getByTestId('hit-map-score')).toHaveCount(0);
  await expect(page.getByTestId('hit-map-coverage')).toHaveCount(0);
  await expect(page.getByTestId('hit-map-shift')).toHaveCount(0);
  await expect(page.getByTestId('report-zone-10')).toHaveCount(0);
  await expect(page.getByTestId('report-ten-share')).toHaveText('100,0%');
  await expect(page.getByTestId('cg3-total')).toHaveText(total);
  await expect(page.getByText('Бонус за кучность', { exact: true })).toHaveCount(0);
});
