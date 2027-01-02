import { expect,test } from '@playwright/test';
import { advanceSeries,appendShot,completePractice,emptyPractice } from '../src/practice.ts';
import { startFreeDuel } from '../src/free-duel.ts';
import { emptyTournamentStart } from '../src/tournaments.ts';
import { readDiary } from './stored-journal.ts';

function session(day:number, title:string, n:number, spar=false) {
  let p=emptyPractice();
  if(spar)p=startFreeDuel(p,{name:'Артём',format:'sets'});
  for(let i=0;i<n;i++){
    if(i)p=advanceSeries(p);
    for(const points of [9,9,8])p=appendShot(p,{points,code:String(points),point:{x:.16,y:0}});
  }
  if(spar) {
    const m=p.sparrings![0];
    m.active=false;
    m.seriesIds=p.rounds.flatMap(r=>r.series.map(s=>s.id));
    m.duel!.ends=[{them:'9 8 8'},{them:'9 9 9'},{them:'24'},{them:'25'},{}];
  }
  const startedAt='2026-12-'+day+'T10:00:00Z';
  return {id:String(day),title,startedAt,practice:completePractice(p,startedAt)};
}

for(const width of [320,390])test('separate tournament days, sparring report and passport '+width,async({page},info)=>{
  await page.setViewportSize({width,height:width===320?705:844});
  await page.emulateMedia({colorScheme:width===320?'light':'dark'});
  const diary={version:1,entries:[session(29,'Тренировка',4,true),session(27,'Дуэли',10),session(26,'Квалификация',20),session(22,'Тренировка',9)],
    tournaments:[{id:'one',title:'Кубок Сибири',from:'2026-12-26',to:'2026-12-27',venue:'',note:'',protocol:'',completed:true,
      starts:[{...emptyTournamentStart(),category:'Баребоу',place:3,participants:16,sessionIds:['26','27']}]}]};
  await page.addInitScript(d=>localStorage.setItem('app.fableshot.practice-diary.v1',JSON.stringify(d)),diary);
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  await expect(page.locator('.day-cup')).toHaveCount(2);
  await expect(page.getByTestId('session-26')).toContainText('Квалификация');
  await expect(page.getByTestId('session-27')).toContainText('Дуэли');
  await expect(page.getByTestId('session-29')).toContainText('6 : 2');
  await page.screenshot({animations:'disabled',path:info.outputPath('history-days.png')});
  await page.getByTestId('session-29').click();
  const rows=page.locator('.match-review .duel-table tbody tr');
  await expect(rows.first().locator('td:nth-child(3) .report-hit')).toHaveText(['9','8','8']);
  await expect(rows.first().locator('td b')).toHaveText(['26','25']);
  await expect(rows.nth(2).locator('td:nth-child(3) .report-hit')).toHaveCount(0);
  await expect(rows.locator('td:last-child')).toHaveText(['2:0','2:2','4:2','6:2']);
  await page.screenshot({animations:'disabled',path:info.outputPath('spar-report.png')});
  await page.getByRole('button',{name:'Назад',exact:true}).click();
  await page.getByTestId('session-26').locator('.day-pass').click();
  await expect(page.getByTestId('tournament-card')).toContainText('Кубок Сибири');
});

test('one shot on the tie target resolves a 5:5 without a sixth regular end',async({page})=>{
  const active=session(29,'Спарринг',5,true);
  active.practice.savedAt=null;
  const m=active.practice.sparrings![0];
  m.active=true;
  m.duel!.ends=Array.from({length:5},()=>({them:'26'}));
  await page.addInitScript(d=>localStorage.setItem('app.fableshot.practice-diary.v1',JSON.stringify(d)),{version:1,entries:[active]});
  await page.goto('./');
  await page.getByTestId('home-start-training').click();
  const tie=page.getByRole('dialog',{name:'Перестрелка 1'});
  await tie.getByTestId('target').click();
  await tie.getByLabel('Артём').fill('10');
  await expect(tie.getByRole('button',{name:'Артём',exact:true})).toBeVisible();
  await tie.getByRole('button',{name:'Вы',exact:true}).click();
  await expect(page.getByTestId('sparring')).toContainText('6:5');
  const p=(await readDiary(page)).entries[0].practice;
  expect(p.sparrings![0].duel!.attempts).toMatchObject([{us:'10',them:'10',decision:'win'}]);
  expect(p.rounds.flatMap(r=>r.series).flatMap(s=>s.shots)).toHaveLength(15);
});

