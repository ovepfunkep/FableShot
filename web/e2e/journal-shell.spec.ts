import { readDiary, readStoredJournal, writeStoredSetting } from './stored-journal.ts';
import { expect, test } from '@playwright/test';
import { openHistoryEntry, openTraining } from './journal-navigation.ts';
import { DEFAULT_CONDITIONS } from '../src/conditions.ts';
import { advanceSeries, appendShot, applyConditions, completePractice, emptyPractice } from '../src/practice.ts';
import { conditionsKey } from '../src/composite-scoring.ts';
import { DEFAULT_PREFERENCES } from '../src/preferences.ts';
import { ACCENT_PRESETS, themeAccentProperties } from '../src/web-theme.ts';

function rgbCss(hex: string) {
  return `rgb(${hex.slice(1).match(/../g)!.map(part => Number.parseInt(part, 16)).join(', ')})`;
}

for (const state of ['usual', 'resume'] as const) {
  test(`home card gradient follows lavender and lime in both appearances (${state})`, async ({ browser, baseURL }) => {
    const gradients = new Set<string>();
    for (const themeMode of ['dark', 'light'] as const) {
      for (const themeAccent of [ACCENT_PRESETS[4].hex, ACCENT_PRESETS[0].hex]) {
        const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 800 } });
        try {
          await page.addInitScript(({ preferences, practice, paused }) => {
            localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences }));
            if (paused) localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries: [
              { id: 'gradient-paused', localDate: '2026-12-09', startedAt: '2026-12-09T01:00:00Z', paused: true, practice },
            ] }));
          }, { preferences: { ...DEFAULT_PREFERENCES, onboardingSeen: true, themeMode, themeAccent }, practice: emptyPractice(), paused: state === 'resume' });
          await page.goto('./');
          const hero = page.getByTestId('home-hero');
          await expect(hero).toContainText(state === 'resume' ? 'Продолжим тренировку?' : 'Привычная тренировка');
          const heading = hero.getByRole('heading');
          expect(await heading.evaluate(node => getComputedStyle(node).color)).toBe(
            await page.locator('.journal-shell').evaluate(node => getComputedStyle(node).color));
          await expect(hero.locator('.orbit-ribbon path')).toHaveCount(31);
          const backgroundImage = await page.locator('.journal-shell').evaluate(node => getComputedStyle(node).backgroundImage);
          expect(backgroundImage.match(/radial-gradient\(/g)).toHaveLength(2);
          gradients.add(backgroundImage);
          const button = hero.getByTestId('home-start-training');
          await expect(button).toHaveCSS('background-image', /^linear-gradient\(/);
          await expect(button).toHaveCSS('background-color', rgbCss(themeMode === 'light'
            ? themeAccentProperties(themeAccent)['--accent-light'] : themeAccent));
        } finally {
          await page.close();
        }
      }
    }
    expect(gradients.size).toBe(4);
  });
}

test('appearance changes and reloads independently of score colors on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
  await page.addInitScript(preferences => {
    localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences }));
  }, { ...DEFAULT_PREFERENCES, onboardingSeen: true, themeStyle: 'pop', themeMode: 'system' });
  await page.addInitScript(() => {
    const start = document.startViewTransition?.bind(document);
    if (!start) return;
    document.startViewTransition = new Proxy(start, {
      apply(target, receiver, args) {
        const root = document.documentElement;
        root.dataset.testThemeReveals = String(Number(root.dataset.testThemeReveals ?? 0) + 1);
        return Reflect.apply(target, receiver, args);
      },
    });
  });
  await page.goto('./');

  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-theme-appearance', 'dark');
  await expect(root).toHaveCSS('background-color', rgbCss(themeAccentProperties(ACCENT_PRESETS[4].hex)['--app-bg-dark']));
  const settings = page.getByTestId('open-settings');
  await expect(settings).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(settings).toHaveCSS('border-top-width', '0px');
  await expect(settings).toHaveCSS('min-width', '44px');
  await expect(settings).toHaveCSS('min-height', '44px');
  await expect(settings.locator('svg')).toHaveCSS('width', '26px');
  await settings.click();
  await page.getByTestId('settings-appearance').click();

  const panel = page.getByTestId('web-theme-settings');
  const tokens = () => panel.evaluate(element => {
    const css = getComputedStyle(element);
    return ['--score-ten', '--score-outline-nine', '--score-outline-ten', '--tournament-gold', '--progress-gain']
      .map(name => css.getPropertyValue(name));
  });
  const before = await tokens();
  const editor = panel.getByTestId('accent-editor');
  await expect(editor).toHaveAttribute('aria-expanded', 'false');
  await expect(editor).toContainText('Лаванда');
  await expect(panel.getByRole('radio')).toHaveCount(0);
  await editor.click();
  const swatchBoxes = await panel.locator('.web-theme-swatch-option').evaluateAll(nodes =>
    nodes.map(node => ({ width: node.clientWidth, height: node.clientHeight, top: node.getBoundingClientRect().top })));
  expect(swatchBoxes).toHaveLength(8);
  expect(new Set(swatchBoxes.map(box => box.top)).size).toBe(2);
  expect(swatchBoxes.every(box => box.width >= 44 && box.height >= 44)).toBe(true);
  await expect(panel.getByRole('radio', { name: 'Лаванда' })).toBeChecked();
  for (const preset of ACCENT_PRESETS) {
    const swatch = panel.getByRole('radio', { name: preset.name });
    await swatch.click();
    await expect(swatch).toBeChecked();
    await expect.poll(() => root.evaluate(node => node.style.getPropertyValue('--action'))).toBe(preset.hex);
    expect(await tokens()).toEqual(before);
  }
  const hex = panel.getByRole('textbox', { name: 'HEX' });
  const hexToggle = panel.getByRole('button', { name: 'Ввести HEX' });
  await expect(hex).toHaveCount(0);
  await hexToggle.click();
  await expect(hex).toBeFocused();
  await hex.fill('bad');
  await expect(hex).toHaveAttribute('aria-invalid', 'true');
  await expect(panel.getByText('Введи цвет в формате #RRGGBB.')).toBeVisible();
  expect(await root.evaluate(node => node.style.getPropertyValue('--action'))).toBe(ACCENT_PRESETS.at(-1)?.hex);
  await hex.press('ControlOrMeta+a');
  await hex.pressSequentially('#112954');
  await expect.poll(() => root.evaluate(node => node.style.getPropertyValue('--action'))).toBe('#112954');
  await hex.evaluate(node => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', ' AABBCC ');
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  await expect.poll(() => root.evaluate(node => node.style.getPropertyValue('--action'))).toBe('#aabbcc');
  await expect(panel.getByTestId('theme-result-preview')).toHaveCount(0);
  await hex.press('Escape');
  await expect(hexToggle).toBeFocused();
  const centers = await panel.locator('.web-theme-accent-tools').evaluate(node => {
    const row = node.getBoundingClientRect();
    const circle = node.querySelector('.web-theme-rainbow')!.getBoundingClientRect();
    return Math.abs(row.left + row.width / 2 - circle.left - circle.width / 2);
  });
  expect(centers).toBeLessThan(2);
  await panel.getByLabel('Свой цвет', { exact: true }).fill('#026853');
  await expect.poll(() => root.evaluate(node => node.style.getPropertyValue('--action'))).toBe('#026853');
  expect(await tokens()).toEqual(before);
  expect(await panel.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);

  const toggle = panel.getByRole('switch', { name: 'Тёмная тема' });
  const system = panel.getByTestId('appearance-system');
  const thumb = toggle.locator('.web-theme-toggle-thumb');
  const supportsTransition = await page.evaluate(() => typeof document.startViewTransition === 'function');
  await expect(thumb).toHaveCSS('transition-duration', '0.22s');
  await expect(toggle).toBeChecked();
  await expect(system).toHaveCount(0);
  await toggle.focus();
  await toggle.press('Space');
  await expect(toggle).toBeFocused();
  await expect(toggle).not.toBeChecked();
  await expect(system).toHaveCount(0);
  await expect(root).toHaveAttribute('data-theme-appearance', 'light');
  await expect(root).toHaveCSS('background-color', rgbCss(themeAccentProperties('#026853')['--app-bg-light']));
  if (supportsTransition) await expect(root).toHaveAttribute('data-test-theme-reveals', '1');
  await expect.poll(() => root.evaluate(node => node.hasAttribute('data-theme-reveal'))).toBe(false);
  await toggle.click();
  await expect(toggle).toBeChecked();
  if (supportsTransition) await expect(root).toHaveAttribute('data-test-theme-reveals', '2');
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(thumb).toHaveCSS('transition-duration', '0s');
  if (supportsTransition) await expect(root).toHaveAttribute('data-test-theme-reveals', '2');
  await expect.poll(async () => JSON.parse((await readStoredJournal(page)).records['app.fableshot.training-preferences.v1']!).preferences)
    .toMatchObject({ themeMode: 'light', themeAccent: '#026853' });

  await page.reload();
  await expect.poll(() => root.evaluate(node => node.style.getPropertyValue('--action'))).toBe('#026853');
  await settings.click();
  await page.getByTestId('settings-appearance').click();
  await expect(root).toHaveAttribute('data-theme-appearance', 'light');
  await expect(editor).toHaveAttribute('aria-expanded', 'false');
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
  await expect(root).toHaveAttribute('data-theme-appearance', 'light');
  await expect(toggle).not.toBeChecked();
  await editor.click();
  await hexToggle.click();
  await expect(hex).toHaveValue('#026853');
  await panel.getByRole('radio', { name: 'Лайм' }).click();
  await expect(panel.getByRole('radio', { name: 'Лайм' })).toBeChecked();
  await expect.poll(() => root.evaluate(node => node.style.getPropertyValue('--action'))).toBe('#c6f43d');

  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByTestId('settings-motion').click();
  const animations = page.getByRole('switch', { name: 'Анимации' });
  const flight = page.getByRole('switch', { name: 'Подсветка кольца' });
  await expect(flight.locator('span')).toHaveCSS('transition-duration', '0.37s, 0.24s');
  await flight.click();
  await expect(flight).not.toBeChecked();
  await expect(animations).toBeChecked();
  await animations.click();
  await expect(animations).not.toBeChecked();
  await expect(flight.locator('span')).toHaveCSS('transition-duration', '0s');
  await expect(flight).toBeDisabled();
  await expect(flight).not.toBeChecked();
  await expect(flight.locator('span')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByTestId('settings-appearance').click();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(thumb).toHaveCSS('transition-duration', '0s');
  expect(await root.getAttribute('data-test-theme-reveals')).toBeNull();

  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByTestId('settings-motion').click();
  await animations.click();
  await expect(animations).toBeChecked();
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByTestId('settings-appearance').click();
  await page.evaluate(() => Object.defineProperty(document, 'startViewTransition', { value: undefined }));
  await toggle.focus();
  await toggle.press('Space');
  await expect(toggle).toBeFocused();
  await expect(toggle).not.toBeChecked();
  await expect.poll(async () => JSON.parse((await readStoredJournal(page)).records['app.fableshot.training-preferences.v1']!).preferences.themeMode).toBe('light');
});

