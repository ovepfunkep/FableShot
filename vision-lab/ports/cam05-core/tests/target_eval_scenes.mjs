// Independent synthetic labels. No imports from the estimator or profile table.
// Input layout is specified by the test, not derived from the requested spec.
const palette = {
  Y: [61,200,246], R: [64,73,230], B: [202,145,48], K: [44,42,38],
  W: [235,244,246], void: [122,122,122],
};

export const development = { a: 157, b: -6, c: 6, d: 153, g: 0, h: 0, dx: 4, dy: -6, seed: 1 };
// Fixed before evaluation. Different camera, crop, illumination and noise.
export const heldOut = [
  { a: 134, b: -17, c: 19, d: 125, g: .086, h: -.057, dx: -9, dy: 13, seed: 7307 },
  { a: 119, b: 23, c: -10, d: 146, g: -.071, h: .063, dx: 20, dy: 5, seed: 9119 },
];

export function render(layout, camera = development, defect = '') {
  const { a,b,c,d,g,h,dx,dy,seed } = camera;
  const triple = layout === 'triple';
  const width = 428, height = triple ? 594 : 422;
  const ox = width/2+dx, oy = height/2+dy;
  const stride = 3*width + (seed === 1 ? 0 : 17);
  const bgr = new Uint8Array(stride*(height-1) + 3*width);
  const offsets = triple ? [-1.2,0,1.2] : [0];
  const extent = layout === 'full' ? 1 : layout === 'six' ? .6 : .5;
  let noise = seed;
  function paint(x, y) {
    if (defect === 'blank') return 'W';
    if (defect === 'damaged' && y > -.03) return 'void';
    if (defect === 'scratch' && x > .08 && x < .09 && y > 0) return 'void';
    if (triple) {
      if (defect === 'missing' && y > .6) return 'W';
      if (y < -.6) y += 1.2;
      if (y > .6) {
        y -= defect === 'spacing' ? 1.04 : 1.2;
        if (defect === 'shift') x += .17;
      }
    }
    const r = Math.sqrt(x*x+y*y);
    if (layout === 'one') return r <= .2 ? 'Y' : 'R';
    if (layout === 'oneRB') return r <= .4 ? 'R' : 'B';
    if (defect === 'no_outer' && r > .7) return 'void';
    if (defect === 'erased' && r > .58 && r < .62) return 'void';
    if (defect === 'unknown_edge' && r > extent-.02) return 'void';
    if (defect === 'wrong_order') return r < .2 ? 'R' : r < .4 ? 'Y' : r < .5 ? 'B' : 'W';
    if (r > extent) return 'W';
    return r < .2 ? 'Y' : r < .4 ? 'R' : r < .6 ? 'B' : r < .8 ? 'K' : 'W';
  }
  for (let row = 0; row < height; ++row) {
    for (let col = 0; col < width; ++col) {
      // Solve the two perspective equations at each pixel center.
      const u = col+.5-ox, v = row+.5-oy;
      const det = (a-u*g)*(d-v*h) - (b-u*h)*(c-v*g);
      const color = paint((d*u-b*v)/det, (a*v-c*u)/det);
      const gain = seed === 1 ? 1 : .87 + .18*col/width;
      for (let channel = 0; channel < 3; ++channel) {
        noise = (Math.imul(noise, 1664525) + 1013904223) >>> 0;
        const jitter = seed === 1 ? 0 : (noise >>> 28)-8;
        bgr[row*stride + col*3 + channel] = Math.min(255, Math.round(palette[color][channel]*gain + jitter));
      }
    }
  }
  function pixel(x,y) {
    return { x: ox+(a*x+b*y)/(1+g*x+h*y), y: oy+(c*x+d*y)/(1+g*x+h*y) };
  }
  // An external calibration fixture: scale, origin and roll withheld.
  const det = a*d-b*c, m = h*c-g*d, n = g*b-h*a;
  const metric = [d,-b,b*oy-d*ox, -c,a,c*ox-a*oy, m,n,det-m*ox-n*oy];
  return { raster: { width, height, stride, bgr }, pixel, offsets, extent, metric };
}
