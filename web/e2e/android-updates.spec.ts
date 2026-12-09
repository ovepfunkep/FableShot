import { expect, test } from '@playwright/test';
import { openSettingsCategory } from './journal-navigation.ts';

// These scenarios use a synthetic GitHub endpoint, not the machine's network.
// Block service workers so Playwright can intercept cross-origin requests.
test.use({ serviceWorkers: 'block' });
const cors = { 'access-control-allow-origin': '*' };

test('Android rechecks when Home becomes active and opens release notes or the APK only on request', async ({ page }) => {
  const url = 'https://github.com/ovepfunkep/FableShot/releases/download/v0.30.0/FableShot-android-45.apk';
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    Object.assign(window, {
      androidBridge: {},
      Capacitor: {
        PluginHeaders: [{ name: 'AndroidUpdates', methods: [
          { name: 'installedVersion', rtype: 'promise' }, { name: 'openDownload', rtype: 'promise' },
        ] }],
        nativePromise: async (_plugin: string, method: string, data: { url?: string }) => {
          if (method === 'installedVersion') return { production: true, code: 35 };
          sessionStorage.setItem('opened-apk', data.url ?? '');
        },
      },
    });
  });
  let checks = 0;
  let historyRequests = 0;
  await page.route('https://api.github.com/repos/ovepfunkep/FableShot/releases/latest', async route => {
    checks++;
    await route.fulfill({ headers: cors, json: {
      tag_name: 'v0.30.0', draft: false, prerelease: false, body: 'Текст одного релиза',
      assets: [{ name: 'FableShot-android-45.apk', state: 'uploaded', browser_download_url: url }],
    } });
  });
  await page.route('https://api.github.com/repos/ovepfunkep/FableShot/contents/web/src/web-release-history.json?ref=v0.30.0', async route => {
    historyRequests++;
    await route.fulfill({ headers: cors, json: [
      { code: 45, highlights: ['Новый отчёт'] },
      { code: 44, highlights: ['Возможность из пропущенного выпуска'] },
      { code: 35, highlights: ['Изменение уже установленной версии'] },
    ] });
  });
  await page.goto('./');
  const card = page.getByTestId('android-update');
  await expect(card).toContainText('Доступно обновление');
  await expect(card).toContainText('0.30.0');
  const banner = (await card.boundingBox())!;
  const hero = (await page.getByTestId('home-hero').boundingBox())!;
  expect(banner.x).toBeCloseTo(hero.x);
  expect(banner.width).toBeCloseTo(hero.width);
  await expect(page.getByText('Новый отчёт', { exact: true })).toHaveCount(0);
  expect(checks).toBe(1);
  expect(historyRequests).toBe(0);
  await card.getByRole('button', { name: 'Что нового?' }).click();
  const details = page.getByRole('dialog', { name: 'Что нового в FableShot 0.30.0' });
  await expect(details).toContainText('Новый отчёт');
  await expect(details).toContainText('Возможность из пропущенного выпуска');
  await expect(details).toContainText('Таймер различает серию и отдых');
  await expect(details).not.toContainText('Изменение уже установленной версии');
  await expect(details).not.toContainText('Текст одного релиза');
  expect(historyRequests).toBe(1);
  await page.keyboard.press('Escape');
  await expect(page.getByText('Новый отчёт', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem('opened-apk'))).toBeNull();
  await page.getByRole('button', { name: 'Скачать APK' }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('opened-apk'))).toBe(url);
  await card.getByRole('button', { name: 'Позже' }).click();
  await page.getByTestId('nav-history').click();
  const activate = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await activate();
  expect(checks).toBe(1);
  await page.getByTestId('nav-home').click();
  await expect.poll(() => checks).toBe(2);
  await expect(card).toHaveCount(0);
  await activate();
  await expect.poll(() => checks).toBe(3);

  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-help').click();
  await page.getByTestId('settings-about').click();
  const manual = page.getByRole('button', { name: 'Проверить обновления' });
  await expect(manual).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  expect(checks).toBe(3);
  await manual.click();
  await expect.poll(() => checks).toBe(4);
  await expect(card).toContainText('Доступно обновление');
  await expect(page.getByText('Новый отчёт', { exact: true })).toHaveCount(0);
});

