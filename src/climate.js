// Temperature on the simulation level, and at any point.
//
// Annual mean: a latitude curve at sea level (warm equator, cold poles), minus a lapse rate
// with altitude. Seasonal swing (warmest minus coldest month): grows with latitude and with
// distance from the sea, since water evens temperatures out, and scales with the axial tilt.
// Warm and cold ocean currents (ocean.js) add their anomaly near the sea.
//
// Time of year: every seasonal field is kept for the two solstice halves (northern summer,
// southern summer); any day blends them by a seasonal factor s from -1 to 1.

import { NY } from './plates.js';
import { simFieldAt, heightAt } from './elevation.js';

export const CLIMATE_DEFAULTS = {
  globalTemp: 0,   // offset: degrees C added everywhere
  tempSpread: 1,   // range: multiplier on the equator-to-pole difference
  axialTilt: 23.5, // degrees; sets how strong the seasons are (0 = none, Earth 23.5)
  spin: 1,         // 1 = turns eastward like Earth, -1 = westward: flips the Coriolis effect
};
const EARTH_TILT = 23.5;

const LAPSE = 6.5 / 1000; // degrees C per metre

// East-west length of a map unit relative to a north-south one at latitude lat: the map is
// read as equirectangular, so it shrinks toward the poles. Floored so the last rows stay sane.
export function xScale(lat, floor = 0.15) {
  return Math.max(floor, Math.cos((lat * Math.PI) / 180));
}

// Latitude in degrees for a map y (naive rectangle: y = 0 north pole, NY south pole).
export function latitude(y) {
  return (0.5 - y / NY) * 180;
}

// Sea-level annual mean by latitude: about 27 C at the equator, 20 C at 30 degrees, -24 C at
// the poles (close to Earth's zonal means).
function seaLevelMean(lat) {
  return -24 + 51 * Math.cos((lat * Math.PI) / 180);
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
          const cs = xScale(latitude(py[id]));
          const nd = seaDist[id] + Math.hypot(di * cs, dj) * step;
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
    const base = (3 + 30 * Math.sin((lat * Math.PI) / 180)) * (p.axialTilt / EARTH_TILT);
    const inland = height[id] < 0 ? 0.35 : 0.5 + 0.9 * Math.min(1, seaDist[id] / 6);
    swing[id] = base * inland;
  }
  sim.seaDist = seaDist;
  sim.swing = swing;
  sim.globalTemp = p.globalTemp;
  sim.tempSpread = p.tempSpread;
  sim.axialTilt = p.axialTilt;
  sim.spin = p.spin;
  return sim;
}

// Annual mean in degrees C at latitude lat and height h (sea surface for h < 0).
function meanTemp(sim, lat, h) {
  // Spread scales the curve about its midpoint (1.5 C), so poles and equator move apart or
  // together; the offset then moves everything.
  const sl = 1.5 + (seaLevelMean(lat) - 1.5) * sim.tempSpread;
  return sl + sim.globalTemp - LAPSE * Math.max(0, h);
}

// Seasonal factor for a normalised time of year t (0 = 1 January, 1 = the next): +1 at the
// height of northern summer (mid July, a month after the solstice, as temperatures lag the sun),
// -1 at the height of southern summer (mid January).
export function seasonOf(t) {
  return -Math.cos(2 * Math.PI * (t - 0.04));
}

// Temperature of simulation cell id at seasonal factor s (sea surface for sea cells).
export function cellTemp(sim, id, s) {
  const lat = latitude(sim.py[id]);
  return meanTemp(sim, lat, sim.height[id]) + (sim.currentHeat ? sim.currentHeat[id] : 0)
    + (lat >= 0 ? 1 : -1) * s * sim.swing[id] / 2;
}

