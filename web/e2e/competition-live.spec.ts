import {expect, test} from '@playwright/test';
import {advanceSeries,appendShot,emptyPractice} from '../src/practice.ts';
import {readDiary} from './stored-journal.ts';

for(const width of [320,390])test('live duel full hit area and retained early finish '+width,async({page},info)=>{
  test.setTimeout(80000);
  await page.setViewportSize({width,height:width===320?640:844});
  await page.emulateMedia({colorScheme:width===320?'light':'dark',reducedMotion:width===320?'reduce':'no-preference'});
  let p=emptyPractice();
  for(let n=0;n<5;n++){
    if(n)p=advanceSeries(p);
    for(let i=0;i<3;i++)p=appendShot(p,{points:9,code:'9',point:{x:.16,y:0}});
  }
  p.sparrings=[{id:'live',entryId:'local',kind:'duel',opponent:'Константин Александров-Забайкальский',active:true,
    seriesIds:p.rounds[0].series.map(s=>s.id),place:null,result:'',duel:{version:1,format:'sets',attempts:[],
      ends:[{them:'28'},{them:'26'},{them:'28'},{them:'26'},{}]}}];
  await page.addInitScript(practice=>{
    const key='app.fableshot.practice-diary.v1';
    if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({version:1,entries:[{id:'active',practice,startedAt:'2026-12-27T12:00:00Z'}]}));
  },p);
  await page.goto('./');
  await page.getByTestId('home-start-training').click();
  const spar=page.getByTestId('sparring'),opponent=page.getByTestId('opponent-entry');
  const dialog=page.getByRole('dialog',{name:/Сет [15] ·/});
  const key=(name:string)=>dialog.getByRole('button',{name,exact:true});
  await expect(spar).toContainText('4:4');
  await page.getByRole('button',{name:'Предыдущая серия'}).click();
  await expect(spar).toHaveAccessibleName('Дуэль · серия 4 · 4:4');
  await page.getByRole('button',{name:'Предыдущая серия'}).click();
  await expect(spar).toHaveAccessibleName('Дуэль · серия 3 · 2:4');
  await expect(opponent).toContainText('Сумма 28');
  await page.screenshot({path:info.outputPath('previous.png')});
  await page.getByTestId('next-end').click();
  await page.getByTestId('next-end').click();
  await expect(spar).toHaveAccessibleName('Дуэль · серия 5 · 4:4');
  await page.screenshot({path:info.outputPath('live.png')});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
  await opponent.locator('strong').click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await opponent.locator('b').click();
  await expect(dialog).toBeVisible();
  await page.mouse.click(10,12);
  await expect(dialog).toHaveCount(0);
  await opponent.click({position:{x:4,y:6}});
  const handle=dialog.locator('.sheet-handle');
  // Wait for the entering sheet to stop moving before measuring its drag handle.
  await handle.hover();
  const box=await handle.boundingBox();
  await page.mouse.move(box!.x+5,box!.y+1);
  await page.mouse.down();
  await page.mouse.move(box!.x+5,box!.y+100,{steps:5});
  await page.mouse.up();
  await expect(dialog).toHaveCount(0);
  await opponent.locator('small').click();
  await key('9').click();
  await expect(key('Записать')).toBeDisabled();
  await key('8').click();
  await key('9').click();
  await page.screenshot({path:info.outputPath('keypad.png')});
  await key('Записать 26').click();
  await expect(spar).toContainText('6:4');
  await page.getByRole('button',{name:/^Сет 1 ·/}).click();
  await key('Исход').click();
  await key('Победа').click();
  await expect(page.getByRole('dialog',{name:'Пересчитать результат?'})).toBeVisible();
  await page.screenshot({path:info.outputPath('confirm.png')});
  await page.getByRole('button',{name:'Отмена',exact:true}).click();
  await expect(spar).toContainText('6:4');
  await key('Победа').click();
  await page.getByRole('button',{name:'Пересчитать',exact:true}).click();
  await expect(spar).toContainText('6:2');
  await page.getByRole('button',{name:'Следующая серия',exact:true}).click();
  await expect(spar).toContainText('Победа · 6:2');
  await page.reload();
  await page.getByTestId('home-start-training').click();
  await expect(spar).toContainText('Победа · 6:2');
  await expect(spar).not.toHaveAttribute('data-premiere','true');
  await spar.click();
  await expect(page.getByText('Вне зачёта')).toBeVisible();
  await page.screenshot({path:info.outputPath('result.png')});
  const saved=(await readDiary(page)).entries[0].practice;
  expect(saved.rounds.flatMap(r=>r.series).flatMap(s=>s.shots)).toHaveLength(15);
  expect(saved.sparrings![0].duel!.ends[4].them).toBe('9 8 9');
  expect(saved.sparrings![0].duel!.revisions![0].ends[0].them).toBe('28');
});
