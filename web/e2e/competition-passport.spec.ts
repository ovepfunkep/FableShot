import {test,expect} from '@playwright/test';
import {emptyTournamentStart} from '../src/tournaments.ts';
import {readDiary} from './stored-journal.ts';

test.beforeEach(async({context})=>{
  await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    return url.hostname==='127.0.0.1' || url.hostname==='localhost'?route.continue():route.abort();
  });
});

for (const width of [320,390]) test('passport starts ordinary training and first shot confirms participation '+width,async({page},info)=>{
  await page.setViewportSize({width,height:800});
  const tournaments=['Зимние встречи','Кубок клуба'].map((title,i)=>({
    id:'event'+i,title,from:new Intl.DateTimeFormat('sv-SE').format(new Date()),to:null,venue:'',note:'',protocol:'',
    starts:[{...emptyTournamentStart(),id:'start',category:'Личный зачёт',status:'planned'}]
  }));
  await page.addInitScript(raw=>{
    const key='app.fableshot.practice-diary.v1';
    if(!localStorage.getItem(key))localStorage.setItem(key,raw);
  },JSON.stringify({version:1,entries:[],tournaments}));
  await page.goto('./');
  await page.getByRole('button',{name:/Ближайший турнир.*Выбрать/}).click();
  await expect(page.getByRole('dialog',{name:'Турниры сегодня'}).getByRole('button',{name:/Кубок клуба/})).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-screen').getByRole('button',{name:'Турниры',exact:true}).click();
  const card=page.getByTestId('tournament-card').filter({has:page.getByRole('heading',{name:'Кубок клуба',exact:true})});
  await expect(page.getByTestId('tournament-card')).toHaveCount(2);
  await page.getByRole('combobox',{name:'Ближайшие старты'}).selectOption({label:'Кубок клуба · Личный зачёт'});
  await expect(card.locator('.cup-upcoming')).toHaveCount(1);
  await expect(card.getByRole('button',{name:'Начать тренировку',exact:true})).toHaveCount(1);
  await card.screenshot({path:info.outputPath('start.png')});
  await card.getByRole('button',{name:'Начать тренировку'}).click();
  await expect(page.getByRole('button',{name:'Турнирный старт'})).toContainText('Кубок клуба');
  await page.getByRole('button',{name:'Начать тренировку',exact:true}).click();
  await expect(page.getByTestId('target')).toBeVisible();
  const getStart=async()=> (await readDiary(page)).tournaments!.find(t=>t.id==='event1')!.starts[0];
  expect((await getStart()).status).toBe('planned');
  expect((await readDiary(page)).entries[0].practice.roundRule).toEqual({unit:'arrows',limit:30});
  await page.getByTestId('target').click();
  await expect.poll(async()=> (await getStart()).status).toBe('participated');
});

test('same local match number in two tournaments keeps notes and profiles independent',async({page})=>{
  const tournaments=['Зимние встречи','Весенние встречи'].map((title,i)=>({
    id:'event'+i,title,from:'2026-01-0'+(i+1),to:null,venue:'',note:'',protocol:'',completed:true,
    starts:[{...emptyTournamentStart(),id:'start',stages:[
      {id:'m',kind:'duel',opponent:'Лучник',place:null,entryId:null,seriesIds:[],result:'6:4'}
    ]}]
  }));
  await page.addInitScript(raw=>localStorage.setItem('app.fableshot.practice-diary.v1',raw),
    JSON.stringify({version:1,entries:[],tournaments}));
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-filters').click();
  const filters=page.getByTestId('history-filter-sheet');
  await filters.getByRole('button',{name:'Тип записи'}).click();
  await page.getByRole('button',{name:'Дуэли',exact:true}).click();
  await page.keyboard.press('Escape');
  await expect(filters).toBeHidden();
  await expect(page.getByTestId('history-duel')).toHaveCount(2);
  const duel=page.getByTestId('history-duel').first();
  await duel.locator('summary').click();
  await page.getByTestId('nav-home').click();
  await page.getByTestId('nav-history').click();
  await expect(duel).toHaveJSProperty('open',true);
  const search=page.getByRole('searchbox',{name:'Найти дуэль'});
  await search.click();
  await search.fill('Весенние');
  await expect(search).toHaveValue('Весенние');
  await expect(page.getByTestId('history-duel')).toHaveCount(1);
  await page.getByLabel('Найти дуэль').fill('');
  await page.getByTestId('history-screen').getByRole('button',{name:'Турниры',exact:true}).click();
  await page.getByText('Дуэли · 2',{exact:true}).click();
  await expect(page.getByRole('combobox',{name:'Карточка соперника'}).locator('option')).toHaveCount(3);
  const recent=page.locator('section.ts-block').filter({hasText:'Весенние встречи'}).first();
  await recent.getByText('Лучник · заметка').click();
  await recent.getByLabel('Заметка о встрече').fill('Первая встреча');
  await recent.getByText('Сохранить заметку').click();
  await expect.poll(async()=> (await readDiary(page)).tournaments?.find(t=>t.id==='event1')?.starts[0].stages?.[0].opponentNote).toBe('Первая встреча');
  expect((await readDiary(page)).tournaments?.find(t=>t.id==='event0')?.starts[0].stages?.[0].opponentNote).toBeUndefined();
});

test('local passport requires confirmation and leaves no duplicate after reimport',async({page})=>{
  const start={...emptyTournamentStart(),result:'490',stages:[
    {id:'q',kind:'qualification',opponent:'',place:9,entryId:null,seriesIds:[],result:'490',title:'Пример квалификации'}
  ]};
  const tournament={id:'event',title:'Зимние встречи',from:'2026-01-02',to:null,venue:'',note:'',protocol:'',starts:[start],completed:true};
  const file={name:'test.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({format:'fableshot-tournament-v1',tournament,sessions:[]}))};
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-screen').getByRole('button',{name:'Турниры',exact:true}).click();
  await page.getByText('Импорт паспорта',{exact:true}).click();
  await page.getByLabel('Файл паспорта').setInputFiles(file);
  await page.getByText('Проверить перед сохранением').click();
  await expect(page.getByTestId('tournament-card')).toHaveCount(0);
  await page.getByRole('button',{name:'Сохранить турнир',exact:true}).click();
  await expect(page.getByTestId('tournament-card')).toHaveCount(1);
  await page.getByLabel('Файл паспорта').setInputFiles(file);
  await expect(page.getByText(/уже есть этапы/)).toBeVisible();
  const diary=await readDiary(page);
  expect(diary.tournaments).toHaveLength(1);
  expect(diary.entries).toHaveLength(0);
  expect(diary.achievementLedger?.grants.map(g=>g.id)).toContain('CUP01');
});