test('progress controls stay above the chart in the real journal scroller', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-18T12:00:00Z'));
  const entries = [5, 6, 8, 10, 12, 14, 16, 18].map(day => {
    const localDate = `2026-11-${String(day).padStart(2, '0')}`;
    const practice = completePractice(appendShot(emptyPractice(), { code: '10', points: 10, point: { x: 0, y: 0 } }),
      `${localDate}T10:00:00Z`);
    return { id: `scroll-${day}`, localDate, startedAt: `${localDate}T09:00:00Z`, practice };
  });
  await page.addInitScript(entries => localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries })), entries);
  await page.setViewportSize({ width: 320, height: 410 });
  await page.goto('./');
  await page.addStyleTag({ content: 'html { font-size: 24px !important; }' });
  await page.getByTestId('nav-progress').click();
  await page.getByTestId('progress-period').click();
  await page.getByRole('button', { name: 'Неделя', exact: true }).click();
  const content = page.locator('.journal-shell[data-tab=progress] > .journal-content');
  const sticky = page.getByTestId('progress-selection');
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 410 });
    await content.evaluate(node => { node.scrollTop = 170; });
    await expect.poll(() => content.evaluate(node => node.scrollTop)).toBeGreaterThan(100);
    await expect.poll(() => sticky.evaluate(node => {
      const scroller = node.closest('.journal-content')!;
      return Math.abs(node.getBoundingClientRect().top - scroller.getBoundingClientRect().top);
    })).toBeLessThan(2);
    expect(await sticky.evaluate(node => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(x + width / 2, y + height - 2));
    })).toBe(true);
    expect(await content.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  }
  await expect(sticky).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.getByRole('button', { name: 'Предыдущий период' }).click();
  await expect(page.getByTestId('progress-period-range')).toHaveText('05.11.2026 — 11.11.2026');
  expect(await content.evaluate(node => node.scrollTop)).toBeGreaterThan(100);
  await page.getByTestId('analytics-filters').click();
  const dialog = page.getByRole('dialog', { name: 'Критерии прогресса' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Отмена' }).click();
  await expect(dialog).toBeHidden();
  await expect(sticky).toBeInViewport();
});

