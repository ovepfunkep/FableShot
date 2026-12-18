import assert from 'node:assert/strict';
import { scorePoint } from '../../../../web/src/target.ts';
import { VERSION } from '../tools/target_profile_v1.mjs';
import { register, evaluateContact } from '../tools/target_profile_register.mjs';
import { project, diskBound } from '../tools/target_profile_geometry.mjs';
import { render, development, heldOut } from './target_eval_scenes.mjs';

const cases = [
  ['practice-full-10-v1', 'full', 517],
  ['wa-outdoor-full-v1', 'full', 800, 1220],
  ['wa-indoor-outer-v1', 'full', 400, 600],
  ['wa-indoor-full-x-v1', 'full', 400],
  ['wa-indoor-inner-v1', 'full', 400, 600],
  ['wa-outdoor-six-v1', 'six', 800, 400],
  ['wa-indoor-five-outer-v1', 'five', 400, 600, 1220],
  ['wa-indoor-five-inner-v1', 'five', 400, 600],
  ['wa-indoor-triple-outer-v1', 'triple', 400, 600],
  ['wa-indoor-triple-x-v1', 'triple', 400],
  ['wa-indoor-triple-inner-v1', 'triple', 400, 600],
];
function request(index, diameterMm = cases[index][2], shaftDiameterMm = 6) {
  return { version: VERSION, frameId: 'fixture', topConfirmed: true,
    spec: { profileId: cases[index][0], diameterMm, shaftDiameterMm } };
}
function contact(reg, p, radiusPx = .4) {
  return evaluateContact(reg, { ...p, radiusPx, frameId: 'fixture', state: 'visible' });
}
function accepted(req, scene) {
  const reg = register(req, scene.raster);
  assert.equal(reg.status, 'registered', JSON.stringify([req, reg.reason]));
  return reg;
}

function evaluate(cameras, split) {
  let registrations = 0, contacts = 0, stable = 0, maxCenterPx = 0, maxRadial = 0, maxSpotError = 0;
  let frames = 0;
  for (const camera of cameras) {
    for (const layout of ['full', 'five', 'six', 'triple']) {
      const scene = render(layout, camera);
      ++frames;
      let geometry;
      for (const [i, [, name, ...diameters]] of cases.entries()) {
        if (name !== layout) continue;
        for (const mm of diameters) {
          const req = request(i, mm, [1,6,9.3,20][registrations % 4]);
          const reg = accepted(req, scene);
          ++registrations;
          assert.equal(reg.spots.length, scene.offsets.length);
          assert.equal(reg.evidence.length, scene.offsets.length * (layout === 'full' ? 4 : 3));
          if (geometry) assert.deepEqual(reg.cropToPaper, geometry);
          geometry = reg.cropToPaper;
          for (const [index, offset] of scene.offsets.entries()) {
            const truth = scene.pixel(0, offset), { center, spot } = reg.spots[index];
            assert.equal(spot, layout === 'triple' ? index : null);
            maxCenterPx = Math.max(maxCenterPx, Math.hypot(center.x-truth.x, center.y-truth.y));
            for (const radius of [0,.064,.115,.16,.315,scene.extent-.05,scene.extent+.055]) {
              const local = { x: .8*radius, y: -.6*radius };
              const px = scene.pixel(local.x, local.y+offset);
              const result = contact(reg, px);
              ++contacts;
              assert.equal(result.spot, spot);
              const expected = scorePoint(local, req.spec);
              const radial = Math.hypot(result.local.x, result.local.y);
              maxRadial = Math.max(maxRadial, Math.abs(radial-radius));
              if (layout === 'triple') {
                maxSpotError = Math.max(maxSpotError,
                  Math.hypot(result.local.x-local.x, result.local.y-local.y));
              }
              const [lo, hi] = result.scoreRange;
              assert.ok(lo <= expected.points && hi >= expected.points);
              if (result.hit) {
                ++stable;
                assert.deepEqual(result.hit, expected);
              } else assert.equal(result.status, 'review');
            }
          }
        }
      }
    }
  }
  console.log({ split, frames, registrations, contacts, stable, maxCenterPx, maxRadial, maxSpotError });
  assert.ok(maxCenterPx < 1.5 && maxRadial < .01 && maxSpotError < .01);
  assert.ok(stable > contacts/2);
}

evaluate([development], 'development');

let negatives = 0;
function rejected(req, scene, reason) {
  const reg = register(req, scene.raster);
  assert.equal(reg.status, 'unregistered', JSON.stringify([negatives, req, reg]));
  assert.equal(reg.cropToPaper, null);
  assert.deepEqual(reg.spots, []);
  if (reason) assert.equal(reg.reason, reason);
  ++negatives;
}
for (const [layout, defect, i] of [
  ['full','blank',2], ['five','damaged',6], ['five','wrong_order',6],
  ['triple','missing',8], ['triple','spacing',8], ['triple','shift',8],
  ['full','no_outer',2], ['full','',6], ['five','',2], ['six','',6],
  ['five','',5], ['triple','',6], ['five','',8], ['one','',2],
]) rejected(request(i), render(layout, development, defect));

