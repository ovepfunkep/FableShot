import assert from 'node:assert/strict';
import test from 'node:test';
import { HIT_MAP_GRID_SIZE, boundedMapMarkers, centeredGroup, hitDensity, hitGeometry, hitMapLimit, knownHitPoints, knownMissPoints, maximumSpread } from '../src/hit-map.ts';
import { DEFAULT_TARGET, scorePoint } from '../src/target.ts';
import type { Point, Shot } from '../src/target.ts';

test('aggregate marker sampling is bounded, deterministic and leaves all points intact', () => {
  const points = Array.from({ length: 21_600 }, (_, i) => ({ x: i / 21_600, y: 0 }));
  const sampled = boundedMapMarkers(points, 1200);
  assert.equal(sampled.length, 1200);
  assert.deepEqual(sampled, boundedMapMarkers(points, 1200));
  assert.ok(sampled[0].x < .001 && sampled.at(-1)!.x > .999);
  assert.equal(points.length, 21_600);
  assert.equal(boundedMapMarkers(points.slice(0, 3), 1200).length, 3);
});

test('maximum spread uses the furthest scored pair and handles a large repeated group', () => {
  const hits = [{ x: 0, y: 0 }, { x: .3, y: 0 }, { x: 0, y: .4 }]
    .map(point => ({ code: '8', points: 8, point }));
  assert.equal(maximumSpread(hits.slice(0, 1), 400), null);
  assert.equal(maximumSpread([hits[0], hits[0]], 400), 0);
  assert.equal(maximumSpread([...hits, { code: 'M', points: 0, point: { x: 1, y: 1 } }], 400), 100);
  assert.equal(maximumSpread(Array.from({ length: 100 }, () => hits).flat(), 400), 100);
});

test('geometry uses the shot centres, the physical radius and RMS around the centroid', () => {
  const shots: Shot[] = [
    { points: 9, code: '9', point: { x: 0, y: .3 } },
    { points: 9, code: '9', point: { x: .25, y: .3 } },
    { points: 8, code: '8', point: { x: .5, y: .3 } },
  ];
  const result = hitGeometry(shots, 400)!;
  assert.equal(result.known, 3);
  assert.ok(Math.abs(result.rmsMm! - 50 * Math.sqrt(2 / 3)) < 1e-9);
  assert.ok(Math.abs(result.shiftMm - Math.hypot(50, 60)) < 1e-9);
  assert.equal(hitGeometry(shots, 800)?.shiftMm, 2 * result.shiftMm);
});

test('only consistent scored hits contribute to geometry; known misses are separate', () => {
  const invalid: Shot[] = [
    { points: 10, code: '10', point: null },
    { points: 0, code: 'M', point: null },
    { points: 7, code: '7', point: { x: 0, y: Number.NaN } },
    { points: 0, code: 'M', point: { x: 0, y: 1.25 } },
    { points: 10, code: '10', point: { x: 0, y: 0 }, missPoint: { x: 1.25, y: 0 } },
  ];
  const miss: Shot = { points: 0, code: 'M', point: null, missPoint: { x: 0, y: 1.25 } };
  const hits = [.1, .2, .3].map(x => marked({ x, y: 0 }));
  const shots = [...invalid, miss, ...hits];
  assert.deepEqual(knownHitPoints(shots), hits.map(shot => shot.point));
  assert.deepEqual(knownMissPoints(shots), [miss.missPoint]);
  assert.deepEqual(hitGeometry(shots, 400), hitGeometry(hits, 400));
  assert.equal(maximumSpread(shots, 400), maximumSpread(hits, 400));
  assert.equal(hitGeometry([...invalid, miss], 400), null);
  assert.equal(hitGeometry(shots, 0), null);
});

test('RMS requires three coordinates and preserves a measured zero', () => {
  const shot = { points: 9, code: '9', point: { x: .25, y: 0 } };
  assert.equal(hitGeometry([shot, shot], 400)?.rmsMm, null);
  assert.equal(hitGeometry([shot, shot, shot], 400)?.rmsMm, 0);
});

test('density bins confirmed positions into 24 cells per axis and records the actual peak', () => {
  const points = [{ x: 0, y: 0 }, { x: .01, y: .01 }, { x: .01, y: -.01 }, { x: -.01, y: .01 }];
  const limit = hitMapLimit(points);
  assert.equal(limit, 1.15);
  assert.equal(HIT_MAP_GRID_SIZE, 24);
  assert.deepEqual(hitDensity(points, limit), {
    cells: [{ column: 12, row: 12, count: 2 }, { column: 12, row: 11, count: 1 }, { column: 11, row: 12, count: 1 }],
    peak: 2,
  });
  assert.deepEqual(hitDensity([], limit), { cells: [], peak: 0 });
  const away = { x: -2, y: 2.5 };
  const expandedLimit = hitMapLimit([away]);
  assert.equal(expandedLimit, 2.6);
  assert.deepEqual(hitDensity([away], expandedLimit).cells, [{ column: 2, row: 23, count: 1 }]);
});

function marked(point: Point, spec = DEFAULT_TARGET): Shot {
  const result = scorePoint(point, spec);
  return result.points > 0 ? { ...result, point } : { ...result, point: null, missPoint: point };
}

