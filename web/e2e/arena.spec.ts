import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import { readStoredJournal } from './stored-journal.ts';

const button = (parent: Locator, name: string) => parent.getByRole('button', { name, exact: true });

async function expectOnlyHostReceipt(page:Page,before:Awaited<ReturnType<typeof readStoredJournal>>['diary']) {
  await expect.poll(async()=> (await readStoredJournal(page)).diary?.achievementLedger?.grants.map(g=>g.id)).toEqual(['CUP09']);
  const {achievementLedger,...rest}=(await readStoredJournal(page)).diary!;
  expect(rest).toEqual(before??{version:1,entries:[]});
  expect(achievementLedger!.grants[0]).toMatchObject({scope:'global',id:'CUP09',earnedAt:expect.any(String)});
}

async function openArena(page: Page) {
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-screen').getByRole('button',{name:'Турниры',exact:true}).click();
  const tournaments = page.getByTestId('tournaments-screen');
  await expect(button(tournaments, 'Добавить турнир')).toBeVisible();
  await button(tournaments, 'Провести турнир').click();
  return page.getByTestId('arena-screen');
}

test('home quick action switches modes without opening and remembers Arena', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.addInitScript(() => {
    Object.assign(window, { androidBridge: {}, Capacitor: {
      PluginHeaders: [{ name: 'LocalRoomProbe', methods: ['status', 'publish', 'snapshot'].map(name => ({ name, rtype: 'promise' })) }],
      nativePromise: async () => ({})
    } });
  });
  await page.goto('./');
  const group = page.getByTestId('home-group-room');
  await expect(group).toBeVisible();
  const bounds = await group.boundingBox();
  if (!bounds) throw Error('missing group button');
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y - 20, { steps: 5 });
  await page.mouse.up();
  const trophy = page.getByTestId('home-arena');
  await expect(trophy).toBeVisible();
  await expect(page.getByTestId('arena-screen')).toHaveCount(0);
  await page.reload();
  await expect(trophy).toBeVisible();
  await trophy.click();
  await expect(page.getByTestId('arena-screen')).toBeVisible();
  await page.getByTestId('arena-screen').getByRole('button', { name: 'Назад', exact: true }).click();
  await trophy.focus();
  await page.keyboard.press('ArrowDown');
  await expect(group).toBeVisible();
  await group.hover();
  await page.mouse.down();
  await expect(page.getByTestId('home-quick-choice')).toBeVisible();
  await page.mouse.up();
  await page.getByTestId('home-quick-choice').getByRole('button', { name: 'Провести турнир' }).click();
  await expect(trophy).toBeVisible();
  await expect(page.getByTestId('arena-screen')).toHaveCount(0);
});

async function register(arena: Locator, names: string[]) {
  for (const name of names) {
    await arena.getByLabel('Имя участника').fill(name);
    await button(arena, 'Добавить участника').click();
    await expect(arena.getByLabel('Имя участника')).toHaveValue('');
  }
}

async function shoot(editor: Locator, codes: string[]) {
  for (const code of codes) await button(editor, code).click();
}

