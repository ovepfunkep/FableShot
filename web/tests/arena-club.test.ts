import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clubStartIssue, applyClub, finalPlaces, previewRoster, compoundExample, createClub, defaultRules, identity, matches, points, standings } from '../src/arena-club.ts';
import type { Action, Athlete, Mark } from '../src/arena-club.ts';
import { arenaArchive, unpackArena } from '../src/arena-archive.ts';
import { importClub, removeClub, setClubDate, clubLibrary, newClub, replayClub, sendClub } from '../src/arena-club-local.ts';
import { localArenas } from '../src/arena-local.ts';

const athlete = (id:string,team:string):Athlete => ({id,team,name:id,bow:'barebow',captain:false,shield:team,face:'B'});

test('eight synthetic adult/child teams, adjusted qualification, manual seeding, complete duels and exact replay', async () => {
  const rules = {...defaultRules,maps:{...defaultRules.maps,compound:compoundExample},duelEnds:2,duelArrows:1};
  let event = await newClub('Клубный пример',rules,sessionStorage);
  const send = async (action:Action) => { event = await sendClub(event,action,sessionStorage); };
  for (let i=1;i<=8;i++) {
    await send({type:'athlete',person:{...athlete('adult'+i,'T'+i),bow:'compound',captain:true,face:'A'}});
    await send({type:'athlete',person:{...athlete('child'+i,'T'+i),bow:i%2 ? 'recurve' : 'barebow',
      ...(i===1 && {override:{...identity,1:2}})}});
  }
  assert.equal(event.state.cards.length,0);
  await send({type:'start'});
  const card = (stage:string,end:number,athlete:string,shots:Mark[],reason?:string):Action => ({type:'card',card:{stage,end,athlete,shots},reason});
  assert.throws(() => applyClub(event.state,card('warmup',1,'adult1',['X'])));
  assert.throws(() => applyClub(event.state,{type:'rules',rules:defaultRules}));
  for (let i=1;i<=8;i++) for (let end=1;end<=3;end++) {
    await send(card('Q',end,'adult'+i,['10','X']));
    await send(card('Q',end,'child'+i,[String(i) as Mark,'M']));
  }
  const corrected = card('Q',1,'adult1',['X','10'],'Переставлены отметки');
  assert.throws(() => applyClub(event.state,card('Q',1,'adult1',['X','10'])));
  await send(corrected);
  const table = standings(event.state);
  assert.deepEqual(table.map(r => r.total),[81,78,75,72,69,66,63,63]);
  assert.equal(table.every(r => r.complete),true);
  const order = ['T8','T7','T6','T5','T4','T3','T2','T1'];
  assert.throws(() => applyClub(event.state,{type:'seed',order}));
  assert.throws(() => applyClub(event.state,{type:'seed',order:[...order].reverse(),reason:'Решение'}));
  await send({type:'seed',order,reason:'Контрольная стрела'});
  assert.throws(() => applyClub(event.state,corrected));
  assert.deepEqual(matches(event.state).slice(0,4).map(m => m.players),[['T8','T1'],['T5','T4'],['T7','T2'],['T6','T3']]);
  for (const {id} of matches(event.state)) {
    const m = matches(event.state).find(row => row.id === id)!;
    for (let end=1;end<=2;end++) for (const p of event.state.people.filter(p => m.players.includes(p.team))) {
      const shot = id === 'R8-1' || p.team === m.players[0] ? 'X' : '8';
      await send(card(id,end,p.id,[shot]));
    }
    if (id === 'R8-1') {
      assert.throws(() => applyClub(event.state,{type:'decide',match:id,winner:'T2',reason:'Замер'}));
      assert.throws(() => applyClub(event.state,{type:'decide',match:id,winner:'T8',reason:''}));
      await send({type:'decide',match:id,winner:'T8',reason:'Замер контрольной стрелы'});
    } else assert.throws(() => applyClub(event.state,{type:'decide',match:id,winner:m.players[0]!,reason:'Замер'}));
  }
  assert.equal(matches(event.state).at(-1)?.winner,'T8');
  assert.throws(() => applyClub(event.state,card('R8-2',1,'adult5',['M'],'Поздняя правка')));
  await send({type:'finish'});
  assert.throws(() => applyClub(event.state,card('R2-1',1,'adult8',['M'],'Поздняя правка')));
  assert.deepEqual(replayClub(event.log.id,event.raw).state,event.state);
  assert.equal(event.log.audit.filter(a => a.type === 'card' && a.card.stage === 'Q').length,49);
  assert.deepEqual(await clubLibrary(sessionStorage).clubs.find(e => e.log.id === event.log.id)?.state,event.state);
  assert.equal(localArenas(sessionStorage).list().events.length,0);
});

