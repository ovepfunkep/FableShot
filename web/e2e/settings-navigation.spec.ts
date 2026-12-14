import { readDiary, readStoredJournal } from './stored-journal.ts';
import { expect, test } from '@playwright/test';

test('About links to public privacy and offers a Sber transfer', async ({ page }) => {
  await page.goto('./');
  const homePolicy = page.getByTestId('home-screen').getByRole('link', { name: 'Политика конфиденциальности' });
  await expect(homePolicy).toHaveCount(0);
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-help').click();
  await page.getByTestId('settings-about').click();
  const aboutPolicy = page.getByRole('link', { name: 'Политика конфиденциальности' });
  await expect(aboutPolicy).toHaveAttribute('href', /\/privacy\.html$/);
  const policyHref = (await aboutPolicy.getAttribute('href'))!;
  const policyUrl = new URL(policyHref, page.url());
  expect(policyUrl.pathname).toBe('/FableShot/privacy.html');
  const policy = await page.request.get(policyUrl.href);
  expect(policy.status()).toBe(200);
  expect(await policy.text()).toContain('Резервные копии на Google Диске');
  const support = page.getByRole('link', { name: 'Поддержать через СБП' });
  await expect(support).toHaveAttribute('href', /^https:\/\/www\.sberbank\.ru\/ru\/choise_bank\?/);
});

test('motion settings keep the global toggle and omit the individual shot style', async ({ page }) => {
  await page.goto('./');
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-motion').click();
  await expect(page.getByText('Анимация попаданий', { exact: true })).toHaveCount(0);
  const animations = page.getByTestId('setting-animations');
  const flight = page.getByTestId('setting-score-flight');
  const effects = page.getByTestId('setting-celebration-effects');
  const vibration = page.getByTestId('setting-haptics');
  await flight.click();
  await expect(flight).not.toBeChecked();
  await expect(effects).toBeChecked();
  await animations.click();
  await expect(animations).not.toBeChecked();
  await expect(flight).toBeDisabled();
  await expect(effects).toBeDisabled();
  await vibration.click();
  await expect(vibration).toBeChecked();
  await page.reload();
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-motion').click();
  await expect(vibration).toBeChecked();
  await expect(effects).toBeDisabled();
  await animations.click();
  await expect(flight).toBeEnabled();
  await expect(flight).not.toBeChecked();
  await expect(effects).toBeEnabled();
  await expect(effects).toBeChecked();
});

test('lens controls share saved defaults and overrides with training conditions', async ({ page }) => {
  await page.goto('./');
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-training').click();
  const slider = page.getByTestId('setting-aim-speed');
  await expect(slider).toHaveValue('40');
  await expect(page.getByTestId('setting-lens-zoom')).toHaveValue('375');
  await slider.fill('100');
  await page.getByTestId('setting-lens-zoom').fill('500');
  await expect(page.getByText('5×', { exact: true })).toBeVisible();
  await page.reload();
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-training').click();
  await expect(page.getByTestId('setting-aim-speed')).toHaveValue('100');
  await expect(page.getByTestId('setting-lens-zoom')).toHaveValue('500');
  const back = page.getByRole('button', { name: 'Назад', exact: true });
  await back.click();
  await back.click();
  await page.getByTestId('home-start-training').click();
  await page.getByRole('button', { name: 'Переместить панель масштаба' }).click();
  await expect(page.getByTestId('setting-lens-zoom')).toHaveValue('500');
  await page.getByTestId('setting-lens-zoom').fill('300');
  await expect(page.getByText('3×', { exact: true })).toBeVisible();
  await page.reload();
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-training').click();
  await expect(page.getByTestId('setting-lens-zoom')).toHaveValue('300');
});

