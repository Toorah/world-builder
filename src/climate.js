// Temperature on the simulation level, and at any point.
//
// Annual mean: a latitude curve at sea level (warm equator, cold poles), minus a lapse rate
// with altitude. Seasonal swing (warmest minus coldest month): grows with latitude and with
// distance from the sea, since water evens temperatures out. No ocean currents or winds yet;
// those come in later steps and will adjust this.

import { NY } from './plates.js';
import { simFieldAt, heightAt } from './elevation.js';

export const CLIMATE_DEFAULTS = {
  globalTemp: 0,   // offset: degrees C added everywhere
  tempSpread: 1,   // range: multiplier on the equator-to-pole difference
  seasonality: 1,  // multiplier on the seasonal swing (think axial tilt)
};

const LAPSE = 6.5 / 1000; // degrees C per metre

// Latitude in degrees for a map y (naive rectangle: y = 0 north pole, NY south pole).
export function latitude(y) {
  return (0.5 - y / NY) * 180;
}

// Sea-level annual mean by latitude: about 27 C at the equator, -24 C at the poles.
function seaLevelMean(lat) {
  return -24 + 51 * Math.pow(Math.cos((lat * Math.PI) / 180), 1.3);
}

export function simulateTemperature(world, params = {}) {
  const p = { ...CLIMATE_DEFAULTS, ...params };
  const sim = world.sim;
  const { cols, rows, px, py, height } = sim;
  const n = cols * rows;

  // Distance to the sea (map units), breadth-first over the 8-neighbour grid.
  const seaDist = new Float32Array(n).fill(Infinity);
  let frontier = [];
  for (let id = 0; id < n; id++) if (height[id] < 0) { seaDist[id] = 0; frontier.push(id); }
  const step = 1 / (1 << sim.level);
  while (frontier.length) {
    const next = [];
    for (const id of frontier) {
      const i = id % cols, j = (id / cols) | 0;
      for (let dj = -1; dj <= 1; dj++) {
        const jj = j + dj;
        if (jj < 0 || jj >= rows) continue;
        for (let di = -1; di <= 1; di++) {
          const m = jj * cols + ((i + di + cols) % cols);
          const nd = seaDist[id] + (di && dj ? 1.414 : 1) * step;
          if (nd < seaDist[m]) { seaDist[m] = nd; next.push(m); }
        }
      }
    }
    frontier = next;
  }
  for (let id = 0; id < n; id++) if (seaDist[id] === Infinity) seaDist[id] = 99;

  // Seasonal swing per cell (the part that does not depend on altitude).
  const swing = new Float32Array(n);
  for (let id = 0; id < n; id++) {
    const lat = Math.abs(latitude(py[id]));
    const base = 3 + 30 * Math.sin((lat * Math.PI) / 180);
    const inland = height[id] < 0 ? 0.35 : 0.5 + 0.9 * Math.min(1, seaDist[id] / 6);
    swing[id] = base * inland * p.seasonality;
  }
  sim.seaDist = seaDist;
  sim.swing = swing;
  sim.globalTemp = p.globalTemp;
  sim.tempSpread = p.tempSpread;
  return sim;
}

// { mean, warm, cold } in degrees C at (x, y) seen at level L. Sea surface uses sea level.
const out = { mean: 0, warm: 0, cold: 0 };
export function temperatureAt(world, x, y, L, h = heightAt(world, x, y, L)) {
  const sim = world.sim;
  const lat = latitude(Math.min(NY, Math.max(0, y)));
  // Spread scales the curve about its midpoint (1.5 C), so poles and equator move apart or
  // together; the offset then moves everything.
  const sl = 1.5 + (seaLevelMean(lat) - 1.5) * sim.tempSpread;
  const mean = sl + sim.globalTemp - LAPSE * Math.max(0, h);
  const sw = simFieldAt(sim, sim.swing, x, y);
  out.mean = mean;
  out.warm = mean + sw / 2;
  out.cold = mean - sw / 2;
  return out;
}

// Colour for a temperature in degrees C: purple-blue cold, white at freezing, yellow-red hot.
const STOPS = [[-40, [70, 40, 120]], [-20, [60, 90, 190]], [-5, [140, 190, 235]], [0, [235, 240, 245]],
  [10, [170, 215, 140]], [20, [245, 215, 90]], [30, [230, 120, 50]], [40, [170, 30, 40]]];
