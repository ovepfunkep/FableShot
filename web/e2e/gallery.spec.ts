import { expect,test } from '@playwright/test';
import { appendShot,advanceSeries,emptyPractice,completePractice } from '../src/practice.ts';
import { readDiary } from './stored-journal.ts';
import { DEFAULT_PREFERENCES } from '../src/preferences.ts';
import { openHistoryEntry } from './journal-navigation.ts';

test('gallery preserves selected images, shows series statistics and supports cleanup and independent settings',async({page})=>{
  const now=new Date().toISOString();
  let practice=emptyPractice();
  for(let i=0;i<2;i++){
    if(i)practice=advanceSeries(practice);
    for(let j=0;j<3;j++)practice=appendShot(practice,{code:String(8+i),points:8+i,point:{x:[.16,-.12,.03][j],y:[.02,.08,-.16][j]}});
  }
  practice=completePractice(practice,now);
  await page.addInitScript(({practice,now})=>{
    if(localStorage.getItem('app.fableshot.practice-diary.v1'))return;
    const canvas=document.createElement('canvas');canvas.width=canvas.height=480;
    const ctx=canvas.getContext('2d')!;
    ctx.fillStyle='#eeeadd';ctx.fillRect(0,0,480,480);
    for(let i=10;i>0;i--){
      ctx.fillStyle=['#f5ce41','#d34c40','#419aca','#303337','#fff'][Math.floor((i-1)/2)];
      ctx.beginPath();ctx.arc(240,240,i*24,0,Math.PI*2);ctx.fill();ctx.stroke();
    }
    const jpeg=canvas.toDataURL('image/jpeg');
    const galleryPhotos=practice.rounds.flatMap(round=>round.series.map((series,i)=>({seriesId:series.id,capturedAt:Date.parse(now),jpeg,liked:i===1,geometry:{width:480,height:480,orientation:0,crop:{x:0,y:0,width:480,height:480},originalToPaper:[1/240,0,-1,0,1/240,-1,0,0,1]}})));
    localStorage.setItem('app.fableshot.practice-diary.v1',JSON.stringify({version:1,entries:[{id:'gallery-session',startedAt:now,practice,galleryPhotos,galleryBestEvaluated:true}]}));
    localStorage.setItem('app.fableshot.training-preferences.v1',JSON.stringify({version:1,preferences:{hideScores:false,averageHundredths:false,animations:false,haptics:false,keepAwake:false,onboardingSeen:true,galleryGuideSeen:false}}));
  },{practice,now});
  await page.setViewportSize({width:360,height:740});
  await page.goto('./');
  await openHistoryEntry(page,'gallery-session');
  await expect(page.getByText('Первый кадр в рамочку!')).toBeVisible();
  await page.getByRole('button',{name:'Понятно',exact:true}).click();
  const best=page.getByTestId('gallery-best-series');
  await expect(best).toContainText('27/30');
  await expect(best).toContainText('Топ 1');
  await expect(best.getByRole('img',{name:'Фотография мишени'})).toBeVisible();
  await best.getByRole('button',{name:'Мишень',exact:true}).click();
  await expect(best.getByRole('img',{name:'Мишень серии'})).toBeVisible();
  await best.getByRole('button',{name:'Оригинал',exact:true}).click();
  await expect(best.getByTestId('photo-callouts')).toHaveCount(0);
  await best.getByRole('button',{name:'Обработка',exact:true}).click();
  await expect(best.getByTestId('photo-callouts').locator('g')).toHaveCount(3);
  await best.screenshot({path:test.info().outputPath('best.png')});
  await best.getByRole('button',{name:'Убрать лайк'}).click();
  await expect(best.getByRole('button',{name:'Сохранить в галерею'})).toBeVisible();
  await best.getByRole('button',{name:'Сохранить в галерею'}).click();
  await page.getByRole('button',{name:'Назад',exact:true}).first().click();
  await page.getByTestId('nav-gallery').click();
  const gallery=page.getByTestId('gallery-screen');
  await expect(gallery.getByTestId('gallery-card')).toHaveCount(1);
  await gallery.getByRole('button',{name:'Все',exact:true}).click();
  await expect(gallery.getByTestId('gallery-card')).toHaveCount(2);
  await gallery.getByRole('button',{name:'Мишень',exact:true}).click();
  await expect(gallery.getByRole('img',{name:'Мишень серии'})).toHaveCount(2);
  await gallery.getByTestId('gallery-card').last().getByRole('button',{name:'Открыть серию'}).click();
  await expect(page.getByTestId('history-shot-editor')).toBeVisible();
  const savedPhoto = page.getByTestId('saved-series-photo');
  await expect(savedPhoto.getByTestId('photo-callouts')).toBeVisible();
  await expect(savedPhoto.getByTestId('photo-callouts').locator('circle')).toHaveCount(0);
  await expect(savedPhoto.getByTestId('photo-callouts').locator('g line')).toHaveCount(6);
  for (const viewport of [{width:393,height:852},{width:320,height:600}]) {
    await page.setViewportSize(viewport);
    await expect.poll(async () => page.getByTestId('history-shot-editor').evaluate(editor => {
      const area = editor.getBoundingClientRect();
      const stage = editor.querySelector('.series-photo-stage')!.getBoundingClientRect();
      const photo = editor.querySelector('[data-testid="saved-series-photo"]')!.getBoundingClientRect();
      const footer = editor.querySelector('.training-controls')!.getBoundingClientRect();
      return Math.abs(area.bottom - footer.bottom) <= 1 &&
        Math.abs(stage.bottom - footer.top) <= 1 &&
        photo.top >= stage.top + 54 && photo.bottom <= stage.bottom - 6 &&
        Math.abs((photo.top + photo.bottom) / 2 - (stage.top + stage.bottom + 48) / 2) <= 2;
    })).toBe(true);
    await page.screenshot({path:test.info().outputPath(`series-editor-${viewport.width}.png`)});
  }
  await page.setViewportSize({width:360,height:740});
  const processing = savedPhoto.getByRole('button',{name:'Обработка фото',exact:true});
  await expect(processing).toHaveAttribute('aria-pressed','true');
  const processingCorner = await processing.evaluate(node => {
    const photo = node.closest('[data-testid=\"saved-series-photo\"]')!.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    return { top: box.top-photo.top, right: photo.right-box.right };
  });
  expect(processingCorner.top).toBeCloseTo(6,0);
  expect(processingCorner.right).toBeCloseTo(6,0);
  await expect(page.getByTestId('history-shot-editor').locator('.gallery-segments')).toHaveCount(0);
  await expect(page.getByTestId('series-view-toggle')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await processing.click();
  await expect(processing).toHaveAttribute('aria-pressed','false');
  await expect(savedPhoto.getByTestId('photo-callouts')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('app.fableshot.series-photo-mode.v1'))).toBe('original');
  const oldPosition = (await page.getByTestId('series-view-toggle').boundingBox())!;
  await page.getByRole('button',{name:'Показать мишень',exact:true}).click();
  await expect(page.getByTestId('target')).toBeVisible();
  await expect(processing).toHaveCount(0);
  await expect.poll(async () => {
    const rect = (await page.getByTestId('series-view-toggle').boundingBox())!;
    return Math.max(Math.abs(rect.x-oldPosition.x),Math.abs(rect.y-oldPosition.y));
  }).toBeLessThanOrEqual(1);
  const controls = await page.locator('.series-view-controls').evaluate(node => {
    const a = node.getBoundingClientRect();
    const b = node.closest('.practice')!.querySelector('.zoom-movable')!.getBoundingClientRect();
    const stage = node.closest('.target-stage')!.getBoundingClientRect();
    return Math.abs(a.top - stage.top - 6) <= 1 && a.bottom <= b.top;
  });
  expect(controls).toBe(true);
  await page.getByRole('button',{name:'Показать фото',exact:true}).click();
  await expect(processing).toHaveAttribute('aria-pressed','false');
  await expect(savedPhoto.getByTestId('photo-callouts')).toHaveCount(0);
  await processing.click();
  await expect(savedPhoto.getByTestId('photo-callouts')).toBeVisible();
  await expect(page.getByRole('img',{name:'Фотография мишени'})).toBeVisible();
  await page.getByRole('button',{name:'Показать мишень',exact:true}).click();
  await expect(page.getByTestId('target')).toBeVisible();
  await page.getByRole('button',{name:'Закрыть редактор',exact:true}).click();
  await page.getByRole('button',{name:'Назад',exact:true}).first().click();
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-data').click();
  const settings=page.getByTestId('gallery-settings');
  const autolike=settings.getByRole('switch',{name:'Лайк лучшей серии'});
  const autodelete=settings.getByRole('switch',{name:'Автоудаление'});
  await autolike.click();
  await expect(autolike).toHaveAttribute('aria-checked','false');
  await autodelete.click();
  await expect(autodelete).toHaveAttribute('aria-checked','false');
  await expect(settings).toContainText('сотни мегабайт');
  await settings.getByRole('button',{name:'Удалить нелайкнутые фото'}).click();
  await page.getByRole('button',{name:'Удалить',exact:true}).click();
  await expect(settings).toContainText('Остальные · 0');
  const enabled=settings.getByRole('switch',{name:'Сохранять фотографии'});
  await enabled.click();
  await expect(enabled).toHaveAttribute('aria-checked','false');
  await expect(autolike).toBeDisabled();
  await expect(autodelete).toBeDisabled();
  await page.getByRole('button',{name:'Назад',exact:true}).click();
  await page.getByRole('button',{name:'Назад',exact:true}).click();
  await expect(page.getByTestId('nav-gallery')).toHaveCount(0);
  const saved=await readDiary(page);
  expect(saved.entries[0].galleryPhotos).toHaveLength(1);
  expect(saved.entries[0].galleryPhotos[0].liked).toBe(true);
  expect(saved.entries[0].practice).toEqual(practice);
  await page.reload();
  await expect(page.getByTestId('nav-gallery')).toHaveCount(0);
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-data').click();
  await expect(enabled).toHaveAttribute('aria-checked','false');
  await expect(autolike).toHaveAttribute('aria-checked','false');
  await expect(autodelete).toHaveAttribute('aria-checked','false');
  await enabled.click();
  await expect(enabled).toHaveAttribute('aria-checked','true');
  await expect(autolike).toHaveAttribute('aria-checked','false');
  await expect(autodelete).toHaveAttribute('aria-checked','false');
});

