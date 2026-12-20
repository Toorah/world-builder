// Surface ocean currents on the simulation level, driven by the yearly mean wind.
//
// A Stommel model: the wind's curl spins the ocean up into gyres, bottom friction slows them,
// and the change of the Coriolis effect with latitude (beta) squeezes each gyre against the
// western shore of its basin, which is where the strong, narrow currents run (Gulf Stream,
// Kuroshio). Solved as a stream function that is zero on every coast, so water only flows
// along shores. Turning the planet the other way flips beta: strong currents then hug the
// eastern shores, and the wind belts that drive them are flipped too.
//
// Each current then carries heat: water moving toward a pole is warmer than the water it
// arrives among, water moving toward the equator is colder. That anomaly warms or cools the
// sea surface and, fading inland, the coast.

import { NY } from './plates.js';
import { simFieldAt } from './elevation.js';
import { latitude, xScale } from './climate.js';

const R = 1;          // bottom friction
const BETA = 0.4;     // western intensification; boundary current width ~ R / BETA cells
const MAX_SPEED = 1.5; // m/s of the fastest current after scaling
const HEAT = 20;      // degrees C per (m/s poleward x degrees C per degree of latitude)

export function simulateCurrents(world) {
  const sim = world.sim;
  const { cols, rows, py, height } = sim;
  const n = cols * rows;
  const spin = sim.spin >= 0 ? 1 : -1;
  const [wx, wy] = sim.wind.wind;
  const sea = new Uint8Array(n);
  for (let j = 1; j < rows - 1; j++) for (let i = 0; i < cols; i++) sea[j * cols + i] = height[j * cols + i] < 0 ? 1 : 0;
  const idx = (i, j) => j * cols + ((i + cols) % cols);

  // Wind curl, north-up: dv/dx - du/dy. Map y runs south, so v = -wy and d/dy = -d/dj.
  // East-west cell length relative to north-south (equirectangular map).
  const cs = new Float32Array(n);
  for (let id = 0; id < n; id++) cs[id] = xScale(latitude(py[id]));
  const F = new Float32Array(n), beta = new Float32Array(n);
  for (let j = 1; j < rows - 1; j++) {
    for (let i = 0; i < cols; i++) {
      const id = j * cols + i;
      F[id] = -(wy[idx(i + 1, j)] - wy[idx(i - 1, j)]) / 2 / cs[id] + (wx[idx(i, j + 1)] - wx[idx(i, j - 1)]) / 2;
      beta[id] = spin * BETA * Math.cos(latitude(py[id]) * Math.PI / 180);
    }
  }

  // R lap(psi) + beta dpsi/dx = curl, psi = 0 on land, by over-relaxed Gauss-Seidel.
  const psi = new Float32Array(n);
  const w = 1.6; // over-relaxation; 1.9 diverges with the beta term
  for (let it = 0; it < 400; it++) {
    for (let j = 1; j < rows - 1; j++) {
      for (let i = 0; i < cols; i++) {
        const id = j * cols + i;
        if (!sea[id]) continue;
        const e = psi[idx(i + 1, j)], wv = psi[idx(i - 1, j)];
        const nv = psi[id - cols], sv = psi[id + cols];
        const k2 = 1 / (cs[id] * cs[id]);
        const g = (R * ((e + wv) * k2 + nv + sv) + beta[id] * (e - wv) / (2 * cs[id]) - F[id]) / (R * (2 * k2 + 2));
        psi[id] += w * (g - psi[id]);
      }
    }
  }

  // Velocity (map directions): east = dpsi/dy_north = -dpsi/dj... with y north up,
  // u = -dpsi/dy_north = dpsi/dj; v_north = dpsi/dx, so map y (south) = -dpsi/dx.
  const cx = new Float32Array(n), cy = new Float32Array(n);
  let max = 0;
  for (let j = 1; j < rows - 1; j++) {
    for (let i = 0; i < cols; i++) {
      const id = j * cols + i;
      if (!sea[id]) continue;
      cx[id] = (psi[id + cols] - psi[id - cols]) / 2;
      cy[id] = -(psi[idx(i + 1, j)] - psi[idx(i - 1, j)]) / 2 / cs[id];
      max = Math.max(max, Math.hypot(cx[id], cy[id]));
    }
  }
  const k = max > 0 ? MAX_SPEED / max : 0;
  for (let id = 0; id < n; id++) { cx[id] *= k; cy[id] *= k; }

  // Heat carried: poleward speed times how fast temperature falls with latitude.
  const anom = new Float32Array(n), wsum = new Float32Array(n);
  for (let id = 0; id < n; id++) {
    if (!sea[id]) continue;
    const lat = latitude(py[id]);
    const poleward = (lat >= 0 ? -cy[id] : cy[id]);
    // d/dlat of the sea-level curve -24 + 51 cos, per degree, times the range slider.
    const r = Math.abs(lat) * Math.PI / 180;
    const grad = 51 * Math.sin(r) * Math.PI / 180 * sim.tempSpread;
    anom[id] = HEAT * poleward * grad;
    wsum[id] = 1;
  }
  // Spread along and off the shore (sea cells only), then fade inland with distance to sea.
  blurMasked(anom, wsum, cols, rows, 2, 3);
  for (let id = 0; id < n; id++) {
    if (!sea[id] && height[id] >= 0) anom[id] *= Math.exp(-sim.seaDist[id] / 0.6);
  }
  sim.current = [cx, cy];
  sim.currentHeat = anom;
  return sim;
}

// Blur of values weighted by w (0 or 1), so land cells take the average of the sea near them.
function blurMasked(a, w, cols, rows, r, passes) {
  const n = a.length;
  const aw = new Float32Array(n), t = new Float32Array(n), tw = new Float32Array(n);
  for (let id = 0; id < n; id++) aw[id] = a[id] * w[id];
  const ww = w.slice();
  for (let p = 0; p < passes; p++) {
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        let s = 0, sw = 0;
        for (let d = -r; d <= r; d++) { const m = j * cols + ((i + d + cols) % cols); s += aw[m]; sw += ww[m]; }
        t[j * cols + i] = s; tw[j * cols + i] = sw;
      }
    }
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        let s = 0, sw = 0;
        for (let d = -r; d <= r; d++) { const m = Math.min(rows - 1, Math.max(0, j + d)) * cols + i; s += t[m]; sw += tw[m]; }
        aw[j * cols + i] = s / ((2 * r + 1) ** 2); ww[j * cols + i] = sw / ((2 * r + 1) ** 2);
      }
    }
  }
  for (let id = 0; id < n; id++) a[id] = ww[id] > 1e-4 ? aw[id] / ww[id] : 0;
}

// Current at (x, y) in m/s, map directions, and its heat anomaly. Shared object.
const cur = { x: 0, y: 0, speed: 0, heat: 0 };
export function currentAt(world, x, y) {
  const sim = world.sim;
  cur.x = simFieldAt(sim, sim.current[0], x, y);
  cur.y = simFieldAt(sim, sim.current[1], x, y);
  cur.speed = Math.hypot(cur.x, cur.y);
  cur.heat = simFieldAt(sim, sim.currentHeat, x, y);
  return cur;
}
