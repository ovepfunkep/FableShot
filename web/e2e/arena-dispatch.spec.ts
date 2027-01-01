import {test,expect} from '@playwright/test';
import {applyClub,createClub,defaultRules,type Action} from '../src/arena-club.ts';

function event(size:number) {
  const rules={...defaultRules,size:1,duelEnds:2,duelArrows:3,bronze:true};
  const order=Array.from({length:size},(_,i)=>'id'+i);
  const audit:Action[]=order.map((id,i)=>({type:'athlete',person:{
    id,name:i===0?'Константин Александров-Забайкальский':'Участник '+(i+1),bow:'barebow',captain:false,
    team:'',shield:String(1+Math.floor(i/2)),face:i%2?'Б':'А',
  }}));
  const binding={stage:'R'+size+'-1',athlete:order[0],training:'room',device:'device',first:1};
  audit.push({type:'start'},{type:'qualification',mode:'skip'},{type:'seed',source:'manual',order},
    {type:'bind',binding},{type:'card',card:{stage:binding.stage,athlete:binding.athlete,end:1,shots:['10','9','7']}},
    {type:'receive',binding,end:1,shots:['10','9','8'],revision:1});
  const log={schema:1,checkedFrom:0,id:'judge',rules,name:'Кубок клуба',audit};
  return JSON.stringify({log,checkpoint:audit.reduce(applyClub,createClub(log.name,rules))});
}

for(const width of [320,390])test('organizer checks a changed arrow and navigates to medals '+width,async({page},info)=>{
  const size=width===320?64:8;
  await page.setViewportSize({width,height:width===320?640:844});
  await page.emulateMedia({colorScheme:width===320?'light':'dark'});
  await page.addInitScript(raw=>localStorage.setItem('app.fableshot.arena.club.v1.judge',raw),event(size));
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-screen').getByRole('button',{name:'Турниры',exact:true}).click();
  const arena=page.getByTestId('arena-screen');
  await page.getByRole('button',{name:'Присоединиться',exact:true}).click();
  await expect(arena.getByLabel('Код приглашения')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(arena).toBeHidden();
  await page.getByText('Провести турнир',{exact:true}).click();
  await arena.getByText('Кубок клуба',{exact:true}).click();
  const dispute=arena.getByRole('button',{name:/Сверить 26 и 27/});
  await expect(dispute).toBeVisible();
  await page.screenshot({path:info.outputPath('hub-'+width+'.png')});
  await dispute.click();
  const dialog=page.getByTestId('arena-conflict');
  await expect(dialog.locator('[data-changed=true]')).toHaveText(['7','8']);
  await expect(dialog.getByText('Зафиксировать решение')).toBeDisabled();
  await page.screenshot({path:info.outputPath('resolve-'+width+'.png')});
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await dispute.click();
  await dialog.getByText(width===320?'Из комнаты':'У организатора').click();
  await dialog.getByLabel('Основание решения').fill('Контрольный лист');
  await dialog.getByText('Зафиксировать решение').click();
  await expect(dispute).toHaveCount(0);
  const raw=await page.evaluate(()=>JSON.parse(localStorage.getItem('app.fableshot.arena.club.v1.judge')!));
  expect(raw.checkpoint.cards[0].shots).toEqual(['10','9',width===320?'8':'7']);
  expect(raw.log.audit.at(-1)).toMatchObject({type:'resolve',accept:width===320,reason:'Контрольный лист'});
  await arena.getByText('Вся сетка').click();
  await page.screenshot({path:info.outputPath('tree-'+width+'.png')});
  await arena.getByLabel('Отдалить').click();
  await arena.getByLabel('Приблизить').click();
  await arena.getByText('Этапы',{exact:true}).click();
  const jump=page.getByRole('dialog',{name:'Перейти к этапу'});
  await jump.getByText(/За медали/).click();
  await expect(jump).toHaveCount(0);
  await expect(arena.locator('[data-medal=gold]')).toBeInViewport();
  await expect(arena.locator('[data-medal=bronze]')).toBeInViewport();
  await page.screenshot({path:info.outputPath('medals-'+width+'.png')});
  expect(await arena.locator('.conditions-content').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await arena.getByText('Сейчас',{exact:true}).click();
  await arena.getByRole('button',{name:new RegExp('^R'+size+'-1 · ')}).click();
  await expect(arena.locator('.arena-draw-editor')).toBeVisible();
});
