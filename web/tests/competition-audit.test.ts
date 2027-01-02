import {test} from 'node:test';
import assert from 'node:assert/strict';
import {advanceSeries,appendShot,completePractice,emptyPractice,type Practice} from '../src/practice.ts';
import {promoteMatches,qualification} from '../src/competition-practice.ts';
import {emptyTournamentStart,finishTournament,isTournament,reviseTournamentDuel,type Tournament} from '../src/tournaments.ts';
import {stageView,linkedEnds,linkedScores,withSessions,stageOutcome,tournamentPortion,validStages,type TournamentStage} from '../src/tournament-stages.ts';
import {calculateDuel,type DiaryDuel} from '../src/duel.ts';
import {applyProtocol,undoProtocol} from '../src/protocol.ts';
import {isAchievementLedger} from '../src/achievement-ledger.ts';
import {grantHost,competitionHistory,duelBalance} from '../src/competition-history.ts';
import {applySheet,documentStages,undoSheet,type Sheet} from '../src/competition-document.ts';
import {applyClub,confirmedCardsKey,createClub,defaultRules,matches,type Action} from '../src/arena-club.ts';
import {newClub,sendClub,replayClub,importClub} from '../src/arena-club-local.ts';
import {desk,nextCommand} from '../src/contest.ts';
import {targetInbox} from '../src/club-room-inbox.ts';

const today='2026-01-02T12:00:00Z';
test('organizer receipts follow revisions, survive restore and fall back to another finished event',()=>{
  const first={event:'c1',version:1,finished:true,name:'Турнир 1'};
  const won=grantHost({version:1,entries:[]},today,first);
  const pending=grantHost(won,today,{...first,version:2,finished:false});
  assert.equal(pending.achievementLedger!.grants[0].valid,false);
  assert.equal(grantHost(pending,today,first),pending);
  const restored=grantHost(JSON.parse(JSON.stringify(pending)),today,{...first,version:3});
  const other=grantHost(restored,today,{...first,event:'c2',name:'Турнир 2'});
  const latest=grantHost(other,today,{...first,version:4,finished:false});
  assert.ok(isAchievementLedger(latest.achievementLedger));
  const grants=latest.achievementLedger.grants;
  assert.equal(grants.length,1);
  assert.equal(grants[0].valid,true);
  assert.equal(grants[0].competitionSource,'Турнир 2');
  assert.deepEqual(grants[0].competitionChanges?.map(c=>c.valid),[true,false,true,true,false]);
});
const stage:TournamentStage={kind:'duel',id:'m',opponent:'Б',entryId:null,seriesIds:[],place:null,result:''};
const tournament=():Tournament=>({id:'c',from:'2026-01-02',to:null,title:'Кубок',venue:'',note:'',protocol:'',starts:[emptyTournamentStart()]});
function shoot(p:Practice,n=3) {
  for(let i=0;i<n;i++)p=appendShot(p,{points:9,code:'9',point:null});
  return p;
}
test('finishing a practice drops only empty rematches and keeps partial or scoreless evidence',()=>{
  const p=advanceSeries(shoot(emptyPractice()));
  const diary={version:1 as const,entries:[]};
  const match={...stage,entryId:'local',active:true,seriesIds:[p.rounds[0].series[1].id]};
  const finish=(extra:Partial<TournamentStage>)=>promoteMatches(diary,'s',
    completePractice({...p,sparrings:[{...match,...extra}]},today)).practice.sparrings;
  assert.deepEqual(finish({}),[]);
  for (const data of [{them:'0'},{us:'9 8'},{outcome:'draw' as const}]) {
    const saved=finish({duel:{version:1,format:'sets',ends:[data],attempts:[]}});
    assert.equal(saved?.[0].active,false);
    assert.deepEqual(saved?.[0].duel?.ends[0],data);
  }
  assert.equal(finish({decision:'win'})?.[0].decision,'win');
});

