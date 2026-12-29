import {test} from 'node:test';
import assert from 'node:assert/strict';
import {advanceSeries,appendShot,emptyPractice} from '../src/practice.ts';
import {qualification,validCompetitionPractice} from '../src/competition-practice.ts';
import {applyClub,createClub,defaultRules,finalPlaces,formTeams,matches,personalTable,standings} from '../src/arena-club.ts';
import {protocolRows} from '../src/protocol.ts';
import {competitionHistory} from '../src/competition-history.ts';
import {emptyTournamentStart,type Tournament} from '../src/tournaments.ts';

test('forecast continues after 30 and freezes at 60',()=>{
  let p=emptyPractice();
  p.goal={points:480,volume:60};
  for(let i=0;i<61;i++) {
    if(i && i%3===0) p=advanceSeries(p);
    const points=i<30?(i%3===0?7:8):i===30?9:8;
    p=appendShot(p,{points,code:String(points),point:null});
    const q=qualification(p)!;
    if(i===29) assert.deepEqual([q.points,q.forecast,q.pace],[230,460,8.34]);
    if(i===32) assert.deepEqual([q.points,q.forecast,q.pace],[255,464,8.34]);
    if(i>=59) assert.deepEqual([q.points,q.n,q.forecast,q.pace],[471,60,null,null]);
  }
  assert.equal(validCompetitionPractice({...p,goal:{points:601,volume:60}}),false);
  assert.equal(qualification(p,[{kind:'warmup',id:'w',seriesIds:[p.rounds[0].series[0].id],entryId:'s',opponent:'',place:null,result:''}])?.n,58);
});
function club(size:number,count:number) {
  let c=createClub('Тест',{...defaultRules,size,ends:1,arrows:1,duelEnds:1,duelArrows:1,bronze:true});
  for(let i=0;i<count;i++) c=applyClub(c,{type:'athlete',person:{id:String(i),name:'Участник '+i,team:size===1?'':'T'+Math.floor(i/size),bow:'barebow',captain:false,shield:'',face:'',coefficient:i===0?90:100}});
  return c;
}
test('pair balance uses adjusted totals and seeds lock lineups',()=>{
  let c=applyClub(club(2,4),{type:'individualStart'});
  for(const [i,m] of (['X','8','7','6'] as const).entries()) c=applyClub(c,{type:'card',card:{stage:'Q',athlete:String(i),end:1,shots:[m]}});
  const first=personalTable(c)[0];
  assert.deepEqual([first.raw,first.total],[10,9]);
  const groups=formTeams(c,'balanced');
  c=applyClub(c,{type:'lineup',groups});
  assert.deepEqual(standings(c).map(r=>r.total),[15,15]);
  c=applyClub(c,{type:'seed',order:standings(c).map(r=>r.id),reason:'Решение судьи'});
  assert.throws(()=>applyClub(c,{type:'lineup',groups}));
});
test('disputed semifinal leaves other branch intact, bronze and final require separate results',()=>{
  let c=applyClub(club(1,4),{type:'start'});
  c=applyClub(c,{type:'qualification',mode:'skip'});
  c=applyClub(c,{type:'seed',source:'manual',order:['0','1','2','3']});
  const [a,b]=matches(c);
  const binding={training:'room',device:'device',athlete:a.players[0]!,stage:a.id,first:1};
  c=applyClub(c,{type:'bind',binding});
  for (const [i,id] of a.players.entries()) c=applyClub(c,{type:'card',card:{stage:a.id,end:1,athlete:id!,shots:[i?'7':'9']}});
  c=applyClub(c,{type:'receive',binding,end:1,revision:1,shots:['6']});
  assert.equal(matches(c)[0].winner,null);
  c=applyClub(c,{type:'result',source:'winner',confirmed:true,match:b.id,winner:b.players[0]!});
  assert.equal(matches(c)[1].winner,b.players[0]);
  c=applyClub(c,{type:'resolve',stage:a.id,athlete:binding.athlete,end:1,accept:true,reason:'Проверено'});
  assert.equal(matches(c)[0].winner,a.players[1]);
  for(const m of matches(c).slice(2).reverse()) {
    assert.equal(finalPlaces(c).length,0);
    c=applyClub(c,{type:'result',match:m.id,winner:m.players[0]!,confirmed:true,source:'winner'});
  }
  assert.deepEqual(finalPlaces(c).map(row=>row.place),[1,2,3,4]);
  assert.throws(()=>applyClub(c,{type:'result',match:b.id,winner:b.players[1]!,confirmed:true,source:'winner'}));
});
test('protocol keeps namesakes separate, rejects malformed JSON',()=>{
  assert.deepEqual(protocolRows('ФИО;Место;Сумма\nА;1;560\nА;;DNF'),[{name:'А',place:1,result:'560'},{name:'А',place:null,result:'DNF'}]);
  assert.throws(()=>protocolRows('[{"name":"А","place":-1,"result":"560"}]'));
});
test('comeback needs two opening losses and reset excludes previous tournament',()=>{
  const t:Tournament={id:'a',title:'Кубок',completed:true,from:'2026-01-02',to:null,venue:'',note:'',protocol:'',
    starts:[{...emptyTournamentStart(),status:'participated',result:'6:4',medal:'gold',stages:[
      {id:'m',entryId:null,seriesIds:[],kind:'duel',opponent:'А',result:'6:4',place:null,duel:{version:1,format:'sets',attempts:[],
        ends:[{outcome:'loss'},{outcome:'loss'},{outcome:'win'},{outcome:'win'},{outcome:'win'}]}}]}]};
  const history=competitionHistory([t,{...t,id:'b'}],[],null);
  assert.notEqual(history.matches[0].key,history.matches[1].key);
  const a=competitionHistory([t],[],null).awards;
  assert.ok(a.has('win') && a.has('comeback') && a.has('medal') && a.has('gold') && !a.has('tie'));
  assert.equal(competitionHistory([t],[],null,['a']).awards.size,0);
  t.starts[0].stages![0].duel!.ends.reverse();
  assert.equal(competitionHistory([t],[],null).awards.has('comeback'),false);
});

