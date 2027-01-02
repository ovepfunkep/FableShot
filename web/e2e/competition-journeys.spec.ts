import { expect,test,type Page } from '@playwright/test';
import { appendShot,emptyPractice } from '../src/practice.ts';
import { emptyTournamentStart } from '../src/tournaments.ts';
import { readDiary } from './stored-journal.ts';

const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const field=(page:Page,name:string)=>page.getByLabel(name,{exact:true});

async function freeMatch(page:Page, name:string) {
  await tournaments(page);
  await button(page,'Один на один').click();
  await field(page,'Имя соперника').fill(name);
  await button(page,'Начать спарринг').click();
}

async function tournaments(page:Page) {
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-screen').getByRole('button',{name:'Турниры',exact:true}).click();
}

test('switch from another active practice to a paused tournament without losing either',async({page})=>{
  const practice=appendShot(emptyPractice(),{points:9,code:'9',point:{x:.16,y:0}});
  const startedAt=new Date().toISOString();
  const day=new Intl.DateTimeFormat('sv-SE').format(new Date());
  await page.addInitScript(d=>localStorage.setItem('app.fableshot.practice-diary.v1',JSON.stringify(d)),{
    version:1,entries:[{id:'one',practice,startedAt},{id:'two',practice,startedAt,paused:true}],
    tournaments:[{id:'cup',title:'Турнир',from:day,to:null,venue:'',note:'',protocol:'',
      starts:[{...emptyTournamentStart(),sessionIds:['two']}]}]
  });
  await page.goto('./');
  await tournaments(page);
  await button(page,'Продолжить тренировку').click();
  await button(page,'Отмена').click();
  await expect(page.getByTestId('tournament-card')).toBeVisible();
  expect((await readDiary(page)).entries.find(e=>e.id==='two')?.paused).toBe(true);
  await button(page,'Продолжить тренировку').click();
  await button(page,'Продолжить турнир').click();
  await expect(page.getByTestId('target')).toBeVisible();
  const entries=(await readDiary(page)).entries;
  expect(entries.find(e=>e.id==='one')?.paused).toBe(true);
  expect(entries.find(e=>e.id==='two')?.paused).toBe(false);
  for (const e of entries) expect(e.practice.rounds[0].series[0].shots).toEqual(practice.rounds[0].series[0].shots);
});