for (const width of [320, 390]) {
  test(`recent practice switches labels without moving points or dates at ${width}`, async ({ page }) => {
    const entries = [30, 60, 60, 60, 30, 60, 60].map((count, index) => {
      let practice = emptyPractice();
      const points = index % 2 ? 8 : 9;
      for (let i = 0; i < count; i++) {
        if (i && i % 3 === 0) practice = advanceSeries(practice);
        practice = appendShot(practice, { points, code: String(points), point: { x: .2, y: 0 } });
      }
      const date = `2026-01-0${index + 1}T11:00:00Z`;
      return { id: `scores-${index}`, startedAt: date, practice: completePractice(practice, date) };
    });
    await page.addInitScript(entries => {
      localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries }));
    }, entries);
    await page.setViewportSize({ width, height: 740 });
    await page.goto('./');
    const card = page.getByTestId('home-week');
    const sessions = card.getByTestId('home-practice-session');
    const viewport = card.getByTestId('home-practice-viewport');
    await expect(sessions.last().locator('strong')).toHaveText('9,0');
    await expect(card.locator('line')).toHaveCount(6);
    await viewport.evaluate(el => { el.scrollLeft = 0; });
    await expect(card.locator('.journal-timeline-frame')).toHaveCSS('--position', '0');
    const before = await card.evaluate(el => el.offsetHeight);
    const heights = () => card.locator('line').evaluateAll(lines =>
      lines.map(line => [Number(line.getAttribute('y1')), Number(line.getAttribute('y2'))]));
    const averageHeights = await heights();
    await card.getByRole('button', { name: 'Очки', exact: true }).click();
    await expect(sessions.first().locator('strong')).toHaveText('270/300');
    await expect(sessions.nth(1).locator('strong')).toHaveText('480/600');
    await expect(card.locator('line')).toHaveCount(6);
    await expect(card.locator('line[stroke-dasharray]')).toHaveCount(0);
    expect(await heights()).toEqual(averageHeights);
    // 270/300 is above 480/600 and level with 540/600.
    expect(averageHeights[0][0]).toBeLessThan(averageHeights[0][1]);
    expect(averageHeights[0][0]).toBe(averageHeights[1][1]);
    expect(await card.evaluate(el => el.offsetHeight)).toBe(before);
    expect(await viewport.evaluate(el => el.scrollLeft)).toBe(0);
    await card.screenshot({ path: `../artifacts/design/points-${width}.png` });
    await card.getByRole('button', { name: 'Средний балл', exact: true }).click();
    await expect(sessions.first().locator('strong')).toHaveText('9,0');
    await expect(card.locator('line')).toHaveCount(6);
  });
}

test('recent practice plots each average at its own height across month boundaries', async ({ page }) => {
  const entries = [[9, 10, 9], [10, 10, 10]].map((scores, index) => {
    let practice = emptyPractice();
    for (const points of scores) practice = appendShot(practice, { points, code: String(points), point: { x: points === 10 ? 0 : .17, y: 0 } });
    const date = `2026-0${index + 1}-01T11:00:00Z`;
    return { id: `outline-${index}`, startedAt: date, practice: completePractice(practice, date) };
  });
  await page.addInitScript(({ entries, preferences }) => {
    localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries }));
    localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences }));
  }, { entries, preferences: { ...DEFAULT_PREFERENCES, colorTrainingBorders: true, themeMode: 'dark' } });
  await page.setViewportSize({ width: 360, height: 680 });
  await page.goto('./');
  const cards = page.getByTestId('home-practice-session');
  await expect(cards.locator('strong')).toHaveText(['9,3','10,0']);
  const line = page.getByTestId('home-week').locator('line');
  expect(Number(await line.getAttribute('y1'))).toBeGreaterThan(Number(await line.getAttribute('y2')));
  await expect(line).toHaveCSS('stroke-dasharray', 'none');
  const timeline = page.getByTestId('home-practice-horizontal');
  await expect(timeline.locator('time')).toHaveText(['1 янв', '1 февр']);
  await expect(cards.last()).toHaveAccessibleName(/1 февраля 2026/);
  const [first, second] = await cards.evaluateAll(nodes => nodes.map(node => {
    const rect = node.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(node.querySelector('time')!);
    const date = text.getBoundingClientRect();
    return { top: rect.top, left: rect.left, right: rect.right, dateLeft: date.left, dateRight: date.right };
  }));
  expect(first.right).toBeLessThanOrEqual(second.left);
  expect(first.top).toBe(second.top);
  for (const card of [first, second]) {
    expect(card.dateLeft).toBeGreaterThan(card.left);
    expect(card.dateRight).toBeLessThan(card.right);
  }
  await page.getByTestId('home-week').screenshot({ path: '../.tools/recent-practice-average.png' });
});

test('one session with different distances has no misleading distance or scroll indicator', async ({ page }) => {
  const shot = { code: '10', points: 10, point: { x: 0, y: 0 } };
  const first = appendShot(applyConditions(emptyPractice(), { ...DEFAULT_CONDITIONS, distanceMeters: 18 }), shot);
  const second = appendShot(applyConditions(first, { ...DEFAULT_CONDITIONS, distanceMeters: 30 }), shot);
  const startedAt = '2026-02-14T11:00:00Z';
  const entry = { id: 'mixed', startedAt, practice: completePractice(second, startedAt) };
  await page.addInitScript(({ entry, preferences }) => {
    localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries: [entry] }));
    localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences }));
  }, { entry, preferences: { ...DEFAULT_PREFERENCES, disabledStatistics: ['records', 'norms'], themeMode: 'dark' } });
  await page.setViewportSize({ width: 320, height: 710 });
  await page.goto('./');
  const session = page.getByTestId('home-practice-session');
  await expect(session).toHaveAccessibleName(/Разные дистанции.*20\/20/);
  await expect(session.locator('strong')).toHaveText('10,0');
  await expect(page.getByTestId('home-week').locator('line')).toHaveCount(0);
  await expect(page.locator('.journal-timeline-frame')).toHaveAttribute('data-scrollable', 'false');
  await expect(page.locator('.home-insight-symbol')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

test('home starts the expanded practice timeline at the newest training and opens older entries', async ({ page }) => {
  const entries = Array.from({ length: 24 }, (_, index) => {
    const day = String(index + 1).padStart(2, '0');
    const localDate = `2026-01-${day}`;
    const practice = completePractice(appendShot(emptyPractice(), { code: '10', points: 10, point: { x: 0, y: 0 } }),
      `${localDate}T11:00:00Z`);
    return { id: `practice-${day}`, title: `Практика ${day}`, startedAt: `${localDate}T10:00:00Z`, localDate, practice };
  });
  await page.addInitScript(({ entries, preferences }) => {
    localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries }));
    localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences }));
  }, { entries: [...entries, { ...entries[0], id: 'deleted', deletedAt: '2026-01-02T00:00:00Z' }],
    preferences: { ...DEFAULT_PREFERENCES, recentPracticeLimit: 5 } });
  await page.setViewportSize({ width: 320, height: 660 });
  await page.goto('./');
  const sessions = page.getByTestId('home-practice-session');
  await expect(sessions).toHaveCount(24);
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-appearance').click();
  await expect(page.getByRole('spinbutton', { name: 'Недавних тренировок на Главной' })).toHaveCount(0);
  await page.reload();

  await expect(sessions).toHaveCount(24);
  const viewport = page.getByTestId('home-practice-viewport');
  await viewport.scrollIntoViewIfNeeded();
  await expect(page.locator('.journal-timeline-frame')).toHaveAttribute('data-scrollable', 'true');
  await expect(page.locator('.journal-timeline-frame')).toHaveCSS('--position', '1');
  await expect.poll(() => viewport.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeLessThanOrEqual(2);
  await expect(sessions.last()).toBeInViewport({ ratio: 1 });
  await expect(sessions.first()).not.toBeInViewport();
  await viewport.evaluate(el => { el.scrollLeft = 0; });
  await expect(page.locator('.journal-timeline-frame')).toHaveCSS('--position', '0');
  await expect(sessions.first()).toBeInViewport({ ratio: .999 });
  await sessions.first().click();
  await expect(page.getByRole('heading', { name: 'Практика 01' })).toBeVisible();
});


