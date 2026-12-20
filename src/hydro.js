// Rivers and lakes on the simulation level.
//
// 1. Runoff: the rain that neither evaporates nor is taken up by plants, from the yearly rain
//    and a potential evaporation that grows with temperature.
// 2. Basins are filled from the sea inward (priority flood), so every land cell drains to the
//    sea along a surface without pits; a filled pit is a lake.
// 3. Water flows to the lowest neighbour on that surface and is summed downstream (discharge).
// 4. A lake loses water to evaporation over its surface. Where that exceeds what flows in, it
//    shrinks to the size its inflow can keep and stops overflowing: a salt lake at the bottom
//    of a closed basin (the Dead Sea, the Great Salt Lake), and the river below it is gone.

import { MinHeap } from './elevation.js';
import { NX, NY } from './plates.js';
import { latitude, cellTemp, xScale } from './climate.js';
import { simFieldAt } from './elevation.js';

const KM_PER_UNIT = 40000 / NX; // map is a planet's circumference wide
const LAKE_MIN_DEPTH = 150;     // a basin this deep at its deepest point holds a lake
const SHALLOWS = 100;
const BREACH_BASE = 150, BREACH_PER_DECADE = 200; // rim depth a river cuts: + per 10x inflow            // pooled less deep than this: marsh and floodplain, not lake      // metres of fill before a pit counts as a lake
export const RIVER_MIN = 400;   // m3/s drawn as a river at the simulation's scale

// Potential evaporation in mm a year at a yearly mean temperature (rough, Thornthwaite-like).
function pet(t) {
  return Math.max(0, 300 + 30 * t);
}

