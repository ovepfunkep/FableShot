// Run after Replay.java on the private, frozen single-photo corpus.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isVisionResult } from '../../../web/src/vision/contracts.ts';
import { paperToPreview, previewToPaper } from '../../../web/src/vision/geometry.ts';
import { createDraft, draftMarks, needsReview, reviewShot } from '../../../web/src/vision/review.ts';
import { DEFAULT_TARGET, getTargetProfile, scorePoint, spotPoint } from '../../../web/src/target.ts';
import { observationCopy } from '../../../web/src/vision/diagnostics.ts';

const mode = process.argv.includes('--shafts') ? 'shafts' : 'rings';
const profiles = process.argv.includes('--profiles');
const corpus = profiles ? 'score06-profiles' : mode === 'shafts' ? 'score06-shafts' : 'score06-android46';
const read = name => JSON.parse(readFileSync(new URL(`../../.cam05-local/${corpus}/${name}.json`, import.meta.url), 'utf8'));
const rows = read('baseline').rows;
if (profiles) {
  assert.equal(new Set(rows.filter(r => r.codes.length).map(r => r.target.profileId)).size, 11);
  assert.ok(rows.some(r => r.status === 'registration_failed') && rows.some(r => r.status === 'check_manually'));
}
let count = 0, pending = 0, maxError = 0;
for (const [index, row] of rows.entries()) {
  const n = row.ordinal;
  const result = read(n + '-bridge');
  const native = read(n + '-jni');
  const expected = profiles ? null : read(n);
  const spec = { ...DEFAULT_TARGET, ...row.target };
  assert.ok(isVisionResult(result, result.sessionId), 'invalid bridge reply ' + n);
  const observation = result.observations[0];
  const paper = observation.score06;
  assert.equal(paper.requestId, String(9007199254740993n + BigInt(index)));
  assert.deepEqual(observationCopy(observation).score06, paper);
  for (const key of ['details', 'pendingDetails', 'registration', 'balanced', 'damageAdjusted', 'status'])
    assert.deepEqual(paper[key], native[key]);
  const marks = draftMarks(createDraft(result, spec));
  if (profiles) {
    assert.equal(paper.status, row.status ?? 'ok', spec.profileId + ' case ' + n);
    assert.equal(paper.pending.length, 0);
    const rect = { x: 0, y: 0, width: row.width, height: row.height };
    assert.deepEqual(marks.map(mark => reviewShot({ ...mark, state: 'confirmed' }, spec)?.code),
      row.codes, spec.profileId);
    for (const [i, mark] of marks.entries()) {
      const shot = reviewShot({ ...mark, state: 'confirmed' }, spec);
      assert.equal(shot.spot, row.vertical ? i : undefined);
      assert.equal(shot.points, native.details[i].score);
      assert.deepEqual(mark.scoreRange, native.details[i].range);
      const px = paperToPreview(observation.image, rect, mark.point);
      const [x, y] = row.contacts[i];
      const error = Math.hypot(px.x - x - .5, px.y - y - .5);
      assert.ok(error < 10, `${spec.profileId} spot ${i} error ${error}px`);
      maxError = Math.max(maxError, error);
      const back = previewToPaper(observation.image, rect, px);
      assert.ok(Math.hypot(back.x-mark.point.x, back.y-mark.point.y) < 1e-8);
    }
    count += marks.length;
    pending += paper.pending.length;
    continue;
  }
  assert.equal(marks.length, row[mode].proposals.length);
  assert.equal(paper.pending.length, row[mode].pending);
  pending += paper.pending.length;
  count += marks.length;
  for (const key of ['proposals', 'pending']) {
    const rect = { x: 0, y: 0, width: row.width, height: row.height };
    for (const [i, point] of paper[key].entries()) {
      const detail = (key === 'proposals' ? paper.details : paper.pendingDetails)[i];
      const px = paperToPreview(observation.image, rect, spotPoint(point, detail.spot));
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
    const detail = paper.details[i];
    const radius = Math.hypot(...native.proposals[i]) - (detail.ringOffsetMm ?? 0);
    const boundary = getTargetProfile(spec.profileId).zones.find(zone => zone.code === 'X');
    const xRadius = boundary && (boundary.outerRadius + spec.shaftDiameterMm / spec.diameterMm) * 200;
    const checkX = !!xRadius && radius - detail.uncertaintyMm <= xRadius && radius + detail.uncertaintyMm > xRadius;
    assert.equal(!!mark.checkX, checkX);
    if (lab.score === 10) assert.equal(reviewShot({ ...mark, state: 'confirmed' }, spec)?.code,
      scorePoint({ x: Math.max(0, radius) / 200, y: 0 }, spec).code);
    assert.equal(needsReview(mark, spec), checkX || !!lab.positionUncertain || lab.range[0] !== lab.range[1] || !lab.score);
    assert.equal(reviewShot({ ...mark, state: 'confirmed' }, spec)?.points, lab.score);
  }
}
console.log({ frames: rows.length, count, pending, maxError });