import {arenaArchive,unpackArena} from '../src/arena-archive.ts';
import {newClub,importClub,sendClub} from '../src/arena-club-local.ts';
import {calculateDuel,type DiaryDuel} from '../src/duel.ts';
import {promoteMatches} from '../src/competition-practice.ts';

test('club archive replays commands and cannot replace a live club',async()=>{
  let event=await newClub('Пример',defaultRules,sessionStorage);
  event=await sendClub(event,{type:'athlete',person:club(2,2).people[0]},sessionStorage);
  const bytes=arenaArchive('club',event.raw);
  const restored=unpackArena(bytes);
  sessionStorage.clear();
  assert.equal(restored.mode,'club');
  assert.equal((await importClub(restored.raw,sessionStorage)).raw,event.raw);
  await assert.rejects(async()=>importClub(restored.raw,sessionStorage));
  assert.throws(()=>importClub(restored.raw.replace('Участник 0','Подмена'),sessionStorage));
});

test('team member scores, penalties and contradictory confirmed outcome',()=>{
  const duel:DiaryDuel={version:1,format:'pairSets',attempts:[],ends:Array.from({length:3},()=>({members:['10 9','8 7'],penalty:1,them:'32'}))};
  assert.equal(calculateDuel(duel).winner,'win');
  assert.equal(calculateDuel({...duel,confirmed:'loss'}).state,'conflict');
  duel.ends[0].us='32';
  assert.equal(calculateDuel(duel).state,'conflict');
  assert.equal(calculateDuel({...duel,ends:[],confirmed:'win'}).winner,'win');
});

test('a live tournament match transfers its series to the passport only once',()=>{
  const p=appendShot(emptyPractice(),{points:9,code:'9',point:{x:.15,y:0}});
  const id=p.rounds[0].series[0].id;
  p.sparrings=[{id:'m',entryId:'local',active:false,competitive:true,seriesIds:[id],kind:'duel',result:'',opponent:'А',place:null}];
  const t:Tournament={id:'a',title:'Кубок',from:'2026-01-02',to:null,venue:'',note:'',protocol:'',starts:[{...emptyTournamentStart(),sessionIds:['s']}]};
  const moved=promoteMatches({version:1,entries:[],tournaments:[t]},'s',p);
  assert.equal(moved.practice.sparrings?.length,0);
  assert.deepEqual(moved.diary.tournaments?.[0].starts[0].stages?.[0].seriesIds,[id]);
  assert.equal(promoteMatches(moved.diary,'s',moved.practice).diary,moved.diary);
  assert.equal(moved.practice.rounds,p.rounds);
});

import {reconcileTournamentAwards,grantHost} from '../src/competition-history.ts';
import {groupAchievementGrants,isAchievementLedger} from '../src/achievement-ledger.ts';
test('one podium notification, repeat, revoke and restore without duplicating awards',()=>{
  const now='2026-01-02T10:00:00Z';
  const t:Tournament={id:'a',title:'Кубок',completed:true,from:'2026-01-02',to:null,venue:'',note:'',protocol:'',
    starts:[{...emptyTournamentStart(),status:'participated',result:'522',medal:'gold'}]};
  const d=reconcileTournamentAwards({version:1,entries:[],tournaments:[t]},null,now);
  assert.ok(isAchievementLedger(d.achievementLedger));
  assert.equal(d.achievementLedger!.grants.length,3);
  const groups=groupAchievementGrants(d.achievementLedger!.grants);
  assert.equal(groups.length,2);
  assert.ok(groups.some(g=>g.leading.id==='CUP07' && g.additional[0].id==='CUP06'));
  assert.equal(reconcileTournamentAwards(d,null,now),d);
  const removed=reconcileTournamentAwards({...d,tournaments:[]},null,now);
  assert.equal(removed.achievementLedger!.grants.every(g=>g.valid===false),true);
  const restored=reconcileTournamentAwards({...removed,tournaments:[t]},null,now);
  assert.equal(restored.achievementLedger!.grants.length,3);
  assert.ok(restored.achievementLedger!.grants.every(g=>g.valid));
  assert.equal(grantHost(grantHost(d,now),now).achievementLedger!.grants.length,4);
});

