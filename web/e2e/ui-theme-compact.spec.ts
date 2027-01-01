import { expect, test } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { appendShot, completePractice, emptyPractice } from '../src/practice.ts';
import { DEFAULT_PREFERENCES } from '../src/preferences.ts';

async function expectInFlowCaption(input: Locator) {
  await expect(input).toBeVisible();
  const metrics = await input.evaluate(node => {
    const field = node.parentElement!;
    const label = field.querySelector('span')!;
    const labelRect = label.getBoundingClientRect();
    const inputRect = node.getBoundingClientRect();
    return {
      background: getComputedStyle(label).backgroundColor,
      labelTop: labelRect.top, labelBottom: labelRect.bottom,
      fieldTop: field.getBoundingClientRect().top, inputTop: inputRect.top,
    };
  });
  expect(metrics.background).toBe('rgba(0, 0, 0, 0)');
  expect(metrics.labelTop).toBeGreaterThan(metrics.fieldTop);
  expect(metrics.labelBottom).toBeLessThanOrEqual(metrics.inputTop);
}

for (const themeMode of ['light', 'dark'] as const) {
  test('conditions and memo labels inherit the actual surface in ' + themeMode, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ colorScheme: themeMode, reducedMotion: 'reduce' });
    await page.goto('./');
    await expect(page.locator('html')).toHaveAttribute('data-theme-appearance', themeMode);
    const home = page.getByTestId('home-screen');
    await expect(home).toHaveCSS('padding-top', '3px');
    await expect(home.locator('.journal-home-training-actions')).toHaveCSS('margin-top', '-4px');
    expect((await page.getByTestId('home-start-training').boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.setViewportSize({ width: 390, height: 852 });
    await expect(home).toHaveCSS('padding-top', '9px');
    await page.setViewportSize({ width: 320, height: 640 });
    await page.getByTestId('home-change-conditions').click();
    for (const id of ['distance-field', 'diameter-field']) await expectInFlowCaption(page.getByTestId(id));
    await page.getByRole('button', { name: 'Сохранить условия в избранное' }).click();
    await expectInFlowCaption(page.getByRole('textbox', { name: 'Название набора' }));
    await page.keyboard.press('Escape');
    await page.getByTestId('conditions-advanced').click();
    await page.getByTestId('conditions-technique').click();
    await page.getByTestId('technique-create').click();
    await expectInFlowCaption(page.getByTestId('technique-title'));
  });

  test('history outline has correct contrast and equal segment proportions in ' + themeMode, async ({ page }) => {
    let practice = emptyPractice();
    for (const points of [1, 3, 5, 7, 9, 10, 10, 10]) {
      practice = appendShot(practice, { points, code: String(points), point: { x: 0, y: 0 } });
    }
    const startedAt = '2026-01-01T11:00:00Z';
    await page.addInitScript(({ entry, preferences }) => {
      localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries: [entry] }));
      localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences }));
    }, {
      entry: { id: 'contrast-outline', startedAt, practice: completePractice(practice, startedAt) },
      preferences: { ...DEFAULT_PREFERENCES, onboardingSeen: true, colorTrainingBorders: true, themeMode },
    });
    await page.goto('./');
    await page.getByTestId('nav-history').click();
    const card = page.getByTestId('session-contrast-outline');
    await expect(card).toHaveAttribute('data-score-outline', 'true');
    await expect(card).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    expect(await card.evaluate(node => getComputedStyle(node).boxShadow)).not.toContain('inset');
    const outline = card.getByTestId('history-score-border');
    await expect(outline.locator('path')).toHaveCount(6);
    const bands = await outline.locator('path').evaluateAll(nodes => nodes.map(node => ({
      score: node.getAttribute('data-score'), share: Number(node.getAttribute('data-share')),
      color: getComputedStyle(node).stroke, glow: getComputedStyle(node).filter, cap: getComputedStyle(node).strokeLinecap,
      span: Number(node.getAttribute('pathLength')) * Number(node.getAttribute('data-share')),
      dash: Number(node.getAttribute('stroke-dasharray')!.split(' ')[0]), width: Number(node.getAttribute('stroke-width')),
    })));
    expect(bands.map(b => b.score)).toEqual(['1','3','5','7','9','10']);
    expect(bands.map(b => b.share)).toEqual([.125,.125,.125,.125,.125,.375]);
    expect(bands.map(b => b.color)).toEqual(themeMode === 'light' ? ['rgb(129, 124, 104)', 'rgb(36, 42, 44)', 'rgb(37, 124, 169)', 'rgb(195, 38, 73)', 'rgb(244, 216, 124)', 'rgb(244, 216, 124)']
      : ['rgb(246, 245, 233)', 'rgb(36, 42, 44)', 'rgb(50, 149, 199)', 'rgb(228, 76, 67)', 'rgb(255, 228, 154)', 'rgb(255, 228, 154)']);
    for (const band of bands) {
      expect(band.cap).toBe('round');
      expect(band.span-band.dash-band.width).toBeCloseTo(4.5, 5);
      if (band.score === '10') expect(band.glow).toContain('drop-shadow');
      else expect(band.glow).toBe('none');
    }
    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 852 });
      await card.screenshot({path: test.info().outputPath(`history-outline-${themeMode}-${width}.png`)});
    }
    await page.emulateMedia({ forcedColors: 'active' });
    await expect(outline).toBeHidden();
    await expect(card).not.toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    await page.emulateMedia({ forcedColors: 'none' });
    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-appearance').click();
    const toggle = page.getByTestId('setting-color-training-borders');
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await page.getByRole('button', { name: 'Назад', exact: true }).click();
    await page.getByRole('button', { name: 'Назад', exact: true }).click();
    await page.getByTestId('nav-history').click();
    await expect(card).not.toHaveAttribute('data-score-outline', 'true');
    await expect(outline).toHaveCount(0);
    await expect(card).not.toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
  });
}

