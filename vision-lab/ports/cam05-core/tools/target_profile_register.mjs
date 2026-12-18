import { VERSION, describe, scorePaper } from './target_profile_v1.mjs';
import { diskBound, fitRectified, fitRings, inverse, project } from './target_profile_geometry.mjs';

function requireThat(ok, reason) {
  if (!ok) throw new RangeError(reason);
}

function classify(b, g, r) {
  if (r > 120 && g > 100 && Math.min(r, g) > b + 50 && g > .62*r) return 'Y';
  if (r > 100 && r > Math.max(b, g) + 52) return 'R';
  if (b > 100 && b > r + 48 && b > g + 15) return 'B';
  if (Math.max(b, g, r) < 80) return 'K';
  if (Math.min(b, g, r) > 176 && Math.max(b, g, r) - Math.min(b, g, r) < 50) return 'W';
  return '?';
}

// Upright crop, BGR8, half-integer pixel centers. No use of render metadata.
function extract({ width, height, stride, bgr }, rings) {
  requireThat([width, height, stride].every(Number.isSafeInteger) && width > 0 && height > 0 &&
    width*height <= 4000000 && stride >= 3*width && bgr instanceof Uint8Array &&
    (height-1)*stride + width*3 <= bgr.length, 'raster');
  const mask = new Array(width*height);
  const edges = new Map(rings.map(({ pair }) => [pair, []]));
  function edge(a, b, x, y) {
    if (a === b) return;
    const points = edges.get(a+b) ?? edges.get(b+a);
    if (!points) return;
    requireThat(points.length < 50000, 'excess_clutter');
    points.push({ x, y });
  }
  for (let y = 0; y < height; ++y) {
    for (let x = 0; x < width; ++x) {
      const i = y*width+x, j = y*stride+3*x;
      const label = mask[i] = classify(bgr[j], bgr[j+1], bgr[j+2]);
      if (x) edge(label, mask[i-1], x, y+.5);
      if (y) edge(label, mask[i-width], x+.5, y);
    }
  }
  const sample = ({ x, y }) => x >= 0 && x < width && y >= 0 && y < height
    ? mask[Math.floor(y)*width + Math.floor(x)] : '?';
  return { mask, edges, sample };
}

// Connected gold disks initialize only the multi-ring solver.
function centers(mask, width) {
  const seen = new Uint8Array(mask.length);
  const seeds = [];
  for (let i = 0; i < mask.length; ++i) {
    if (seen[i] || mask[i] !== 'Y') continue;
    const queue = [i];
    seen[i] = 1;
    let sx = 0, sy = 0;
    for (let j = 0; j < queue.length; ++j) {
      const pos = queue[j], x = pos % width;
      sx += x + .5;
      sy += Math.floor(pos/width) + .5;
      for (const k of [pos-width, pos+width, x ? pos-1 : pos, x+1 < width ? pos+1 : pos]) {
        if (mask[k] === 'Y' && !seen[k]) {
          seen[k] = 1;
          queue.push(k);
        }
      }
    }
    const scale = Math.sqrt(queue.length/Math.PI) / .2;
    if (scale >= 48) seeds.push({ x: sx/queue.length, y: sy/queue.length, scale });
  }
  const largest = seeds.reduce((n, seed) => Math.max(n, seed.scale), 0);
  return seeds.filter(s => s.scale > .48*largest).sort((a,b) => a.y-b.y);
}

function observations(edges, rings, offsets, seeds) {
  const groups = [];
  for (const ring of rings) {
    const bySpot = offsets.map(offset => ({ ...ring, offset, train: [], check: [] }));
    for (const p of edges.get(ring.pair)) {
      let index = 0;
      if (seeds) {
        const ds = seeds.map(s => Math.hypot(s.x-p.x, s.y-p.y)/s.scale);
        index = ds.indexOf(Math.min(...ds));
        if (Math.abs(ds[index]-ring.radius) > .42*ring.radius) continue;
      }
      const group = bySpot[index];
      // Keep every fourth observed edge out of the optimizer.
      if ((group.train.length + group.check.length) % 4 === 0) group.check.push(p);
      else group.train.push(p);
    }
    groups.push(...bySpot);
  }
  return groups;
}

