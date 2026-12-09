import { readStoredJournal } from './stored-journal.ts';
import { expect, test } from '@playwright/test';
import { DATA_KEYS } from '../src/app-storage.ts';
import { appendShot, completePractice, emptyPractice } from '../src/practice.ts';
import { ACCENT_PRESETS, themeAccentProperties } from '../src/web-theme.ts';
import { createWebArchive } from '../src/web-archive.ts';
import { openSettingsCategory } from './journal-navigation.ts';

test.use({ storageState: { cookies: [], origins: [] } });

test('first launch previews preferences, saves only on the last step and reopens without losing them', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto('./');
  await page.getByTestId('onboard-start').click();
  const wizard = page.getByTestId('onboard-preferences');
  const next = wizard.getByTestId('onboard-next-step');
  const average = wizard.getByTestId('onboard-average-example');
  const root = page.locator('html');
  const card = wizard.getByRole('region', { name: 'Пример карточки тренировки' });
  const cardBackground = () => card.evaluate(node => getComputedStyle(node).backgroundColor);
  await expect(root).toHaveAttribute('data-theme-appearance', 'dark');
  await expect(card).toHaveAttribute('data-score-outline', 'true');
  const darkBackground = await cardBackground();
  await expect(wizard.getByTestId('setting-system-scale')).toHaveCount(0);
  await wizard.getByTestId('appearance-toggle').click();
  await expect(root).toHaveAttribute('data-theme-appearance', 'light');
  await expect.poll(cardBackground).not.toBe(darkBackground);
  await wizard.getByTestId('setting-color-training-borders').click();
  await expect(card).not.toHaveAttribute('data-score-outline');
  await expect(wizard.getByTestId('accent-editor')).toHaveAttribute('aria-expanded', 'false');
  await wizard.getByTestId('accent-editor').click();
  await wizard.getByRole('button', { name: 'Ввести HEX' }).click();
  await wizard.getByRole('textbox', { name: 'HEX' }).fill('#112954');
  const action = () => root.evaluate(node => node.style.getPropertyValue('--action'));
  await expect.poll(action).toBe('#112954');
  await wizard.getByRole('textbox', { name: 'HEX' }).fill('#bad');
  await expect(wizard.getByRole('textbox', { name: 'HEX' })).toHaveAttribute('aria-invalid', 'true');
  expect(await action()).toBe('#112954');
  await wizard.getByTestId('style-pop').click();
  await expect.poll(action).toBe(ACCENT_PRESETS[4].hex);
  await next.click();
  await wizard.getByTestId('setting-aim-speed').fill('105');
  await next.click();
  await page.keyboard.press('Escape');
  await expect(wizard.getByTestId('setting-aim-speed')).toHaveValue('105');
  await next.click();
  const motion = wizard.getByTestId('onboard-motion-demo');
  await wizard.getByRole('button', { name: 'Повторить серию' }).click();
  await expect(motion).toHaveAttribute('data-flight', 'false');
  await expect(motion).toHaveAttribute('data-celebration', 'false');
  await next.click();
  await expect(wizard.getByTestId('onboard-achievement-example')).toHaveAttribute('data-mode', 'immediate');
  const selectMode = async (label: string) => {
    await wizard.getByTestId('setting-achievement-notices').click();
    await page.getByRole('dialog', { name: 'Уведомления о достижениях' }).getByRole('button', { name: label }).click();
  };
  await selectMode('Выключены');
  await expect(wizard.getByTestId('onboard-achievement-example')).toHaveText('Баннеры скрыты');
  await selectMode('После выхода из ввода');
  await expect(wizard.getByTestId('onboard-achievement-example')).toContainText('Появится после выхода из ввода');
  const fatigue = wizard.getByTestId('onboard-fatigue-warning');
  await expect(fatigue).toBeVisible();
  await wizard.getByRole('switch', { name: 'Признаки утомления' }).click();
  await expect(fatigue).toHaveCount(0);
  await expect(wizard.getByRole('img', { name: /Ранние попадания/ })).toBeVisible();
  await next.click();
  await expect(average).toHaveText('8,3');
  await wizard.getByRole('switch', { name: 'Средний до сотых' }).click();
  await expect(average).toHaveText('8,35');
  const spread = wizard.getByTestId('onboard-spread-demo');
  await expect(spread).toContainText('Разброс RMS · 102,0 мм');
  await expect(spread.locator('circle.onboard-group-measure')).toHaveCount(1);
  await wizard.getByTestId('setting-maximum-spread').click();
  await expect(spread).toContainText('Макс. разброс · 240,0 мм');
  await expect(spread.locator('line.onboard-group-measure')).toHaveCount(1);
  await wizard.getByRole('button', { name: 'Категория нормативов' }).click();
  await page.getByRole('dialog', { name: 'Категория нормативов' }).locator('[data-choice-value="female"]').click();
  expect((await readStoredJournal(page)).diary).toBeNull();
  await next.click();
  await expect(wizard.getByTestId('setting-keep-awake')).toBeChecked();
  await expect(wizard.getByTestId('setting-training-lock-screen')).toHaveCount(0);
  await expect(wizard.getByRole('switch', { name: 'Уведомления об обновлениях' })).toHaveCount(0);
  await wizard.getByTestId('onboard-save-preferences').click();
  await expect(page.getByTestId('start-training')).toBeVisible();
  const { records, diary } = await readStoredJournal(page);
  expect(diary?.entries ?? []).toHaveLength(0);
  await expect.poll(async () => (await readStoredJournal(page)).diary?.achievementLedger?.grants.map(grant => grant.id)).toEqual(['APP11']);
  expect(JSON.parse(records['app.fableshot.training-preferences.v1']!).preferences).toMatchObject({
    themeAccent: ACCENT_PRESETS[4].hex, themeMode: 'light', colorTrainingBorders: false, aimSpeedPercent: 105,
    fatigueWarnings: false, averageHundredths: true, maximumSpread: true, showAchievementsDuringInput: false,
    onboardingSeen: true, rankCategory: 'female',
  });
  await page.reload();
  await expect.poll(action).toBe(ACCENT_PRESETS[4].hex);
  await page.getByTestId('open-settings').click();
  await openSettingsCategory(page, 'help', 'help-onboarding-wizard');
  await page.getByTestId('help-onboarding-wizard').click();
  await wizard.getByTestId('accent-editor').click();
  await wizard.getByTestId('style-minimal').click();
  await expect.poll(action).toBe(ACCENT_PRESETS[3].hex);
  await next.click();
  await expect(wizard.getByTestId('setting-aim-speed')).toHaveValue('105');
  for (let step = 1; step < 4; step++) await next.click();
  await expect(average).toHaveText('8,35');
  await wizard.getByRole('switch', { name: 'Средний до сотых' }).click();
  await wizard.getByRole('button', { name: 'Отмена', exact: true }).click();
  await expect(page.getByTestId('help-onboarding-wizard')).toBeVisible();
  await expect.poll(action).toBe(ACCENT_PRESETS[4].hex);
  expect(JSON.parse((await readStoredJournal(page)).records['app.fableshot.training-preferences.v1']!).preferences.averageHundredths).toBe(true);
});

