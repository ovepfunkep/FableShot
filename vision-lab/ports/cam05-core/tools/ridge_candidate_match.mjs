// Offline only. Pixel centres, T/C indices and input order from replay_ridge.ps1.
const sub = ([x, y], [a, b]) => [x - a, y - b];
const dot = ([x, y], [a, b]) => x * a + y * b;
const cross = ([x, y], [a, b]) => x * b - y * a;
const length = v => Math.sqrt(dot(v, v));
const distance = (a, b) => length(sub(a, b));
const point = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
const samples = span => Math.max(0, Math.ceil(span) - 1);

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function pixelIndex(x, size) {
  const lower = Math.floor(x), fraction = x - lower;
  const up = fraction > .5 || (fraction === .5 && lower % 2 !== 0);
  return Math.min(size - 1, Math.max(0, lower + Number(up)));
}

// src/preprocess.cpp::reconcileRidge. Keep multiplication by reciprocal here
// and direct division in resolve(), as in the two different native loops.
function pair([, initial, border, , axis], [rank, p, direction, diameter], cap, gray) {
  const vector = sub(border, p), span = length(vector);
  const rawLength = distance(initial, border), shiftPx = distance(initial, p);
  const shiftMarginPx = .55 * rawLength - shiftPx;
  const unit = span ? vector.map(x => x * (1 / span)) : null;
  const axisMargin = unit && dot(axis, unit) - .989;
  const directionMargin = unit && dot(direction, unit) - .975;
  const reject = [];
  if (!span) reject.push('zero_span');
  else {
    if (axisMargin < 0) reject.push('track_direction');
    if (directionMargin < 0) reject.push('cap_direction');
    if (shiftMarginPx < 0) reject.push('endpoint_distance');
  }
  const count = samples(span), extra = Math.max(0, count - samples(rawLength));
  const result = { cap, shiftPx, shiftMarginPx, axisMargin, directionMargin,
    reject, count, extra, rankTerm: 8 * rank };
  if (reject.length || !gray) return result;

  // Sensitivity test only: remove the excess samples nearest the cap.
  // Keep the original flank geometry even for the truncated sum.
  let contrast = 0, excessContrast = 0;
  const [ux, uy] = unit;
  for (let t = 1; t < span; ++t) {
    const x = p[0] + ux * t, y = p[1] + uy * t;
    const d = diameter * .5 * (1 + .7 * t / span) + 1.2;
    const dx = -uy * d, dy = ux * d;
    const delta = Math.min(gray(x + dx, y + dy), gray(x - dx, y - dy)) - gray(x, y);
    const value = Math.max(0, Math.min(45, delta));
    contrast += value;
    if (t <= extra) excessContrast += value;
  }
  return { ...result, contrast, excessContrast,
    weight: contrast + result.rankTerm, trimmed: contrast - excessContrast + result.rankTerm };
}

// src/numeric.cpp::resolveRidgeOverlaps mutates in track order, then stable-sorts.
// Keep track IDs through that sort. Never match by output position.
function resolve(tracks, caps, choices) {
  const rows = tracks.map(([, initial, border], track) => {
    const cap = choices[track];
    return { track, cap, border, end: cap === null ? initial : caps[cap][1],
      state: cap === null ? 'uncertain' : 'visible' };
  });
  for (const a of rows) {
    const p = a.end, av = sub(a.border, p), la = length(av);
    if (!la) continue;
    const v = av.map(x => x / la);
    const [, initial, , width] = tracks[a.track];
    for (const b of rows) {
      if (a === b) continue;
      const [, other, , d] = tracks[b.track];
      const tolerance = 2 * Math.max(width, d), q = b.end;
      if (distance(p, q) < tolerance) {
        a.state = 'bundle';
        break;
      }
      if (distance(initial, other) < tolerance) {
        if (a.state === 'visible') a.state = 'visible_unassigned';
        continue;
      }
      const bv = sub(b.border, q), lb = length(bv);
      if (!lb) continue;
      const w = bv.map(x => x / lb), det = cross(v, w);
      if (Math.abs(det) < .25) continue;
      const diff = sub(q, p);
      const ta = cross(diff, w) / det, tb = cross(diff, v) / det;
      if (-2 * width < ta && ta < 3 * width && 2 * d < tb && tb < lb - 2 * d) {
        a.end = [p[0] + v[0] * ta, p[1] + v[1] * ta];
        a.state = 'crossing';
        break;
      }
    }
  }
  const key = row => row.end[1] + .09 * (row.border[1] - row.end[1]);
  return rows.sort((a, b) => key(a) - key(b));
}