test('a late shoot-off amends only the original passport duel and rejects a stale correction',()=>{
  const t=tournament();
  const p=shoot(emptyPractice());
  const original={...stage,entryId:'s',seriesIds:[p.rounds[0].series[0].id],title:'Финал'};
  t.starts[0]={...t.starts[0],sessionIds:['s'],stages:[original]};
  const diary={version:1 as const,entries:[{id:'s',startedAt:today,practice:p}],tournaments:[t]};
  const next=reviseTournamentDuel(diary,'s',original,{...original,result:'6:5',title:'',seriesIds:[]});
  assert.deepEqual(next.tournaments![0].starts[0].stages,[{...original,result:'6:5',opponentId:undefined,duel:undefined,decision:undefined}]);
  assert.equal(next.entries,diary.entries);
  assert.throws(()=>reviseTournamentDuel(next,'s',original,{...original,result:'5:6'}),/изменилась/);
  assert.throws(()=>reviseTournamentDuel(next,'other',original,original),/изменилась/);
});

test('first shot starts the event and closing a duel keeps the preceding qualification in the passport',()=>{
  const t=tournament();
  t.starts[0].status='planned';t.starts[0].sessionIds=['s'];
  let p=emptyPractice();
  const diary={version:1 as const,entries:[{id:'s',startedAt:today,practice:p}],tournaments:[t]};
  assert.equal(promoteMatches(diary,'s',p).diary,diary);
  p=shoot(p);
  const started=promoteMatches(diary,'s',p).diary;
  assert.equal(started.tournaments![0].starts[0].status,'participated');
  const first=p.rounds[0].series[0].id;
  p=shoot(advanceSeries(p));
  const duelId=p.rounds[0].series[1].id;
  p=advanceSeries(p);
  p.sparrings=[{...stage,active:true,competitive:true,entryId:'local',seriesIds:[duelId,p.rounds[0].series[2].id]}];
  const saved=promoteMatches(started,'s',completePractice(p,today));
  const start=saved.diary.tournaments![0].starts[0];
  assert.deepEqual(start.stages?.map(s=>[s.kind,s.seriesIds]),[['qualification',[first]],['duel',[duelId]]]);
  assert.equal(qualification(saved.practice,start.stages)?.points,27);
  assert.equal(tournamentPortion({...diary.entries[0],practice:saved.practice},start,'scored')?.practice.rounds[0].series.length,2);
  assert.equal(finishTournament(saved.diary,'c').tournaments![0].completed,true);
});
test('an explicit 2 + 1 join keeps the following set in its original slot after edits or deletion',()=>{
  let p=shoot(emptyPractice(),2);
  p=shoot(advanceSeries(p),1);
  p=shoot(advanceSeries(p),3);
  const rows=p.rounds[0].series;
  const ids=rows.map(s=>s.id);
  const match:TournamentStage={...stage,entryId:'s',seriesIds:ids,
    duel:{format:'sets',version:1,ends:[{them:'24'},{them:'28'}],attempts:[]}};
  assert.deepEqual(linkedScores(match,rows),[null,null,27]);
  match.joined=[ids[0]];
  assert.deepEqual(linkedEnds(match,rows),[[...rows[0].shots,...rows[1].shots],rows[2].shots]);
  assert.deepEqual(linkedEnds(match,rows.slice(1)),[null,rows[2].shots]);
  assert.deepEqual(stageOutcome(match,linkedScores(match,rows))?.score,[2,2]);
  assert.equal(stageOutcome(match,linkedScores(match,rows.slice(1)))?.state,'conflict');
  assert.equal(stageOutcome(match,linkedScores(match,rows.slice(1)))?.winner,null);
  assert.deepEqual(rows.map(s=>s.shots.length),[2,1,3]);
  const start={...emptyTournamentStart(),sessionIds:['s'],stages:[match]};
  assert.ok(validStages(start));
  assert.ok(validStages(withSessions(start,[])));
  assert.equal(validStages({...start,stages:[{...match,joined:ids.slice(0,2)}]}),false);
  assert.equal(validStages({...start,stages:[{...match,joined:[ids[2]]}]}),false);
});

