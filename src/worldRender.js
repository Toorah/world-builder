// Renders world map tiles: plates view or elevation view, one flat colour per cell of the
// level being shown, so the map reads as cells at every zoom.

import {
  NY, MAX_LEVEL, MIN_LEVEL, TILE, TILE_UNITS0, U32, hash, plateAt, cellHit, nearestCell,
  BOUNDARY_COLORS, plateColor,
} from './plates.js';
import { heightAt, simCellAt, simFieldAt, SIM_LEVEL, isSea } from './elevation.js';
import { temperatureAt, temperatureColor } from './climate.js';
import { rainAt, rainColor } from './rain.js';
import { zoneAt, zoneColor } from './biomes.js';
import { lakeAt } from './hydro.js';
import { terrainColor, waterColor, SALT_FLAT } from './terrainColor.js';

function lerp(a, b, t) { return a + (b - a) * t; }

// Elevation in metres -> colour (hypsometric tints).
const OCEAN = [[0, [120, 175, 205]], [-200, [80, 145, 195]], [-1500, [45, 95, 160]], [-4500, [22, 50, 105]], [-8000, [10, 22, 60]]];
const LAND = [[0, [92, 140, 80]], [300, [110, 152, 86]], [800, [150, 162, 98]], [1600, [176, 158, 112]], [2600, [148, 120, 98]], [3700, [178, 172, 168]], [4600, [245, 246, 250]]];
function ramp(stops, h, below) {
  for (let i = 1; i < stops.length; i++) {
    const [a, ca] = stops[i - 1], [b, cb] = stops[i];
    if (below ? h >= b : h <= b) {
      const t = (h - a) / (b - a);
      return [lerp(ca[0], cb[0], t), lerp(ca[1], cb[1], t), lerp(ca[2], cb[2], t)];
    }
  }
  return stops[stops.length - 1][1];
}
export function elevationColor(h) {
  return h < 0 ? ramp(OCEAN, h, true) : ramp(LAND, h, false);
}