test('skipping the whole wizard keeps saved preferences and skips first-run onboarding on reload', async ({ page }) => {
  await page.goto('./');
  await page.getByTestId('onboard-start').click();
  await page.getByTestId('accent-editor').click();
  await page.getByTestId('style-pop').click();
  await page.getByTestId('appearance-toggle').click();
  await page.getByTestId('onboard-skip-preferences').click();
  await expect(page.getByTestId('start-training')).toBeVisible();
  expect(await page.locator('html').evaluate(node => node.style.getPropertyValue('--action'))).toBe(ACCENT_PRESETS[0].hex);
  const { records } = await readStoredJournal(page);
  const { preferences } = JSON.parse(records['app.fableshot.training-preferences.v1']!);
  expect(preferences.onboardingSeen).toBe(true);
  expect(preferences.themeAccent).toBeUndefined();
  expect((await readStoredJournal(page)).diary).toBeNull();
  await page.reload();
  await expect(page.getByTestId('onboarding-screen')).toHaveCount(0);
});

test('touch lens uses the draft magnification and speed without recording the example', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Touch gestures use Chrome DevTools.');
  await page.goto('./');
  await page.getByTestId('onboard-start').click();
  await page.getByTestId('onboard-next-step').click();
  const preview = page.getByTestId('lens-settings-preview');
  const target = preview.getByTestId('target');
  const lens = preview.getByTestId('lens');
  const zoom = page.getByTestId('setting-lens-zoom');
  const speed = page.getByTestId('setting-aim-speed');
  const cdp = await page.context().newCDPSession(page);
  async function aim() {
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [center] });
    await expect(lens.locator('strong')).toHaveText('10');
    return { center, radius: Math.min(box.width, box.height) * .44 };
  }
  const finishAim = () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const pixel = (offset: number) => lens.locator('canvas').evaluate((canvas: HTMLCanvasElement, distance) => {
    const scale = canvas.width / canvas.getBoundingClientRect().width;
    return Array.from(canvas.getContext('2d')!.getImageData(Math.round(canvas.width / 2 + distance * scale),
      Math.round(canvas.height / 2), 1, 1).data.slice(0, 3));
  }, offset);
  await zoom.fill('150');
  const normal = await aim();
  expect(await pixel(normal.radius * .55)).toEqual([228, 76, 67]);
  await finishAim();
  await zoom.fill('600');
  await speed.fill('20');
  await page.getByTestId('setting-slow-aim-on-ring').click();
  await expect(target).toHaveAttribute('data-slow-aim', 'false');
  const slow = await aim();
  await expect(lens).toHaveAttribute('data-lens-zoom', '600');
  expect(await pixel(slow.radius * .55)).toEqual([244, 206, 68]);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: slow.center.x + slow.radius * .16, y: slow.center.y }] });
  await expect(lens.locator('strong')).toHaveText('10');
  await finishAim();
  await speed.fill('150');
  const fast = await aim();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: fast.center.x + fast.radius * .16, y: fast.center.y }] });
  await expect(lens.locator('strong')).not.toHaveText('10');
  await finishAim();
  await page.getByTestId('onboard-skip-step').click();
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await expect(zoom).toHaveValue('375');
  await expect(speed).toHaveValue('40');
  await expect(target).toHaveAttribute('data-slow-aim', 'true');
  for (let step = 1; step < 5; step++) await page.getByTestId('onboard-next-step').click();
  await page.getByTestId('onboard-save-preferences').click();
  await expect(page.getByTestId('start-training')).toBeVisible();
  const { diary, records } = await readStoredJournal(page);
  expect(diary).toBeNull();
  const saved = JSON.parse(records['app.fableshot.training-preferences.v1']!).preferences;
  expect(saved.aimSpeedPercent).toBeUndefined();
  expect(saved.lensZoomPercent).toBeUndefined();
  expect(saved.slowAimOnRing).toBeUndefined();
});

