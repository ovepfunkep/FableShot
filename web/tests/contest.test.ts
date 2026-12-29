import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyClub,createClub,defaultRules,matches,reviewBranch,type ClubCommand,type Action} from '../src/arena-club.ts';
import {paired,roomMail,nextCommand,desk,readDesk} from '../src/contest.ts';
import {comparisons,trends} from '../src/rivals.ts';
import {emptyTournamentStart,isTournament,type Tournament} from '../src/tournaments.ts';
import {reconcileTournamentAwards} from '../src/competition-history.ts';

import {applySheet,documentStages,undoSheet,validateSheet,type Sheet} from '../src/competition-document.ts';
import {protocolRows} from '../src/protocol.ts';

test('structured grid mirrors sets and keeps later hand edits through rollback',()=>{
  const sheet:Sheet={format:'fableshot-protocol',version:1,source:'local',revision:'1',
    people:[{id:'p',name:'А'},{id:'r',name:'Б'}],schedule:[{id:'s',date:'2026-01-02',time:'09:45',stage:'Финал',target:'1A'}],
    matches:[{id:'m',round:'Финал',left:'p',right:'r',score:'6:0',winner:'p',duel:{version:1,format:'sets',
      ends:[{us:'26',them:'23'},{us:'26',them:'23'},{us:'26',them:'23'}],attempts:[]}}]};
  const ids=documentStages(sheet,'r').map(s=>s.id);
  const a=applySheet(emptyTournamentStart(),sheet,'r',ids);
  assert.equal(a.stages![0].result,'0:6');
  assert.equal(a.stages![0].duel!.ends[0].us,'23');
  assert.equal(applySheet(a,sheet,'r',ids),a);
  const revision=structuredClone(sheet);revision.revision='2';revision.people[0].name='АА';
  const b=applySheet(a,revision,'r',ids);
  assert.equal(undoSheet(b).stages![0].opponent,'А');
  b.stages![0].opponent='Исправлено';
  assert.equal(undoSheet(b).stages![0].opponent,'Исправлено');
  assert.throws(()=>applySheet(b,sheet,'r',ids));
  revision.matches[0].next='m';
  assert.throws(()=>validateSheet(revision));
  delete revision.matches[0].next;
  revision.matches[0].score='0:6';
  assert.throws(()=>validateSheet(revision));
  assert.equal(protocolRows('А;540;1',[2,0,1])[0].result,'540');
});

import {gridPage} from '../src/bracket-document.ts';
import {publicResults} from '../src/arena-archive.ts';
import {targetInbox} from '../src/club-room-inbox.ts';
import {emptyPractice,appendShot} from '../src/practice.ts';

test('grid pairs by coordinates, keeps zero and refuses to derive a score from a target',()=>{
  const cell=(x:number,y:number,text:string)=>({x,y,text});
  const cells=[cell(65,750,'1/16'),cell(196,731,'1/8'),cell(31,736,'1'),cell(31,728,'32'),
    cell(40,736,'Пример А'),cell(40,728,'Образец Б'),cell(129,736,'6'),cell(130,728,'0'),
    cell(111,720,'26 27 26'),cell(111,713,'20 20 20')];
  const grid=gridPage(cells,1,'sheet');
  assert.equal(grid.matches[0].duel?.ends.length,3);
  assert.equal(grid.matches[0].score,'6:0');
  assert.equal(gridPage(cells.slice(0,6).concat(cell(130,736,'Щит 6')),1,'sheet').matches[0].score,undefined);
});
test('unassigned competitors export individually without room references',()=>{
  const data=publicResults(fixture().get());
  assert.equal(data.people.length,4);
  assert.ok(!JSON.stringify(data).includes('a'.repeat(64)));
  assert.equal(data.people[0].points,null);
});
test('ordinary target feeds only complete personal ends and skips unchanged scores',()=>{
  const {get}=fixture();
  const state={...get(),bindings:[{device:'target',training:'t',stage:'Q',athlete:'a',first:1}]};
  const nine={code:'9',points:9,point:null};
  const row={id:'t',startedAt:'2026-01-02',practice:appendShot(emptyPractice(),nine)};
  assert.equal(targetInbox(state,[row]).length,0);
  row.practice=appendShot(row.practice,nine);
  const next=applyClub(state,targetInbox(state,[row])[0]);
  assert.equal(targetInbox(next,[row]).length,0);
  assert.deepEqual(next.cards[0].shots,['9','9']);
});

