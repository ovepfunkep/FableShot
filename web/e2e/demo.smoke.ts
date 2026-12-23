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

test('fictional history has viewable synthetic photos and older demo rows are enriched once', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Демо · Тестовые данные')).toBeVisible();
  const readPhotos = () => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('fableshot-demo-journal-v1');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => resolve(req.result);
    });
    try {
      return await new Promise<Array<{ id: string; title: string; deleted: boolean; photos: number; bestEvaluated: boolean }>>((resolve, reject) => {
        const req = db.transaction('entries').objectStore('entries').getAll();
        req.onerror = () => reject(req.error);
        req.onsuccess = () => resolve(req.result.filter(row => row.id.startsWith('demo-training-')).map(row => ({
          id: row.id, title: row.title, deleted: !!row.deletedAt, photos: row.galleryPhotos?.length ?? 0,
          bestEvaluated: row.galleryBestEvaluated === true,
        })));
      });
    } finally { db.close(); }
  });
  const first = await readPhotos();
  const live = first.filter(row => !row.deleted);
  expect(live.length).toBeGreaterThan(20);
  expect(live.every(row => row.photos > 0 && row.bestEvaluated)).toBe(true);
  const recent = live.at(-1)!;
  // Simulate a pre-gallery demo session, leaving all its actual training data intact.
  await page.route(demoOrigin + '/fixture-probe', route => route.fulfill({ contentType: 'text/html', body: '<title>Demo fixture probe</title>' }));
  await page.goto('/fixture-probe');
  await page.evaluate(id => new Promise<void>((resolve, reject) => {
    const req = indexedDB.open('fableshot-demo-journal-v1');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('entries', 'readwrite');
      const store = tx.objectStore('entries');
      const read = store.get(id);
      read.onsuccess = () => {
        const row = read.result;
        delete row.galleryPhotos;
        delete row.galleryBestEvaluated;
        row.title = 'Сохранённое изменение демо';
        store.put(row);
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), recent.id);
  await page.goto('/');
  await expect(page.getByText('Демо · Тестовые данные')).toBeVisible();
  const updated = await readPhotos();
  const enriched = updated.find(row => row.id === recent.id)!;
  expect(enriched.title).toBe('Сохранённое изменение демо');
  expect(enriched.photos).toBeGreaterThan(0);
  expect(enriched.bestEvaluated).toBe(true);
  for (const row of updated.filter(row => row.id !== recent.id)) expect(row).toEqual(first.find(old => old.id === row.id));
  await page.getByTestId('nav-history').click();
  await page.getByTestId('session-' + recent.id).click();
  const intro = page.getByRole('button', { name: 'Понятно', exact: true });
  if (await intro.isVisible()) await intro.click();
  const best = page.getByTestId('gallery-best-series');
  const picture = best.getByRole('img', { name: 'Фотография мишени' });
  await expect(picture).toBeVisible();
  await expect.poll(() => picture.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
});

test('demo resumes a historical training with photos while safely pausing the current one', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Демо · Тестовые данные')).toBeVisible();
  await page.getByTestId('home-start-training').click();
  await page.getByTestId('target').click();
  const number = page.getByTestId('physical-arrow-quick-1');
  await expect.poll(async () => await number.isVisible() || (await page.getByTestId('series-score').textContent()) !== '0/0').toBe(true);
  if (await number.isVisible()) await number.click();
  await expect(page.getByTestId('series-score')).not.toHaveText('0/0');
  await page.getByRole('button',{name:'Завершить тренировку',exact:true}).click();
  await page.getByRole('button',{name:'На главную',exact:true}).click();
  await page.getByTestId('nav-history').click();
  await page.getByTestId('session-demo-training-27').click();
  const intro = page.getByRole('button',{name:'Понятно',exact:true});
  if (await intro.isVisible()) await intro.click();
  await page.getByTestId('session-resume').click();
  const resume = page.getByRole('dialog',{name:'Продолжить тренировку?'});
  await expect(resume).toContainText('Она будет приостановлена');
  await resume.getByTestId('session-resume-confirm').click();
  await expect(page.getByTestId('training-screen')).toBeVisible();
  const states = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve,reject) => {
      const request = indexedDB.open('fableshot-demo-journal-v1');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<Array<{ id:string; savedAt:string|null; paused:boolean; photos:number; shots:number }>>((resolve,reject) => {
        const request = db.transaction('entries').objectStore('entries').getAll();
        request.onsuccess = () => resolve(request.result.map(row => ({ id:row.id, savedAt:row.practice.savedAt,
          paused:row.paused === true, photos:row.galleryPhotos?.length ?? 0,
          shots:row.practice.rounds.flatMap((r:any)=>r.series).flatMap((series:any)=>series.shots).length })));
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  });
  const historical = states.find(row => row.id==='demo-training-27')!;
  expect(historical.savedAt).toBeNull();
  expect(historical.paused).toBe(false);
  expect(historical.photos).toBeGreaterThan(0);
  expect(states.filter(row=>row.savedAt===null&&!row.paused).map(row=>row.id)).toEqual(['demo-training-27']);
  expect(states.some(row=>!row.id.startsWith('demo-training-') && row.paused && row.shots===1)).toBe(true);
});
