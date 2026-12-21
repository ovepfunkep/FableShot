import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { readFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';
import { openTraining } from './journal-navigation.ts';
import { readDiary } from './stored-journal.ts';
import { currentSeries } from '../src/practice.ts';
import { cam05Capture, nativeCapture, sampleSession } from '../tests/vision-native-sample.ts';

let server: ViteDevServer;
let origin: string;
test.beforeAll(async () => {
  server = await createServer({ mode: 'development', define: { 'import.meta.env.VITE_FABLESHOT_VISION': '"1"' },
    server: { host: '127.0.0.1', port: 0, strictPort: true, open: false } });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') throw new Error('Vision dev server is unavailable');
  origin = 'http://127.0.0.1:' + address.port;
});
test.afterAll(async () => { await server?.close(); });

async function settings(page: Page) {
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-training').click();
}
async function scan(page: Page) {
  await page.getByTestId('vision-open').click();
  const guide = page.getByTestId('vision-capture-guide');
  if (await guide.isVisible()) await guide.getByTestId('vision-guide-continue').click();
  await expect.poll(() => page.evaluate(() => (window as any).testDiagnosticCamera?.ready)).toBe(true);
  await page.evaluate(() => (window as any).testDiagnosticCamera.finish());
  const review = page.getByTestId('vision-dialog');
  await expect(review).toHaveAttribute('data-phase', 'review');
  return review;
}
async function cases(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/vision/diagnostics.ts';
    const module = await import(/* @vite-ignore */ path);
    return (await module.readDiagnosticCases()).map((c: any) => ({ id: c.id, review: c.review, reviewStatus: c.reviewStatus, actualSeries: c.actualSeries, frames: c.attempts.flatMap((a: any) => a.frames).length }));
  });
}
for (const mode of ['legacy', 'score06-review', 'score06-manual', 'deferred'] as const) {
const score06 = mode !== 'legacy';
const manual = mode === 'score06-manual';
test(`${mode}: consent, exact camera raster, saved diary hits and ZIP export`, async ({page}, testInfo) => {
  const format = score06 ? 'png' : 'jpeg';
  const extension = score06 ? 'png' : 'jpg';
  const raster = await page.evaluate(format => {
    const canvas = document.createElement('canvas');
    canvas.width = 440; canvas.height = 580;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#27342b'; context.fillRect(0,0,440,580);
    return canvas.toDataURL('image/' + format).split(',')[1];
  }, format);
  const base = cam05Capture(sampleSession, '42');
  const capture = score06 ? { ...base, observations: [{ ...base.observations[0], cam05: undefined,
    engineVersion: 'score06-paper/1', candidates: [], calibration: { quality: 'usable', uncertaintyRadius: .025 },
    score06: { requestId: '42', manualReview: true, status: 'ok',
      registration: 'rings', balanced: false, damageAdjusted: true,
      details: [{ positionUncertain: true, uncertaintyMm: 3.5, score: 8, range: [8, 8], nearby: false }],
      pendingDetails: [{ positionUncertain: false, uncertaintyMm: 5, score: 6, range: [6, 6], nearby: false }],
      proposals: [{ x: .25, y: 0 }], pending: [{ x: .4, y: .2 }] } }], tracks: [] } : nativeCapture();
  await page.route('**/src/vision/native-vision-bridge.ts', route => route.fulfill({ contentType: 'text/javascript', body: `
    import { createNativeVision } from '/src/vision/native-vision.ts';
    let emit, attempt;
    window.testDiagnosticCamera = { ready: false, finish() {
      this.ready = false;
      emit({schemaVersion:1,sessionId:attempt.sessionId,sequence:2,kind:'finish-request', ...(${score06} ? {cam05:{frameId:'capture-42',requestId:'42',test:false,score06:true}} : {})});
    }};
    export const cameraVision = createNativeVision({
      async capabilities() { return { schemaVersion: 1, available: true }; },
      async addListener(name, callback) { emit = callback; return { async remove() {} }; },
      async start(context) { attempt = context; window.testDiagnosticCamera.ready = true; },
      async finish({ sessionId }) {
        const result = ${JSON.stringify(capture)};
        result.sessionId = sessionId;
        result.observations[0].sessionId = sessionId;
        result.frames[0].url = result.frames[0].url.replace('${sampleSession}', sessionId);
        return result;
      },
      async cancel() {}, async release() {}
    }, { available: () => true, origin: () => location.origin,
      convertFileSrc: path => location.origin + '/_capacitor_file_' + path.slice(7) });
  ` }));
  await page.route('**/_capacitor_file_/**/capture.' + extension, route => route.fulfill({ contentType: 'image/' + format, body: Buffer.from(raster,'base64') }));
  await page.addInitScript(origin => {
    if (location.origin === origin && !localStorage.getItem('app.fableshot.training-preferences.v1')) {
      localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({version:1, preferences:{
        hideScores:false, averageHundredths:false, animations:true, haptics:false, keepAwake:true, onboardingSeen:true,
      }}));
    }
  }, origin);
  await page.goto(origin);
  await settings(page);
  const diagnostics = page.getByTestId('setting-vision-diagnostics');
  await expect(diagnostics).toHaveAttribute('aria-checked','false');
  await page.getByTestId('setting-vision').click();
  const back = page.getByRole('button',{name:'Назад',exact:true});
  await back.click(); await back.click();
  await openTraining(page);
  let review = await scan(page);
  expect(await cases(page)).toEqual([]);
  if (score06) await review.getByRole('button',{name:'К обзору серии',exact:true}).last().click();
  await review.getByRole('button',{name:'Вернуться к тренировке'}).click();
  await expect(review).toHaveCount(0);

  await page.goto(origin);
  await settings(page);
  await diagnostics.click();
  await expect(diagnostics).toHaveAttribute('aria-checked','false');
  const consent = page.getByRole('dialog',{name:'Разрешить диагностику'});
  await consent.getByRole('button',{name:'Включить',exact:true}).click();
  await expect(diagnostics).toHaveAttribute('aria-checked','true');
  await back.click(); await back.click();
  await openTraining(page);
  review = await scan(page);
  await expect.poll(async () => (await cases(page))[0]?.frames).toBe(1);
  if (mode === 'deferred') {
    await review.getByRole('button', { name: 'Уточнить позже' }).click();
    await expect(review).toHaveCount(0);
    const pending = page.getByTestId('vision-pending');
    await expect(pending).toContainText('Требует уточнения');
    const beforeReload = await readDiary(page);
    const draft = beforeReload.entries[0].visionDrafts?.[0];
    expect(draft?.result.frames[0].url).toBe('data:image/png;base64,' + raster);
    expect(beforeReload.entries[0].practice.rounds.flatMap(r => r.series).every(s => !s.shots.length)).toBe(true);
    await page.reload();
    if (!(await pending.isVisible())) await openTraining(page);
    await expect(pending).toContainText('Требует уточнения');
    await pending.getByRole('button', { name: /Требует уточнения/ }).click();
    await expect(review).toHaveAttribute('data-phase', 'review');
    await expect(review.locator('img').first()).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('restored-vision-draft.png') });
    await review.getByRole('button', { name: 'Уточнить попадания' }).click();
    await review.getByRole('button', { name: 'Подтвердить', exact: true }).click();
    await review.getByTestId('vision-save').click();
    await expect(review).toHaveCount(0);
    await expect(pending).toHaveCount(0);
    const saved = await readDiary(page);
    expect(saved.entries[0].practice.rounds[0].series[0].shots).toHaveLength(1);
    await page.locator('.vision-saved-status').getByRole('button', { name: 'Отменить' }).click();
    await expect(pending).toContainText('Требует уточнения');
    expect((await readDiary(page)).entries[0].practice.rounds[0].series[0].shots).toEqual([]);
    return;
  }
  if (manual) {
    await review.getByRole('button',{name:'К обзору серии',exact:true}).last().click();
    await review.getByRole('button',{name:'Вернуться к тренировке'}).click();
    await expect(review).toHaveCount(0);
    // Deliberately different from the algorithm's one proposal.
    await page.getByTestId('target').click();
    await page.getByRole('button',{name:'Отметить промах'}).click();
    await page.getByTestId('target').click();
    await expect.poll(async () => (await cases(page))[0]?.actualSeries?.count).toBe(3);
    await expect.poll(async () => (await cases(page))[0]?.reviewStatus).toBe('abandoned');
    expect((await cases(page))[0].review).toEqual([]);
  } else {
  if (score06) {
    await expect(review).toContainText('Проверь место входа');
    await review.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  } else {
    await review.getByRole('button',{name:'+ Добавить попадание',exact:true}).click();
    await review.getByTestId('target').click();
  }
  await review.getByTestId('vision-save').click();
  if (!score06) await review.getByRole('button',{name:'Записать короткую серию · 1 стрелу'}).click();
  await expect(review).toHaveCount(0);
  await expect.poll(async () => (await cases(page))[0]?.review?.[0]?.label).toBe(score06 ? 'accepted-prediction' : 'user-added');
  }
  const diary = await readDiary(page);
  if (score06 && !manual) {
    const photos = diary.entries[0].galleryPhotos;
    expect(photos).toHaveLength(1);
    expect(photos![0].seriesId).toBe(currentSeries(diary.entries[0].practice)!.series.id);
    expect(photos![0].jpeg).toMatch(/^data:image\/jpeg;base64,\/9j\//);
  }
  const saved = currentSeries(diary.entries[0].practice)!.series.shots;
  const actual = saved.map(({points,code,point}) => ({points,code,point}));
  await expect.poll(async () => (await cases(page))[0]?.actualSeries?.shots).toEqual(actual);
  if (manual) {
    expect(saved).toHaveLength(3);
    expect(saved.map(s => s.points)).toEqual([10,0,10]);
    await page.getByTestId('next-end').click();
    await page.getByTestId('target').click();
    await expect.poll(async () => (await cases(page))[0]?.actualSeries?.shots).toEqual(actual);
  }
  const finalDiary = await readDiary(page);

  await page.goto(origin);
  await settings(page);
  await expect(page.getByTestId('vision-diagnostic-summary')).toContainText('1 серий · 1 кадров');
  await diagnostics.click();
  await expect(diagnostics).toHaveAttribute('aria-checked','false');
  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('vision-diagnostic-export').click();
  const download = await downloadPromise;
  const path = await download.path();
  expect(path).toBeTruthy();
  const archive = unzipSync(new Uint8Array(await readFile(path!)));
  const casePath = Object.keys(archive).find(name => name.endsWith('/case.json'))!;
  const exported = JSON.parse(strFromU8(archive[casePath]));
  if (manual) {
    expect(exported.reviewStatus).toBe('abandoned');
    expect(exported.review).toEqual([]);
  } else expect(exported.review[0].label).toBe(score06 ? 'accepted-prediction' : 'user-added');
  expect(exported.actualSeries.shots).toEqual(actual);
  expect(exported.actualSeries.count).toBe(actual.length);
  expect(exported.actualSeries.total).toBe(actual.reduce((sum,s) => sum + s.points,0));
  if (score06) {
    expect(exported.attempts[0].observations[0].score06).toEqual(capture.observations[0].score06);
    if (!manual) expect(exported.review[0].score06Proposal.index).toBe(0);
    expect(exported.attempts[0].missingFrames).toBe(0);
  }
  expect(exported.attempts[0].frames).toHaveLength(1);
  expect(JSON.stringify(exported)).not.toContain('file://');
  const frames = Object.keys(archive).filter(name => name.endsWith('.' + extension));
  expect(frames).toHaveLength(1);
  expect(Buffer.from(archive[frames[0]])).toEqual(Buffer.from(raster, 'base64'));

  await expect(page.getByTestId('vision-diagnostics').getByRole('status')).toContainText('диагностика осталась на устройстве');
  expect(await cases(page)).toHaveLength(1);
  await page.getByTestId('vision-diagnostic-clear').click();
  await page.getByRole('dialog',{name:'Очистить диагностику'}).getByRole('button',{name:'Очистить',exact:true}).click();
  await expect(page.getByTestId('vision-diagnostic-summary')).toContainText('0 серий · 0 кадров');
  expect(await cases(page)).toEqual([]);
  expect(await readDiary(page)).toEqual(finalDiary);
});
}

