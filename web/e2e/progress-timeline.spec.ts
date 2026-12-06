import { readDiary } from './stored-journal.ts';
import { expect, test } from '@playwright/test';
import { appendShot, applyConditions, emptyPractice } from '../src/practice.ts';
import { DEFAULT_CONDITIONS } from '../src/conditions.ts';

test('period arrows move by inclusive calendar days and keep criteria on empty periods', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-18T12:00:00Z'));
  const entries = ['2026-11-12', '2026-11-18'].map((localDate, index) => {
    const practice = appendShot(emptyPractice(), { code: '10', points: 10, point: { x: 0, y: 0 } });
    return { id: `period-${index}`, title: `Период ${index}`, localDate, startedAt: `${localDate}T09:00:00Z`,
      practice: { ...practice, savedAt: `${localDate}T10:00:00Z` } };
  });
  await page.addInitScript(entries => localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries })), entries);
  await page.goto('./');
  await page.getByTestId('nav-progress').click();
  const previous = page.getByRole('button', { name: 'Предыдущий период' });
  const next = page.getByRole('button', { name: 'Следующий период' });
  const range = page.getByTestId('progress-period-range');
  const exportReport = page.getByRole('button', { name: 'Экспорт отчёта по выборке' });
  await expect(previous).toHaveCount(0);
  await page.getByTestId('progress-period').click();
  await page.getByRole('button', { name: 'Неделя', exact: true }).click();
  await expect(range).toHaveText('12.11.2026 — 18.11.2026');
  await expect(next).toBeDisabled();
  await expect(exportReport).toBeEnabled();
  await page.getByTestId('analytics-filters').click();
  await page.getByRole('button', { name: 'Участие', exact: true }).click();
  await page.getByRole('button', { name: 'Личные', exact: true }).click();
  await page.getByTestId('analytics-apply').click();
  await previous.click();
  await expect(range).toHaveText('05.11.2026 — 11.11.2026');
  await expect(page.getByText('По этим критериям результатов нет')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Снять фильтр: Личные' })).toBeVisible();
  await expect(exportReport).toBeDisabled();
  await previous.click();
  await expect(range).toHaveText('29.10.2026 — 04.11.2026');
  await next.click();
  await expect(range).toHaveText('05.11.2026 — 11.11.2026');
  await page.getByRole('button', { name: 'К текущему периоду' }).click();
  await expect(range).toHaveText('12.11.2026 — 18.11.2026');
  await expect(next).toBeDisabled();
  await expect(page.locator('.progress-training-row')).toHaveCount(2);
  await expect(page.getByText('Кучность и эффективность', { exact: true })).toHaveCount(0);
  await expect(page.getByTestId('geometry-trend')).toHaveCount(0);

  await page.getByTestId('progress-period').click();
  await page.getByRole('button', { name: 'Свои даты', exact: true }).click();
  await page.getByTestId('analytics-from').fill('2026-11-14');
  await page.getByTestId('analytics-to').fill('2026-11-16');
  await page.getByTestId('analytics-apply').click();
  await expect(range).toHaveText('14.11.2026 — 16.11.2026');
  await expect(next).toBeDisabled();
  await previous.click();
  await expect(range).toHaveText('11.11.2026 — 13.11.2026');
  await expect(page.locator('.progress-training-row')).toHaveCount(1);
  await page.getByRole('button', { name: 'Сбросить', exact: true }).click();
  await expect(previous).toHaveCount(0);
  await expect(page.locator('.progress-training-row')).toHaveCount(2);
  await page.getByTestId('progress-period').click();
  await page.getByRole('button', { name: 'Неделя', exact: true }).click();
  await expect(range).toHaveText('12.11.2026 — 18.11.2026');
});