// Rectangular Hungarian minimization of negative evidence. Each row has its
// own zero-weight null column. A forbidden edge never participates, even as
// a tie. For sensitivity, forbid exactly one decision (including null).
function optimum(matrix, capCount, forbidTrack, forbidCap) {
  const n = matrix.length, m = capCount + n;
  const u = Array(n + 1).fill(0), v = Array(m + 1).fill(0);
  const owner = Array(m + 1).fill(0), previous = Array(m + 1);
  for (let i = 1; i <= n; ++i) {
    owner[0] = i;
    const slack = Array(m + 1).fill(Infinity), used = Array(m + 1).fill(false);
    let col = 0;
    do {
      used[col] = true;
      const row = owner[col];
      let delta = Infinity, next;
      for (let j = 1; j <= m; ++j) {
        if (used[j]) continue;
        const cap = j <= capCount ? j - 1 : null;
        const blocked = row - 1 === forbidTrack && cap === forbidCap;
        const weight = cap !== null ? matrix[row - 1][cap] : (j === capCount + row ? 0 : null);
        if (!blocked && weight !== null) {
          const cost = -weight - u[row] - v[j];
          if (cost < slack[j]) {
            slack[j] = cost;
            previous[j] = col;
          }
        }
        if (slack[j] < delta) {
          delta = slack[j];
          next = j;
        }
      }
      if (delta === Infinity) return null;
      for (let j = 0; j <= m; ++j) {
        if (used[j]) {
          u[owner[j]] += delta;
          v[j] -= delta;
        } else slack[j] -= delta;
      }
      col = next;
    } while (owner[col]);
    do {
      const parent = previous[col];
      owner[col] = owner[parent];
      col = parent;
    } while (col);
  }
  const caps = Array(n).fill(null);
  for (let j = 1; j <= capCount; ++j) {
    if (owner[j]) caps[owner[j] - 1] = j - 1;
  }
  const total = caps.reduce((sum, c, t) => sum + (c === null ? 0 : matrix[t][c]), 0);
  return { total, caps };
}

export function assign(matrix) {
  const size = matrix[0]?.length ?? 0;
  const best = optimum(matrix, size);
  const decisions = best.caps.map((cap, track) => {
    const other = optimum(matrix, size, track, cap);
    const margin = other ? best.total - other.total : null;
    check(margin === null || margin >= 0, 'Inconsistent assignment cost');
    return { cap, alternative: other?.caps[track] ?? null, margin };
  });
  return { total: best.total, decisions };
}

function local(pairs, key) {
  // Stable order implements the strict > update even when the first weight is zero.
  const allowed = pairs.filter(p => !p.reject.length).sort((a, b) => b[key] - a[key]);
  const [first, second] = allowed;
  return { cap: first?.cap ?? null, runnerUp: second?.cap ?? null,
    margin: second ? first[key] - second[key] : null };
}

function inspectTrack(tracks, caps, final, reference, gray, track) {
  const row = tracks[track];
  const pairs = caps.map((cap, c) => pair(row, cap, c, gray));
  const sharedInitial = [];
  tracks.forEach((other, j) => {
    if (j !== track && distance(row[1], other[1]) < 2 * Math.max(row[3], other[3])) {
      sharedInitial.push(j);
    }
  });
  const matches = final.filter(f => distance(f.border, row[2]) === 0);
  check(matches.length > 0, 'Missing native track border');
  const native = matches.length === 1 ? matches[0] : null;
  const observed = native && { state: native.state, end: native.end };
  const endpoints = native && ['visible', 'visible_unassigned'].includes(native.state)
    ? pairs.filter(p => !p.reject.length && distance(caps[p.cap][1], native.end) === 0) : [];
  const visibleCap = endpoints.length === 1 ? endpoints[0].cap : null;
  const choice = reference?.choices.find(c => c.track === track);
  if (reference) {
    check(choice && [choice.beforeOverlap, choice.withoutWinner].every(c =>
      c === null || (Number.isInteger(c) && c >= 0 && c < caps.length)), 'Invalid reference choice');
  }
  return { track, observed, ambiguousBorder: !native, visibleCap, sharedInitial, pairs,
    reference: choice ? { cap: choice.beforeOverlap, runnerUp: choice.withoutWinner } : null };
}

function collisions(choices) {
  const claims = new Map();
  choices.forEach((cap, track) => {
    if (cap === null) return;
    if (!claims.has(cap)) claims.set(cap, []);
    claims.get(cap).push(track);
  });
  return Array.from(claims, ([cap, tracks]) => ({ cap, tracks })).filter(c => c.tracks.length > 1);
}

function compare(rows, final) {
  return rows.every(({ border, end, state }, i) => state === final[i].state &&
    distance(border, final[i].border) === 0 && distance(end, final[i].end) === 0);
}

function validateStage({ tracks, caps, final, reference }, w, h) {
  // Same raster bounds as replay_mobile.ps1. Both ends of a native track
  // and every cap sample are generated inside this crop.
  check(Number.isSafeInteger(w) && Number.isSafeInteger(h) && w > 0 && h > 0 &&
    w <= 8192 && h <= 8192 && w * h <= 1280 * 960, 'Invalid crop');
  const inside = p => point(p) && p[0] >= 0 && p[0] < w && p[1] >= 0 && p[1] < h;
  check(Array.isArray(tracks) && Array.isArray(caps) && Array.isArray(final) &&
    final.length === tracks.length, 'Invalid ridge stage');
  for (const [merit, initial, border, width, axis] of tracks) {
    check(Number.isFinite(merit) && inside(initial) && inside(border) && point(axis) &&
      Number.isFinite(width) && width > 0, 'Invalid track');
  }
  for (const [rank, p, direction, diameter, outer] of caps) {
    check(Number.isFinite(rank) && Number.isFinite(8 * rank) && inside(p) && point(direction) && point(outer) &&
      Number.isFinite(diameter) && diameter > 0, 'Invalid cap');
  }
  for (const { border, end, state } of final) {
    check(point(border) && point(end) &&
      ['visible', 'visible_unassigned', 'bundle', 'crossing', 'uncertain'].includes(state),
      'Invalid native final');
  }
  if (reference) check(Array.isArray(reference.choices) && reference.choices.length === tracks.length &&
    typeof reference.matchesFinalGeometry === 'boolean', 'Invalid reference');
}

