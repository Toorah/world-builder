// Elevation from tectonic plates, in metres relative to sea level.
//
// Simulated once on the fixed simulation level (SIM_LEVEL cells, which know their neighbours);
// any finer point interpolates the simulation smoothly and adds detail noise for the octaves
// finer than the simulation, so zooming sharpens coasts and hills while the large-scale shape
// stays put.

import { NX, NY, cellPoint, plateAt, nearestCell } from './plates.js';
import { makeSimplex2, mulberry32 } from './noise.js';

export const SIM_LEVEL = 2;

export const ELEVATION_DEFAULTS = {
  continental: 0.4,  // share of the map with continental crust (land and shelves)
  landmasses: 5,     // how many landmasses that crust is grown from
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

function hash01(a, b, seed) {
  let h = seed ^ Math.imul(a, 0x27d4eb2d) ^ Math.imul(b, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export class MinHeap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(k, v) {
    const a = this.a;
    a.push([k, v]);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}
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
  // Multi-source Dijkstra over the 8-neighbour grid with point distances. sources: [d, id,
  // origin]; `allow(from, to)` limits where it spreads. Returns distance and, per cell, the
  // origin of the source that reached it.
  const spread = (sources, allow, cost = d2) => {
    const dist = new Float32Array(n).fill(Infinity);
    const origin = new Int32Array(n).fill(-1);
    const heap = new MinHeap();
    for (const [d, id, o] of sources) {
      if (d < dist[id]) { dist[id] = d; origin[id] = o; heap.push(d, id); }
    }
    while (heap.size) {
      const [d, id] = heap.pop();
      if (d > dist[id]) continue;
      neighbours(id, (m) => {
        if (!allow(id, m)) return;
        const nd = d + cost(id, m);
        if (nd < dist[m]) { dist[m] = nd; origin[m] = origin[id]; heap.push(nd, m); }
      });
    }
    return { dist, origin };
  };

  // Continental crust: landmasses grown from random cells, independent of the plates, until
  // they cover the requested share. Random edge costs make the outlines irregular.
  const rand = mulberry32(world.seed ^ 0x6a09e667);
  const crust = new Uint8Array(n);
  {
    const masses = Math.max(1, p.landmasses | 0);
    const heap = new MinHeap();
    const weight = [];
    // The map is read as equirectangular: a cell near a pole covers less of the planet
    // (by the cosine of its latitude). Seeds are picked by area, so few start near a pole, and
    // the share is a share of the planet's area, not of the map's cells.
    const area = (id) => Math.max(0.02, Math.cos(((0.5 - py[id] / NY) * Math.PI)));
    for (let m = 0; m < masses; m++) {
      weight.push(0.6 + rand() * 0.9);
      let id;
      do id = Math.floor(rand() * n); while (rand() > area(id));
      heap.push(0, id * 64 + m);
    }
    let total = 0;
    for (let id = 0; id < n; id++) total += area(id);
    const target = total * p.continental;
    const done = new Uint8Array(n);
    let count = 0;
    while (heap.size && count < target) {
      const [c, v] = heap.pop();
      const id = Math.floor(v / 64), m = v % 64;
      if (done[id]) continue;
      done[id] = 1;
      crust[id] = 1;
      count += area(id);
      neighbours(id, (q) => {
        if (done[q]) return;
        const r = hash01(Math.min(id, q), Math.max(id, q), world.seed);
        heap.push(c + (d2(id, q) * (0.4 + 1.6 * r * r)) / weight[m], q * 64 + m);
      });
    }
  }
  for (const pl of world.plates) pl.crustCells = 0;
  for (let id = 0; id < n; id++) if (crust[id]) world.plates[plate[id]].crustCells++;

  // Distance to the nearest plate border, remembering the cell just across it.
  const borderSrc = [];
  for (let id = 0; id < n; id++) {
    neighbours(id, (m) => { if (plate[m] !== plate[id]) borderSrc.push([d2(id, m) / 2, id, m]); });
  }
  const border = spread(borderSrc, (a, b) => plate[a] === plate[b]);
  // Distance to the edge of the crust type (coastlines-to-be and shelves).
  const crustSrc = [];
  for (let id = 0; id < n; id++) {
    neighbours(id, (m) => { if (crust[m] !== crust[id]) crustSrc.push([d2(id, m) / 2, id, m]); });
  }
  const edge = spread(crustSrc, (a, b) => crust[a] === crust[b]);
  // Age of the ocean floor ~ distance from a spreading border, through oceanic crust.
  const ridgeSrc = [];
  for (let id = 0; id < n; id++) {
    const m = border.origin[id];
    if (crust[id] || m < 0 || border.dist[id] > 0.3) continue;
    if (world.btype[plate[id] * world.count + plate[m]] === 2) ridgeSrc.push([border.dist[id], id, id]);
  }
  const ridge = spread(ridgeSrc, (a, b) => !crust[b]);

  // Elevation rules.
  const noise = noiseFor(world.seed);
  const height = new Float32Array(n);
  const M = p.mountainHeight;
  for (let id = 0; id < n; id++) {
    const x = px[id], y = py[id];
    const contA = crust[id] === 1;
    const dc = edge.dist[id];
    let h;
    if (contA) {
      // Land, sloping down to a shelf at the crust edge.
      h = -150 + 450 * smooth(0, 1.4, dc);
    } else {
      // Ocean floor: shallow at spreading ridges, deeper as it ages; rises to a shelf near land.
      const age = smooth(0, 9, ridge.dist[id]);
      h = -2500 - 2300 * age;
      h = -200 + (h + 200) * smooth(0, 1.6, dc);
    }
    const m = border.origin[id];
    if (m >= 0) {
      const d = border.dist[id];
      const A = plate[id], B = plate[m];
      const contB = crust[m] === 1;
      const type = world.btype[A * world.count + B]; // 1 converging, 2 spreading, 3 sliding
      if (type === 1) {
        if (contA && contB) h += M * 4000 * bell(d / 1.6);            // collision range
        else if (contA) h += M * 2800 * bell((d - 0.7) / 0.9);        // coastal range
        else if (contB) h -= 3500 * bell(d / 0.5);                    // trench
        else if (A > B) h += M * 3800 * bell((d - 0.7) / 0.45);       // island arc
        else h -= 3500 * bell(d / 0.5);                               // trench
      } else if (type === 2) {
        if (!contA && !contB) h += 700 * bell(d / 0.4);               // ridge crest
        else if (contA) h -= 1600 * bell(d / 0.7);                    // rift valley
      } else {
        h += 700 * bell(d / 0.5) * wrapNoise(noise, x, y, 1.5);       // transform: broken relief
      }
    }
    // Large-scale variation: inland seas, islands, plateaus. Stronger on land.
    h += (contA ? 650 : 400) * wrapFbm(noise, x, y, 0.18, 3);
    if (contA) h += 250 * wrapFbm(noise, x + 31, y + 17, 0.7, 2);
    height[id] = h - p.seaLevel;
  }

  // Ocean: below-sea cells connected to a large body of water. A small pocket below sea level
  // inside a continent is a dry depression (or a lake, see hydro.js), not sea.
  const ocean = new Uint8Array(n), seen = new Uint8Array(n);
  for (let id = 0; id < n; id++) {
    if (seen[id] || height[id] >= 0) continue;
    const comp = [id];
    seen[id] = 1;
    for (let q = 0; q < comp.length; q++) {
      neighbours(comp[q], (m) => { if (!seen[m] && height[m] < 0) { seen[m] = 1; comp.push(m); } });
    }
    if (comp.length >= OCEAN_MIN_CELLS) for (const c of comp) ocean[c] = 1;
  }
  const oceanF = Float32Array.from(ocean);

  world.sim = { level: k, cols, rows, px, py, plate, crust, height, ocean, oceanF };
  return world.sim;
}

const OCEAN_MIN_CELLS = 64; // about 1.5 million km2: smaller enclosed water is a basin

// Whether a point at height h is open sea: below sea level and in or beside an ocean cell
// (smoothed, so coasts keep their fine detail and only enclosed pockets turn dry).
export function isSea(world, x, y, h) {
  return h < 0 && simFieldAt(world.sim, world.sim.oceanF, x, y) > 0.35;
}

// Crust at (x, y): 1 continental, 0 oceanic (from the nearest simulation cell).
export function simCellAt(world, x, y) {
  const sim = world.sim;
  const c = nearestCell(x, y, sim.level, world.seed);
  return c.j * sim.cols + c.i;
}

// --- any point, any level -----------------------------------------------------------------

// Gaussian-weighted average of the nearby simulation cells: smooth, no steps at cell edges.
export function simHeightAt(sim, x, y) {
  return simFieldAt(sim, sim.height, x, y);
}

// Same smooth interpolation for any per-cell simulation field.
export function simFieldAt(sim, field, x, y) {
  const { cols, rows, px, py } = sim;
  const height = field;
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
  // River valleys (rivers.js), once the rivers exist.
  return world.carve ? world.carve(x, y, h) : h;
}