test('a later arrow cannot silently fill an omitted arrow or restore the forecast',()=>{
  let p=shoot(emptyPractice(),2);
  p.goal={volume:6,points:54};
  p=shoot(advanceSeries(p));
  p=shoot(advanceSeries(p),1);
  const q=qualification(p)!;
  assert.deepEqual([q.gap,q.n,q.left,q.forecast,q.pace],[true,5,0,null,null]);
});
test('incomplete scores constrain a confirmed winner without inventing missing sets',()=>{
  const d:DiaryDuel={version:1,format:'sets',ends:[{outcome:'win'},{},{outcome:'win'},{outcome:'win'}],attempts:[]};
  assert.equal(calculateDuel({...d,confirmed:'loss'}).state,'conflict');
  assert.equal(calculateDuel(d).winner,null);
  assert.equal(calculateDuel({...d,ends:Array(5).fill({outcome:'draw'})},[],'5:5').state,'tie');
  assert.equal(calculateDuel({...d,format:'total',confirmed:'loss',ends:Array(4).fill({us:'30',them:'0'})}).state,'conflict');
  assert.equal(stageOutcome({...stage,decision:'loss',result:'6:0'},[])?.state,'conflict');
});
test('import from the right, intermediate unselected edition, manual corrections and undo',()=>{
  const t=tournament();t.completed=true;
  const sheet:Sheet={format:'fableshot-protocol',version:1,source:'Зал',revision:'1',people:[{id:'a',name:'А'},{id:'b',name:'Б'}],
    schedule:[],matches:[{id:'1',round:'Финал',left:'a',right:'b',winner:'b'},{id:'bye',round:'1/2',left:'b',winner:'b'}]};
  const ids=documentStages(sheet,'b').map(s=>s.id);
  assert.equal(ids.length,1);
  const a=applySheet(t.starts[0],sheet,'b',ids);
  t.starts=[a];
  assert.ok(isTournament(t));
  const history=competitionHistory([t],[],null);
  assert.equal(history.matches[0].winner,'win');
  assert.ok(history.awards.has('win') && history.awards.has('start') && !history.awards.has('comeback'));
  const update={...sheet,revision:'2',matches:[{...sheet.matches[0],score:'6:4',winner:'a'}]};
  const b=applySheet(a,update,'b',[]);
  const c=applySheet(b,{...update,revision:'3'},'b',ids);
  assert.equal(c.stages![0].decision,'loss');
  assert.deepEqual(undoSheet(c).stages,a.stages);
  c.stages![0].opponent='Исправлено';
  assert.equal(undoSheet(c).stages![0].opponent,'Исправлено');
});
test('technical decisions never create a played win, a gold final does not require victory',()=>{
  const t=tournament();t.completed=true;
  t.starts[0].result='DNS';
  t.starts[0].stages=[{...stage,decision:'technical',duel:{version:1,format:'sets',ends:[],attempts:[],confirmed:'win'}}];
  assert.equal(competitionHistory([t],[],null).awards.size,0);
  t.starts[0].stages=[{...stage,goldFinal:true}];
  assert.ok(competitionHistory([t],[],null).awards.has('final'));
  assert.equal(validStages({stages:[{...stage,decision:'invalid' as 'win'}],sessionIds:[]}),false);
});