import {createRoomMembership,signRoomRequest,verifyRoomRequest} from '../src/room-signing.ts';
test('two signed devices deliver a delayed acceptance once after an organizer restart',async()=>{
  const invitation='FS1:192.168.43.1:2345:'+'a'.repeat(32);
  const a=await createRoomMembership(invitation,'А');
  const b=await createRoomMembership(invitation,'Б');
  const training='room:'+a.roomId;
  let club={...fixture().get(),bindings:[a,b].map((p,i)=>({training,device:p.entryId,first:1,stage:'Q',athlete:i?'b':'a'}))};
  const inbox:{device:string;token:string;body:string}[]=[];
  async function deliver(member:typeof a,command:ClubCommand) {
    const token=crypto.randomUUID();
    const frame=await signRoomRequest(member,{action:'contest',token,body:JSON.stringify({kind:'club',event:'t',revision:0,command})});
    const {entryId,data}=await verifyRoomRequest(a.roomId,frame);
    inbox.push({device:entryId,token,body:data.body});
    return token;
  }
  function sync(){
    const mail=roomMail({contestV1:inbox})!;
    let request=nextCommand(mail,club,'t',training);
    while(request) {
      club=JSON.parse(JSON.stringify(applyClub(club,{type:'submit',request})));
      request=nextCommand(mail,club,'t',training);
    }
  }
  await deliver(a,{kind:'team',team:'Пара'});
  const invite=await deliver(a,{kind:'invite',target:'b'});
  sync();
  await deliver(b,{kind:'join',invite});
  inbox.push(inbox.at(-1)!);
  sync();
  assert.equal(club.people[1].team,'Пара');
  assert.equal(club.submissions?.length,3);
  assert.ok(!JSON.stringify(desk(club,'t',training)).includes(a.privateKey));
});