export function simulateHydrology(world) {
  const sim = world.sim;
  const { cols, rows, py, height, ocean } = sim;
  const n = cols * rows;
  const s = 1 / (1 << sim.level);
  const idx = (i, j) => j * cols + ((i + cols) % cols);
  const rain = sim.rain.year;

  const cs = new Float32Array(n), area = new Float32Array(n), runoff = new Float32Array(n), evapLake = new Float32Array(n);
  const rainFlow = new Float32Array(n); // all the rain on a cell, m3/s (what a lake surface gets)
  const cellKm = s * KM_PER_UNIT;
  for (let id = 0; id < n; id++) {
    const lat = latitude(py[id]);
    cs[id] = xScale(lat, 0.05);
    area[id] = cellKm * cellKm * cs[id]; // km2
    const e = pet(cellTemp(sim, id, 0));
    // m3/s from mm a year over the cell: mm -> m, km2 -> m2, year -> s.
    const toFlow = (1e-3 * area[id] * 1e6) / 3.156e7;
    const p = rain[id];
    runoff[id] = (Math.max(0, p - e) + 0.1 * Math.min(p, e)) * toFlow;
    evapLake[id] = e * 1.2 * toFlow; // open water evaporates a little more than land
    rainFlow[id] = p * toFlow;
  }

  // Priority flood from the sea. fill = water surface (height where nothing is pooled).
  const fill = new Float32Array(n), done = new Uint8Array(n), order = new Int32Array(n);
  let count = 0;
  const heap = new MinHeap();
  for (let id = 0; id < n; id++) {
    if (ocean[id]) { fill[id] = height[id]; done[id] = 1; order[count++] = id; }
  }
  for (let id = 0; id < n; id++) {
    if (ocean[id]) continue;
    const i = id % cols, j = (id / cols) | 0;
    let coast = false;
    for (let dj = -1; dj <= 1 && !coast; dj++) for (let di = -1; di <= 1; di++) {
      const jj = j + dj;
      if (jj < 0 || jj >= rows) continue;
      if (ocean[idx(i + di, jj)]) { coast = true; break; }
    }
    if (coast) { done[id] = 1; fill[id] = height[id]; heap.push(fill[id], id); }
  }
  // A world with no sea at all still needs an outlet: the lowest cell.
  if (!heap.size && count === 0) {
    let low = 0;
    for (let id = 1; id < n; id++) if (height[id] < height[low]) low = id;
    done[low] = 1; fill[low] = height[low]; heap.push(fill[low], low);
  }
  while (heap.size) {
    const [f, id] = heap.pop();
    order[count++] = id;
    const i = id % cols, j = (id / cols) | 0;
    for (let dj = -1; dj <= 1; dj++) {
      const jj = j + dj;
      if (jj < 0 || jj >= rows) continue;
      for (let di = -1; di <= 1; di++) {
        const m = idx(i + di, jj);
        if (done[m]) continue;
        done[m] = 1;
        fill[m] = Math.max(height[m], f + 0.01);
        heap.push(fill[m], m);
      }
    }
  }

  // Receiver: steepest descent on the filled surface (distance east-west shrinks poleward).
  const receiver = new Int32Array(n).fill(-1);
  for (let id = 0; id < n; id++) {
    if (ocean[id]) continue;
    const i = id % cols, j = (id / cols) | 0;
    let best = -1, bestSlope = 0;
    for (let dj = -1; dj <= 1; dj++) {
      const jj = j + dj;
      if (jj < 0 || jj >= rows) continue;
      for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const m = idx(i + di, jj);
        const drop = fill[id] - fill[m];
        if (drop <= 0) continue;
        const slope = drop / Math.hypot(di * cs[id], dj);
        if (slope > bestSlope) { bestSlope = slope; best = m; }
      }
    }
    receiver[id] = best;
  }

  const landRunoff = runoff.slice();
  // Lakes: connected pooled cells sharing one water surface; kept as a lake when its deepest
  // point is LAKE_MIN_DEPTH or more (shallower pits are taken as silted up: water runs through).
  const lakeId = new Int32Array(n).fill(-1);
  const lakes = [];
  const pooled = (c) => !ocean[c] && fill[c] - height[c] > 0.5;
  const seen = new Uint8Array(n);
  for (let id = 0; id < n; id++) {
    if (seen[id] || !pooled(id)) continue;
    const cells = [id];
    seen[id] = 1;
    let deepest = 0;
    for (let q = 0; q < cells.length; q++) {
      const c = cells[q];
      deepest = Math.max(deepest, fill[c] - height[c]);
      const i = c % cols, j = (c / cols) | 0;
      for (let dj = -1; dj <= 1; dj++) {
        const jj = j + dj;
        if (jj < 0 || jj >= rows) continue;
        for (let di = -1; di <= 1; di++) {
          const m = idx(i + di, jj);
          if (seen[m] || !pooled(m) || Math.abs(fill[m] - fill[c]) > 2) continue;
          seen[m] = 1;
          cells.push(m);
        }
      }
    }
    if (deepest < LAKE_MIN_DEPTH) continue;
    const L = { cells, all: cells, deepest, outlet: -1, evap: 0, salt: false, inflow: 0, breached: false };
    for (const c of cells) {
      lakeId[c] = lakes.length;
      if (fill[c] - height[c] < SHALLOWS) continue;
      // Open water takes all the rain on its surface and loses its evaporation.
      L.evap += evapLake[c];
      runoff[c] = rainFlow[c];
    }
    L.cells = cells.filter((c) => fill[c] - height[c] >= SHALLOWS);
    lakes.push(L);
  }

  // Discharge, highest surface first. Lake water leaves through the cell that drains out of
  // the lake; that is where the lake's evaporation is taken off.
  const accumulate = (closed) => {
    const flow = new Float32Array(n);
    for (let k = count - 1; k >= 0; k--) {
      const id = order[k];
      if (ocean[id]) continue;
      flow[id] += runoff[id];
      const r = receiver[id];
      if (r < 0) continue;
      const l = lakeId[id];
      if (l >= 0 && lakeId[r] !== l) {
        const L = lakes[l];
        L.outlet = id;
        L.inflow = flow[id];
        if (closed[l]) continue; // closed basin: nothing leaves
        flow[r] += Math.max(0, flow[id] - L.evap);
      } else flow[r] += flow[id];
    }
    return flow;
  };
  const open = new Uint8Array(lakes.length);
  accumulate(open);
  // Breaching: a river with enough water cuts through the rim of a shallow basin instead of
  // filling it (a gorge, not a lake). The more water, the deeper the rim it can cut; deep
  // basins, and shallow ones with little inflow (dry interiors), keep their lake.
  for (const L of lakes) {
    const outside = L.inflow - L.cells.reduce((a, c) => a + rainFlow[c], 0);
    const cut = BREACH_BASE + BREACH_PER_DECADE * Math.log10(1 + Math.max(0, outside) / 200);
    if (L.deepest >= cut) continue;
    L.breached = true;
    for (const c of L.all) { lakeId[c] = -1; runoff[c] = landRunoff[c]; }
    L.cells = [];
    L.evap = 0;
  }
  accumulate(open);
  const closed = new Uint8Array(lakes.length);
  lakes.forEach((L, l) => { if (!L.breached && L.outlet >= 0 && L.inflow <= L.evap) closed[l] = 1; });
  const flow = accumulate(closed);

  // Closed lakes shrink to the lowest cells whose evaporation their inflow can pay for.
  const lakeType = new Uint8Array(n); // 0 none, 1 fresh, 2 salt
  const surface = Float32Array.from(height);
  lakes.forEach((L, l) => {
    if (L.breached) return;
    if (!closed[l]) {
      for (const c of L.cells) { lakeType[c] = 1; surface[c] = fill[c]; }
      return;
    }
    L.salt = true;
    L.cells.sort((a, b) => height[a] - height[b]);
    let budget;
    budget = L.inflow - L.cells.reduce((a, c) => a + rainFlow[c], 0); // inflow from outside the water
    for (const c of L.cells) {
      if (budget <= 0) break;
      budget -= evapLake[c] - rainFlow[c];
      lakeType[c] = 2;
    }
    const kept = L.cells.filter((c) => lakeType[c] === 2);
    const level = kept.length ? height[kept[kept.length - 1]] + LAKE_MIN_DEPTH : 0;
    for (const c of kept) surface[c] = level;
  });

  // Depth of standing water, for drawing lakes at any zoom.
  const lakeDepth = new Float32Array(n);
  const saltDepth = new Float32Array(n);
  for (let id = 0; id < n; id++) {
    if (lakeType[id]) lakeDepth[id] = surface[id] - height[id];
    if (lakeType[id] === 2) saltDepth[id] = lakeDepth[id];
  }
  sim.saltDepth = saltDepth;
  const inLake = new Uint8Array(n);
  for (const L of lakes) for (const c of L.cells) inLake[c] = 1;
  sim.inLake = inLake; // under a lake's open water, or where a salt lake has dried back
  // River bed: the water surface a river runs at. It follows the ground (or a lake's surface)
  // and never rises downstream, so a river runs in a gorge through a rim it breached; but it
  // sinks at most BREACH_BASE under the filled surface, so a deep hollow upstream does not
  // drag the whole river below its land. (Both bounds fall downstream, so their max does.)
  const bed = Float32Array.from(surface);
  for (let k = count - 1; k >= 0; k--) {
    const id = order[k], r = receiver[id];
    bed[id] = Math.max(bed[id], fill[id] - BREACH_BASE);
    if (r >= 0 && !ocean[r] && bed[id] < bed[r]) bed[r] = bed[id];
  }
  sim.bed = bed;
  sim.fill = fill;
  sim.flow = flow;
  sim.receiver = receiver;
  sim.lakeType = lakeType;
  sim.lakeDepth = lakeDepth;
  sim.lakeSurface = surface;
  sim.lakeCount = { fresh: lakes.filter((L) => !L.salt && !L.breached).length, salt: lakes.filter((L) => L.salt).length };
  return sim;
}

// Standing water at (x, y): 0 none, 1 fresh lake, 2 salt lake. The lake shape is the smoothed
// depth, so a lake one simulation cell across reads as a rounded pool, not a polygon.
export function lakeAt(world, x, y) {
  const sim = world.sim;
  const d = simFieldAt(sim, sim.lakeDepth, x, y);
  if (d < 12) return 0;
  return simFieldAt(sim, sim.saltDepth, x, y) > d / 2 ? 2 : 1;
}
