import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { readFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';
import { openTraining } from './journal-navigation.ts';
import { readDiary } from './stored-journal.ts';
import { nativeCapture, sampleSession } from '../tests/vision-native-sample.ts';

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
  await expect.poll(() => page.evaluate(() => (window as any).testDiagnosticCamera?.ready)).toBe(true);
  await page.evaluate(() => (window as any).testDiagnosticCamera.finish());
  const review = page.getByTestId('vision-dialog');
  await expect(review.getByRole('heading', { name: 'Проверка попаданий' })).toBeVisible();
  return review;
}
async function cases(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/vision/diagnostics.ts';
    const module = await import(/* @vite-ignore */ path);
    return (await module.readDiagnosticCases()).map((c: any) => ({ id: c.id, review: c.review, frames: c.attempts.flatMap((a: any) => a.frames).length }));
  });
}
test('consent is separate; export contains camera data and review; clearing leaves diary intact', async ({page}) => {
  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 440; canvas.height = 580;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#27342b'; context.fillRect(0,0,440,580);
    return canvas.toDataURL('image/jpeg').split(',')[1];
  });
  await page.route('**/src/vision/native-vision-bridge.ts', route => route.fulfill({ contentType: 'text/javascript', body: `
    import { createNativeVision } from '/src/vision/native-vision.ts';
    let emit, attempt;
    window.testDiagnosticCamera = { ready: false, finish() {
      this.ready = false;
      emit({schemaVersion:1,sessionId:attempt.sessionId,sequence:2,kind:'finish-request'});
    }};
    export const cameraVision = createNativeVision({
      async capabilities() { return { schemaVersion: 1, available: true }; },
      async addListener(name, callback) { emit = callback; return { async remove() {} }; },
      async start(context) { attempt = context; window.testDiagnosticCamera.ready = true; },
      async finish({ sessionId }) {
        const result = ${JSON.stringify(nativeCapture())};
        result.sessionId = sessionId;
        result.observations[0].sessionId = sessionId;
        result.frames[0].url = result.frames[0].url.replace('${sampleSession}', sessionId);
        return result;
      },
      async cancel() {}, async release() {}
    }, { available: () => true, origin: () => location.origin,
      convertFileSrc: path => location.origin + '/_capacitor_file_' + path.slice(7) });
  ` }));
  await page.route('**/_capacitor_file_/**/capture.jpg', route => route.fulfill({ contentType: 'image/jpeg', body: Buffer.from(jpeg,'base64') }));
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
  await review.getByRole('button',{name:'+ Добавить попадание',exact:true}).click();
  await review.getByTestId('target').click();
  await review.getByTestId('vision-save').click();
  await review.getByRole('button',{name:'Записать короткую серию · 1 стрелу'}).click();
  await expect(review).toHaveCount(0);
  await expect.poll(async () => (await cases(page))[0]?.review?.[0]?.label).toBe('user-added');
  const diary = await readDiary(page);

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
  expect(exported.review[0].label).toBe('user-added');
  expect(exported.attempts[0].frames).toHaveLength(1);
  expect(JSON.stringify(exported)).not.toContain('file://');
  expect(Object.keys(archive).filter(name => name.endsWith('.jpg'))).toHaveLength(1);

  await page.getByTestId('vision-diagnostic-clear').click();
  await page.getByRole('dialog',{name:'Очистить диагностику'}).getByRole('button',{name:'Очистить',exact:true}).click();
  await expect(page.getByTestId('vision-diagnostic-summary')).toContainText('0 серий · 0 кадров');
  expect(await cases(page)).toEqual([]);
  expect(await readDiary(page)).toEqual(diary);
});