function inspectGeometry(forward, offsets, extent) {
  const h = inverse(forward);
  const tilt = (Math.abs(h[6])*extent + Math.abs(h[7])*(extent + offsets.at(-1))) / Math.abs(h[8]);
  requireThat(tilt < .32, 'perspective');
  const spots = offsets.map((offset, index) => {
    const center = project(h, 0, offset);
    const w = h[7]*offset+h[8];
    const a = (h[0]-center.x*h[6])/w, b = (h[1]-center.x*h[7])/w;
    const c = (h[3]-center.y*h[6])/w, d = (h[4]-center.y*h[7])/w;
    const major = (Math.hypot(a+d,b-c) + Math.hypot(a-d,b+c))/2;
    const minor = (a*d-b*c)/major;
    requireThat(minor >= 46 && minor/major >= .6 && a > 0 && d > 0, 'scale_or_orientation');
    return { spot: offsets.length > 1 ? index : null, offset, center, minor, major };
  });
  return { h, tilt, spots };
}

function inspectRing(group, forward, h, sample, minor) {
  const { offset, radius, pair, check } = group;
  const sectors = 24;
  const support = Array(sectors).fill(false);
  const errors = [];
  for (const p of check) {
    const { x, y } = project(forward, p.x, p.y);
    const angle = Math.atan2(y-offset, x);
    const error = Math.abs(Math.hypot(x, y-offset) - radius);
    errors.push(error);
    if (error <= 1.6/minor) {
      const sector = Math.floor((angle / (2*Math.PI) + 1) * sectors) % sectors;
      support[sector] = true;
    }
  }
  let covered = 0, gap = 0, run = 0;
  for (let i = 0; i < sectors; ++i) {
    const t = (i+.5)*2*Math.PI/sectors;
    const at = r => sample(project(h, r*Math.cos(t), offset+r*Math.sin(t)));
    support[i] &&= at(radius-.035) === pair[0] && at(radius+.035) === pair[1];
    if (support[i]) ++covered;
  }
  for (const ok of support.concat(support)) {
    run = ok ? 0 : run + 1;
    gap = Math.max(run, gap);
  }
  const p90 = errors.sort((a,b) => a-b)[Math.floor(.9*errors.length)] ?? Infinity;
  return { pair, radius, offset, covered, gap: Math.min(sectors, gap), p90,
    supported: covered >= 16 && gap <= 5 && p90 <= Math.min(.022, 1.6/minor) };
}

// Partial reduced prints may have an unreadable blue/paper edge. Reject
// visible contradictions even in this explicit geometry-only mode.
function checkReducedExtent(sample, h, offset, extent) {
  let conflicts = 0;
  for (let i = 0; i < 24; ++i) {
    const t = (i+.5)*Math.PI/12;
    const at = r => sample(project(h, r*Math.cos(t), offset+r*Math.sin(t)));
    const inside = at(extent-.035), outside = at(extent+.035);
    if (!['?', 'B'].includes(inside) || !['?', 'W'].includes(outside)) ++conflicts;
  }
  requireThat(conflicts <= 4, 'wrong_extent');
}

function singleMode(single, model) {
  requireThat(model.offsets.length === 1, 'single_cannot_map_triple');
  const ring = model.rings.find(r => r.pair === single.pair && r.radius === single.radius);
  requireThat(ring, 'unknown_ring');
  const { metric, calibrationId, uncertainty } = single;
  requireThat(typeof calibrationId === 'string' && calibrationId.trim().length &&
    Array.isArray(metric) && metric.length === 9 && Array.from(metric).every(Number.isFinite) &&
    Number.isFinite(uncertainty) && uncertainty >= 0, 'independent_metric_required');
  inverse(metric);
  return [ring];
}