for (const width of [360, 390]) {
  test(`Home keeps recent practice above navigation at ${width}x680`, async ({ page }) => {
    const practice = appendShot(emptyPractice(), { code: '10', points: 10, point: { x: 0, y: 0 } });
    const date = '2026-01-01T11:00:00Z';
    await page.addInitScript(entries => {
      localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries }));
    }, [{ id: 'previous', startedAt: date, practice: completePractice(practice, date) },
      { id: 'active', startedAt: new Date().toISOString(), practice }]);
    await page.setViewportSize({ width, height: 680 });
    await page.goto('./');
    await expect(page.getByTestId('home-practice-session')).toBeVisible();
    await expect(page.getByTestId('home-week')).toBeInViewport({ ratio: 1 });
  });
}

for (const [width, height] of [[360, 680], [390, 760], [393, 801], [393, 852]]) {
  test(`Home fits with a running tournament and rescales visible averages at ${width}x${height}`, async ({ page }) => {
    const animations = height !== 801;
    const reduced = height === 852;
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
    const entries = Array.from({ length: 14 }, (_, index) => {
      const date = `2026-01-${String(index + 1).padStart(2, '0')}T11:00:00Z`;
      const scores = index === 0 ? [10, 10, 10] : index % 2 ? [6, 7, 7] : [7, 7, 7];
      let practice = emptyPractice();
      for (const points of scores) practice = appendShot(practice, { code: String(points), points, point: { x: .2, y: 0 } });
      return { id: `average-${index}`, startedAt: date, practice: completePractice(practice, date) };
    });
    await page.addInitScript(({ entries, practice, preferences }) => {
      const today = new Intl.DateTimeFormat('sv-SE').format(new Date());
      localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({
        version: 1, entries: [...entries, { id: 'active-cup', startedAt: new Date().toISOString(), practice }],
        tournaments: [{ id: 'cup', title: 'Кубок клуба по стрельбе из лука', from: today, to: null,
          venue: 'Спортивный комплекс', protocol: '', note: '', starts: [{ id: 'qual', category: 'Квалификация',
            bow: null, status: 'participated', result: '', place: null, participants: null, sessionIds: ['active-cup'] }] }],
      }));
      localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences }));
    }, { entries, practice: appendShot(emptyPractice(), { code: '10', points: 10, point: { x: 0, y: 0 } }),
      preferences: { ...DEFAULT_PREFERENCES, themeMode: width === 360 ? 'dark' : 'light', onboardingSeen: true, animations } });
    await page.setViewportSize({ width, height });
    await page.goto('./');
    await expect(page.getByRole('button', { name: /Ближайший турнир.*Кубок клуба.*Продолжить/ })).toBeVisible();
    const card = page.getByTestId('home-week');
    await expect(card).toBeInViewport({ ratio: 1 });
    const blocks = await page.getByTestId('home-screen').locator(':scope > :is(section, button)').evaluateAll(nodes =>
      nodes.map(node => {
        const rect = node.getBoundingClientRect();
        const content = node.closest('.journal-content')!.getBoundingClientRect();
        return { topClip: content.top - rect.top, bottomClip: rect.bottom - content.bottom };
      }));
    expect(blocks).toHaveLength(4);
    for (const block of blocks) {
      expect(block.topClip).toBeLessThanOrEqual(1);
      expect(block.bottomClip).toBeLessThanOrEqual(1);
    }
    const viewport = page.getByTestId('home-practice-viewport');
    const lines = card.locator('line');
    const spread = async (index: number) => lines.nth(index).evaluate(line =>
      Math.abs(Number(line.getAttribute('y1')) - Number(line.getAttribute('y2'))));
    await expect.poll(() => spread(12)).toBeGreaterThan(70);
    await page.getByTestId('home-screen').screenshot({ path: `../.tools/recent-practice-zoom-${width}.png` });
    const frames = await viewport.evaluate(async el => {
      const line = el.querySelectorAll('line')[1];
      const point = el.querySelectorAll('li')[2];
      const trace = [];
      el.scrollLeft = 0;
      const start = performance.now();
      do {
        await new Promise(requestAnimationFrame);
        const y = Number(line.getAttribute('y2'));
        trace.push({ spread: Math.abs(Number(line.getAttribute('y1')) - y),
          error: Math.abs(y - Number(point.style.getPropertyValue('--point-y')) * 120) });
      } while (performance.now() - start < 400);
      return trace;
    });
    expect(frames.every(frame => frame.error < .01)).toBe(true);
    const intermediate = frames.filter(frame => frame.spread > 9 && frame.spread < 79);
    if (animations && !reduced) expect(intermediate.length).toBeGreaterThan(1);
    else expect(intermediate).toHaveLength(0);
    await expect.poll(() => spread(1)).toBeLessThan(12);
    await expect.poll(() => spread(0)).toBeGreaterThan(70);
    await expect(viewport.getByTestId('home-practice-session').first().locator('strong')).toHaveText('10,0');
    await viewport.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    await expect.poll(() => spread(12)).toBeGreaterThan(70);
  });
}

test('Home shows the current kit shaft diameter and its missing value', async ({ page }) => {
  const conditions = { ...DEFAULT_CONDITIONS, equipment: {
    id: 'kit', name: 'Основной', bow: { name: 'Баребоу', category: 'barebow' as const },
    arrows: { name: 'Стрелы', diameterMm: 12 },
  } };
  await page.addInitScript(conditions => {
    if (localStorage.getItem('app.fableshot.practice-diary.v1')) return;
    localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries: [],
      lastSetup: { conditions, rule: { unit: 'arrows', limit: 30 }, numberedArrows: null } }));
    localStorage.setItem('app.fableshot.equipment.v1', JSON.stringify({
      bows: [{ id: 'bow', name: 'Баребоу', category: 'barebow' }],
      arrows: [{ id: 'arrows', name: 'Стрелы', diameterMm: 12 }],
      kits: [{ id: 'kit', name: 'Основной', bowId: 'bow', arrowsId: 'arrows' }],
    }));
  }, conditions);
  await page.goto('./');
  const diameter = page.getByRole('button', { name: 'Диаметр стрелы 12 мм' });
  await expect(diameter).toContainText('12 мм');
  expect(await diameter.evaluate(node => {
    const css = getComputedStyle(node);
    const probe = document.createElement('span');
    probe.style.color = 'var(--muted)';
    node.append(probe);
    const muted = getComputedStyle(probe).color;
    probe.remove();
    return css.color === muted && getComputedStyle(node.querySelector('path')!).stroke === muted;
  })).toBe(true);
  await diameter.click();
  await expect(page.getByTestId('nav-equipment')).toHaveAttribute('aria-current', 'page');
  const key = 'app.fableshot.equipment.v1';
  const equipment = JSON.parse((await readStoredJournal(page)).records[key]!);
  equipment.arrows[0].diameterMm = null;
  await writeStoredSetting(page, key, JSON.stringify(equipment));
  await page.reload();
  await expect(page.locator('.home-arrow-diameter')).toHaveCount(0);
});

