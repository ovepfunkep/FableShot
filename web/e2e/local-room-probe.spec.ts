import { readDiary } from './stored-journal.ts';
import { expect, test } from '@playwright/test';
import { createHash, createHmac, createPublicKey, verify } from 'node:crypto';
import { advanceSeries, appendShot, completePractice, emptyPractice } from '../src/practice.ts';

test('club table shows independent standings and fits mobile and desktop widths', async ({ page }) => {
  const conditions = { distanceMeters: 18, targetProfileId: 'wa-indoor-outer-v1', targetDiameterMm: 400 };
  const make = (id: string, name: string, category: 'male' | 'female', scores: string[]) => ({
    participant: { entryId: id.repeat(64), displayName: name, bowCategory: 'barebow', category },
    series: scores.map((score, index) => ({ entryId: id.repeat(64), displayName: name, ordinal: index + 1,
      result: { points: [...score].reduce((sum, code) => sum + (code === 'T' ? 10 : Number(code)), 0),
        arrows: score.length, bowCategory: 'barebow', conditions, scores: score,
        table: { round: index + 1, series: 1, planned: 3, category } } })),
  });
  const athletes = [make('a', 'Лучник А', 'male', ['TTT', '999']), make('b', 'Лучник Б', 'male', ['888', 'TTT']),
    make('c', 'Лучница В', 'female', ['999', 'TTT'])];
  const savedAt = '2026-11-25T10:00:00Z';
  const practice = completePractice(appendShot(emptyPractice(), { code: '10', points: 10, point: { x: 0, y: 0 } }), savedAt);
  const diary = { version: 1, entries: [{ id: 'club-table', title: 'Клубная тренировка', startedAt: savedAt, practice,
    groupRoomName: 'Клуб', groupRoomHistory: { receivedAt: Date.parse(savedAt), finalizedAt: Date.parse(savedAt),
      participants: athletes.map(person => person.participant), series: athletes.flatMap(person => person.series) } }] };
  await page.addInitScript(diary => localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify(diary)), diary);
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  await page.getByTestId('session-club-table').click();
  await page.getByRole('button', { name: 'Итоги комнаты', exact: true }).click();
  const table = page.getByTestId('room-leaderboard');
  const rows = table.locator('.room-classic-cards > li');
  await expect(rows).toHaveCount(3);
  const a = rows.filter({ hasText: 'Лучник А' }), b = rows.filter({ hasText: 'Лучник Б' });
  await expect(a.getByTestId('room-classic-total')).toContainText('57/60');
  await expect(a.getByLabel('Место 1', { exact: true })).toBeVisible();
  await expect(table.getByTestId('room-board-ordinal')).toHaveText('2 / 2');
  await table.getByRole('group', { name: 'Сортировка личного зачёта' }).getByRole('button', { name: 'За серию', exact: true }).click();
  await expect(a.getByTestId('room-classic-series')).toContainText('27/30');
  await expect(b.getByTestId('room-classic-series')).toContainText('30/30');
  await expect(b.getByLabel('Место 1', { exact: true })).toBeVisible();
  await expect(rows.first()).not.toContainText('Лучник А');
  await table.getByRole('button', { name: 'Предыдущая серия', exact: true }).click();
  await expect(a.getByTestId('room-classic-series')).toContainText('30/30');
  await expect(rows.first()).toContainText('Лучник А');
  await table.getByRole('slider', { name: 'Выбрать серию', exact: true }).fill('1');
  await expect(table.getByTestId('room-board-ordinal')).toHaveText('2 / 2');
  await table.getByRole('button', { name: 'Фильтры таблицы' }).click();
  await page.getByRole('button', { name: 'Зачёт', exact: true }).click();
  await page.getByRole('button', { name: 'По классу и категории', exact: true }).click();
  await page.getByRole('button', { name: 'Готово', exact: true }).click();
  await expect(table.getByText('Баребоу · Женщины', { exact: true })).toBeVisible();
  await expect(table.getByText('Баребоу · Мужчины', { exact: true })).toBeVisible();
  for (const width of [320, 360, 390, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    const dimensions = await table.locator('.room-classic-scroll').evaluate(node => ({ width: node.clientWidth, scroll: node.scrollWidth }));
    expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.width + 1);
    await expect(table.getByRole('group', { name: 'Сортировка личного зачёта' })).toBeVisible();
    await table.screenshot({ path: '../artifacts/club-table-' + width + '.png' });
  }
});