test('centering translates a single group without changing the source or its RMS', () => {
  const shots = [.35, .45, .55].map(x => marked({ x, y: 0 }));
  const original = structuredClone(shots);
  const result = centeredGroup(shots, DEFAULT_TARGET)!;
  assert.equal(result.actual, 18);
  assert.equal(result.score, 30);
  assert.equal(result.delta, 12);
  assert.ok(Math.abs(result.points[0].x + .1) < 1e-12);
  assert.ok(Math.abs(result.points[2].x - .1) < 1e-12);
  assert.deepEqual(shots, original);
  const moved = result.points.map(point => marked(point));
  assert.ok(Math.abs(hitGeometry(shots, 400)!.rmsMm! - hitGeometry(moved, 400)!.rmsMm!) < 1e-9);
  assert.ok(hitGeometry(moved, 400)!.shiftMm < 1e-9);
});

test('centering requires complete consistent coordinates and three scored hits', () => {
  const hits = [.35, .45, .55].map(x => marked({ x, y: 0 }));
  assert.equal(centeredGroup(hits.slice(0, 2), DEFAULT_TARGET), null);
  assert.equal(centeredGroup([...hits, { points: 0, code: 'M', point: null }], DEFAULT_TARGET), null);
  assert.equal(centeredGroup([...hits, { points: 10, code: '10', point: null }], DEFAULT_TARGET), null);
  assert.equal(centeredGroup([{ ...hits[0], points: 9 }, ...hits.slice(1)], DEFAULT_TARGET), null);
  assert.equal(centeredGroup([{ ...hits[0], point: { x: NaN, y: 0 } }, ...hits.slice(1)], DEFAULT_TARGET), null);
  assert.equal(centeredGroup(hits, { ...DEFAULT_TARGET, shaftDiameterMm: 0 }), null);
});

test('centering also moves known misses and rescoring can recover them', () => {
  const shots = [.4, .5, .6, 1.05].map(x => marked({ x, y: 0 }));
  const result = centeredGroup(shots, DEFAULT_TARGET)!;
  assert.equal(result.actual, 18);
  assert.equal(result.score, 35);
  assert.equal(result.points.length, 4);
  assert.equal(result.misses.length, 0);
});

test('centering can reduce the score and create a miss', () => {
  const shots = [0, 0, 0, .9].map(x => marked({ x, y: 0 }));
  const result = centeredGroup(shots, DEFAULT_TARGET)!;
  assert.equal(result.actual, 32);
  assert.equal(result.score, 28);
  assert.equal(result.delta, -4);
  const other = [-.9, -.9, -.9, .9].map(x => marked({ x, y: 0 }));
  assert.equal(centeredGroup(other, DEFAULT_TARGET)!.misses.length, 1);
});

test('centering uses the actual shaft and profile, including small tens and triple faces', () => {
  const spec = { ...DEFAULT_TARGET, profileId: 'wa-indoor-triple-inner-v1', shaftDiameterMm: 8 };
  const shots = [.25, .31, .37].map((x, spot) => ({ ...marked({ x, y: 0 }, spec), spot: spot as 0 | 1 | 2 }));
  const result = centeredGroup(shots, spec)!;
  assert.equal(result.score, 30);
  const narrow = { ...spec, shaftDiameterMm: 1 };
  assert.equal(centeredGroup(shots.map(shot => ({ ...marked(shot.point!, narrow), spot: shot.spot })), narrow)!.score, 28);
});

test('centering rejects a shot with contradictory hit and miss coordinates', () => {
  const hits = [.35, .45, .55].map(x => marked({ x, y: 0 }));
  const miss = marked({ x: 1.05, y: 0 });
  assert.equal(centeredGroup([...hits, { ...miss, point: { x: 0, y: 0 } }], DEFAULT_TARGET), null);
  assert.equal(centeredGroup([{ ...hits[0], missPoint: { x: 1.05, y: 0 } }, ...hits.slice(1)], DEFAULT_TARGET), null);
});

test('invalid or contradictory miss coordinates do not affect map bounds', () => {
  const valid = marked({ x: 1.05, y: 0 });
  const bad: Shot[] = [
    { ...valid, missPoint: { x: NaN, y: 0 } },
    { ...valid, missPoint: { x: 0, y: Infinity } },
    { ...valid, point: { x: 0, y: 0 } },
    { ...marked({ x: 0, y: 0 }), missPoint: { x: 1.05, y: 0 } },
  ];
  assert.deepEqual(knownMissPoints([valid, ...bad]), [{ x: 1.05, y: 0 }]);
  assert.equal(hitMapLimit([{ x: NaN, y: 0 }, { x: 0, y: Infinity }, { x: 2, y: 0 }]), 2.1);
  const hits = [.35, .45, .55].map(x => marked({ x, y: 0 }));
  for (const shot of bad) assert.equal(centeredGroup([...hits, shot], DEFAULT_TARGET), null);
});

test('a centered zero-spread group is a real zero change', () => {
  const shots = Array.from({ length: 3 }, () => marked({ x: 0, y: 0 }));
  assert.equal(centeredGroup(shots, DEFAULT_TARGET)!.delta, 0);
});