test('club sets can finish early with mixed totals and arrows, missing raw marks stay unknown',()=>{
  let c=club(1,2);
  c=applyClub(c,{type:'rules',rules:{...c.rules,duelEnds:5,scoring:'sets',earlyWin:true}});
  c=applyClub(c,{type:'start'});
  c=applyClub(c,{type:'card',card:{stage:'Q',athlete:'0',end:1,shots:[],announced:9}});
  c=applyClub(c,{type:'card',card:{stage:'Q',athlete:'1',end:1,shots:['8']}});
  assert.equal(personalTable(c)[0].raw,null);
  c=applyClub(c,{type:'seed',order:['0','1']});
  const stage=matches(c)[0].id;
  for(let end=1;end<=3;end++) {
    c=applyClub(c,{type:'card',card:{stage,end,athlete:'0',shots:[],announced:9}});
    c=applyClub(c,{type:'card',card:{stage,end,athlete:'1',shots:['7']}});
  }
  assert.equal(matches(c)[0].winner,'0');
  assert.throws(()=>applyClub(c,{type:'card',card:{stage,end:4,athlete:'1',shots:['9']}}));
});

import {applyProtocol,undoProtocol} from '../src/protocol.ts';
test('protocol updates preserve omitted values and undo restores the hand edit and provenance',()=>{
  const initial=applyProtocol({place:null,result:''},{name:'А',place:8,result:'470'},'v1.csv');
  const corrected={...initial,place:7};
  const revised=applyProtocol(corrected,{name:'А',place:6,result:'469'},'v2.csv');
  assert.equal(applyProtocol(revised,{name:'А',place:6,result:'469'},'renamed.csv'),revised);
  assert.deepEqual(undoProtocol(revised),corrected);
  assert.equal(applyProtocol(revised,{name:'А',place:null,result:'468'},'v3.csv').place,6);
  assert.equal(protocolRows('Место,Имя,Результат\n1,"А, Б",560')[0].name,'А, Б');
});

test('mixed team 27 + 27 gives 56.7 by coefficient or needs marks and gives 53 by mapping',()=>{
  let base=club(2,4);
  base={...base,rules:{...base.rules,arrows:3},people:base.people.map((p,i)=>({...p,coefficient:i===1?110:100}))};
  function score(c:typeof base) {
    c=applyClub(c,{type:'start'});
    for(const athlete of ['0','1']) c=applyClub(c,{type:'card',card:{stage:'Q',athlete,end:1,shots:[],rawTotal:27}});
    return c;
  }
  assert.equal(standings(score(base))[0].total,56.7);
  const c=score({...base,people:base.people.map((p,i)=>({...p,coefficient:100,...(i===0?{override:{...base.rules.maps.barebow,10:9}}:{})}))});
  assert.equal(standings(c).find(r=>r.id==='T0')?.total,null);
  assert.equal(standings(c).find(r=>r.id==='T0')?.complete,false);
  const final=applyClub(c,{type:'card',reason:'Уточнение',card:{stage:'Q',athlete:'0',end:1,shots:['10','9','8']}});
  assert.equal(standings(final)[0].total,53);
  assert.deepEqual(personalTable(final).slice(0,2).map(p=>p.raw),[27,27]);
});

import {clubInbox} from '../src/club-room-inbox.ts';
import {readRoomHistory} from '../src/group-leaderboard.ts';
import {replayClub} from '../src/arena-club-local.ts';
import {arenaCsv} from '../src/arena-archive.ts';