test('Home uses recorded dates and asks for a kit when the habitual kit is archived', async ({ page }) => {
  const kit = { id: 'kit', name: 'Старый комплект', bowId: 'bow', arrowsId: null };
  const bow = { id: 'bow', name: 'Лук', category: 'recurve' };
  const conditions = { ...DEFAULT_CONDITIONS, equipment: { ...kit, bow, arrows: { name: '', diameterMm: null } } };
  const practice = completePractice(appendShot(applyConditions(emptyPractice(), conditions),
    { code: '10', points: 10, point: { x: 0, y: 0 } }), '2026-01-06T00:15:00.000Z');
  await page.addInitScript(({ kit, bow, practice }) => {
    localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries: [
      { id: 'known', startedAt: '2026-01-06T00:00:00.000Z', localDate: '2026-01-05', practice },
      { id: 'unknown', startedAt: '2026-01-06T00:01:00.000Z', localDate: null, practice },
    ] }));
    localStorage.setItem('app.fableshot.equipment.v1', JSON.stringify({ bows: [bow], arrows: [], kits: [{ ...kit, archived: true }] }));
  }, { kit, bow, practice });
  await page.goto('./');
  await expect(page.getByTestId('home-practice-session')).toHaveCount(1);
  await expect(page.getByTestId('home-practice-horizontal').locator('time')).toHaveAttribute('datetime', '2026-01-05');
  await expect(page.getByTestId('home-all-time-totals')).toHaveCount(0);
  await expect(page.getByTestId('home-activity-period')).toHaveCount(0);
  await expect(page.getByTestId('home-insight')).toBeVisible();
  await expect(page.getByTestId('home-conditions-grid')).not.toContainText('3 в серии');
  await page.getByTestId('open-profile').click();
  await expect(page.getByTestId('profile-screen').locator('.profile-metrics')).toContainText('Тренировок');
  await expect(page.getByTestId('profile-screen').locator('.profile-metrics')).toContainText('Стрел');
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByTestId('nav-history').click();
  await expect(page.getByTestId('history-screen')).toBeVisible();
  await page.getByTestId('nav-home').click();
  await expect(page.getByTestId('home-start-training')).toHaveText('Выбрать снаряжение');
  await page.getByTestId('home-start-training').click();
  await expect(page.getByTestId('conditions-equipment')).toContainText('Без комплекта');
});

test('home starts new sessions, keeps earlier results and connects all four tabs', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByTestId('home-screen')).toBeVisible();
  await expect(page.getByTestId('nav-home')).toHaveAttribute('aria-current', 'page');
  await page.getByTestId('home-change-conditions').click();
  await page.getByTestId('distance-30').click();
  await page.getByTestId('start-training').click();
  for (let index = 0; index < 2; index++) {
    const score = index === 0 ? 10 : 0;
    if (score) await page.getByTestId('target').click();
    else await page.getByRole('button', { name: 'Отметить промах' }).click();
    await expect(page.getByTestId('series-score')).toHaveText(`${score}/10`);
    await page.getByRole('button', { name: 'Завершить тренировку' }).click();
    await page.getByTestId('training-confirm').click();
    await expect(page.getByTestId('report-round-total-1')).toContainText(`${score}/10`);
    await page.getByRole('button', { name: 'Назад', exact: true }).click();
    if (index === 0) await openTraining(page);
  }
  await expect(page.getByTestId('home-practice-session')).toHaveCount(2);
  await page.reload();
  await page.getByTestId('nav-progress').click();
  await expect(page.getByTestId('progress-screen')).toBeVisible();
  await page.getByTestId('nav-equipment').click();
  await page.getByTestId('equipment-catalog-tab-kits').click();
  await page.getByTestId('equipment-catalog-add').click();
  await expect(page.getByTestId('equipment-catalog-name')).toBeVisible();
  await page.getByTestId('equipment-catalog-name').fill('Клубный комплект');
  await page.getByTestId('equipment-catalog-save').click();
  const kit = page.locator('[data-testid^="equipment-catalog-card-"]').filter({ has: page.getByRole('heading', { name: 'Клубный комплект' }) });
  await expect(kit).toBeVisible();
  const catalog = page.getByTestId('equipment-catalog');
  const search = catalog.getByRole('button', { name: 'Поиск по названию' });
  await search.click();
  const field = catalog.getByRole('searchbox');
  await expect(field).toBeFocused();
  await field.fill('Лето');
  await expect(catalog.getByText('По этому названию ничего не найдено.')).toBeVisible();
  await search.click();
  await expect(kit).toBeVisible();
  await search.click();
  await field.fill('Лето');
  await page.getByTestId('equipment-catalog-tab-arrows').click();
  await expect(field).toHaveCount(0);
  await expect(page.getByTestId('equipment-catalog-add')).toHaveText('Добавить стрелы');
  await page.getByTestId('equipment-catalog-tab-kits').click();
  await expect(kit).toBeVisible();
  await kit.locator('[data-testid^="equipment-catalog-favorite-"]').click();
  await expect(kit.locator('[data-testid^="equipment-catalog-favorite-"]')).toHaveAttribute('aria-pressed', 'true');
  await kit.locator('[data-testid^="equipment-catalog-archive-"]').click();
  await expect(kit).toHaveCount(0);
  await page.getByTestId('equipment-catalog-show-archive').click();
  await expect(kit).toBeVisible();
  await expect(kit.locator('[data-testid^="equipment-catalog-favorite-"]')).toHaveCount(0);
  await openHistoryEntry(page);
  await expect(page.getByTestId('report-round-total-1')).toContainText('0/10');
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  const entries = page.getByTestId('history-screen').locator('[data-testid^="session-"]');
  await expect(entries).toHaveCount(2);
  await entries.last().click();
  await expect(page.getByTestId('report-round-total-1')).toContainText('10/10');
  await expect(page.getByTestId('report-conditions')).toHaveCount(0);
  await page.getByTestId('report-menu-open').click();
  await page.getByTestId('report-conditions-open').click();
  await expect(page.getByTestId('report-conditions').getByLabel('Дистанция: 30 м')).toBeVisible();
});

test('training actions rename a session, preserve the report in trash and restore it', async ({ page }) => {
  await page.goto('./');
  await openTraining(page);
  await page.getByTestId('target').click();
  await page.getByRole('button', { name: 'Завершить тренировку' }).click();
  await page.getByTestId('training-confirm').click();
  const menu = page.getByTestId('report-menu-open');
  await menu.click();
  await page.getByRole('button', { name: 'Редактировать название' }).click();
  const rename = page.getByRole('dialog', { name: 'Редактировать название' });
  await rename.getByRole('textbox', { name: 'Название тренировки' }).fill('  Клубный вечер  ');
  await rename.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByRole('heading', { name: 'Клубный вечер' })).toBeVisible();
  await menu.click();
  await page.getByRole('button', { name: 'Редактировать название' }).click();
  await expect(rename.getByRole('textbox', { name: 'Название тренировки' })).toHaveValue('Клубный вечер');
  await rename.getByRole('textbox', { name: 'Название тренировки' }).fill('Не сохранять');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Клубный вечер' })).toBeVisible();
  await menu.click();
  await page.getByRole('button', { name: 'Удалить тренировку', exact: true }).click();
  await page.getByRole('button', { name: 'В корзину', exact: true }).click();
  await page.getByTestId('nav-history').click();
  const cards = page.getByTestId('history-screen').locator('[data-testid^="session-"]');
  await expect(cards).toHaveCount(0);
  await page.getByTestId('history-filters').click();
  await page.getByRole('checkbox', { name: 'Корзина' }).check();
  await page.keyboard.press('Escape');
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('Клубный вечер');
  await expect(cards.first()).toHaveClass(/is-deleted/);
  await cards.first().click();
  await expect(page.getByTestId('report-round-total-1')).toContainText('10/10');
  await expect(page.getByTestId('session-resume')).toHaveCount(0);
  await page.getByRole('button', { name: 'Восстановить тренировку' }).click();
  await expect(cards).toHaveCount(0);
  await page.getByTestId('history-filters').click();
  await page.getByRole('checkbox', { name: 'Корзина' }).uncheck();
  await page.keyboard.press('Escape');
  await expect(cards).toHaveCount(1);
});

