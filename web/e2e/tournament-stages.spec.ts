import { expect, test } from '@playwright/test';
import { advanceSeries, appendShot, completePractice, emptyPractice } from '../src/practice.ts';
import { emptyTournamentStart } from '../src/tournaments.ts';
import { readDiary } from './stored-journal.ts';

for (const width of [320,390]) test('explicitly combine split ends '+width,async({page},info)=>{
  await page.setViewportSize({width,height:800});
  let practice=emptyPractice();
  const shot={code:'9',points:9,point:{x:.15,y:0}};
  practice=appendShot(advanceSeries(appendShot(appendShot(practice,shot),shot)),shot);
  const entry={id:'s',title:'Матч',startedAt:'2026-11-10T11:00:00Z',practice:completePractice(practice,'2026-11-10T12:00:00Z')};
  const match={id:'m',entryId:'s',kind:'duel',opponent:'Игрок',result:'',place:null,seriesIds:practice.rounds[0].series.map(s=>s.id),
    duel:{format:'sets',version:1,ends:[{them:'24'}],attempts:[]}};
  const t={id:'t',title:'Кубок',from:'2026-11-10',to:null,venue:'',note:'',protocol:'',
    starts:[{...emptyTournamentStart(),sessionIds:['s'],stages:[match]}]};
  await page.addInitScript(raw=>localStorage.setItem('app.fableshot.practice-diary.v1',raw),
    JSON.stringify({version:1,entries:[entry],tournaments:[t]}));
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-screen').getByRole('button',{name:'Турниры',exact:true}).click();
  const card=page.getByTestId('tournament-card');
  await card.getByRole('button',{name:/Редактировать/}).click();
  const editor=page.getByTestId('tournament-editor');
  await editor.getByText('Этапы и дуэли',{exact:false}).click();
  const stage=editor.getByTestId('stage-editor');
  const join=stage.getByRole('checkbox',{name:/в один сет/});
  await join.check();
  await expect(stage.getByText('Расчёт матча · 2:0')).toBeVisible();
  await join.uncheck();
  await expect(stage.getByText('Расчёт матча',{exact:true})).toBeVisible();
  await join.check();
  await join.scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath('split.png')});
  expect(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await editor.getByRole('button',{name:'Сохранить турнир'}).click();
  await card.getByText('Дуэль · Игрок',{exact:true}).click();
  await expect(card.locator('.ts-score')).toContainText('2 : 0');
  expect((await readDiary(page)).entries[0].practice.rounds[0].series.map(s=>s.shots.length)).toEqual([2,1]);
});