function fixture(size=2) {
  let state=createClub('Зал',{...defaultRules,size,bronze:true});
  const send=(a:Action)=>state=applyClub(state,a);
  for(const id of ['a','b','c','d']) send({type:'athlete',person:{id,name:id,team:size===1?'':id,captain:false,bow:'barebow',face:'',shield:''}});
  send({type:size===1?'start':'individualStart'});
  for(const p of state.people)send({type:'bind',binding:{athlete:p.id,device:p.id.repeat(64),stage:'Q',first:1,training:'room'}});
  const submit=(id:string,token:string,command:ClubCommand,revision=0)=>send({type:'submit',request:{device:id.repeat(64),training:'room',token,command,revision}});
  return {send,submit,get:()=>state};
}
test('two invitations for one seat, captain authority, bilateral normalized scores and replay',()=>{
  const {send,submit,get}=fixture();
  submit('a','1',{kind:'team',team:'A'});
  submit('a','2',{kind:'invite',target:'b'});
  submit('a','3',{kind:'invite',target:'c'});
  submit('b','4',{kind:'join',invite:'2'});
  submit('c','5',{kind:'join',invite:'3'});
  assert.match(get().submissions!.at(-1)!.error!,/Место/);
  submit('c','6',{kind:'team',team:'B'});
  submit('c','7',{kind:'invite',target:'d'});
  submit('d','8',{kind:'join',invite:'7'});
  assert.deepEqual(get().people.map(p=>p.team),['A','A','B','B']);
  send({type:'qualification',mode:'skip'});
  send({type:'seed',order:['A','B'],source:'manual'});
  const score:ClubCommand={kind:'score',match:'R2-1',score:[68,64]};
  submit('b','9',score);
  assert.match(get().submissions!.at(-1)!.error!,/капитана/);
  const once=submit('a','10',score);
  assert.equal(submit('a','10',score),once);
  submit('a','11',score);
  submit('c','12',{...score,score:[65,68]});
  assert.equal(matches(get())[0].winner,null);
  submit('c','13',{...score,score:[64,68]});
  assert.equal(matches(get())[0].winner,'A');
  assert.equal(get().results?.length,1);
  submit('d','14',{kind:'join',invite:'3'});
  assert.match(get().submissions!.at(-1)!.error!,/закрыт/);
});
test('captain only scores their own team and leaves attribution intact',()=>{
  const {send,submit,get}=fixture();
  send({type:'lineup',groups:get().people.map((p,i)=>({id:p.id,team:i<2?'A':'B',captain:i%2===0}))});
  for(const athlete of ['b','c'])submit('a',athlete,{kind:'shots',card:{athlete,stage:'Q',end:1,shots:['9','9']}});
  assert.deepEqual(get().cards.map(c=>c.athlete),['b']);
  assert.ok(get().submissions!.at(-1)?.error);
});
test('late semifinal review preserves original final, bronze and independent branch',()=>{
  const {get,send,submit}=fixture(1);
  send({type:'qualification',mode:'skip'});
  send({type:'seed',order:['a','b','c','d'],source:'manual'});
  for(const id of ['R4-1','R4-2','Бронза','R2-1']) {
    const m=matches(get()).find(m=>m.id===id)!;
    send({type:'result',match:id,winner:m.players[0]!,source:'winner',confirmed:true});
  }
  send({type:'finish'});
  const action={type:'review',match:'R4-1',reason:'Сверка',revision:0,expected:reviewBranch(get(),'R4-1').map(m=>m.id)} as const;
  assert.throws(()=>send({...action,expected:['R4-1']}));
  send(action);
  assert.equal(get().reviews![0].results.length,3);
  assert.equal(get().finished,false);
  assert.deepEqual(get().results?.map(m=>m.match),['R4-2']);
  assert.throws(()=>send(action));
  submit('a','late',{kind:'score',match:'R4-1',score:[60,50]});
  assert.ok(get().submissions!.at(-1)!.error);
});
test('mail supports legacy rooms, ignores impostor accept and normalizes mirrored confirmations',()=>{
  const a='a'.repeat(64),b='b'.repeat(64),offer=crypto.randomUUID();
  const msg=(device:string,letter:object,token:string=crypto.randomUUID())=>({device,token,body:JSON.stringify(letter)});
  const inbox=[msg(a,{kind:'offer',target:b,first:1,format:'sets'},offer),msg(a,{kind:'accept',offer,first:7})];
  assert.equal(roomMail({}),undefined);
  assert.equal(paired(roomMail({contestV1:inbox})!,a)[0].accepted,null);
  inbox.push(msg(b,{kind:'accept',offer,first:3}),msg(a,{kind:'confirm',offer,score:'6:4'}),msg(b,{kind:'confirm',offer,score:'4:6'}));
  const mail=roomMail({contestV1:inbox})!;
  assert.equal(paired(mail,a)[0].first,3);
  assert.equal(paired(mail,b)[0].agreed,true);
  const {get}=fixture();
  const table=desk(get(),'event','room');
  assert.ok(readDesk({contestDesk:JSON.stringify(table)}));
  assert.equal(nextCommand(mail,get(),'event','room'),undefined);
});
test('common qualifying scores keep volume separate, update evidence without duplicate grants',()=>{
  const tournaments: Tournament[]=[470,489,220].map((points,i)=>({id:String(i),title:'Кубок',completed:true,
    from:'2026-01-0'+(i+1),to:null,venue:'',note:'',protocol:'',starts:[{...emptyTournamentStart(),stages:[
      {id:'q',kind:'qualification',seriesIds:[],place:null,result:String(points),opponent:'',entryId:null,
        rivals:[{id:'p',name:'А',points:[482,485,210][i],arrows:i===2?30:60,conditions:'18 м',source:'Лист'}]}
    ]}]}));
  assert.ok(tournaments.every(isTournament));
  assert.deepEqual(trends(comparisons(tournaments)).map(r=>[r.n,r.delta]),[[2,16],[1,null]]);
  const now='2026-01-04T00:00:00Z';
  const d=reconcileTournamentAwards({version:1,entries:[],tournaments:tournaments.slice(1)},null,now);
  const next=reconcileTournamentAwards({...d,tournaments},null,now);
  assert.equal(next.achievementLedger!.grants.length,1);
  const evidence=next.achievementLedger!.grants[0].competitionEvidence;
  assert.equal(evidence?.event,'0');
  assert.equal(evidence?.revision,2);
  const revoked=reconcileTournamentAwards({...next,tournaments:[]},null,now);
  const restored=reconcileTournamentAwards({...revoked,tournaments},null,now);
  assert.equal(restored.achievementLedger!.grants.length,1);
  assert.deepEqual(restored.achievementLedger!.grants[0].competitionChanges?.map(c=>c.valid),[true,true,false,true]);
  assert.equal(reconcileTournamentAwards(restored,null,now),restored);
});


import {pastedMatches} from '../src/match-table.ts';
test('match tables require labeled sides and turn team scores around for the selected side',()=>{
  const text='Этап,Команда 1,Команда 2,Счёт\nФинал,"Север, 1",Восток,5:3';
  const sheet=pastedMatches(text,'club.csv',1,false);
  const [stage]=documentStages(sheet,'s2');
  assert.equal(stage.result,'3:5');
  assert.equal(stage.teamMatch,true);
  assert.equal(stage.opponent,'Север, 1');
  assert.throws(()=>pastedMatches('Финал;А;А;5:3','m',1,true));
  assert.throws(()=>pastedMatches('Финал;А;Б;нет','m',1,true));
  const table=['Этап','Команда 1','Команда 2','Счёт','Время'].map((text,i)=>({text,x:i*90,y:300}));
  const cells=table.concat(['Финал','А','Б','5:3','12:30'].map((text,i)=>({text,x:i*90,y:270})));
  assert.equal(gridPage(cells,3,'list').matches[0].score,'5:3');
  assert.throws(()=>gridPage(cells.filter(c=>c.text!=='5:3'),3,'list'));
});
