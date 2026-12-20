// Elevation from tectonic plates, in metres relative to sea level.
//
// Simulated once on the fixed simulation level (SIM_LEVEL cells, which know their neighbours);
// any finer point interpolates the simulation smoothly and adds detail noise for the octaves
// finer than the simulation, so zooming sharpens coasts and hills while the large-scale shape
// stays put.

import { NX, NY, cellPoint, plateAt } from './plates.js';
import { makeSimplex2, mulberry32 } from './noise.js';

export const SIM_LEVEL = 2;

export const ELEVATION_DEFAULTS = {
  seaLevel: 0,       // metres; raises or lowers the sea over the same terrain
  mountainHeight: 1, // multiplier for everything built at converging borders
};

// --- noise that wraps in x ----------------------------------------------------------------

const noiseCache = new Map();
function noiseFor(seed) {
  let n = noiseCache.get(seed);
  if (!n) {
    n = makeSimplex2(mulberry32(seed ^ 0x2545f491));
    noiseCache.set(seed, n);
  }
  return n;
}

// Simplex sampled at frequency f (cycles per map unit) so it repeats every NX units in x:
// blends two samples one period apart.
function wrapNoise(noise, x, y, f) {
  const period = NX * f;
  const u = ((((x * f) % period) + period) % period);
  const t = u / period;
  return noise(u, y * f) * (1 - t) + noise(u - period, y * f) * t;
}

function wrapFbm(noise, x, y, f, octaves, gain = 0.5) {
  let sum = 0, amp = 1, norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * wrapNoise(noise, x + o * 7.31, y - o * 3.17, f);
    norm += amp;
    amp *= gain;
    f *= 2;
  }
  return sum / norm;
}

const bell = (x) => Math.exp(-x * x);
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// --- simulation level ---------------------------------------------------------------------