for (const themeMode of ['light', 'dark'] as const) {
  for (const themeAccent of ['#00ff00', '#bc9bff']) {
    test(`equipment filled action matches Orbit buttons in ${themeMode} / ${themeAccent}`, async ({ page }, info) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.addInitScript(preferences => {
        localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences }));
      }, { ...DEFAULT_PREFERENCES, onboardingSeen: true, themeMode, themeAccent });
      await page.setViewportSize({ width: 320, height: 640 });
      await page.goto('./');
      const buttonColors = (node: Element) => {
        const style = getComputedStyle(node);
        return { gradient: style.backgroundImage, foreground: style.color };
      };
      const primary = page.getByTestId('home-start-training');
      await expect(primary).toBeVisible();
      const expected = await primary.evaluate(buttonColors);
      expect(expected.gradient).toMatch(/^linear-gradient\(/);
      await page.getByTestId('nav-equipment').click();
      const add = page.getByTestId('equipment-catalog-add');
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        for (const tab of ['bows', 'arrows', 'kits']) {
          await page.getByTestId(`equipment-catalog-tab-${tab}`).click();
          await expect(add).toBeVisible();
          await expect.poll(() => add.evaluate(buttonColors)).toEqual(expected);
          const box = (await add.boundingBox())!;
          expect(box.x + box.width).toBeLessThanOrEqual(width);
          expect(box.height).toBeGreaterThanOrEqual(44);
        }
        await page.getByTestId('equipment-catalog-tab-bows').click();
        await page.screenshot({ path: info.outputPath(`equipment-${width}.png`) });
      }
      await add.click();
      await expect(page.getByTestId('equipment-catalog-name')).toBeVisible();
      const save = page.getByTestId('equipment-catalog-save');
      await expect.poll(() => save.evaluate(buttonColors)).toEqual(expected);
      await page.getByRole('button', { name: 'Отмена', exact: true }).click();
      await expect(add).toBeVisible();
      expect(await page.locator('html').evaluate(node => node.style.getPropertyValue('--action'))).toBe(themeAccent);
    });
  }
}