export function renderTile(world, z, tx, ty) {
  const n = TILE + 2; // one extra pixel on every side, to find edges on the tile border
  const span = TILE_UNITS0 / (1 << z);
  const L = Math.max(MIN_LEVEL, Math.min(z, MAX_LEVEL));
  // Views drawn from elevation cells: relief, or a climate field with the relief shading on top.
  const field = {
    temp: 'mean', tempWarm: 'warm', tempCold: 'cold', tempNow: 'now',
    wind: 'wind', windNow: 'wind', currents: 'wind', rain: 'rain', rainNow: 'rain', zones: 'zones', terrainNow: 'terrain',
  }[world.view];
  const elevation = world.view === 'elevation' || !!field;
  const plate = new Uint16Array(n * n);
  const cell = new Float64Array(n * n);
  const crust = new Uint8Array(n * n);
  const shade = new Map(); // cell id -> [r, g, b] for the elevation view
  const s = 1 / (1 << L);
  for (let v = 0; v < n; v++) {
    const y = (ty + (v - 0.5) / TILE) * span;
    for (let u = 0; u < n; u++) {
      const x = (tx + (u - 0.5) / TILE) * span;
      const i = v * n + u;
      if (y < 0 || y >= NY) { plate[i] = 0xffff; cell[i] = -1; continue; }
      let id;
      if (elevation) {
        const c = nearestCell(x, y, L, world.seed);
        id = c.j * 1e7 + c.i;
        plate[i] = 0;
        if (!shade.has(id)) {
          // Height at the cell's point, lit by the slope across the cell.
          const cx = c.x, cy = c.y;
          const h = heightAt(world, cx, cy, L);
          const sea = isSea(world, cx, cy, h); // below sea level inland is dry land or a lake
          // Slope over at most a simulation cell, so zoomed-out cells are lit by the smooth
          // large-scale shape rather than by whatever noise their wide span happens to cross.
          const e = Math.min(s, 1 / (1 << SIM_LEVEL)) * 0.5;
          const hx = heightAt(world, cx + e, cy, L) - heightAt(world, cx - e, cy, L);
          const hy = heightAt(world, cx, cy + e, L) - heightAt(world, cx, cy - e, L);
          // Slope in metres per metre needs a map scale; use an exaggerated nominal one so
          // relief reads at every zoom (a cell's relief is drawn as if the cell were ~1 km wide
          // at the simulation level, scaled down with the cell).
          const k = 1 / (2 * e * 60000);
          const gx = sea ? 0 : hx * k, gy = sea ? 0 : hy * k;
          const lit = Math.max(0, (gx * 0.6 + gy * 0.6 + 0.6) / Math.sqrt(gx * gx + gy * gy + 1));
          let col, lake = 0;
          if (field === 'wind') {
            // Relief in muted colour, so the arrows drawn over it carry the wind.
            const e = elevationColor(sea ? h : Math.max(0, h)), g = (e[0] + e[1] + e[2]) / 3;
            col = [g * 0.45 + e[0] * 0.25, g * 0.45 + e[1] * 0.25, g * 0.45 + e[2] * 0.25 + 10];
          } else if (field === 'terrain') {
            lake = sea ? 0 : lakeAt(world, cx, cy);
            col = lake === 1 ? waterColor(simFieldAt(world.sim, world.sim.lakeDepth, cx, cy))
              : lake === 2 ? SALT_FLAT : terrainColor(world, cx, cy, L, h, sea);
          } else if (field === 'zones') {
            col = sea ? elevationColor(h).map((v) => v * 0.55 + 25) : zoneColor(zoneAt(world, cx, cy, L, h));
          } else if (field === 'rain') {
            col = rainColor(rainAt(world, cx, cy, world.view === 'rainNow' ? 'time' : 'year'));
            if (sea) col = [col[0] * 0.5 + 30, col[1] * 0.5 + 42, col[2] * 0.5 + 60];
          } else if (field) {
            col = temperatureColor(temperatureAt(world, cx, cy, L, h)[field]);
            // Sea muted towards slate so coastlines read; land keeps the full colour.
            if (sea) col = [col[0] * 0.5 + 30, col[1] * 0.5 + 42, col[2] * 0.5 + 60];
          } else {
            col = elevationColor(sea ? h : Math.max(0, h));
            lake = sea ? 0 : lakeAt(world, cx, cy);
            if (lake) col = lake === 2 ? [205, 215, 205] : elevationColor(-simFieldAt(world.sim, world.sim.lakeDepth, cx, cy));
          }
          const f = sea || lake ? 1 : 0.72 + 0.45 * lit;
          shade.set(id, [col[0] * f, col[1] * f, col[2] * f]);
        }
      } else {
        plate[i] = plateAt(world, x, y, L);
        id = cellHit.j * 1e7 + cellHit.i;
        crust[i] = world.sim.crust[simCellAt(world, x, y)];
      }
      cell[i] = id;
    }
  }

  const land = world.plates.map((pl) => plateColor(pl, false));
  const sea = world.plates.map((pl) => plateColor(pl, true));
  const px = new Uint8ClampedArray(TILE * TILE * 4);
  const other = (a, b) => (b !== a && b !== 0xffff ? b : -1);
  for (let v = 0; v < TILE; v++) {
    for (let u = 0; u < TILE; u++) {
      const i = (v + 1) * n + (u + 1);
      const o = (v * TILE + u) * 4;
      const a = plate[i];
      if (a === 0xffff) continue; // outside the map (above or below): transparent
      const ci = cell[i];
      const edge = cell[i + 1] !== ci || cell[i + n] !== ci;
      let c;
      if (elevation) {
        c = shade.get(ci);
        const e = edge ? 0.9 : 1;
        px[o] = c[0] * e; px[o + 1] = c[1] * e; px[o + 2] = c[2] * e;
      } else {
        // Plate border on both sides of the edge, so it is two pixels wide.
        let b = other(a, plate[i + 1]);
        if (b < 0) b = other(a, plate[i - 1]);
        if (b < 0) b = other(a, plate[i + n]);
        if (b < 0) b = other(a, plate[i - n]);
        if (b >= 0) {
          c = BOUNDARY_COLORS[world.btype[a * world.count + b]];
          px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2];
        } else {
          // Each cell slightly lighter or darker so cells read; cell edges darker still.
          const tint = 0.93 + 0.14 * (hash(ci % 1e7, Math.floor(ci / 1e7), L, 7) * U32);
          const e = edge ? 0.82 : 1;
          const base = crust[i] ? land[a] : sea[a];
          px[o] = base[0] * tint * e; px[o + 1] = base[1] * tint * e; px[o + 2] = base[2] * tint * e;
        }
      }
      px[o + 3] = 255;
    }
  }
  return px;
}
