// Heightmap generation. Pure functions, no DOM: runs in the worker and under Node for tests.
// Output is a Float32Array of Minecraft Y values, one cell per block.

import { hashString, mulberry32, makeSimplex2, fbm, ridged } from './noise.js';
import { erode } from './erosion.js';
import { erosionFilter, FILTER_DEFAULTS } from './erosionFilter.js';

export const DEFAULTS = {
  seed: 'tavern',
  size: 1024,       // blocks per side
  scale: 700,       // size of the largest landforms, in blocks
  water: 0.3,       // fraction of the map below sea level
  mountains: 0.6,   // 0 = rolling hills only, 1 = big ranges
  roughness: 0.5,   // fBm gain
  warp: 0.6,        // domain warp strength
  gullies: 1,       // erosion filter strength (0 = off)
  gullySize: 1,     // erosion filter scale
  detail: 1.5,      // erosion filter detail: lower keeps small gullies to steep slopes
  erosion: 0,       // droplet erosion, droplets per 3 cells (0 = off)
  seaLevel: 63,
  minY: 20,
  maxY: 200,
  lowlands: 1.6,    // >1 flattens land near the coast, steepens peaks
};

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// Value at fraction q of the sorted values (sampled, good enough for a threshold).
function quantile(arr, q) {
  const step = Math.max(1, Math.floor(arr.length / 65536));
  const s = [];
  for (let i = 0; i < arr.length; i += step) s.push(arr[i]);
  s.sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * s.length)))];
}

function blur3(map, n) {
  const out = new Float32Array(map.length);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let sum = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= n) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= n) continue;
          const w = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
          sum += map[yy * n + xx] * w;
          c += w;
        }
      }
      out[y * n + x] = sum / c;
    }
  }
  map.set(out);
}

// Runs Rune Skovbo Johansen's erosion filter over the Y map. Positions and heights are both
// converted to one "filter unit" (3 landform sizes, matching the space the filter was tuned in),
// so slopes stay in real block terms.
// Our 1.0 for the gullies and gully size sliders, as fractions of the filter's own defaults
// (which suit a whole mountain range, too coarse at Minecraft scale).
const GULLY_STRENGTH = 0.5;
const GULLY_SCALE = 0.3;

function applyErosionFilter(map, n, p, ox, oy, onProgress) {
  const unit = 3 * p.scale; // blocks per filter unit
  const scale = FILTER_DEFAULTS.scale * GULLY_SCALE * p.gullySize;
  // Every block up to 1024 maps; every 2nd block (interpolated) above, where it gets slow.
  const FILTER_STEP = n > 1024 ? 2 : 1;
  const periodBlocks = scale * unit;
  const octaves = Math.max(2, Math.min(8, Math.floor(Math.log2(periodBlocks / 8)) + 1));
  const o = { ...FILTER_DEFAULTS, strength: FILTER_DEFAULTS.strength * GULLY_STRENGTH * p.gullies, scale, octaves, detail: p.detail };
  const span = Math.max(1, p.maxY - p.seaLevel);

  const cn = Math.floor((n - 1) / FILTER_STEP) + 2; // coarse samples per side, covers n-1
  const delta = new Float32Array(cn * cn);
  const out = new Float64Array(5);
  const at = (x, y) => map[Math.min(n - 1, Math.max(0, y)) * n + Math.min(n - 1, Math.max(0, x))];
  for (let cy = 0; cy < cn; cy++) {
    const y = Math.min(n - 1, cy * FILTER_STEP);
    for (let cx = 0; cx < cn; cx++) {
      const x = Math.min(n - 1, cx * FILTER_STEP);
      const h = at(x, y);
      const sx = (at(x + 1, y) - at(x - 1, y)) / 2; // dimensionless, same in any unit
      const sy = (at(x, y + 1) - at(x, y - 1)) / 2;
      // -1 at the coast, 1 at the highest peak.
      const fade = Math.max(-1, ((h - p.seaLevel) / span) * 2 - 1);
      erosionFilter((x + ox) / unit, (y + oy) / unit, h / unit, sx, sy, fade, o, out);
      // Offset by the negated fade target, as the filter's demo allows: raises valleys and
      // lowers peaks, which keeps the coastline and the highest peaks roughly where they were.
      delta[cy * cn + cx] = (out[0] - fade * out[3]) * unit;
    }
    if ((cy & 15) === 0) onProgress(cy / cn);
  }
  for (let y = 0; y < n; y++) {
    const fy = y / FILTER_STEP, y0 = Math.floor(fy), ty = fy - y0;
    for (let x = 0; x < n; x++) {
      const fx = x / FILTER_STEP, x0 = Math.floor(fx), tx = fx - x0;
      const i = y0 * cn + x0;
      const a = delta[i] + (delta[i + 1] - delta[i]) * tx;
      const b = delta[i + cn] + (delta[i + cn + 1] - delta[i + cn]) * tx;
      const j = y * n + x;
      // Under the sea the filter only deepens; it never raises the floor into islands.
      // Taper to nothing at the shoreline so the coast keeps its beaches instead of a cliff,
      // and under the sea only ever deepen, never raise the floor into islands.
      const d = a + (b - a) * ty;
      const above = map[j] - p.seaLevel;
      map[j] += above >= 0 ? d * Math.min(1, above / 12) : Math.min(0, d);
    }
  }
}