test('mobile organizer resolves a qualification tie and resumes a real match without adding shots to the diary', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const arena = await openArena(page);
  const before = (await readStoredJournal(page)).diary;
  await button(arena, 'Новый турнир').click();
  await arena.getByLabel('Название турнира').fill('Кубок клуба');
  await button(arena, 'Убрать раунд 2').click();
  await arena.getByText('Раунд 1', { exact: true }).click();
  await arena.getByLabel('Серий', { exact: true }).fill('1');
  await arena.getByLabel('Стрел в серии').fill('2');
  await button(arena, 'Создать турнир').click();
  await register(arena, ['Анна', 'Вера', 'Иван']);
  await button(arena, 'Начать квалификацию').click();
  const card = page.getByTestId('arena-card');
  for (const name of ['Анна', 'Вера', 'Иван']) {
    await arena.getByRole('button', { name: new RegExp(name) }).click();
    await expect(button(card, 'X')).toHaveCount(0);
    await shoot(card, [name === 'Иван' ? 'M' : '10']);
    await expect(button(card, 'Подтвердить карточку')).toHaveCount(0);
    await shoot(card, ['9']);
    await button(card, 'Сохранить серию').click();
    await button(card, 'Подтвердить карточку').click();
    await expect(card).toHaveCount(0);
  }
  await expect(button(arena, 'Построить сетку')).toBeDisabled();
  await button(arena, 'Выше №2 · Вера').click();
  await arena.getByLabel('Основание посева').fill('Контрольная стрела');
  await button(arena, 'Построить сетку').click();
  await expect(arena.getByTestId('arena-R4-1')).toContainText('BYE');
  await expect(arena.getByTestId('arena-R4-1')).toContainText('Вера');
  await button(arena, 'Начать дуэли').click();
  await expect(arena.getByTestId('arena-R2-1')).toBeDisabled();
  await arena.getByTestId('arena-R4-2').click();
  const editor = page.getByTestId('arena-match-editor');
  const end = ['10', '9', '9', '8', '8', '8'];
  await shoot(editor, end);
  await button(editor, 'Сохранить ход матча').click();
  await expect(button(editor, 'К сетке')).toBeEnabled();
  await openArena(page);
  await arena.getByRole('button', { name: /Кубок клуба/ }).click();
  await arena.getByTestId('arena-R4-2').click();
  await expect(editor).toContainText('Сеты 2 · 28 очк.');
  await shoot(editor, [...end, ...end]);
  await editor.getByRole('button', { name: /Подтвердить победу.*Анна/ }).click();
  await arena.getByTestId('arena-R2-1').click();
  await shoot(editor, [...end, ...end, ...end]);
  await editor.getByRole('button', { name: /Подтвердить победу.*Вера/ }).click();
  await button(arena, 'Завершить турнир').click();
  await button(arena, 'Подтвердить итоги').click();
  await expect(arena.getByTestId('arena-places')).toContainText(/Вера.*Анна.*Иван/);
  expect(await arena.locator('.arena-bracket').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await button(arena, 'Назад').click();
  await button(arena, 'Назад').click();
  await expect(page.getByTestId('tournaments-screen')).toBeVisible();
  await expectOnlyHostReceipt(page,before);
});

test('damaged local event stays isolated when a new one is created', async ({ page }) => {
  const arena = await openArena(page);
  const key = 'app.fableshot.arena.v1.damaged';
  await page.evaluate(key => localStorage.setItem(key, '{bad'), key);
  await button(arena, 'Обновить список').click();
  await expect(arena.getByRole('alert')).toContainText('damaged');
  await button(arena, 'Новый турнир').click();
  await arena.getByLabel('Название турнира').fill('Другой турнир');
  await button(arena, 'Создать турнир').click();
  await expect(arena.getByLabel('Имя участника')).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe('{bad');
});

test('legacy Android room supplies only the roster, and Arena never publishes to it', async ({ page }) => {
  const invitation = 'FS1:192.168.43.1:2345:' + 'a'.repeat(32);
  const roomId = createHash('sha256').update(Buffer.from('a'.repeat(32), 'base64url')).digest('hex');
  const publish: unknown[] = [];
  await page.exposeFunction('arenaRoomCall', (method: string, options: unknown) => {
    if (method === 'status') return { invitation, roomId, roomName: 'Клуб' };
    if (method === 'snapshot') return { tableV2: true, participants: [
      { entryId: 'b'.repeat(64), displayName: 'Саша' },
    ], series: [{ entryId: 'c'.repeat(64), displayName: 'Без регистрации' }] };
    publish.push(options);
    throw new Error('Unexpected room operation');
  });
  await page.addInitScript(() => {
    Object.assign(window, { androidBridge: {}, Capacitor: {
      PluginHeaders: [{ name: 'LocalRoomProbe', methods: ['status', 'snapshot', 'publish'].map(name => ({ name, rtype: 'promise' })) }],
      nativePromise: (_plugin: string, method: string, options?: object) =>
        (window as unknown as { arenaRoomCall: (method: string, options?: object) => Promise<unknown> }).arenaRoomCall(method, options),
    } });
  });
  const arena = await openArena(page);
  await button(arena, 'Войти по приглашению').click();
  await arena.getByLabel('Код приглашения').fill(invitation);
  await button(arena, 'Войти в турнир').click();
  await expect(arena.getByRole('alert')).toContainText('не поддерживает обмен Arena');
  await button(arena, 'Назад').click();
  await button(arena, 'Новый турнир').click();
  await arena.getByLabel('Название турнира').fill('Локальный клуб');
  await button(arena, 'Создать турнир').click();
  await arena.getByText('Комната организатора').click();
  await button(arena, 'Обновить из комнаты').click();
  await expect(arena.getByAltText('QR приглашения в комнату')).toBeVisible();
  await expect(arena).toContainText('только список участников');
  await expect(arena).not.toContainText('Без регистрации');
  await arena.getByRole('button', { name: /Добавить · Саша/ }).click();
  await expect(arena).toContainText('Комната · bbbbbbbbbbbb');
  await register(arena, ['Саша']);
  await button(arena, 'Назад').click();
  await arena.getByRole('button', { name: /Локальный клуб/ }).click();
  await expect(arena).toContainText('Готовы · 2');
  await button(arena, 'Начать квалификацию').click();
  await expect(arena).toContainText('Подтверждено · 0 из 2');
  expect(publish).toEqual([]);
});

