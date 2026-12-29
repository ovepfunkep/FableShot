import {expect,test} from '@playwright/test';
import {applyClub,createClub,defaultRules,type Action} from '../src/arena-club.ts';
import {emptyPractice,appendShot,completePractice} from '../src/practice.ts';
import {zipSync,strToU8} from 'fflate';
import {verifyRoomRequest,invitationRoomId} from '../src/room-signing.ts';

test('a participant retries a signed match score after restart, ignoring a mismatched receipt',async({page})=>{
  const invite='FS1:192.168.43.1:2345:'+'a'.repeat(32);
  const room=await invitationRoomId(invite);
  const uploads:{token:string;body:string}[]=[];
  let device='',online=false;
  await page.exposeFunction('clubOperation',async(method:string,frame:Parameters<typeof verifyRoomRequest>[1])=>{
    if(method==='status')return {invitation:invite,roomName:'Клуб',checks:1};
    if(method==='snapshot')return {participants:[],series:[],contestV1:[],clubBoardV1:'Зимний кубок',
      contestDesk:JSON.stringify({event:'cup',revision:2,size:1,open:false,roster:[
        {id:'a',name:'Участник',device,team:'',side:'a'}],invitations:[],votes:[],
        matches:[{id:'R2-1',players:['a','b'],end:1}],
        receipts:online && uploads.length>1?[{device,token:uploads[0].token}]:[]})};
    const msg=await verifyRoomRequest(room,frame);
    const data=msg.data;
    if(data.action==='join'){device=msg.entryId;return {joined:device};}
    if(data.action!=='contest' || msg.entryId!==device)throw Error('Неверное сообщение');
    uploads.push({token:data.token,body:data.body});
    return {accepted:online?data.token:'other'};
  });
  await page.addInitScript(()=>{
    Object.assign(window,{androidBridge:{},Capacitor:{
      PluginHeaders:[{name:'LocalRoomProbe',methods:['status','publish','snapshot'].map(name=>({name,rtype:'promise'}))}],
      nativePromise:(_plugin:string,method:string,options:unknown)=>
        (window as unknown as {clubOperation:(m:string,v:unknown)=>Promise<unknown>}).clubOperation(method,options)
    }});
  });
  await page.goto('./');
  await page.getByTestId('home-group-room').click();
  await page.getByLabel('Имя для комнаты').fill('Участник');
  await page.getByRole('button',{name:'Начать групповую тренировку'}).click();
  await page.getByTestId('start-training').click();
  async function board(){
    await page.getByRole('button',{name:'Таблица комнаты'}).click();
    await page.getByText('Турнир · Зимний кубок',{exact:true}).click();
  }
  await board();
  await page.getByPlaceholder('6:4').fill('6:4');
  await page.getByRole('button',{name:'Подтвердить счёт'}).click();
  await expect.poll(()=>uploads.length).toBeGreaterThan(0);
  await expect(page.getByText('На устройстве',{exact:true})).toBeVisible();
  expect(JSON.parse(uploads[0].body)).toEqual({kind:'club',event:'cup',revision:2,command:{kind:'score',match:'R2-1',score:[6,4]}});
  const before=uploads.length;
  await page.reload();
  online=true;
  await page.getByTestId('home-start-training').click();
  await board();
  await expect.poll(()=>uploads.length,{timeout:12000}).toBeGreaterThan(before);
  await expect(page.getByText('Принято',{exact:true})).toBeVisible({timeout:12000});
  expect(uploads.every(u=>u.token===uploads[0].token && u.body===uploads[0].body)).toBe(true);
});