// Builds world.sim: cell points, plate, distance to the nearest plate border (map units) and
// the plate across it, and elevation.
export function simulateElevation(world, params = {}) {
  const p = { ...ELEVATION_DEFAULTS, ...params };
  const k = SIM_LEVEL;
  const cols = NX << k, rows = NY << k, n = cols * rows;
  const px = new Float32Array(n), py = new Float32Array(n);
  const plate = new Uint16Array(n);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const id = j * cols + i;
      [px[id], py[id]] = cellPoint(i, j, k, world.seed);
      plate[id] = plateAt(world, px[id], py[id], k);
    }
  }

  // Multi-source Dijkstra from border cells over the 8-neighbour grid, using point distances.
  const dist = new Float32Array(n).fill(Infinity);
  const other = new Int32Array(n).fill(-1);
  const heap = [];
  const push = (d, v) => {
    heap.push([d, v]);
    let a = heap.length - 1;
    while (a > 0) {
      const b = (a - 1) >> 1;
      if (heap[b][0] <= heap[a][0]) break;
      [heap[a], heap[b]] = [heap[b], heap[a]];
      a = b;
    }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let a = 0;
      for (;;) {
        const l = 2 * a + 1, r = l + 1;
        let m = a;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === a) break;
        [heap[a], heap[m]] = [heap[m], heap[a]];
        a = m;
      }
    }
    return top;
  };
  const d2 = (a, b) => {
    let dx = Math.abs(px[a] - px[b]);
    if (dx > NX / 2) dx = NX - dx;
    const dy = py[a] - py[b];
    return Math.sqrt(dx * dx + dy * dy);
  };
  const neighbours = (id, fn) => {
    const i = id % cols, j = (id / cols) | 0;
    for (let dj = -1; dj <= 1; dj++) {
      const jj = j + dj;
      if (jj < 0 || jj >= rows) continue;
      for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        fn(jj * cols + ((i + di + cols) % cols));
      }
    }
  };
  for (let id = 0; id < n; id++) {
    neighbours(id, (m) => {
      if (plate[m] !== plate[id]) {
        const d = d2(id, m) / 2;
        if (d < dist[id]) { dist[id] = d; other[id] = plate[m]; }
      }
    });
    if (other[id] >= 0) push(dist[id], id);
  }
  while (heap.length) {
    const [d, id] = pop();
    if (d > dist[id]) continue;
    neighbours(id, (m) => {
      if (plate[m] !== plate[id]) return; // distances stay inside the plate
      const nd = d + d2(id, m);
      if (nd < dist[m]) { dist[m] = nd; other[m] = other[id]; push(nd, m); }
    });
  }

  // Elevation rules.
  const noise = noiseFor(world.seed);
  const height = new Float32Array(n);
  const M = p.mountainHeight;
  for (let id = 0; id < n; id++) {
    const A = world.plates[plate[id]];
    const q = other[id];
    const d = dist[id];
    const x = px[id], y = py[id];
    const contA = A.continental;
    let h;
    if (q < 0) {
      h = contA ? 300 : -4200; // a plate with no border (only with very few plates)
    } else {
      const B = world.plates[q];
      const contB = B.continental;
      const type = world.btype[A.id * world.count + q]; // 1 converging, 2 spreading, 3 sliding
      if (contA) {
        // Continents sink towards a shelf at a passive (non-converging) edge with ocean.
        h = !contB && type !== 1 ? -150 + 450 * smooth(0, 1.4, d) : 300;
      } else {
        // Ocean floor rises towards a neighbouring continent's shelf.
        h = contB && type !== 1 ? -4300 + 3300 * (1 - smooth(0, 1.6, d)) : -4300;
      }
      if (type === 1) {
        if (contA && contB) h += M * 4000 * bell(d / 1.6);                 // collision range
        else if (contA) h += M * 2800 * bell((d - 0.7) / 0.9);             // coastal range
        else if (contB) h -= 3500 * bell(d / 0.5);                         // trench
        else if (A.id > B.id) h += M * 3800 * bell((d - 0.7) / 0.45);      // island arc
        else h -= 3500 * bell(d / 0.5);                                    // trench
      } else if (type === 2) {
        if (!contA && !contB) h += 2200 * bell(d / 0.9);                   // mid-ocean ridge
        else if (contA) h -= 1600 * bell(d / 0.7);                         // rift valley
      } else {
        h += 700 * bell(d / 0.5) * wrapNoise(noise, x, y, 1.5);            // transform: broken relief
      }
    }
    // Large-scale variation: inland seas, islands, plateaus. Stronger on continents.
    h += (contA ? 650 : 500) * wrapFbm(noise, x, y, 0.18, 3);
    if (contA) h += 250 * wrapFbm(noise, x + 31, y + 17, 0.7, 2);
    height[id] = h - p.seaLevel;
  }

  world.sim = { level: k, cols, rows, px, py, plate, dist, other, height };
  return world.sim;
}

// --- any point, any level -----------------------------------------------------------------

// Gaussian-weighted average of the nearby simulation cells: smooth, no steps at cell edges.
export function simHeightAt(sim, x, y) {
  const { cols, rows, px, py, height } = sim;
  const s = 1 / (1 << sim.level);
  const gx = Math.floor(x / s), gy = Math.floor(y / s);
  let sum = 0, wsum = 0;
  const inv = 1 / (s * s * 0.6);
  for (let dj = -2; dj <= 2; dj++) {
    const j = gy + dj;
    if (j < 0 || j >= rows) continue;
    for (let di = -2; di <= 2; di++) {
      const gi = gx + di;
      const i = ((gi % cols) + cols) % cols;
      const id = j * cols + i;
      const cx = px[id] + (gi - i) * s; // unwrap to the copy next to x
      const dx = cx - x, dy = py[id] - y;
      const w = Math.exp(-(dx * dx + dy * dy) * inv);
      sum += height[id] * w;
      wsum += w;
    }
  }
  return wsum > 0 ? sum / wsum : 0;
}

// Elevation at (x, y) as seen at level L: the simulation plus detail octaves finer than it.
// Rugged where high, calm under the sea.
export function heightAt(world, x, y, L) {
  const sim = world.sim;
  let h = simHeightAt(sim, x, y);
  if (L > sim.level) {
    const noise = noiseFor(world.seed);
    const rug = h > 0 ? 250 + Math.min(h, 4000) * 0.25 : 120;
    let amp = rug, f = 1 << (sim.level + 1);
    for (let o = sim.level + 1; o <= L + 1; o++) {
      h += amp * wrapNoise(noise, x + o * 1.7, y + o * 2.3, f);
      amp *= 0.5;
      f *= 2;
    }
  }
  return h;
}