test('only confirmed saves remove the unchanged ZIP snapshot', async ({page}) => {
  await page.route('**/src/document-export.ts*', route => route.fulfill({ contentType: 'text/javascript', body: `
    export function documentExportPayload() { throw Error('Unexpected non-diagnostic export'); }
    export async function exportDocument() {
      const mode = window.diagnosticExportMode;
      if (mode === 'cancel') return { saved: false, opened: false };
      if (mode === 'error') throw Error('Ошибка сохранения');
      return new Promise(resolve => { window.confirmDiagnosticSave = () =>
        resolve({ saved: true, opened: false, saveConfirmed: true }); });
    }`
  }));
  await page.addInitScript(origin => {
    if (location.origin === origin) localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({
      version: 1, preferences: { onboardingSeen: true },
    }));
  }, origin);
  await page.goto(origin);
  async function seed(entries: [string, string | undefined][]) {
    await page.evaluate(async entries => {
      const path = '/src/vision/diagnostics.ts';
      await (await import(/* @vite-ignore */ path)).readDiagnosticCases();
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('fableshot-vision-diagnostics-v1', 1);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('cases', 'readwrite');
          for (const [id, revision] of entries) tx.objectStore('cases').put({
            id, revision, createdAt: Date.now(), spec: { profileId: 'wa-indoor-outer-v1', diameterMm: 400, shaftDiameterMm: 6 },
            attempts: [], review: null, discardedAttempts: 0, bytes: 100,
          });
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onabort = tx.onerror = () => { db.close(); reject(tx.error); };
        };
      });
    }, entries);
  }
  await seed([['unchanged-legacy', undefined], ['changed', 'before']]);
  await settings(page);
  const button = page.getByTestId('vision-diagnostic-export');
  const status = page.getByTestId('vision-diagnostics').getByRole('status');
  for (const [mode, message] of [['cancel', 'Сохранение отменено.'], ['error', 'Ошибка сохранения']]) {
    await page.evaluate(mode => { (window as any).diagnosticExportMode = mode; }, mode);
    await button.click();
    await expect(status).toHaveText(message);
    expect((await cases(page)).map(c => c.id).sort()).toEqual(['changed', 'unchanged-legacy']);
  }
  await page.evaluate(() => { (window as any).diagnosticExportMode = 'save'; });
  await button.click();
  await expect.poll(() => page.evaluate(() => typeof (window as any).confirmDiagnosticSave)).toBe('function');
  await seed([['changed', 'after'], ['new', 'new']]);
  await page.evaluate(() => (window as any).confirmDiagnosticSave());
  await expect(status).toHaveText('ZIP сохранён. Выгруженная диагностика очищена.');
  expect((await cases(page)).map(c => c.id).sort()).toEqual(['changed', 'new']);
});