for (const closeEarly of [false, true]) {
  test(`hotspot host ${closeEarly ? 'can close early after a warning' : 'waits for the final participant before closing'}`, async ({ page }) => {
    const secret = 'a'.repeat(32);
    const invite = 'FS1:192.168.43.1:25000:' + secret;
    const roomId = createHash('sha256').update(Buffer.from(secret, 'base64url')).digest('hex');
    const guest = { entryId: 'b'.repeat(64), displayName: 'Гость', bowCategory: 'barebow' };
    const participants = new Map<string, { entryId: string; displayName?: string; bowCategory: string | null; finished?: true }>([[guest.entryId, guest]]);
    const series: { entryId: string; ordinal: number; revision: number; result: { points: number; arrows: number; bowCategory: null } }[] = [];
    let finalizedAt: number | undefined;
    let manual = 0;
    await page.exposeFunction('hotspotOperation', (method: string, options?: { payload: string }) => {
      if (method === 'status') return { invitation: invite, roomId, roomName: 'Клуб', trainingCompletion: true, finalizedAt,
        participantCount: participants.size, finishedCount: [...participants.values()].filter(person => person.finished).length };
      if (method === 'finalizeResults') { manual++; finalizedAt ??= Date.now(); }
      if (method === 'snapshot' || method === 'finalizeResults') {
        return { roomName: 'Клуб', trainingCompletion: true, finalizedAt, participants: [...participants.values()], series };
      }
      const operation = JSON.parse(options!.payload);
      if (operation.action === 'join') {
        expect(finalizedAt).toBeUndefined();
        participants.set(operation.entryId, { entryId: operation.entryId, displayName: operation.displayName, bowCategory: operation.bowCategory });
        return { joined: operation.entryId };
      }
      if (operation.action === 'finish') {
        expect(series).toHaveLength(1);
        expect(operation.revisionTotal).toBe(series[0].revision);
        participants.get(operation.entryId)!.finished = true;
        return { finished: operation.entryId };
      }
      series.push({ entryId: operation.entryId, ordinal: operation.ordinal, revision: operation.revision,
        result: { points: 0, arrows: 1, bowCategory: null } });
      return { endId: operation.endId, revision: operation.revision };
    });
    await page.addInitScript(() => {
      Object.assign(window, { androidBridge: {}, Capacitor: {
        PluginHeaders: [{ name: 'LocalRoomProbe', methods: ['status', 'publish', 'snapshot', 'finalizeResults'].map(name => ({ name, rtype: 'promise' })) }],
        nativePromise: async (_plugin: string, method: string, options?: object) =>
          (window as unknown as { hotspotOperation: (method: string, options?: object) => Promise<unknown> }).hotspotOperation(method, options),
      } });
    });
    await page.goto('./');
    await page.getByTestId('home-group-room').click();
    await page.getByRole('button', { name: 'Начать групповую тренировку' }).click();
    await page.getByTestId('start-training').click();
    await page.getByRole('button', { name: 'Отметить промах' }).click();
    await page.getByRole('button', { name: 'Завершить тренировку', exact: true }).click();
    await page.getByTestId('training-confirm').click();
    const prompt = page.getByTestId('host-close-room');
    await expect(prompt).toContainText('участники больше не смогут обновлять результат');
    await expect.poll(() => [...participants.values()].filter(person => person.finished).length).toBe(1);
    if (closeEarly) {
      await prompt.getByRole('button', { name: 'Закрыть комнату' }).click();
      await expect(page.getByTestId('room-leaderboard').getByTestId('room-status-pill')).toHaveAttribute('aria-label', /Итоги комнаты/);
      expect(manual).toBe(1);
    } else {
      await prompt.getByRole('button', { name: 'Оставить открытой' }).click();
      expect(finalizedAt).toBeUndefined();
      participants.set(guest.entryId, { ...guest, finished: true });
      finalizedAt = Date.now();
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      expect(manual).toBe(0);
    }
    await expect.poll(async () => (await readDiary(page)).entries[0]?.groupRoomHistory?.finalizedAt).toBe(finalizedAt);
  });
}