test('the settings target uses the selected lens magnification and aim speed without recording a practice', async ({ page }) => {
  await page.goto('./');
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-training').click();
  const preview = page.getByTestId('lens-settings-preview');
  const target = preview.getByTestId('target');
  await target.scrollIntoViewIfNeeded();
  const lens = preview.getByTestId('lens');
  const speed = page.getByTestId('setting-aim-speed');
  const zoom = page.getByTestId('setting-lens-zoom');
  async function startAim() {
    await target.scrollIntoViewIfNeeded();
    const { x, y, width, height } = (await target.boundingBox())!;
    const center = { x: x + width / 2, y: y + height / 2, radius: Math.min(width, height) * .44 };
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    await expect(lens.locator('strong')).toHaveText('10');
    return center;
  }
  function pixel(offset: number) {
    return lens.locator('canvas').evaluate((canvas: HTMLCanvasElement, distance) => {
      const scale = canvas.width / canvas.getBoundingClientRect().width;
      return Array.from(canvas.getContext('2d')!.getImageData(Math.round(canvas.width / 2 + distance * scale),
        Math.round(canvas.height / 2), 1, 1).data.slice(0, 3));
    }, offset);
  }
  await zoom.fill('150');
  await expect(page.getByText('1,5×', { exact: true })).toBeVisible();
  const first = await startAim();
  expect(await pixel(first.radius * .55)).toEqual([228, 76, 67]);
  await page.mouse.up();

  await zoom.fill('600');
  await speed.fill('20');
  await expect(page.getByText('6×', { exact: true })).toBeVisible();
  await expect(page.getByText('20%', { exact: true })).toBeVisible();
  const slow = await startAim();
  expect(await pixel(slow.radius * .55)).toEqual([244, 206, 68]);
  await page.mouse.move(slow.x + slow.radius * .16, slow.y);
  await expect(lens.locator('strong')).toHaveText('10');
  await page.mouse.up();

  await speed.fill('150');
  await expect(page.getByText('150%', { exact: true })).toBeVisible();
  const fast = await startAim();
  await page.mouse.move(fast.x + fast.radius * .16, fast.y);
  await expect(lens.locator('strong')).not.toHaveText('10');
  await page.mouse.up();
  expect((await readStoredJournal(page)).diary?.entries ?? []).toHaveLength(0);
});

