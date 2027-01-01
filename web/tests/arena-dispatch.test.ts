import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBracket } from '../src/arena-bracket.ts';
import { createClub, defaultRules } from '../src/arena-club.ts';
import { clubAlerts, dispatch, drawLayout, feeder, roundName } from '../src/arena-dispatch.ts';

test('live queue prioritises disputes, preserving actual board order and BYEs', () => {
  const games = buildBracket(['a','b','c','d','e','f'],true).matches;
  const {round,live,done,field,waiting,closed} = dispatch(games,new Set(['R8-4']));
  assert.equal(field,8);
  assert.deepEqual(round.map(m=>m.id),['R8-1','R8-2','R8-3','R8-4']);
  assert.deepEqual(live.map(m=>m.id),['R8-4','R8-2']);
  assert.equal(done,2);
  assert.equal(waiting.length,4);
  assert.deepEqual(closed.map(m=>m.status),['bye','bye']);
  assert.equal(roundName(field),'Четвертьфиналы');
});

test('draw coordinates connect both feeders and retain a separate bronze match at every size',()=>{
  for(const size of [4,8,16,32,64,128,256]){
    const games=buildBracket(Array.from({length:size},(_,i)=>'id'+i),true).matches;
    const {nodes,height,width}=drawLayout(games);
    for(const node of nodes) {
      assert.ok(node.y>=59 && node.y+59<=height && node.x+node.width<=width);
      const match=games.find(m=>m.id===node.id)!;
      if (!match.sources) continue;
      assert.deepEqual([feeder(node.id,0),feeder(node.id,1)],match.sources);
      const [a,b]=match.sources.map(id=>nodes.find(n=>n.id===id)!);
      assert.equal(a.links,true);
      if(node.id!=='bronze')assert.equal((a.y+b.y)/2,node.y);
    }
    assert.ok(nodes.at(-1)!.y-nodes.at(-2)!.y>=118);
  }
  assert.equal(feeder('Бронза',1),'R4-2');
});

test('alert flags include disagreeing votes and late series, excluding identical votes',()=>{
  const club=createClub('Тест',defaultRules);
  club.votes=[{match:'R4-2',side:'A',score:[5,5]},{match:'R4-2',side:'B',score:[5,5]}];
  assert.equal(clubAlerts(club).size,0);
  club.votes[0].score=[6,4];
  club.received=[{athlete:'p',stage:'Q',end:1,shots:['9'],revision:4,locked:true,conflict:true}];
  assert.deepEqual([...clubAlerts(club)],['Q','R4-2']);
});
