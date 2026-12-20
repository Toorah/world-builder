// River geometry, shared by drawing and by the terrain.
//
// The simulation knows rivers only as steps from cell to cell, about 150 km long. Each step is
// turned once into a fixed curve: a Catmull-Rom spline through its main upstream cell and the
// next cell down (so a river bends smoothly through every cell), plus sine meanders that are
// zero at both ends so steps still meet. The curve is deterministic, so the main thread and
// every tile worker build the same one from the same simulation.
//
// The terrain is then carved along it: within a valley whose width grows with the river,
// heights are pulled down toward the river bed (sim.bed: the ground, never rising downstream),
// so at any zoom the river runs in a valley and never over a hill. Near the coast the bed
// drops below sea level, which opens an estuary.

import { NX } from './plates.js';
import { RIVER_MIN } from './hydro.js';

const SAMPLES = 64;                    // points per cell step
const AMP = [0.16, 0.08, 0.04, 0.02];  // meander size per octave, share of the step length
const GRID = 8;                        // spatial index buckets per map unit
const FULL = [[0, SAMPLES]];
const FADE = 3;                        // steps over which a river takes the colour of the water it joins

// Water depth of a river in metres from its discharge (hydraulic geometry, d ~ 0.27 Q^0.39).
export function riverDepth(q) {
  return 0.27 * Math.pow(q, 0.39);
}

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return [
    0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
    0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
  ];
}