test('animation master and reduced motion gate the preview and retain both child choices', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('./');
  await page.getByTestId('onboard-start').click();
  await page.getByTestId('onboard-next-step').click();
  await page.getByTestId('onboard-next-step').click();
  const replay = page.getByRole('button', { name: 'Повторить серию' });
  const demo = page.getByTestId('onboard-motion-demo');
  const animations = page.getByTestId('setting-animations');
  const flight = page.getByTestId('setting-score-flight');
  const celebration = page.getByTestId('setting-celebration-effects');
  await replay.click();
  await expect(demo).toHaveAttribute('data-flight', 'true');
  await expect(demo).toHaveAttribute('data-celebration', 'true');
  await expect(demo.locator('.onboard-motion-flight')).toHaveCSS('animation-name', 'onboard-score-flight');
  await flight.click();
  await animations.click();
  await expect(flight).toBeDisabled();
  await expect(flight).not.toBeChecked();
  await expect(celebration).toBeDisabled();
  await expect(celebration).toBeChecked();
  await replay.click();
  await expect(demo).toHaveAttribute('data-flight', 'false');
  await expect(demo).toHaveAttribute('data-celebration', 'false');
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'on');
  await animations.click();
  await replay.click();
  await expect(demo).toHaveAttribute('data-flight', 'false');
  await expect(demo).toHaveAttribute('data-celebration', 'true');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(demo).toHaveAttribute('data-celebration', 'false');
  expect((await readStoredJournal(page)).diary).toBeNull();
});

