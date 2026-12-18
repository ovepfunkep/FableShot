// Pixel edges -> nominal paper. All transforms row-major, applied to columns.
export function project(h, x, y) {
  const w = h[6] * x + h[7] * y + h[8];
  const u = (h[0] * x + h[1] * y + h[2]) / w;
  const v = (h[3] * x + h[4] * y + h[5]) / w;
  if (!Number.isFinite(u) || !Number.isFinite(v)) throw new RangeError('projective_pole');
  return { x: u, y: v };
}

export function compose(a, b) {
  return a.map((_, i) => {
    const row = i - i % 3, col = i % 3;
    return a[row] * b[col] + a[row + 1] * b[col + 3] + a[row + 2] * b[col + 6];
  });
}

export function inverse([a,b,c,d,e,f,g,h,i]) {
  const adj = [e*i-f*h, c*h-b*i, b*f-c*e, f*g-d*i, a*i-c*g, c*d-a*f, d*h-e*g, b*g-a*h, a*e-b*d];
  const det = a*adj[0] + b*adj[3] + c*adj[6];
  if (!Number.isFinite(det) || det === 0) throw new RangeError('singular');
  return adj.map(value => value / det);
}

// Maximum displacement of a pixel disk under the homography. Its denominator
// must stay away from zero over the entire disk, not just at the contact.
export function diskBound(h, x, y, radius) {
  if (!Number.isFinite(radius) || radius < 0) throw new RangeError('pixel_uncertainty');
  const q = project(h, x, y);
  const a = h[0] - q.x*h[6], b = h[1] - q.x*h[7];
  const c = h[3] - q.y*h[6], d = h[4] - q.y*h[7];
  const norm = (Math.hypot(a+d, b-c) + Math.hypot(a-d, b+c)) / 2;
  const minW = Math.abs(h[6]*x + h[7]*y + h[8]) - radius * Math.hypot(h[6], h[7]);
  if (!(minW > 0)) throw new RangeError('projective_pole');
  return radius * norm / minW;
}

// Small dense weighted least squares on pre-normalized points. Reject a
// rank-deficient normal matrix instead of regularizing an unobserved DOF.
function equations(n) {
  const rows = Array.from({ length: n }, () => new Float64Array(n + 1));
  return {
    add(jac, rhs, weight) {
      for (let i = 0; i < n; ++i) {
        const a = weight * jac[i];
        for (let j = 0; j < n; ++j) rows[i][j] += a * jac[j];
        rows[i][n] += a * rhs;
      }
    },
    solve() {
      const scale = Math.max(...rows.map((row, i) => row[i]));
      for (let i = 0; i < n; ++i) {
        let k = i;
        for (let j = i + 1; j < n; ++j) {
          if (Math.abs(rows[j][i]) > Math.abs(rows[k][i])) k = j;
        }
        [rows[k], rows[i]] = [rows[i], rows[k]];
        const pivot = rows[i][i];
        if (!(Math.abs(pivot) > 1e-9 * scale)) throw new RangeError('rank_deficient');
        for (let j = i; j <= n; ++j) rows[i][j] /= pivot;
        for (let j = 0; j < n; ++j) {
          if (i === j) continue;
          const factor = rows[j][i];
          for (let k = i; k <= n; ++k) rows[j][k] -= factor * rows[i][k];
        }
      }
      return rows.map(row => row[n]);
    },
  };
}

function normalize(cx, cy, scale) {
  return [1/scale, 0, -cx/scale, 0, 1/scale, -cy/scale, 0, 0, 1];
}

// Concentric circles cannot determine paper roll. For a single face fix
// H[3]=0 in the centered frame. Three ordered spots remove that freedom.
export function fitRings(groups, seed, triple) {
  const pre = normalize(seed.x, seed.y, seed.scale);
  const indices = triple ? [0,1,2,3,4,5,6,7] : [0,1,2,4,5,6,7];
  const h = [1,0,0, 0,1,0, 0,0,1];
  for (let iter = 0; iter < 16; ++iter) {
    const ls = equations(indices.length);
    for (const { train, offset, radius } of groups) {
      for (const p of train) {
        const { x, y } = project(pre, p.x, p.y);
        const { x: u, y: v } = project(h, x, y);
        const r = Math.hypot(u, v - offset);
        if (r < 1e-8) continue;
        const w = r * (h[6]*x + h[7]*y + 1);
        const a = u/w, b = (v-offset)/w, c = -(u*a + v*b);
        const jac = [a*x,a*y,a, b*x,b*y,b, c*x,c*y];
        const e = radius - r;
        const weight = Math.min(1, .012 / Math.abs(e)) / train.length;
        ls.add(indices.map(i => jac[i]), e, weight);
      }
    }
    const step = ls.solve();
    indices.forEach((i, j) => { h[i] += step[j]; });
    if (Math.hypot(...step) < 1e-8) break;
  }
  return compose(h, pre);
}

// A single conic leaves a projective ambiguity. Only fit a Euclidean
// circle AFTER independent metric rectification (up to similarity).
export function fitRectified(train, radius, metric) {
  const points = train.map(p => project(metric, p.x, p.y));
  const mean = f => points.reduce((sum, p) => sum + f(p), 0) / points.length;
  const cx = mean(p => p.x), cy = mean(p => p.y);
  const scale = mean(p => Math.hypot(p.x-cx, p.y-cy));
  if (!(scale > 0)) throw new RangeError('singular');
  const pre = normalize(cx, cy, scale);
  const ls = equations(3);
  for (const p of points) {
    const { x, y } = project(pre, p.x, p.y);
    ls.add([2*x,2*y,1], x*x + y*y, 1);
  }
  const [x,y,k] = ls.solve();
  const r = Math.sqrt(k + x*x + y*y);
  if (!(r > 0)) throw new RangeError('invalid_circle');
  return compose(normalize(x, y, r/radius), compose(pre, metric));
}
