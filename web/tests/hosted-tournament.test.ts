import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localArenas } from '../src/arena-local.ts';
import { defaultRules } from '../src/arena-club.ts';
import { newClub, sendClub, readClub } from '../src/arena-club-local.ts';
import { attachPersonal, publishEnds, withHostResult } from '../src/hosted-tournament.ts';
import { isTournamentList } from '../src/tournaments.ts';
import { appendShot, emptyPractice, advanceSeries } from '../src/practice.ts';
import { DEFAULT_CONDITIONS } from '../src/conditions.ts';
import type { DiaryEntry } from '../src/persistence.ts';

const storage=sessionStorage;
const store=localArenas(storage);
const {distanceMeters,targetDiameterMm,targetProfileId}=DEFAULT_CONDITIONS;
const round={distanceMeters,targetDiameterMm,targetProfileId,series:1,arrowsPerSeries:2};
const me={id:'me',name:'Алексей'};
const makeEntry=(...ends:number[][]):DiaryEntry=>{
  let practice=emptyPractice();
  for(const end of ends) {
    for(const points of end)practice=appendShot(practice,{points,code:points?String(points):'M',point:null});
    practice=advanceSeries(practice);
  }
  return {id:'training',startedAt:new Date().toISOString(),practice};
};

test('linked qualification preserves round addresses and manual corrections, with no duplicate shots',async()=>{
  let event=await store.create('Кубок',{bow:'barebow',mode:'qualification',rounds:[round,round],bronze:false});
  event=await store.send(event,{type:'register',entrant:me});
  event=await store.send(event,{type:'open-qualification'});
  const item=attachPersonal(event,me.id);
  item.starts[0].sessionIds=['training'];
  const entry=makeEntry([10,9],[8,0]);
  const entries=[entry];
  assert.ok(isTournamentList([item],new Set(['training'])));
  assert.equal(isTournamentList([item,{...item,id:'copy'}],new Set(['training'])),false);
  assert.equal(await publishEnds(event,item,entries,storage),'');
  const reload=()=>store.read(event.state.config.arenaId);
  event=reload();
  assert.deepEqual(event.state.series.map(s=>[s.round,s.series,s.arrows]),[[1,1,[10,9]],[2,1,[8,'M']]]);
  assert.equal(await publishEnds(event,item,entries,storage),'');
  assert.match(await publishEnds(event,item,[makeEntry([7,7],[8,0])],storage),/Серия 1/);
  assert.deepEqual(reload(),event);
  event=await store.send(event,{type:'confirm',participantId:me.id});
  event=await store.send(event,{type:'finalize'});
  const scored=withHostResult(item,event);
  assert.equal(scored.starts[0].result,'Квалификация 27');
  assert.equal(scored.starts[0].place,1);
  assert.deepEqual(scored.starts[0].sessionIds,['training']);
  item.starts[0].result='Официальный итог';
  assert.equal(withHostResult(item,event).starts[0].result,'Официальный итог');
});

test('club cards accept only complete personal ends and never duplicate on return',async()=>{
  let event=await newClub('Клуб',{...defaultRules,size:1,format:'qualification',ends:1},storage);
  event=await sendClub(event,{type:'athlete',person:{...me,team:'',captain:false,bow:'barebow',face:'',shield:''}},storage);
  event=await sendClub(event,{type:'start'},storage);
  const item=attachPersonal(event,me.id);
  item.starts[0].sessionIds=['training'];
  await publishEnds(event,item,[makeEntry([10])],storage);
  assert.deepEqual(readClub(event.log.id,storage),event);
  await publishEnds(event,item,[makeEntry([10,9])],storage);
  event=readClub(event.log.id,storage);
  assert.deepEqual(event.state.cards.map(c=>c.shots),[['10','9']]);
  assert.equal(withHostResult(item,event).starts[0].result,'Квалификация 19');
  await publishEnds(event,item,[makeEntry([10,9])],storage);
  assert.deepEqual(readClub(event.log.id,storage),event);
});

test('organizer match uses the athlete perspective and preserves personal edits',async()=>{
  let event=await store.create('Финал',{bow:'barebow',mode:'duels',rounds:[],duelConditions:round});
  event=await store.send(event,{type:'register',entrant:{id:'other',name:'Андрей'}});
  event=await store.send(event,{type:'register',entrant:me});
  const item=attachPersonal(event,me.id);
  event=await store.send(event,{type:'seed',decision:{method:'manual',order:['other','me'],reason:'Жребий'}});
  event=await store.send(event,{type:'start-matches'});
  event=await store.send(event,{type:'score',matchId:'R2-1',players:['other','me'],card:{ends:[
    [[7,8,9],[9,9,9]],[[8,7,9],[9,10,9]],[[7,7,7],[8,8,8]]]}});
  const result=withHostResult(item,event);
  assert.ok(isTournamentList([result],new Set()));
  const stages=result.starts[0].stages!;
  assert.equal(stages.length,1);
  assert.equal(stages[0].result,'6:0');
  assert.equal(stages[0].decision,'win');
  assert.equal(stages[0].opponent,'Андрей');
  assert.equal(withHostResult(result,event),result);
  stages[0].title='Личный финал';
  assert.equal(withHostResult(result,event).starts[0].stages![0].title,'Личный финал');
});
