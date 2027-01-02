import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateDuel, duelMarks, duelTimeline, earlyFinish, endValue, keepDuelRevision, validDuel, type DiaryDuel, type Outcome } from '../src/duel.ts';
import { scoreDuel, type DuelCard } from '../src/arena-scoring.ts';

const sets = (...values: Outcome[]): DiaryDuel => ({
  version: 1, format: 'sets', ends: values.map(outcome => ({ outcome })), attempts: [],
});

test('duel report distinguishes totals, incomplete marks, misses and individual shoot-off arrows',()=>{
  assert.deepEqual(duelMarks('9',3),[]);
  assert.deepEqual(duelMarks('10',1),[{code:'10',points:10}]);
  assert.deepEqual(duelMarks('х;9,М',3),[{code:'Х',points:10},{code:'9',points:9},{code:'М',points:0}]);
  assert.deepEqual(duelMarks('9 8',3),[{code:'9',points:9},{code:'8',points:8}]);
  assert.equal(duelMarks('11 8 9',3),null);
});

test('all five-set sequences agree with the existing Arena scorer up to the deciding set', () => {
  const conditions = { distanceMeters: 18, targetProfileId: 'wa-indoor-outer-v1', targetDiameterMm: 400 };
  const outcomes = ['win', 'draw', 'loss'] as const;
  for (let code = 0; code < 3 ** 5; code++) {
    const ends: DuelCard['ends'][number][] = [];
    const diary = sets();
    for (let i = 0; i < 5; i++) {
      const digit = Math.floor(code / 3 ** i) % 3;
      ends.push([[9,9,9], [9,9,([8,9,10] as const)[digit]]]);
      diary.ends.push({ outcome: outcomes[digit] });
      const existing = scoreDuel('recurve', conditions, { ends });
      const current = calculateDuel(diary);
      assert.deepEqual(current.score, existing.setPoints);
      if (existing.winner !== null) {
        assert.equal(current.winner, existing.winner === 0 ? 'win' : 'loss');
        assert.equal(calculateDuel(diary, [], current.score.join(':')).state, 'complete');
        break;
      }
      assert.equal(current.state, i === 4 ? 'tie' : 'partial');
    }
  }
});

test('known sets survive a gap and a later correction', () => {
  const d = sets();
  d.ends = [{ them: '24' }, {}, { outcome: 'draw' }];
  const tally = () => calculateDuel(d, [25,26]);
  assert.deepEqual(tally().score, [3,1]);
  assert.equal(tally().state, 'partial');
  d.ends[1].them = '10 9 8';
  assert.deepEqual(tally().score, [3,3]);
  d.ends[1].them = 'X 9 7';
  assert.deepEqual(tally().score, [4,2]);
  d.ends[1].outcome = 'loss';
  assert.equal(tally().state, 'conflict');
});

test('sum, missing, miss, partial and invalid marks stay distinct', () => {
  assert.equal(endValue('',3), null);
  assert.equal(endValue('0',3), 0);
  assert.equal(endValue('M M M',3), 0);
  assert.equal(endValue('X 9',3), null);
  assert.equal(endValue('Х 9 М',3), 19);
  for (const bad of ['31','-2','X 11 8','1 2 3 4']) assert.ok(Number.isNaN(endValue(bad,3)));
});

test('stopping and impossible scores do not discard later entries', () => {
  const d = sets('win','win','win');
  assert.equal(calculateDuel(d).winner, 'win');
  assert.equal(calculateDuel(d, [], '6:4').state, 'conflict');
  assert.equal(calculateDuel(sets(), [], '99:0').state, 'conflict');
  assert.equal(calculateDuel(sets(), [], '6:4').state, 'empty');
  d.ends.push({ outcome: 'loss' });
  assert.equal(calculateDuel(d).state, 'conflict');
  assert.equal(d.ends.length, 4);
});