test('release notifications are optional and open verified notes after returning to Home', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    const storage = sessionStorage;
    const methods = (names: string[]) => names.map(name => ({ name, rtype: 'promise' }));
    Object.assign(window, { androidBridge: {}, Capacitor: {
      PluginHeaders: [
        { name: 'AndroidUpdates', methods: methods(['installedVersion', 'openDownload']) },
        { name: 'ReleasePush', methods: methods(['getStatus', 'requestDefaultPermission', 'setEnabled', 'pendingRelease', 'acknowledge']) },
      ],
      nativePromise: async (_plugin: string, method: string, data: { enabled?: boolean; code?: number }) => {
        if (method === 'installedVersion') return { production: true, code: 74 };
        if (method === 'pendingRelease') return { code: Number(storage.getItem('pending-release') ?? 0) };
        if (method === 'acknowledge' && String(data.code) === storage.getItem('pending-release')) storage.removeItem('pending-release');
        if (method === 'requestDefaultPermission') document.documentElement.dataset.pushOffered = 'true';
        if (method === 'setEnabled') storage.setItem('push-enabled', String(data.enabled));
        return { available: true, enabled: storage.getItem('push-enabled') !== 'false',
          allowed: storage.getItem('allow-push') === 'yes', canRequestPermission: true };
      },
    } });
  });
  let published = false;
  await page.route('https://api.github.com/repos/ovepfunkep/FableShot/releases/latest', route => published
    ? route.fulfill({ headers: cors, json: { tag_name: 'v0.31.0', draft: false, prerelease: false,
      assets: [{ name: 'FableShot-android-75.apk', state: 'uploaded', browser_download_url: 'https://github.com/ovepfunkep/FableShot/releases/download/v0.31.0/FableShot-android-75.apk' }] } })
    : route.fulfill({ headers: cors, status: 404 }));
  await page.route('https://api.github.com/repos/ovepfunkep/FableShot/contents/web/src/web-release-history.json?ref=v0.31.0', route =>
    route.fulfill({ headers: cors, json: [{ code: 75, highlights: ['Новый выпуск'] }] }));
  await page.goto('./');
  await expect(page.locator('html')).toHaveAttribute('data-push-offered', 'true');
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-notifications').click();
  const toggle = page.getByRole('switch', { name: 'Обновления приложения' });
  await expect(page.getByRole('region', { name: 'Уведомления FableShot' })).not.toContainText('Сообщать о выходе новой версии');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  const permission = page.getByRole('button', { name: 'Разрешить уведомления' });
  await permission.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(permission).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(permission).toHaveCount(0);
  await page.evaluate(() => sessionStorage.setItem('allow-push', 'yes'));
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(permission).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await page.evaluate(() => {
    sessionStorage.setItem('pending-release', '75');
    window.dispatchEvent(new Event('fableshot-release-push'));
  });
  const notes = page.getByRole('dialog', { name: 'Что нового в FableShot 0.31.0' });
  await expect(notes).toHaveCount(0);
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await expect(page.getByTestId('home-screen')).toBeVisible();
  await expect(notes).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem('pending-release'))).toBe('75');
  published = true;
  await page.evaluate(() => window.dispatchEvent(new Event('fableshot-release-push')));
  await expect(notes).toContainText('Новый выпуск');
  await page.keyboard.press('Escape');
  await expect(notes).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('pending-release'))).toBeNull();
  await page.evaluate(() => sessionStorage.setItem('push-enabled', 'false'));
  await page.getByTestId('open-settings').click();
  await openSettingsCategory(page, 'help', 'settings-onboarding');
  await page.getByTestId('settings-onboarding').click();
  await page.getByTestId('onboard-open-preferences').click();
  for (let step = 0; step < 5; step++) await page.getByTestId('onboard-next-step').click();
  const onboardPush = page.getByRole('switch', { name: 'Уведомления об обновлениях' });
  await expect(onboardPush).toHaveAttribute('aria-checked', 'false');
  await onboardPush.click();
  await page.getByTestId('onboard-save-preferences').click();
  await expect(page.getByTestId('onboarding-screen')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('push-enabled'))).toBe('true');
});