test('room history delivers one assigned card, ignores retries after replay, keeps a reciprocal dispute',async()=>{
  const roster=club(1,2).people;
  let event=await newClub('Проверка', {...defaultRules,size:1,arrows:3,ends:1},sessionStorage);
  for(const person of roster) event=await sendClub(event,{type:'athlete',person},sessionStorage);
  event=await sendClub(event,{type:'start'},sessionStorage);
  const device='a'.repeat(64),other='b'.repeat(64);
  event=await sendClub(event,{type:'bind',binding:{device,training:'t',first:2,athlete:'1',stage:'Q'}},sessionStorage);
  const entries=[{id:'t',startedAt:'2026-01-02T10:00:00Z',practice:emptyPractice(),
    groupRoomHistory:readRoomHistory({participants:[device,other].map(entryId=>({entryId,bowCategory:null,displayName:'Гость'})),
      series:[device,other].flatMap(entryId=>[1,2].map(ordinal=>({entryId,ordinal,revision:1,result:{arrows:3,points:19,scores:'T90',bowCategory:null}})))})}];
  const pending=clubInbox(event.state,entries);
  assert.equal(pending.length,1);
  assert.deepEqual(pending[0].shots,['10','9','M']);
  event=await sendClub(event,pending[0],sessionStorage);
  const restored=replayClub(event.log.id,event.raw);
  assert.deepEqual(clubInbox(restored.state,entries),[]);
  assert.equal(standings(restored.state)[0].total,19);
  assert.match(new TextDecoder().decode(arenaCsv(restored.state)),/Участник 1/);
  const corrected=applyClub(restored.state,{type:'card',card:{stage:'Q',athlete:'1',end:1,shots:['8','9','M']},reason:'Запись судьи'});
  assert.equal(corrected.received?.[0].conflict,true);
  assert.equal(applyClub(corrected,pending[0]),corrected);
  assert.throws(()=>applyClub(corrected,{...pending[0],shots:['10','9','8']}));
  const accepted=applyClub(corrected,{type:'resolve',athlete:'1',stage:'Q',end:1,accept:true,reason:'Сверено'});
  assert.equal(standings(accepted)[0].total,19);
  assert.equal(accepted.received?.[0].conflict,false);
});

import {clubBoard,readClubBoard} from '../src/club-board.ts';
test('the room board exposes standings without private bindings or judge notes',()=>{
  let c=applyClub(club(1,2),{type:'start'});
  c=applyClub(c,{type:'bind',binding:{athlete:'0',device:'private-device',training:'private-diary',first:1,stage:'Q'}});
  c=applyClub(c,{type:'card',card:{stage:'Q',athlete:'0',end:1,shots:['X']},reason:'private-reason'});
  const board=clubBoard(c);
  assert.match(board,/Участник 0 · 9/);
  assert.doesNotMatch(board,/private-/);
  assert.equal(readClubBoard({clubBoardV1:board}),board);
  assert.equal(readClubBoard({clubBoardV1:['bad']}),'');
  assert.equal(readClubBoard({clubBoardV1:'a'.repeat(65537)}),'');
});

import {prepareTournament} from '../src/tournament-import.ts';
test('passport preview preserves notes, refuses double import and never silently binds changed arrows',()=>{
  const practice=appendShot(emptyPractice(),{points:9,code:'9',point:{x:.15,y:0}});
  const id=practice.rounds[0].series[0].id;
  const entries=[{id:'p',practice,startedAt:'2026-01-02T10:00:00Z'}];
  const start=emptyTournamentStart();
  const t:Tournament={id:'a',title:'Клуб',from:'2026-01-02',to:null,venue:'',note:'Личное',protocol:'',starts:[start]};
  const data={format:'fableshot-tournament-v1',sessions:[{id:'p',ends:[{id,count:1,points:9}]}],
    tournament:{...t,completed:true,note:'',starts:[{...start,sessionIds:['p'],stages:[
      {id:'stage',entryId:'p',seriesIds:[id],kind:'qualification',opponent:'',place:null,result:'9'}]}]}};
  const text=JSON.stringify(data);
  const preview=prepareTournament(text,[t],entries);
  assert.equal(preview.value.note,t.note);
  assert.equal(preview.stages[0].entryId,'p');
  assert.equal(prepareTournament(text,[t],[]).stages[0].entryId,null);
  assert.throws(()=>prepareTournament(text,[preview.value],entries));
  data.sessions[0].ends[0].points=8;
  assert.throws(()=>prepareTournament(JSON.stringify(data),[t],entries));
});

import {protocolPage,acceptProtocol,revertProtocol} from '../src/protocol.ts';
test('PDF columns distinguish qualification rank from the final place despite baseline offsets',()=>{
  const header=['Место','Спортсмен','18m-1','18m-2','Итог'];
  const line=protocolPage([...header.map((text,i)=>({text,x:40*i,y:200})),
    ...['4','Имя','211/ 6','222/ 5','433'].map((text,i)=>({text,x:40*i+2,y:i%2?191:192}))]);
  const [row]=protocolRows(line.join('\n'));
  assert.ok(row.qualification);
  const t={...emptyTournamentStart(),place:7,result:'1/4'};
  const imported=acceptProtocol(t,row,'sample.pdf');
  assert.equal(imported.place,7);
  assert.equal(imported.stages?.[0].place,4);
  assert.equal(imported.stages?.[0].result,'433');
  assert.equal(revertProtocol(imported).stages?.length,0);
});