for (const themeMode of ['dark','light'] as const) test(`populated gallery: expiry, favorites and compact ${themeMode} layout`, async ({page},info) => {
  const now=Date.now();
  const entries=Array.from({length:8},(_,i)=>{
    const savedAt=new Date(now-(i<6?i+1:10+i)*86400000).toISOString();
    let practice=emptyPractice();
    for (let series=0;series<2;series++) {
      if(series)practice=advanceSeries(practice);
      for(let n=0;n<3;n++)practice=appendShot(practice,{code:String(8+series),points:8+series,point:{x:.16,y:.02}});
    }
    practice=completePractice(practice,savedAt);
    return {id:`gallery-filled-${i}`,startedAt:new Date(Date.parse(savedAt)-3600000).toISOString(),practice,galleryBestEvaluated:true};
  });
  await page.addInitScript(({entries,preferences})=>{
    if(localStorage.getItem('app.fableshot.practice-diary.v1'))return;
    const gallery=entries.map((entry,i)=>({...entry,galleryPhotos:entry.practice.rounds.flatMap(round=>round.series.map((series,j)=>{
      const canvas=document.createElement('canvas');canvas.width=j?320:240;canvas.height=j?240:320;
      const ctx=canvas.getContext('2d')!;
      ctx.fillStyle=i%2?'#ddd5c2':'#4b5360';ctx.fillRect(0,0,canvas.width,canvas.height);
      for(const [radius,color] of [[100,'#eee'],[80,'#24262b'],[61,'#4084cf'],[42,'#e75148'],[23,'#f3d54e']] as const){
        ctx.fillStyle=color;ctx.beginPath();ctx.arc(canvas.width/2,canvas.height/2,radius,0,Math.PI*2);ctx.fill();
      }
      return {seriesId:series.id,capturedAt:Date.parse(entry.practice.savedAt!),jpeg:canvas.toDataURL('image/jpeg'),liked:j===1};
    }))}));
    localStorage.setItem('app.fableshot.practice-diary.v1',JSON.stringify({version:1,entries:gallery}));
    localStorage.setItem('app.fableshot.training-preferences.v1',JSON.stringify({version:1,preferences}));
  },{entries,preferences:{...DEFAULT_PREFERENCES,onboardingSeen:true,galleryGuideSeen:true,themeMode,averageHundredths:themeMode==='light'}});
  await page.setViewportSize({width:320,height:740});
  await page.goto('./');
  await expect(page.locator('html')).toHaveAttribute('data-theme-appearance',themeMode);
  await page.getByTestId('nav-gallery').click();
  const gallery=page.getByTestId('gallery-screen');
  await expect(gallery.getByTestId('gallery-card')).toHaveCount(8);
  await expect(gallery.getByTestId('gallery-card').first()).toContainText(themeMode==='light'?'Средний 9,00':'Средний 9,0');
  await gallery.getByRole('button',{name:'Все',exact:true}).click();
  await expect(gallery.getByTestId('gallery-card')).toHaveCount(14);
  await expect.poll(async()=> (await readDiary(page)).entries.map(entry=>entry.galleryPhotos?.length)).toEqual([2,2,2,2,2,2,1,1]);
  expect(await gallery.evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1);
  expect(await page.locator('body').evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1);
  await expect.poll(async()=>gallery.getByRole('img',{name:'Фотография мишени'}).first().evaluate((node:HTMLImageElement)=>node.complete&&node.naturalWidth>0)).toBe(true);
  await page.screenshot({path:info.outputPath(`populated-gallery-${themeMode}-320.png`)});
  await gallery.getByRole('button',{name:'Лучшие',exact:true}).click();
  await expect(gallery.getByTestId('gallery-card')).toHaveCount(8);
  await page.setViewportSize({width:390,height:844});
  await gallery.getByRole('button',{name:'Мишень',exact:true}).click();
  await expect(gallery.getByRole('img',{name:'Мишень серии'})).toHaveCount(8);
  expect(await gallery.evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({path:info.outputPath(`populated-gallery-${themeMode}-390-target.png`)});
});
test('active training defaults to processed photo and remembers Target on reopening', async ({page}) => {
  const startedAt = new Date().toISOString();
  const practice = appendShot(emptyPractice(), {code:'9', points:9, point:{x:.16,y:.02}});
  await page.addInitScript(({practice,startedAt}) => {
    if (localStorage.getItem('app.fableshot.practice-diary.v1')) return;
    const c=document.createElement('canvas'); c.width=c.height=64;
    c.getContext('2d')!.fillRect(0,0,64,64);
    localStorage.setItem('app.fableshot.practice-diary.v1', JSON.stringify({version:1,entries:[{
      id:'active-photo', startedAt, practice, galleryPhotos:[{seriesId:practice.rounds[0].series[0].id,
        capturedAt:Date.parse(startedAt),jpeg:c.toDataURL('image/jpeg'),liked:false,
        geometry:{width:64,height:64,orientation:0,crop:{x:0,y:0,width:64,height:64},originalToPaper:[1/32,0,-1,0,1/32,-1,0,0,1]}}]
    }]}));
  }, {practice,startedAt});
  await page.goto('./');
  await page.getByTestId('home-start-training').click();
  const photo=page.getByTestId('saved-series-photo');
  await expect(photo.getByTestId('photo-callouts')).toBeVisible();
  const processing = photo.getByRole('button',{name:'Обработка фото',exact:true});
  await processing.click();
  await expect(processing).toHaveAttribute('aria-pressed','false');
  const oldPosition = (await page.getByTestId('series-view-toggle').boundingBox())!;
  await page.getByRole('button',{name:'Показать мишень',exact:true}).click();
  await expect(page.getByTestId('target')).toBeVisible();
  await expect(photo).toHaveCount(0);
  await expect.poll(async () => {
    const rect = (await page.getByTestId('series-view-toggle').boundingBox())!;
    return Math.max(Math.abs(rect.x-oldPosition.x),Math.abs(rect.y-oldPosition.y));
  }).toBeLessThanOrEqual(1);
  await page.reload();
  await page.getByTestId('home-start-training').click();
  await expect(page.getByTestId('target')).toBeVisible();
  await expect(photo).toHaveCount(0);
  await page.getByRole('button',{name:'Показать фото',exact:true}).click();
  await expect(processing).toHaveAttribute('aria-pressed','false');
  await expect(photo.getByTestId('photo-callouts')).toHaveCount(0);
  await processing.click();
  await expect(photo.getByTestId('photo-callouts')).toBeVisible();
  await expect(page.getByTestId('series-score')).toHaveText('9/10');
});
