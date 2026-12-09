import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const demoOrigin = 'http://fableshot.localhost:5173';
const normalOrigin = 'http://localhost:5174';
const demoDatabase = 'fableshot-demo-journal-v1';
const diaryKey = 'app.fableshot.practice-diary.v1';

async function databases(page: Page) {
  return page.evaluate(async () => (await indexedDB.databases()).map(database => database.name));
}

async function notebook(page: Page) {
  await page.getByTestId('open-profile').click();
  await page.getByTestId('profile-notebook').click();
  await expect(page.getByTestId('notebook-screen')).toBeVisible();
}

test('demo smoke uses the real local UI, retains edits and makes no external requests', async ({ page }) => {
  const outbound: string[] = [];
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === demoOrigin) return route.continue();
    outbound.push(route.request().url());
    return route.abort();
  });
  const response = await page.goto('/');
  expect(response?.headers()['content-security-policy']).toContain("form-action 'none'");
  await expect(page.getByText('Демо · Тестовые данные')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Выйти из демо' })).toHaveCount(0);
  await expect(page.getByTestId('home-practice-session')).toHaveCount(12);
  expect(await databases(page)).toEqual([demoDatabase]);
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);

  await page.getByTestId('nav-progress').click();
  await expect(page.getByTestId('progress-trend')).toBeVisible();
  await page.getByTestId('nav-home').click();
  await expect(page.getByTestId('home-group-room')).toHaveCount(0);
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-notifications').click();
  await expect(page.getByTestId('setting-achievement-notices')).toContainText('Выключены');
  await expect(page.getByTestId('setting-fatigue-warnings')).toBeVisible();
  await expect(page.getByTestId('settings-screen')).not.toContainText('Обновления приложения');
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByTestId('settings-data').click();
  await expect(page.getByTestId('settings-archive')).toHaveCount(0);
  const integrationState = await page.evaluate(async () => {
    const driveModule = '/src/drive-backup.ts';
    const roomModule = '/src/group-room-membership.ts';
    const drive = await import(driveModule);
    const room = await import(roomModule);
    return { drive: drive.driveBackupAvailable, room: room.supportsLocalRoom(),
      attempted: await Promise.allSettled([drive.connectDrive(), room.roomSnapshot(''), room.createRoomMembership('')])
        .then(results => results.map(result => result.status)) };
  });
  expect(integrationState).toEqual({ drive: false, room: false, attempted: ['rejected', 'rejected', 'rejected'] });

  await page.reload();
  await notebook(page);
  await page.getByTestId('notebook-add').click();
  await page.getByTestId('note-body').fill('Изменение только в демо');
  await page.getByTestId('note-save').click();
  await expect(page.getByText('Изменение только в демо')).toBeVisible();
  await page.reload();
  await notebook(page);
  await expect(page.getByText('Изменение только в демо')).toBeVisible();
  await expect(page.getByText('План на следующую неделю', { exact: false })).toBeVisible();
  expect(outbound).toEqual([]);
});

test('normal origin with a demo query retains onboarding, storage and origin separation', async ({ page }) => {
  await page.goto(normalOrigin + '/?demo=1');
  await expect(page.getByTestId('onboarding-screen')).toBeVisible();
  await expect(page.getByText('Демо · Тестовые данные')).toHaveCount(0);
  expect(await databases(page)).toEqual(['fableshot-journal-v1']);
  await page.evaluate(() => localStorage.setItem('test-normal-origin', 'private sentinel'));
  await page.goto(demoOrigin);
  await expect(page.getByText('Демо · Тестовые данные')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('test-normal-origin'))).toBeNull();
  expect(await databases(page)).toEqual([demoDatabase]);
  await page.goto(normalOrigin);
  await expect(page.getByTestId('onboarding-screen')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('test-normal-origin'))).toBe('private sentinel');
  expect(await databases(page)).toEqual(['fableshot-journal-v1']);
});

test('a demo origin with unrelated localStorage refuses to seed and preserves the data', async ({ page }) => {
  await page.addInitScript(key => localStorage.setItem(key, 'unrelated journal'), diaryKey);
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('сторонние данные');
  expect(await page.evaluate(key => localStorage.getItem(key), diaryKey)).toBe('unrelated journal');
  expect(await databases(page)).toEqual([]);
});

test('a demo origin with an unrelated IndexedDB refuses to seed', async ({ page }) => {
  await page.route(demoOrigin + '/storage-probe', route => route.fulfill({ contentType: 'text/html', body: '<title>Storage test</title>' }));
  await page.goto('/storage-probe');
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('fableshot-journal-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('records').put('private sentinel', 'original');
    request.onsuccess = () => { request.result.close(); resolve(); };
    request.onerror = () => reject(request.error);
  }));
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('сторонние данные');
  expect(await databases(page)).toEqual(['fableshot-journal-v1']);
  const saved = await page.evaluate(() => new Promise<unknown>((resolve, reject) => {
    const request = indexedDB.open('fableshot-journal-v1');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      const record = database.transaction('records').objectStore('records').get('original');
      record.onsuccess = () => { database.close(); resolve(record.result); };
      record.onerror = () => { database.close(); reject(record.error); };
    };
  }));
  expect(saved).toBe('private sentinel');
});

test('old shortcut redirects to isolated demo origin before app code runs', async ({ request }) => {
  for (const host of ['localhost', '127.0.0.1']) {
    const response = await request.get(`http://${host}:5173/`, { maxRedirects: 0 });
    expect(response.status()).toBe(302);
    expect(response.headers().location).toBe(demoOrigin + '/');
    expect(response.headers()['cache-control']).toBe('no-store');
  }
});