test('wizard device controls use read-only status, defer writes and can retry a failed save', async ({ page }) => {
  await page.addInitScript(() => {
    const preferenceKey = 'app.fableshot.training-preferences.v1';
    localStorage.removeItem(preferenceKey);
    const methods = (names: string[]) => names.map(name => ({ name, rtype: 'promise' }));
    Object.assign(window, { androidBridge: {}, Capacitor: {
      PluginHeaders: [
        { name: 'TrainingWindow', methods: methods(['setActive', 'longPressFeedback']) },
        { name: 'AppScale', methods: [...methods(['apply', 'removeListener']), { name: 'addListener', rtype: 'callback' }] },
        { name: 'DriveAuthorization', methods: methods(['authorize']) },
        { name: 'ReleasePush', methods: methods(['getStatus', 'requestDefaultPermission', 'setEnabled', 'pendingRelease', 'acknowledge']) },
      ],
      nativeCallback: () => 'scale-listener',
      nativePromise: async (_plugin: string, method: string, options: { enabled?: boolean; readOnly?: boolean; followSystem?: boolean }) => {
        const storage = sessionStorage;
        if (method === 'apply') return { layoutZoom: options.followSystem ? 1 : .8 };
        if (method === 'authorize' || method === 'requestDefaultPermission' || method === 'longPressFeedback') storage.setItem(method, 'called');
        if (method === 'getStatus') storage.setItem('status-read-only', String(options.readOnly));
        if (method === 'setEnabled') {
          if (!storage.getItem('push-save-attempt')) {
            storage.setItem('push-save-attempt', 'failed');
            throw new Error('Временная ошибка');
          }
          storage.setItem('push-enabled', String(options.enabled));
        }
        return { available: true, enabled: storage.getItem('push-enabled') === 'true', allowed: true };
      },
    } });
  });
  await page.goto('./');
  await page.getByTestId('onboard-start').click();
  const scale = () => page.locator('html').evaluate(root => getComputedStyle(root).zoom);
  await expect.poll(scale).toBe('0.8');
  await page.getByTestId('setting-system-scale').click();
  await expect.poll(scale).toBe('0.8');
  for (let step = 0; step < 2; step++) await page.getByTestId('onboard-next-step').click();
  await page.getByTestId('setting-haptics').click();
  expect(await page.evaluate(() => sessionStorage.getItem('longPressFeedback'))).toBeNull();
  await page.getByRole('button', { name: 'Проверить вибрацию' }).click();
  expect(await page.evaluate(() => sessionStorage.getItem('longPressFeedback'))).toBe('called');
  for (let step = 2; step < 5; step++) await page.getByTestId('onboard-next-step').click();
  await expect(page.getByTestId('setting-training-lock-screen')).toBeChecked();
  const releases = page.getByRole('switch', { name: 'Уведомления об обновлениях' });
  const backup = page.getByRole('switch', { name: 'Автобэкап на Google Диск' });
  await expect(releases).not.toBeChecked();
  await expect(backup).toBeChecked();
  await releases.click();
  await backup.click();
  await page.getByTestId('onboard-skip-step').click();
  await expect(releases).not.toBeChecked();
  await expect(backup).toBeChecked();
  await releases.click();
  await backup.click();
  const deviceState = () => page.evaluate(() => ({
    readOnly: sessionStorage.getItem('status-read-only'),
    pushEnabled: sessionStorage.getItem('push-enabled'),
    autoBackup: localStorage.getItem('app.fableshot.drive-backup.enabled'),
    defaultPermission: sessionStorage.getItem('requestDefaultPermission'),
    authorized: sessionStorage.getItem('authorize'),
  }));
  expect(await deviceState()).toEqual({ readOnly: 'true', pushEnabled: null, autoBackup: null, defaultPermission: null, authorized: null });
  const save = page.getByTestId('onboard-save-preferences');
  await save.click();
  await expect(page.getByTestId('onboard-preferences').getByRole('alert')).toContainText('Не удалось сохранить уведомления об обновлениях');
  expect(await deviceState()).toEqual({ readOnly: 'true', pushEnabled: null, autoBackup: null, defaultPermission: null, authorized: null });
  await save.click();
  await expect(page.getByTestId('start-training')).toBeVisible();
  await expect.poll(scale).toBe('1');
  expect(await deviceState()).toEqual({ readOnly: 'true', pushEnabled: 'true', autoBackup: 'false', defaultPermission: null, authorized: null });
});