export function temperatureColor(t) {
  if (t <= STOPS[0][0]) return STOPS[0][1];
  for (let i = 1; i < STOPS.length; i++) {
    const [b, cb] = STOPS[i];
    if (t <= b) {
      const [a, ca] = STOPS[i - 1];
      const f = (t - a) / (b - a);
      return [ca[0] + (cb[0] - ca[0]) * f, ca[1] + (cb[1] - ca[1]) * f, ca[2] + (cb[2] - ca[2]) * f];
    }
  }
  return STOPS[STOPS.length - 1][1];
}


// Prevailing surface wind (yearly mean) on the simulation level, stored as map-direction
// components in m/s: windX east (+x), windY south (+y, since map y runs north to south).
//
// 1. The three circulation cells per hemisphere give the belts: trade winds from the east
//    toward the equator (0-30), westerlies toward the pole (30-60), polar easterlies (60-90),
//    with calm belts between them (doldrums, horse latitudes).
// 2. Land slows wind by friction.
// 3. Mountains block it: the part of the wind blowing up a steep slope is taken away, and a
//    few smoothing passes let the flow find its way around the range instead.
// Not modelled yet: pressure systems from land/sea heating (monsoons need seasons with an
// axial tilt), and anything above the surface.
export function simulateWind(world) {
  const sim = world.sim;
  const { cols, rows, py, height } = sim;
  const n = cols * rows;
  const s = 1 / (1 << sim.level);
  const wx = new Float32Array(n), wy = new Float32Array(n);
  for (let id = 0; id < n; id++) {
    const lat = latitude(py[id]);
    const t = Math.abs(lat) * Math.PI / 180, hemi = lat >= 0 ? 1 : -1;
    // Zonal (east +): easterly trades, westerlies, polar easterlies; zero at 30 and 60.
    let u = t < Math.PI / 6 ? -6 * Math.cos(3 * t) : -Math.sin(6 * t) * (t < Math.PI / 3 ? 8 : 4);
    // Meridional (north +): toward the equator in the trades and polar easterlies,
    // toward the pole in the westerlies.
    const v = -hemi * Math.sin(6 * t) * 2.5;
    const f = height[id] < 0 ? 1 : 0.7; // friction over land
    wx[id] = u * f;
    wy[id] = -v * f;
  }
  // Uphill unit direction and blocking strength per cell, from land heights.
  const gx = new Float32Array(n), gy = new Float32Array(n), block = new Float32Array(n);
  const H = (i, j) => Math.max(0, height[Math.min(rows - 1, Math.max(0, j)) * cols + ((i + cols) % cols)]);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const id = j * cols + i;
      const dx = (H(i + 1, j) - H(i - 1, j)) / 2, dy = (H(i, j + 1) - H(i, j - 1)) / 2;
      const len = Math.hypot(dx, dy);
      if (len < 1) continue;
      gx[id] = dx / len; gy[id] = dy / len;
      block[id] = Math.min(0.95, len / 1200); // metres of rise per cell
    }
  }
  const deflect = () => {
    for (let id = 0; id < n; id++) {
      const d = wx[id] * gx[id] + wy[id] * gy[id];
      if (d > 0) { wx[id] -= gx[id] * d * block[id]; wy[id] -= gy[id] * d * block[id]; }
    }
  };
  deflect();
  const ax = new Float32Array(n), ay = new Float32Array(n);
  for (let pass = 0; pass < 6; pass++) {
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const id = j * cols + i;
        let sx = wx[id] * 2, sy = wy[id] * 2, c = 2;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const jj = j + dj;
          if (jj < 0 || jj >= rows) continue;
          const m = jj * cols + ((i + di + cols) % cols);
          sx += wx[m]; sy += wy[m]; c++;
        }
        ax[id] = sx / c; ay[id] = sy / c;
      }
    }
    wx.set(ax); wy.set(ay);
    deflect();
  }
  sim.windX = wx;
  sim.windY = wy;
  return sim;
}

// Wind at (x, y) in m/s, map directions. Shared object.
const wind = { x: 0, y: 0, speed: 0 };
export function windAt(world, x, y) {
  const sim = world.sim;
  wind.x = simFieldAt(sim, sim.windX, x, y);
  wind.y = simFieldAt(sim, sim.windY, x, y);
  wind.speed = Math.hypot(wind.x, wind.y);
  return wind;
}

// Compass name of where the wind comes FROM (the meteorological convention).
const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export function windFrom(w) {
  // Coming from the opposite of where it blows; north is -y.
  const a = Math.atan2(-w.x, w.y); // angle from north, clockwise, of the source direction
  return POINTS[(Math.round((a * 180 / Math.PI + 360) / 45)) % 8];
}
