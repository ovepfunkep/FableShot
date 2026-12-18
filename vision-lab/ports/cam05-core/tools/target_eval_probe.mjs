// Proposed offline join, not a declaration of the pending probe's wire format.
import { VERSION } from './target_profile_v1.mjs';
import { compose, inverse, project } from './target_profile_geometry.mjs';

export const PROBE_VERSION = 'target-eval-probe/1';
const toCenters = [1,0,-.5, 0,1,-.5, 0,0,1];

function checkMatrix(h) {
  if (!Array.isArray(h) || h.length !== 9 || !Array.from(h).every(Number.isFinite)) {
    throw new RangeError('matrix');
  }
  inverse(h);
}

// A maps original sensor edges -> upright crop edges (rotate, then crop).
export function originalToPaper(reg, A) {
  if (reg.version !== VERSION || reg.status !== 'registered') throw new RangeError('registration');
  checkMatrix(A);
  return compose(reg.cropToPaper, A);
}

// Compare radial distance, which is invariant to unknown single-face roll.
// This join is diagnostic only. It never authorizes or replaces a contact.
export function compareProbe(reg, key, probe) {
  if (reg.version !== VERSION || probe.version !== PROBE_VERSION ||
      !['sessionId','requestId','frameId','bgrSha256'].every(k =>
        typeof key[k] === 'string' && key[k].length && key[k] === probe[k]) ||
      !/^[1-9][0-9]{0,18}$/.test(key.requestId) || !/^[0-9a-f]{64}$/.test(key.bgrSha256) ||
      reg.frameId !== key.frameId ||
      !['profileId','diameterMm','shaftDiameterMm'].every(k => reg.spec[k] === probe.spec?.[k])) {
    throw new RangeError('incompatible_probe');
  }
  const summary = { version: PROBE_VERSION, targetStatus: reg.status, probeStatus: probe.status,
    scoringEligible: false, maxRadialDelta: null };
  if (reg.status !== 'registered' || probe.status !== 'registered') return summary;
  if (probe.width !== reg.width || probe.height !== reg.height ||
      !['crop-centers','crop-edges'].includes(probe.space)) throw new RangeError('probe_space');
  checkMatrix(probe.H);
  const fromEdges = probe.space === 'crop-centers' ? compose(probe.H, toCenters) : probe.H;
  const deltas = [];
  for (const { offset } of reg.spots) {
    for (const { radius } of reg.evidence.filter(e => e.offset === offset)) {
      for (let i = 0; i < 24; ++i) {
        const angle = i*Math.PI/12;
        const pixel = project(reg.paperToCrop, radius*Math.cos(angle), offset+radius*Math.sin(angle));
        if (pixel.x < 0 || pixel.x >= reg.width || pixel.y < 0 || pixel.y >= reg.height) continue;
        const q = project(fromEdges, pixel.x, pixel.y);
        deltas.push(Math.abs(Math.hypot(q.x, q.y-offset)-radius));
      }
    }
  }
  return { ...summary, samples: deltas.length, maxRadialDelta: deltas.length ? Math.max(...deltas) : null };
}