export function register(request, raster) {
  const { version, frameId, spec, topConfirmed, singleRing } = request ?? {};
  const identity = { version: VERSION, frameId, spec: { ...spec } };
  try {
    requireThat(version === VERSION && typeof frameId === 'string' && frameId.length && spec, 'contract');
    requireThat(raster && typeof raster === 'object', 'raster');
    const model = describe(spec);
    const triple = model.offsets.length > 1;
    requireThat(!triple || topConfirmed === true, 'unknown_top');
    const rings = singleRing ? singleMode(singleRing, model) : model.rings;
    const { mask, edges, sample } = extract(raster, model.rings);
    const seeds = singleRing ? null : centers(mask, raster.width);
    if (seeds) requireThat(seeds.length === model.offsets.length, 'face_count');
    const groups = observations(edges, rings, model.offsets, seeds);
    const available = groups.filter(g => g.check.length >= 20);
    let partial = false;
    for (const offset of model.offsets) {
      const pairs = available.filter(g => g.offset === offset).map(g => g.pair);
      if (!singleRing && model.extent < 1 && request.allowPartial === true &&
          pairs.length === 2 && pairs.includes('YR') && pairs.includes('RB')) {
        partial = true;
      } else {
        requireThat(pairs.length >= (singleRing ? 1 : 3) && pairs.includes(rings.at(-1).pair),
          'missing_boundaries');
      }
    }
    const forward = singleRing
      ? fitRectified(available[0].train, rings[0].radius, singleRing.metric)
      : fitRings(available, seeds[triple ? 1 : 0], triple);
    const { h, tilt, spots } = inspectGeometry(forward, model.offsets, model.extent);
    const minor = Math.min(...spots.map(s => s.minor));
    const evidence = available.map(g => inspectRing(g, forward, h, sample, minor));
    for (const ring of evidence) requireThat(ring.supported, 'arc_validation');
    if (partial) {
      for (const offset of model.offsets) checkReducedExtent(sample, h, offset, model.extent);
    }
    // Engineering allowance only. Its coverage needs real calibration data.
    const uncertainty = Math.max(...evidence.map(r => r.p90)) + 1/minor +
      (singleRing ? singleRing.uncertainty : 0);
    requireThat(uncertainty < .05, 'uncertain_geometry');
    return { ...identity, status: 'registered', cropToPaper: forward, paperToCrop: h,
      mode: singleRing ? 'rectified-ring' : triple ? 'triple' : 'concentric',
      calibrationId: singleRing?.calibrationId ?? null,
      printValidated: !singleRing && !partial, tilt, spots, evidence, uncertainty,
      width: raster.width, height: raster.height };
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    return { ...identity, status: 'unregistered', reason: e.message, cropToPaper: null, spots: [] };
  }
}

// Only a previously observed visible contact in this same upright crop.
// No candidate generation, prediction or conversion of occlusions to hits.
export function evaluateContact(reg, contact) {
  const { frameId, state, x, y, radiusPx } = contact;
  requireThat(reg.version === VERSION && reg.status === 'registered' &&
    frameId === reg.frameId && state === 'visible', 'ineligible_contact');
  requireThat([x,y].every(Number.isFinite) && x >= 0 && y >= 0 &&
    x < reg.width && y < reg.height, 'outside_crop');
  const paper = project(reg.cropToPaper, x, y);
  const spread = diskBound(reg.cropToPaper, x, y, radiusPx);
  const result = scorePaper(paper, reg.spec, reg.uncertainty + spread);
  if (!reg.printValidated) {
    const reason = reg.mode === 'rectified-ring' ? 'single_ring_only' : 'unverified_extent';
    return { ...result, status: 'review', reason: result.reason ?? reason, hit: null };
  }
  return result;
}