// Builds world.rivers (one entry per drawn step) and world.carve(x, y, h).
export function attachRivers(world) {
  const { flow, receiver, px, py, ocean, inLake, bed } = world.sim;
  const n = flow.length;
  const isRiver = (id) => !ocean[id] && receiver[id] >= 0 && flow[id] >= RIVER_MIN;
  const main = new Int32Array(n).fill(-1); // upstream river cell carrying the most water
  for (let id = 0; id < n; id++) {
    if (!isRiver(id)) continue;
    const r = receiver[id];
    if (main[r] < 0 || flow[id] > flow[main[r]]) main[r] = id;
  }
  const near = (m, x) => {
    let mx = px[m];
    if (mx - x > NX / 2) mx -= NX; else if (x - mx > NX / 2) mx += NX;
    return [mx, py[m]];
  };
  const rivers = [];
  for (let id = 0; id < n; id++) {
    if (!isRiver(id)) continue;
    const r = receiver[id];
    if (inLake[id] && inLake[r]) continue; // under open water
    const a = [px[id], py[id]];
    let b = near(r, a[0]);
    const mouth = !!ocean[r];
    // The sea cell's point may sit on land under the finer coastline: run on half a step.
    if (mouth) b = [b[0] + (b[0] - a[0]) * 0.5, b[1] + (b[1] - a[1]) * 0.5];
    const p0 = main[id] >= 0 ? near(main[id], a[0]) : [2 * a[0] - b[0], 2 * a[1] - b[1]];
    const p3 = isRiver(r) && !ocean[receiver[r]] ? near(receiver[r], a[0]) : [2 * b[0] - a[0], 2 * b[1] - a[1]];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-6;
    let h = (id * 2654435761) >>> 0;
    const ph = [];
    for (let k = 0; k < 4; k++) { h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0; ph.push((h / 4294967296) * Math.PI * 2); }
    const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
    const pts = new Float32Array((SAMPLES + 1) * 2);
    for (let i = 0; i <= SAMPLES; i++) {
      const t = i / SAMPLES;
      const [cx, cy] = catmull(p0, a, b, p3, t);
      let off = 0;
      for (let o = 0; o < 4; o++) off += AMP[o] * Math.sin(Math.PI * (1 << o) * t * 2 + ph[o]);
      off *= len * Math.sin(Math.PI * t);
      pts[i * 2] = cx + nx * off;
      pts[i * 2 + 1] = cy + ny * off;
    }
    const q = flow[id];
    const bedA = Math.max(0, bed[id]);
    const bedB = mouth ? -40 : Math.max(0, bed[r]);
    rivers.push({
      pts, len, mouth, flow: q,
      depth: riverDepth(q),
      wetA: !!inLake[id], wetB: mouth || !!inLake[r], // an end in open water is cut at the shore
      width: Math.min(4.5, 0.7 + 0.9 * Math.log2(q / RIVER_MIN)),
      valley: 0.035 + 0.02 * Math.log2(q / RIVER_MIN), // half-width in map units (~20-80 km)
      bedA, bedB, from: id, to: r, next: -1,
    });
  }
  // Steps that may cross water drawn at a finer level: an end in open water, a bed near sea
  // level, or a lake within a cell of either end (lakes are drawn smoothed, so wider).
  const { cols, rows, lakeDepth } = world.sim;
  const lakeNear = (c) => {
    const i = c % cols, j = (c / cols) | 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const jj = j + dj;
      if (jj >= 0 && jj < rows && lakeDepth[jj * cols + ((i + di + cols) % cols)] > 0) return true;
    }
    return false;
  };
  for (const rv of rivers) {
    rv.check = rv.wetA || rv.wetB || Math.min(rv.bedA, rv.bedB) < 30 || lakeNear(rv.from) || lakeNear(rv.to);
  }
  // Downstream neighbour of each step, for fading a river into the water it joins.
  const byCell = new Map(rivers.map((rv, i) => [rv.from, i]));
  for (const rv of rivers) rv.next = byCell.get(rv.to) ?? -1;
  world.rivers = rivers;

  // Spatial index of the curve pieces, x wrapped.
  const gc = NX * GRID, gr = Math.ceil((world.sim.rows / (1 << world.sim.level)) * GRID);
  const buckets = new Map();
  const add = (key, v) => { let l = buckets.get(key); if (!l) buckets.set(key, (l = [])); l.push(v); };
  rivers.forEach((rv, ri) => {
    const reach = rv.valley;
    for (let i = 0; i < SAMPLES; i++) {
      const x0 = rv.pts[i * 2], y0 = rv.pts[i * 2 + 1], x1 = rv.pts[i * 2 + 2], y1 = rv.pts[i * 2 + 3];
      const bx0 = Math.floor((Math.min(x0, x1) - reach) * GRID), bx1 = Math.floor((Math.max(x0, x1) + reach) * GRID);
      const by0 = Math.max(0, Math.floor((Math.min(y0, y1) - reach) * GRID)), by1 = Math.min(gr - 1, Math.floor((Math.max(y0, y1) + reach) * GRID));
      for (let by = by0; by <= by1; by++) for (let bx = bx0; bx <= bx1; bx++) add(by * gc + (((bx % gc) + gc) % gc), ri * SAMPLES + i);
    }
  });

  world.carve = (x, y, h) => {
    const bx = ((Math.floor(x * GRID) % gc) + gc) % gc, by = Math.floor(y * GRID);
    const list = buckets.get(by * gc + bx);
    if (!list) return h;
    // The nearest river shapes the ground: its channel sits at the bed, and toward the valley's
    // edge the ground blends back to the terrain, hills cut down and hollows filled
    // (a floodplain), so a river never runs over a hill or above the ground beside it.
    let best = 1, bed = 0, near = null;
    for (const v of list) {
      const rv = rivers[(v / SAMPLES) | 0], i = v % SAMPLES;
      const p = rv.pts;
      let x0 = p[i * 2], x1 = p[i * 2 + 2];
      // Bring the piece next to x (the map wraps).
      const sh = Math.round((x - x0) / NX) * NX;
      x0 += sh; x1 += sh;
      const y0 = p[i * 2 + 1], y1 = p[i * 2 + 3];
      const dx = x1 - x0, dy = y1 - y0;
      const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy || 1e-12)));
      const u = Math.hypot(x - x0 - dx * t, y - y0 - dy * t) / rv.valley;
      if (u >= best) continue;
      best = u;
      near = rv;
      bed = rv.bedA + (rv.bedB - rv.bedA) * ((i + t) / SAMPLES);
    }
    if (best >= 1) return h;
    const s = best * best * (3 - 2 * best);
    let out = bed + (h - bed) * s;
    // Banks: a river above its mouth keeps land beside it, or a lowland river next to the sea
    // would open the coast and run across water.
    if (!near.mouth && best < 0.6) {
      const v = best / 0.6;
      out = Math.max(out, (bed + 2) * (1 - v * v * (3 - 2 * v)));
    }
    return out;
  };
}