for(const width of [320,390]) test('organizer confirms preliminary network score '+width,async({page},info)=>{
  await page.setViewportSize({width,height:800});
  const rules={...defaultRules,size:1,duelEnds:1,duelArrows:1};
  const audit:Action[]=['a','b'].map(id=>({type:'athlete',person:{
    id,name:'Игрок '+id,bow:'barebow',captain:false,team:'',shield:'',face:''
  }}));
  audit.push({type:'start'},{type:'qualification',mode:'skip'},{type:'seed',source:'manual',order:['a','b']});
  for(const id of ['a','b']) {
    const binding={device:id,training:'room',athlete:id,stage:'R2-1',first:1};
    audit.push({type:'bind',binding},{type:'receive',binding,end:1,shots:[id==='a'?'9':'8'],revision:1});
  }
  const log={schema:1,checkedFrom:0,id:'judge',rules,name:'Турнир клуба',audit};
  const checkpoint=audit.reduce(applyClub,createClub(log.name,rules));
  await page.addInitScript(raw=>localStorage.setItem('app.fableshot.arena.club.v1.judge',raw),JSON.stringify({log,checkpoint}));
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-screen').getByRole('button',{name:'Турниры',exact:true}).click();
  await page.getByText('Провести турнир',{exact:true}).click();
  const arena=page.getByTestId('arena-screen');
  await arena.getByText('Турнир клуба',{exact:true}).click();
  const match=arena.getByRole('button',{name:/R2-1/});
  await expect(match).toContainText('Предварительно');
  await match.click();
  const accept=arena.getByRole('button',{name:'Подтвердить по сериям · 9:8'});
  await expect(accept).toBeDisabled();
  await arena.getByLabel('Основание подтверждения').fill('Сверка карточек');
  await accept.scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath('judge.png')});
  await accept.click();
  await expect(match).toContainText('Победа: Игрок a');
});