test('undo does not recover manually cleared fields that were omitted from the update',()=>{
  const prior={place:3,result:'460'};
  const a=applyProtocol(prior,{name:'А',place:null,result:'462'},'Протокол');
  assert.deepEqual(undoProtocol({...a,place:null}),{place:null,result:'460',imported:undefined});
  const b=applyProtocol(prior,{name:'А',place:1,result:''},'Протокол');
  assert.deepEqual(undoProtocol({...b,result:''}),{place:3,result:'',imported:undefined});
});
test('opponent summary separates incomplete sets, technical decisions and resolved shoot-offs',()=>{
  const t=tournament();
  const d:DiaryDuel={version:1,format:'sets',ends:[{outcome:'win'},{},{outcome:'loss'}],attempts:[]};
  t.starts[0].stages=[{...stage,duel:d},{...stage,id:'2',decision:'bye'},
    {...stage,id:'3',duel:{...d,ends:Array(5).fill({outcome:'draw'}),attempts:[{us:'10',them:'9'}]}}];
  assert.deepEqual(duelBalance(competitionHistory([t],[],null).matches),
    {wins:1,losses:1,draws:5,technical:1,conflicts:0,ties:1,tieWins:1});
});
function event(count=2) {
  let club=createClub('Зал',{...defaultRules,size:1,duelEnds:1,duelArrows:1,ends:2,arrows:1});
  const send=(a:Action)=>club=applyClub(club,a);
  for(const id of ['a','b','c','d'].slice(0,count)) send({type:'athlete',person:{id,name:id,team:'',captain:false,bow:'barebow',face:'',shield:''}});
  send({type:'start'});
  const bracket=()=>{
    send({type:'qualification',mode:'skip'});
    send({type:'seed',source:'manual',order:club.people.map(p=>p.id)});
  };
  return {get:()=>club,send,bracket};
}
test('a match binding authorizes only this match, score limits and removal are enforced',()=>{
  const {get,send,bracket}=event();bracket();
  const binding={device:'r',training:'t',first:1,stage:'R2-1',athlete:'a'};
  send({type:'bind',binding});
  const request=nextCommand([{token:'1',device:'r',letter:{kind:'club',event:'e',revision:0,command:{kind:'score',match:binding.stage,score:[9,7]}}}],get(),'e','t');
  assert.ok(request);
  assert.equal(desk(get(),'e','t').roster[0].device,'r');
  send({type:'submit',request});
  assert.equal(get().votes?.length,1);
  assert.throws(()=>send({type:'result',source:'total',score:[200,0],match:binding.stage,winner:'a',confirmed:true}));
  send({type:'unbind',binding});
  send({type:'submit',request:{...request,token:'2'}});
  assert.match(get().submissions!.at(-1)!.error!,/Сетка изменилась/);
  assert.equal(get().votes?.length,0);
  assert.equal(desk(get(),'e','t').revision,1);
});
test('a restored tournament keeps scoring history but cannot act on archived room bindings',async()=>{
  const rules={...defaultRules,size:1,ends:1,arrows:1};
  let c=await newClub('Клуб',rules,sessionStorage);
  for(const id of ['a','b']) c=await sendClub(c,{type:'athlete',person:{id,name:id,team:'',captain:false,bow:'barebow',face:'',shield:''}},sessionStorage);
  c=await sendClub(c,{type:'start'},sessionStorage);
  const binding={training:'room',device:'device',stage:'Q',first:1,athlete:'a'};
  c=await sendClub(c,{type:'bind',binding},sessionStorage);
  c=await sendClub(c,{type:'receive',binding,end:1,shots:['8'],revision:1},sessionStorage);
  sessionStorage.clear();
  const copy=await importClub(c.raw,sessionStorage);
  assert.deepEqual(copy.state.cards,c.state.cards);
  assert.deepEqual(copy.state.bindings,[]);
  assert.deepEqual(replayClub(copy.log.id,copy.raw).state,copy.state);
  assert.throws(()=>applyClub(copy.state,{type:'receive',binding,end:1,shots:['9'],revision:2}));
});
test('remote cards wait for matching confirmations or a judge, stale adjudication is refused',()=>{
  const {get,send,bracket}=event();bracket();
  const match='R2-1';
  const binding=(athlete:string)=>({stage:match,athlete,device:athlete,training:'t',first:1});
  for(const id of ['a','b']) {
    send({type:'bind',binding:binding(id)});
    send({type:'receive',binding:binding(id),end:1,shots:[id==='a'?'9':'8'],revision:1});
  }
  assert.equal(matches(get())[0].winner,null);
  const vote=(device:string,token:string,score:[number,number])=>send({type:'submit',request:{
    device,training:'t',token,revision:0,command:{kind:'score',match,score}
  }});
  vote('a','1',[9,8]);
  const judge={type:'confirmCards' as const,match,reason:'Сверено',expected:confirmedCardsKey(get(),match)};
  assert.equal(matches(get())[0].winner,null);
  vote('b','2',[7,9]);
  assert.throws(()=>send(judge));
  assert.equal(matches(get())[0].winner,null);
  const confirmed=applyClub(get(),{...judge,expected:confirmedCardsKey(get(),match)});
  assert.equal(matches(confirmed)[0].winner,'a');
  vote('b','3',[8,9]);
  assert.equal(matches(get())[0].winner,'a');
  assert.equal(get().awaiting?.length,0);
});
test('a friendly match in a linked practice stays out of tournament totals and awards',()=>{
  const t=tournament();
  const p=shoot(emptyPractice());
  p.sparrings=[{...stage,active:false,competitive:false,entryId:'local',seriesIds:[p.rounds[0].series[0].id]}];
  t.completed=true;
  const start=t.starts[0];start.sessionIds=['s'];
  const entry={id:'s',startedAt:today,practice:completePractice(p,today)};
  assert.equal(tournamentPortion(entry,start,'scored'),null);
  assert.equal(tournamentPortion(entry,start,'rest')?.practice.rounds[0].series[0].shots.length,3);
  assert.equal(competitionHistory([t],[entry],null).awards.size,0);
});
test('legacy protocol editions remain reversible after adding winner support',()=>{
  const sheet:Sheet={format:'fableshot-protocol',version:1,source:'Зал',revision:'1',people:[{id:'a',name:'А'},{id:'b',name:'Б'}],
    schedule:[],matches:[{id:'1',round:'Финал',left:'a',right:'b',score:'6:0',winner:'a'}]};
  const stages=documentStages(sheet,'a',false);
  const ids=stages.map(s=>s.id);
  const start={...emptyTournamentStart(),stages,editions:[{me:'a',added:ids,sheet}]};
  const revised=applySheet(start,{...sheet,revision:'2'},'a',ids);
  assert.equal(revised.stages![0].decision,'win');
  assert.deepEqual(undoSheet(revised).stages,stages);
  assert.equal(undoSheet(start).stages!.length,0);
});
test('a split match keeps its order across two practices and refuses conflicting links',()=>{
  const a={id:'a',startedAt:today,practice:completePractice(shoot(emptyPractice(),6),today)};
  const b={id:'b',startedAt:today,practice:completePractice(shoot(emptyPractice()),today)};
  const id=a.practice.rounds[0].series[0].id;
  const match:TournamentStage={...stage,entryId:'a',seriesIds:[id],additional:[{entryId:'b',seriesIds:[id]}],
    tripleSizes:[6,3],duel:{version:1,format:'sets',ends:[{them:'24'},{them:'24'},{them:'24'}],attempts:[]}};
  const t=tournament();
  const start={...t.starts[0],sessionIds:['a','b'],stages:[match]};
  t.starts=[start];
  assert.ok(isTournament(t));
  assert.equal(competitionHistory([t],[a,b],null).matches[0].winner,'win');
  assert.equal(competitionHistory([t],[b],null).matches[0].winner,null);
  assert.equal(tournamentPortion(b,start,'rest'),null);
  const partial=stageView(match,new Map([['b',b]]));
  assert.deepEqual(linkedScores(partial.stage,partial.series),[null,null,27]);
  assert.deepEqual(linkedEnds(partial.stage,partial.series),[null,null,b.practice.rounds[0].series[0].shots]);
  const changed=stageView(match,new Map([['a',{...a,practice:b.practice}],['b',b]]));
  assert.equal(stageOutcome(changed.stage,linkedScores(changed.stage,changed.series))?.state,'conflict');
  assert.ok(!validStages({...start,stages:[match,{...stage,id:'other',entryId:'b',seriesIds:[id]}]}));
  assert.ok(!validStages({...start,stages:[{...match,tripleSizes:[6]}]}));
  const detached=withSessions(start,['a']);
  assert.ok(validStages(detached));
  assert.equal(detached.stages![0].entryId,null);
});

