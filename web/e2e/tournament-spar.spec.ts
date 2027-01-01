import { test, expect } from '@playwright/test';
import { readStoredJournal } from './stored-journal.ts';
import { emptyPractice, advanceSeries, appendShot, completePractice } from '../src/practice.ts';
import { emptyTournamentStart } from '../src/tournaments.ts';

for (const width of [320, 390])
  test('free duel is created on confirmation and resumes with the chosen scoring ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 690 : 844 });
    await page.emulateMedia({ colorScheme: width === 320 ? 'dark' : 'light' });
    await page.goto('./');
    await page.getByTestId('nav-history').click();
    await page.getByTestId('history-screen').getByRole('button', { name: 'Турниры', exact: true }).click();
    const free = page.getByRole('button', { name: 'Свободная дуэль', exact: true });
    await page.screenshot({ path: info.outputPath('home.png') });
    await free.click();
    const form = page.getByTestId('cup-spar');
    await form.getByLabel('Имя соперника').fill('Лев');
    await page.keyboard.press('Escape');
    await expect(form).toHaveCount(0);
    expect((await readStoredJournal(page)).diary?.entries.length ?? 0).toBe(0);
    await free.click();
    await form.getByLabel('Имя соперника').fill('Лев');
    await form.getByRole('button', { name: 'Сумма' }).click();
    await page.screenshot({ path: info.outputPath('spar.png') });
    await form.getByRole('button', { name: 'Начать спарринг' }).click();
    await expect(page.getByTestId('opponent-entry')).toContainText('Лев');
    const diary = (await readStoredJournal(page)).diary!;
    expect(diary.entries).toHaveLength(1);
    expect(diary.entries[0].practice.sparrings).toMatchObject([
      { active: true, competitive: false, opponent: 'Лев', duel: { format: 'total' } },
    ]);
    await page.reload();
    await page.getByTestId('home-start-training').click();
    await expect(page.getByTestId('opponent-entry')).toContainText('Лев');
  });

test('one-handed stage selection and qualification chart preserve the series', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 710 });
  let practice = emptyPractice();
  for (let i = 0; i < 6; i++) {
    if (i) practice = advanceSeries(practice);
    for (let n = 0; n < 3; n++) practice = appendShot(practice, { code: '9', points: 9, point: { x: 0.16, y: 0 } });
  }
  const entry = {
    id: 'match',
    title: 'Тренировка',
    startedAt: '2026-02-01T10:00:00Z',
    practice: completePractice(practice, '2026-02-01T11:00:00Z'),
  };
  const event = {
    id: 'club',
    title: 'Клубный кубок',
    venue: 'Манеж',
    protocol: '',
    note: '',
    from: '2026-02-01',
    to: null,
    starts: [{ ...emptyTournamentStart(), sessionIds: [entry.id] }],
  };
  await page.addInitScript(
    (raw) => localStorage.setItem('app.fableshot.practice-diary.v1', raw),
    JSON.stringify({ version: 1, entries: [entry], tournaments: [event] }),
  );
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-screen').getByRole('button', { name: 'Турниры', exact: true }).click();
  const card = page.getByTestId('tournament-card');
  await card.getByRole('button', { name: /Редактировать/ }).click();
  const form = page.getByTestId('tournament-editor');
  await form.getByText('Этапы и дуэли').click();
  await form.getByRole('button', { name: '+ Квалификация' }).click();
  const range = form.locator('.cup-range').first();
  await range.getByRole('button', { name: /Серия 1,/ }).click();
  await range.getByRole('button', { name: /Серия 4,/ }).click();
  await expect(range.locator('button[aria-pressed=true]')).toHaveCount(4);
  await form.getByRole('button', { name: '+ Дуэль' }).click();
  const second = form.locator('.cup-range').last();
  await expect(second.getByRole('button', { name: /Серия 4,/ })).toBeDisabled();
  await second.getByRole('button', { name: /Серия 5,/ }).click();
  await second.getByRole('button', { name: /Серия 6,/ }).click();
  await second.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('range.png') });
  await form.getByText('Проверить разметку').click();
  await expect(form.locator('.cup-preview')).toContainText('108');
  await form.getByRole('button', { name: 'Сохранить турнир' }).click();
  await card.getByText('Квалификация', { exact: true }).click();
  const plot = card.getByRole('slider', { name: 'Очки по сериям' });
  await plot.press('End');
  await expect(plot).toHaveAttribute('aria-valuenow', '4');
  await page.screenshot({ path: info.outputPath('qualification.png') });
  expect((await readStoredJournal(page)).diary?.entries[0].practice.rounds).toEqual(entry.practice.rounds);
});