test('individual club, three seeds, bye, sets and higher-seed tiebreak', () => {
  let club = createClub('Три участника',{...defaultRules,size:1,ends:1,arrows:1,scoring:'sets',tie:'seed',duelEnds:2,duelArrows:1});
  const send = (a:Action) => {club = applyClub(club,a);};
  for (const id of ['a','b','c']) send({type:'athlete',person:athlete(id,'')});
  send({type:'start'});
  for (const p of club.people) send({type:'card',card:{stage:'Q',athlete:p.id,end:1,shots:['X']}});
  send({type:'seed',order:['c','b','a'],reason:'Жеребьёвка'});
  assert.equal(matches(club)[0].winner,'c');
  for (let end=1;end<=2;end++) for (const p of ['a','b']) send({type:'card',card:{
    stage:'R4-2',athlete:p,end,shots:[p === 'a' ? (end === 1 ? 'X' : '8') : (end === 1 ? 'M' : '9')]}});
  const match = matches(club)[1];
  assert.deepEqual(match.sets,[2,2]); assert.deepEqual(match.totals,[9,18]); assert.equal(match.winner,'b');
  assert.deepEqual(matches(club)[2].players,['c','b']);
});

test('rules, roster size, miss value, raw marks, stale revision, failed replay', async () => {
  assert.throws(() => createClub('Тест',{...defaultRules,maps:{...defaultRules.maps,compound:{...identity,M:1}}}));
  const event = await newClub('Трио',{...defaultRules,format:'qualification',size:3},sessionStorage);
  const add:Action = {type:'athlete',person:athlete('a','Трио')};
  const next = await sendClub(event,add,sessionStorage);
  await assert.rejects(() => sendClub(event,add,sessionStorage));
  assert.throws(() => applyClub(next.state,{type:'start'}));
  let club = next.state;
  for (const id of ['b','c']) club = applyClub(club,{type:'athlete',person:athlete(id,'Трио')});
  club = applyClub(club,{type:'start'});
  assert.throws(() => applyClub(club,{type:'card',card:{stage:'Q',end:1,athlete:'a',shots:['X','0' as Mark]}}));
  assert.equal(points(club,club.people[0],['M','X','10','8']),28);
  assert.equal(points({...club,rules:{...defaultRules,maps:{...defaultRules.maps,compound:compoundExample}}},
    {...club.people[0],bow:'compound'},['8','9','10','X']),28);
  const record = JSON.parse(next.raw);
  assert.throws(() => replayClub(event.log.id,JSON.stringify({...record,checkpoint:{...record.checkpoint,finished:true}})));
  record.log.audit.push({type:'bogus'});
  assert.throws(() => replayClub(event.log.id,JSON.stringify(record)));
});

test('club and standard libraries coexist without rewriting either record', async () => {
  const standard = localArenas(sessionStorage);
  const event = await standard.create('Стандартный старт',{mode:'qualification',bow:'recurve',
    rounds:[{distanceMeters:18,targetProfileId:'wa-indoor-full-x-v1',targetDiameterMm:400,series:1,arrowsPerSeries:3}]});
  const key = 'app.fableshot.arena.v1.'+event.state.config.arenaId;
  const before = sessionStorage.getItem(key);
  const club = await newClub('Клубный старт',defaultRules,sessionStorage);
  await sendClub(club,{type:'athlete',person:athlete('a','Команда')},sessionStorage);
  assert.equal(sessionStorage.getItem(key),before);
  assert.deepEqual(standard.list().events.find(e => e.state.config.arenaId === event.state.config.arenaId),event);
  assert.equal(standard.list().damaged.length,0);
  assert.equal(clubLibrary(sessionStorage).clubs.some(e => e.log.id === event.state.config.arenaId),false);
});

