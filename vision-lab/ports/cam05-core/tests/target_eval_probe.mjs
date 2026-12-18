import assert from 'node:assert/strict';
import { VERSION } from '../tools/target_profile_v1.mjs';
import { PROBE_VERSION, compareProbe, originalToPaper } from '../tools/target_eval_probe.mjs';
import { register } from '../tools/target_profile_register.mjs';
import { project } from '../tools/target_profile_geometry.mjs';
import { render } from './target_eval_scenes.mjs';
import { createHash } from 'node:crypto';

const { raster } = render('full');
const { width, height, bgr } = raster;
const spec = { profileId: 'wa-indoor-outer-v1', diameterMm: 400, shaftDiameterMm: 6 };
const key = { frameId: 'capture-42', sessionId: 'evaluation', requestId: '42',
  bgrSha256: createHash('sha256').update(bgr).digest('hex') };
const reg = register({ version: VERSION, frameId: key.frameId, spec }, raster);
assert.equal(reg.status, 'registered');

const H = reg.cropToPaper.slice();
for (const i of [2,5,8]) H[i] += (H[i-1]+H[i-2])/2;
const probe = { ...key, spec, width, height, version: PROBE_VERSION, status: 'registered',
  H, space: 'crop-centers' };
const result = compareProbe(reg, key, probe);
assert.equal(result.scoringEligible, false);
assert.equal(result.samples, 96);
assert.ok(result.maxRadialDelta < 1e-12);
assert.ok(compareProbe(reg, key, { ...probe, space: 'crop-edges' }).maxRadialDelta > .003);
assert.equal(compareProbe(reg, key, { ...probe, status: 'unregistered', H: null }).maxRadialDelta, null);
for (const change of [{ frameId: 'other' }, { requestId: 42 }, { sessionId: 'other' },
  { bgrSha256: 'a'.repeat(64) }, { spec: { ...spec, shaftDiameterMm: 7 } }, { space: 'work' },
  { version: 'future' }, { H: Array(9).fill(0) }, { width: width+1 }]) {
  assert.throws(() => compareProbe(reg, key, { ...probe, ...change }), RangeError);
}
// PORT.md 640 x 480 sensor example with crop (20,30) and 90 degree rotation.
for (const [A,x,y] of [
  [[1,0,-20, 0,1,-30, 0,0,1],20.5,30.5],
  [[0,-1,460, 1,0,-30, 0,0,1],30.5,459.5],
  [[-1,0,620, 0,-1,450, 0,0,1],619.5,449.5],
  [[0,1,-20, -1,0,610, 0,0,1],609.5,20.5],
]) {
  const p = project(originalToPaper(reg, A),x,y);
  const q = project(H,0,0);
  assert.ok(Math.hypot(p.x-q.x,p.y-q.y) < 1e-12);
}
console.log(result);
