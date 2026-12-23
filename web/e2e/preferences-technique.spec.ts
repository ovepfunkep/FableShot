import { openTraining } from './journal-navigation.ts';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

async function openSettings(page: Page) {
  await page.getByRole('button', { name: 'Условия тренировки', exact: true }).click();
  await expect(page.getByTestId('conditions-technique')).toBeHidden();
  await page.getByTestId('conditions-advanced').click();
  await expect(page.getByTestId('conditions-technique')).toBeVisible();
}
async function closeSettings(page: Page) {
  await page.getByTestId('start-training').click();
}
async function hit(page: Page) {
  const box = await page.getByTestId('target').boundingBox();
  if (!box) throw new Error('Target unavailable');
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

test('hiding results removes scores and labels but preserves shots, editing and the report', async ({ page }) => {
  await page.goto('./');
  await openTraining(page);
  await hit(page);
  await openSettings(page);
  await page.getByTestId('setting-hide-scores').click();
  await closeSettings(page);
  await expect(page.getByTestId('series-score')).toHaveCount(0);
  await expect(page.locator('.tile-average')).toHaveCount(0);
  await expect(page.getByTestId('shot-1')).toHaveAccessibleName('Стрела 1: отмечена');
  await page.getByTestId('shot-1').click();
  await page.getByRole('button', { name: 'Отметить промах' }).click();
  await page.getByTestId('next-end').click();
  await page.getByRole('button', { name: 'Статистика', exact: true }).click();
  await expect(page.getByTestId('report-round-total-1')).toHaveText('Раунд 1 · 0/10 · 0,0');
  await page.reload();
  await openTraining(page);
  await expect(page.getByTestId('training-screen')).toBeVisible();
  await expect(page.getByTestId('series-score')).toHaveCount(0);
});

test('average precision and disabled animation apply to training, selectors and report after reload', async ({ page }) => {
  await page.goto('./');
  const back = page.getByRole('button', { name: 'Назад', exact: true });
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-statistics').click();
  await page.getByTestId('setting-average-hundredths').click();
  await expect(page.getByTestId('setting-average-hundredths')).toBeChecked();
  await back.click();
  await page.getByTestId('settings-motion').click();
  await page.getByTestId('setting-animations').click();
  await expect(page.getByTestId('setting-animations')).not.toBeChecked();
  await back.click();
  await back.click();
  await openTraining(page);
  await hit(page);
  await expect(page.locator('.tile-average').first()).toHaveText('Ср. 10,00');
  await hit(page);
  const score = page.getByTestId('series-score');
  await expect(score).toHaveText('20/20');
  expect(await score.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0);
  await page.reload();
  await openTraining(page);
  await page.getByTestId('training-series-open').click();
  await expect(page.getByTestId('training-series-result-1').locator('.report-series-score')).toHaveText('20/20');
  await expect(page.getByTestId('training-series-result-1').locator('.report-series-average')).toHaveText('10,00');
  await page.getByTestId('training-select-series-1').click();
  await page.getByRole('button', { name: 'Статистика', exact: true }).click();
  await expect(page.getByTestId('report-round-total-1')).toHaveText('Раунд 1 · 20/20 · 10,00');
});

test('screen lock follows training visibility and the keep-awake preference', async ({ page }) => {
  await page.addInitScript(() => {
    const counters = { requested: 0, released: 0 };
    Object.assign(window, { screenLocks: counters });
    Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => {
      counters.requested++;
      return { release: async () => { counters.released++; }, addEventListener() {} };
    } } });
  });
  await page.goto('./');
  await openTraining(page);
  await expect.poll(() => page.evaluate(() => (window as any).screenLocks.requested)).toBeGreaterThan(0);
  await hit(page);
  await page.getByRole('button', { name: 'Завершить тренировку', exact: true }).click();
  await page.getByRole('button', { name: 'На главную', exact: true }).click();
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-behavior').click();
  await page.getByTestId('setting-keep-awake').click();
  await expect(page.getByTestId('setting-keep-awake')).not.toBeChecked();
  const requested = await page.evaluate(() => (window as any).screenLocks.requested);
  const back = page.getByRole('button', { name: 'Назад', exact: true });
  await back.click();
  await back.click();
  await openTraining(page);
  await expect(page.getByTestId('training-screen')).toBeVisible();
  expect(await page.evaluate(() => (window as any).screenLocks.requested)).toBe(requested);
  expect(await page.evaluate(() => (window as any).screenLocks.released)).toBeGreaterThan(0);
});

