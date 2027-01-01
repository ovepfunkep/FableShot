import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openTraining } from './journal-navigation.ts';
import { readDiary } from './stored-journal.ts';
import { emptyPractice, currentSeries } from '../src/practice.ts';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { cam05Capture, nativeAxisCapture, nativeCapture, sampleSession } from '../tests/vision-native-sample.ts';

// The regular browser runner serves a production preview. Replay deliberately
// exists only in dev builds, so this suite owns a separate loopback dev server.
let server: ViteDevServer;
let replayOrigin: string;
const preferenceKey = 'app.fableshot.training-preferences.v1';
test.beforeAll(async () => {
  server = await createServer({ mode: 'development', define: { 'import.meta.env.VITE_FABLESHOT_VISION': '"1"' },
    server: { host: '127.0.0.1', port: 0, strictPort: true, open: false } });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') throw new Error('Vision dev server is unavailable');
  replayOrigin = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => { await server?.close(); });

async function enableVision(page: Page, query: string, hideScores = false) {
  await page.addInitScript(({ origin, key }) => {
    if (location.origin === origin && !localStorage.getItem(key)) {
      localStorage.setItem(key, JSON.stringify({ version: 1, preferences: {
        hideScores: false, averageHundredths: false, animations: true, haptics: false, keepAwake: true, onboardingSeen: true,
      } }));
    }
  }, { origin: replayOrigin, key: preferenceKey });
  await page.goto(`${replayOrigin}/${query}`);
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-training').click();
  const toggle = page.getByTestId('setting-vision');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  const back = page.getByRole('button', { name: 'Назад', exact: true });
  await back.click();
  await back.click();
  await openTraining(page);
  if (hideScores) {
    await page.getByRole('button', { name: 'Условия тренировки', exact: true }).click();
    await page.getByTestId('conditions-advanced').click();
    await page.getByTestId('setting-hide-scores').click();
    await page.getByTestId('start-training').click();
  }
}

const enableReplay = (page: Page, hideScores = false) => enableVision(page, '?visionReplay=1', hideScores);

async function openReview(page: Page) {
  await expect(page.getByTestId('vision-open')).toHaveText('Сканировать');
  const alignment = await page.getByTestId('vision-open').evaluate(button => {
    const icon = button.querySelector('svg')!.getBoundingClientRect();
    const label = button.querySelector('.training-action-label')!.getBoundingClientRect();
    const bounds = button.getBoundingClientRect();
    return { vertical: Math.abs(icon.y + icon.height / 2 - label.y - label.height / 2),
      center: Math.abs(icon.y + icon.height / 2 - bounds.y - bounds.height / 2),
      group: Math.abs((icon.left + label.right) / 2 - (bounds.left + bounds.right) / 2) };
  });
  expect(alignment.vertical).toBeLessThan(2);
  expect(alignment.center).toBeLessThan(2);
  expect(alignment.group).toBeLessThan(2);
  await expect(page.getByTestId('next-end')).toHaveCount(0);
  await page.getByTestId('vision-open').click();
  const review = page.getByTestId('vision-dialog');
  await expect(review).toContainText('Синтетический пример');
  await expect(review.getByTestId('vision-camera-preview').getByRole('img')).toBeVisible();
  await review.getByRole('button', { name: 'Проверить найденные' }).click();
  await expect(review.getByRole('heading', { name: 'Стрела 1 из 3' })).toBeVisible();
  return review;
}

test('developer replay switches the selected rotated frame to 2D for correction and commits the open series once', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await enableReplay(page);
  const original = await readDiary(page);
  const practice = original.entries[0].practice;
  const review = await openReview(page);
  await expect(review.getByTestId('vision-score')).toHaveText('27/30');
  await expect(review.getByRole('heading', { name: 'Стрела 1 из 3' })).toBeVisible();
  await expect(review.getByRole('button', { name: 'Исправить', exact: true })).toBeVisible();
  await review.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await expect(review.getByTestId('shot-2')).toHaveAttribute('aria-pressed', 'true');
  await review.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await expect(review.getByTestId('shot-3')).toHaveAttribute('aria-pressed', 'true');
  await review.getByRole('button', { name: 'Кадр', exact: true }).click();
  await expect(review.getByRole('combobox', { name: 'Ракурс' })).toHaveValue('turned');
  await review.getByRole('button', { name: 'Весь кадр' }).click();
  await review.getByRole('button', { name: 'Исправить', exact: true }).click();
  await expect(review.getByRole('button', { name: 'Мишень', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(review.getByRole('button', { name: 'Кадр', exact: true })).toBeDisabled();
  await expect(review.getByRole('img', { name: 'Кадр мишени' })).toHaveCount(0);
  const target = (await review.getByTestId('target').boundingBox())!;
  await page.mouse.click(target.x + target.width / 2 - Math.min(target.width, target.height) * .44 * .2, target.y + target.height / 2);
  await expect(review.getByTestId('vision-score')).toHaveText('28/30');
  expect(await readDiary(page)).toEqual(original);
  await review.getByRole('button', { name: 'Далее', exact: true }).click();
  await expect(review.getByRole('heading', { name: 'Проверка попаданий' })).toBeVisible();
  await review.getByTestId('vision-save').evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(review).toHaveCount(0);
  await expect(page.getByTestId('series-score')).toHaveText('28/30');
  const stored = currentSeries((await readDiary(page)).entries[0].practice)!.series;
  expect(stored.id).toBe(currentSeries(practice)!.series.id);
  expect(stored.shots.map(shot => shot.points)).toEqual([10, 9, 9]);
  expect(stored.shots[2].point!.x).toBeCloseTo(-.2, 1);
  await expect(page.getByTestId('next-end')).toBeEnabled();
  await expect(page.getByTestId('vision-open')).toHaveCount(0);
});

test('hidden scores, edit and replay stay local to the draft until Back', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await enableReplay(page, true);
  const original = await readDiary(page);
  const review = await openReview(page);
  await expect(review.getByTestId('vision-score')).toHaveCount(0);
  await expect(review.getByTestId('shot-1').locator('.arrow-score')).toHaveText('✓');
  await review.getByTestId('shot-1').click();
  await review.getByRole('button', { name: 'Мишень', exact: true }).click();
  await review.getByRole('button', { name: 'Исправить', exact: true }).click();
  const target = await review.getByTestId('target').boundingBox();
  await page.mouse.move(target!.x + target!.width / 2, target!.y + target!.height / 2);
  await page.mouse.down();
  await expect(review.getByTestId('lens')).toBeVisible();
  await expect(review.locator('.lens-score')).toHaveCount(0);
  await page.mouse.up();
  await review.getByTestId('shot-2').click();
  await review.getByRole('button', { name: 'Действия серии', exact: true }).click();
  await review.getByRole('button', { name: 'Удалить попадание' }).click();
  await review.getByRole('button', { name: 'К обзору серии', exact: true }).last().click();
  await expect(review.getByTestId('vision-save')).toContainText('Короткая серия');
  await review.getByRole('button', { name: '+ Добавить попадание', exact: true }).click();
  const image = (await review.getByRole('img', { name: 'Кадр мишени' }).boundingBox())!;
  await page.mouse.click(image.x + image.width * .65, image.y + image.height * .6);
  await review.getByRole('button', { name: 'Действия серии', exact: true }).click();
  await review.getByRole('button', { name: 'Мимо', exact: true }).click();
  await expect(review.getByTestId('shot-4')).toBeEnabled();
  await review.getByRole('button', { name: 'Действия серии', exact: true }).click();
  await review.getByRole('button', { name: 'Отменить правку' }).click();
  await expect(review.getByTestId('shot-4')).toHaveCount(0);
  await review.getByRole('button', { name: 'Действия серии', exact: true }).click();
  await review.getByRole('button', { name: 'Повторить сканирование' }).click();
  await review.getByRole('button', { name: 'Проверить найденные' }).click();
  await expect(review.getByTestId('shot-1')).toHaveAccessibleName(/проверена/);
  await expect(review.getByTestId('shot-2')).toHaveAccessibleName(/спорная/);
  await review.getByRole('button', { name: 'К обзору серии', exact: true }).last().click();
  await expect(review.getByTestId('vision-save')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(review).toHaveCount(0);
  expect(await readDiary(page)).toEqual(original);
  await page.getByRole('button', { name: 'Отметить промах' }).click();
  await expect(page.getByTestId('shot-1')).toBeEnabled();
  await expect(page.getByTestId('vision-open')).toHaveCount(0);
  const shots = currentSeries((await readDiary(page)).entries[0].practice)!.series.shots;
  expect(shots).toEqual([{ point: null, points: 0, code: 'M' }]);
});

test('the replay flag is explicit even with a stored preference', async ({ page }) => {
  await enableReplay(page);
  await expect(page.getByTestId('vision-open')).toBeVisible();
  await page.goto(`${replayOrigin}/`);
  await openTraining(page);
  await expect(page.getByTestId('vision-open')).toHaveCount(0);
  // Even an explicit replay query and saved preference must not enable a production build.
  await page.addInitScript(key => {
    if (location.origin !== 'null') {
      const saved = JSON.parse(localStorage.getItem(key) ?? '{"version":1,"preferences":{}}');
      localStorage.setItem(key, JSON.stringify({ ...saved, preferences: { ...saved.preferences, onboardingSeen: true, visionExperiment: true } }));
    }
  }, preferenceKey);
  await page.goto('./?visionReplay=1');
  await openTraining(page);
  await expect(page.getByTestId('vision-open')).toHaveCount(0);
});

test('a failed journal transaction keeps the draft open and permits a single retry', async ({ page }) => {
  await enableReplay(page);
  const original = await readDiary(page);
  const review = await openReview(page);
  await page.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, storeNames, mode, options) {
      if (this.name === 'fableshot-journal-v1' && mode === 'readwrite' && Array.isArray(storeNames) && storeNames.includes('entries')) {
        IDBDatabase.prototype.transaction = transaction;
        throw new DOMException('Test write failure', 'QuotaExceededError');
      }
      return transaction.call(this, storeNames, mode, options);
    };
  });
  for (let i = 0; i < 3; i++) await review.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  const save = review.getByTestId('vision-save');
  await save.click();
  await expect(review.getByRole('alert')).toContainText('Дневник не подтвердил запись');
  expect(await readDiary(page)).toEqual(original);
  await save.click();
  await expect(review).toHaveCount(0);
  await expect(page.getByTestId('series-score')).toHaveText('27/30');
});

