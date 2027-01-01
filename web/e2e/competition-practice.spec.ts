import { expect,test } from '@playwright/test';
import { appendShot,emptyPractice } from '../src/practice.ts';

for (const width of [320,390]) test('qualification and sparring '+width,async ({page},info) => {
  await page.setViewportSize({width,height:800});
  let p = emptyPractice();
  for(let i=0;i<3;i++) p=appendShot(p,{points:9,code:'9',point:{x:.15,y:0}});
  await page.addInitScript(value => {
    const key='app.fableshot.practice-diary.v1';
    if (!localStorage.getItem(key)) localStorage.setItem(key,JSON.stringify({version:1,entries:[
      {id:'active',title:'Тренировка',startedAt:'2026-12-27T12:00:00Z',practice:value}
    ]}));
  },p);
  await page.goto('./');
  await page.getByTestId('home-start-training').click();
  await expect(page.getByTestId('qualification')).toHaveCount(0);
  await expect(page.getByTestId('sparring')).toHaveCount(0);
  await page.screenshot({path:info.outputPath('practice.png')});
  await page.getByRole('button',{name:'Условия тренировки'}).click();
  await page.getByTestId('conditions-goal').click();
  await page.getByLabel('Цель в очках').fill('480');
  await page.getByText('Задать цель').click();
  await page.getByTestId('start-training').click();
  await expect(page.getByTestId('qualification')).toContainText('27 / 480');
  await page.screenshot({path:info.outputPath('goal.png')});
  await page.getByTestId('qualification').click();
  await expect(page.getByText('Прогноз ≈540 за 60 стрел')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.reload();
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-tournaments').click();
  await page.getByRole('button',{name:'Один на один'}).click();
  await page.getByLabel('Имя соперника').fill('Лучник');
  await page.getByRole('button',{name:'Начать спарринг'}).click();
  await expect(page.getByTestId('sparring')).toContainText('Дуэль');
  await page.reload();
  await page.getByTestId('home-start-training').click();
  await page.getByTestId('sparring').click();
  await expect(page.getByLabel('Соперник',{exact:true})).toHaveValue('Лучник');
  await page.getByText('Отменить дуэль').click();
  await page.getByTestId('qualification').click();
  await expect(page.getByLabel('Цель в очках')).toHaveValue('480');
});