for(const width of [320,390]) test.describe('competition journeys '+width,()=>{
  test.use({viewport:{width,height:width===320?640:844},colorScheme:width===320?'light':'dark',hasTouch:true});
  test.beforeEach(async({page})=>{
    await page.route('**/*',route=>['localhost','127.0.0.1'].includes(new URL(route.request().url()).hostname)
      ?route.continue():route.abort());
    await page.goto('./');
  });

  test('correct a typo, cancel Back, win early and cancel an empty rematch',async({page},info)=>{
    await page.getByTestId('home-start-training').click();
    await button(page,'Условия тренировки').click();
    await page.getByTestId('conditions-goal').click();
    await field(page,'Цель в очках').fill('601');
    await expect(page.getByRole('alert')).toContainText('до 600');
    await expect(button(page,'Задать цель')).toBeDisabled();
    await page.keyboard.press('Escape');
    const duel=page.getByTestId('sparring');
    await page.reload();
    await freeMatch(page,'Ирина');
    for(let n=1;n<=3;n++) {
      for(let shot=0;shot<3;shot++) await page.getByTestId('target').click();
      await duel.click();
      const their=field(page,'Ирина · серия '+n);
      if(n===1) {
        await their.fill('39');
        await expect(page.getByRole('alert')).toContainText('до 30');
        await expect(button(page,'Сохранить')).toBeDisabled();
        await page.screenshot({path:info.outputPath('bad-score.png')});
      }
      await their.fill('26');
      if(n===1) {
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog',{name:'Закрыть дуэль без сохранения?'})).toBeVisible();
        await button(page,'Отмена').click();
        await expect(their).toHaveValue('26');
      }
      await button(page,'Сохранить').click();
      await expect(duel).toContainText((n*2)+':0');
      await button(page,'Следующая серия').click();
    }
    await expect(duel).toContainText('Победа · 6:0');
    await page.screenshot({path:info.outputPath('win.png')});
    await duel.click();
    await button(page,'Реванш').click();
    await expect(field(page,'Соперник')).toHaveValue('Ирина');
    await button(page,'Сохранить').click();
    await duel.click();
    await button(page,'Отменить дуэль').click();
    await expect(duel).toContainText('Победа · 6:0');
    await page.reload();
    await page.getByTestId('home-start-training').click();
    await duel.click();
    await expect(button(page,'Матч 1 · Ирина · 6:0')).toBeVisible();
    const p=(await readDiary(page)).entries[0].practice;
    expect(p.sparrings).toHaveLength(1);
    expect(p.rounds.flatMap(r=>r.series).flatMap(s=>s.shots)).toHaveLength(9);
  });

  test('create from scratch, reload and continue from the same passport',async({page},info)=>{
    await page.getByTestId('nav-history').click();
    const trophy=page.getByTestId('history-tournaments');
    await expect(trophy).toBeInViewport();
    await page.screenshot({path:info.outputPath('history-entry.png')});
    await trophy.click();
    await page.getByText('Импорт паспорта',{exact:true}).click();
    await field(page,'Файл паспорта').setInputFiles({name:'invalid.json',mimeType:'application/json',buffer:Buffer.from('{')});
    await expect(page.getByRole('alert')).toContainText('Проверь JSON');
    await expect(page.getByTestId('tournament-card')).toHaveCount(0);
    await page.getByText('Импорт паспорта',{exact:true}).click();
    await button(page,'Добавить турнир').click();
    await page.getByRole('button',{name:'Участвую',exact:true}).click();
    await field(page,'Название').fill('Зимний старт');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog',{name:'Закрыть турнир без сохранения?'})).toBeVisible();
    await button(page,'Отмена').click();
    await expect(field(page,'Название')).toHaveValue('Зимний старт');
    await expect(button(page,'Статус')).toContainText('Планирую');
    await button(page,'Сохранить турнир').click();
    const card=page.getByTestId('tournament-card');
    await expect(card).toContainText('Планирую');
    await button(page,'Редактировать Зимний старт').click();
    await field(page,'Начало').fill('2099-01-03');
    await field(page,'Конец').fill('2099-01-04');
    await button(page,'Сохранить турнир').click();
    await expect.poll(async()=>(await readDiary(page)).tournaments?.[0]).toMatchObject({from:'2099-01-03',to:'2099-01-04'});
    await button(page,'Редактировать Зимний старт').click();
    await expect(field(page,'Начало')).toHaveValue('2099-01-03');
    await expect(field(page,'Конец')).toHaveValue('2099-01-04');
    await page.keyboard.press('Escape');
    await expect(button(page,'Завершить турнир')).toHaveCount(0);
    await button(page,'Начать тренировку').click();
    await expect(button(page,'Турнирный старт')).toContainText('Зимний старт');
    await button(page,'Начать тренировку').click();
    await page.getByTestId('target').click();
    await expect.poll(async()=>(await readDiary(page)).tournaments?.[0].starts[0].status).toBe('participated');
    await page.reload();
    await tournaments(page);
    await expect(card).toContainText('10/10');
    await page.screenshot({path:info.outputPath('continue.png')});
    await button(page,'Продолжить тренировку').click();
    await expect(page.getByTestId('qualification')).toContainText('10 из 600');
    await page.getByTestId('training-series-open').click();
    await page.getByTestId('remove-series-1').click();
    const warning=page.getByRole('dialog',{name:'Удалить серию?'});
    await expect(warning).toContainText('1 стрела.');
    await expect(warning.getByRole('alert')).toContainText('Зимний старт');
    await page.screenshot({path:info.outputPath('delete-warning.png')});
    await warning.getByRole('button',{name:'Отмена'}).click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('qualification')).toContainText('10 из 600');
    const d=await readDiary(page);
    expect(d.entries).toHaveLength(1);
    expect(d.tournaments![0].starts[0].sessionIds).toEqual([d.entries[0].id]);
    expect(d.entries[0].practice.roundRule).toEqual({unit:'arrows',limit:30});
  });

  test('explicit status, destructive changes and leaving a clean form',async({page})=>{
    await tournaments(page);
    await button(page,'Добавить турнир').click();
    await page.getByRole('button',{name:'Участвую',exact:true}).click();
    await field(page,'Название').fill('Вечерний старт');
    await field(page,'Итог по протоколу').fill('522');
    await expect(button(page,'Статус')).toContainText('Участвовал');
    await button(page,'Статус').click();
    await button(page,'Не стартовал').click();
    await button(page,'Отмена').click();
    await expect(field(page,'Итог по протоколу')).toHaveValue('522');
    await button(page,'Добавить старт').click();
    await button(page,'Убрать старт 2').click();
    await button(page,'Убрать').click();
    await button(page,'Сохранить турнир').click();
    await expect(page.getByTestId('tournament-card')).toContainText('522');
    await button(page,'Редактировать Вечерний старт').click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await button(page,'Редактировать Вечерний старт').click();
    await button(page,'Статус').click();
    await button(page,'Не стартовал').click();
    await button(page,'Сменить статус').click();
    await button(page,'Сохранить турнир').click();
    await expect(page.getByTestId('tournament-card')).toContainText('Не стартовал');
    expect((await readDiary(page)).tournaments![0].starts[0].result).toBe('');
  });

  test('shoot-off after advancing and reopening a tied match',async({page},info)=>{
    const official=width===320;
    if(official) {
      await tournaments(page);
      await button(page,'Добавить турнир').click();
      await page.getByRole('button',{name:'Участвую',exact:true}).click();
      await field(page,'Название').fill('Личный кубок');
      await button(page,'Сохранить турнир').click();
      await button(page,'Начать тренировку').click();
      await button(page,'Начать тренировку').click();
    } else await freeMatch(page,'Гость');
    const duel=page.getByTestId('sparring');
    if(official) {
      await duel.click();
      await field(page,'Соперник').fill('Гость');
      await button(page,'Сохранить').click();
    }
    for(let n=1;n<=5;n++){
      for(let i=0;i<3;i++)await page.getByTestId('target').click();
      await duel.click();
      await field(page,'Гость · серия '+n).fill('30');
      if(n===5) await expect(button(page,'+ Перестрелка')).toBeVisible();
      await button(page,'Сохранить').click();
      if(n===5){
        await expect(page.getByRole('dialog',{name:'Перестрелка 1'})).toBeVisible();
        await page.keyboard.press('Escape');
      }
      await button(page,'Следующая серия').click();
    }
    await expect(duel).toContainText('Нужна перестрелка');
    await page.reload();
    await page.getByTestId('home-start-training').click();
    const tie=page.getByRole('dialog',{name:'Перестрелка 1'});
    await tie.getByTestId('target').click();
    await expect(tie.getByLabel('Вы',{exact:true})).toHaveValue('10');
    await tie.getByLabel('Гость',{exact:true}).fill('10');
    await expect(tie.getByText('Кто ближе к центру?')).toBeVisible();
    await page.screenshot({path:info.outputPath('quick-tie.png')});
    await page.keyboard.press('Escape');
    await duel.click();
    await button(page,'+ Перестрелка').click();
    await field(page,'Наши очки').fill('19');
    await expect(button(page,'Сохранить')).toBeDisabled();
    await field(page,'Наши очки').fill('10');
    await field(page,'Гость · очки').fill('9');
    await button(page,'Убрать попытку').click();
    await button(page,'Отмена').click();
    await expect(field(page,'Гость · очки')).toHaveValue('9');
    await expect(field(page,'Итог')).toHaveValue('');
    await expect(field(page,'Итог')).toHaveAttribute('placeholder','По протоколу');
    await expect(button(page,'Сохранить')).toBeInViewport({ratio:0.95});
    await page.screenshot({path:info.outputPath('shoot-off.png')});
    await field(page,'Итог').click();
    await field(page,'Итог').fill('6:5');
    await expect(field(page,'Итог')).toBeInViewport({ratio:0.95});
    await page.screenshot({path:info.outputPath('official-result.png')});
    await button(page,'Сохранить').click();
    await expect(duel).toContainText('Победа в перестрелке · 6:5');
    const d=await readDiary(page);
    const p=d.entries[0].practice;
    const matches=official?d.tournaments![0].starts[0].stages:p.sparrings;
    expect(matches).toHaveLength(1);
    expect(matches![0].result).toBe('6:5');
    expect(matches![0].seriesIds).toHaveLength(5);
    expect(matches![0].duel?.attempts).toEqual([{us:'10',them:'9'}]);
    expect(p.rounds.flatMap(r=>r.series).flatMap(s=>s.shots)).toHaveLength(15);
    if(official) expect(p.sparrings).toHaveLength(0);
  });

  test('a skipped set stays unknown, hiding scores also hides duel results',async({page},info)=>{
    await freeMatch(page,'');
    const duel=page.getByTestId('sparring');
    for(let n=1;n<=3;n++) {
      for(let i=0;i<3;i++)await page.getByTestId('target').click();
      await duel.click();
      if(n===2) await button(page,'Пропустить').click();
      else {
        if(n===1)await field(page,'Соперник · серия 1').fill('26');
        else await page.getByRole('combobox',{name:'Исход сета',exact:true}).selectOption('draw');
        await button(page,'Сохранить').click();
      }
      if(n<3) await button(page,'Следующая серия').click();
    }
    await expect(duel).toContainText('3:1 · неполный');
    await page.screenshot({path:info.outputPath('skipped.png')});
    const rows=(await readDiary(page)).entries[0].practice.sparrings![0].duel!.ends;
    expect(rows.slice(0,3)).toEqual([{them:'26'},{},{outcome:'draw'}]);
    await button(page,'Условия тренировки').click();
    await page.getByTestId('conditions-advanced').click();
    await page.getByTestId('setting-hide-scores').click();
    await page.getByTestId('start-training').click();
    await expect(duel).not.toContainText('3:1');
    await expect(duel).toHaveAccessibleName('Дуэль · серия 3');
    await duel.click();
    await expect(page.getByText(/Расчёт матча/)).toHaveCount(0);
    await expect(field(page,'Итог')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('target')).toBeVisible();
  });

  test('switch organizer formats, keep separate settings and cancel leaving',async({page},info)=>{
    await tournaments(page);
    await button(page,'Добавить турнир').click();
    await button(page,'Организую').click();
    const name=field(page,'Название турнира');
    await name.fill('Кубок клуба');
    await button(page,'Убрать раунд 2').click();
    await button(page,'Клубный').click();
    await expect(name).toHaveValue('Кубок клуба');
    await field(page,'Разминочных серий').fill('4');
    await page.screenshot({path:info.outputPath('club.png')});
    await button(page,'Стандартный').click();
    await expect(page.getByText('30 стрел',{exact:true})).toBeVisible();
    await page.screenshot({path:info.outputPath('standard.png')});
    await button(page,'Клубный').click();
    await expect(field(page,'Разминочных серий')).toHaveValue('4');
    await page.keyboard.press('Escape');
    await button(page,'Отмена').click();
    await expect(name).toHaveValue('Кубок клуба');
    await page.getByTestId('arena-screen').getByRole('button',{name:'Назад'}).click();
    await button(page,'Выйти').click();
    await button(page,'Добавить турнир').click();
    await button(page,'Организую').click();
    await expect(name).toHaveValue('');
  });
});

