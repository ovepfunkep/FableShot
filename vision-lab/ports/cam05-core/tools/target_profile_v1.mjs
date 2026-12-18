// Standalone mirror. Only the differential tests import web/src/target.ts.
export const VERSION = 'vision-target/1';
const EPS = 1e-9;

function profile(id, diameters, minimum, ten, vertical = false, archive = []) {
  const zones = [];
  if (ten === 'X') zones.push({ code: 'X', points: 10, outerRadius: .05 });
  for (let points = 10; points >= minimum; --points) {
    const outerRadius = points === 10 && ten === 'inner' ? .05 : (11 - points) / 10;
    zones.push({ code: String(points), points, outerRadius });
  }
  // Print model, in units of nominal radius. A blue/paper edge is distinct
  // from blue/black even when both occur at .6.
  const extent = zones.at(-1).outerRadius;
  const rings = [
    { pair: 'YR', radius: .2 }, { pair: 'RB', radius: .4 },
    ...(extent === 1 ? [{ pair: 'BK', radius: .6 }, { pair: 'KW', radius: .8 }]
      : [{ pair: 'BW', radius: extent }]),
  ];
  return { id, diameters, archive, zones, extent, rings, offsets: vertical ? [-1.2, 0, 1.2] : [0] };
}

export const profiles = [
  profile('practice-full-10-v1', [], 1, 'outer'),
  profile('wa-outdoor-full-v1', [800, 1220], 1, 'X'),
  profile('wa-indoor-outer-v1', [400, 600], 1, 'outer'),
  profile('wa-indoor-full-x-v1', [400], 1, 'X'),
  profile('wa-indoor-inner-v1', [400, 600], 1, 'inner'),
  profile('wa-outdoor-six-v1', [800], 5, 'X', false, [400]),
  profile('wa-indoor-five-outer-v1', [400, 600], 6, 'outer', false, [1220]),
  profile('wa-indoor-five-inner-v1', [400, 600], 6, 'inner'),
  profile('wa-indoor-triple-outer-v1', [400, 600], 6, 'outer', true),
  profile('wa-indoor-triple-x-v1', [400], 6, 'X', true),
  profile('wa-indoor-triple-inner-v1', [400, 600], 6, 'inner', true),
];

function face({ profileId, diameterMm }) {
  const p = profiles.find(p => p.id === profileId);
  if (!p || !Number.isSafeInteger(diameterMm) || diameterMm < 1 ||
      (p.diameters.length && !p.diameters.includes(diameterMm) && !p.archive.includes(diameterMm))) {
    throw new RangeError('profile_or_diameter');
  }
  return p;
}

export function describe(spec) {
  const p = face(spec);
  const { shaftDiameterMm: d, diameterMm } = spec;
  if (!Number.isFinite(d) || d < 1 || d > 20) throw new RangeError('shaft_diameter');
  return { ...p, shaftRadius: d / diameterMm, radiusMm: diameterMm / 2,
    archived: p.archive.includes(diameterMm) };
}

function radial(distance, { zones, shaftRadius }) {
  const edge = Math.max(0, distance - shaftRadius);
  const zone = zones.find(z => edge <= z.outerRadius + EPS);
  return zone ? { code: zone.code, points: zone.points } : { code: 'M', points: 0 };
}

export function scoreLocal(point, spec) {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new RangeError('point');
  return radial(Math.hypot(point.x, point.y), describe(spec));
}

export function lineCut({ point, code }, spec) {
  if (!point) return null;
  let p;
  try { p = face(spec); } catch { return null; }
  const zone = p.zones.find(z => z.code === code);
  const r = Math.hypot(point.x, point.y);
  if (!zone || !Number.isFinite(r) || r <= zone.outerRadius + EPS) return null;
  const matches = spec.shaftDiameterMm === undefined
    ? r <= zone.outerRadius + 20 / spec.diameterMm + EPS
    : scoreLocal(point, spec).code === code;
  return matches ? zone.points : null;
}

// Coordinates stay global until a spot can be assigned unambiguously.
// Preserve the code interval even when [10,10] spans X and 10.
export function scorePaper(paper, spec, uncertainty) {
  const p = describe(spec);
  const { x, y } = paper;
  if (![x, y, uncertainty].every(Number.isFinite) || uncertainty < 0) throw new RangeError('geometry');
  const triple = p.offsets.length === 3;
  const index = !triple || y < -.6 ? 0 : y > .6 ? 2 : 1;
  if (triple && uncertainty > 0 && Math.abs(Math.abs(y) - .6) <= uncertainty) {
    return { status: 'review', reason: 'ambiguous_spot', paper, uncertainty, spot: null,
      local: null, hit: null, scoreRange: null };
  }
  const local = { x, y: y - p.offsets[index] };
  const r = Math.hypot(x, local.y);
  const near = radial(Math.max(0, r - uncertainty), p);
  const far = radial(r + uncertainty, p);
  const stable = near.code === far.code;
  return { status: stable ? 'stable' : 'review', spot: triple ? index : null, local, paper,
    uncertainty, hit: stable ? near : null, scoreRange: [far.points, near.points],
    codeRange: [far.code, near.code] };
}