test('training notes retain historical condition labels and new notes use training scope', async ({ page }) => {
  const practice = completePractice(appendShot(emptyPractice(), { code: '10', points: 10, point: { x: 0, y: 0 } }),
    '2026-11-11T10:00:00Z');
  const conditionKey = conditionsKey({ ...DEFAULT_CONDITIONS, distanceMeters: 30 });
  const notes = [{ id: 'old-condition', localDate: '2026-11-11', body: 'Стрельба в дождь', tags: [], place: '', feeling: '',
    conditions: '', createdAtMs: 1, updatedAtMs: 1, conditionKey }];
  await page.addInitScript(({ practice, notes }) => {
    localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries: [
      { id: 'legacy-note', startedAt: '2026-11-11T09:00:00Z', practice, notes },
    ] }));
  }, { practice, notes });
  await page.goto('./');
  await openHistoryEntry(page, 'legacy-note');
  await page.getByTestId('report-menu-open').click();
  await page.getByRole('button', { name: 'Заметки тренировки' }).click();
  const historical = page.getByTestId('note-item').filter({ hasText: 'Стрельба в дождь' });
  await expect(historical).toContainText('Условия: 30 м');
  await page.getByTestId('note-add').click();
  await page.getByTestId('note-body').fill('Болит голова');
  await page.getByTestId('note-save').click();
  await expect(historical).toBeVisible();
  const saved = (await readDiary(page)).entries[0].notes;
  expect(saved[0].conditionKey).toBe(conditionKey);
  expect(saved[1]).not.toHaveProperty('conditionKey');
});

test('training duration uses the first and last shot inputs, not opening or finishing', async ({ page }) => {
  const opened = '2026-12-05T09:00:00.000Z';
  await page.clock.setFixedTime(new Date(opened));
  await page.goto('./');
  await openTraining(page);
  const diary = async () => (await readDiary(page)).entries[0];
  const count = async () => (await diary()).practice.rounds.flatMap(round => round.series).flatMap(series => series.shots).length;
  await page.clock.setFixedTime(new Date('2026-12-07T01:00:00Z'));
  await page.getByRole('button', { name: 'Отметить промах' }).click();
  await expect.poll(count).toBe(1);
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  await expect.poll(count).toBe(0);
  const firstRetained = '2026-12-08T02:00:00.000Z';
  await page.clock.setFixedTime(new Date(firstRetained));
  await page.getByTestId('target').click();
  await expect.poll(count).toBe(1);
  await page.clock.setFixedTime(new Date('2026-12-08T02:02:00Z'));
  await page.getByRole('button', { name: 'Отметить промах' }).click();
  await expect.poll(count).toBe(2);
  await page.clock.setFixedTime(new Date('2026-12-08T08:02:00Z'));
  await page.getByRole('button', { name: 'Завершить тренировку' }).click();
  await page.getByTestId('training-confirm').click();
  await expect(page.getByTestId('report-training-time')).toHaveText('2 мин');
  await expect(page.getByTestId('report-training-start')).toHaveAttribute('datetime', firstRetained);
  const saved = await diary();
  expect(saved).toMatchObject({ createdAt: opened, startedAt: firstRetained,
    trainingTime: { endedAt: '2026-12-08T02:02:00.000Z', closedMs: 120_000 } });
  for (const shot of saved.practice.rounds.flatMap(round => round.series).flatMap(series => series.shots)) {
    expect(shot).not.toHaveProperty('timing');
  }
});

test('training duration survives reload and continuation excludes the time after completion', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-11T10:00:00Z'));
  await page.goto('./');
  await openTraining(page);
  await page.getByTestId('target').click();
  await page.clock.setFixedTime(new Date('2026-11-11T10:01:00Z'));
  await page.getByRole('button', { name: 'Отметить промах' }).click();
  await page.getByRole('button', { name: 'Завершить тренировку' }).click();
  await page.getByTestId('training-confirm').click();
  await expect(page.getByTestId('report-result').getByTestId('report-training-time')).toHaveText('1 мин');
  await expect(page.getByTestId('report-training-start')).toHaveAttribute('datetime', '2026-11-11T10:00:00.000Z');
  await page.reload();
  await openHistoryEntry(page);
  await expect(page.getByTestId('report-training-time')).toHaveText('1 мин');
  await page.clock.setFixedTime(new Date('2026-11-11T11:00:00Z'));
  await page.getByTestId('session-resume').click();
  await expect(page.getByRole('dialog', { name: 'Продолжить тренировку?' })).toBeVisible();
  await page.getByTestId('session-resume-confirm').click();
  await page.clock.setFixedTime(new Date('2026-11-11T11:02:00Z'));
  await page.getByTestId('target').click();
  await page.getByRole('button', { name: 'Завершить тренировку' }).click();
  await page.getByTestId('training-confirm').click();
  await expect(page.getByTestId('report-training-time')).toHaveText('3 мин');
  await expect(page.getByTestId('report-training-start')).toHaveAttribute('datetime', '2026-11-11T10:00:00.000Z');
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByTestId('open-profile').click();
  await expect(page.getByTestId('shooting-hours-total')).toHaveText('3 мин');
  await page.getByRole('button', { name: 'Изменить базу часов стрельбы' }).click();
  await page.getByLabel('Часы', { exact: true }).fill('2');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByTestId('shooting-hours-total')).toHaveText('2 ч 3 мин');
  await page.reload();
  await page.getByTestId('open-profile').click();
  await expect(page.getByTestId('shooting-hours-total')).toHaveText('2 ч 3 мин');
  await page.getByTestId('assigned-open').click();
  await page.getByTestId('assigned-add').click();
  await page.getByTestId('assigned-discipline').click();
  await page.getByRole('dialog', { name: 'Дисциплина', exact: true }).locator('[data-choice-value="barebow"]').click();
  await page.getByTestId('assigned-category').click();
  await page.getByRole('button', { name: 'Мужчины', exact: true }).click();
  await page.getByTestId('assigned-level').click();
  await page.getByRole('button', { name: 'III', exact: true }).click();
  await page.getByTestId('assigned-current').check();
  await page.getByTestId('assigned-save').click();
  await expect(page.getByTestId('assigned-list-sheet')).toContainText('КЛб (М) · III');
  await page.reload();
  await page.getByTestId('open-profile').click();
  await expect(page.getByTestId('assigned-summary')).toContainText('III');
});

