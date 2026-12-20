// River lines for drawing. The simulation knows rivers only as cell-to-cell steps about 150 km
// long; drawn straight they read as a polyline. Each step is drawn instead as a Catmull-Rom
// curve through its upstream main stem and its downstream cell (so a river bends smoothly
// through every cell), and meanders are added on top: sine wiggles, zero at both ends so steps
// still meet, whose finer octaves appear as the step grows on screen. Deterministic per cell,
// so the shape does not change between frames.

import { NX } from './plates.js';
import { RIVER_MIN } from './hydro.js';

export function buildRivers(world) {
  const { flow, receiver, px, py, ocean, inLake } = world.sim;
  const n = flow.length;
  const isRiver = (id) => !ocean[id] && receiver[id] >= 0 && flow[id] >= RIVER_MIN;
  // Main upstream cell of each river cell: the river tributary carrying the most water.
  const main = new Int32Array(n).fill(-1);
  for (let id = 0; id < n; id++) {
    if (!isRiver(id)) continue;
    const r = receiver[id];
    if (main[r] < 0 || flow[id] > flow[main[r]]) main[r] = id;
  }
  // Point of cell m, unwrapped to sit next to x.
  const near = (m, x) => {
    let mx = px[m];
    if (mx - x > NX / 2) mx -= NX; else if (x - mx > NX / 2) mx += NX;
    return [mx, py[m]];
  };
  const out = [];
  for (let id = 0; id < n; id++) {
    if (!isRiver(id)) continue;
    const r = receiver[id];
    if (inLake[id] && inLake[r]) continue; // under open water
    const a = [px[id], py[id]];
    let b = near(r, a[0]);
    // A mouth ends at the sea cell's point, which the finer coastline may put on land: run it
    // on a little so it reaches the water at any zoom.
    if (ocean[r]) b = [b[0] + (b[0] - a[0]) * 0.5, b[1] + (b[1] - a[1]) * 0.5];
    const p0 = main[id] >= 0 ? near(main[id], a[0]) : [2 * a[0] - b[0], 2 * a[1] - b[1]];
    const p3 = isRiver(r) && !ocean[receiver[r]] ? near(receiver[r], a[0]) : [2 * b[0] - a[0], 2 * b[1] - a[1]];
    const width = Math.min(4.5, 0.7 + 0.9 * Math.log2(flow[id] / RIVER_MIN));
    // Phases from the cell id (cheap integer hash).
    let h = (id * 2654435761) >>> 0;
    const ph = [];
    for (let k = 0; k < 4; k++) { h = (h ^ (h >>> 15)) * 2246822519 >>> 0; ph.push((h / 4294967296) * Math.PI * 2); }
    out.push({ p0, a, b, p3, width, ph, len: Math.hypot(b[0] - a[0], b[1] - a[1]) });
  }
  return out;
}

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return [
    0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
    0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
  ];
}

const AMP = [0.16, 0.08, 0.04, 0.02]; // meander size per octave, as a share of the step
export function drawRivers(ctx, ox, oy, s, rivers, colour) {
  const dpr = window.devicePixelRatio || 1;
  const W = ctx.canvas.width / dpr, H = ctx.canvas.height / dpr;
  const zoom = Math.min(2.5, Math.max(1, s / 30));
  const paths = new Map(); // rounded width -> Path2D
  for (const r of rivers) {
    const { p0, a, b, p3, ph, len } = r;
    const x0 = ox + Math.min(a[0], b[0]) * s, x1 = ox + Math.max(a[0], b[0]) * s;
    const y0 = oy + Math.min(a[1], b[1]) * s, y1 = oy + Math.max(a[1], b[1]) * s;
    const pad = len * s * 0.4 + 10;
    if (x1 < -pad || x0 > W + pad || y1 < -pad || y0 > H + pad) continue;
    const k = Math.round(r.width * zoom * 2) / 2;
    if (!paths.has(k)) paths.set(k, new Path2D());
    const p = paths.get(k);
    const screen = len * s;
    const steps = Math.max(2, Math.min(96, Math.ceil(screen / 4)));
    // Octave weights: an octave fades in once its wavelength is 10-20 px on screen.
    const wgt = AMP.map((amp, o) => {
      const wave = screen / (1 << o);
      return amp * Math.min(1, Math.max(0, (wave - 10) / 10));
    });
    const nx = -(b[1] - a[1]) / (len || 1), ny = (b[0] - a[0]) / (len || 1);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const [cx, cy] = catmull(p0, a, b, p3, t);
      let off = 0;
      for (let o = 0; o < 4; o++) if (wgt[o]) off += wgt[o] * Math.sin(Math.PI * (1 << o) * t * 2 + ph[o]);
      off *= len * Math.sin(Math.PI * t);
      const x = ox + (cx + nx * off) * s, y = oy + (cy + ny * off) * s;
      if (i) p.lineTo(x, y); else p.moveTo(x, y);
    }
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = colour;
  for (const [k, p] of paths) { ctx.lineWidth = k; ctx.stroke(p); }
}
