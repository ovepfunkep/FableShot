import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { readStoredJournal } from './stored-journal.ts';

const button = (parent: Locator, name: string) => parent.getByRole('button', { name, exact: true });

async function openArena(page: Page) {
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-filters').click();
  await button(page.getByTestId('history-filter-sheet'), 'Турниры').click();
  const tournaments = page.getByTestId('tournaments-screen');
  await expect(button(tournaments, 'Добавить турнир')).toBeVisible();
  await button(tournaments, 'Провести турнир').click();
  return page.getByTestId('arena-screen');
}

async function register(arena: Locator, names: string[]) {
  for (const name of names) {
    await arena.getByLabel('Имя участника').fill(name);
    await button(arena, 'Добавить участника').click();
    await expect(arena.getByLabel('Имя участника')).toHaveValue('');
  }
}

async function shoot(editor: Locator, codes: string[]) {
  for (const code of codes) await button(editor, code).click();
}

test('mobile organizer resolves a qualification tie and resumes a real match without writing to the diary', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const arena = await openArena(page);
  const before = (await readStoredJournal(page)).diary;
  await button(arena, 'Новый турнир').click();
  await arena.getByLabel('Название турнира').fill('Кубок клуба');
  await button(arena, 'Убрать раунд 2').click();
  await arena.getByLabel('Серий', { exact: true }).fill('1');
  await arena.getByLabel('Стрел в серии').fill('2');
  await button(arena, 'Создать турнир').click();
  await register(arena, ['Анна', 'Вера', 'Иван']);
  await button(arena, 'Начать квалификацию').click();
  const card = page.getByTestId('arena-card');
  for (const name of ['Анна', 'Вера', 'Иван']) {
    await arena.getByRole('button', { name: new RegExp(name) }).click();
    await expect(button(card, 'X')).toHaveCount(0);
    await shoot(card, [name === 'Иван' ? 'M' : '10']);
    await expect(button(card, 'Подтвердить карточку')).toHaveCount(0);
    await shoot(card, ['9']);
    await button(card, 'Сохранить серию').click();
    await button(card, 'Подтвердить карточку').click();
    await expect(card).toHaveCount(0);
  }
  await expect(button(arena, 'Построить сетку')).toBeDisabled();
  await button(arena, 'Выше №2 · Вера').click();
  await arena.getByLabel('Основание посева').fill('Контрольная стрела');
  await button(arena, 'Построить сетку').click();
  await expect(arena.getByTestId('arena-R4-1')).toContainText('BYE');
  await expect(arena.getByTestId('arena-R4-1')).toContainText('Вера');
  await button(arena, 'Начать дуэли').click();
  await expect(arena.getByTestId('arena-R2-1')).toBeDisabled();
  await arena.getByTestId('arena-R4-2').click();
  const editor = page.getByTestId('arena-match-editor');
  const end = ['10', '9', '9', '8', '8', '8'];
  await shoot(editor, end);
  await button(editor, 'Сохранить ход матча').click();
  await expect(button(editor, 'К сетке')).toBeEnabled();
  await openArena(page);
  await arena.getByRole('button', { name: /Кубок клуба/ }).click();
  await arena.getByTestId('arena-R4-2').click();
  await expect(editor).toContainText('Сеты 2 · 28 очк.');
  await shoot(editor, [...end, ...end]);
  await editor.getByRole('button', { name: /Подтвердить победу.*Анна/ }).click();
  await arena.getByTestId('arena-R2-1').click();
  await shoot(editor, [...end, ...end, ...end]);
  await editor.getByRole('button', { name: /Подтвердить победу.*Вера/ }).click();
  await button(arena, 'Завершить турнир').click();
  await button(arena, 'Подтвердить итоги').click();
  await expect(arena.getByTestId('arena-places')).toContainText(/Вера.*Анна.*Иван/);
  expect(await arena.locator('.arena-bracket').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await button(arena, 'Назад').click();
  await button(arena, 'Назад').click();
  await expect(page.getByTestId('tournaments-screen')).toBeVisible();
  expect((await readStoredJournal(page)).diary).toEqual(before);
});

test('damaged local event stays isolated when a new one is created', async ({ page }) => {
  const arena = await openArena(page);
  const key = 'app.fableshot.arena.v1.damaged';
  await page.evaluate(key => localStorage.setItem(key, '{bad'), key);
  await button(arena, 'Обновить список').click();
  await expect(arena.getByRole('alert')).toContainText('damaged');
  await button(arena, 'Новый турнир').click();
  await arena.getByLabel('Название турнира').fill('Другой турнир');
  await button(arena, 'Создать турнир').click();
  await expect(arena.getByLabel('Имя участника')).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe('{bad');
});