test('club organizer runs warmups, records member-owned arrows and resumes the final on mobile', async ({page}) => {
  await page.setViewportSize({width:360,height:740});
  const arena = await openArena(page);
  const diary = (await readStoredJournal(page)).diary;
  await button(arena,'Новый турнир').click();
  await button(arena,'Клубный').click();
  await arena.getByLabel('Название турнира').fill('Парный старт');
  await arena.getByLabel('Серий квалификации').fill('1');
  await arena.getByLabel('Стрел на участника в серии',{exact:true}).fill('1');
  await arena.getByText('Расширенные настройки',{exact:true}).click();
  await arena.getByLabel('Серий дуэли').fill('1');
  await arena.getByLabel('Стрел на участника в дуэли за серию').fill('1');
  await arena.locator('summary').filter({hasText:/Турнирные очки/}).last().click();
  await arena.getByRole('button',{name:/Клубный пример/}).click();
  await button(arena,'Создать клубный турнир').click();
  const names = ['Лучник А','Лучник Б','Лучник В','Лучник Г'];
  for (const [i,name] of names.entries()) {
    await arena.getByLabel('Имя участника').fill(name);
    await arena.getByLabel('Тип лука').selectOption(i%2 === 0 ? 'compound' : 'barebow');
    await arena.getByLabel('Команда',{exact:true}).fill(i<2 ? 'Север' : 'Юг');
    await arena.getByLabel('Капитан').setChecked(i%2 === 0);
    await arena.getByLabel('Щит',{exact:true}).fill(i<2 ? '1' : '2');
    await arena.getByLabel('Мишень на щите').fill(i%2 === 0 ? 'A' : 'B');
    await button(arena,'Добавить участника').click();
    await expect(arena.getByLabel('Имя участника')).toHaveValue('');
  }
  await button(arena,'Подготовка').click();
  await button(arena,'Пауза').click();
  await button(arena,'Сброс').click();
  await button(arena,'Старт').click();
  await button(arena,'Следующая серия').click();
  await expect(arena.getByText('Разминка без записи · серия 2 из 2')).toBeVisible();
  await expect(button(arena,'Сохранить серию')).toHaveCount(0);
  await button(arena,'Закрыть состав и начать квалификацию').click();
  async function score(name:string,mark:string) {
    const card = arena.locator('details.arena-side').filter({has:page.locator('summary').filter({hasText:name})});
    await card.locator('summary').click();
    await button(card,mark).click();
    await button(card,'Сохранить серию').click();
    await expect(card.locator('summary')).toContainText('→');
  }
  for (const [i,name] of names.entries()) await score(name,i<2 ? '10' : '8');
  await expect(arena.locator('.arena-line').filter({hasText:'Север'}).filter({hasText:'карточек'})).toContainText('19 очк.');
  await button(arena,'Зафиксировать посев').click();
  await openArena(page);
  await arena.getByRole('button',{name:/Парный старт/}).click();
  await arena.getByRole('button',{name:/R2-1/}).click();
  for (const [i,name] of names.entries()) await score(name,i<2 ? '8' : 'X');
  await expect(arena.getByRole('button',{name:/R2-1/})).toContainText('Победа: Юг');
  await button(arena,'Завершить турнир и закрыть карточки').click();
  await expect(arena.getByRole('heading',{name:'Итоги зафиксированы'})).toBeVisible();
  await expectOnlyHostReceipt(page,diary);
});