for (const width of [320, 390]) test(`two duels share the original practice at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 800 });
  await page.emulateMedia({ colorScheme: width === 320 ? 'light' : 'dark' });
  let practice = emptyPractice();
  for (let i = 0; i < 10; i++) {
    if (i) practice = advanceSeries(practice);
    for (let n = 0; n < 3; n++) practice = appendShot(practice, { code: '9', points: 9, point: { x: .15, y: 0 } });
  }
  await page.addInitScript(value => {
    const key = 'app.fableshot.practice-diary.v1';
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ version: 1, entries: [
      { id: 'matches', title: 'Плей-офф', startedAt: '2026-11-10T11:00:00Z', practice: value },
    ] }));
  }, completePractice(practice, '2026-11-10T12:00:00Z'));
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-screen').getByRole('button',{name:'Турниры',exact:true}).click();
  await page.getByRole('button', { name: 'Добавить турнир' }).click();
  await page.getByRole('button',{name:'Участвую',exact:true}).click();
  const editor = page.getByTestId('tournament-editor');
  await editor.getByLabel('Название', { exact: true }).fill('Кубок клуба');
  await editor.getByText('Связанные тренировки', { exact: true }).click();
  await editor.getByRole('checkbox', { name: /Плей-офф/ }).check();
  await editor.getByText('Этапы и дуэли').click();
  for (const [i, name] of ['Андрей', 'Павел'].entries()) {
    await editor.getByRole('button', { name: '+ Дуэль' }).click();
    const row = editor.getByTestId('stage-editor').nth(i);
    await row.getByLabel('По серию').selectOption({ label: i ? '10' : '5' });
    await row.getByLabel('Соперник').fill(name);
    await row.getByLabel('Результат').fill(i ? '4:6' : '6:4');
    if (i) {
      await row.getByText('Название и дата').click();
      await row.getByLabel('Название этапа').fill('Четвертьфинал');
      await row.getByLabel('Дата этапа').fill('2026-11-10');
    }
    await expect(row).toContainText('5 сер. · 15 стр.');
    if (i) await expect(row.getByLabel('С серии').locator('option').first()).toBeDisabled();
  }
  await expect(editor).toContainText('Без этапа — 0 сер.');
  const first = editor.getByTestId('stage-editor').first();
  await first.getByText('Расчёт матча').click();
  await first.getByLabel('Формат матча').selectOption('sets');
  await first.getByLabel('Результат').fill('6:5');
  for (const [i, points] of ['25', '28', '9 9 8', '29', '27'].entries())
    await first.getByLabel(`Андрей · очки ${i+1}`).fill(points);
  await expect(first.getByRole('status')).toContainText('Нужна перестрелка');
  await first.getByRole('button', {name:'+ Перестрелка'}).click();
  await first.getByLabel('Наши очки', { exact:true }).fill('10');
  await first.getByLabel('Андрей · очки',{exact:true}).fill('9');
  await expect(first.getByRole('status')).toContainText('Победа в перестрелке');
  const second = editor.getByTestId('stage-editor').nth(1);
  await second.getByText('Расчёт матча').click();
  await second.getByLabel('Формат матча').selectOption('sets');
  for (const [i, outcome] of ['win','loss','win','loss','loss'].entries()) {
    await second.getByLabel(`Исход сета ${i+1}`).selectOption(outcome);
  }
  await expect(second.getByRole('status')).toContainText('Поражение');
  await second.getByLabel('Исход сета 5').selectOption('win');
  await expect(second.getByRole('status')).toContainText('расходится');
  await second.getByLabel('Исход сета 5').selectOption('loss');
  await second.getByLabel('Формат матча').scrollIntoViewIfNeeded();
  expect(await editor.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('editor.png') });
  await editor.getByRole('button', { name: 'Сохранить турнир' }).click();
  const card = page.getByTestId('tournament-card');
  await expect(card).toContainText('Четвертьфинал · Павел');
  await card.getByText('Четвертьфинал · Павел', { exact: true }).click();
  await expect(card.locator('details[open] .ts-score')).toContainText('Поражение');
  await expect(card.locator('details[open] .ts-history .duel-table tbody tr:not(.duel-note)')).toHaveCount(5);
  await card.screenshot({path: info.outputPath('score.png')});
  await card.getByText('Четвертьфинал · Павел', { exact: true }).click();
  await card.getByText('Дуэль · Андрей', { exact: true }).click();
  await expect(card.getByText('Победа в перестрелке')).toBeVisible();
  const match=card.locator('.ts-reports details[open]');
  await expect(match.locator('.cup-dots i')).toHaveCount(5);
  await expect(match.locator('.cup-dots i').nth(2)).toHaveAttribute('data-outcome','win');
  await expect(match.locator('.duel-ties .report-hit')).toHaveText(['10','9']);
  await expect(match.locator('.ts-line')).toHaveCount(0);
  await expect(card).toContainText('135/150 · 15 стр.');
  await card.getByText('Сводка дуэлей').click();
  await card.getByLabel(/Андрей/).check();
  await card.getByLabel(/Павел/).check();
  await expect(card.locator('output')).toContainText('270/300 · 30 стр.');
  expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await card.screenshot({ path: info.outputPath('stages.png') });
  await card.getByRole('button', { name: 'Редактировать Кубок клуба' }).click();
  await editor.getByText(/Этапы и дуэли/).click();
  await editor.getByRole('button', { name: 'Убрать этап 2' }).click();
  await page.getByRole('dialog',{name:'Убрать этап 2?'}).getByRole('button',{name:'Убрать', exact:true}).click();
  await editor.getByRole('button', { name: 'Убрать этап 1' }).click();
  await page.getByRole('dialog',{name:'Убрать этап 1?'}).getByRole('button',{name:'Убрать', exact:true}).click();
  await editor.getByRole('button', { name: 'Сохранить турнир' }).click();
  await expect(editor).toHaveCount(0);
  const diary = await readDiary(page);
  expect(diary.entries).toHaveLength(1);
  expect(diary.entries[0].practice.rounds).toEqual(practice.rounds);
  expect(diary.tournaments?.[0].starts[0].sessionIds).toEqual(['matches']);
});

for(const width of [320,390]) test('a duel spans practices with colliding IDs and a six-arrow series '+width, async({page},info)=>{
  await page.setViewportSize({width,height:width===320?640:844});
  const entries=['Первая','Вторая'].map((title,i)=>{
    let practice=emptyPractice();
    for(let j=0;j<(i?3:6);j++)practice=appendShot(practice,{code:'9',points:9,point:{x:.15,y:0}});
    return {id:'s'+i,title,startedAt:'2026-11-10T11:00:00Z',practice:completePractice(practice,'2026-11-10T12:00:00Z')};
  });
  const match={id:'m',entryId:'s0',kind:'duel',opponent:'Игрок',result:'',place:null,seriesIds:[entries[0].practice.rounds[0].series[0].id],
    duel:{format:'sets',version:1,ends:[{them:'24'},{them:'24'},{them:'24'}],attempts:[]}};
  const t={id:'t',title:'Кубок',from:'2026-11-10',to:null,venue:'',note:'',protocol:'',
    starts:[{...emptyTournamentStart(),sessionIds:['s0','s1'],stages:[match]}]};
  await page.addInitScript(raw=>localStorage.setItem('app.fableshot.practice-diary.v1',raw),
    JSON.stringify({version:1,entries,tournaments:[t]}));
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-tournaments').click();
  const card=page.getByTestId('tournament-card');
  await card.getByRole('button',{name:/Редактировать/}).click();
  const editor=page.getByTestId('tournament-editor');
  await editor.getByText('Этапы и дуэли',{exact:false}).click();
  const stage=editor.getByTestId('stage-editor');
  await stage.getByText(/Другие тренировки этапа/).click();
  await stage.locator('summary').filter({hasText:'Вторая'}).click();
  await stage.getByRole('checkbox',{name:/Серия 1 · 3 стр/}).check();
  await stage.getByRole('checkbox',{name:/Разделить по 3/}).check();
  await expect(stage.getByText('Расчёт матча · 6:0')).toBeVisible();
  await stage.getByText('Расчёт матча · 6:0').scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath('parts.png')});
  await editor.getByRole('button',{name:'Сохранить турнир'}).click();
  await expect(card).toContainText('81/90');
  await expect(card).toContainText('6:0');
  const diary=await readDiary(page);
  expect(diary.entries.map(e=>e.practice.rounds[0].series[0].shots.length).sort()).toEqual([3,6]);
  expect(diary.tournaments![0].starts[0].stages![0].tripleSizes).toEqual([6,3]);
});