for(const width of [320,390]) test('offline PDF scan and team table '+width,async({page},info)=>{
  const {PDFDocument}=await import('pdf-lib');
  const doc=await PDFDocument.create();
  doc.addPage([500,300]).drawRectangle({x:40,y:20,width:150,height:230});
  const table=doc.addPage([500,300]);
  for(const [i,row] of [['Round','Team 1','Team 2','Score'],['Final','North','West','5:3']].entries())
    row.forEach((s,j)=>table.drawText(s,{size:11,x:j*105+20,y:270-i*25}));
  await page.setViewportSize({width,height:width===320?640:844});
  await page.goto('./');
  await tournaments(page);
  await button(page,'Добавить турнир').click();
  await page.getByRole('button',{name:'Участвую',exact:true}).click();
  await field(page,'Название').fill('Командный кубок');
  await page.getByText('Программа и сетка',{exact:true}).click();
  await field(page,'Программа или сетка').setInputFiles({name:'table.pdf',mimeType:'application/pdf',buffer:Buffer.from(await doc.save())});
  const zoom=button(page,'Увеличить страницу');
  await expect.poll(()=>zoom.locator('canvas').evaluate((c:HTMLCanvasElement)=>c.width)).toBeGreaterThan(500);
  await zoom.click();
  await expect(zoom).toHaveAttribute('aria-pressed','true');
  await button(page,'Распознать сетку').click();
  await expect(page.getByText(/Не удалось распознать пары/)).toBeVisible();
  await page.getByText('Матчи по строкам',{exact:true}).click();
  await page.getByLabel(/Этап, стороны/).fill('Финал; Север; Запад; 5:3');
  await page.getByRole('checkbox',{name:'Командные встречи'}).check();
  await button(page,'Сверить матчи').click();
  const me=page.getByRole('combobox',{name:'Моя строка'});
  await me.selectOption('s2');
  await expect(page.getByText('Финал · Север · 3:5')).toBeVisible();
  await field(page,'Страница сетки').fill('2');
  await expect(me).toHaveCount(0);
  await button(page,'Распознать сетку').click();
  await me.selectOption('s2');
  await page.getByText('Final · North · 3:5').click();
  await button(page,'Применить к старту').scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath('pdf.png')});
  await button(page,'Применить к старту').click();
  await button(page,'Сохранить турнир').click();
  await expect(page.getByTestId('tournament-card')).toContainText('3:5');
  const stage=(await readDiary(page)).tournaments![0].starts[0].stages![0];
  expect(stage).toMatchObject({result:'3:5',opponent:'North',teamMatch:true,decision:'loss'});
});