async function flexClub(page:Page, title:string, size:number) {
  const arena = await openArena(page);
  await button(arena,'Новый турнир').click();
  await button(arena,'Клубный').click();
  await arena.getByLabel('Название турнира').fill(title);
  await arena.getByRole('combobox',{name:'Участники',exact:true}).selectOption(String(size));
  await button(arena,'Создать клубный турнир').click();
  if (size === 2) await arena.getByLabel('Составы команд').selectOption('auto');
  for (const name of ['Анна','Борис','Вера','Глеб'].slice(0,size === 2 ? 4 : 3)) {
    await arena.getByLabel('Имя участника').fill(name);
    await button(arena,'Добавить участника').click();
    await expect(arena.getByLabel('Имя участника')).toHaveValue('');
  }
  if (size === 2) await button(arena,'Применить составы').click();
  await arena.getByLabel('Расстановка по щитам').selectOption('auto');
  await expect(arena.getByText('1 / C',{exact:true})).toBeVisible();
  await button(arena,'Применить расстановку').click();
  await button(arena,'Закрыть состав и начать квалификацию').click();
  return arena;
}

test('club team totals, explicit tie, scoreless winner correction and reload',async ({page}) => {
  await page.setViewportSize({width:360,height:740});
  const arena = await flexClub(page,'Кубок пар',2);
  const diary = (await readStoredJournal(page)).diary;
  await arena.getByLabel('Ввод квалификации').selectOption('aggregate');
  for (const team of ['Команда 1','Команда 2']) {
    await expect(button(arena,'Зафиксировать посев')).toHaveCount(0);
    await arena.getByLabel('Итог · '+team,{exact:true}).fill('0');
    await button(arena,'Сохранить итог · '+team).click();
  }
  await expect(button(arena,'Зафиксировать посев')).toBeDisabled();
  const first = arena.getByLabel('Итог · Команда 1',{exact:true});
  await first.fill('2');
  await expect(button(arena,'Зафиксировать посев')).toHaveCount(0);
  await first.fill('0');
  await button(arena,'Поднять Команда 2').click();
  await arena.getByLabel('Основание порядка при равенстве').fill('Жребий');
  await expect(arena.getByText('Команда 2 / Команда 1',{exact:true})).toBeVisible();
  await button(arena,'Зафиксировать посев').click();
  const final = arena.getByRole('button',{name:/R2-1/});
  await final.click();
  await arena.getByLabel('Результат дуэли').selectOption('winner');
  await arena.getByRole('combobox',{name:'Победитель',exact:true}).selectOption('Команда 1');
  await button(arena,'Подтвердить победу · Команда 1').click();
  await expect(final).toContainText('Победа: Команда 1');
  await expect(final).not.toContainText('0 : 0');
  await final.click();
  await arena.getByRole('combobox',{name:'Победитель',exact:true}).selectOption('Команда 2');
  await expect(button(arena,'Подтвердить победу · Команда 2')).toBeDisabled();
  await arena.getByLabel('Причина исправления').fill('Сверка');
  await button(arena,'Подтвердить победу · Команда 2').click();
  await expect(final).toContainText('Победа: Команда 2');
  await button(arena,'Завершить турнир и закрыть карточки').click();
  await expect(arena.getByLabel('Итоговые места')).toBeVisible();
  await openArena(page);
  await arena.getByRole('button',{name:/Кубок пар/}).click();
  await expect(arena.getByLabel('Итоговые места').locator('li')).toHaveText(['Команда 2','Команда 1']);
  await expectOnlyHostReceipt(page,diary);
});