test('adjusted team totals distinguish missing and zero, resolve ties and replay mixed matches', async () => {
  let event = await newClub('Сетка',{...defaultRules,maps:{...defaultRules.maps,barebow:compoundExample}},sessionStorage);
  const send = async (action:Action) => { event = await sendClub(event,action,sessionStorage); };
  for (const team of ['А','Б','В','Г']) for (const n of [1,2])
    await send({type:'athlete',person:athlete(team+n,team)});
  await send({type:'start'});
  await send({type:'qualification',mode:'aggregate'});
  for (const [entrant,total] of [['А',0],['Б',10],['В',10]] as const) await send({type:'aggregate',entrant,total});
  assert.deepEqual(standings(event.state).map(r => r.total),[10,10,0,null]);
  const seed:Action = {type:'seed',source:'scores',order:['В','Б','Г','А']};
  await assert.rejects(send(seed));
  await assert.rejects(send({type:'qualification',mode:'skip'}));
  for (const total of [-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])
    await assert.rejects(send({type:'aggregate',entrant:'Г',total}));
  await send({type:'aggregate',entrant:'Г',total:7});
  await assert.rejects(send({type:'aggregate',entrant:'Г',total:8}));
  await send({type:'aggregate',entrant:'Г',total:8,reason:'Протокол'});
  await assert.rejects(send(seed));
  await send({...seed,reason:'Жребий'});
  await assert.rejects(send({type:'aggregate',entrant:'Г',total:9,reason:'Поздно'}));
  const win:Action = {type:'result',match:'R4-1',source:'winner',winner:'А',confirmed:true};
  await assert.rejects(send({...win,confirmed:false} as unknown as Action));
  await assert.rejects(send({...win,winner:'Г'}));
  await send(win);
  assert.deepEqual(matches(event.state)[0].totals,[]);
  assert.deepEqual(matches(event.state)[0].sets,[]);
  await assert.rejects(send({...win,winner:'В'}));
  await send({...win,winner:'В',reason:'Сверка'});
  const score:Action = {type:'result',match:'R4-2',source:'total',score:[0,8],winner:'Г',confirmed:true};
  await assert.rejects(send({...score,winner:'Б'}));
  await assert.rejects(send({...score,score:[0,0]}));
  await send(score);
  const tampered = JSON.parse(event.raw);
  tampered.log.audit.at(-1).confirmed = false;
  assert.throws(() => replayClub(event.log.id,JSON.stringify(tampered)));
  assert.deepEqual(matches(event.state).at(-1)?.players,['В','Г']);
  await send({...win,match:'R2-1',winner:'Г'});
  await assert.rejects(send({...win,reason:'Поздно'}));
  assert.deepEqual(finalPlaces(event.state).map(p => [p.id,p.place]),[['Г',1],['В',2],['Б',3],['А',3]]);
  await send({type:'finish'});
  assert.equal(event.state.cards.length,0);
  assert.equal(event.log.audit.filter(a => a.type === 'result').length,4);
  assert.deepEqual(replayClub(event.log.id,event.raw).state,event.state);
});

test('registration previews are deterministic and independent of shields', () => {
  let club = createClub('Пары',defaultRules);
  for (const id of ['a','b','c','d']) club = applyClub(club,{type:'athlete',person:athlete(id,''),pendingTeam:true});
  assert.throws(() => applyClub(club,{type:'start'}));
  const preview = previewRoster(club,'teams');
  assert.equal(club.people[0].team,'');
  club = applyClub(club,{type:'auto',part:'teams'});
  assert.deepEqual(club.people,preview);
  club = applyClub(club,{type:'start'});
  assert.throws(() => applyClub(club,{type:'auto',part:'teams'}));
  club = applyClub(club,{type:'auto',part:'shields'});
  assert.deepEqual(club.people.map(p => p.team),preview.map(p => p.team));
  assert.deepEqual(club.people.map(p => p.shield+p.face),['1A','1B','1C','1D']);
});

test('unscored individual draw, bye, set totals and detailed final guard each other', () => {
  let club = createClub('Личный',{...defaultRules,size:1,scoring:'sets',duelEnds:1,duelArrows:1});
  const send = (a:Action) => { club = applyClub(club,a); };
  for (const id of ['a','b','c']) send({type:'athlete',person:athlete(id,'')});
  send({type:'start'});
  send({type:'qualification',mode:'skip'});
  const order = ['c','a','b'];
  assert.throws(() => send({type:'seed',source:'scores',order}));
  assert.throws(() => send({type:'seed',source:'manual',order:['c','a','a']}));
  assert.equal(applyClub(club,{type:'seed',source:'random',order}).seedSource,'random');
  send({type:'seed',source:'manual',order});
  assert.equal(matches(club)[0].winner,'c');
  const sets:Action = {type:'result',source:'sets',score:[2,0],match:'R4-2',confirmed:true,winner:'a'};
  assert.throws(() => send({...sets,match:'R4-1',winner:'c'}));
  send(sets);
  const card:Action = {type:'card',card:{stage:'R2-1',athlete:'a',end:1,shots:['X']}};
  assert.throws(() => send({...card,card:{...card.card,stage:'R4-2'}}));
  send(card);
  assert.throws(() => send({...sets,reason:'Поздно'}));
  assert.throws(() => send({...sets,match:'R2-1'}));
  send({...card,card:{...card.card,athlete:'c',shots:['M']}});
  assert.equal(finalPlaces(club)[0].id,'a');
});

test('qualification only accepts an explicit manual order without invented scores', () => {
  let club = createClub('Места',{...defaultRules,size:1,format:'qualification'});
  for (const id of ['a','b']) club = applyClub(club,{type:'athlete',person:athlete(id,'')});
  club = applyClub(applyClub(club,{type:'start'}),{type:'qualification',mode:'skip'});
  club = applyClub(club,{type:'seed',source:'manual',order:['b','a']});
  assert.deepEqual(finalPlaces(applyClub(club,{type:'finish'})),[{id:'b',place:1},{id:'a',place:2}]);
  assert.deepEqual(standings(club).map(r => r.total),[null,null]);
});

