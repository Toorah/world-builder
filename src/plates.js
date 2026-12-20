// World map: tectonic plates on a hierarchy of Voronoi cells, on a naive 2:1 rectangle that
// wraps left-right (no projection; y does not wrap).
//
// Cells: level 0 is a jittered NX x NY grid (one cell per grid square, Voronoi of the jittered
// points). Level k halves the spacing, so every level has 4x the cells. Any level can be
// evaluated at any point without the others being stored, which is what lets the map refine
// as you zoom.
//
// Plates are grown over the level-0 cells. A finer cell belongs to the plate of the coarser
// cell its (slightly jittered) point falls in, recursively, so plate borders follow the cell
// edges of whatever level is shown and gain detail at every level.
//
// Pure functions, no DOM: used by the page and by the tile workers.

import { hashString, mulberry32 } from './noise.js';

export const NX = 64;
export const NY = 32;
export const MAX_LEVEL = 12;

export const PLATE_DEFAULTS = {
  plates: 14,          // number of plates
  continental: 0.4,    // share of plates that are continental
  plateRoughness: 0.5, // how irregular plate borders are, at every level
  sizeVariation: 0.6,  // 0 = similar sizes, 1 = a few giants and many small ones
};

// Integer hash of a cell (i, j, level) and seed -> uint32.
function hash(i, j, k, seed) {
  let h = seed ^ Math.imul(i, 0x27d4eb2d) ^ Math.imul(j, 0x165667b1) ^ Math.imul(k + 1, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
const U32 = 1 / 4294967296;

// Result of nearestCell, kept in module scope to avoid allocating per pixel.
const hit = { i: 0, j: 0, x: 0, y: 0 };

// Nearest cell point at level k to (x, y), in level-0 units. x may lie outside [0, NX);
// indices are wrapped, positions are not, so distances are correct across the seam.
export function nearestCell(x, y, k, seed) {
  const s = 1 / (1 << k);
  const cols = NX << k, rows = NY << k;
  const gx = Math.floor(x / s), gy = Math.floor(y / s);
  let best = Infinity;
  for (let dj = -1; dj <= 1; dj++) {
    const j = gy + dj;
    if (j < 0 || j >= rows) continue;
    for (let di = -1; di <= 1; di++) {
      const gi = gx + di;
      const i = ((gi % cols) + cols) % cols;
      const h = hash(i, j, k, seed);
      // Jitter inside the square, kept off the edges so the 3x3 search finds the nearest.
      const px = (gi + 0.1 + 0.8 * ((h & 0xffff) / 65536)) * s;
      const py = (j + 0.1 + 0.8 * ((h >>> 16) / 65536)) * s;
      const d = (px - x) * (px - x) + (py - y) * (py - y);
      if (d < best) {
        best = d;
        hit.i = i; hit.j = j; hit.x = px; hit.y = py;
      }
    }
  }
  return hit;
}

// Plate at (x, y) seen at level L. Also leaves the level-L cell in `cellHit`.
export const cellHit = { i: 0, j: 0 };
export function plateAt(world, x, y, L) {
  const { seed, roughness, plateGrid } = world;
  let px = x, py = y;
  for (let k = L; k >= 1; k--) {
    const c = nearestCell(px, py, k, seed);
    if (k === L) { cellHit.i = c.i; cellHit.j = c.j; }
    // Step to this cell's point, nudged by a per-cell offset, then look it up one level up.
    const s = 1 / (1 << k);
    const h = hash(c.i, c.j, k, seed ^ 0x5bd1e995);
    px = c.x + ((h & 0xffff) / 65536 - 0.5) * s * roughness * 1.5;
    py = c.y + ((h >>> 16) / 65536 - 0.5) * s * roughness * 1.5;
  }
  const c0 = nearestCell(px, py, 0, seed);
  if (L === 0) { cellHit.i = c0.i; cellHit.j = c0.j; }
  return plateGrid[c0.j * NX + c0.i];
}

// Small binary heap for the plate flood fill.
class Heap {
  constructor() { this.a = []; }
  push(cost, v) {
    const a = this.a;
    a.push([cost, v]);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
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
  get size() { return this.a.length; }
}

// Grows plates over the level-0 cells and classifies their borders.
export function generateWorld(params) {
  const p = { ...PLATE_DEFAULTS, ...params };
  const seed = (hashString(String(p.seed)) ^ 0x51ed270b) >>> 0;
  const rand = mulberry32(seed);
  const count = Math.max(2, Math.min(NX * NY, p.plates | 0));
  const plateGrid = new Uint16Array(NX * NY).fill(0xffff);

  const plates = [];
  const taken = new Set();
  for (let id = 0; id < count; id++) {
    let c;
    do c = Math.floor(rand() * NX * NY); while (taken.has(c));
    taken.add(c);
    const big = rand() < 0.25;
    const angle = rand() * Math.PI * 2;
    const speed = 0.3 + rand() * 0.7;
    plates.push({
      id,
      start: c,
      // Growth speed: bigger weight = cheaper to grow = bigger plate.
      weight: Math.max(0.3, 1 + p.sizeVariation * (big ? 0.6 + rand() * 0.9 : -0.5 + rand() * 0.5)),
      continental: false,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      area: 0, cx: 0, cy: 0,
    });
  }
  const order = plates.map((pl) => pl.id).sort(() => rand() - 0.5);
  const nCont = Math.round(count * p.continental);
  for (let i = 0; i < nCont; i++) plates[order[i]].continental = true;

  // Dijkstra flood fill from every plate's start cell at once. Random per-edge costs make
  // the borders irregular; plate weight makes some plates outgrow others.
  const heap = new Heap();
  for (const pl of plates) heap.push(0, pl.start * 65536 + pl.id);
  while (heap.size) {
    const [cost, v] = heap.pop();
    const cell = Math.floor(v / 65536), id = v % 65536;
    if (plateGrid[cell] !== 0xffff) continue;
    plateGrid[cell] = id;
    const ci = cell % NX, cj = (cell / NX) | 0;
    for (let dj = -1; dj <= 1; dj++) {
      const j = cj + dj;
      if (j < 0 || j >= NY) continue;
      for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const i = (ci + di + NX) % NX;
        const n = j * NX + i;
        if (plateGrid[n] !== 0xffff) continue;
        const step = di && dj ? 1.414 : 1;
        const noise = hash(Math.min(cell, n), Math.max(cell, n), 99, seed) * U32;
        heap.push(cost + (step * (1 + p.plateRoughness * 2 * noise)) / plates[id].weight, n * 65536 + id);
      }
    }
  }

  // Centroids: circular mean in x (it wraps), plain mean in y.
  const cs = new Float64Array(count), sn = new Float64Array(count), sy = new Float64Array(count);
  for (let c = 0; c < NX * NY; c++) {
    const pl = plates[plateGrid[c]];
    const a = (((c % NX) + 0.5) / NX) * Math.PI * 2;
    pl.area++;
    cs[pl.id] += Math.cos(a);
    sn[pl.id] += Math.sin(a);
    sy[pl.id] += ((c / NX) | 0) + 0.5;
  }
  for (const pl of plates) {
    if (!pl.area) continue;
    pl.cx = ((((Math.atan2(sn[pl.id], cs[pl.id]) / (Math.PI * 2)) * NX) % NX) + NX) % NX;
    pl.cy = sy[pl.id] / pl.area;
  }

  // Border type per plate pair: 1 converging, 2 spreading, 3 sliding past.
  const btype = new Uint8Array(count * count);
  for (const A of plates) {
    for (const B of plates) {
      if (A === B) continue;
      let dx = B.cx - A.cx;
      if (dx > NX / 2) dx -= NX;
      if (dx < -NX / 2) dx += NX;
      const dy = B.cy - A.cy;
      const len = Math.hypot(dx, dy) || 1;
      const sep = ((B.vx - A.vx) * dx + (B.vy - A.vy) * dy) / len;
      btype[A.id * count + B.id] = sep < -0.3 ? 1 : sep > 0.3 ? 2 : 3;
    }
  }

  return { seed, roughness: p.plateRoughness, plateGrid, plates, btype, count };
}

export const BOUNDARY_COLORS = [null, [230, 60, 50], [70, 150, 255], [250, 210, 60]];
export const BOUNDARY_NAMES = ['', 'converging', 'spreading', 'sliding past'];

export function plateColor(pl) {
  const k = ((pl.id * 0.618034) % 1) * 0.5 + 0.75;
  return pl.continental ? [150 * k, 140 * k, 95 * k] : [45 * k, 85 * k, 140 * k];
}

export const TILE = 256;       // tile size in pixels
export const TILE_UNITS0 = 16; // level-0 units across a zoom-0 tile, so 4 x 2 tiles cover the map

// Renders tile (z, tx, ty) to RGBA. Cells shown are level min(z, MAX_LEVEL): ~16 across a tile.
export function renderTile(world, z, tx, ty) {
  // One extra pixel on every side, to find edges on the tile border.
  const n = TILE + 2;
  const span = TILE_UNITS0 / (1 << z);
  const L = Math.min(z, MAX_LEVEL);
  const plate = new Uint16Array(n * n);
  const cell = new Float64Array(n * n);
  for (let v = 0; v < n; v++) {
    const y = (ty + (v - 0.5) / TILE) * span;
    for (let u = 0; u < n; u++) {
      const x = (tx + (u - 0.5) / TILE) * span;
      const i = v * n + u;
      if (y < 0 || y >= NY) { plate[i] = 0xffff; cell[i] = -1; continue; }
      plate[i] = plateAt(world, x, y, L);
      cell[i] = cellHit.j * 1e7 + cellHit.i;
    }
  }
  const colors = world.plates.map(plateColor);
  const px = new Uint8ClampedArray(TILE * TILE * 4);
  const other = (a, b) => (b !== a && b !== 0xffff ? b : -1);
  for (let v = 0; v < TILE; v++) {
    for (let u = 0; u < TILE; u++) {
      const i = (v + 1) * n + (u + 1);
      const o = (v * TILE + u) * 4;
      const a = plate[i];
      if (a === 0xffff) continue; // outside the map (above or below): transparent
      // Plate border on both sides of the edge, so it is two pixels wide.
      let b = other(a, plate[i + 1]);
      if (b < 0) b = other(a, plate[i - 1]);
      if (b < 0) b = other(a, plate[i + n]);
      if (b < 0) b = other(a, plate[i - n]);
      if (b >= 0) {
        const c = BOUNDARY_COLORS[world.btype[a * world.count + b]];
        px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2];
      } else {
        // Each cell slightly lighter or darker so cells read; cell edges darker still.
        const ci = cell[i];
        const tint = 0.93 + 0.14 * (hash(ci % 1e7, Math.floor(ci / 1e7), L, 7) * U32);
        const edge = cell[i + 1] !== ci || cell[i + n] !== ci ? 0.82 : 1;
        const base = colors[a];
        px[o] = base[0] * tint * edge;
        px[o + 1] = base[1] * tint * edge;
        px[o + 2] = base[2] * tint * edge;
      }
      px[o + 3] = 255;
    }
  }
  return px;
}