// Input is one REAL-01 run, plus optionally its upright CV_8UC1 raster.
// No target projection, scores, expected counts or Android candidate IDs.
export function analyze(run, width, height, pixels) {
  if (run.mode !== 'ridge') return { status: 'outside_ridge' };
  validateStage(run, width, height);
  const { tracks, caps, final, reference } = run;
  if (pixels != null) check(pixels instanceof Uint8Array && pixels.length === width * height,
    'Invalid gray raster');
  const gray = pixels == null ? null : (x, y) =>
    pixels[pixelIndex(y, height) * width + pixelIndex(x, width)];
  const rows = tracks.map((_, t) => inspectTrack(tracks, caps, final, reference, gray, t));
  const report = { rows, referenceMatchesNative: reference?.matchesFinalGeometry ?? null,
    referenceCollisions: reference ? collisions(rows.map(r => r.reference.cap)) : null };
  if (!gray && rows.some(r => r.pairs.some(p => !p.reject.length))) {
    return { ...report, status: 'missing_contrast', baseline: null, candidate: null };
  }

  for (const r of rows) {
    r.local = local(r.pairs, 'weight');
    r.localTrimmed = local(r.pairs, 'trimmed');
  }
  const choices = rows.map(r => r.local.cap);
  const baseline = resolve(tracks, caps, choices);
  report.baseline = { final: baseline, collisions: collisions(choices),
    matchesNative: compare(baseline, final),
    matchesReferenceChoices: reference ? rows.every(r => r.local.cap === r.reference.cap &&
      r.local.runnerUp === r.reference.runnerUp) : null };
  const solve = key => assign(rows.map(r => r.pairs.map(p => p.reject.length ? null : p[key])));
  const full = solve('weight'), trimmed = solve('trimmed');
  const proposals = rows.map((r, i) => {
    const a = full.decisions[i], b = trimmed.decisions[i];
    const reasons = [];
    if (!r.pairs.some(p => !p.reject.length)) reasons.push('no_edge');
    else {
      if (a.margin === 0 || b.margin === 0) reasons.push('global_tie');
      if (a.cap !== b.cap) reasons.push('length_sensitive');
      if (a.cap === null || b.cap === null) reasons.push('unmatched');
    }
    r.abstain = reasons;
    return reasons.length ? null : a.cap;
  });
  const shadow = resolve(tracks, caps, proposals);
  const parity = report.baseline.matchesNative && report.baseline.matchesReferenceChoices !== false &&
    report.referenceMatchesNative !== false;
  const byTrack = new Map(baseline.map(row => [row.track, row]));
  for (const row of shadow) {
    const r = rows[row.track];
    const before = byTrack.get(row.track);
    r.change = { fromCap: before.cap, toCap: row.cap, fromState: before.state,
      toState: row.state, endpointDeltaPx: distance(before.end, row.end) };
    // Even a stable swap or newly visible axis is only a counterfactual.
    // Only identify unchanged, unambiguous visible associations for comparison.
    r.retainedCap = parity && row.state === 'visible' && r.observed?.state === 'visible' &&
      row.cap === r.visibleCap && row.cap === r.local.cap && row.cap === r.localTrimmed.cap &&
      r.local.margin !== 0 && r.localTrimmed.margin !== 0 ? row.cap : null;
  }
  report.candidate = { full, trimmed, final: shadow };
  report.status = parity ? 'diagnostic' : 'baseline_mismatch';
  return report;
}

export function replay(trace, pixels) {
  check(trace?.schema === 'cam05-ridge-trace/1' &&
    trace.coordinates === 'upright-crop-pixel-centres' &&
    typeof trace.bgrSha256 === 'string' && /^[0-9a-f]{64}$/.test(trace.bgrSha256) &&
    trace.runs?.baseline, 'Expected REAL-01 trace');
  const runs = {};
  for (const name of ['baseline', 'comparison']) {
    const run = trace.runs[name];
    if (!run) continue;
    const digest = trace.replaySha256?.[name];
    runs[name] = analyze(run, trace.width, trace.height, pixels);
    if (typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest)) runs[name].replaySha256 = digest;
  }
  return { schema: 'cam05-ridge-candidate/2', bgrSha256: trace.bgrSha256,
    verifiedAgainstDevice: trace.verifiedAgainstDevice === true, runs };
}
