// Constructed reconcile inputs only. No detector, frame archive or native replay.
import { analyze, assign, replay } from '../tools/ridge_candidate_match.mjs';

let checks = 0;
function assert(ok, message) {
  ++checks;
  if (!ok) throw new Error(message);
}
function equal(actual, expected, message) {
  assert(JSON.stringify(actual) === JSON.stringify(expected),
    message + ' got ' + JSON.stringify(actual) + ' expected ' + JSON.stringify(expected));
}
function refuses(fn, message) {
  try { fn(); } catch { ++checks; return; }
  throw new Error(message);
}
const horizontal = [1, 0], vertical = [0, 1];
const track = (p, b, v = horizontal) => [60, p, b, 4, v];
const cap = (rank, p, v = horizontal) => [rank, p, v, 4, [160, 50]];
const row = (border, end, state) => ({ border, end, state });
const raster = () => new Uint8Array(180 * 180).fill(210);
const stage = (tracks, caps, final) => ({ mode: 'ridge', tracks, caps, final });
const run = (input, pixels = raster()) => analyze(input, 180, 180, pixels);
const compact = rows => rows.map(({ track, cap, state }) => [track, cap, state]);
const base = track([50, 50], [160, 50]);
const near = cap(110, [50, 50]), far = cap(90, [40, 50]);
const uncertain = row(base[2], base[1], 'uncertain');

