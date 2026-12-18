import assert from 'node:assert/strict';
import * as ts from '../../../../web/src/target.ts';
import { profiles, describe, scoreLocal, scorePaper, lineCut } from '../tools/target_profile_v1.mjs';

assert.equal(ts.TARGET_PROFILES.length, 11);
assert.deepEqual(profiles.map(p => p.id), ts.TARGET_PROFILES.map(p => p.id));
let scores = 0, cuts = 0, specs = 0;
for (const ref of ts.TARGET_PROFILES) {
  const p = profiles.find(p => p.id === ref.id);
  assert.deepEqual(p.diameters, ref.diameters);
  assert.deepEqual(p.archive, ref.archiveDiameters ?? []);
  assert.deepEqual(p.zones, ref.zones);
  assert.deepEqual(p.offsets, ts.spotOffsets(ref));
  for (const diameterMm of [0, -1, 1.5, 333, 400, 600, 800, 1220, 10001, 2**53, NaN]) {
    const spec = { profileId: p.id, diameterMm, shaftDiameterMm: 6 };
    if (ts.acceptsDiameter(ref, diameterMm)) assert.doesNotThrow(() => describe(spec));
    else assert.throws(() => describe(spec), RangeError);
  }
  const diameters = p.diameters.length ? [...p.diameters, ...p.archive] : [333, 845];
  for (const diameterMm of diameters) {
    for (const shaftDiameterMm of [1, 4.2, 6, 9.3, 20]) {
      const spec = { profileId: p.id, diameterMm, shaftDiameterMm };
      const model = describe(spec);
      ++specs;
      assert.equal(model.shaftRadius, ts.shaftRadius(spec));
      assert.equal(model.extent, ts.outerRadius(spec));
      assert.equal(model.archived, p.archive.includes(diameterMm));
      for (const zone of ref.zones) {
        for (const base of [zone.outerRadius, zone.outerRadius + ts.shaftRadius(spec)]) {
          for (const delta of [-2e-9, 0, .5e-9, 1e-9, 1.5e-9]) {
            const r = base + delta;
            for (const point of [{ x: r, y: 0 }, { x: -.6*r, y: .8*r }]) {
              const expected = ts.scorePoint(point, spec);
              assert.deepEqual(scoreLocal(point, spec), expected);
              ++scores;
              for (const code of new Set([expected.code, zone.code, 'M', 'X', '10'])) {
                const shot = { point, code };
                for (const s of [spec, { profileId: p.id, diameterMm }]) {
                  assert.equal(lineCut(shot, s), ts.lineCutScore(shot, s));
                  ++cuts;
                }
              }
            }
          }
        }
      }
      for (const y of [-1.25, -.600001, -.6, 0, .6, .600001, 1.25]) {
        const paper = { x: -.02, y };
        const { point, spot } = ts.targetInput(paper, ref);
        const result = scorePaper(paper, spec, 0);
        assert.equal(result.spot, spot ?? null);
        assert.deepEqual(result.local, point);
        assert.deepEqual(result.hit, ts.scorePoint(point, spec));
      }
    }
  }
}

const spec = ts.DEFAULT_TARGET;
for (const shaftDiameterMm of [0, .99, 20.01, Infinity, NaN, undefined]) {
  const bad = { ...spec, shaftDiameterMm };
  assert.throws(() => describe(bad), RangeError);
  assert.throws(() => ts.shaftRadius(bad), RangeError);
}
assert.throws(() => describe({ ...spec, profileId: 'unknown' }), RangeError);
assert.throws(() => scoreLocal({ x: NaN, y: 0 }, spec), RangeError);
assert.throws(() => scoreLocal({ x: '0', y: 0 }, spec), RangeError);
assert.throws(() => scorePaper({ x: 0, y: 0 }, spec, -1), RangeError);
assert.equal(lineCut({ code: '10', point: null }, spec), null);
const xSpec = { ...spec, profileId: 'wa-indoor-full-x-v1' };
const x = scorePaper({ x: .065, y: 0 }, xSpec, .002);
assert.deepEqual(x.scoreRange, [10,10]);
assert.deepEqual(x.codeRange, ['10','X']);
assert.equal(x.hit, null);
assert.equal(scoreLocal({ x: .08, y: 0 }, { ...spec, profileId: 'wa-indoor-inner-v1' }).code, '9');
assert.deepEqual(scorePaper({ x: .515, y: 0 },
  { ...spec, profileId: 'wa-indoor-five-inner-v1' }, .004).scoreRange, [0,6]);
assert.deepEqual(scorePaper({ x: 0, y: 0 }, spec, .002).scoreRange, [10,10]);
assert.equal(scorePaper({ x: .12, y: 0 }, spec, .001).hit.points, 9);
assert.equal(scorePaper({ x: .12, y: 0 }, { ...spec, shaftDiameterMm: 10 }, .001).hit.points, 10);
console.log({ specs, scores, cuts, profiles: profiles.length });
