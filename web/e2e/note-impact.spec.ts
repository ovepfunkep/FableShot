import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { DEFAULT_CONDITIONS } from '../src/conditions.ts';
import type { DiaryNote } from '../src/diary-notes.ts';
import type { DiaryEntry } from '../src/persistence.ts';
import { DEFAULT_PREFERENCES } from '../src/preferences.ts';
import { advanceSeries, appendShot, applyConditions, completePractice, emptyPractice } from '../src/practice.ts';

const setup = { ...DEFAULT_CONDITIONS, equipment: {
  id: 'kit', name: 'Основной', bow: { name: 'Лук', category: 'recurve' as const }, arrows: { name: 'Стрелы', diameterMm: 6 },
} };
type End = { scores: number[]; coordinates?: number[]; distance?: number };
function training(id: string, localDate: string, ends: End[], notes: DiaryNote[] = []): DiaryEntry {
  let practice = emptyPractice();
  for (const [index, end] of ends.entries()) {
    if (index > 0) practice = advanceSeries(practice);
    practice = applyConditions(practice, { ...setup, distanceMeters: end.distance ?? 18 });
    end.scores.forEach((points, shot) => {
      const x = end.coordinates?.[shot];
      practice = appendShot(practice, { code: points ? String(points) : 'M', points, point: x === undefined ? null : { x, y: 0 },
        ...(x === undefined && points > 0 ? { imported: true as const } : {}) });
    });
  }
  return { id, title: id, localDate, startedAt: `${localDate}T09:00:00Z`, practice: completePractice(practice, `${localDate}T10:00:00Z`), notes };
}
const note = (id: string, body: string, extra?: Partial<DiaryNote>): DiaryNote => ({
  id, body, localDate: '2026-11-11', important: true, place: '', feeling: '', conditions: '', tags: [],
  createdAtMs: 1, updatedAtMs: 1, ...extra,
});
async function openProgress(page: Page, entries: DiaryEntry[], disabledStatistics?: typeof DEFAULT_PREFERENCES.disabledStatistics) {
  await page.clock.setFixedTime(new Date(2026, 10, 20, 12));
  await page.addInitScript(({ entries, preferences }) => {
    localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries }));
    localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences }));
  }, { entries, preferences: { ...DEFAULT_PREFERENCES, disabledStatistics, averageHundredths: false } });
  await page.goto('./');
  await page.getByTestId('nav-progress').click();
  return page.getByTestId('note-impact');
}
async function selectNote(page: Page, name: string | RegExp) {
  await page.getByTestId('note-impact-event').click();
  await page.getByRole('dialog', { name: 'Важная заметка для сравнения' }).getByRole('button', { name }).click();
}