test('progress compares equipment aliases within the same bow class and selects workouts', async ({ page }) => {
  const entries = ['2026-01-05', '2026-06-12', '2026-10-25', '2026-11-01'].map((date, i) => {
    let practice = applyConditions(emptyPractice(), { ...DEFAULT_CONDITIONS, equipment: {
      id: `kit-${i}`, name: `Комплект ${i}`, bow: { name: 'Баребоу', category: 'barebow' }, arrows: { name: 'Стрелы', diameterMm: null },
    } });
    const points = 7 + i;
    for (let shot = 0; shot < 3; shot++) practice = appendShot(practice, { code: String(points), points, point: { x: (10 - points) / 10 + .02, y: 0 } });
    return { id: `timeline-${i}`, startedAt: `${date}T12:00:00Z`, practice: { ...practice, savedAt: `${date}T13:00:00Z` } };
  });
  await page.addInitScript(entries => localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries })), entries);
  await page.goto('./');
  await page.getByTestId('nav-progress').click();
  const timeline = page.getByTestId('progress-trend');
  await expect(timeline).toBeVisible();
  await page.getByTestId('progress-view-compare').click();
  const average = page.getByTestId('progress-insight-average');
  await expect(average).toContainText('+2,0 балла');
  await average.getByText('База · 3 трен.').click();
  await expect(average.getByText('05.01.2026 · 7,0')).toBeVisible();
  await expect(page.getByTestId('progress-insight-rms')).toContainText('Без изменений');
  await page.getByTestId('analytics-filters').click();
  await page.getByTestId('analytics-conditions').click();
  const conditionOptions = page.getByRole('dialog', { name: 'Сопоставимые условия' });
  await expect(conditionOptions.locator('.choice-picker-options button')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(conditionOptions).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('progress-filter-sheet')).toHaveCount(0);
  const chart = page.getByTestId('progress-trend-chart');
  await expect.poll(() => chart.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await expect(chart.locator('.progress-timeline-line')).toHaveAttribute('d', /L /);
  await expect(page.getByTestId('progress-trend-value')).toContainText('10,0');
  await page.getByRole('button', { name: 'Показатель графика' }).click();
  await page.getByRole('button', { name: 'Доля десяток', exact: true }).click();
  await expect(page.getByTestId('progress-trend-value')).toContainText('100');
  await expect(page.getByTestId('progress-trend-range')).toContainText('05.01.2026');
  await page.getByRole('button', { name: 'Показатель графика' }).click();
  await page.getByRole('button', { name: 'Средний балл', exact: true }).click();
  await chart.getByRole('button').first().press('Enter');
  await expect(page.getByTestId('progress-trend-value')).toContainText('7,0');
  await timeline.screenshot({ path: '../artifacts/web-0.15.0-progress.png' });
  await page.getByTestId('analytics-filters').click();
  await page.getByTestId('analytics-period--1').click();
  await page.getByTestId('analytics-from').fill('2026-10-25');
  await page.getByTestId('analytics-to').fill('2026-11-01');
  await expect(page.getByTestId('analytics-count')).toHaveText('Завершённых занятий 2');
  await page.getByTestId('analytics-apply').click();
  const periodResult = page.getByRole('region', { name: 'Итог периода' });
  await expect(periodResult).toContainText('9,5');
  await expect(periodResult.getByRole('progressbar', { name: 'Доля от максимума' })).toBeVisible();
  await expect(periodResult.locator('.report-metrics-score')).toHaveCount(1);
  await expect(periodResult.locator('.report-metric-grid')).toContainText('Средний');
  await page.getByTestId('analytics-filters').click();
  await page.getByTestId('analytics-choose').click();
  await page.getByTestId('analytics-session-timeline-3').uncheck();
  await expect(page.getByTestId('analytics-count')).toHaveText('Завершённых занятий 1');
  await page.getByTestId('analytics-apply').click();
  await expect(page.getByRole('region', { name: 'Итог периода' })).toContainText('9,0');
  await expect(page.getByTestId('progress-insights')).toHaveCount(0);
  await page.getByTestId('analytics-filters').click();
  await page.getByRole('button', { name: 'Сбросить фильтры' }).click();
  await page.getByRole('button', { name: 'Комплект', exact: true }).click();
  await page.getByRole('button', { name: 'Комплект 3', exact: true }).click();
  await page.getByTestId('analytics-apply').click();
  await expect(page.getByRole('region', { name: 'Итог периода' })).toContainText('10,0');
  await expect(page.getByTestId('progress-insights')).toHaveCount(0);
  expect((await readDiary(page)).entries).toEqual(entries);
});