// Sets the time of year: blends the seasonal fields into the 'time' entries that views of
// "now" read. Cheap; no simulation is rerun.
export function setTimeOfYear(world, t) {
  const sim = world.sim;
  const s = seasonOf(t);
  sim.season = s;
  const blend = (year, north, south) => {
    const r = new Float32Array(year.length);
    for (let i = 0; i < r.length; i++) r[i] = year[i] + s * (north[i] - south[i]) / 2;
    return r;
  };
  const w = sim.wind;
  w.time = [blend(w.wind[0], w.windN[0], w.windS[0]), blend(w.wind[1], w.windN[1], w.windS[1])];
  if (sim.rain) sim.rain.time = blend(sim.rain.year, sim.rain.north, sim.rain.south);
}

// { mean, warm, cold, now } in degrees C at (x, y) seen at level L; now is at the time of year
// set by setTimeOfYear. Sea surface uses sea level.
const out = { mean: 0, warm: 0, cold: 0, now: 0 };
export function temperatureAt(world, x, y, L, h = heightAt(world, x, y, L)) {
  const sim = world.sim;
  const lat = latitude(Math.min(NY, Math.max(0, y)));
  // Warm and cold ocean currents shift the sea surface and the coast near it.
  const mean = meanTemp(sim, lat, h) + (sim.currentHeat ? simFieldAt(sim, sim.currentHeat, x, y) : 0);
  const sw = simFieldAt(sim, sim.swing, x, y);
  out.mean = mean;
  out.warm = mean + sw / 2;
  out.cold = mean - sw / 2;
  out.now = mean + (lat >= 0 ? 1 : -1) * (sim.season || 0) * sw / 2;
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


// Surface wind on the simulation level for each half of the year, plus the yearly mean.
// Components in m/s, map directions: x east (+x), y south (+y, map y runs north to south).
//
// 1. The three circulation cells per hemisphere give the belts: trade winds toward the
//    equator (0-30), westerlies toward the pole (30-60), polar easterlies (60-90), with calm
//    belts between. The whole pattern follows the sun toward the summer hemisphere. Which way
//    the belts blow east-west comes from the planet's spin: turning westward flips them.
// 2. Heating: land warmer than the rest of its latitude draws air in (a thermal low), land
//    colder pushes it out (a high). The Coriolis effect turns that flow to the right in the
//    north and to the left in the south (mirrored when the spin is reversed). This is what
//    makes monsoons and the curved flow round continents.
// 3. Land slows wind by friction.
// 4. Mountains block it: the part blowing up a steep slope is removed, and a few smoothing
//    passes let the flow find its way round the range.

export function simulateWind(world) {
  const sim = world.sim;
  const { cols, rows, px, py, height } = sim;
  const n = cols * rows;
  const spin = sim.spin >= 0 ? 1 : -1;

  // Uphill unit direction and blocking strength per cell, from land heights.
  const gx = new Float32Array(n), gy = new Float32Array(n), block = new Float32Array(n);
  const H = (i, j) => Math.max(0, height[Math.min(rows - 1, Math.max(0, j)) * cols + ((i + cols) % cols)]);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const id = j * cols + i;
      const dx = (H(i + 1, j) - H(i - 1, j)) / 2 / xScale(latitude(py[id])), dy = (H(i, j + 1) - H(i, j - 1)) / 2;
      const len = Math.hypot(dx, dy);
      if (len < 1) continue;
      gx[id] = dx / len; gy[id] = dy / len;
      block[id] = Math.min(0.95, len / 1200); // metres of rise per cell
    }
  }

  const season = (s) => {
    const wx = new Float32Array(n), wy = new Float32Array(n);
    // Seasonal heating this half of the year (s = 1: northern summer) as departure from the
    // mean of its latitude row, smoothed to continental scale. Reduced to sea level (no lapse
    // rate), so a high plateau is not read as a cold high; it is the land/sea contrast.
    const A = new Float32Array(n);
    for (let j = 0; j < rows; j++) {
      let sum = 0;
      for (let i = 0; i < cols; i++) {
        const id = j * cols + i, lat = latitude(py[id]);
        A[id] = (lat >= 0 ? 1 : -1) * s * sim.swing[id] / 2;
        sum += A[id];
      }
      const m = sum / cols;
      for (let i = 0; i < cols; i++) A[j * cols + i] -= m;
    }
    blur(A, cols, rows, 4, 2);
    const shift = s * sim.axialTilt * 0.4; // degrees the belts follow the sun
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const id = j * cols + i;
        const lat = latitude(py[id]);
        const le = Math.max(-90, Math.min(90, lat - shift));
        const t = Math.abs(le) * Math.PI / 180, hemi = le >= 0 ? 1 : -1;
        // Zonal (east +): trades, westerlies, polar easterlies; zero at 30 and 60.
        const u = spin * (t < Math.PI / 6 ? -6 * Math.cos(3 * t) : -Math.sin(6 * t) * (t < Math.PI / 3 ? 8 : 4));
        // Meridional (north +): toward the equator in the trades and polar easterlies.
        const v = -hemi * Math.sin(6 * t) * 2.5;
        let x = u, y = -v;
        // Thermal flow: toward warm, turned by Coriolis (none at the equator).
        const ax = (A[j * cols + (i + 1) % cols] - A[j * cols + (i + cols - 1) % cols]) / 2 / xScale(lat);
        const ay = (A[Math.min(rows - 1, j + 1) * cols + i] - A[Math.max(0, j - 1) * cols + i]) / 2;
        // Right turn in map coordinates (y down) is a positive rotation.
        const th = spin * (lat >= 0 ? 1 : -1) * 0.9 * Math.min(1, Math.abs(lat) / 20);
        const c = Math.cos(th), sn = Math.sin(th);
        x += THERMAL * (ax * c - ay * sn);
        y += THERMAL * (ax * sn + ay * c);
        const f = height[id] < 0 ? 1 : 0.7; // friction over land
        wx[id] = x * f;
        wy[id] = y * f;
      }
    }
    smoothAround(wx, wy);
    return [wx, wy];
  };

  const deflect = (wx, wy) => {
    for (let id = 0; id < n; id++) {
      const d = wx[id] * gx[id] + wy[id] * gy[id];
      if (d > 0) { wx[id] -= gx[id] * d * block[id]; wy[id] -= gy[id] * d * block[id]; }
    }
  };
  const smoothAround = (wx, wy) => {
    deflect(wx, wy);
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
      deflect(wx, wy);
    }
  };

  const north = season(1), south = season(-1);
  const year = [new Float32Array(n), new Float32Array(n)];
  for (let id = 0; id < n; id++) {
    year[0][id] = (north[0][id] + south[0][id]) / 2;
    year[1][id] = (north[1][id] + south[1][id]) / 2;
  }
  sim.wind = { wind: year, windN: north, windS: south };
  return sim;
}

const THERMAL = 12; // m/s per (degree C per simulation cell) of smoothed temperature gradient

// Box blur in place, wrapping in x, clamped in y.
function blur(a, cols, rows, r, passes) {
  const t = new Float32Array(a.length);
  for (let p = 0; p < passes; p++) {
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        let sum = 0;
        for (let d = -r; d <= r; d++) sum += a[j * cols + ((i + d + cols) % cols)];
        t[j * cols + i] = sum / (2 * r + 1);
      }
    }
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        let sum = 0;
        for (let d = -r; d <= r; d++) sum += t[Math.min(rows - 1, Math.max(0, j + d)) * cols + i];
        a[j * cols + i] = sum / (2 * r + 1);
      }
    }
  }
}

// Wind at (x, y) in m/s, map directions, for 'wind' (yearly), 'windN', 'windS' or 'time' (the
// time of year set). Shared object.
const wind = { x: 0, y: 0, speed: 0 };
export function windAt(world, x, y, which = 'wind') {
  const f = world.sim.wind[which];
  wind.x = simFieldAt(world.sim, f[0], x, y);
  wind.y = simFieldAt(world.sim, f[1], x, y);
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