// Direct counterparts to tests/ridge_reconcile.py.
{
  const blocked = stage([base], [cap(90, [51, 50], vertical)], [uncertain]);
  const result = run(blocked, null);
  const p = result.rows[0].pairs[0];
  equal([p.shiftPx, p.directionMargin, p.reject], [1, -.975, ['cap_direction']], 'near cap rejected');
  assert(p.axisMargin > 0 && p.shiftMarginPx > 0, 'remaining gates open');
  equal(result.rows[0].abstain, ['no_edge'], 'no rescue');
  equal(compact(result.candidate.final), [[0, null, 'uncertain']], 'retain uncertain');
  assert(result.baseline.matchesNative, 'all rejects need no raster');
}
{
  const shifted = stage([base], [near, far], [row(base[2], far[1], 'visible')]);
  const gray = raster();
  gray.fill(20, 50 * 180 + 40, 50 * 180 + 161);
  const result = run(shifted, gray), r = result.rows[0];
  equal(r.pairs.map(p => [p.count, p.contrast, p.excessContrast, p.weight, p.trimmed]),
    [[109, 4905, 0, 5785, 5785], [119, 5355, 450, 6075, 5625]], 'support and rank');
  equal([r.local, r.localTrimmed], [
    { cap: 1, runnerUp: 0, margin: 290 }, { cap: 0, runnerUp: 1, margin: 160 }
  ], 'length flips winner');
  equal(r.abstain, ['length_sensitive'], 'abstain on flip');
  assert(result.baseline.matchesNative && r.retainedCap === null, 'shifted baseline');
  equal(r.change, { fromCap: 1, toCap: null, fromState: 'visible', toState: 'uncertain',
    endpointDeltaPx: 10 }, 'A/B delta by track');
  equal(compact(result.candidate.final), [[0, null, 'uncertain']], 'no snap to near point');
  const flat = run(shifted);
  equal(flat.status, 'baseline_mismatch', 'changed support invalidates baseline');
  assert(flat.rows[0].retainedCap === null, 'parity guard');
  shifted.final = [row(base[2], near[1], 'visible')];
  equal(run(shifted).rows[0].retainedCap, 0, 'isolated flat winner retained');
  shifted.reference = { matchesFinalGeometry: true,
    choices: [{ track: 0, beforeOverlap: 0, withoutWinner: null }] };
  equal(run(shifted).status, 'baseline_mismatch', 'Reference runner-up disagreement');
}
{
  const up = track([51, 50], [51, 140], vertical);
  const shared = stage([base, up], [far, cap(85, [51, 40], vertical)], [
    row(up[2], [51, 40], 'visible_unassigned'), row(base[2], far[1], 'visible_unassigned')
  ]);
  shared.reference = { matchesFinalGeometry: true, choices: [0, 1].map(track =>
    ({ track, beforeOverlap: track, withoutWinner: null })) };
  const result = run(shared);
  equal(compact(result.candidate.final),
    [[1, 1, 'visible_unassigned'], [0, 0, 'visible_unassigned']], 'shared initial and sort');
  assert(result.baseline.matchesReferenceChoices && result.baseline.matchesNative, 'shared baseline');
  assert(result.rows.every(r => r.retainedCap === null && r.sharedInitial.length === 1), 'no promotion');

  const trace = { schema: 'cam05-ridge-trace/1', bgrSha256: '0'.repeat(64),
    width: 180, height: 180, coordinates: 'upright-crop-pixel-centres',
    runs: { baseline: shared, comparison: { mode: 'original' } } };
  const before = JSON.stringify(trace);
  const partial = replay(trace).runs;
  equal([partial.baseline.status, partial.baseline.candidate, partial.comparison.status],
    ['missing_contrast', null, 'outside_ridge'], 'no invented weights');
  equal(partial.baseline.rows.map(r => [r.visibleCap, r.reference.cap]), [[0, 0], [1, 1]],
    'join by border, preserve reference');
  equal(replay(trace, raster()).runs.baseline, result, 'REAL-01 adapter');
  equal(JSON.stringify(trace), before, 'immutable input');
  refuses(() => replay({ ...trace, coordinates: 'sensor' }), 'wrong coordinates');
  refuses(() => replay(trace, new Uint8Array(2)), 'short raster');
  refuses(() => replay({ ...trace, width: 100 }), 'border outside crop');
  refuses(() => run({ ...shared, final: [] }), 'incomplete final');
}
{
  const tracks = [track([50, 45], [160, 45]), track([50, 55], [160, 55])];
  const common = cap(90, [50, 50]);
  const conflict = stage(tracks, [common, cap(85, [50, 34])],
    tracks.map(t => row(t[2], common[1], 'bundle')));
  const result = run(conflict);
  assert(result.baseline.matchesNative, 'duplicate contact makes bundle');
  equal(result.baseline.collisions, [{ cap: 0, tracks: [0, 1] }], 'duplicate before overlap');
  equal(result.rows[1].pairs[1].reject, ['track_direction'], 'alternative only for T0');
  equal(result.candidate.full.total, 1400, 'global optimum beats track-order greedy');
  equal(result.candidate.full.decisions.map(d => [d.cap, d.margin]), [[1, 680], [0, 680]],
    'exclusion costs reoptimize other rows');
  equal(compact(result.candidate.final), [[0, 1, 'visible'], [1, 0, 'visible']], 'shadow swap');
  assert(result.rows.every(r => r.retainedCap === null), 'new visibility is diagnostic only');
  conflict.caps.pop();
  const tied = run(conflict);
  assert(tied.rows.every(r => r.abstain.includes('global_tie')), 'also detect tie on null');
  equal(compact(tied.candidate.final), [[0, null, 'uncertain'], [1, null, 'uncertain']],
    'no forced winner');
}
{
  const crossing = stage([base, track([55, 20], [55, 140], vertical)],
    [near, cap(85, [55, 20], vertical)], [
      row([55, 140], [55, 20], 'visible'), row(base[2], [55, 50], 'crossing')
    ]);
  const result = run(crossing);
  assert(result.baseline.matchesNative && result.rows[0].retainedCap === null, 'occluded intersection');
  equal(result.candidate.final[1].end, [55, 50], 'crossing moves endpoint');
  const duplicate = run(stage([base, base], [], [0, 1].map(() => row(base[2], base[1], 'bundle'))));
  assert(duplicate.rows.every(r => r.ambiguousBorder && !r.observed), 'do not zip duplicate borders');
  const output = JSON.stringify(result);
  assert(!/score|range|estimated_score/i.test(output), 'geometry only');
}
{
  const t = track([0, 0], [100, 0], [.989, Math.sqrt(1 - .989 ** 2)]);
  const v = [.975, Math.sqrt(1 - .975 ** 2)];
  const gates = run(stage([t], [cap(2, [100, 0]), cap(2, [56, 0]), cap(2, [55, 0], v),
    cap(2, [0, 0])], [row(t[2], [55, 0], 'visible')]));
  equal(gates.rows[0].pairs.map(p => p.reject), [['zero_span'], ['endpoint_distance'], [], []],
    'inclusive direction and shift gates');
  equal(gates.rows[0].local, { cap: 2, runnerUp: 3, margin: 0 }, 'strict > keeps first tie');
  equal(gates.rows[0].abstain, ['global_tie'], 'candidate does not break tie by order');
  const empty = run(stage([], [], []), null);
  equal(empty.candidate.final, [], 'empty stage');
  const fractional = track([0, 1], [2.25, 1]);
  const slim = cap(1, [0, 1]);
  slim[3] = 2 * (2.5 - 1.2) / (1 + .7 / 2.25);
  const gray = raster();
  gray[181] = 10;
  gray[182] = 10;
  gray[1] = 40; // clamped upper flank
  gray[4 * 180 + 1] = 30; // y=3.5 rounds to 4
  gray[2] = 0;
  const sampled = run(stage([fractional], [slim], [row(fractional[2], slim[1], 'visible')]), gray);
  equal(sampled.rows[0].pairs[0].contrast, 20, 'min flank, clamp and fractional span');
  equal(sampled.rows[0].pairs[0].count, 2, 'integer t below fractional length');
  const even = track([0, 2], [2.25, 2]);
  const atEdge = cap(1, [0, 2]);
  atEdge[3] = slim[3];
  gray[361] = 0;
  gray[4 * 180 + 1] = 25;
  const rounded = run(stage([even], [atEdge], [row(even[2], even[1], 'visible')]), gray);
  equal(rounded.rows[0].pairs[0].contrast, 25, '4.5 rounds down to even');
}