test('memo drafts, numbered subpoints and immutable training snapshot survive reopening', async ({ page, context }) => {
  await page.goto('./');
  await openTraining(page);
  await hit(page);
  await page.getByTestId('training-technique-open').click();
  await page.getByTestId('technique-create').click();
  await page.getByTestId('technique-title').fill('Спокойный выстрел');
  await page.getByRole('button', { name: 'Добавить подпункт в 1', exact: true }).click();
  await page.getByRole('textbox', { name: 'Пункт 1.1', exact: true }).fill('Плечи расслаблены');
  await page.getByRole('button', { name: 'Добавить подпункт в 1.1', exact: true }).click();
  const first = page.getByRole('textbox', { name: 'Подпункт 1.1.1', exact: true });
  await expect(first).toBeFocused();
  await first.fill('Проверить стойку\nВыдохнуть');
  await expect(page.getByRole('textbox', { name: 'Подпункт 1.1.2', exact: true })).toBeFocused();
  await page.getByTestId('technique-back').click();
  await page.locator('[data-testid^="technique-draft-"]').click();
  await expect(page.getByTestId('technique-title')).toHaveValue('Спокойный выстрел');
  await page.getByTestId('technique-publish').click();
  await expect(page.getByTestId('technique-reader')).toContainText('1.1.1 Проверить стойку');
  await page.getByTestId('technique-select-focus').click();
  await page.getByRole('checkbox', { name: '1.1 Плечи расслаблены', exact: true }).check();
  await page.getByTestId('technique-focus-confirm').click();
  await expect(page.getByTestId('technique-target-focus')).toContainText('Плечи расслаблены');
  await expect(page.getByTestId('technique-target-focus')).not.toContainText('Проверить стойку');
  await page.getByTestId('technique-target-focus').click();
  await page.getByTestId('technique-focus-confirm').click({ timeout: 5000 });
  await page.getByRole('button', { name: 'Условия тренировки', exact: true }).click();
  await page.getByTestId('conditions-advanced').click();
  const showFocus = page.getByRole('switch', { name: 'Отображать фокус тренировки' });
  await expect(showFocus).toBeChecked();
  await showFocus.click();
  await expect(showFocus).not.toBeChecked();
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await expect(page.getByTestId('technique-target-focus')).toContainText('Плечи расслаблены');
  const focusPanel = page.getByTestId('technique-target-focus');
  const box = (await focusPanel.boundingBox())!;
  const client = await context.newCDPSession(page);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width/2, y: box.y + box.height/2 }] });
  await expect(focusPanel).toHaveAttribute('data-focus-press', 'holding');
  await expect.poll(async () => (await focusPanel.boundingBox())?.height ?? 0).toBeLessThan(box.height - 2);
  await expect(focusPanel).toHaveCount(0);
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.getByTestId('training-quick-note')).toBeVisible();
  await expect(page.getByTestId('series-score')).toHaveText('10/10');
  await expect(page.getByTestId('technique-window')).toHaveCount(0);
  await page.reload();
  await openTraining(page);
  await expect(page.getByTestId('technique-target-focus')).toHaveCount(0);
  await page.getByRole('button', { name: 'Условия тренировки', exact: true }).click();
  await page.getByTestId('conditions-advanced').click();
  await expect(showFocus).not.toBeChecked();
  await showFocus.click();
  await expect(showFocus).toBeChecked();
  await closeSettings(page);
  await expect(page.getByTestId('technique-target-focus')).toContainText('Плечи расслаблены');
  await expect(page.getByTestId('series-score')).toHaveText('10/10');
  await page.getByRole('button', { name: 'Статистика', exact: true }).click();
  await expect(page.getByTestId('report-technique-focus')).toContainText('Плечи расслаблены');
  await page.reload();
  await openTraining(page);
  await page.getByRole('button', { name: 'Статистика', exact: true }).click();
  await page.getByTestId('report-technique-focus').click();
  await expect(page.getByTestId('technique-reader')).toContainText('Спокойный выстрел');
  await expect(page.getByTestId('technique-reader')).toContainText('1.1.2 Выдохнуть');
  await page.getByTestId('technique-back').click();
  await expect(page.getByTestId('technique-window')).toHaveCount(0);
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByRole('button', { name: 'Завершить тренировку', exact: true }).click();
  await page.getByTestId('training-confirm').click();
  await page.getByTestId('report-technique').click();
  await page.locator('.reflection-memo').click();
  await expect(page.getByTestId('technique-reader')).toContainText('Спокойный выстрел');
  await expect(page.getByTestId('technique-apply')).toHaveCount(0);
});