for(const width of [320,390])test('history keeps search and position on return '+width,async({page})=>{
  await page.setViewportSize({width,height:width===320?705:844});
  const entries=Array.from({length:18},(_,i)=>session(29-i,'Зал '+(29-i),3));
  const tournaments=[{id:'one',title:'Кубок',from:'2026-12-17',to:null,venue:'',note:'',protocol:'',completed:true,
    starts:[{...emptyTournamentStart(),sessionIds:['17']}]}];
  await page.addInitScript(d=>localStorage.setItem('app.fableshot.practice-diary.v1',JSON.stringify(d)),{version:1,entries,tournaments});
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  const search=page.getByRole('searchbox');
  await search.fill('Зал');
  const list=page.locator('.journal-content');
  const item=page.getByTestId('session-17');
  await item.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
  const top=()=>list.evaluate(el=>el.scrollTop);
  const position=await top();
  expect(position).toBeGreaterThan(300);
  const check=async()=>{
    await expect(search).toHaveValue('Зал');
    await expect.poll(top).toBe(position);
    await expect(item).toBeInViewport();
  };
  await item.locator('.day-pass').click();
  await expect(page.getByTestId('tournament-card')).toContainText('Кубок');
  await page.getByRole('button',{name:'Назад',exact:true}).click();
  await check();
  await page.getByTestId('session-18').click();
  await page.getByRole('button',{name:'Назад',exact:true}).click();
  await check();
  await page.getByTestId('nav-home').click();
  await expect.poll(top).toBe(0);
  await page.getByTestId('nav-history').click();
  await check();
});

for(const width of [320,390])test('duel table keeps both archers aligned through the deciding arrow '+width,async({page},info)=>{
  await page.setViewportSize({width,height:width===320?705:844});
  await page.emulateMedia({colorScheme:width===320?'light':'dark'});
  const entries=['Артём','Оченьдлиннаяфамилия Александр Александрович','Дарья','Роман','Антон'].map((name,i)=>{
    const entry=session(25-i,'Тренировка',5,true);
    const match=entry.practice.sparrings![0];
    match.opponent=name;
    const d=match.duel!;
    d.ends=['10,8,8','9 7 8','9 7 М','9 10 8','Х 10 10'].map(them=>({them}));
    d.attempts=[{us:'10',them:'10',decision:i?'loss':'win',reason:'Ближе к центру'}];
    if(i===2)d.attempts=[{us:'10',them:'10',decision:'draw',reason:'Повторить'},{us:'10',them:'9'}];
    if(i===3){d.ends[1]={};d.attempts=[];}
    if(i===4){d.format='total';d.attempts=[];}
    return entry;
  });
  await page.addInitScript(d=>localStorage.setItem('app.fableshot.practice-diary.v1',JSON.stringify(d)),{version:1,entries});
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  const report=page.locator('.match-review');
  const table=report.getByRole('table',{name:'Ход встречи'});
  const scores=table.locator('tbody:first-of-type tr:not(.duel-note) td:last-child');
  const attempts=table.locator('.duel-ties .report-hit');
  for(const entry of entries){
    await page.getByTestId('session-'+entry.id).click();
    await expect(table).toBeVisible();
    await expect(report).not.toContainText('Соперник');
    expect(await table.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth)).toBe(true);
    if(entry.id==='25'){
      await expect(table.getByRole('columnheader')).toHaveText(['Сет','Вы','Артём','Счёт']);
      expect(await table.locator('thead th').first().evaluate(h=>h.clientHeight)).toBeLessThan(41);
      await expect(scores).toHaveText(['1:1','3:1','5:1','5:3','5:5']);
      await expect(attempts).toHaveText(['10+','10']);
      await expect(table.locator('.duel-ties td:last-child')).toHaveText('6:5');
      await expect(report.locator('.duel-key')).toContainText('Артём');
      await page.screenshot({path:info.outputPath('sets.png'),animations:'disabled'});
      await report.getByRole('slider').press('Home');
      await expect(report.getByRole('slider')).toHaveAttribute('aria-valuetext','Сет 1 · 1:1');
    }
    if(entry.id==='24')await expect(attempts).toHaveText(['10','10+']);
    if(entry.id==='23')await expect(attempts).toHaveText(['10','10','10','9']);
    if(entry.id==='22')await expect(scores).toHaveText(['1:1','—','—','—','—']);
    if(entry.id==='21'){
      await expect(scores).toHaveText(['26:26','52:50','78:66','104:93','130:123']);
      await page.screenshot({path:info.outputPath('totals.png'),animations:'disabled'});
    }
    await page.getByRole('button',{name:'Назад',exact:true}).click();
  }
});
