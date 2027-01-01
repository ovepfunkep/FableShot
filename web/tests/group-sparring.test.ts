import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupMatches } from '../src/group-sparring.ts';
import { receivedTie, roomMail } from '../src/contest.ts';
import type { RoomHistory } from '../src/group-leaderboard.ts';

const people=['a','b','c','d'].map(x=>x.repeat(64));
function make(ends:number[][]) {
  const history:RoomHistory={receivedAt:1,participants:people.map(entryId=>({entryId,bowCategory:null})),series:[]};
  for(const [i,scores] of ends.entries())for(const [j,points] of scores.entries()){
    history.series.push({entryId:people[j],ordinal:i+1,result:{arrows:i>=5?1:3,points,bowCategory:null}});
  }
  return history;
}

test('one end generates six separate scores, not six copies of the arrows',()=>{
  const h=make([[27,25,27,28]]);
  assert.equal(groupMatches(h,people[0],true).length,6);
  assert.deepEqual(groupMatches(h,people[0]).map(r=>r.result.score),[[2,0],[1,1],[0,2]]);
  assert.deepEqual(groupMatches(h,people[3]).map(r=>r.result.score),[[2,0],[2,0],[2,0]]);
  assert.equal(h.series.length,4);
});
test('a late end blocks only the relevant pairs, corrections replace it, early wins stay closed',()=>{
  const h=make([[27,25,27,28],[28,26,27,28],[26,25,28,26],[28,27,27,25],[26,25,27,25],[10,8,10],[9,9,10]]);
  const row=h.series.splice(5,1)[0];
  const matches=()=>groupMatches(h,people[0]);
  assert.deepEqual(matches().map(r=>r.result.score),[[2,0],[5,6],[6,4]]);
  h.series.push(row);
  assert.deepEqual(matches()[0].result.score,[6,0]);
  assert.deepEqual(matches()[0].stage.duel!.ends[3],{});
  assert.equal(matches()[1].stage.duel!.attempts.length,2);
  row.result!.points=30;
  assert.deepEqual(matches()[0].result.score,[6,2]);
  row.result!.arrows=4;
  assert.deepEqual(matches()[0].result.score,[2,0]);
});
test('a shoot-off in the room belongs to the confirmed opponent, match and attempt',()=>{
  const offer=crypto.randomUUID();
  const mail=roomMail({contestV1:['10','11'].map(points=>({device:people[1],token:crypto.randomUUID(),
    body:JSON.stringify({kind:'shootoff',offer,attempt:0,points})}))})!;
  assert.equal(receivedTie(mail,people[1],offer,0),undefined);
  mail.pop();
  assert.equal(receivedTie(mail,people[1],offer,0),'10');
  assert.equal(receivedTie(mail,people[0],offer,0),undefined);
  assert.equal(receivedTie(mail,people[1],offer,1),undefined);
  assert.equal(receivedTie(mail,people[1],'another',0),undefined);
});