test('legacy memo lines remain editable, reorderable and repeatable', async ({ page }) => {
  await page.goto('./');
  await openTraining(page);
  await page.getByTestId('training-technique-open').click();
  await page.getByText('Импорт', { exact: true }).click();
  await page.getByRole('button', { name: 'Вставить текст', exact: true }).click();
  await page.getByTestId('technique-paste-text').fill(JSON.stringify({ schema: 1, title: 'Разминка', context: '', description: '',
    phases: [{ id: 'phase-1', title: 'Подготовка', steps: [{ id: 'step-1', short: 'Проверка', detail: 'Стойка\r\nДыхание',
      children: '\nСтойка', visible: true, question: 'Проверить с тренером' }] }], discussed: null, change: '' }));
  await page.getByTestId('technique-paste-apply').click();
  const field = (index: number) => page.getByRole('textbox', { name: `Подпункт 1.1.${index}`, exact: true });
  await expect(field(3)).toHaveValue('Стойка');
  await expect(field(2)).toHaveValue('Дыхание');
  await page.getByRole('button', { name: 'Порядок подпункт 1.1.2', exact: true }).click();
  await page.getByRole('button', { name: '↑ Выше', exact: true }).click();
  await expect(field(1)).toHaveValue('Дыхание');
  await page.getByRole('button', { name: 'Порядок подпункт 1.1.2', exact: true }).click();
  await page.getByRole('button', { name: 'Удалить пункт', exact: true }).click();
  await page.getByRole('button', { name: 'Удалить', exact: true }).click();
  await expect(field(3)).toHaveCount(0);
  await page.getByRole('button', { name: 'Отменить действие', exact: true }).click();
  await expect(field(3)).toHaveValue('Стойка');
  await page.getByTestId('technique-publish').click();
  const reader = page.getByTestId('technique-reader');
  await expect(reader).toContainText('1.1.1 Дыхание');
  await expect(reader).toContainText('1.1.2 Стойка');
  await expect(reader).toContainText('1.1.3 Стойка');
  await expect(reader).toContainText('Проверить с тренером');
});