export function generate(params, onProgress = () => {}) {
  const p = { ...DEFAULTS, ...params };
  const n = p.size | 0;
  const seed = hashString(String(p.seed));
  const rand = mulberry32(seed);
  const nBase = makeSimplex2(rand);
  const nWarpX = makeSimplex2(rand);
  const nWarpY = makeSimplex2(rand);
  const nMask = makeSimplex2(rand);
  const nRidge = makeSimplex2(rand);

  // Fixed world offset per seed so the map is not centred on a noise lattice point.
  const ox = rand() * 10000, oy = rand() * 10000;
  const s = p.scale;
  const warpAmp = p.warp * s * 0.3;
  const raw = new Float32Array(n * n);
  // The erosion filter adds the fine detail and needs smooth input to read slope directions from.
  const baseOct = p.gullies > 0 ? 4 : 7;
  const ridgeOct = p.gullies > 0 ? 3 : 6;

  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const wx = x + ox, wy = y + oy;
      // Domain warp: bends coastlines and ranges so they stop looking like blobs.
      const qx = fbm(nWarpX, wx / (s * 1.5), wy / (s * 1.5), 3);
      const qy = fbm(nWarpY, wx / (s * 1.5), wy / (s * 1.5), 3);
      const px = wx + warpAmp * qx;
      const py = wy + warpAmp * qy;

      const base = fbm(nBase, px / s, py / s, baseOct, 2, p.roughness);
      // Where mountain ranges are allowed: large, smooth mask.
      const m = smoothstep(-0.05, 0.45, fbm(nMask, px / (s * 1.6), py / (s * 1.6), 3));
      const r = ridged(nRidge, px / (s * 0.5), py / (s * 0.5), ridgeOct, 2, 0.5);
      // Ranges only rise on land-ish ground so they do not stand up out of deep sea.
      const land = smoothstep(-0.2, 0.2, base);
      raw[y * n + x] = base + p.mountains * m * land * r * 1.4;
    }
    if ((y & 31) === 0) onProgress('shape', y / n);
  }

  // Sea level from the requested water fraction, then map to Minecraft Y.
  const hs = quantile(raw, p.water);
  let hmin = Infinity, hmax = -Infinity;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] < hmin) hmin = raw[i];
    if (raw[i] > hmax) hmax = raw[i];
  }
  const map = new Float32Array(n * n);
  const up = p.maxY - p.seaLevel;
  const down = p.seaLevel - p.minY;
  for (let i = 0; i < raw.length; i++) {
    const h = raw[i];
    if (h >= hs) {
      const t = hmax > hs ? (h - hs) / (hmax - hs) : 0;
      map[i] = p.seaLevel + 0.5 + Math.pow(t, p.lowlands) * up;
    } else {
      const t = hs > hmin ? (hs - h) / (hs - hmin) : 0;
      map[i] = p.seaLevel + 0.5 - Math.pow(t, 0.6) * down;
    }
  }

  if (p.gullies > 0) applyErosionFilter(map, n, p, ox, oy, (f) => onProgress('gullies', f));

  if (p.erosion > 0) {
    const droplets = Math.floor((n * n * p.erosion) / 3);
    erode(map, n, droplets, mulberry32(seed ^ 0x9e3779b9), { stopBelow: p.seaLevel }, (f) => onProgress('erosion', f), p.minY);
    blur3(map, n);
  }
  onProgress('done', 1);
  return map;
}