test('4:4, repeated shoot-offs, judge decision and contradictory protocol', () => {
  const d = sets('win','loss','win','loss');
  d.ends.push({ us: '25', them: '24' });
  assert.deepEqual(calculateDuel(d).score, [6,4]);
  d.ends[4].us = '24';
  d.attempts = [{ us: 'M', them: 'M' }, { us: '9', them: '9' }];
  assert.equal(calculateDuel(d).state, 'tie');
  d.attempts[1].decision = 'win';
  assert.equal(calculateDuel(d).state, 'conflict');
  d.attempts[1].reason = 'Ближе к центру';
  assert.deepEqual(calculateDuel(d).score, [6,5]);
  assert.equal(calculateDuel(d, [], '5:6').state, 'conflict');
});

test('team scores use the whole side, never a single diary series', () => {
  const d = sets('win','win','draw');
  d.format = 'teamSets';
  assert.deepEqual(calculateDuel(d,[1,2,3]).score, [5,1]);
  d.format = 'pairTotal';
  d.ends = Array.from({length: 4}, () => ({ us:'40', them:'40' }));
  d.attempts = [{ us:'10 8', them:'10 9' }];
  const result = calculateDuel(d);
  assert.deepEqual(result.score, [160,160]);
  assert.equal(result.winner, 'loss');
  d.ends[0].them = '';
  assert.equal(calculateDuel(d).winner, null);
});

test('reject unsupported snapshots without rejecting incomplete input', () => {
  const d = sets('draw');
  assert.equal(validDuel(d), true);
  for (const patch of [{version:2}, {format:'toString'}, {ends:[null]}, {attempts:[{ourMm:-1}]}, {ends:[{them:12}]}])
    assert.equal(validDuel({...d,...patch}), false);
});

test('editing the deciding set requires acknowledgement, preserves the old match and all five ends',()=>{
  const before=sets('loss','win','loss','win','win');
  const corrected=sets('win','win','loss','win','win');
  const own=[26,27,25,26,27];
  assert.equal(calculateDuel(corrected,own).state,'conflict');
  const proposal=earlyFinish(corrected,own)!;
  assert.equal(proposal.revised.stopAfter,4);
  const saved=keepDuelRevision(proposal.revised,before,own,'');
  assert.equal(validDuel(JSON.parse(JSON.stringify(saved))),true);
  assert.deepEqual(calculateDuel(saved,own).score,[6,2]);
  assert.equal(calculateDuel(saved,own).winner,'win');
  assert.equal(saved.ends.length,5);
  assert.equal(saved.revisions![0].own[4],27);
  assert.equal(saved.revisions![0].ends[0].outcome,'loss');
  assert.equal(duelTimeline(saved,own).length,4);
  // A later correction can reopen an excluded set without copying an arrow.
  saved.ends[0]={outcome:'loss'};
  assert.deepEqual(calculateDuel(saved,own).score,[6,4]);
  saved.ends[0]={outcome:'win'};saved.ends[2]={outcome:'win'};
  assert.equal(calculateDuel(saved,own).state,'conflict');
  assert.deepEqual(earlyFinish(saved,own)!.result.score,[6,0]);
  assert.equal(earlyFinish(saved,own,'6:4'),null);
  assert.equal(validDuel({...saved,revisions:[{...saved.revisions![0],own:['bad']}]}),false);
  assert.equal(validDuel({...saved,stopAfter:5}),false);
});

test('set and aggregate timelines distinguish missing values from zero and keep later known results',()=>{
  const d=sets();
  d.ends=[{them:'0'},{},{them:'24'},{},{}];
  assert.deepEqual(duelTimeline(d,[21,24,24,null]).map(r=>[r.score,r.gap]),[[[2,0],false],[[2,0],true],[[3,1],true]]);
  assert.equal(earlyFinish(d,[21,24,24,null]),null);
  d.format='total';
  assert.deepEqual(duelTimeline(d,[21,24,24]).map(r=>[r.score,r.gap]),[[[21,0],false],[[45,0],true],[[69,24],true]]);
  assert.equal(earlyFinish(d,[]),null);
  assert.deepEqual(duelTimeline({...sets('win','win','draw','loss'),format:'pairSets'},[]).at(-1)?.score,[5,1]);
});