test('first launch offers an isolated example and lets the user reopen it from settings', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByTestId('onboarding-screen')).toBeVisible();
  await expect(page.getByTestId('onboard-start')).toBeVisible();
  await expect(page.getByTestId('onboard-import')).toBeVisible();
  await page.getByTestId('onboard-example').click();
  await page.getByTestId('target').click();
  await expect(page.getByTestId('tutorial-shot-0')).toContainText(/10|X/);
  await page.getByTestId('tutorial-next').click();
  await page.getByTestId('tutorial-next').click();
  await page.getByTestId('tutorial-shot-0').click();
  await page.getByTestId('tutorial-miss').click();
  await page.getByTestId('tutorial-save').click();
  await expect(page.getByTestId('tutorial-shot-0')).toContainText('M');
  await page.getByTestId('tutorial-next').click();
  await page.getByTestId('tutorial-open-report').click();
  const report = page.getByTestId('tutorial-report');
  await expect(report.getByTestId('hit-map-hit')).toHaveCount(6);
  await report.getByTestId('hit-map-series').click();
  await page.getByRole('dialog', { name: 'Серия на карте' }).locator('[data-choice-value="2"]').click();
  await expect(report.getByTestId('hit-map-hit')).toHaveCount(3);
  await report.getByRole('button', { name: 'Распределение', exact: true }).click();
  await report.getByTestId('report-zone-10').locator('[data-zone="10"]').first().click();
  await expect(report.getByTestId('shot-distribution-reading')).toContainText('Оценка 10');
  await report.getByRole('button', { name: 'Выйти из примера' }).click();
  await expect(page.getByTestId('home-screen')).toBeVisible();
  expect((await readStoredJournal(page)).diary).toBeNull();
  await page.reload();
  await expect(page.getByTestId('home-screen')).toBeVisible();
  await page.getByTestId('open-settings').click();
  await openSettingsCategory(page, 'help', 'settings-onboarding');
  await page.getByTestId('settings-onboarding').click();
  await page.getByTestId('onboard-open-preferences').click();
  await expect(page.getByTestId('onboard-preferences')).toContainText('Внешний вид');
  for (let step = 0; step < 5; step++) await page.getByTestId('onboard-next-step').click();
  await page.getByTestId('onboard-save-preferences').click();
  await page.getByTestId('onboard-import').click();
  await expect(page.getByTestId('mytargets-import')).toBeVisible();
});