// Draws the rivers in screen space, coloured by depth through colourOf(depthMetres). A mouth
// or lake end stops where the shore of the level shown begins (wet(x, y)), cached per level.
export function drawRivers(ctx, ox, oy, s, rivers, colourOf, level, wet, depthAt) {
  const dpr = window.devicePixelRatio || 1;
  const W = ctx.canvas.width / dpr, H = ctx.canvas.height / dpr;
  const zoom = Math.min(2.5, Math.max(1, s / 30));
  const paths = new Map(); // "width|colour" -> Path2D
  // Pieces of a step drawn over land at this level (cached per level). Only steps that can be
  // wet are checked: an end in open water, or a bed near sea level.
  const runsOf = (r) => {
    if (!r.check) return FULL;
    r.cut ??= {};
    if (!r.cut[level]) {
      const p = r.pts, out = [];
      let a = -1;
      for (let k = 0; k <= SAMPLES; k++) {
        const dry = !wet(p[k * 2], p[k * 2 + 1]);
        if (dry && a < 0) a = k;
        if (!dry && a >= 0) { out.push([a, k]); a = -1; }
      }
      if (a >= 0 && a < SAMPLES) out.push([a, SAMPLES]);
      r.cut[level] = out;
    }
    return r.cut[level];
  };
  for (const r of rivers) {
    const p = r.pts;
    const ax = ox + p[0] * s, ay = oy + p[1] * s, bx = ox + p[SAMPLES * 2] * s, by = oy + p[SAMPLES * 2 + 1] * s;
    const pad = r.len * s * 0.4 + 10;
    if (Math.max(ax, bx) < -pad || Math.min(ax, bx) > W + pad || Math.max(ay, by) < -pad || Math.min(ay, by) > H + pad) continue;
    // Depth in a few steps so paths batch. Over its last FADE steps a river fades into the
    // colour of the water it flows into (sea or lake, as deep as shown where it meets it).
    let d = r.depth;
    for (let k = 0, cur = r; k < FADE && cur; k++) {
      if (cur.wetB) {
        const end = runsOf(cur);
        if (end.length) {
          const e = end[end.length - 1][1];
          cur.shore ??= {};
          cur.shore[level] ??= depthAt(cur.pts[e * 2], cur.pts[e * 2 + 1]);
          const f = 1 - (k + 0.5) / FADE;
          d = r.depth + (cur.shore[level] - r.depth) * f;
        }
        break;
      }
      cur = cur.next >= 0 ? rivers[cur.next] : null;
    }
    const depth = Math.round(d / 3) * 3;
    const key = `${Math.round(r.width * zoom * 2) / 2}|${colourOf(depth)}`;
    if (!paths.has(key)) paths.set(key, new Path2D());
    const path = paths.get(key);
    // Drawn only over land: pieces over the sea or a lake shown at this level are left out
    // (river ends at a shore, or a lowland river beside the sea). Checked only for steps that
    // can be wet, and cached per level.
    const runs = runsOf(r);
    // Fewer points when the step is small on screen.
    const step = Math.max(1, Math.min(16, Math.floor(SAMPLES / Math.max(2, (r.len * s) / 4))));
    for (const [start, end] of runs) {
      path.moveTo(ox + p[start * 2] * s, oy + p[start * 2 + 1] * s);
      for (let i = start + step; i < end; i += step) path.lineTo(ox + p[i * 2] * s, oy + p[i * 2 + 1] * s);
      path.lineTo(ox + p[end * 2] * s, oy + p[end * 2 + 1] * s);
    }
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [key, path] of paths) {
    const [w, c] = key.split('|');
    ctx.lineWidth = Number(w);
    ctx.strokeStyle = c;
    ctx.stroke(path);
  }
}
