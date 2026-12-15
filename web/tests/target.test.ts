import assert from 'node:assert/strict';
import test from 'node:test';
import { acceptsDiameter, DEFAULT_TARGET, getTargetProfile, isOnFace, lineCutScore, outerRadius, scorePoint,
  markTargetPoint, shaftRadius, scoringRing, spotOffsets, spotPoint, summarize, targetInput, TARGET_PROFILES } from '../src/target.ts';

test('scoring ring uses the credited code, exact annulus, small ten and X', () => {
  const ordinary = getTargetProfile(DEFAULT_TARGET.profileId)!;
  const hit = scorePoint({ x: .306, y: 0 });
  assert.equal(hit.code, '8');
  const ring = scoringRing(ordinary, hit.code)!;
  assert.equal(ring.inner, .2);
  assert.ok(Math.abs(ring.outer - .3) < 1e-9);
  assert.equal(ring.points, 8);
  assert.deepEqual(scoringRing(ordinary, '10'), { inner: 0, outer: .1, points: 10 });
  assert.equal(scoringRing(ordinary, 'M'), null);
  const x = getTargetProfile('wa-indoor-triple-x-v1')!;
  assert.deepEqual(scoringRing(x,'X'), {inner:0,outer:.05,points:10});
  assert.deepEqual(scoringRing(x,'10'), {inner:.05,outer:.1,points:10});
  const small = getTargetProfile('wa-indoor-inner-v1')!;
  assert.deepEqual(scoringRing(small,'10'), {inner:0,outer:.05,points:10});
});

test('ordinary Indoor centre is a ten, not X', () => {
  assert.deepEqual(scorePoint({ x: 0, y: 0 }), { points: 10, code: '10' });
});

test('a 6 mm shaft on a 40 cm face gets the higher value when touching a line', () => {
  const cases = [
    { x: 0.115, points: 10 },
    { x: 0.116, points: 9 },
    { x: 0.515, points: 6 },
    { x: 0.516, points: 5 },
    { x: 1.015, points: 1 },
    { x: 1.016, points: 0 },
  ];
  for (const { x, points } of cases) {
    assert.deepEqual(scorePoint({ x, y: 0 }), { points, code: points ? String(points) : 'M' });
  }
  assert.equal(scorePoint({ x: 0.069, y: -0.092 }).points, 10);
  assert.equal(scorePoint({ x: 0.115, y: 0 }, DEFAULT_TARGET, false).code, '9');
});

test('placement includes the shaft touching the outside of the face', () => {
  assert.equal(isOnFace({ x: 0, y: -1.015 }), true);
  assert.equal(isOnFace({ x: 0, y: -1.016 }), false);
  assert.equal(isOnFace({ x: NaN, y: 0 }), false);
  assert.throws(() => scorePoint({ x: NaN, y: 0 }), RangeError);
});

test('a line cut requires coordinates and a credited zone beyond the centre', () => {
  const hit = { point: { x: .11, y: 0 }, code: '10' };
  assert.equal(lineCutScore(hit, DEFAULT_TARGET), 10);
  assert.equal(lineCutScore(hit, { ...DEFAULT_TARGET, shaftDiameterMm: 3 }), null);
  assert.equal(lineCutScore({ ...hit, point: { x: .09, y: 0 } }, DEFAULT_TARGET), null);
  assert.equal(lineCutScore({ ...hit, point: null }, DEFAULT_TARGET), null);
  assert.equal(lineCutScore({ ...hit, code: '9' }, DEFAULT_TARGET), null);
  const roomTarget = { profileId: DEFAULT_TARGET.profileId, diameterMm: 400 };
  assert.equal(lineCutScore(hit, roomTarget), 10);
  assert.equal(lineCutScore({ ...hit, point: { x: .17, y: 0 } }, roomTarget), null);
});

test('target profiles keep their IDs, allowed diameters and nominal radii', () => {
  const cases = [
    ['practice-full-10-v1', [], 450, 1, '10'],
    ['wa-outdoor-full-v1', [800, 1220], 1220, 1, 'X'],
    ['wa-indoor-outer-v1', [400, 600], 400, 1, '10'],
    ['wa-indoor-full-x-v1', [400], 400, 1, 'X'],
    ['wa-indoor-inner-v1', [400, 600], 600, 1, '10'],
    ['wa-outdoor-six-v1', [800], 800, .6, 'X'],
    ['wa-indoor-five-outer-v1', [400, 600], 400, .5, '10'],
    ['wa-indoor-five-inner-v1', [400, 600], 600, .5, '10'],
    ['wa-indoor-triple-outer-v1', [400, 600], 400, .5, '10'],
    ['wa-indoor-triple-x-v1', [400], 400, .5, 'X'],
    ['wa-indoor-triple-inner-v1', [400, 600], 600, .5, '10'],
  ] as const;
  assert.deepEqual(TARGET_PROFILES.map(profile => profile.id), cases.map(([id]) => id));
  for (const [profileId, diameters, diameterMm, radius, centerCode] of cases) {
    const profile = getTargetProfile(profileId)!;
    const spec = { ...DEFAULT_TARGET, profileId, diameterMm };
    assert.deepEqual(profile.diameters, diameters);
    assert.equal(acceptsDiameter(profile, diameterMm), true);
    assert.equal(outerRadius(spec), radius);
    assert.deepEqual(scorePoint({ x: 0, y: 0 }, spec), { code: centerCode, points: 10 });
  }
  assert.equal(getTargetProfile('missing'), undefined);
});