test('series notes survive reload and are searchable in history', async ({ page }) => {
  await page.goto('./');
  await openTraining(page);
  await page.getByTestId('target').click();
  await page.getByRole('button', { name: 'Завершить тренировку' }).click();
  await page.getByTestId('training-confirm').click();
  await page.locator('[data-testid^="report-end-"]').first().click();
  await page.getByRole('button', { name: 'Заметки серии' }).click();
  await page.getByTestId('note-add').click();
  await page.getByTestId('note-body').fill('Плечо расслаблено');
  await page.getByTestId('note-tags').fill('Техника, Стойка');
  await page.getByTestId('note-save').click();
  await expect(page.getByTestId('note-item')).toContainText('Плечо расслаблено');
  await page.reload();
  await page.getByTestId('nav-history').click();
  await page.getByRole('searchbox', { name: 'Найти тренировку' }).fill('стойка');
  await expect(page.locator('[data-testid^="session-"]')).toHaveCount(1);
  await page.locator('[data-testid^="session-"]').first().click();
  await page.locator('[data-testid^="report-end-"]').first().click();
  await page.getByRole('button', { name: 'Заметки серии' }).click();
  await expect(page.getByTestId('note-item')).toContainText('Плечо расслаблено');
});


test('light home groups dates and averages on a translucent chart', async ({ browser, baseURL }) => {
  const entries = [1, 2, 3].map((day, index) => {
    const localDate = `2026-0${index === 0 ? 1 : 2}-0${day}`;
    const date = localDate + 'T11:00:00Z';
    const practice = completePractice(appendShot(emptyPractice(), { code: '10', points: 10, point: { x: 0, y: 0 } }), date);
    return { id: 'light-surface-' + index, startedAt: date, localDate, practice };
  });
  for (const themeAccent of [ACCENT_PRESETS[2].hex, ACCENT_PRESETS[4].hex, ACCENT_PRESETS[0].hex, '#ffffff', '#112954']) {
    const page = await browser.newPage({ baseURL, viewport: { width: 360, height: 800 } });
    try {
      await page.addInitScript(({ entries, preferences }) => {
        localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries }));
        localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences }));
      }, { entries, preferences: { ...DEFAULT_PREFERENCES, onboardingSeen: true, themeMode: 'light', themeAccent } });
      await page.goto('./');
      const root = page.locator('html');
      const palette = themeAccentProperties(themeAccent);
      await expect(root).toHaveAttribute('data-theme-appearance', 'light');
      const surface = page.getByTestId('home-week');
      await expect(surface).toHaveCSS('background-image', /^linear-gradient\(.*rgba\(255, 255, 255/);
      await expect(surface).not.toHaveCSS('box-shadow', 'none');
      await expect(root).toHaveCSS('background-color', rgbCss(palette['--app-bg-light']));
      expect(Math.max(...palette['--app-bg-light'].slice(1).match(/../g)!.map(x => parseInt(x, 16)))).toBeLessThan(242);
      await expect(page.getByTestId('home-start-training')).toHaveCSS('background-color', rgbCss(palette['--accent-light']));
      await expect(page.getByTestId('home-start-training')).toHaveCSS('color', rgbCss(palette['--on-accent-light']));
      await expect(page.locator('.journal-shell')).toHaveCSS('background-image', /^radial-gradient/);
      const geometry = await surface.evaluate(node => ({
        dateTop: node.querySelector('time')!.getBoundingClientRect().top,
        scoreBottom: node.querySelector('strong')!.getBoundingClientRect().bottom,
        innerOverflow: node.scrollWidth - node.clientWidth,
      }));
      expect(geometry.scoreBottom).toBeLessThanOrEqual(geometry.dateTop);
      expect(geometry.innerOverflow).toBeLessThanOrEqual(1);
      if (themeAccent === ACCENT_PRESETS[2].hex) await page.screenshot({ path: '../.tools/light-home-polish.png' });
    } finally { await page.close(); }
  }
});

for (const kind of ['rank', 'record'] as const) {
  test(`home ${kind} shows exercise context only after opening details`, async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-22T10:00:00Z'));
    const conditions = { ...DEFAULT_CONDITIONS, distanceMeters: 18, targetDiameterMm: 400,
      targetProfileId: 'wa-indoor-outer-v1', equipment: { id: 'kit', name: 'Комплект',
        bow: { name: 'Лук', category: 'barebow' }, arrows: { name: 'Стрелы', diameterMm: 6 } } };
    const recent = { id: 'recent-context', localDate: '2026-12-21', startedAt: '2026-12-21T10:00:00Z',
      practice: { ...emptyPractice(), savedAt: '2026-12-21T11:00:00Z', nextId: 40, roundRule: { unit: 'arrows', limit: 60 },
        rounds: [{ id: 1, series: Array.from({ length: 10 }, (_, index) => ({
          id: index + 2, conditions, plannedCount: 6,
          shots: Array.from({ length: 6 }, (_, shot) => {
            const points = index * 6 + shot < 39 ? 9 : 8;
            return { points, code: String(points), point: { x: (10.5 - points) / 10, y: 0 } };
          }),
        })) }] } };
    const older = { ...recent, id: 'older-context', localDate: '2026-12-20', startedAt: '2026-12-20T10:00:00Z',
      practice: { ...recent.practice, savedAt: '2026-12-20T11:00:00Z', rounds: recent.practice.rounds.map(round => ({
        ...round, series: round.series.map(series => ({
          ...series, shots: series.shots.map(shot => ({ ...shot, points: 7, code: '7', point: { x: .35, y: 0 } })),
        })),
      })) } };
    await page.addInitScript(({ entries, preferences }) => {
      localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries }));
      localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences }));
    }, { entries: kind === 'rank' ? [recent] : [older, recent],
      preferences: { ...DEFAULT_PREFERENCES, onboardingSeen: true, rankCategory: 'female', averageHundredths: false, themeMode: kind === 'rank' ? 'dark' : 'light' } });
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto('./');
    const card = page.getByTestId('home-insight');
    const details = page.getByTestId('home-insight-detail');
    await expect(card).toHaveAttribute('data-kind', kind);
    await expect(card).not.toContainText('18 м');
    await expect(card).toContainText(kind === 'rank' ? 'До норматива' : 'Рекорд');
    await expect(card).toContainText(/\d+ оч\./);
    if (kind === 'rank') {
      await expect(card).not.toContainText('519/534');
      await expect(card.locator('.home-insight-rank-score > *')).toHaveText(['15 оч.', '+0,25 к среднему']);
      await expect(card.locator('.home-insight-measure')).toHaveCount(0);
      for (const width of [393, 320]) {
        await page.setViewportSize({ width, height: 852 });
        const [points, average] = await card.locator('.home-insight-rank-score > *').evaluateAll(nodes =>
          nodes.map(node => node.getBoundingClientRect()));
        expect(average.left).toBeGreaterThan(points.right);
        expect(average.top).toBeLessThan(points.bottom);
        expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      }
    }
    await card.click();
    await expect(details).toBeVisible();
    await expect(details).toContainText('18 м');
    await expect(details).toContainText(/\d+ стрел/);
    await expect(details).toContainText(kind === 'rank' ? '519/534' : '519/600');
    if (kind === 'rank') {
      await expect(details.locator('.home-insight-rank-score > *')).toHaveText(['15 оч.', '+0,25 к среднему']);
      for (const width of [320, 393]) {
        await page.setViewportSize({ width, height: 852 });
        const [score, points, average] = await details.locator('dl > div:first-child dd, .home-insight-rank-score > *')
          .evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()));
        expect(points.top).toBeCloseTo(score.top, 0);
        expect(average.top).toBeGreaterThanOrEqual(points.bottom);
        expect(average.right).toBeLessThanOrEqual(width);
      }
      await page.touchscreen.tap(20, 40);
      await expect(details).toBeHidden();
      await card.click();
      await expect(details).toBeVisible();
    }
    const open = details.getByRole('button', { name: 'Открыть тренировку' });
    const button = await open.boundingBox();
    const metrics = await details.locator('dl').boundingBox();
    expect(button!.y - (metrics!.y + metrics!.height)).toBeGreaterThanOrEqual(15);
    expect(button!.width).toBeCloseTo(metrics!.width, 0);
    await open.click();
    await expect(page.getByTestId('report-screen')).toBeVisible();
  });
}