test('settings show eight categories and Back returns to the category list', async ({ page }) => {
  await page.goto('./');
  await page.getByTestId('open-settings').click();
  const settings = page.getByTestId('settings-screen');
  await expect(settings).toHaveAttribute('data-section', 'root');
  await expect(settings.getByRole('navigation', { name: 'Разделы настроек' }).getByRole('button')).toHaveText([
    'Внешний вид', 'Ввод попаданий', 'Анимации и отклик', 'Уведомления и подсказки', 'Статистика',
    'Поведение приложения', 'Данные и резервные копии', 'Помощь',
  ]);
  await expect(page.getByTestId('settings-version')).toHaveCount(0);
  await page.getByTestId('settings-help').click();
  await page.getByTestId('settings-about').click();
  await expect(page.getByTestId('settings-version')).toBeVisible();
  await expect(page.getByRole('link', { name: 'GitHub' })).toHaveAttribute('href', 'https://github.com/ovepfunkep/FableShot');
  await page.getByText('Благодарности', { exact: true }).click();
  await expect(page.getByText(/Тябина Алексея Владимировича/)).toBeVisible();
  await expect(page.getByText(/Попова Алексея/)).toBeVisible();
  await expect(page.getByText(/Вольные Стрелки/)).toBeVisible();
  await settings.getByRole('button', { name: 'Назад', exact: true }).click();
  await expect(settings).toHaveAttribute('data-section', 'help');
  await settings.getByRole('button', { name: 'Назад', exact: true }).click();
  for (const section of ['appearance', 'motion', 'training', 'notifications', 'statistics', 'behavior', 'data', 'help']) {
    await page.getByTestId(`settings-${section}`).click();
    await expect(settings).toHaveAttribute('data-section', section);
    await expect(page.getByTestId('settings-version')).toHaveCount(0);
    await expect(settings.getByRole('button', { name: 'Все настройки', exact: true })).toHaveCount(0);
    await settings.getByRole('button', { name: 'Назад', exact: true }).click();
    await expect(settings).toHaveAttribute('data-section', 'root');
  }
  await page.getByTestId('settings-motion').click();
  await expect(page.getByTestId('setting-animations')).toBeVisible();
  await expect(page.getByTestId('setting-hide-scores')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(settings).toHaveAttribute('data-section', 'root');
  await settings.getByRole('button', { name: 'Назад', exact: true }).click();
  await expect(page.getByTestId('home-screen')).toBeVisible();
});

test('turning off notices keeps earned previews and the help section opens the target lesson directly', async ({ page }) => {
  const diary = { version: 1, entries: [], achievementLedger: { epoch: 'settings-test', grants: [
    { id: 'APP08', scope: 'global', earnedAt: '2026-10-01T10:00:00Z', notifiedAt: '2026-10-01T10:00:00Z' },
  ] } };
  await page.addInitScript(diary => {
    const key = 'app.fableshot.practice-diary.v1';
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(diary));
  }, diary);
  await page.goto('./');
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-notifications').click();
  await page.getByTestId('setting-achievement-notices').click();
  await page.getByRole('button', { name: 'Выключены', exact: true }).click();
  await expect(page.getByTestId('setting-achievement-notices')).toContainText('Выключены');
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByTestId('open-profile').click();
  await expect(page.getByTestId('profile-achievements')).toContainText('У героя есть имя');
  await page.getByRole('button', { name: 'Все достижения', exact: true }).click();
  await page.getByTestId('achievements-earned').click();
  await expect(page.getByText('У героя есть имя', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-help').click();
  await page.getByTestId('help-tutorial').click();
  await expect(page.getByTestId('tutorial-screen')).toBeVisible();
  await expect(page.getByTestId('onboarding-screen')).toHaveCount(0);
  await page.getByTestId('tutorial-exit').click();
  expect(await readDiary(page)).toEqual(diary);
});

test('secondary shaft guide is scoped to the current practice and does not change scoring', async ({ page }) => {
  await page.goto('./');
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-training').click();
  await expect(page.getByTestId('setting-lens-shaft-guide')).toHaveCount(0);
  const back = page.getByRole('button', { name: 'Назад', exact: true });
  await back.click();
  await back.click();
  await page.getByTestId('home-start-training').click();
  const training = page.getByTestId('training-screen');
  const target = training.getByTestId('target');
  const lens = training.getByTestId('lens');
  async function aim(expectedScale: string) {
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2 + Math.min(box.width, box.height) * .055, box.y + box.height / 2);
    await page.mouse.down();
    await expect(lens).toHaveAttribute('data-shaft-guide-scale', expectedScale);
    const score = await lens.locator('strong').innerText();
    await page.mouse.up();
    return score;
  }
  async function conditions() {
    await page.getByRole('button', { name: 'Условия тренировки', exact: true }).click();
    await expect(page.getByTestId('conditions-reduced-target')).toBeHidden();
    await page.getByTestId('conditions-advanced').click();
    await page.getByTestId('conditions-reduced-target').click();
    await expect(page.getByTestId('setting-lens-shaft-guide')).toBeVisible();
  }
  const baseline = await aim('1');
  await conditions();
  const toggle = page.getByTestId('setting-lens-shaft-guide');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(page.getByTestId('lens-guide-scale')).toHaveText('180%');
  await page.getByTestId('lens-guide-actual').fill('7,5');
  await expect(page.getByTestId('lens-guide-scale')).toHaveText('240%');
  await page.getByRole('button', { name: 'Вручную', exact: true }).click();
  await page.getByTestId('lens-guide-slider').fill('325');
  await expect(page.getByTestId('lens-guide-percent')).toHaveValue('325');
  await page.getByTestId('lens-guide-percent').fill('280');
  await expect(page.getByTestId('lens-guide-slider')).toHaveValue('280');
  await page.getByTestId('lens-guide-apply').click();
  await expect(page.getByTestId('conditions-reduced-target')).toContainText('280%');
  await page.getByTestId('start-training').click();
  await expect(training).toBeVisible();
  expect(await aim('2.8')).toBe(baseline);
  const diary = await readDiary(page);
  expect(diary.entries[0].practice.lensShaftGuide?.manualPercent).toBe(280);
  expect(diary.lastSetup?.conditions).not.toHaveProperty('lensShaftGuide');
  await page.reload();
  await page.getByTestId('home-start-training').click();
  await conditions();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('lens-guide-percent')).toHaveValue('280');
  await toggle.click();
  await page.getByTestId('lens-guide-apply').click();
  await page.getByTestId('start-training').click();
  await expect(training).toBeVisible();
  expect(await aim('1')).toBe(baseline);
});