test('progress starts at the latest six workouts and scrolls back to older data', async ({ page }) => {
  const entries = Array.from({ length: 10 }, (_, index) => {
    const date = '2026-11-' + String(index + 1).padStart(2, '0');
    const practice = appendShot(applyConditions(emptyPractice(), { ...DEFAULT_CONDITIONS, distanceMeters: index % 2 ? 18 : 30 }),
      { code: '9', points: 9, point: { x: .15, y: 0 } });
    return { id: 'scroll-' + index, localDate: date, startedAt: date + 'T12:00:00Z',
      practice: { ...practice, savedAt: date + 'T13:00:00Z' } };
  });
  await page.addInitScript(entries => localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries })), entries);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('./');
  await page.getByTestId('nav-progress').click();
  const list = page.getByRole('region', { name: 'Список тренировок' });
  await expect(list.locator('.progress-training-row')).toHaveCount(10);
  expect(await list.evaluate(el => el.clientHeight)).toBeLessThanOrEqual(202);
  await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
  expect(await list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect(page.getByTestId('hit-map-hit')).toHaveCount(10);
  await expect(page.getByTestId('hit-map-rms')).toHaveCount(0);
  const chart = page.getByTestId('progress-trend-chart');
  await expect.poll(() => chart.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
  await expect(page.getByTestId('progress-trend-range')).toContainText('10.11.2026');
  await chart.evaluate(node => { node.scrollLeft = 0; });
  await expect(page.getByTestId('progress-trend-range')).toContainText('01.11.2026');
  await expect(page.getByTestId('progress-trend-value')).toContainText('06.11.2026');
  await chart.getByRole('button').first().press('Enter');
  await expect(page.getByTestId('progress-trend-value')).toContainText('01.11.2026');
  const documentSize = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
  expect(documentSize.scroll).toBeLessThanOrEqual(documentSize.width + 1);
});

test('the default graph shows every dated workout with an unspecified bow class', async ({ page }) => {
  const entries = ['2026-11-07', '2026-11-08', '2026-11-09'].map((date, index) => {
    const points = 8 + index;
    const practice = appendShot(emptyPractice(), { code: String(points), points, point: null, imported: true });
    return { id: 'private-import-id-' + index, localDate: date, startedAt: date + 'T12:00:00Z',
      practice: { ...practice, savedAt: date + 'T13:00:00Z' } };
  });
  await page.addInitScript(entries => localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries })), entries);
  await page.goto('./');
  await page.getByTestId('nav-progress').click();
  const graph = page.getByTestId('progress-trend');
  await expect(graph.getByTestId('progress-view-history')).toHaveAttribute('aria-pressed', 'true');
  await expect(graph.getByTestId('progress-trend-chart').getByRole('button')).toHaveCount(3);
  await expect(graph.locator('.progress-history-line')).toHaveAttribute('d', /L /);
  await expect(graph.getByText('Пунктир — условия различаются или не указаны')).toBeVisible();
  await expect(graph).not.toContainText('private-import-id');
  await graph.getByTestId('progress-view-compare').click();
  await expect(graph).toContainText('Для сравнения нужны тренировки с указанным классом лука');
  await expect(graph.getByTestId('progress-insights')).toHaveCount(0);
  await expect(graph.getByTestId('progress-trend-chart').getByRole('button')).toHaveCount(3);
  await page.getByTestId('analytics-filters').click();
  await page.getByTestId('analytics-conditions').click();
  const options = page.getByRole('dialog', { name: 'Сопоставимые условия' });
  await options.locator('.choice-picker-options button').nth(1).click();
  await page.getByTestId('analytics-apply').click();
  await expect(graph.getByTestId('progress-trend-chart').getByRole('button')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /Открыть тренировку / })).toHaveCount(1);
  await graph.getByTestId('progress-view-history').click();
  await expect(graph.getByTestId('progress-trend-chart').getByRole('button')).toHaveCount(1);
  await page.getByTestId('progress-period').click();
  await page.getByRole('button', { name: 'Свои даты', exact: true }).click();
  await expect(page.getByTestId('analytics-from')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('progress-filter-sheet')).toHaveCount(0);
  await expect(graph.getByTestId('progress-trend-chart').getByRole('button')).toHaveCount(1);
});
