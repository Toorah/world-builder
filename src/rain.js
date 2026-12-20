// Rainfall on the simulation level, for each half of the year and the yearly mean, in mm per
// year (a half-year field is the rate during that half, so it reads in the same unit).
//
// Moisture is a quantity per cell, stepped toward a steady state:
// - Evaporation: the sea gives water up to what the air above it can hold, which grows
//   steeply with temperature (Clausius-Clapeyron), so warm seas feed the most. Land gives a
//   little back (plants, lakes).
// - Transport: the season's wind carries it (upwind donor-cell steps), with a little mixing.
// - Rain: a base rate, raised where winds converge (rising air: the tropical rain belt, fronts)
//   and lowered where they diverge (sinking air: subtropical deserts); raised a lot where wind
//   blows up a slope and cut where it comes down. Air pushed past saturation rains the excess.
//   Rain shadow follows on its own: the windward slope takes the water, the lee gets dry air.
// The result is scaled so the planet's mean is 1000 mm a year (Earth: about 990).

import { latitude, cellTemp, xScale } from './climate.js';
import { simFieldAt } from './elevation.js';

const STEPS = 400, AVERAGE_FROM = 260;
const MEAN_MM = 1000;

export function simulateRain(world) {
  const sim = world.sim;
  const { cols, rows, height } = sim;
  const n = cols * rows;
  const idx = (i, j) => j * cols + ((i + cols) % cols);
  // Land slope (metres of rise per cell) for lift, from heights smoothed over a few cells so
  // ranges lift the air and the small bumps of the noise do not speckle the map.
  const sm = new Float32Array(n);
  for (let id = 0; id < n; id++) sm[id] = Math.max(0, height[id]);
  smooth(sm, cols, rows, 2);
  const dhx = new Float32Array(n), dhy = new Float32Array(n);
  const H = (i, j) => sm[idx(i, Math.min(rows - 1, Math.max(0, j)))];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      dhx[j * cols + i] = (H(i + 1, j) - H(i - 1, j)) / 2;
      dhy[j * cols + i] = (H(i, j + 1) - H(i, j - 1)) / 2;
    }
  }

  const season = (s) => {
    const [wx, wy] = sim.wind[s > 0 ? 'windN' : 'windS'];
    // A cell is shorter east-west toward the poles, so wind crosses more of them per step
    // (floored at 0.3, about 72 degrees, so the polar rows do not set the step for everyone).
    const cs = new Float32Array(n);
    for (let id = 0; id < n; id++) cs[id] = xScale(latitude(sim.py[id]), 0.3);
    let umax = 0;
    for (let id = 0; id < n; id++) umax = Math.max(umax, Math.abs(wx[id]) / cs[id] + Math.abs(wy[id]));
    const c = 0.6 / umax; // cells per step per m/s; with the mixing, outflow stays under one
    const ux = new Float32Array(n), uy = new Float32Array(n);
    const qsat = new Float32Array(n), evap = new Float32Array(n), rate = new Float32Array(n);
    for (let id = 0; id < n; id++) { ux[id] = (wx[id] * c) / cs[id]; uy[id] = wy[id] * c; }
    // Temperatures smoothed a little: cell points are jittered in latitude, and saturation
    // is steep enough that the jitter alone would speckle the rain.
    const temp = new Float32Array(n);
    for (let id = 0; id < n; id++) temp[id] = cellTemp(sim, id, s);
    smooth(temp, cols, rows, 1);
    // Divergence in cells per step per cell (negative = converging = rising air), smoothed to
    // the scale of weather systems: round mountains the deflected wind diverges cell by cell,
    // and that noise must not turn into rain and desert side by side.
    const dv = new Float32Array(n);
    for (let j = 1; j < rows - 1; j++) {
      for (let i = 0; i < cols; i++) {
        const id = j * cols + i;
        dv[id] = (ux[idx(i + 1, j)] - ux[idx(i - 1, j)]) / 2 + (uy[id + cols] - uy[id - cols]) / 2;
      }
    }
    smooth(dv, cols, rows, 3);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const id = j * cols + i;
        const T = temp[id];
        qsat[id] = Math.exp(0.065 * Math.min(35, T));
        const speed = Math.hypot(wx[id], wy[id]);
        evap[id] = height[id] < 0 ? 0.04 * (0.5 + speed / 8) * Math.min(1, Math.max(0.15, (T + 6) / 6)) : 0.004; // ice cuts evaporation
        const div = dv[id];
        const up = (wx[id] * dhx[id] / cs[id] + wy[id] * dhy[id]) / (8 * 600); // 1 = 8 m/s up 600 m a cell
        let r = 0.014 * Math.min(3, Math.max(0.1, 1 - 450 * div));
        r *= up > 0 ? 1 + 5 * Math.min(2, up) : 1 / (1 - 4 * up);
        rate[id] = Math.min(0.9, r);
      }
    }
    let q = new Float32Array(n), next = new Float32Array(n);
    const acc = new Float32Array(n);
    for (let step = 0; step < STEPS; step++) {
      // Donor-cell transport across each face, plus a little mixing with the neighbours.
      next.set(q);
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          const id = j * cols + i, e = idx(i + 1, j);
          const fu = (ux[id] + ux[e]) / 2;
          const fx = (fu > 0 ? q[id] : q[e]) * fu + 0.08 * (q[id] - q[e]);
          next[id] -= fx; next[e] += fx;
          if (j < rows - 1) {
            const so = id + cols;
            const fv = (uy[id] + uy[so]) / 2;
            const fy = (fv > 0 ? q[id] : q[so]) * fv + 0.08 * (q[id] - q[so]);
            next[id] -= fy; next[so] += fy;
          }
        }
      }
      [q, next] = [next, q];
      for (let id = 0; id < n; id++) {
        let v = Math.max(0, q[id]);
        v += evap[id] * Math.max(0, qsat[id] - v);
        let p = v * rate[id];
        if (v - p > qsat[id]) p = v - qsat[id];
        // Over land about half the rain evaporates again from soil and plants, so moisture
        // reaches continental interiors (recycling).
        v -= height[id] < 0 ? p : p * 0.5;
        q[id] = v;
        if (step >= AVERAGE_FROM) acc[id] += p;
      }
    }
    return acc;
  };

  const north = season(1), south = season(-1);
  const year = new Float32Array(n);
  // Mean by area (cells near the poles cover less of the planet).
  let sum = 0, area = 0;
  for (let id = 0; id < n; id++) {
    year[id] = (north[id] + south[id]) / 2;
    const a = Math.cos(latitude(sim.py[id]) * Math.PI / 180);
    sum += year[id] * a; area += a;
  }
  const k = sum > 0 ? MEAN_MM / (sum / area) : 0;
  for (let id = 0; id < n; id++) { north[id] *= k; south[id] *= k; year[id] *= k; }
  sim.rain = { year, north, south, time: year };
  return sim;
}