test('dragging diagonally between subpoints keeps the destination level', async ({ page }) => {
  await page.goto('./');
  await openTraining(page);
  await page.getByTestId('training-technique-open').click();
  await page.getByText('Импорт', { exact: true }).click();
  await page.getByRole('button', { name: 'Вставить текст', exact: true }).click();
  const step = (id: string, short: string, children = '') => ({ id, short, detail: '', children, visible: true, question: '' });
  await page.getByTestId('technique-paste-text').fill(JSON.stringify({ schema: 1, title: 'Памятка', context: '', description: '',
    phases: [
      { id: 'moved', title: 'Подготовка', steps: [step('moved-child', 'Стойка')] },
      { id: 'target', title: 'Выполнение', steps: [step('first', 'Хват'), step('middle', 'Дыхание', 'Выдох'), step('last', 'Выпуск')] },
    ], discussed: null, change: '' }));
  await page.getByTestId('technique-paste-apply').click();
  await page.getByTestId('technique-tree').scrollIntoViewIfNeeded();

  const target = page.locator('[data-tree-node="middle"]');
  const preview = page.getByTestId('technique-drag-preview');
  const subpointGrip = (await page.getByRole('button', { name: 'Порядок пункт 2.1', exact: true }).boundingBox())!;
  const subpointTarget = (await target.boundingBox())!;
  const gripX = subpointGrip.x + subpointGrip.width / 2;
  await page.mouse.move(gripX, subpointGrip.y + subpointGrip.height / 2);
  await page.mouse.down();
  await page.mouse.move(gripX - 80, subpointTarget.y + subpointTarget.height + 2);
  await expect(preview.getByText('После 2.2', { exact: true })).toBeVisible();
  await expect(page.locator('[data-drop-edge="after"]').getByRole('textbox')).toHaveValue('Выдох');
  await page.mouse.up();
  await expect(page.getByTestId('technique-node-2-2')).toHaveValue('Хват');
  await expect(page.getByTestId('technique-node-2-1-1')).toHaveValue('Выдох');
  await page.getByRole('button', { name: 'Отменить действие', exact: true }).click();
  await expect(page.getByTestId('technique-node-2-1')).toHaveValue('Хват');

  const handle = (await page.getByRole('button', { name: 'Порядок фаза 1', exact: true }).boundingBox())!;
  const box = (await target.boundingBox())!;
  const x = handle.x + handle.width / 2;
  await page.mouse.move(x, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, box.y + box.height * .85);
  await expect(preview).toContainText('После 2.2');
  await expect(page.locator('[data-drop-edge="after"]').getByRole('textbox')).toHaveValue('Выдох');
  await page.mouse.move(x - 80, box.y + box.height * .5);
  await expect(preview).toContainText('Вложить в 2.2');
  await expect(target).toHaveAttribute('data-nest-target', 'true');
  await page.mouse.move(x, box.y + box.height * .15);
  await expect(preview).toContainText('Перед 2.2');
  await expect(target).toHaveAttribute('data-drop-edge', 'before');
  await page.mouse.move(x - 80, box.y + box.height * .85);
  await expect(preview.getByText('После 2.2', { exact: true })).toBeVisible();
  await page.mouse.up();
  await expect(page.getByTestId('technique-node-1-3')).toHaveValue('Подготовка');
  await expect(page.getByTestId('technique-node-1-3-1')).toHaveValue('Стойка');
  await expect(page.getByTestId('technique-node-1-4')).toHaveValue('Выпуск');
});