test('three-spot centres score independently and the paper between them is not an input', () => {
  const spec = { ...DEFAULT_TARGET, profileId: 'wa-indoor-triple-outer-v1' };
  const profile = getTargetProfile(spec.profileId)!;
  assert.deepEqual(spotOffsets(profile).map(y => {
    const aim = targetInput({ x: 0, y }, profile);
    assert.deepEqual(spotPoint(aim.point, aim.spot), { x: 0, y });
    return [aim.spot, markTargetPoint(aim.point, spec)?.points];
  }), [[0, 10], [1, 10], [2, 10]]);
  assert.equal(markTargetPoint(targetInput({ x: .08, y: -.6 }, profile).point, spec), null);
});

test('reduced targets score their last ring and reject the rest of the nominal face', () => {
  const reduced = { ...DEFAULT_TARGET, profileId: 'wa-outdoor-six-v1', diameterMm: 800 };
  const reducedEdge = outerRadius(reduced) + shaftRadius(reduced);
  assert.equal(isOnFace({ x: reducedEdge, y: 0 }, reduced), true);
  assert.deepEqual(scorePoint({ x: reducedEdge, y: 0 }, reduced), { code: '5', points: 5 });
  assert.equal(isOnFace({ x: .608, y: 0 }, reduced), false);
  assert.deepEqual(scorePoint({ x: .608, y: 0 }, reduced), { code: 'M', points: 0 });

  const indoor = { ...DEFAULT_TARGET, profileId: 'wa-indoor-five-outer-v1' };
  assert.equal(isOnFace({ x: 0, y: -.515 }, indoor), true);
  assert.deepEqual(scorePoint({ x: 0, y: -.515 }, indoor), { code: '6', points: 6 });
  assert.equal(isOnFace({ x: 0, y: -.516 }, indoor), false);
});

test('outdoor X and the small Indoor ten follow the shaft boundary independently', () => {
  const outdoor = { ...DEFAULT_TARGET, profileId: 'wa-outdoor-full-v1', diameterMm: 800 };
  assert.deepEqual(scorePoint({ x: .0575, y: 0 }, outdoor), { code: 'X', points: 10 });
  assert.deepEqual(scorePoint({ x: .058, y: 0 }, outdoor), { code: '10', points: 10 });

  for (const profileId of ['wa-indoor-inner-v1', 'wa-indoor-five-inner-v1']) {
    const spec = { ...DEFAULT_TARGET, profileId };
    assert.deepEqual(scorePoint({ x: .065, y: 0 }, spec), { code: '10', points: 10 });
    assert.deepEqual(scorePoint({ x: .066, y: 0 }, spec), { code: '9', points: 9 });
  }
});

test('the nominal face diameter and shaft diameter both affect line calls', () => {
  const largerFace = { ...DEFAULT_TARGET, diameterMm: 600 };
  const widerArrow = { ...largerFace, shaftDiameterMm: 12 };
  const point = { x: .112, y: 0 };
  assert.equal(shaftRadius(largerFace), .01);
  assert.equal(shaftRadius(widerArrow), .02);
  assert.equal(scorePoint(point, DEFAULT_TARGET).points, 10);
  assert.equal(scorePoint(point, largerFace).points, 9);
  assert.equal(scorePoint(point, widerArrow).points, 10);
});

test('invalid diameters and unknown profiles are rejected', () => {
  const indoor = getTargetProfile(DEFAULT_TARGET.profileId)!;
  const practice = getTargetProfile('practice-full-10-v1')!;
  assert.equal(acceptsDiameter(indoor, 800), false);
  assert.equal(acceptsDiameter(practice, 400.5), false);
  assert.equal(acceptsDiameter(practice, 0), false);
  assert.throws(() => scorePoint({ x: 0, y: 0 }, { ...DEFAULT_TARGET, diameterMm: 800 }), RangeError);
  assert.throws(() => scorePoint({ x: 0, y: 0 }, { ...DEFAULT_TARGET, profileId: 'missing' }), RangeError);
  assert.throws(() => shaftRadius({ ...DEFAULT_TARGET, shaftDiameterMm: .99 }), RangeError);
  assert.throws(() => shaftRadius({ ...DEFAULT_TARGET, shaftDiameterMm: 20.01 }), RangeError);
});

test('the maximum follows entered shots, with misses and recorded X included', () => {
  assert.deepEqual(summarize([]), { points: 0, maximum: 0, average: null });
  assert.deepEqual(summarize([
    { point: { x: 0.12, y: 0 }, points: 9, code: '9' },
    { point: null, points: 0, code: 'M' },
  ]), { points: 9, maximum: 20, average: 4.5 });
  assert.deepEqual(summarize([
    { point: { x: 0, y: 0 }, points: 10, code: 'X' },
    { point: null, points: 0, code: 'M' },
  ]), { points: 10, maximum: 20, average: 5 });
});