test('club individual manual seeds without points, bye and mixed match sources',async ({page}) => {
  await page.setViewportSize({width:412,height:850});
  const arena = await flexClub(page,'Личная сетка',1);
  await arena.getByLabel('Ввод квалификации').selectOption('skip');
  await button(arena,'Поднять Борис').click();
  await expect(arena.getByText('Борис / BYE',{exact:true})).toBeVisible();
  await button(arena,'Зафиксировать посев').click();
  const semi = arena.getByRole('button',{name:/R4-2/});
  await semi.click();
  await arena.getByLabel('Результат дуэли').selectOption('total');
  await arena.getByLabel('Анна',{exact:true}).fill('0');
  await arena.getByLabel('Вера',{exact:true}).fill('12');
  await button(arena,'Подтвердить победу · Вера').click();
  await arena.getByRole('button',{name:/R2-1/}).click();
  await arena.getByLabel('Результат дуэли').selectOption('winner');
  await arena.getByRole('combobox',{name:'Победитель',exact:true}).selectOption({label:'Борис'});
  await button(arena,'Подтвердить победу · Борис').click();
  await expect(semi).toBeDisabled();
  await button(arena,'Завершить турнир и закрыть карточки').click();
  await expect(arena.getByLabel('Итоговые места').locator('li')).toHaveText(['Борис','Вера','Анна']);
  await arena.getByText('Пересмотр сетки · версия 1').click();
  await arena.getByRole('combobox',{name:'Матч',exact:true}).selectOption('Q');
  await arena.getByLabel('Основание пересмотра').fill('Новый посев');
  await button(arena,'Вернуться к квалификации').click();
  await button(page.getByRole('dialog',{name:'Открыть квалификацию заново?'}),'Отмена').click();
  await expect(arena.getByLabel('Итоговые места')).toBeVisible();
  await button(arena,'Вернуться к квалификации').click();
  await button(page.getByRole('dialog',{name:'Открыть квалификацию заново?'}),'Открыть').click();
  await expect(button(arena,'Зафиксировать посев')).toBeVisible();
  await expect.poll(async()=> (await readStoredJournal(page)).diary?.achievementLedger?.grants
    .find(g=>g.id==='CUP09')?.competitionChanges?.map(c=>c.valid)).toEqual([true,false]);
  await button(arena,'Зафиксировать посев').click();
  await page.reload();
  const again=await openArena(page);
  await again.getByRole('button',{name:/Личная сетка/}).click();
  await again.getByText('Пересмотр сетки · версия 2').click();
  await again.getByText('Версия 1 · Новый посев').click();
  await expect(again.getByText('R2-1 · Борис',{exact:true})).toBeVisible();
  await expect(again.getByLabel('Итоговые места')).toHaveCount(0);
  await page.reload();
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-tournaments').click();
  await page.getByText('Турнирные достижения · 0',{exact:true}).click();
  await page.getByText('История подтверждений · 2',{exact:true}).click();
  await expect(page.getByText(/Личная сетка · Отозвано · версия 2/)).toBeVisible();
});

test('arena setup stays compact and usable at narrow mobile widths', async ({page}) => {
  await page.setViewportSize({width:320,height:680});
  const arena = await openArena(page);
  await button(arena,'Новый турнир').click();
  await expect(arena.locator('.arena-round[open]')).toHaveCount(0);
  await expect(arena.locator('.arena-round')).toHaveCount(2);
  await expect(arena.getByText('60 стрел',{exact:true})).toBeVisible();
  await arena.getByText('Раунд 1',{exact:true}).click();
  await expect(arena.locator('.arena-round[open]').getByLabel('Серий',{exact:true})).toBeVisible();
  await expect(arena.locator('.arena-round[open]')).toHaveCount(1);
  await arena.getByText('Раунд 1',{exact:true}).click();
  await button(arena,'Клубный').click();
  await expect(arena.getByLabel('Разминочных серий')).toBeVisible();
  await expect(arena.getByLabel('Серий квалификации')).toBeVisible();
  expect(await arena.getByRole('combobox',{name:'Участники',exact:true}).evaluate(el => getComputedStyle(el).backgroundImage)).not.toBe('none');
  await expect(arena.getByLabel('Серий дуэли')).toBeHidden();
  await arena.getByText('Расширенные настройки',{exact:true}).click();
  await expect(arena.getByLabel('Серий дуэли')).toBeVisible();
  await arena.locator('summary').filter({hasText:/Турнирные очки/}).first().click();
  await expect(arena.locator('.arena-map-grid').first()).toBeVisible();
  expect(await arena.locator('.conditions-content').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.setViewportSize({width:390,height:844});
  expect(await arena.locator('.conditions-content').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});
