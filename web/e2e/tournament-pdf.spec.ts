import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { readDiary } from './stored-journal.ts';
import { advanceSeries, appendShot, completePractice, emptyPractice } from '../src/practice.ts';
import { emptyTournamentStart } from '../src/tournaments.ts';
import { isDiary } from '../src/persistence.ts';

async function fixture(ekp: string, kind: 'draw' | 'qual') {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(readFileSync('public/fonts/manrope-pdf-regular.ttf'), { subset: true });
  const page = doc.addPage([600, 842]);
  const cell = (y: number, x: number, s: string) => page.drawText(s, { font, size: 8, x, y });
  cell(810, 15, 'Кубок клуба (№ ЕКП ' + ekp + ')');
  cell(795, 15, 'Стрелковый клуб');
  cell(780, 15, 'Манеж, с 01.02.2026 по 02.02.2026');
  if (kind === 'draw') {
    cell(760, 20, 'Протокол жеребьёвки (Смена 2)');
    cell(745, 20, 'Мишень Спортсмен');
    for (const [x, s] of [
      [30, '7'],
      [50, 'A'],
      [65, 'ТЕСТОВ Фёдор'],
      [200, 'Север'],
      [355, '1999'],
      [391, 'КМС'],
      [415, 'Бесприцельный лук Мужчины'],
    ] as const)
      cell(730, x, s);
  } else {
    cell(760, 20, 'Бесприцельный лук Мужчины');
    cell(745, 20, 'Место Спортсмен Итог');
    for (const [x, s] of [
      [30, '1'],
      [55, 'ТЕСТОВ Фёдор'],
      [183, '1999'],
      [216, 'КМС'],
      [246, 'Север'],
      [390, '252'],
      [419, '250'],
      [453, '502'],
    ] as const)
      cell(730, x, s);
  }
  cell(18, 20, 'Сведения 1/1 01.02.2026 10:00:00+05:00');
  return { name: 'file.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) };
}

async function open(page: Page) {
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-screen').getByRole('button', { name: 'Турниры', exact: true }).click();
}
for (const width of [320, 390])
  test('tournament documents merge, persist and remember the athlete ' + width, async ({ page }, info) => {
    test.setTimeout(80000);
    await page.setViewportSize({ width, height: width === 320 ? 690 : 844 });
    await page.emulateMedia({ colorScheme: width === 320 ? 'light' : 'dark' });
    await page.route('**/*', (r) => (new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort()));
    await open(page);
    const screen = page.getByTestId('tournaments-screen');
    const review = page.getByTestId('cup-file-review');
    const book = page.getByTestId('cup-browser');
    const input = screen.getByLabel('PDF соревнования', { exact: true }).first();
    const draw = await fixture('123456', 'draw'),
      qual = await fixture('123456', 'qual');
    await screen.getByRole('button', { name: 'Добавить турнир', exact: true }).click();
    await page.getByRole('button',{name:'Участвую',exact:true}).click();
    const form = page.getByTestId('tournament-editor');
    await form.getByLabel('Название', { exact: true }).fill('Первый кубок');
    await form.getByLabel('PDF соревнования').setInputFiles(draw);
    await review.getByRole('button', { name: /ТЕСТОВ Фёдор/ }).click();
    await review.getByRole('button', { name: 'Внести в форму' }).click();
    await expect(form.getByLabel('Название', { exact: true })).toHaveValue('Первый кубок');
    await form.getByRole('button', { name: 'Сохранить турнир' }).click();
    await expect(form).toHaveCount(0);
    await input.setInputFiles([draw, qual]);
    await expect(review).toContainText('Выбрано по предыдущему протоколу');
    await expect(review).toContainText('Новые · 1');
    await review.getByRole('button', { name: 'Обновить турнир', exact: true }).click();
    await expect(book).toContainText('Щит 7A');
    await expect(book).toContainText('502');
    await book.getByRole('button', { name: 'Файлы', exact: true }).click();
    await expect(book.getByLabel('PDF соревнования')).toBeHidden();
    const source = book.locator('details.cup-bout').first();
    await source.locator('summary').click();
    const download = page.waitForEvent('download');
    await source.getByRole('button', {name:'file.pdf'}).click();
    const bytes = await readFile(await (await download).path());
    expect(bytes.equals(draw.buffer) || bytes.equals(qual.buffer)).toBe(true);
    await page.screenshot({path: info.outputPath('files.png')});
    await book.getByRole('button', { name: 'Участники', exact: true }).click();
    await book.getByLabel('Поиск по фамилии').fill('тестов');
    await expect(book.locator('.cup-runner')).toHaveCount(1);
    expect(await book.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('people.png') });
    // The first Escape belongs to the native search field.
    await page.keyboard.press('Escape');
    await expect(book.getByLabel('Поиск по фамилии')).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(book).toHaveCount(0);
    await open(page);
    await expect(screen.getByTestId('tournament-card')).toHaveCount(1);
    expect((await readDiary(page)).tournaments![0].book!.docs).toHaveLength(2);
    await input.setInputFiles(qual);
    await expect(review.getByText(/Такая редакция/)).toBeVisible();
    await expect(review.getByRole('button', { name: 'Обновить турнир' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(review).toHaveCount(0);
    await input.setInputFiles(await fixture('987654', 'draw'));
    await expect(review).toContainText('Выбрано по предыдущему протоколу');
    await review.getByRole('button', { name: 'Сохранить турнир' }).click();
    await expect(book).toContainText('Щит 7A');
    await page.keyboard.press('Escape');
    await expect(book).toHaveCount(0);
    await expect(screen.getByTestId('tournament-card')).toHaveCount(2);
    await input.setInputFiles({ name: 'invalid.pdf', mimeType: 'application/pdf', buffer: Buffer.from('bad') });
    await expect(review.getByRole('alert')).toContainText('invalid.pdf');
    await expect(review.getByRole('button', { name: 'Сохранить турнир' })).toHaveCount(0);
    await page.mouse.click(10, 12);
    await expect(review).toHaveCount(0);
    expect((await readDiary(page)).tournaments).toHaveLength(2);
  });

// Synthetic independent diary days: the same official tournament owns qualification and two bouts.
test('PDF reimport retains two dated practices and three linked stages', async ({page}) => {
  await page.setViewportSize({width:320,height:690});
  function day(id:string, date:string, title:string, n:number) {
    let practice=emptyPractice();
    for(let i=0;i<n;i++) {
      if(i) practice=advanceSeries(practice);
      for(const points of [9,8,7]) practice=appendShot(practice,{points,code:String(points),point:{x:.16,y:0}});
    }
    return {id,title,startedAt:date+'T10:00:00Z',practice:completePractice(practice,date+'T12:00:00Z')};
  }
  const qualDay=day('qualification-day','2026-02-01','Квалификация',20);
  const matchDay=day('match-day','2026-02-02','Дуэли',10);
  const ids=(e:typeof qualDay)=>e.practice.rounds.flatMap(r=>r.series.map(s=>s.id));
  const stages=[
    {id:'q',kind:'qualification',entryId:qualDay.id,seriesIds:ids(qualDay),opponent:'',result:'502',place:null,date:'2026-02-01'},
    {id:'m1',kind:'duel',entryId:matchDay.id,seriesIds:ids(matchDay).slice(0,5),opponent:'Андрей',result:'6:4',decision:'win',place:null,date:'2026-02-02'},
    {id:'m2',kind:'duel',entryId:matchDay.id,seriesIds:ids(matchDay).slice(5),opponent:'Павел',result:'4:6',decision:'loss',place:null,date:'2026-02-02'},
  ];
  const entries=[qualDay,matchDay];
  const tournament={id:'linked-cup',title:'Два соревновательных дня',from:'2026-02-01',to:'2026-02-02',venue:'',note:'',protocol:'',completed:true,
    starts:[{...emptyTournamentStart(),status:'participated',sessionIds:entries.map(e=>e.id),stages}]};
  expect(isDiary({version:1,entries,tournaments:[tournament]})).toBe(true);
  await page.addInitScript(raw=>{
    const key='app.fableshot.practice-diary.v1';
    if(!localStorage.getItem(key))localStorage.setItem(key,raw);
  },JSON.stringify({version:1,entries,tournaments:[tournament]}));
  await open(page);
  const screen=page.getByTestId('tournaments-screen');
  const input=screen.getByLabel('PDF соревнования',{exact:true}).first();
  const review=page.getByTestId('cup-file-review');
  const doc=await fixture('123456','qual');
  await input.setInputFiles(doc);
  await review.getByLabel('Куда добавить').selectOption(tournament.id);
  await review.getByRole('button',{name:/ТЕСТОВ Фёдор/}).click();
  await review.getByRole('button',{name:'Обновить турнир',exact:true}).click();
  await expect(page.getByTestId('cup-browser')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(screen.getByTestId('tournament-card')).toHaveCount(1);
  await input.setInputFiles(doc);
  await expect(review.getByText(/Такая редакция/)).toBeVisible();
  await expect(review.getByRole('button',{name:'Обновить турнир'})).toBeDisabled();
  await page.keyboard.press('Escape');
  const saved=await readDiary(page);
  expect(saved.tournaments).toHaveLength(1);
  expect(saved.tournaments![0].book!.docs).toHaveLength(1);
  expect(saved.tournaments![0].starts[0].sessionIds).toEqual(entries.map(e=>e.id));
  expect(saved.tournaments![0].starts[0].stages).toEqual(stages);
  expect(saved.entries.map(e=>[e.id,e.practice.rounds])).toEqual(entries.map(e=>[e.id,e.practice.rounds]));
  await screen.getByRole('button',{name:'Назад',exact:true}).click();
  await expect(page.locator('.day-cup')).toHaveCount(2);
  await page.getByTestId('session-'+matchDay.id).click();
  const report=page.getByTestId('report-screen').locator('.match-review');
  await expect(report.locator('details > summary')).toHaveCount(2);
  await expect(report.locator('details > summary').nth(0)).toContainText('Андрей');
  await expect(report.locator('details > summary').nth(1)).toContainText('Павел');
  await expect(report.locator('details > summary').nth(0)).toContainText('6:4');
  await expect(report.locator('details > summary').nth(1)).toContainText('4:6');
  await page.getByRole('button',{name:'Назад',exact:true}).click();
  for(const entry of entries) {
    await page.getByTestId('session-'+entry.id).locator('.day-pass').click();
    await expect(screen.getByTestId('tournament-card')).toHaveCount(1);
    await expect(screen.getByTestId('tournament-card')).toContainText(tournament.title);
    await screen.getByRole('button',{name:'Назад',exact:true}).click();
  }
});