for(const width of [320,390]) test('club roles and protocol '+width,async({page},info)=>{
  await page.context().route('**/*',route=>{
    const url=new URL(route.request().url());
    return url.hostname==='127.0.0.1' || url.hostname==='localhost'?route.continue():route.abort();
  });
  await page.setViewportSize({width,height:790});
  const audit:Action[]=Array.from({length:4},(_,i)=>({type:'athlete',person:{name:'Лучник '+i,id:String(i),bow:'barebow',captain:false,team:'T'+Math.floor(i/2),shield:'',face:''}}));
  audit.push({type:'individualStart'});
  const log={schema:1,id:'event',rules:defaultRules,name:'Клуб',audit};
  const checkpoint=audit.reduce(applyClub,createClub(log.name,defaultRules));
  await page.addInitScript(raw=>localStorage.setItem('app.fableshot.arena.club.v1.event',raw),JSON.stringify({log,checkpoint}));
  const practice=completePractice(appendShot(emptyPractice(),{points:9,code:'9',point:{x:.15,y:0}}),'2026-12-27T12:30:00Z');
  await page.addInitScript(practice=>{
    const entryId='a'.repeat(64);
    localStorage.setItem('app.fableshot.practice-diary.v1',JSON.stringify({version:1,entries:[{
      id:'room',startedAt:'2026-12-27T12:00:00Z',practice,groupRoomName:'Зал',
      groupRoomHistory:{receivedAt:123,participants:[{entryId,displayName:'Гость',bowCategory:'barebow'}],
        series:[{entryId,ordinal:1,revision:1,result:{arrows:2,points:17,scores:'98',bowCategory:'barebow'}}]}
    },{id:'current',title:'Тренировка',startedAt:'2026-12-27T15:00:00Z',practice:{...practice,savedAt:null}}]}));
  },practice);
  await page.goto('./');
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-screen').getByRole('button',{name:'Турниры',exact:true}).click();
  await page.getByText('Провести турнир',{exact:true}).click();
  const arena=page.getByTestId('arena-screen');
  await arena.getByText('Клуб',{exact:true}).click();
  await arena.getByText('Резервная копия турнира').click();
  for(const kind of ['PDF','JSON']) {
    const download=page.waitForEvent('download');
    await arena.getByText('Протокол '+kind,{exact:true}).click();
    const file=await download;
    expect(file.suggestedFilename()).toBe('FableShot-Results.'+kind.toLowerCase());
    await file.saveAs(info.outputPath('results.'+kind.toLowerCase()));
  }
  await arena.getByText('Резервная копия турнира').click();
  await arena.getByText(/Серии из комнаты/).click();
  await arena.getByRole('combobox',{name:'Комната',exact:true}).selectOption('room');
  await arena.getByRole('combobox',{name:'Подключение',exact:true}).selectOption('a'.repeat(64));
  await arena.getByRole('combobox',{name:'Участник',exact:true}).selectOption('0');
  await arena.getByRole('combobox',{name:'Этап',exact:true}).selectOption('Q');
  await arena.getByText('Связать и принимать серии').click();
  await expect(arena.locator('.arena-scorecard').first()).toContainText('9 · 8');
  await arena.getByText(/Серии из комнаты/).click();
  await arena.getByText('Участвую в турнире').click();
  await arena.getByLabel('Моя карточка').selectOption('2');
  await expect(arena.locator('.arena-scorecard:visible')).toHaveCount(1);
  await arena.locator('.arena-scorecard:visible summary').click();
  await arena.locator('.arena-scorecard:visible .arena-pad').getByText('9',{exact:true}).click();
  await arena.getByLabel('Турнир',{exact:true}).click();
  await expect(arena.locator('.arena-scorecard:visible')).toHaveCount(4);
  await arena.getByLabel('Моя стрельба').click();
  await expect(arena.locator('.arena-scorecard:visible .arena-total')).toHaveText('9');
  await page.screenshot({path:info.outputPath('club.png')});
  await arena.getByText(/Стрелять на мишени/).click();
  await arena.getByText('Связать и открыть мишень').click();
  const training=page.getByTestId('training-screen');
  await expect(training).toBeVisible();
  await page.screenshot({path:info.outputPath('island.png')});
  await training.getByRole('button',{name:'Турнир',exact:true}).click();
  await expect(arena).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(arena).toBeHidden();
  await expect(training.getByTestId('qualification')).toContainText('9 из 600');
  await page.reload();
  await page.getByTestId('nav-history').click();
  await page.getByTestId('history-screen').getByRole('button',{name:'Турниры',exact:true}).click();
  await page.getByText('Провести турнир',{exact:true}).click();
  await arena.getByText('Клуб',{exact:true}).click();
  await arena.getByRole('button',{name:'Назад'}).click();
  await arena.getByRole('button',{name:'Назад'}).click();
  await page.getByText('Добавить турнир',{exact:true}).click();
  const form=page.getByTestId('tournament-editor');
  await form.getByText('Импорт результата').click();
  const sheet='<worksheet><sheetData><row><c r="A1"><v>1</v></c><c r="B1" t="inlineStr"><is><t>Тест</t></is></c><c r="C1"><v>522</v></c></row></sheetData></worksheet>';
  await form.getByLabel('Таблица протокола').setInputFiles({name:'table.xlsx',mimeType:'application/octet-stream',
    buffer:Buffer.from(zipSync({'xl/worksheets/sheet1.xml':strToU8(sheet)}))});
  await form.getByText(/№1 · Тест/).click();
  await expect(form.getByLabel('Итог по протоколу')).toHaveValue('522');
  await form.getByText('Отменить импорт').click();
  await expect(form.getByLabel('Итог по протоколу')).toHaveValue('');
  await form.getByText('Программа и сетка',{exact:true}).click();
  const doc={format:'fableshot-protocol',version:1,source:'Лист',revision:'1',people:[{id:'a',name:'А'},{id:'b',name:'Б'}],
    schedule:[{id:'s',stage:'Финал',date:'2026-01-01',time:'10:00',target:'1A'}],matches:[{id:'m',round:'Финал',left:'a',right:'b',score:'6:4'}]};
  await form.getByLabel('JSON программы или сетки').fill(JSON.stringify(doc));
  await form.getByText('Сверить документ').click();
  await form.getByRole('combobox',{name:'Моя строка'}).selectOption('b');
  await form.getByText('Финал · А · 4:6').click();
  await form.getByRole('button',{name:'Применить к старту'}).click();
  await form.getByText('Лист · 1',{exact:true}).click();
  await expect(form.getByText(/щит 1A/)).toBeVisible();
  await page.screenshot({path:info.outputPath('document.png')});
  await form.getByText('Отменить последнюю редакцию').click();
  await expect(form.getByText('Лист · 1',{exact:true})).toHaveCount(0);
});
