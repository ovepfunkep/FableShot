import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reviewFlow } from '../src/vision/review-flow.ts';
import type { DraftMark } from '../src/vision/review.ts';

const marks: DraftMark[] = ['a','b','c'].map(id => ({
  id, point: { x: .15, y: 0 }, frame: null, region: null, miss: false, state: 'confirmed', uncertaintyRadius: null,
}));
const context = { paper: true, numberedCount: 2, split: false, splitReady: false, countAgreed: true,
  unidentified: new Set<string>(), current: new Set(['a','b']) };

test('only agreed, reconciled camera results advance to numbering', () => {
  assert.equal(reviewFlow([], context).step, 'manual');
  assert.equal(reviewFlow(marks, {...context, paper:false}).step, 'manual');
  assert.equal(reviewFlow([{...marks[0],state:'provisional'}],context).step,'review');
  assert.equal(reviewFlow(marks, {...context,countAgreed:false}).step,'count');
  assert.equal(reviewFlow(marks, {...context,split:true}).step,'round');
  assert.equal(reviewFlow(marks, {...context,numberedCount:0}).step,'ready');
});

test('numbers follow IDs after sorting, correction, skipping and repartition', () => {
  const numbered = marks.map((mark,i) => ({...mark,number:i+1}));
  const reordered = [numbered[1],numbered[0],marks[2]];
  assert.equal(reviewFlow(reordered,context).mark?.id,'c');
  assert.equal(reviewFlow(reordered,{...context,unidentified:new Set(['c'])}).step,'ready');
  const duplicate = [...reordered.slice(0,2),{...marks[2],number:1}];
  assert.equal(reviewFlow(duplicate,context).mark?.id,'c');
  assert.equal(reviewFlow(duplicate,{...context,split:true,splitReady:true}).step,'ready');
  assert.equal(reviewFlow([{...numbered[0],number:2},numbered[1]],context).mark?.id,'b');
});