for (const colorScheme of ['dark', 'light'] as const) {
  test('field captions stay above conditions and memo text · ' + colorScheme, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await page.emulateMedia({ colorScheme });
    await page.goto('./');
    await expect(page.locator('html')).toHaveAttribute('data-theme-appearance', colorScheme);
    await page.getByTestId('home-start-training').click();
    await page.getByRole('button', { name: 'Условия тренировки', exact: true }).click();
    for (const field of ['distance-field', 'diameter-field']) {
      const input = page.getByTestId(field);
      await expect(input).toBeVisible();
      const geometry = await input.evaluate(node => {
        const caption = node.parentElement!.querySelector('span')!;
        return { bottom: caption.getBoundingClientRect().bottom, middle: node.getBoundingClientRect().top + node.getBoundingClientRect().height / 2 };
      });
      expect(geometry.bottom).toBeLessThan(geometry.middle);
    }
    await page.getByTestId('conditions-advanced').click();
    await page.getByTestId('conditions-reduced-target').click();
    const sheet = page.getByTestId('conditions-guide-sheet');
    await sheet.getByTestId('setting-lens-shaft-guide').click();
    await expect(sheet.getByRole('img')).toBeVisible();
    expect(await sheet.evaluate(node => node.scrollWidth)).toBeLessThanOrEqual(360);
    await sheet.getByTestId('lens-guide-apply').scrollIntoViewIfNeeded();
    await expect(sheet.getByTestId('lens-guide-apply')).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await page.getByTestId('conditions-technique').click();
    await page.getByTestId('technique-create').click();
    const title = page.getByTestId('technique-title');
    await expect(title).toBeVisible();
    const geometry = await title.evaluate(node => {
      const caption = node.parentElement!.querySelector('span')!;
      return { bottom: caption.getBoundingClientRect().bottom, middle: node.getBoundingClientRect().top + node.getBoundingClientRect().height / 2 };
    });
    expect(geometry.bottom).toBeLessThan(geometry.middle);
  });
}


test('install QR has one compact copy action and closes without a close button', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (value: string) => { sessionStorage.setItem('test-install-copy', value); },
    } });
  });
  await page.goto('./');
  await page.getByTestId('open-settings').click();
  await page.getByRole('button', { name: 'Поделиться ссылкой на установку' }).click();
  const sheet = page.getByTestId('settings-download-qr');
  await expect(sheet.getByRole('img')).toBeVisible();
  await expect(sheet.getByRole('button')).toHaveCount(1);
  await expect(sheet.getByRole('link')).toHaveCount(0);
  await expect(sheet.locator('input')).toHaveCount(0);
  await expect(sheet).not.toContainText('https://');
  const copy = sheet.getByTestId('settings-copy-install-link');
  await expect(copy).toHaveAccessibleName('Копировать ссылку');
  await copy.click();
  await expect(sheet.getByRole('status')).toHaveText('Ссылка скопирована');
  expect(await page.evaluate(() => sessionStorage.getItem('test-install-copy')))
    .toBe('https://github.com/ovepfunkep/FableShot/releases/latest');
  expect(await sheet.evaluate(node => node.scrollWidth)).toBeLessThanOrEqual(360);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
});