test('the host can restore a saved room on the current hotspot address', async ({ page }) => {
  const invitation = 'FS1:192.168.44.1:25000:' + 'a'.repeat(32);
  await page.addInitScript(invite => {
    Object.assign(window, { androidBridge: {}, Capacitor: {
      PluginHeaders: [{ name: 'LocalRoomProbe', methods: ['status', 'addresses', 'start', 'finalizeResults'].map(name => ({ name, rtype: 'promise' })) },
        { name: 'DocumentExport', methods: [{ name: 'shareDocuments', rtype: 'promise' }] }],
      nativePromise: async (_plugin: string, method: string, options?: { files: { name: string; mimeType: string; dataBase64: string }[] }) => {
        if (method === 'shareDocuments') {
          const file = options!.files[0];
          document.documentElement.dataset.sharedFile = file.name;
          document.documentElement.dataset.sharedPng = String(file.mimeType === 'image/png' && file.dataBase64.startsWith('iVBOR'));
          return { opened: true };
        }
        if (method === 'addresses') return { addresses: ['192.168.44.1'] };
        if (method === 'start') return { roomName: 'Клуб', invitation: invite, acceptedSeries: 7 };
        if (method === 'finalizeResults') return { roomName: 'Клуб', finalizedAt: Date.now(), participants: [], series: [
          { entryId: 'a'.repeat(64), ordinal: 1, displayName: 'Лиса', result: { points: 28, arrows: 3, bowCategory: 'barebow' } },
        ] };
        return { roomName: 'Клуб', restorable: true };
      },
    } });
  }, invitation);
  await page.goto('./');
  await expect(page.getByTestId('home-group-room')).toBeVisible();
  const positions = await page.locator('.journal-home-training-actions button').evaluateAll(buttons =>
    buttons.map(button => ({ id: button.getAttribute('data-testid'), x: button.getBoundingClientRect().x })));
  expect(positions.sort((a, b) => a.x - b.x).map(button => button.id))
    .toEqual(['home-change-conditions', 'home-start-training', 'home-group-room']);
  await page.getByTestId('home-group-room').click();
  await expect(page.getByText(/Комната сохранена/)).toBeVisible();
  await page.getByRole('button', { name: 'Найти адрес' }).click();
  await page.getByRole('button', { name: 'Восстановить комнату' }).click();
  await expect(page.getByLabel('Код приглашения')).toHaveValue(invitation);
  await expect(page.getByText('Серий · 7')).toBeVisible();
  await page.getByRole('button', { name: 'Подвести итоги' }).click();
  await page.getByRole('button', { name: 'Зафиксировать итоги', exact: true }).click();
  const results = page.getByTestId('room-leaderboard');
  await expect(results.getByTestId('room-status-pill')).toHaveAttribute('aria-label', /Итоги комнаты/);
  await expect(results).toContainText('28/30');
  await results.getByRole('button', { name: 'Поделиться итогами' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-shared-file', 'FableShot-итоги-комнаты.png');
  await expect(page.locator('html')).toHaveAttribute('data-shared-png', 'true');
});

test('Android group training keeps its series queued during an outage and sends it after reconnecting', async ({ page }) => {
  const invitation = 'FS1:192.168.43.1:25000:' + 'a'.repeat(32);
  const uploads: { endId: number; revision: number; result: { scores: string } }[] = [];
  await page.exposeFunction('acceptGroupSeries', ({ payload, publicKey, signature }: { payload: string; publicKey: string; signature: string }) => {
    const operation = JSON.parse(payload);
    const key = Buffer.from(publicKey, 'base64');
    expect(operation.entryId).toBe(createHash('sha256').update(key).digest('hex'));
    expect(verify('sha256', Buffer.from(payload), createPublicKey({ key, format: 'der', type: 'spki' }), Buffer.from(signature, 'base64'))).toBe(true);
    if (operation.action === 'join') return { joined: operation.entryId };
    uploads.push(operation);
    if (uploads.length === 1) return null;
    return { endId: operation.endId, revision: operation.revision };
  });
  await page.addInitScript(({ invite, practice }) => {
    localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({ version: 1, entries: [
      { id: 'personal', startedAt: '2026-11-13T00:00:00Z', practice },
    ] }));
    Object.assign(window, { androidBridge: {}, Capacitor: {
      PluginHeaders: [{ name: 'LocalRoomProbe', methods: ['status', 'publish', 'snapshot'].map(name => ({ name, rtype: 'promise' })) }],
      nativePromise: async (_plugin: string, method: string, options?: { payload: string; publicKey: string; signature: string }) => {
        if (method === 'status') return { invitation: invite, checks: 1, roomName: 'Вольные стрелки' };
        if (method === 'snapshot') {
          if (sessionStorage.getItem('mock-room-offline') === 'true') throw new Error('Нет связи');
          return { participants: [
          { entryId: 'b'.repeat(64), displayName: 'Новичок', bowCategory: 'recurve' },
        ], series: [
          { entryId: 'a'.repeat(64), displayName: 'Алексей', ordinal: 1, result: { points: 22, arrows: 3, bowCategory: 'barebow', hits: 3, scores: '877',
            spread: { positions: 3, squaredDistance: 0, complete: true }, shotPositions: [[.31, 0], [.34, 0], [.36, 0]],
            conditions: { distanceMeters: 18, targetProfileId: 'wa-indoor-outer-v1', targetDiameterMm: 400 } } },
          { entryId: 'a'.repeat(64), ordinal: 2, result: { points: 25, arrows: 3, bowCategory: 'barebow',
            conditions: { distanceMeters: 18, targetProfileId: 'wa-indoor-outer-v1', targetDiameterMm: 400 } } },
        ] };
        }
        const result = await (window as unknown as { acceptGroupSeries(operation: typeof options): Promise<unknown> }).acceptGroupSeries(options);
        if (!result) throw new Error('Нет связи');
        return result;
      },
    } });
  }, { invite: invitation, practice: appendShot(emptyPractice(), { point: null, code: 'M', points: 0 }) });
  await page.goto('./');
  await page.getByTestId('home-group-room').click();
  await page.getByLabel('Имя для комнаты').fill('Иван');
  await page.getByRole('button', { name: 'Начать групповую тренировку' }).click();
  await page.getByRole('button', { name: 'Начать новую', exact: true }).click();
  await page.getByTestId('start-training').click();
  expect((await readDiary(page)).entries[0]).toMatchObject({
    id: 'personal', paused: true, practice: { rounds: [{ series: [{ shots: [{ code: 'M' }] }] }] },
  });
  await page.getByRole('button', { name: 'Отметить промах' }).click();
  await page.getByTestId('next-end').click();
  const status = page.getByTestId('room-sync-status');
  await expect(status).toHaveText('В очереди · 1');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => uploads.length).toBe(1);
  await expect(status).toHaveText('В очереди · 1');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(status).toHaveText('Групповая');
  expect(uploads).toHaveLength(2);
  expect(uploads[0]).toEqual(uploads[1]);
  expect(uploads[0].result.scores).toBe('0');
  expect(uploads[0]).toMatchObject({ displayName: 'Иван' });
  await page.getByRole('button', { name: 'Таблица комнаты' }).click();
  await expect(page.getByText('Алексей', { exact: true })).toBeVisible();
  await expect(page.getByText('Новичок')).toBeVisible();
  await page.getByTestId('room-status-pill').click();
  await page.getByRole('button', { name: 'Как работает комната' }).click();
  const help = page.getByRole('dialog', { name: 'Как работает комната' });
  await help.getByText('Что будет, если закрыть комнату?', { exact: true }).click();
  await expect(help.getByText(/комната закроется автоматически/)).toBeVisible();
  await page.keyboard.press('Escape');
  const alexey = page.locator('[data-room-member]').filter({ hasText: 'Алексей' });
  const roomTable = page.getByTestId('room-leaderboard');
  await expect(alexey.getByTestId('room-classic-total')).toContainText('47/60');
  await roomTable.getByRole('button', { name: 'Предыдущая серия', exact: true }).click();
  await expect(alexey.getByTestId('room-classic-total')).toContainText('22/30');
  await page.getByRole('button', { name: 'За серию', exact: true }).click();
  await expect(alexey.getByTestId('room-classic-series')).toContainText('22/30');
  await alexey.getByRole('button').click();
  const targets = page.getByTestId('room-target-viewer');
  await expect(targets.getByTestId('room-viewer-marker')).toHaveCount(3);
  await expect(targets.getByTestId('line-cut-diamond')).toHaveCount(1);
  await targets.getByRole('button', { name: 'Стрела 1 · 8' }).click();
  await expect(targets.locator('[data-selected="true"]')).toHaveCount(1);
  await targets.getByRole('button', { name: 'Следующая серия на мишени' }).click();
  await expect(targets.getByText('Координаты не переданы')).toBeVisible();
  await targets.getByRole('button', { name: 'Следующий участник' }).click();
  await expect(targets.getByText('Серия не получена')).toBeVisible();
  await targets.getByRole('button', { name: 'Таблица', exact: true }).click();
  await expect(page.getByTestId('room-board-ordinal')).toHaveText('2 / 2');
  await page.getByRole('button', { name: 'Общий результат', exact: true }).click();
  await expect(alexey.getByTestId('room-classic-total')).toContainText('47/60');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Статистика', exact: true }).click();
  await page.evaluate(() => sessionStorage.setItem('mock-room-offline', 'true'));
  await page.context().setOffline(true);
  await page.locator('.report-heading-actions').getByRole('button', { name: 'Таблица комнаты' }).click();
  await expect(page.getByText('Новичок')).toBeVisible();
  await page.getByTestId('room-status-pill').click();
  await expect(page.getByText(/Получено /)).toBeVisible();
  await page.keyboard.press('Escape');
  await roomTable.getByRole('button', { name: 'Предыдущая серия', exact: true }).click();
  await page.getByRole('button', { name: 'За серию', exact: true }).click();
  await alexey.getByRole('button').click();
  await expect(targets.getByTestId('room-viewer-marker')).toHaveCount(3);
  await targets.getByRole('button', { name: 'Таблица', exact: true }).click();
  await page.getByTestId('room-status-pill').click();
  await page.getByRole('button', { name: 'Обновить таблицу' }).click();
  await expect(page.getByRole('dialog', { name: 'Участники и обновление' }).getByText(/Не удалось обновить таблицу/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Новичок')).toBeVisible();
  await page.getByRole('button', { name: 'Фильтры таблицы' }).click();
  await page.getByRole('button', { name: 'Условия', exact: true }).click();
  await page.getByRole('dialog', { name: 'Условия', exact: true }).locator('.choice-picker-options button').nth(1).click();
  await page.getByRole('button', { name: 'Готово' }).click();
  await expect(page.getByText('Новичок')).toHaveCount(0);
  await page.context().setOffline(false);
  await page.evaluate(() => sessionStorage.removeItem('mock-room-offline'));
  await page.getByTestId('room-status-pill').click();
  await page.getByRole('button', { name: 'Обновить таблицу' }).click();
  await expect(page.getByRole('dialog', { name: 'Участники и обновление' }).getByText(/Не удалось обновить таблицу/)).toHaveCount(0);
});

test('joining with an active training sends its closed series and keeps the existing diary entry', async ({ page }) => {
  const invitation = 'FS1:192.168.43.1:25000:' + 'a'.repeat(32);
  const mark = (practice: ReturnType<typeof emptyPractice>) => appendShot(practice, { point: { x: 0, y: 0 }, code: '10', points: 10 });
  const practice = mark(advanceSeries(mark(advanceSeries(mark(emptyPractice())))));
  const published: { ordinal: number; endId: number; revision: number }[] = [];
  await page.exposeFunction('joinExistingRoom', (payload: string) => {
    const operation = JSON.parse(payload);
    if (operation.action === 'join') return { joined: operation.entryId };
    published.push(operation);
    return { endId: operation.endId, revision: operation.revision };
  });
  await page.addInitScript(({ invite, practice }) => {
    if (!localStorage.getItem('app.fableshot.practice-diary.v1')) localStorage.setItem('app.fableshot.practice-diary.v1',
      JSON.stringify({ version: 1, entries: [{ id: 'warmup', startedAt: '2026-11-25T04:00:00Z', practice }] }));
    Object.assign(window, { androidBridge: {}, Capacitor: {
      PluginHeaders: [{ name: 'LocalRoomProbe', methods: ['status', 'publish', 'snapshot'].map(name => ({ name, rtype: 'promise' })) }],
      nativePromise: async (_plugin: string, method: string, options?: { payload: string }) => {
        if (method === 'status') return { invitation: invite, roomName: 'Клуб', cg3: true, pg1: true };
        if (method === 'snapshot') return { participants: [], series: [] };
        return (window as unknown as { joinExistingRoom(payload: string): Promise<unknown> }).joinExistingRoom(options!.payload);
      },
    } });
  }, { invite: invitation, practice });
  await page.goto('./');
  await page.getByTestId('home-group-room').click();
  await page.getByRole('button', { name: 'Начать групповую тренировку' }).click();
  const choice = page.getByTestId('room-training-choice');
  await expect(choice).toContainText('2 сер. · 2 стрел');
  await choice.getByRole('button', { name: 'Войти с этой тренировкой' }).click();
  await expect(page.getByTestId('series-score')).toHaveText('10/10');
  await expect.poll(() => published.map(end => end.ordinal)).toEqual([1, 2]);
  const diary = await readDiary(page);
  expect(diary.entries).toHaveLength(1);
  expect(diary.entries[0]).toMatchObject({ id: 'warmup', groupRoomName: 'Клуб' });
  expect(diary.groupSeries).toHaveLength(1);
  expect(diary.entries[0].practice.rounds[0].series).toHaveLength(3);
  await page.getByTestId('next-end').click();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => published.map(end => end.ordinal)).toEqual([1, 2, 3]);
  expect((await readDiary(page)).entries).toHaveLength(1);
});

test('Android probe exposes a QR and supports retrying a failed invitation', async ({ page }) => {
  const invitation = 'FS1:192.168.43.1:25000:' + 'a'.repeat(32);
  await page.addInitScript(invite => {
    let created = false;
    Object.assign(window, { androidBridge: {}, Capacitor: {
      PluginHeaders: [{ name: 'LocalRoomProbe', methods: ['addresses', 'start', 'status', 'stop', 'check']
        .map(name => ({ name, rtype: 'promise' })) }],
      nativePromise: async (_plugin: string, method: string, options?: { invitation?: string }) => {
        if (method === 'addresses') return { addresses: ['192.168.43.1'] };
        if (method === 'start') created = true;
        if (method === 'stop') created = false;
        if (method === 'start' || method === 'status') return created ? { invitation: invite, checks: 1 } : {};
        if (method === 'check') {
          if (options?.invitation !== invite) throw new Error('Нет ответа от комнаты.');
          return { milliseconds: 42 };
        }
      },
    } });
  }, invitation);
  await page.goto('./');
  await page.getByTestId('home-group-room').click();
  await page.getByRole('button', { name: 'Найти адрес' }).click();
  await page.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(page.getByRole('img', { name: 'QR приглашения в комнату' })).toBeVisible();
  await expect(page.getByLabel('Код приглашения')).toHaveValue(invitation);
  await page.getByRole('button', { name: 'Закрыть комнату' }).click();
  await page.getByRole('button', { name: 'Оставить открытой' }).click();
  await expect(page.getByRole('img', { name: 'QR приглашения в комнату' })).toBeVisible();
  await page.getByRole('button', { name: 'Закрыть комнату' }).click();
  await page.getByRole('button', { name: 'Закрыть для всех' }).click();
  await page.getByRole('button', { name: 'Войти по коду' }).click();
  await page.getByLabel('Код приглашения').fill('expired invitation');
  await page.getByRole('button', { name: 'Проверить связь' }).click();
  await expect(page.getByRole('alert')).toHaveText('Нет ответа от комнаты.');
  await page.getByLabel('Код приглашения').fill(invitation);
  await page.getByRole('button', { name: 'Проверить связь' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Связь установлена' })).toBeVisible();
});

test('published web client authenticates the reply without sending the invite secret', async ({ page, baseURL }) => {
  const site = 'https://ovepfunkep.github.io/FableShot/';
  const secret = Buffer.alloc(24, 5);
  const invitation = `FS1:192.168.43.1:25000:${secret.toString('base64url')}`;
  await page.addInitScript(() => {
    localStorage.setItem('app.fableshot.training-preferences.v1', JSON.stringify({ version: 1, preferences: { onboardingSeen: true } }));
  });
  let attempted = false;
  await page.exposeFunction('answerProbe', (request: string) => {
    expect(request).not.toContain(secret.toString('base64url'));
    const [, nonce, requestProof] = new URL(request).pathname.slice(1).split('/');
    const sign = (step: number) => createHmac('sha256', secret).update(Buffer.from([1, step])).update(Buffer.from(nonce, 'hex')).digest('hex');
    expect(requestProof).toBe(sign(4));
    const result = attempted ? sign(5) : 'invalid';
    attempted = true;
    return result;
  });
  await page.route(`${site}**`, async route => {
    const localUrl = new URL(route.request().url().slice(site.length), baseURL);
    await route.fulfill({ response: await route.fetch({ url: localUrl.href }) });
  });
  await page.goto(site);
  await page.evaluate(() => {
    const fetchNormally = window.fetch;
    window.fetch = async (input, options) => {
      if (typeof input !== 'string' || !input.startsWith('http://192.168.43.1:25000/')) return fetchNormally(input, options);
      return new Response(await (window as unknown as { answerProbe(value: string): Promise<string> }).answerProbe(input));
    };
  });
  await page.getByTestId('home-group-room').click();
  await expect(page.getByRole('heading', { name: 'Создать комнату' })).toHaveCount(0);
  await page.getByLabel('Код приглашения').fill(invitation);
  await page.getByRole('button', { name: 'Проверить связь' }).click();
  await expect(page.getByRole('alert')).toContainText('Нет ответа от комнаты');
  await page.getByRole('button', { name: 'Проверить связь' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Связь установлена' })).toBeVisible();
  await page.getByRole('button', { name: 'Войти в тренировку' }).click();
  await page.getByTestId('start-training').click();
  await expect(page.getByTestId('room-sync-status')).toHaveText('Групповая');
});