test('accent and explicit theme carry across journal tabs and first launch samples OS once', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto('./');
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-theme-appearance', 'dark');
  await expect.poll(async () => JSON.parse((await readStoredJournal(page)).records['app.fableshot.training-preferences.v1']!).preferences.themeMode).toBe('dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(root).toHaveAttribute('data-theme-appearance', 'dark');
  await page.reload();
  await expect(root).toHaveAttribute('data-theme-appearance', 'dark');
  await page.getByTestId('onboard-skip').click();
  expect(await root.evaluate(node => getComputedStyle(node).fontVariantNumeric)).toBe('tabular-nums');
  await page.getByTestId('open-settings').click();
  await openSettingsCategory(page, 'appearance', 'accent-editor');
  await page.getByTestId('accent-editor').click();
  const readPalette = () => root.evaluate(node => {
    const css = getComputedStyle(node);
    return Object.fromEntries(['app-bg', 'surface', 'raised', 'edge', 'accent', 'chart-series', 'progress-gain', 'tournament-gold']
      .map(key => [key, css.getPropertyValue('--' + key).trim()]));
  });
  const limeDark = await readPalette();
  const lavender = themeAccentProperties(ACCENT_PRESETS[4].hex);
  const expectedPalette = (mode: 'light' | 'dark') => Object.fromEntries(
    ['app-bg', 'surface', 'raised', 'edge', 'accent'].map(key => [key, lavender[`--${key}-${mode}`]]));
  await page.getByRole('radio', { name: 'Лаванда' }).click();
  await expect.poll(readPalette).toMatchObject({
    ...expectedPalette('dark'), 'chart-series': lavender['--accent-dark'],
    'progress-gain': limeDark['progress-gain'], 'tournament-gold': limeDark['tournament-gold'],
  });
  expect((await readPalette())['app-bg']).not.toBe(limeDark['app-bg']);
  await page.getByTestId('appearance-toggle').click();
  await expect.poll(readPalette).toMatchObject({ ...expectedPalette('light'), 'chart-series': lavender['--accent-light'] });
  const action = () => root.evaluate(node => getComputedStyle(node).getPropertyValue('--action').trim());
  await expect.poll(action).toBe(ACCENT_PRESETS[4].hex);
  await expect(root).toHaveAttribute('data-theme-appearance', 'light');
  await expect.poll(async () => JSON.parse((await readStoredJournal(page)).records['app.fableshot.training-preferences.v1']!).preferences.themeMode).toBe('light');
  await page.reload();
  for (const tab of ['home', 'history', 'progress', 'equipment']) {
    await page.getByTestId(`nav-${tab}`).click();
    await expect(root).toHaveAttribute('data-theme-appearance', 'light');
    expect(await action()).toBe(ACCENT_PRESETS[4].hex);
  }

  await page.getByTestId('open-settings').click();
  await openSettingsCategory(page, 'appearance', 'accent-editor');
  await expect(page.getByTestId('appearance-system')).toHaveCount(0);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(root).toHaveAttribute('data-theme-appearance', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveAttribute('data-theme-appearance', 'light');
  expect(await action()).toBe(ACCENT_PRESETS[4].hex);
});

test('a new installation can restore a FableShot archive directly from welcome', async ({ page }) => {
  const practice = completePractice(appendShot(emptyPractice(), { code: '10', points: 10, point: { x: 0, y: 0 } }), '2026-10-21T11:00:00Z');
  const diary = { version: 1, entries: [{ id: 'restored', startedAt: '2026-10-21T10:00:00Z', practice }] };
  const records = Object.fromEntries(DATA_KEYS.map(key => [key, key === DATA_KEYS[0] ? JSON.stringify(diary) : null]));
  const bytes = await createWebArchive(records, 'restore-test');
  await page.goto('./');
  await page.getByTestId('onboard-restore').click();
  await expect(page.getByTestId('archive-screen')).toBeVisible();
  await page.getByTestId('archive-file').setInputFiles({ name: 'from-old-phone.zip', mimeType: 'application/zip', buffer: Buffer.from(bytes) });
  await expect(page.getByTestId('archive-preview')).toContainText('Стрелы');
  expect((await readStoredJournal(page)).diary).toBeNull();
  await page.getByTestId('archive-restore').click();
  await page.getByTestId('archive-confirm-apply').click();
  await expect(page.getByTestId('home-screen')).toBeVisible();
  await page.getByTestId('nav-history').click();
  await expect(page.getByTestId('session-restored')).toBeVisible();
  expect((await readStoredJournal(page)).diary).toEqual(diary);
});