test('scored draw requires a reason or the higher seed, rejects invalid aggregates', () => {
  for (const tie of ['seed','decision'] as const) {
    let club = createClub('Решение',{...defaultRules,size:1,tie});
    for (const id of ['a','b']) club = applyClub(club,{type:'athlete',person:athlete(id,'')});
    club = applyClub(applyClub(club,{type:'start'}),{type:'qualification',mode:'skip'});
    club = applyClub(club,{type:'seed',source:'random',order:['b','a']});
    const result:Action = {type:'result',source:'total',score:[0,0],match:'R2-1',confirmed:true,winner:'a'};
    assert.throws(() => applyClub(club,result));
    for (const score of [[0],[1,2,3],[-1,0],[0,0.5],[0,null],[0,Infinity]])
      assert.throws(() => applyClub(club,{...result,reason:'Сверка',score} as Action));
    const valid = tie === 'seed' ? {...result,winner:'b'} : {...result,reason:'Решение судьи'};
    const settled = applyClub(club,valid);
    assert.equal(matches(settled)[0].tied,true);
    assert.equal(finalPlaces(settled)[0].id,valid.winner);
    assert.throws(() => applyClub(settled,{type:'decide',match:'R2-1',winner:'b',reason:'Замена'}));
  }
});

test('a later manual result locks detailed cards and their tie decision', () => {
  let club = createClub('Смешанный',{...defaultRules,size:1,duelEnds:1,duelArrows:1});
  const send = (a:Action) => { club = applyClub(club,a); };
  for (const id of ['a','b','c']) send({type:'athlete',person:athlete(id,'')});
  send({type:'start'});
  send({type:'qualification',mode:'skip'});
  send({type:'seed',source:'manual',order:['a','b','c']});
  for (const id of ['b','c']) send({type:'card',card:{stage:'R4-2',end:1,athlete:id,shots:['X']}});
  const decide:Action = {type:'decide',match:'R4-2',winner:'b',reason:'Судья'};
  send(decide);
  send({...decide,winner:'c',reason:'Сверка'});
  send({type:'result',match:'R2-1',source:'winner',winner:'c',confirmed:true});
  assert.throws(() => send(decide));
  assert.equal(finalPlaces(club)[0].id,'c');
});

test('editing a club date retains the full log and cannot erase more recent activity',async()=>{
  const legacy=await newClub('Соревнования',defaultRules,sessionStorage);
  assert.equal(legacy.log.date,undefined);
  const member=await sendClub(legacy,{type:'athlete',person:athlete('А','Север')},sessionStorage);
  await assert.rejects(removeClub(legacy,sessionStorage),/изменился/);
  await assert.rejects(setClubDate(legacy,'2027-01-01',sessionStorage),/изменился/);
  await assert.rejects(setClubDate(member,'2027-02-29',sessionStorage),/дату/);
  const updated=await setClubDate(member,'2028-02-29',sessionStorage);
  assert.deepEqual(updated.state,member.state);
  assert.deepEqual(updated.log.audit,member.log.audit);
  assert.equal(updated.log.date,'2028-02-29');
  const copy=arenaArchive('club',updated.raw);
  await removeClub(updated,sessionStorage);
  await assert.rejects(removeClub(updated,sessionStorage),/изменился/);
  await assert.rejects(setClubDate(updated,'2027-12-01',sessionStorage),/изменился/);
  assert.deepEqual(await importClub(unpackArena(copy).raw,sessionStorage),updated);
});

test('club launch guidance matches the roster and the individual qualification alternative',()=>{
  let club=createClub('Парный старт',defaultRules);
  assert.match(clubStartIssue(club),/4 участников/);
  for(const name of ['А','Б','В','Г'])club=applyClub(club,{type:'athlete',pendingTeam:true,person:athlete(name,'')});
  assert.match(clubStartIssue(club),/Распредели/);
  assert.throws(()=>applyClub(club,{type:'start'}),/Распредели/);
  assert.equal(clubStartIssue(club,true),'');
  assert.equal(applyClub(club,{type:'individualStart'}).started,true);
  for(const p of club.people)club=applyClub(club,{type:'athlete',person:{...p,team:p.id<'В'?'Север':'Юг',captain:true}});
  assert.match(clubStartIssue(club),/капитана/);
  for(const p of club.people)club=applyClub(club,{type:'athlete',person:{...p,captain:false}});
  assert.equal(clubStartIssue(club),'');
  assert.equal(applyClub(club,{type:'start'}).started,true);
});