async function enableMockCamera(page: Page, capture = nativeCapture(), hold = false, guideSeen = true, hideScores = false) {
  if (guideSeen) await page.addInitScript(origin => {
    if (location.origin === origin) localStorage.setItem('app.fableshot.vision-guide.v1', '1');
  }, replayOrigin);
  await page.route('**/src/vision/native-vision-bridge.ts', route => route.fulfill({ contentType: 'text/javascript', body: `
    import { createNativeVision } from '/src/vision/native-vision.ts';
    let emit, attempt, complete;
    const calls = [];
    window.testVision = {
      calls,
      complete() { complete?.(); },
      send(event) { emit({ schemaVersion: 1, sessionId: attempt.sessionId, sequence: 2, ...event }); }
    };
    export const cameraVision = createNativeVision({
      async capabilities() { return { schemaVersion: 1, available: true }; },
      async addListener(name, callback) { emit = callback; return { async remove() {} }; },
      async start(context) { attempt = context; calls.push('start'); },
      async finish({ sessionId }) {
        calls.push('finish');
        if (${hold}) await new Promise(resolve => { complete = resolve; });
        const result = ${JSON.stringify(capture)};
        result.sessionId = sessionId;
        result.observations[0].sessionId = sessionId;
        result.frames[0].url = result.frames[0].url.replace('${sampleSession}', sessionId);
        return result;
      },
      async cancel() { calls.push('cancel'); },
      async release() { calls.push('release'); }
    }, { available: () => true, origin: () => location.origin,
      convertFileSrc: path => location.origin + '/_capacitor_file_' + path.slice(7) });
  ` }));
  await page.route('**/_capacitor_file_/**/capture.*', route => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="440" height="580"><rect width="100%" height="100%" fill="#27342b"/></svg>' }));
  await enableVision(page, '', hideScores);
}

type CameraMock = { calls: string[]; send: (event: object) => void; complete: () => void };
const cameraCalls = (page: Page) => page.evaluate(() => (window as unknown as { testVision: CameraMock }).testVision.calls);
const cameraEvent = (page: Page, event: object) => page.evaluate(value => (window as unknown as { testVision: CameraMock }).testVision.send(value), event);
const cameraComplete = (page: Page) => page.evaluate(() => (window as unknown as { testVision: CameraMock }).testVision.complete());

test('Score06 atomically saves a fully resolved camera result without a second tap', async ({ page }) => {
  const sample = cam05Capture(sampleSession, '42');
  const observation = { ...sample.observations[0], cam05: undefined, engineVersion: 'score06-paper/1',
    candidates: [], calibration: { quality: 'usable' as const, uncertaintyRadius: .025 },
    score06: { requestId: '42', manualReview: true as const, status: 'ok' as const,
      proposals: [{ x: .25, y: 0 }, { x: 0, y: .25 }, { x: -.15, y: 0 }], pending: [],
      scoreRanges: [[8,8],[8,8],[9,9]] as const } };
  await enableMockCamera(page, { ...sample, observations: [observation], tracks: [] });
  await page.getByTestId('vision-open').click();
  await expect.poll(() => cameraCalls(page)).toEqual(['start']);
  await cameraEvent(page, { kind: 'finish-request', cam05: { frameId: 'capture-42', requestId: '42', test: false, score06: true } });
  await expect(page.getByTestId('vision-dialog')).toHaveCount(0);
  const stored = currentSeries((await readDiary(page)).entries[0].practice)!.series.shots;
  expect(stored.map(shot => shot.points)).toEqual([9, 8, 8]);
  await expect(page.getByTestId('shot-1').locator('.arrow-score')).toHaveText('9');
  await expect(page.getByTestId('shot-2').locator('.arrow-score')).toHaveText('8');
  await expect(page.getByTestId('shot-3').locator('.arrow-score')).toHaveText('8');
  await page.reload();
  expect(currentSeries((await readDiary(page)).entries[0].practice)!.series.shots).toEqual(stored);
});

test('Score06 hidden scores and cancelled retake preserve the edit until a new photo succeeds', async ({ page }) => {
  const sample = cam05Capture(sampleSession, '42');
  const observation = { ...sample.observations[0], cam05: undefined, engineVersion: 'score06-paper/1',
    candidates: [], calibration: { quality: 'usable' as const, uncertaintyRadius: .025 },
    score06: { requestId: '42', manualReview: true as const, status: 'ok' as const,
      registration: 'rings' as const, balanced: false, damageAdjusted: false,
      proposals: [{ x: .215, y: 0 }], pending: [], pendingDetails: [],
      details: [{ positionUncertain: false, nearby: true, score: 9, range: [8, 9] as const, uncertaintyMm: 5 }] } };
  await enableMockCamera(page, { ...sample, observations: [observation], tracks: [] }, false, true, true);
  const original = await readDiary(page);
  const finish = { kind: 'finish-request', cam05: { frameId: 'capture-42', requestId: '42', test: false, score06: true } };
  await page.getByTestId('vision-open').click();
  await expect.poll(() => cameraCalls(page)).toEqual(['start']);
  await cameraEvent(page, finish);
  const review = page.getByTestId('vision-dialog');
  await expect(review).toContainText('0 из 1 проверено');
  await expect(review.getByTestId('vision-choose-8')).toHaveCount(0);
  await expect(review).not.toContainText('8 или 9');
  await review.getByRole('button', { name: 'Исправить точку' }).click();
  await review.getByTestId('target').click();
  await expect(review.getByTestId('vision-save')).toBeEnabled();
  await expect(review.getByTestId('vision-score')).toHaveCount(0);
  await review.getByRole('button', { name: 'Переснять' }).click();
  await expect.poll(async () => (await cameraCalls(page)).filter(c => c === 'start').length).toBe(2);
  await cameraEvent(page, { kind: 'aborted', reason: 'closed' });
  await expect(review).toContainText('1 из 1 проверено');
  await expect(review.getByTestId('vision-save')).toBeEnabled();
  await review.getByRole('button', { name: 'Переснять' }).click();
  await expect.poll(async () => (await cameraCalls(page)).filter(c => c === 'start').length).toBe(3);
  await cameraEvent(page, finish);
  await expect(review).toContainText('0 из 1 проверено');
  expect(await readDiary(page)).toEqual(original);
});

for (const width of [320, 390]) {
  test(`Score06 keeps each traffic-light spot and the selected X at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 720 });
    const sample = cam05Capture(sampleSession, '42');
    const original = sample.observations[0];
    const observation = { ...original, cam05: undefined, engineVersion: 'score06-paper/1',
      image: { ...original.image, spotMatrices: [110, 320, 530].map(y => [0,-1,240, 1,0,-y, 0,0,160] as const) },
      candidates: [], calibration: { quality: 'usable' as const, uncertaintyRadius: .025 },
      score06: { requestId: '42', manualReview: true as const, status: 'ok' as const,
        registration: 'triple' as const, balanced: false, damageAdjusted: false,
        proposals: [{ x: .066, y: 0 }, { x: .15, y: 0 }, { x: .50, y: 0 }], pending: [], pendingDetails: [],
        details: ([0, 1, 2] as const).map(spot => ({ spot, positionUncertain: false, nearby: false,
          score: [10, 9, 6][spot], range: ([[10,10],[9,9],[0,6]] as const)[spot], uncertaintyMm: 5 })) } };
    await enableMockCamera(page, { ...sample, observations: [observation], tracks: [] });
    await page.getByRole('button', { name: 'Условия тренировки', exact: true }).click();
    await page.getByTestId('target-profile-choice').click();
    await page.getByTestId('target-profile-wa-indoor-triple-x-v1').click();
    await page.getByTestId('start-training').click();
    await page.getByTestId('vision-open').click();
    await expect.poll(() => cameraCalls(page)).toEqual(['start']);
    await cameraEvent(page, { kind: 'finish-request', cam05: { frameId: 'capture-42', requestId: '42', test: false, score06: true } });
    const review = page.getByTestId('vision-dialog');
    await expect(review.getByTestId('vision-choose-X')).toBeVisible();
    await page.screenshot({ path: info.outputPath('choose-x.png') });
    await review.getByTestId('vision-choose-X').click();
    await expect(review.getByTestId('vision-choose-0')).toHaveText('Мимо');
    await review.getByTestId('vision-choose-6').click();
    await expect(review).toHaveCount(0);
    const stored = currentSeries((await readDiary(page)).entries[0].practice)!.series.shots;
    expect(stored.map(s => [s.spot, s.code])).toEqual([[0,'X'], [1,'9'], [2,'6']]);
    await page.reload();
    expect(currentSeries((await readDiary(page)).entries[0].practice)!.series.shots).toEqual(stored);
  });
  test(`first camera entry shows the framing example once at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 680 });
    await enableMockCamera(page, nativeCapture(), false, false);
    await page.getByTestId('vision-open').click();
    const guide = page.getByTestId('vision-capture-guide');
    await expect(guide.getByRole('img')).toHaveCount(4);
    await expect(guide.getByRole('img').first()).toBeVisible();
    await expect(guide.getByTestId('vision-guide-continue')).toBeVisible();
    expect(await cameraCalls(page)).toEqual([]);
    expect(await guide.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({path:test.info().outputPath('capture-guide.png')});
    await guide.getByRole('button',{name:'Вернуться к тренировке'}).click();
    await expect(guide).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('app.fableshot.vision-guide.v1'))).toBeNull();
    await page.getByTestId('vision-open').click();
    await guide.getByTestId('vision-guide-continue').click();
    await expect(guide).toHaveCount(0);
    await expect.poll(() => cameraCalls(page)).toEqual(['start']);
    expect(await page.evaluate(() => localStorage.getItem('app.fableshot.vision-guide.v1'))).toBe('1');
    await page.getByTestId('vision-dialog').getByRole('button',{name:'Вернуться к тренировке',exact:true}).click();
    await expect(page.getByTestId('vision-dialog')).toHaveCount(0);
    await page.getByTestId('vision-open').click();
    await expect(guide).toHaveCount(0);
    await expect.poll(async () => (await cameraCalls(page)).filter(call => call === 'start').length).toBe(2);
  });
  test(`Score06 confirms a backstop miss without inventing a diary point at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 740 });
    const sample = cam05Capture(sampleSession, '42');
    const hit = { positionUncertain: false, nearby: false, score: 9, range: [9, 9] as const, uncertaintyMm: 3.5 };
    const observation = { ...sample.observations[0], cam05: undefined, engineVersion: 'score06-paper/1',
      candidates: [], calibration: { quality: 'usable' as const, uncertaintyRadius: .025 },
      score06: { requestId: '42', manualReview: true as const, status: 'ok' as const,
        registration: 'rings' as const, balanced: false, damageAdjusted: true,
        proposals: [{ x: .15, y: 0 }, { x: -.15, y: 0 }, { x: 0, y: 1.16 }], pending: [], pendingDetails: [],
        details: [hit, hit, { ...hit, positionUncertain: true, score: 0, range: [0, 0] as const }] } };
    await enableMockCamera(page, { ...sample, observations: [observation], tracks: [] });
    const original = await readDiary(page);
    await page.getByTestId('vision-open').click();
    await expect.poll(() => cameraCalls(page)).toEqual(['start']);
    await cameraEvent(page, { kind: 'finish-request', cam05: { frameId: 'capture-42', requestId: '42', test: false, score06: true } });
    const review = page.getByTestId('vision-dialog');
    await expect(review).toContainText('Проверь промах');
    expect(await readDiary(page)).toEqual(original);
    await page.screenshot({ path: info.outputPath('backstop.png') });
    await review.getByRole('button', { name: 'Подтвердить', exact: true }).click();
    await expect(review).toHaveCount(0);
    const stored = currentSeries((await readDiary(page)).entries[0].practice)!.series.shots;
    expect(stored[2]).toMatchObject({ points: 0, code: 'M', point: null });
    expect(stored[2].missPoint).toBeUndefined();
  });
  test(`Score06 rings reviews location, adjacent grade and correction at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 740 });
    const sample = cam05Capture(sampleSession, '42');
    const uncertain = { positionUncertain: true, nearby: false, score: 9, range: [9, 9] as const, uncertaintyMm: 3.5 };
    const observation = { ...sample.observations[0], cam05: undefined, engineVersion: 'score06-paper/1',
      candidates: [], calibration: { quality: 'usable' as const, uncertaintyRadius: .025 },
      score06: { requestId: '42', manualReview: true as const, status: 'ok' as const,
        registration: 'rings' as const, balanced: false, damageAdjusted: true,
        proposals: [{ x: .15, y: 0 }, { x: 0, y: .215 }, { x: -.15, y: 0 }], pending: [], pendingDetails: [],
        details: [uncertain, { ...uncertain, nearby: true, positionUncertain: false, range: [8, 9] as const }, uncertain] } };
    await enableMockCamera(page, { ...sample, observations: [observation], tracks: [] });
    const original = await readDiary(page);
    await page.getByTestId('vision-open').click();
    await expect.poll(() => cameraCalls(page)).toEqual(['start']);
    await cameraEvent(page, { kind: 'finish-request', cam05: { frameId: 'capture-42', requestId: '42', test: false, score06: true } });
    const review = page.getByTestId('vision-dialog');
    await expect(review).toContainText('Проверь место входа');
    await expect(review).toContainText('0 из 3 проверено');
    await page.screenshot({ path: info.outputPath('location.png') });
    await review.getByRole('button', { name: 'Подтвердить', exact: true }).click();
    await expect(review.getByTestId('vision-choose-8')).toBeVisible();
    await page.screenshot({ path: info.outputPath('grade.png') });
    await review.getByTestId('vision-choose-8').click();
    await review.getByRole('button', { name: 'Исправить точку' }).click();
    expect(await readDiary(page)).toEqual(original);
    await review.getByTestId('target').click();
    await expect(review).toHaveCount(0);
    const stored = currentSeries((await readDiary(page)).entries[0].practice)!.series.shots;
    expect(stored.map(shot => shot.points)).toEqual([10, 9, 8]);
  });
  test(`Score06 resolves score and extra-hit questions before separate save at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    const sample = cam05Capture(sampleSession, '42');
    const observation = { ...sample.observations[0], cam05: undefined, engineVersion: 'score06-paper/1',
      candidates: [], calibration: { quality: 'usable' as const, uncertaintyRadius: .025 },
      score06: { requestId: '42', manualReview: true as const, status: 'ok' as const,
        proposals: [{ x: .25, y: 0 }, { x: 0, y: .25 }, { x: -.15, y: 0 }], pending: [{ x: .4, y: .2 }],
        scoreRanges: [[8,9],[8,8],[9,9]] as const, additional: [{ point: { x: .25, y: 0 }, score: 8 }, { point: { x: .25, y: 0 }, score: 8 }] } };
    await enableMockCamera(page, { ...sample, observations: [observation], tracks: [] });
    const original = await readDiary(page);
    await page.getByTestId('vision-open').click();
    await expect.poll(() => cameraCalls(page)).toEqual(['start']);
    await cameraEvent(page, { kind: 'finish-request', cam05: { frameId: 'capture-42', requestId: '42', test: false, score06: true } });
    const review = page.getByTestId('vision-dialog');
    const confirm = review.getByRole('button', { name: 'Подтвердить', exact: true });
    await expect(review).toContainText('2 из 5 проверено');
    await expect(review.getByTestId('vision-choose-8')).toBeVisible();
    await review.getByTestId('vision-choose-9').click();
    await expect(review).toContainText('Это ещё одно попадание?');
    await confirm.click();
    await expect(review).toContainText('Это ещё одно попадание?');
    await review.getByRole('button', { name: 'Удалить', exact: true }).click();
    await expect(review).toContainText('Score06');
    await expect(review).toContainText('Найдено больше стрел');
    await expect(review.getByTestId('vision-score')).toHaveText('34/40');
    expect(await readDiary(page)).toEqual(original);
    await review.getByTestId('vision-save').click();
    await expect(review).toHaveCount(0);
    const stored = currentSeries((await readDiary(page)).entries[0].practice)!.series.shots;
    expect(stored.map(shot => shot.points)).toEqual([9,9,8,8]);
    expect(stored[0].point).toEqual({ x: .25, y: 0 });
  });
}

test('CAM-05 review shows a conditional range and a standalone contact on the captured frame', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  const capture = cam05Capture();
  await enableMockCamera(page, capture, true);
  const original = await readDiary(page);
  await page.getByTestId('vision-open').click();
  const review = page.getByTestId('vision-dialog');
  await expect.poll(() => cameraCalls(page)).toEqual(['start']);
  const frozen = { frameId: capture.frames[0].frameId, requestId: capture.observations[0].cam05!.requestId, test: true };
  await cameraEvent(page, { kind: 'finish-request', cam05: frozen });
  await expect(review.getByRole('status')).toHaveText('Распознаём стрелы…');
  await expect(review.getByRole('progressbar')).toHaveCount(0);
  await expect(review).toContainText('синтетический результат');
  await expect.poll(() => cameraCalls(page)).toEqual(['start', 'finish']);
  await cameraComplete(page);
  const photo = review.getByRole('img', { name: 'Кадр мишени' });
  await expect(photo).toHaveAttribute('src', /\/capture\.png$/);
  await expect(review.getByRole('heading', { name: 'Стрела 1 из 3' })).toBeVisible();
  await expect(review.getByText('10 очков', { exact: true })).toBeVisible();
  await review.getByRole('button', { name: 'Весь кадр' }).click();
  await expect(review.getByRole('img', { name: 'Видимый контакт без привязки' })).toBeVisible();
  await expect(review.getByTestId('photo-callouts').locator('g')).toHaveCount(1);
  await expect(review.getByTestId('shot-4')).toHaveCount(0);
  await review.getByTestId('shot-2').click();
  await expect(review.getByText('Место перекрытия · возможные очки 8–9')).toBeVisible();
  await expect(review.getByRole('button', { name: 'Подтвердить' })).toBeDisabled();
  await review.getByRole('button', { name: 'Исправить', exact: true }).click();
  await expect(photo).toHaveCount(0);
  const target = (await review.getByTestId('target').boundingBox())!;
  await page.mouse.click(target.x + target.width / 2 + Math.min(target.width, target.height) * .44 * .15, target.y + target.height / 2);
  await expect(review.getByRole('button', { name: 'Далее', exact: true })).toBeEnabled();
  await review.getByRole('button', { name: 'К обзору серии', exact: true }).last().click();
  await review.getByRole('button', { name: 'Переснять', exact: true }).click();
  await expect.poll(async () => (await cameraCalls(page)).filter(call => call === 'start').length).toBe(2);
  await cameraEvent(page, { kind: 'finish-request', cam05: { frameId: 'capture-42', requestId: '42', test: true } });
  await expect(review.getByRole('status')).toHaveText('Распознаём стрелы…');
  await expect.poll(async () => (await cameraCalls(page)).filter(call => call === 'finish').length).toBe(2);
  await review.getByRole('button', { name: 'Отмена', exact: true }).click();
  await expect(review).toHaveCount(0);
  await cameraComplete(page);
  await expect(review).toHaveCount(0);
  expect(await readDiary(page)).toEqual(original);
  await page.getByRole('button', { name: 'Отметить промах' }).click();
  await expect(page.getByTestId('shot-1')).toBeEnabled();
});

test('mocked CAM-05 registration refusal retains the opted-in exact PNG and reason without changing the diary', async ({ page }) => {
  const sample = cam05Capture(sampleSession, '1', true);
  const observation = sample.observations[0];
  const bgrSha256 = '4f3975015ebb8e30d20940bcec606aef9c4f635c561b330a3d291d43bdf8d82a';
  const capture = { ...sample, observations: [{ ...observation, engineVersion: 'cam05-reference/1.0.0', registrationVersion: 0,
    image: { ...observation.image, originalToPaper: null }, calibration: { quality: 'unregistered' as const, uncertaintyRadius: null },
    timingsMs: { total: 15, registration: 14, frameAgeAtFreeze: 108, freezeToPng: 87 },
    cam05: { ...observation.cam05!, bgrSha256, test: false, scoringEligible: false,
      status: 'unregistered' as const, mode: null, reason: 'no_supported_arc_model' } }] };
  await enableMockCamera(page, capture);
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 440; canvas.height = 580;
    canvas.getContext('2d')!.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.route('**/_capacitor_file_/**/capture.png', route => route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') }));
  const original = await readDiary(page);
  const diagnosticsPath = '/src/vision/diagnostics.ts';
  await page.evaluate(async path => { const diagnostics = await import(path); diagnostics.setDiagnosticConsent(true); }, diagnosticsPath);
  await page.getByTestId('vision-open').click();
  await expect.poll(() => cameraCalls(page)).toEqual(['start']);
  await cameraEvent(page, { kind: 'finish-request', cam05: { frameId: 'capture-1', requestId: '1', test: false } });
  const review = page.getByTestId('vision-dialog');
  await expect(review.getByText('CAM-05 · 15 мс')).toBeVisible();
  await expect(review.getByText(/no_supported_arc_model/)).toBeVisible();
  await expect(review.getByText('0 из 0 проверено')).toHaveCount(0);
  await expect(review.getByTestId('vision-save')).toHaveCount(0);
  const saved = await page.evaluate(async path => {
    const diagnostics = await import(path);
    const cases = await diagnostics.readDiagnosticCases();
    const attempt = cases[0].attempts[0];
    const frame = attempt.frames[0];
    const bytes = new Uint8Array(await frame.png.arrayBuffer());
    const saved = attempt.observations[0];
    return { count: cases.length, reason: saved.cam05.reason, bgrSha256: saved.cam05.bgrSha256,
      freezeToPng: saved.timingsMs.freezeToPng, png: btoa(String.fromCharCode(...bytes)) };
  }, diagnosticsPath);
  expect(saved).toEqual({ count: 1, reason: 'no_supported_arc_model', bgrSha256, freezeToPng: 87, png });
  expect(await readDiary(page)).toEqual(original);
  await page.evaluate(async path => { const diagnostics = await import(path); await diagnostics.clearVisionDiagnostics(); diagnostics.setDiagnosticConsent(false); }, diagnosticsPath);
  await review.getByRole('button', { name: 'Переснять', exact: true }).click();
  await expect.poll(async () => (await cameraCalls(page)).filter(call => call === 'start').length).toBe(2);
  await cameraEvent(page, { kind: 'finish-request', cam05: { frameId: 'capture-1', requestId: '1', test: false } });
  await expect(review.getByText(/no_supported_arc_model/)).toBeVisible();
  const summary = await page.evaluate(async path => (await import(path)).diagnosticSummary(), diagnosticsPath);
  expect(summary.frames).toBe(0);
  expect(await readDiary(page)).toEqual(original);
});

test('CAM-05 analysis error can be retaken and a cancelled attempt cannot replace the retry', async ({ page }) => {
  const capture = cam05Capture();
  await enableMockCamera(page, capture, true);
  await page.getByTestId('vision-open').click();
  const review = page.getByTestId('vision-dialog');
  await expect.poll(() => cameraCalls(page)).toEqual(['start']);
  await cameraEvent(page, { kind: 'finish-request', cam05: { frameId: 'capture-42', requestId: '42', test: true } });
  await expect.poll(() => cameraCalls(page)).toEqual(['start', 'finish']);
  await cameraEvent(page, { kind: 'aborted', sequence: 3, reason: 'analysis-error' });
  await expect(review.getByRole('alert')).toContainText('Не удалось распознать стрелы');
  await review.getByRole('button', { name: 'Переснять', exact: true }).click();
  await expect.poll(async () => (await cameraCalls(page)).filter(call => call === 'start').length).toBe(2);
  await cameraComplete(page);
  await expect(review.getByRole('img', { name: 'Кадр мишени' })).toHaveCount(0);
  await cameraEvent(page, { kind: 'finish-request',
    cam05: { frameId: capture.frames[0].frameId, requestId: capture.observations[0].cam05!.requestId, test: true } });
  await expect.poll(async () => (await cameraCalls(page)).filter(call => call === 'finish').length).toBe(2);
  await cameraComplete(page);
  await expect(review.getByRole('img', { name: 'Кадр мишени' })).toBeVisible();
});

test('native finish opens an upright unregistered image and accepts a different count on the virtual target', async ({ page }) => {
  await enableMockCamera(page);
  const original = await readDiary(page);
  await page.getByTestId('vision-open').click();
  const review = page.getByTestId('vision-dialog');
  await expect.poll(() => cameraCalls(page)).toEqual(['start']);
  await expect(review.getByTestId('vision-camera-preview')).toHaveCount(0);
  await cameraEvent(page, { kind: 'finish-request', sessionId: sampleSession });
  await cameraEvent(page, { kind: 'finish-request' });
  const photo = review.getByRole('img', { name: 'Кадр мишени' });
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([440, 580]);
  await expect(review.getByTestId('vision-save')).toHaveCount(0);
  await expect(review.getByTestId('vision-photo')).not.toHaveAttribute('data-editing');
  await review.getByRole('button', { name: '+ Добавить попадание', exact: true }).click();
  await review.getByRole('button', { name: 'Кадр', exact: true }).click();
  await review.getByTestId('vision-photo').click();
  await expect(review.getByRole('heading', { name: 'Добавить попадание' })).toBeVisible();
  await expect(review.getByRole('button', { name: 'Мишень', exact: true })).toBeEnabled();
  await review.getByRole('button', { name: 'Мишень', exact: true }).click();
  await review.getByTestId('target').click();
  for (let index = 1; index < 4; index++) {
    await review.getByRole('button', { name: 'Действия серии', exact: true }).click();
    await review.getByRole('dialog', { name: 'Действия серии' }).getByRole('button', { name: '+ Добавить попадание', exact: true }).click();
    await review.getByTestId('target').click();
  }
  await expect(review.getByTestId('shot-4')).toBeEnabled();
  expect(await readDiary(page)).toEqual(original);
  expect(await cameraCalls(page)).toEqual(['start', 'finish']);
  await review.getByTestId('vision-save').click();
  await expect(review).toHaveCount(0);
  expect(currentSeries((await readDiary(page)).entries[0].practice)!.series.shots).toHaveLength(4);
  await expect.poll(() => cameraCalls(page)).toContain('release');
});

test('native permission denial and close leave the manual training input available', async ({ page }) => {
  await enableMockCamera(page);
  const original = await readDiary(page);
  const review = page.getByTestId('vision-dialog');
  await page.getByTestId('vision-open').click();
  await expect.poll(() => cameraCalls(page)).toEqual(['start']);
  await cameraEvent(page, { kind: 'aborted', reason: 'permission-denied' });
  await expect(review.getByRole('alert')).toContainText('Нет разрешения на камеру');
  await review.getByRole('button', { name: 'Вернуться к тренировке', exact: true }).last().click();
  await expect(review).toHaveCount(0);
  await page.getByTestId('vision-open').click();
  await expect.poll(async () => (await cameraCalls(page)).filter(call => call === 'start').length).toBe(2);
  await cameraEvent(page, { kind: 'aborted', reason: 'closed' });
  await expect(review).toHaveCount(0);
  expect(await readDiary(page)).toEqual(original);
  await page.getByRole('button', { name: 'Отметить промах' }).click();
  const shots = currentSeries((await readDiary(page)).entries[0].practice)!.series.shots;
  expect(shots).toEqual([{ point: null, points: 0, code: 'M' }]);
  expect(await cameraCalls(page)).not.toContain('finish');
});

test('a native axis requires manual placement on the 2D target before short-series save', async ({ page }) => {
  await enableMockCamera(page, nativeAxisCapture());
  const original = await readDiary(page);
  await page.getByTestId('vision-open').click();
  await expect.poll(() => cameraCalls(page)).toEqual(['start']);
  await cameraEvent(page, { kind: 'finish-request' });
  const review = page.getByTestId('vision-dialog');
  await review.getByTestId('shot-1').click();
  await expect(review.getByRole('img', { name: 'Предполагаемая ось древка' })).toBeVisible();
  await expect(review.getByRole('button', { name: 'Подтвердить', exact: true })).toBeDisabled();
  await review.getByRole('button', { name: 'Исправить', exact: true }).click();
  await expect(review.getByRole('img', { name: 'Кадр мишени' })).toHaveCount(0);
  const target = (await review.getByTestId('target').boundingBox())!;
  await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
  await review.getByRole('button', { name: 'Далее', exact: true }).click();
  expect(await readDiary(page)).toEqual(original);
  await review.getByTestId('vision-save').click();
  await review.getByRole('button', { name: 'Записать короткую серию · 1 стрелу' }).click();
  await expect(review).toHaveCount(0);
  expect(currentSeries((await readDiary(page)).entries[0].practice)!.series.shots).toHaveLength(1);
});

test('guided CAM-05 opens before diagnostic copy and records later manual diary scores', async ({ page }) => {
  const sample = cam05Capture(sampleSession, '42');
  const observation = sample.observations[0];
  const candidates = [{x: .25,y:0},{x:0,y:.25},{x:-.15,y:0}].map((point, index) => {
    const contact = { x: 320.5 + 180 * point.y, y: 239.5 - 180 * point.x };
    return { ...observation.candidates[0], id: 'hit-' + index, point,
      axis: [{ x: contact.x + 80, y: contact.y + 70 }, contact] as const,
      cam05: { ...observation.candidates[0].cam05!, contact, scoreRange: [index === 2 ? 9 : 8,index === 2 ? 9 : 8] as const } };
  });
  const capture = { ...sample,
    observations: [{ ...observation, engineVersion: 'cam05-reference/1.0.0', candidates,
      cam05: { ...observation.cam05!, test: false, scoringEligible: true, unassigned: [] } }],
    tracks: candidates.map((candidate,index) => ({ ...sample.tracks[0], id: 'track-' + index, point: candidate.point,
      observations: [{ frameId: observation.frameId, candidateId: candidate.id }] })) };
  await enableMockCamera(page, capture);
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 440; canvas.height = 580;
    canvas.getContext('2d')!.fillRect(0,0,440,580);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  let diagnosticFetch = false;
  await page.route('**/_capacitor_file_/**/capture.png', async route => {
    if (route.request().resourceType() === 'fetch') { diagnosticFetch = true; await wait; }
    await route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') });
  });
  const diagnosticsPath = '/src/vision/diagnostics.ts';
  await page.evaluate(async path => (await import(path)).setDiagnosticConsent(true), diagnosticsPath);
  const review = page.getByTestId('vision-dialog');
  try {
    await page.getByTestId('vision-open').click();
    await expect.poll(() => cameraCalls(page)).toEqual(['start']);
    await cameraEvent(page, { kind:'finish-request', cam05:{frameId:'capture-42',requestId:'42',test:false} });
    await expect(review.getByRole('heading',{name:'Стрела 1 из 3'})).toBeVisible({timeout:2000});
    await expect.poll(() => diagnosticFetch).toBe(true);
    await expect(review.getByText('8 очков',{exact:true})).toBeVisible();
    await review.getByRole('button',{name:'Подтвердить',exact:true}).click();
    await expect(review.getByRole('heading',{name:'Стрела 2 из 3'})).toBeVisible();
  } finally { release(); }
  await review.getByRole('button',{name:'Исправить',exact:true}).click();
  await expect(review.getByRole('button',{name:'Мишень',exact:true})).toHaveAttribute('aria-pressed','true');
  const target = (await review.getByTestId('target').boundingBox())!;
  await page.mouse.click(target.x+target.width/2+Math.min(target.width,target.height)*.44*.15,target.y+target.height/2);
  await expect(review.getByText('9 очков',{exact:true})).toBeVisible();
  await review.getByRole('button',{name:'Далее',exact:true}).click();
  await expect(review.getByRole('heading',{name:'Стрела 3 из 3'})).toBeVisible();
  await review.getByRole('button',{name:'Исправить',exact:true}).click();
  await review.getByRole('button',{name:'Лишнее попадание',exact:true}).click();
  await expect(review.getByRole('heading',{name:'Проверка попаданий'})).toBeVisible();
  await review.getByRole('button',{name:'Вернуться к тренировке',exact:true}).click();
  await expect(review).toHaveCount(0);
  for(let i=0;i<3;i++){
    const board=(await page.getByTestId('target').boundingBox())!;
    await page.mouse.click(board.x+board.width/2+Math.min(board.width,board.height)*.44*.15,board.y+board.height/2);
    await expect.poll(async()=>currentSeries((await readDiary(page)).entries[0].practice)!.series.shots.length).toBe(i+1);
  }
  expect(currentSeries((await readDiary(page)).entries[0].practice)!.series.shots.map(shot=>shot.points)).toEqual([9,9,9]);
  const saved = await page.evaluate(async path => {
    const { readDiagnosticCases } = await import(path);
    const cases=await readDiagnosticCases();
    const item=cases[0];
    return { predictions: item.attempts[0].predictions.map((p: {points:number|null})=>p.points),
      review: item.review.map((r: {label:string;points:number|null;coordinateSource:string})=>({label:r.label,points:r.points,coordinateSource:r.coordinateSource})),
      reviewStatus:item.reviewStatus, rejected:item.rejectedPredictions, actual:item.actualSeries };
  }, diagnosticsPath);
  expect(saved.predictions).toEqual([8,8,9]);
  expect(saved.review).toEqual([{label:'accepted-prediction',points:8,coordinateSource:'prediction'},
    {label:'user-corrected',points:9,coordinateSource:'target'}]);
  expect(saved.reviewStatus).toBe('abandoned');
  expect(saved.rejected).toEqual([expect.objectContaining({trackId:'track-2'})]);
  expect(saved.actual).toMatchObject({source:'diary',status:'recorded',count:3,total:27,shots:[{points:9},{points:9},{points:9}]});
});

test('Score06 postpones a boundary, survives reload and restores the draft on undo', async ({page},info) => {
  const sample = cam05Capture(sampleSession,'42');
  const observation = {...sample.observations[0],cam05:undefined,engineVersion:'score06-paper/1',
    candidates:[], calibration:{quality:'usable' as const, uncertaintyRadius:.025},
    score06:{requestId:'42',manualReview:true as const,status:'ok' as const,
      proposals:[{x:.215,y:0},{x:0,y:.25},{x:-.15,y:0}],pending:[],
      scoreRanges:[[8,9],[8,8],[9,9]] as const}};
  await enableMockCamera(page,{...sample,observations:[observation],tracks:[]});
  const raster = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width=440;canvas.height=580;
    const c=canvas.getContext('2d')!;
    c.fillStyle='#eeeadd';c.fillRect(0,0,440,580);
    for(let i=10;i>0;i--){
      c.fillStyle=['#f5ce41','#d34c40','#419aca','#303337','#fff'][Math.floor((i-1)/2)];
      c.beginPath();c.arc(220,290,i*18,0,Math.PI*2);c.fill();c.stroke();
    }
    return canvas.toDataURL().split(',')[1];
  });
  await page.route('**/_capacitor_file_/**/capture.*',route=>route.fulfill({contentType:'image/png',body:Buffer.from(raster,'base64')}));
  await page.getByTestId('vision-open').click();
  await expect.poll(()=>cameraCalls(page)).toEqual(['start']);
  await cameraEvent(page,{kind:'finish-request',cam05:{frameId:'capture-42',requestId:'42',test:false,score06:true}});
  const dialog=page.getByTestId('vision-dialog');
  await expect(dialog.getByTestId('photo-callouts').locator('text')).toHaveText('8–9');
  await expect(dialog.locator('.arrow-score[data-question]')).toHaveText('8–9');
  await page.screenshot({path:info.outputPath('boundary.png')});
  await dialog.getByText('Уточнить позже').click();
  const pending=page.getByTestId('vision-pending');
  await expect(pending).toContainText('Требует уточнения');
  await page.getByTestId('vision-open').click();
  await expect.poll(async()=> (await cameraCalls(page)).filter(v=>v==='start').length).toBe(2);
  await dialog.getByRole('button',{name:'Вернуться к тренировке'}).click();
  await page.reload();
  await openTraining(page);
  await pending.getByText(/Требует уточнения/).click();
  await dialog.getByText('Уточнить попадания').click();
  await expect(dialog.getByRole('img').first()).toBeVisible();
  await dialog.getByTestId('vision-choose-9').click();
  await expect(pending).toHaveCount(0);
  await page.locator('.vision-saved-status').getByText('Отменить').click();
  await expect(pending).toBeVisible();
  const entry=(await readDiary(page)).entries[0];
  expect(entry.visionDrafts?.[0].result.frames[0].url).toBe('data:image/png;base64,'+raster);
  expect(entry.practice.rounds.flatMap(r=>r.series.flatMap(s=>s.shots))).toHaveLength(0);
});

for (const split of [false,true]) test(`Score06 assigns numbers by hit ID, split=${split}`, async ({page},info) => {
  const practice=emptyPractice();
  practice.numberedArrows=true;
  practice.roundRule={unit:'arrows',limit:split?2:30};
  practice.rounds[0].series[0].conditions={...practice.rounds[0].series[0].conditions,
    equipment:{id:'kit',name:'Комплект',bow:{id:'bow',name:'Лук',category:'recurve'},
      arrows:{id:'arrows',name:'Стрелы',diameterMm:6,numberedCount:2}}};
  await page.addInitScript(practice=>{
    const key='app.fableshot.practice-diary.v1';
    if (!localStorage.getItem(key)) localStorage.setItem(key,JSON.stringify({version:1,
      entries:[{id:'numbers',startedAt:new Date().toISOString(),practice}]}));
  },practice);
  const sample = cam05Capture(sampleSession, '42');
  const observation = { ...sample.observations[0], cam05: undefined, engineVersion: 'score06-paper/1',
    candidates: [], calibration: { quality: 'usable' as const, uncertaintyRadius: .025 },
    score06: { requestId: '42', manualReview: true as const, status: 'ok' as const,
      proposals: [{ x: .25, y: 0 }, { x: 0, y: .25 }, { x: -.15, y: 0 }], pending: [],
      scoreRanges: [[8,8],[8,8],[9,9]] as const } };
  await enableMockCamera(page, { ...sample, observations: [observation], tracks: [] });
  await page.getByTestId('vision-open').click();
  await expect.poll(() => cameraCalls(page)).toEqual(['start']);
  await cameraEvent(page, { kind: 'finish-request', cam05: { frameId: 'capture-42', requestId: '42', test: false, score06: true } });
  const dialog=page.getByTestId('vision-dialog');
  if(split){
    const checks=dialog.getByRole('checkbox');
    await checks.nth(1).check();
    await checks.nth(1).uncheck();
    await checks.nth(2).check();
    await expect(checks.nth(2)).toBeChecked();
    // The final selection replaces the checkboxes with the number question.
    await checks.nth(1).click();
  }
  const numbers=dialog.locator('.vision-actions .physical-arrow-option');
  await expect(numbers).toHaveCount(2);
  await numbers.first().click();
  if(!split){
    await expect(numbers.first()).toBeDisabled();
    await dialog.getByTestId('shot-1').click();
    await page.getByTestId('physical-arrow-quick-2').click();
    await expect(numbers.last()).toBeDisabled();
  }
  await numbers.first().click();
  await page.screenshot({path:info.outputPath('numbers.png')});
  if(split) await numbers.last().click();
  else {
    await expect(numbers.first()).toBeDisabled();
    await expect(numbers.last()).toBeDisabled();
    await dialog.getByText('Не знаю номер').click();
  }
  await expect(dialog).toHaveCount(0);
  const rounds=(await readDiary(page)).entries[0].practice.rounds;
  expect(rounds.map(r=>r.series.flatMap(s=>s.shots.map(h=>h.physicalArrowNumber))))
    .toEqual(split?[[1,2],[1]]:[[2,1,undefined]]);
  expect(rounds.map(r=>r.series.flatMap(s=>s.shots.map(h=>h.points))))
    .toEqual(split?[[8,8],[9]]:[[9,8,8]]);
});
