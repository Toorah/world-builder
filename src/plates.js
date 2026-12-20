// World map: tectonic plates on a rectangular map that wraps left-right.
// No projection: the map is a naive 2:1 rectangle, x wraps, y does not.
// Pure functions, no DOM.

import { hashString, mulberry32, makeSimplex2 } from './noise.js';

export const PLATE_DEFAULTS = {
  plates: 14,        // number of plates
  continental: 0.4,  // share of plates that are continental
  plateRoughness: 0.5, // how wiggly plate borders are
  sizeVariation: 0.6, // 0 = all plates similar size, 1 = a few giants and many small ones
};

// Noise that tiles horizontally with period `period` (in noise units): blends two samples
// one period apart, so f(x) == f(x + period).
function tiledNoise(noise, x, y, period) {
  const t = (((x % period) + period) % period) / period;
  const xx = t * period;
  return noise(xx, y) * (1 - t) + noise(xx - period, y) * t;
}

function tiledFbm(noise, x, y, period, octaves) {
  let sum = 0, amp = 1, norm = 0, f = 1;
  for (let o = 0; o < octaves; o++) {
    sum += amp * tiledNoise(noise, x * f + 0, y * f + o * 31.7, period * f);
    norm += amp;
    amp *= 0.5;
    f *= 2;
  }
  return sum / norm;
}

// Returns { w, h, plateOf: Uint16Array, plates: [...], boundary: Int8Array }
// boundary per cell: 0 none, 1 convergent, 2 divergent, 3 transform.
export function generatePlates(params, onProgress = () => {}) {
  const p = { ...PLATE_DEFAULTS, ...params };
  const h = (p.size / 2) | 0;
  const w = h * 2;
  const rand = mulberry32(hashString(String(p.seed)) ^ 0x51ed270b);
  const nx = makeSimplex2(rand);
  const ny = makeSimplex2(rand);

  // Plate seeds. Latitudes avoid the very edges so polar plates are not all slivers.
  const count = Math.max(2, p.plates | 0);
  const plates = [];
  for (let i = 0; i < count; i++) {
    const big = rand() < 0.25;
    const weight = 1 + p.sizeVariation * (big ? 0.5 + rand() * 0.8 : -0.4 + rand() * 0.5);
    const angle = rand() * Math.PI * 2;
    const speed = 0.3 + rand() * 0.7;
    plates.push({
      id: i,
      x: rand() * w,
      y: h * (0.05 + 0.9 * rand()),
      weight,
      continental: false,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      area: 0, cs: 0, sn: 0, sy: 0, cx: 0, cy: 0,
    });
  }
  // Continental plates: the requested share, picked at random.
  const order = plates.map((pl) => pl.id).sort(() => rand() - 0.5);
  const nCont = Math.round(count * p.continental);
  for (let i = 0; i < nCont; i++) plates[order[i]].continental = true;

  // Assign each cell to the plate with the smallest weighted, wrapped distance, after warping
  // the cell position with tiling noise so borders are irregular.
  const plateOf = new Uint16Array(w * h);
  const period = 4; // noise units across the whole map width
  const warp = p.plateRoughness * w * 0.06;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = (x / w) * period, v = (y / w) * period;
      const qx = x + warp * tiledFbm(nx, u, v, period, 4);
      const qy = y + warp * tiledFbm(ny, u, v, period, 4);
      let best = 0, bestD = Infinity;
      for (let i = 0; i < count; i++) {
        const pl = plates[i];
        let dx = Math.abs(qx - pl.x) % w;
        if (dx > w / 2) dx = w - dx;
        const dy = qy - pl.y;
        const d = Math.sqrt(dx * dx + dy * dy) / pl.weight;
        if (d < bestD) { bestD = d; best = i; }
      }
      plateOf[y * w + x] = best;
      const pl = plates[best];
      pl.area++;
      // Circular mean for x (it wraps), plain mean for y.
      const ang = (x / w) * Math.PI * 2;
      pl.cs += Math.cos(ang);
      pl.sn += Math.sin(ang);
      pl.sy += y;
    }
    if ((y & 15) === 0) onProgress('plates', y / h);
  }

  for (const pl of plates) {
    if (!pl.area) { pl.cx = pl.x; pl.cy = pl.y; continue; }
    const a = Math.atan2(pl.sn, pl.cs);
    pl.cx = (((a / (Math.PI * 2)) * w) % w + w) % w;
    pl.cy = pl.sy / pl.area;
  }

  // Boundaries: a cell next to another plate (right or down neighbour, x wraps) is classed by
  // the plates' relative motion along the direction between them.
  const boundary = new Int8Array(w * h);
  const classify = (a, b) => {
    const A = plates[a], B = plates[b];
    let dx = B.x - A.x;
    if (dx > w / 2) dx -= w;
    if (dx < -w / 2) dx += w;
    const dy = B.y - A.y;
    const len = Math.hypot(dx, dy) || 1;
    // Positive = moving apart.
    const sep = ((B.vx - A.vx) * dx + (B.vy - A.vy) * dy) / len;
    if (sep < -0.3) return 1;
    if (sep > 0.3) return 2;
    return 3;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const a = plateOf[i];
      const r = plateOf[y * w + ((x + 1) % w)];
      const d = y + 1 < h ? plateOf[i + w] : a;
      if (r !== a) boundary[i] = boundary[y * w + ((x + 1) % w)] = classify(a, r);
      if (d !== a) boundary[i] = boundary[i + w] = classify(a, d);
    }
  }
  onProgress('done', 1);
  return { w, h, plateOf, boundary, plates };
}

const BOUNDARY_COLORS = [null, [230, 60, 50], [70, 150, 255], [250, 210, 60]];

export function renderPlates(world, out = null) {
  const { w, h, plateOf, boundary, plates } = world;
  const px = out || new Uint8ClampedArray(w * h * 4);
  // Per-plate tint: land browns/greens for continental, blues for oceanic, varied by id.
  const colors = plates.map((pl) => {
    const k = ((pl.id * 0.618034) % 1) * 0.5 + 0.75;
    return pl.continental ? [150 * k, 140 * k, 95 * k] : [45 * k, 85 * k, 140 * k];
  });
  for (let i = 0; i < w * h; i++) {
    const b = boundary[i];
    const c = b ? BOUNDARY_COLORS[b] : colors[plateOf[i]];
    px[i * 4] = c[0];
    px[i * 4 + 1] = c[1];
    px[i * 4 + 2] = c[2];
    px[i * 4 + 3] = 255;
  }
  return px;
}
