// Run after Replay.java on the private, frozen single-photo corpus.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isVisionResult } from '../../../web/src/vision/contracts.ts';
import { paperToPreview } from '../../../web/src/vision/geometry.ts';
import { createDraft, draftMarks, needsReview, reviewShot } from '../../../web/src/vision/review.ts';
import { DEFAULT_TARGET } from '../../../web/src/target.ts';
import { observationCopy } from '../../../web/src/vision/diagnostics.ts';

const mode = process.argv.includes('--shafts') ? 'shafts' : 'rings';
const corpus = mode === 'shafts' ? 'score06-shafts' : 'score06-android46';
const read = name => JSON.parse(readFileSync(new URL(`../../.cam05-local/${corpus}/${name}.json`, import.meta.url), 'utf8'));
const rows = read('baseline').rows;
let count = 0, pending = 0, maxError = 0;
for (const [index, row] of rows.entries()) {
  const n = row.ordinal;
  const result = read(n + '-bridge');
  const native = read(n + '-jni');
  const expected = read(n);
  const spec = { ...DEFAULT_TARGET, ...row.target };
  assert.ok(isVisionResult(result, result.sessionId), 'invalid bridge reply ' + n);
  const observation = result.observations[0];
  const paper = observation.score06;
  assert.equal(paper.requestId, String(9007199254740993n + BigInt(index)));
  assert.deepEqual(observationCopy(observation).score06, paper);
  for (const key of ['details', 'pendingDetails', 'registration', 'balanced', 'damageAdjusted', 'status'])
    assert.deepEqual(paper[key], native[key]);
  const marks = draftMarks(createDraft(result, spec));
  assert.equal(marks.length, row[mode].proposals.length);
  assert.equal(paper.pending.length, row[mode].pending);
  pending += paper.pending.length;
  count += marks.length;
  for (const key of ['proposals', 'pending']) {
    const rect = { x: 0, y: 0, width: row.width, height: row.height };
    for (const [i, point] of paper[key].entries()) {
      const px = paperToPreview(observation.image, rect, point);
      const [x, y] = expected[key][i].pt;
      assert.ok(px);
      const error = Math.hypot(px.x - x - .5, px.y - y - .5);
      assert.ok(error < 1e-5, `${n} ${key} ${i} preview error ${error}`);
      maxError = Math.max(maxError, error);
    }
  }
  for (const [i, mark] of marks.entries()) {
    const lab = row[mode].proposals[i];
    assert.deepEqual(mark.scoreRange, lab.range, `${n} proposal ${i}`);
    assert.equal(mark.additional, undefined);
    assert.equal(!!mark.positionUncertain, !!lab.positionUncertain);
    assert.equal(needsReview(mark, spec), !!lab.positionUncertain || lab.range[0] !== lab.range[1] || !lab.score);
    assert.equal(reviewShot({ ...mark, state: 'confirmed' }, spec)?.points, lab.score);
  }
}
console.log({ frames: rows.length, count, pending, maxError });