for (const width of [320, 360, 390]) {
  test(`note comparison stays within ${width}px and uses measured results`, async ({ page }) => {
    await page.setViewportSize({ width, height: 660 });
    const long = 'Оченьдлинноеслово'.repeat(48);
    const card = await openProgress(page, [
      training('Промах', '2026-11-09', [{ scores: [0] }]),
      training('До', '2026-11-10', [{ scores: [9, 9, 9], coordinates: [.14, .16, .18] }]),
      training('Замечание', '2026-11-11', [{ scores: [1] }, { scores: [1], distance: 30 }],
        [note('training', `${long}\nПолный текст замечания`), note('deleted', 'Удалённая заметка', { deletedAtMs: 2 })]),
      training('После', '2026-11-12', [{ scores: [10, 10, 8] }]),
      training('Граница', '2026-11-13', [{ scores: [1] }], [note('next', 'Следующее замечание')]),
    ]);
    await page.addStyleTag({ content: 'html { font-size: 24px !important; }' });
    await expect(page.getByTestId('progress-trend').locator('xpath=following-sibling::*[1]')).toHaveAttribute('data-testid', 'note-impact');
    await expect(page.getByTestId('note-impact-event')).toHaveText(/Выбрать заметку/);
    await expect(card.getByTestId('note-impact-average')).toHaveCount(0);
    await page.getByTestId('note-impact-event').click();
    const choices = page.getByRole('dialog', { name: 'Важная заметка для сравнения' });
    await expect(choices.getByRole('button', { name: /Удалённая заметка/ })).toHaveCount(0);
    await choices.getByRole('button', { name: /Оченьдлинноеслово/ }).click();
    await expect(card.getByRole('status')).toHaveText('Выбери сопоставимые условия.');
    await page.getByTestId('note-impact-conditions').click();
    await page.getByRole('dialog', { name: 'Условия сравнения замечания' }).getByRole('button', { name: /^18 м/ }).click();
    await card.getByRole('checkbox', { name: 'До следующего важного замечания' }).check();
    await expect(card.getByTestId('note-impact-average').locator('td')).toHaveText(['6,8', '9,3', /Улучшение/]);
    await expect(card.getByTestId('note-impact-goldShare').locator('td')).toHaveText(['75,0%', '66,7%', /п\.п\..*Ухудшение/]);
    await expect(card.getByTestId('note-impact-rms').locator('td').nth(1)).toHaveText('—');
    await expect(card.getByTestId('note-impact-shift').locator('td').nth(1)).toHaveText('—');
    await expect(card.locator('.note-impact-sizes')).toContainText('Стрелы: 4');
    await expect(card.locator('.note-impact-sizes')).toContainText('Стрелы: 3');
    await expect(card.getByRole('img', { name: /Шкала от 0,0 до 10,0/ }).locator('circle')).toHaveCount(3);
    const preview = card.locator('summary').filter({ hasText: /Оченьдлинноеслово/ });
    await expect(preview.locator('span')).toHaveCSS('-webkit-line-clamp', '2');
    await expect(card.getByText('Полный текст замечания', { exact: false })).toBeHidden();
    await preview.press('Enter');
    await expect(card.getByText('Полный текст замечания', { exact: false })).toBeVisible();
    expect(await card.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    expect(await page.locator('.journal-content').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  });
}

test('series notes keep their original binding and respect uncertain training chronology and visibility', async ({ page }) => {
  const selected = training('Серии', '2026-11-11', [{ scores: [7] }, { scores: [1] }, { scores: [10] }]);
  selected.notes = [
    note('series', 'Замечание серии', { seriesId: selected.practice.rounds[0].series[1].id }),
    note('missing', 'К удалённой серии', { seriesId: 99 }),
    note('training', 'Замечание тренировки'),
  ];
  const later = training('Другая тренировка', '2026-11-11', [{ scores: [9] }]);
  later.startedAt = '2026-11-11';
  const card = await openProgress(page, [selected, later], ['grouping', 'offset', 'volume', 'zone_trend']);
  await selectNote(page, /К удалённой серии/);
  await expect(card.getByRole('status')).toHaveText('Связанная серия удалена. Сравнение недоступно.');
  await selectNote(page, /Замечание серии/);
  await expect(card.getByRole('status')).toContainText('Порядок в этом окне неясен');
  await expect(card.getByRole('img')).toHaveCount(0);
  await page.getByTestId('progress-scope').click();
  await page.getByRole('dialog', { name: 'Выборка тренировок' }).getByRole('button', { name: /· Серии/ }).click();
  await expect(card.getByTestId('note-impact-average').locator('td')).toHaveText(['7,0', '10,0', /Улучшение/]);
  await expect(card.getByRole('img', { name: /Шкала от 6,0 до 10,0/ }).locator('circle')).toHaveCount(2);
  await expect(card.getByTestId('note-impact-rms')).toHaveCount(0);
  await expect(card.getByTestId('note-impact-goldShare')).toHaveCount(0);
  await expect(card.locator('.note-impact-sizes')).not.toContainText('Стрелы');
  await card.getByRole('checkbox', { name: 'До следующего важного замечания' }).check();
  await expect(card.getByRole('status')).toContainText('момент заметки к тренировке внутри серий неизвестен');
});