const triple = render('triple');
const partialReq = { ...request(6), allowPartial: true };
const partial = render('five', development, 'unknown_edge');
rejected(request(6), partial, 'missing_boundaries');
const reduced = accepted(partialReq, partial);
assert.equal(reduced.evidence.length, 2);
assert.equal(contact(reduced, partial.pixel(0,0)).reason, 'unverified_extent');
rejected(partialReq, render('full'), 'wrong_extent');
rejected({ ...request(5), allowPartial: true }, render('full'), 'wrong_extent');
rejected(partialReq, render('six'));
rejected(partialReq, render('one'));
rejected(request(2), render('full', { ...development, a: 72 }));
rejected({ ...request(8), topConfirmed: false }, triple, 'unknown_top');
rejected(request(8, 800), triple, 'profile_or_diameter');
rejected(request(8, 400, 0), triple, 'shaft_diameter');
rejected({ ...request(8), version: 'future' }, triple, 'contract');
rejected(request(8), { raster: { ...triple.raster, stride: 42 } }, 'raster');
rejected(request(8), { raster: { ...triple.raster, bgr: triple.raster.bgr.subarray(1) } }, 'raster');
const registration = accepted(request(8), triple);
for (const y of [-.6,.6]) {
  const result = contact(registration, triple.pixel(0,y));
  assert.equal(result.reason, 'ambiguous_spot');
  assert.equal(result.spot, null);
  assert.equal(result.scoreRange, null);
}
for (const bad of [{ frameId: 'stale' }, { state: 'crossing' }, { radiusPx: -1 }, { x: NaN }]) {
  assert.throws(() => evaluateContact(registration, { frameId: 'fixture', state: 'visible',
    x: 100, y: 100, radiusPx: 1, ...bad }), RangeError);
}
const ordinary = accepted(request(2), render('full', development, 'erased'));
assert.equal(ordinary.evidence.length, 3);
accepted(request(6), render('five', development, 'scratch'));
const boundary = render('full');
const uncertain = contact(accepted(request(2), boundary), boundary.pixel(.115,0), 2);
assert.deepEqual(uncertain.scoreRange, [9,10]);
assert.equal(uncertain.hit, null);

const perspective = { a: 129, b: -6, c: 4, d: 111, g: .095, h: -.115, dx: 4, dy: 2, seed: 1 };
for (const [layout,pair,radius] of [['one','YR',.2], ['oneRB','RB',.4]]) {
  const scene = render(layout, perspective);
  const known = { pair, radius, calibrationId: 'independent-test', metric: scene.metric, uncertainty: .004 };
  const req = { ...request(6), singleRing: known };
  const reg = accepted(req, scene);
  assert.equal(reg.mode, 'rectified-ring');
  const at = contact(reg, scene.pixel(.12,.16));
  assert.ok(Math.abs(Math.hypot(at.local.x, at.local.y)-.2) < .003);
  assert.equal(at.hit, null);
  assert.equal(at.reason, 'single_ring_only');
  rejected({ ...req, singleRing: { pair,radius } }, scene, 'independent_metric_required');
  rejected({ ...req, singleRing: { ...known, radius: .3 } }, scene, 'unknown_ring');
  rejected({ ...req, singleRing: { ...known, metric: Array(9).fill(0) } }, scene, 'singular');
  rejected({ ...req, singleRing: { ...known, metric: [1,0,0,0,2,0,0,0,1] } }, scene);
  rejected({ ...req, singleRing: { ...known, uncertainty: .06 } }, scene, 'uncertain_geometry');
  rejected({ ...request(8), singleRing: known }, scene, 'single_cannot_map_triple');
  rejected(req, render(layout, perspective, 'damaged'));
  rejected(req, render(layout, perspective, 'blank'));
}
// A circular appearance also cannot certify frontality.
rejected({ ...request(2), singleRing: { pair: 'YR', radius: .2 } },
  render('one', { ...development, a: 150, d: 150, b: 0, c: 0 }), 'independent_metric_required');
const map = [2,.1,1, .2,1.3,-1, .006,-.003,1];
const origin = project(map,13,44);
const bound = diskBound(map,13,44,3);
for (let deg = 0; deg < 360; ++deg) {
  const angle = deg*Math.PI/180;
  const p = project(map,13+3*Math.cos(angle),44+3*Math.sin(angle));
  assert.ok(Math.hypot(p.x-origin.x,p.y-origin.y) <= bound);
}
assert.throws(() => diskBound(map,0,0,200), /projective_pole/);
console.log({ developmentRejections: negatives });

evaluate(heldOut, 'held-out');
const prior = negatives;
for (const camera of heldOut) {
  for (const [layout, defect, i] of [
    ['five','blank',6], ['full','damaged',2], ['five','',5], ['six','',6],
    ['full','',5], ['triple','shift',10], ['triple','missing',9],
  ]) rejected(request(i), render(layout, camera, defect));
}
console.log({ heldOutRejections: negatives-prior });