// Box blur in place (radius r, two passes), wrapping in x.
function smooth(a, cols, rows, r) {
  const t = new Float32Array(a.length);
  for (let p = 0; p < 2; p++) {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      let sum = 0;
      for (let d = -r; d <= r; d++) sum += a[j * cols + ((i + d + cols) % cols)];
      t[j * cols + i] = sum / (2 * r + 1);
    }
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      let sum = 0;
      for (let d = -r; d <= r; d++) sum += t[Math.min(rows - 1, Math.max(0, j + d)) * cols + i];
      a[j * cols + i] = sum / (2 * r + 1);
    }
  }
}

// Rainfall in mm per year at (x, y): yearly mean, or the rate at the time of year set.
export function rainAt(world, x, y, which = 'year') {
  return Math.max(0, simFieldAt(world.sim, world.sim.rain[which], x, y));
}

// Colour: dry browns through greens to deep blue-violet for the wettest.
const STOPS = [[0, [196, 160, 110]], [250, [222, 200, 130]], [500, [190, 205, 110]], [1000, [100, 175, 90]],
  [2000, [40, 140, 140]], [3000, [50, 90, 180]], [4500, [90, 60, 160]]];
export function rainColor(v) {
  if (v >= STOPS[STOPS.length - 1][0]) return STOPS[STOPS.length - 1][1];
  for (let i = 1; i < STOPS.length; i++) {
    const [b, cb] = STOPS[i];
    if (v <= b) {
      const [a, ca] = STOPS[i - 1];
      const f = (v - a) / (b - a);
      return [ca[0] + (cb[0] - ca[0]) * f, ca[1] + (cb[1] - ca[1]) * f, ca[2] + (cb[2] - ca[2]) * f];
    }
  }
  return STOPS[0][1];
}