for (const width of [320, 390]) {
  test(`pinch scales recent practice through intermediate windows at ${width}`, async ({ page, context, browserName }) => {
    test.skip(browserName !== 'chromium', 'Two-finger input uses Chromium CDP');
    const entries = Array.from({ length: 24 }, (_, i) => {
      const date = new Date(Date.UTC(2026, 0, 1 + i * 5, 11)).toISOString();
      let practice = emptyPractice();
      for (const points of [7 + i % 3, 9, 8 + i % 2]) {
        practice = appendShot(practice, { points, code: String(points), point: { x: .2, y: 0 } });
      }
      return { id: `zoom-${i}`, title: `Тренировка ${i + 1}`, startedAt: date, practice: completePractice(practice, date) };
    });
    await page.addInitScript(({ entries, preferences }) => {
      localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries }));
      localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences }));
    }, { entries, preferences: { ...DEFAULT_PREFERENCES, onboardingSeen: true, animations: false, themeMode: width === 320 ? 'dark' : 'light' } });
    await page.setViewportSize({ width, height: 740 });
    await page.goto('./');
    const card = page.getByTestId('home-week');
    const plot = card.locator('.journal-timeline-plot');
    const viewport = page.getByTestId('home-practice-viewport');
    const points = page.getByTestId('home-practice-session');
    const cells = () => viewport.evaluate(el => Math.round(el.clientWidth / el.querySelector('li')!.getBoundingClientRect().width));
    const touch = await context.newCDPSession(page);
    const pinch = async (start: number, end: number) => {
      const rect = (await viewport.boundingBox())!;
      const pair = (gap: number) => [-1, 1].map((side, id) => ({
        id, x: rect.x + rect.width / 2 + side * gap / 2, y: rect.y + rect.height / 2,
      }));
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pair(start) });
      for (const gap of [(start + end) / 2, end]) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pair(gap) });
      }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await expect(points).toHaveCount(24);
    const share = () => card.locator('.journal-timeline-frame').evaluate(el =>
      Number(getComputedStyle(el).getPropertyValue('--visible-share')));
    const track = () => card.locator('h2').evaluate(el => getComputedStyle(el, '::after').backgroundSize);
    const initial = await cells();
    expect(initial).toBe(width === 320 ? 4 : 6);
    const height = await card.evaluate(el => el.offsetHeight);
    expect(await share()).toBeCloseTo(initial / 24, 2);
    const detailTrack = await track();
    await card.screenshot({ path: `../artifacts/design/zoom-detail-${width}.png` });
    await pinch(180, 90);
    await expect.poll(cells).toBe(initial * 2);
    expect(await share()).toBeCloseTo(initial / 12, 2);
    expect(await track()).not.toBe(detailTrack);
    await expect(plot).toHaveAttribute('data-zoom', 'overview');
    await expect(plot.locator('strong')).toHaveCount(0);
    await expect(plot.locator('.practice-axis span')).toHaveCount(3);
    await expect(points.last()).toBeInViewport();
    const dates = plot.locator('time');
    expect(await dates.count()).toBeGreaterThanOrEqual(2);
    expect(await dates.count()).toBeLessThan(initial * 2);
    await card.screenshot({ path: `../artifacts/design/zoom-overview-${width}.png` });
    await pinch(150, 100);
    await expect.poll(cells).toBe(initial * 3);
    await expect(plot).toHaveAttribute('data-zoom', 'overview');
    const ticks = plot.locator('.practice-axis span');
    const averages = await ticks.allTextContents();
    await card.getByRole('button', { name: 'Очки', exact: true }).click();
    await expect(ticks).toHaveText(averages);
    await expect.poll(cells).toBe(initial * 3);
    await pinch(180, 70);
    await expect(plot).toHaveAttribute('data-zoom', 'history');
    await expect(plot.locator('line')).toHaveCount(23);
    await expect(plot.locator('line[stroke-dasharray]')).toHaveCount(0);
    await expect(ticks).toHaveText(['9', '8,5', '8']);
    expect(await share()).toBe(1);
    await expect(card.locator('h2')).toHaveCSS('display', 'flex');
    await expect(points.first()).toBeInViewport();
    await expect(points.last()).toBeInViewport();
    await expect(plot.locator('.practice-axis small')).toHaveText(['янв', 'февр', 'март', 'апр']);
    await expect(plot.locator('strong')).toHaveCount(0);
    await card.screenshot({ path: `../artifacts/design/zoom-history-${width}.png` });
    expect(await card.evaluate(el => el.offsetHeight)).toBe(height);
    await pinch(80, 160);
    await expect.poll(cells).toBe(12);
    await expect(points.nth(12)).toBeInViewport();
    expect(await share()).toBeCloseTo(.5, 2);
    const frame = card.locator('.journal-timeline-frame');
    expect(await frame.evaluate(el => Number(getComputedStyle(el).getPropertyValue('--position')))).toBeCloseTo(.5, 1);
    await pinch(60, 190);
    await expect.poll(cells).toBe(initial);
    await expect(plot.locator('.practice-axis')).toHaveCount(0);
    expect(await track()).toBe(detailTrack);
    await expect(points.nth(12).locator('strong')).toHaveText('24/30');
    const target = points.nth(12);
    await target.hover();
    const cursor = await target.evaluate(el => el.getBoundingClientRect().left + el.clientWidth / 2);
    const pageScroll = await page.locator('.journal-content').evaluate(el => el.scrollTop);
    await page.mouse.wheel(0, 100);
    await expect.poll(cells).toBeGreaterThan(initial);
    await expect(plot).toHaveAttribute('data-zoom', 'overview');
    expect(await target.evaluate((el, x) => {
      const rect = el.getBoundingClientRect();
      return rect.left <= x && x <= rect.right;
    }, cursor)).toBe(true);
    await page.mouse.wheel(0, 900);
    await expect(plot).toHaveAttribute('data-zoom', 'history');
    expect(await share()).toBe(1);
    await page.mouse.wheel(0, -900);
    await expect.poll(cells).toBe(initial);
    expect(await page.locator('.journal-content').evaluate(el => el.scrollTop)).toBe(pageScroll);
    await points.nth(12).tap();
    await expect(page.getByRole('heading', { name: 'Тренировка 13' })).toBeVisible();
  });
}