test('touch dragging previews the actual branch destination and commits only on drop', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Touch input uses the Chromium DevTools protocol');
  await page.goto('./');
  await openTraining(page);
  await page.getByTestId('training-technique-open').click();
  await page.getByText('Импорт', { exact: true }).click();
  await page.getByRole('button', { name: 'Вставить текст', exact: true }).click();
  await page.getByTestId('technique-paste-text').fill(JSON.stringify({ schema: 1, title: 'Памятка', context: '', description: '',
    phases: [{ id: 'phase', title: 'Подготовка', steps: [
      { id: 'grip', short: 'Хват', detail: '', children: 'Проверить пальцы', visible: true, question: '' },
      { id: 'breath', short: 'Дыхание', detail: '', children: 'Спокойный выдох', visible: true, question: '' },
    ] }], discussed: null, change: '' }));
  await page.getByTestId('technique-paste-apply').click();
  await page.getByTestId('technique-tree').scrollIntoViewIfNeeded();

  const cdp = await context.newCDPSession(page);
  const preview = page.getByTestId('technique-drag-preview');
  const row = (id: string) => page.locator(`[data-tree-node="${id}"]`);
  const field = (number: string) => page.getByTestId(`technique-node-${number}`);
  const rowOfField = (number: string) => page.locator('[data-tree-node]').filter({ has: field(number) });
  const drag = async (label: string, targetRow: Locator, vertical: number, horizontal = 0) => {
    const handle = await page.getByRole('button', { name: label, exact: true }).boundingBox();
    const target = await targetRow.boundingBox();
    expect(handle).not.toBeNull();
    expect(target).not.toBeNull();
    const x = handle!.x + handle!.width / 2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: handle!.y + 22 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + horizontal, y: target!.y + target!.height * vertical }] });
  };

  await drag('Порядок пункт 1.1', row('breath'), .85, 26);
  await expect(preview).toContainText('Хват');
  await expect(preview).toContainText('+1');
  await expect(preview).toContainText('После 1.2');
  await expect(page.locator('[data-drop-edge="after"]').getByRole('textbox')).toHaveValue('Спокойный выдох');
  await expect(field('1-1')).toHaveValue('Хват');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(preview).toBeHidden();
  await expect(field('1-2')).toHaveValue('Хват');
  await expect(field('1-2-1')).toHaveValue('Проверить пальцы');
  await expect(row('grip')).toHaveAttribute('data-settled', 'true');

  await drag('Порядок пункт 1.2', row('breath'), .5, -26);
  await expect(preview).toContainText('Вложить в 1.1');
  await expect(row('breath')).toHaveAttribute('data-nest-target', 'true');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await expect(preview).toBeHidden();
  await expect(field('1-2')).toHaveValue('Хват');

  await drag('Порядок пункт 1.2', rowOfField('1-1-1'), .5, -26);
  await expect(preview).toContainText('Вложить в 1.1.1');
  await expect(rowOfField('1-1-1')).toHaveAttribute('data-nest-target', 'true');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(field('1-1-1-1')).toHaveValue('Хват');
  await expect(field('1-1-1-1-1')).toHaveValue('Проверить пальцы');

  await drag('Порядок пункт 1.1', rowOfField('1-1-1-1'), .5);
  await expect(preview).toContainText('Выбери место в дереве');
  await expect(page.locator('[data-nest-target]')).toHaveCount(0);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(field('1-1-1-1')).toHaveValue('Хват');
  await page.getByRole('button', { name: 'Отменить действие', exact: true }).click();
  await expect(field('1-2-1')).toHaveValue('Проверить пальцы');

  await drag('Порядок подпункт 1.2.1', row('grip'), .85, -26);
  await expect(preview).toContainText('После 1.2');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(field('1-3')).toHaveValue('Проверить пальцы');

  await field('1-3').fill(['Проверить пальцы', ...Array.from({ length: 18 }, (_, i) => `Пункт ${i + 1}`)].join('\n'));
  const editor = page.getByTestId('technique-editor');
  const handle = page.getByRole('button', { name: 'Порядок пункт 1.1', exact: true });
  await handle.scrollIntoViewIfNeeded();
  const start = (await handle.boundingBox())!;
  const viewport = (await editor.boundingBox())!;
  const scrollTop = await editor.evaluate(element => element.scrollTop);
  const x = start.x + start.width / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: start.y + 22 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: viewport.y + viewport.height - 16 }] });
  await expect.poll(() => editor.evaluate(element => element.scrollTop)).toBeGreaterThan(scrollTop + 40);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await expect(preview).toBeHidden();
  await expect(field('1-1')).toHaveValue('Дыхание');
});

test('drag and pinch cancel focus crushing; reduced motion still permits long hold', async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('./');
  await openTraining(page);
  const panel = page.getByTestId('technique-target-focus');
  await expect(panel).toBeVisible();
  const client = await context.newCDPSession(page);
  let b = (await panel.boundingBox())!;
  const start = { id: 0, x: b.x+b.width/2, y: b.y+b.height/2 };
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
  await expect(panel).toHaveAttribute('data-focus-press', 'holding');
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...start, x: start.x-28, y: start.y-22 }] });
  await expect(panel).toHaveAttribute('data-focus-press', 'idle');
  await page.waitForTimeout(700);
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(panel).toBeVisible();
  expect((await panel.boundingBox())!.y).toBeLessThan(b.y);
  b = (await panel.boundingBox())!;
  const x = b.x+b.width/2, y = b.y+b.height/2;
  const fingers = (gap: number) => [{ id: 0, x: x-gap, y }, { id: 1, x: x+gap, y }];
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(12) });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(19) });
  await expect(panel).toHaveAttribute('data-focus-press', 'idle');
  await page.waitForTimeout(700);
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(panel).toBeVisible();
  await expect(page.getByTestId('series-score')).toHaveText('0/0');
  await panel.tap();
  await expect(page.getByTestId('technique-window')).toBeVisible();
  await page.getByTestId('technique-back').click();
  await expect(panel).toBeVisible();
  b = (await panel.boundingBox())!;
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x+b.width/2, y: b.y+b.height/2 }] });
  await expect(panel).toHaveAttribute('data-focus-press', 'holding');
  expect(await panel.evaluate(node => node.getAnimations().length)).toBe(0);
  await expect(panel).toHaveCount(0);
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.getByTestId('series-score')).toHaveText('0/0');
});
