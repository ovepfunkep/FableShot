import { test,expect } from '@playwright/test';
import { readDiary } from './stored-journal.ts';
import { sparRoomName } from '../src/group-sparring.ts';

for(const width of [320,390]) test('shared triples, missing third opponent, reload and history '+width,async({page},info)=>{
  test.setTimeout(80000);
  await page.setViewportSize({width,height:width===320?705:844});
  await page.emulateMedia({colorScheme:width===320?'light':'dark'});
  const participants=['Артём','Анна','Михаил'].map((displayName,i)=>({displayName,entryId:'abc'[i].repeat(64),bowCategory:null}));
  const series=participants.slice(0,2).map(({entryId},i)=>({entryId,ordinal:1,result:{arrows:3,points:i?30:27,bowCategory:null}}));
  let roomName='';
  await page.exposeFunction('roomTest', (method:string,opt?:{roomName:string;payload:string})=>{
    if(method==='addresses')return {addresses:['192.168.43.1']};
    if(method==='start')roomName=opt!.roomName;
    if(method==='status'||method==='start')return roomName?{roomName,invitation:'FS1:192.168.43.1:25000:'+'a'.repeat(32)}:{};
    if(method==='snapshot')return {roomName,participants,series};
    if(method!=='publish')return {};
    const op=JSON.parse(opt!.payload);
    if(op.action==='join')return {joined:op.entryId};
    if(!series.find(row=>row.entryId===op.entryId))series.push({entryId:op.entryId,ordinal:1,result:{arrows:3,points:30,bowCategory:null}});
    return {endId:op.endId,revision:op.revision};
  });
  await page.addInitScript(()=>Object.assign(window,{androidBridge:{}, Capacitor:{
    PluginHeaders:[{name:'LocalRoomProbe',methods:['addresses','start','status','publish','snapshot'].map(name=>({name,rtype:'promise'}))}],
    nativePromise:async (_:string,m:string,o:object)=>(window as any).roomTest(m,o)
  }}));
  await page.goto('./');
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-tournaments').click();
  await page.screenshot({path:info.outputPath('launcher.png')});
  await button('Каждый с каждым').click();
  await button('Найти адрес').click();
  await button('Создать').click();
  await button('Начать групповую тренировку').click();
  expect(roomName).toBe(sparRoomName);
  await page.getByTestId('start-training').click();
  for(let i=0;i<3;i++)await page.getByTestId('target').click();
  await page.getByTestId('next-end').click();
  const bar=page.locator('.group-spar-live');
  await expect(bar).toContainText('Артём 2:0',{timeout:15000});
  await bar.click();
  const card=page.locator('.match-review');
  await expect(card).toContainText('Анна1 : 1');
  await expect(card).toContainText('МихаилЖдём');
  await page.screenshot({path:info.outputPath('pairs.png')});
  await button('Все пары').click();
  await expect(card.locator('details')).toHaveCount(6);
  const pair=card.locator('details').filter({hasText:'Артём · Анна'});
  await pair.locator('summary').click();
  await expect(pair.getByRole('columnheader')).toHaveText(['Сет','Артём','Анна','Счёт']);
  await page.keyboard.press('Escape');
  series.push({entryId:participants[2].entryId,ordinal:1,result:{arrows:3,points:26,bowCategory:null}});
  await page.reload();
  await page.getByTestId('home-start-training').click();
  await expect(bar).toContainText('Михаил 2:0',{timeout:15000});
  await button('Завершить тренировку').click();
  await page.getByTestId('training-confirm').click();
  await expect(card).toContainText('Артём');
  await button('Назад').click();
  await page.getByTestId('nav-history').click();
  await expect(page.locator('.day-meeting')).toContainText('Групповой спарринг');
  const d=await readDiary(page);
  expect(d.entries[0].practice.rounds.flatMap(r=>r.series).flatMap(s=>s.shots)).toHaveLength(3);
  expect(d.tournaments??[]).toHaveLength(0);
});