// Independent oracle: enumerate all partial injections, including unmatched.
// Cover blocked edges, ties, zero evidence and rectangular matrices.
{
  const result = assign([[11, 5], [5, null]]);
  equal(result.decisions.map(d => [d.cap, d.margin]), [[0, 1], [null, 1]],
    'one strong association can beat two weaker ones');
}
function enumerate(matrix, track = 0, caps = [], total = 0, out = []) {
  if (track === matrix.length) out.push({ caps, total });
  else {
    enumerate(matrix, track + 1, [...caps, null], total, out);
    matrix[track].forEach((value, c) => {
      if (value !== null && !caps.includes(c)) {
        enumerate(matrix, track + 1, [...caps, c], total + value, out);
      }
    });
  }
  return out;
}
for (const [n, m] of [[2, 3], [3, 2]]) {
  for (let k = 0; k < 4 ** (n * m); ++k) {
    const matrix = Array.from({ length: n }, (_, i) => Array.from({ length: m }, (_, j) =>
      [null, 0, 1, 2][(k >> (2 * (i * m + j))) & 3]));
    const all = enumerate(matrix).sort((a, b) => b.total - a.total);
    const { total, decisions } = assign(matrix);
    assert(total === all[0].total && all.some(a =>
      a.total === total && decisions.every((d, i) => d.cap === a.caps[i])), 'optimal partial injection');
    decisions.forEach(({ cap, margin, alternative }, i) => {
      const other = all.find(a => a.caps[i] !== cap);
      assert(other ? margin === total - other.total && alternative !== cap : margin === null,
        'global margin against exhaustive search');
    });
  }
}
console.log('ridge_candidate checks passed: ' + checks);
