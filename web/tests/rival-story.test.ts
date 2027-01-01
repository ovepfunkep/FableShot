import test from 'node:test';
import assert from 'node:assert/strict';
import { competitionHistory, duelBalance } from '../src/competition-history.ts';
import { personal, rivalry, selectedShots } from '../src/rival-story.ts';
import { emptyTournamentStart, type Tournament } from '../src/tournaments.ts';
import type { TournamentStage } from '../src/tournament-stages.ts';
import type { DiaryEntry } from '../src/persistence.ts';

const stage:TournamentStage={id:'match',kind:'duel',opponent:'А',result:'',entryId:null,place:null,seriesIds:[]};
function tournament(stages:TournamentStage[]):Tournament{
  return {id:'event',title:'Клуб',from:'2026-01-01',to:null,venue:'',note:'',protocol:'',completed:true,
    starts:[{...emptyTournamentStart(),id:'start',place:1,stages}]};
}

test('balance chart requires four personal matches with known order and confirmed results',()=>{
  const t=tournament((['win','loss','win','win'] as const).map((decision,i)=>({...stage,decision,id:String(i)})));
  const {matches,awards}=competitionHistory([t],[],null);
  assert.deepEqual(rivalry(matches).steps,[0,1,0,1,2]);
  assert.deepEqual(rivalry(matches.slice(1)).steps,[]);
  assert.equal(awards.has('medal'),false);
  t.starts[0].stages![1].decision='bye';
  const incomplete=rivalry(competitionHistory([t],[],null).matches);
  assert.deepEqual(incomplete.steps,[]);
  assert.equal(incomplete.unknown,1);
  const a=tournament([{...stage,decision:'loss'}]);
  const b={...a,id:'other'};
  assert.deepEqual(rivalry([...matches,...competitionHistory([a,b],[],null).matches]).steps,[]);
  assert.equal(personal({...matches[0],stage:{...stage,teamMatch:true}}),false);
  assert.equal(personal({...matches[0],stage:{...stage,duel:{version:1,format:'pairSets',ends:[],attempts:[]}}}),false);
});

test('sets after acknowledged early victory are archived, not counted as lost',()=>{
  const t=tournament([{...stage,duel:{version:1,format:'sets',stopAfter:3,
    ends:[{outcome:'win'},{outcome:'win'},{outcome:'win'},{outcome:'loss'}],attempts:[]}}]);
  const {matches}=competitionHistory([t],[],null);
  assert.equal(matches[0].winner,'win');
  assert.equal(duelBalance(matches).wins,3);
  assert.equal(duelBalance(matches).losses,0);
  assert.equal(matches[0].stage.duel?.ends.length,4);
});

test('same local series number counts once per diary entry even across a multi-entry match and a sparring',()=>{
  const entries=['first','second'].map((id,i)=>({id,startedAt:"2026-01-01T10:00:00Z",practice:{rounds:[{series:[{id:1,shots:[{points:8+i}]}]}]}})) as DiaryEntry[];
  const t=tournament([{...stage,entryId:'first',seriesIds:[1],additional:[{entryId:'second',seriesIds:[1]}]}]);
  const rows=competitionHistory([t],entries,null).matches;
  const spar={...rows[0],stage:{...stage,entryId:'second',seriesIds:[1]}};
  assert.deepEqual(selectedShots([...rows,spar],entries).map(s=>s.points),[8,9]);
  assert.deepEqual(selectedShots(rows,entries.slice(1)).map(s=>s.points),[9]);
});