test('a late qualification correction requires a new bracket and keeps the previous results',()=>{
  const {get,send}=event();
  const binding={device:'r',training:'t',first:1,stage:'Q',athlete:'a'};
  send({type:'bind',binding});
  for(const id of ['a','b']) for(const end of [1,2])
    send({type:'card',card:{stage:'Q',athlete:id,end,shots:[id==='a'?'9':'8']}});
  send({type:'seed',order:['a','b']});
  const match=matches(get())[0].id;
  send({type:'bind',binding:{...binding,stage:match,first:3}});
  send({type:'result',match,winner:'a',source:'winner',confirmed:true,reason:'Сверено'});
  send({type:'receive',binding,end:1,shots:['5'],revision:1});
  const correction:Action={type:'resolve',athlete:'a',stage:'Q',end:1,accept:true,reason:'Карточка'};
  assert.throws(()=>send(correction));
  const reopen:Action={type:'reopenQualification',seeds:['a','b'],revision:0,reason:'Сверено'};
  assert.throws(()=>send({...reopen,reason:''}));
  send(reopen);
  assert.deepEqual(get().bindings,[binding]);
  assert.equal(get().reviews![0].previous[0].winner,'a');
  assert.equal(get().reviews![0].qualification!.totals[0].total,18);
  assert.deepEqual(matches(get()),[]);
  assert.throws(()=>send({type:'seed',order:['a','b']}));
  send(correction);
  send({type:'seed',order:['b','a']});
  assert.equal(matches(get())[0].winner,null);
  assert.equal(get().reviews![0].cards[0].shots[0],'9');
  const stale:Action={type:'submit',request:{device:'r',training:'t',token:'old',revision:0,command:{kind:'score',match,score:[9,7]}}};
  send(stale);send(stale);
  assert.equal(get().submissions?.length,1);
  assert.equal(get().submissions?.[0].error,'Сетка изменилась.');
  assert.equal(matches(get())[0].winner,null);
  assert.throws(()=>send({...reopen,seeds:['b','a']}));
});

