import { expect, test } from '@playwright/test';
import { openTraining } from './journal-navigation.ts';

test('browser Back closes the active overlay, returns through settings and leaves from Home', async ({ page }) => {
  await page.goto('./?previous=1');
  await page.goto('./');
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-help').click();
  await page.getByTestId('settings-about').click();
  await page.getByTestId('settings-version').click();
  await expect(page.getByTestId('release-history')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('release-history')).toHaveCount(0);
  await expect(page.getByTestId('settings-screen')).toHaveAttribute('data-section', 'about');
  await page.goBack();
  await expect(page.getByTestId('settings-screen')).toHaveAttribute('data-section', 'help');
  await page.goBack();
  await expect(page.getByTestId('settings-screen')).toHaveAttribute('data-section', 'root');
  await page.goBack();
  await expect(page.getByTestId('home-screen')).toBeVisible();
  await page.getByTestId('nav-history').click();
  await page.goBack();
  await expect(page.getByTestId('home-screen')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\?previous=1$/);
});

test('Android Back handler protects edits and gives control to the system at Home', async ({ page }) => {
  await page.goto('./');
  const back = () => page.evaluate(() => (window as Window & { fableShotBack: () => boolean }).fableShotBack());
  await openTraining(page);
  await page.getByTestId('target').click();
  expect(await back()).toBe(true);
  await expect(page.getByRole('dialog', { name: 'Завершить тренировку?' })).toBeVisible();
  expect(await back()).toBe(true);
  await expect(page.getByRole('dialog', { name: 'Завершить тренировку?' })).not.toBeVisible();
  await expect(page.getByTestId('series-score')).toHaveText('10/10');
  await back();
  await page.getByTestId('training-confirm').click();
  await page.locator('[data-testid^="report-end-"]').first().click();
  await page.getByTestId('shot-1').click();
  const target = page.getByTestId('target');
  const box = (await target.boundingBox())!;
  await target.click({ position: { x: box.width / 2 + Math.min(box.width, box.height) * .2, y: box.height / 2 } });
  await back();
  const discard = page.getByRole('dialog', { name: 'Отменить правки?' });
  await expect(discard).toBeVisible();
  await back();
  await expect(discard).not.toBeVisible();
  await back();
  await page.getByTestId('training-confirm').click();
  await back();
  await expect(page.getByTestId('journal-report')).toBeVisible();
  await back();
  await expect(page.getByTestId('home-screen')).toBeVisible();
  expect(await back()).toBe(false);
});

test('a bottom sheet follows the drag, returns after a short gesture and dismisses after a long one', async ({ page }) => {
  await page.goto('./');
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-help').click();
  await page.getByTestId('settings-about').click();
  const version = page.getByTestId('settings-version');
  const sheet = page.getByTestId('release-history');
  await version.click();
  await expect(sheet).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
  const handle = await sheet.locator('.sheet-handle').boundingBox();
  if (!handle) throw new Error('The bottom sheet handle is not visible.');
  const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 32);
  await expect(sheet).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 32)');
  await page.mouse.up();
  await expect(sheet).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 90);
  await page.mouse.up();
  await expect(sheet).toHaveCount(0);
  await expect(version).toBeVisible();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await version.click();
  await expect(sheet).toHaveCSS('transition-duration', '0s');
  await page.mouse.click(15, 15);
  await expect(sheet).toHaveCount(0);
});

test('pulling from a series card moves and dismisses the sheet without selecting it', async ({ page, context }) => {
  await page.goto('./');
  await openTraining(page);
  await page.getByTestId('target').click();
  await page.getByTestId('training-series-open').click();
  const sheet = page.getByTestId('stage-picker');
  await expect(sheet).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
  const series = sheet.locator('.stage-picker__series-select').first();
  const box = await series.boundingBox();
  if (!box) throw new Error('Series card was not visible.');
  const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + 8);
  const touch = await context.newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + 36 }] });
  await expect(sheet).toHaveAttribute('data-sheet-dragging', '');
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + 72 }] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('series-score')).toHaveText('10/10');
});
