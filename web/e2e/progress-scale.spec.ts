import { expect, test } from '@playwright/test';
import { appendShot, emptyPractice } from '../src/practice.ts';

test('timeline rescales from visible results and selected period without clipping marks', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-18T12:00:00Z'));
  const entries = Array.from({ length: 10 }, (_, index) => {
    const date = '2026-11-' + String(index + 1).padStart(2, '0');
    const points = index === 0 ? 0 : 8 + index % 2;
    const practice = appendShot(emptyPractice(), { code: points ? String(points) : 'M', points, point: null, imported: true });
    return { id: 'scale-' + index, localDate: date, startedAt: date + 'T12:00:00Z',
      practice: { ...practice, savedAt: date + 'T13:00:00Z' } };
  });
  await page.addInitScript(entries => localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries })), entries);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('./');
  await page.getByTestId('nav-progress').click();
  const chart = page.getByTestId('progress-trend-chart');
  const lower = () => chart.getAttribute('data-scale-lower').then(Number);
  const upper = () => chart.getAttribute('data-scale-upper').then(Number);
  const marksInside = () => chart.getByTestId('progress-result-point').evaluateAll(nodes => nodes.every(node => {
    const y = Number(node.getAttribute('cy'));
    return y >= 20 - .001 && y <= 148 + .001;
  }));
  await expect.poll(lower).toBeGreaterThan(6);
  await expect.poll(upper).toBeLessThanOrEqual(10);
  expect(await marksInside()).toBe(true);
  await chart.evaluate(node => { node.scrollLeft = 0; });
  await expect.poll(lower).toBe(0);
  expect(await marksInside()).toBe(true);
  await chart.evaluate(node => { node.scrollLeft = node.scrollWidth; });
  await expect.poll(lower).toBeGreaterThan(6);
  await page.getByTestId('analytics-filters').click();
  await page.getByTestId('analytics-period--1').click();
  await page.getByTestId('analytics-from').fill('2026-11-07');
  await page.getByTestId('analytics-to').fill('2026-11-10');
  await page.getByTestId('analytics-apply').click();
  await expect.poll(lower).toBeGreaterThan(6);
  await expect.poll(() => chart.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await expect(chart.getByTestId('progress-result-point')).toHaveCount(4);
  expect(await marksInside()).toBe(true);
});