test('late disagreement preserves the played final and requires review before completing it',()=>{
  const {get,send,bracket}=event(4);bracket();
  const [a,b]=matches(get());
  const binding={device:'r',training:'t',first:1,stage:a.id,athlete:a.players[0]!};
  send({type:'bind',binding});
  for(const m of [a,b]) for(const [i,p] of m.players.entries())
    send({type:'card',card:{stage:m.id,end:1,athlete:p!,shots:[i?'7':'9']}});
  send({type:'card',card:{stage:'R2-1',end:1,athlete:a.players[0]!,shots:['8']}});
  send({type:'receive',binding,end:1,shots:['6'],revision:2});
  assert.ok(get().received![0].locked && get().received![0].conflict);
  assert.equal(matches(get())[0].winner,binding.athlete);
  const finish:Action={type:'card',card:{stage:'R2-1',end:1,athlete:b.players[0]!,shots:['9']}};
  assert.throws(()=>send(finish));
  send({type:'resolve',athlete:binding.athlete,stage:a.id,end:1,accept:false,reason:'Сверено'});
  send(finish);
  assert.equal(matches(get()).at(-1)?.winner,b.players[0]);
});
test('deleting a preceding end never reassigns the second target end',()=>{
  const {get,send}=event();
  send({type:'bind',binding:{device:'target',training:'s',first:1,stage:'Q',athlete:'a'}});
  const p=shoot(advanceSeries(shoot(emptyPractice(),1)),1);
  const entries=[{id:'s',startedAt:today,practice:p}];
  for(const a of targetInbox(get(),entries))send(a);
  p.rounds[0].series.shift();
  p.rounds[0].series[0].shots[0]={code:'8',points:8,point:null};
  assert.deepEqual(targetInbox(get(),entries).map(a=>a.end),[2]);
});
