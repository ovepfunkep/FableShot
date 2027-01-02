import { test, expect, type Page } from '@playwright/test';
import { emptyTournamentStart } from '../src/tournaments.ts';
import { readDiary } from './stored-journal.ts';

const opponent='Александров-Забайкальский Константин';
async function seed(page:Page) {
  const starts=[{
    ...emptyTournamentStart(),id:'start',category:'Личный зачёт',medal:'gold',place:1,participants:32,
    stages:['win','loss','win','win'].map((outcome,i)=>({
      id:'m'+i,kind:'duel',opponent,opponentId:'rival',place:null,entryId:null,seriesIds:[],
      date:'2026-01-0'+(i+1),result:outcome==='win'?'6:0':'0:6',title:'Матч '+(i+1),
      duel:{version:1,format:'sets',ends:Array(3).fill({outcome}),attempts:[]}
    })).concat([]),
  },{...emptyTournamentStart(),id:'team',category:'Смешанные пары',medal:'bronze',place:3}];
  const qualifications=[500,530].map((points,i)=>({
    id:'q'+i,kind:'qualification',opponent:'',place:null,entryId:null,seriesIds:[],
    date:'2026-01-0'+(i+1),result:String(points),rivals:[{name:opponent,id:'rival',arrows:60,points:508,source:'Протокол',conditions:'18 м'}]
  }));
  const tournament={id:'cup',title:'Кубок клуба',from:'2026-01-01',to:'2026-01-04',venue:'',note:'',protocol:'',
    starts:[{...starts[0],stages:[...qualifications,...starts[0].stages!]},starts[1]]};
  await page.addInitScript(raw=>{
    const key='app.fableshot.practice-diary.v1';
    if(!localStorage.getItem(key))localStorage.setItem(key,raw);
  },JSON.stringify({version:1,entries:[],tournaments:[tournament]}));
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-tournaments').click();
}

for(const width of [320,390]) test('interactive rival history and explicit podium at '+width,async({page},info)=>{
  await page.setViewportSize({width,height:width===320?640:844});
  await page.emulateMedia({colorScheme:width===320?'light':'dark',reducedMotion:width===320?'reduce':'no-preference'});
  await seed(page);
  await page.getByRole('button',{name:'Завершить турнир',exact:true}).click();
  await page.getByRole('dialog',{name:'Завершить турнир?'}).getByRole('button',{name:'Завершить',exact:true}).click();
  const sheet=page.getByTestId('cup-award');
  await expect(sheet.getByRole('heading',{name:'Золото'})).toBeVisible();
  await expect(sheet).toContainText('1 место из 32');
  const animated=await sheet.locator('.cup-pendant').first().evaluate(n=>getComputedStyle(n).animationName);
  expect(animated).toBe(width===320?'none':'cup-hang');
  await sheet.evaluate(n=>n.getAnimations({subtree:true}).forEach(a=>a.finish()));
  await page.screenshot({path:info.outputPath('gold.png')});
  await sheet.getByRole('button',{name:/Смешанные пары/}).click();
  await expect(sheet.getByRole('heading',{name:'Бронза'})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await page.locator('.cup-award-link').first().click();
  await expect(sheet.locator('.cup-scene')).not.toHaveAttribute('data-premiere','true');
  await page.mouse.click(10,8);
  await expect(sheet).toBeHidden();
  await page.getByText('Дуэли · 4',{exact:true}).click();
  await page.getByLabel('Карточка соперника').selectOption('rival');
  const story=page.locator('.rival-story');
  await expect(story.locator('.rival-vs b')).toHaveText(['3','1']);
  await story.evaluate(el=>el.scrollIntoView({block:'start'}));
  await page.screenshot({path:info.outputPath('profile.png')});
  const plot=story.getByRole('slider');
  await plot.press('Home');
  await expect(story.locator('.rival-focus')).toContainText('Матч 1');
  const b=(await plot.boundingBox())!;
  await page.mouse.move(b.x+12,b.y+30);
  await page.mouse.down();
  await page.mouse.move(b.x+b.width/2,b.y+30);
  await page.mouse.up();
  await expect(story.locator('.rival-focus')).toContainText('Матч 2');
  await story.locator('.rival-focus').click();
  const graph=page.locator('.rival-book').getByRole('slider',{name:'Счёт по сетам'});
  await expect(graph).toHaveAttribute('aria-valuetext','Сет 3 · 0:6');
  await graph.press('ArrowLeft');
  await expect(graph).toHaveAttribute('aria-valuetext','Сет 2 · 0:4');
  await page.screenshot({path:info.outputPath('graph.png')});
  const qualifications=page.getByRole('slider',{name:'Разница в квалификациях'});
  await qualifications.press('Home');
  await expect(qualifications).toHaveAttribute('aria-valuetext',/−?\-8$/);
  const recent=page.locator('.rival-book .ts-block').filter({has:page.locator('.match-history[open]')});
  await recent.getByText(opponent+' · заметка').click();
  await recent.getByLabel('Заметка о встрече').fill('Работа над темпом');
  await recent.getByText('Сохранить заметку').click();
  await expect.poll(async()=> (await readDiary(page)).tournaments?.[0].starts[0].stages?.find(s=>s.id==='m1')?.opponentNote).toBe('Работа над темпом');
  await expect(page.getByLabel('Карточка соперника')).toHaveValue('rival');
  expect(await page.locator('.rival-book').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
});
