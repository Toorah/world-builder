import { DEFAULTS as TERRAIN_DEFAULTS } from './terrain.js';
import {
  PLATE_DEFAULTS, generateWorld, plateAt, nearestCell,
  NX, NY, MAX_LEVEL, levelForZoom, TILE, TILE_UNITS0,
} from './plates.js';
import { TileLayer } from './tiles.js';
import { simulateElevation, heightAt, simCellAt, ELEVATION_DEFAULTS, isSea, simFieldAt } from './elevation.js';
import { simulateTemperature, temperatureAt, simulateWind, windAt, windFrom, setTimeOfYear } from './climate.js';
import { simulateRain, rainAt } from './rain.js';
import { zoneAt, zoneName } from './biomes.js';
import { simulateHydrology, RIVER_MIN, lakeAt } from './hydro.js';
import { attachRivers, drawRivers } from './rivers.js';
import { waterColor } from './terrainColor.js';
import { elevationColor } from './worldRender.js';
import { simulateCurrents, currentAt } from './ocean.js';
import { hashString, mulberry32 } from './noise.js';
import { renderHeightmap } from './render.js';
import { MapView } from './view.js';

// kind: 'world' = whole-planet plate map (wraps left-right), 'region' = block heightmap.
const DEFAULTS = {
  kind: 'world', worldView: 'elevation', worldSea: 0, mountainHeight: 1, globalTemp: 0, tempSpread: 1, axialTilt: 23.5, spin: 1, yearTime: 0, sliderSeed: '',
  ...TERRAIN_DEFAULTS, ...PLATE_DEFAULTS, continental: ELEVATION_DEFAULTS.continental,
  landmasses: ELEVATION_DEFAULTS.landmasses,
};

// Ranges a seed picks slider values from (the rest keep their values).
const SEEDED = {
  plates: [8, 24, 1], continental: [0.25, 0.5, 0.05], landmasses: [2, 9, 1],
  sizeVariation: [0.2, 0.9, 0.05], plateRoughness: [0.3, 0.9, 0.05], mountainHeight: [0.7, 1.4, 0.05],
  water: [0.2, 0.45, 0.01], mountains: [0.2, 1.1, 0.05], scale: [400, 1100, 10], warp: [0.3, 1, 0.05],
};

// Slider seed: its own seed, off (empty) by default. When set, it picks the seeded sliders'
// values; the world seed never touches them.
function applySeedToSliders() {
  if (!params.sliderSeed) return;
  const rand = mulberry32(hashString(`${params.sliderSeed}#sliders`));
  for (const [k, [lo, hi, step]] of Object.entries(SEEDED)) {
    params[k] = Number((lo + Math.round((rand() * (hi - lo)) / step) * step).toFixed(4));
  }
  for (const el of document.querySelectorAll('[data-param]')) {
    el.value = params[el.dataset.param];
    el.dispatchEvent(new Event('input'));
  }
}

const $ = (id) => document.getElementById(id);

// Normalised time of year (0 = 1 January) as a date, e.g. "15 Jul".
function dateOf(t) {
  return new Date(2001, 0, 1 + Math.round(t * 364)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

// Slider definitions: id, label, min, max, step, format, map kind.
const SLIDERS = [
  ['yearTime', 'Time of year', 0, 1, 1 / 52, dateOf, 'world'], // first: it is moved most
  ['plates', 'Plates', 3, 40, 1, (v) => String(v), 'world'],
  ['continental', 'Continental crust', 0.05, 0.9, 0.05, (v) => `${Math.round(v * 100)}%`, 'world'],
  ['landmasses', 'Landmasses', 1, 12, 1, (v) => String(v), 'world'],
  ['sizeVariation', 'Size variation', 0, 1, 0.05, (v) => v.toFixed(2), 'world'],
  ['plateRoughness', 'Border roughness', 0, 1.5, 0.05, (v) => v.toFixed(2), 'world'],
  ['worldSea', 'Sea level', -2000, 2000, 50, (v) => `${v > 0 ? '+' : ''}${v} m`, 'world'],
  ['mountainHeight', 'Mountain height', 0, 2, 0.05, (v) => v.toFixed(2), 'world'],
  ['globalTemp', 'Global temperature', -15, 15, 0.5, (v) => `${v > 0 ? '+' : ''}${v} °C`, 'world'],
  ['tempSpread', 'Equator–pole range', 0.3, 2, 0.05, (v) => `${v.toFixed(2)}×`, 'world'],
  ['axialTilt', 'Axial tilt (seasons)', 0, 45, 0.5, (v) => `${v}°`, 'world'],
  ['spin', 'Spin', -1, 1, 2, (v) => (v > 0 ? 'eastward, like Earth' : 'westward'), 'world'],
  ['water', 'Water', 0, 0.8, 0.01, (v) => `${Math.round(v * 100)}%`],
  ['mountains', 'Mountains', 0, 1.5, 0.05, (v) => v.toFixed(2)],
  ['scale', 'Landform size', 150, 2000, 10, (v) => `${v} blocks`],
  ['roughness', 'Roughness', 0.3, 0.7, 0.01, (v) => v.toFixed(2)],
  ['warp', 'Warp', 0, 1.5, 0.05, (v) => v.toFixed(2)],
  ['gullies', 'Gullies', 0, 3, 0.05, (v) => (v === 0 ? 'off' : v.toFixed(2))],
  ['gullySize', 'Gully size', 0.3, 3, 0.05, (v) => v.toFixed(2)],
  ['detail', 'Gully detail', 0.5, 3, 0.05, (v) => v.toFixed(2)],
  ['erosion', 'Water erosion', 0, 6, 0.25, (v) => (v === 0 ? 'off' : v.toFixed(2))],
  ['lowlands', 'Flat lowlands', 0.7, 3, 0.05, (v) => v.toFixed(2)],
  ['seaLevel', 'Sea level Y', 0, 128, 1, (v) => String(v)],
  ['maxY', 'Highest peak Y', 80, 319, 1, (v) => String(v)],
  ['minY', 'Deepest sea Y', -60, 60, 1, (v) => String(v)],
];

let params = readHash();
let map = null;
let world = null;
let mapParams = null;
let mode = 'relief';
let worker = null;
let jobId = 0;
let marker = null;

// Screen area hidden by the header and the open settings panel, so Fit frames the visible part.
function insets() {
  const bar = $('bar').getBoundingClientRect();
  const panel = $('panel').getBoundingClientRect();
  const side = window.innerWidth >= 900;
  const open = document.body.classList.contains('panel-open');
  return {
    top: bar.bottom,
    right: side && open ? panel.width : 0,
    bottom: side ? 0 : window.innerHeight - panel.top,
  };
}

const view = new MapView($('map'), {
  insets,
  onTap: (x, y) => {
    marker = { x, y };
    view.setMarker(marker);
    showInfo();
  },
});
// Level of detail shown, with the cell size it means (level 0: 64 cells round a 40,000 km
// equator, so ~625 km; each level halves it).
view.onPaint = () => {
  const el = $('lod');
  if (params.kind !== 'world' || !world) { el.textContent = ''; return; }
  const L = shownLevel(), km = 40000 / (NX << L);
  el.textContent = `LOD ${L} · ${km >= 10 ? Math.round(km) : km.toFixed(1)} km cells`;
};

function readHash() {
  const p = { ...DEFAULTS };
  const q = new URLSearchParams(location.hash.slice(1));
  for (const [k, v] of q) {
    if (!(k in DEFAULTS)) continue;
    p[k] = typeof DEFAULTS[k] === 'number' ? Number(v) : v;
  }
  return p;
}

function writeHash() {
  const q = new URLSearchParams();
  for (const k of Object.keys(DEFAULTS)) if (params[k] !== DEFAULTS[k]) q.set(k, params[k]);
  history.replaceState(null, '', `#${q}`);
}

function buildControls() {
  const box = $('sliders');
  for (const [id, label, min, max, step, fmt, kind = 'region'] of SLIDERS) {
    const row = document.createElement('label');
    row.className = 'row';
    row.dataset.kind = kind;
    row.innerHTML = `<span>${label}</span><output></output><input type="range" min="${min}" max="${max}" step="${step}">`;
    const input = row.querySelector('input');
    const out = row.querySelector('output');
    input.value = params[id];
    out.textContent = fmt(params[id]);
    input.addEventListener('input', () => (out.textContent = fmt(Number(input.value))));
    input.addEventListener('change', () => {
      params[id] = Number(input.value);
      if (id === 'yearTime') return changeTimeOfYear();
      regenerate();
    });
    input.dataset.param = id;
    if (id === 'yearTime') {
      row.classList.add('time');
      const play = document.createElement('button');
      play.id = 'play';
      play.type = 'button';
      play.textContent = '▶';
      play.title = 'Animate the time of year';
      play.addEventListener('click', (e) => { e.preventDefault(); togglePlay(); });
      row.insertBefore(play, input);
    }
    box.appendChild(row);
  }

  $('seed').value = params.seed;
  $('seed').addEventListener('change', () => {
    params.seed = $('seed').value.trim() || 'seed';
    regenerate();
  });
  $('dice').addEventListener('click', () => {
    params.seed = Math.random().toString(36).slice(2, 8);
    $('seed').value = params.seed;
    regenerate();
  });
  $('sliderSeed').value = params.sliderSeed;
  $('sliderSeed').addEventListener('change', () => {
    params.sliderSeed = $('sliderSeed').value.trim();
    applySeedToSliders();
    regenerate();
  });
  $('sliderDice').addEventListener('click', () => {
    params.sliderSeed = Math.random().toString(36).slice(2, 8);
    $('sliderSeed').value = params.sliderSeed;
    applySeedToSliders();
    regenerate();
  });
  $('kind').value = params.kind;
  $('kind').addEventListener('change', () => {
    params.kind = $('kind').value;
    marker = null;
    view.setMarker(null);
    showKind();
    regenerate();
  });
  $('size').value = String(params.size);
  $('size').addEventListener('change', () => {
    params.size = Number($('size').value);
    regenerate();
  });
  showKind();
  $('mode').addEventListener('click', () => {
    mode = mode === 'relief' ? 'height' : 'relief';
    $('mode').textContent = mode === 'relief' ? 'Relief' : 'Height';
    paint(true);
  });
  $('fit').addEventListener('click', () => view.fit());
  if (![...$('worldView').options].some((o) => o.value === params.worldView)) params.worldView = 'elevation';
  $('worldView').value = params.worldView;
  $('worldView').addEventListener('change', () => {
    params.worldView = $('worldView').value;
    writeHash();
    if (!world) return;
    world.view = params.worldView;
    tileLayer.setWorld(world);
    paintWorld(true);
  });
  $('reset').addEventListener('click', () => {
    params = { ...DEFAULTS, seed: params.seed, size: params.size, kind: params.kind };
    for (const el of document.querySelectorAll('[data-param]')) {
      el.value = params[el.dataset.param];
      el.dispatchEvent(new Event('input'));
    }
    regenerate();
  });
  $('download').addEventListener('click', download);
  $('toggle').addEventListener('click', () => document.body.classList.toggle('panel-open'));
}

// Show only the controls that apply to the current map kind.
function showKind() {
  for (const el of document.querySelectorAll('[data-kind]')) el.hidden = el.dataset.kind !== params.kind;
  for (const o of $('size').options) {
    const n = Number(o.value);
    o.textContent = params.kind === 'world' ? `${n} × ${n / 2}` : `${n} × ${n}`;
  }
  $('toggle').textContent = params.kind === 'world' ? 'World' : 'Terrain';
}

let tileLayer = null;

// Time of year needs no new simulation: the seasonal fields are blended and the views that
// show "now" are redrawn.
function changeTimeOfYear() {
  writeHash();
  if (!world) return;
  setTimeOfYear(world, params.yearTime);
  if (world.view.endsWith('Now')) {
    tileLayer.setTime(world);
    view.draw();
  }
  showInfo();
}

// Animation: a week per step, the next step once the screen has caught up (so a slow device
// plays slower instead of falling behind), and no faster than STEP_MS.
const STEP_MS = 120;
let playing = false;
function togglePlay() {
  playing = !playing;
  $('play').textContent = playing ? '❚❚' : '▶';
  if (!playing || !world) return;
  // Starting on a view that does not change with the season: show its "now" version.
  const now = { temp: 'tempNow', tempWarm: 'tempNow', tempCold: 'tempNow', wind: 'windNow', rain: 'rainNow', elevation: 'terrainNow' }[world.view];
  if (now) {
    $('worldView').value = now;
    $('worldView').dispatchEvent(new Event('change'));
  }
  let last = 0;
  const tick = () => {
    if (!playing || !world || params.kind !== 'world') { playing = false; $('play').textContent = '▶'; return; }
    if (tileLayer.idle() && performance.now() - last >= STEP_MS) {
      last = performance.now();
      params.yearTime = Number(((params.yearTime + 1 / 52) % 1).toFixed(4));
      const input = document.querySelector('[data-param="yearTime"]');
      input.value = params.yearTime;
      input.dispatchEvent(new Event('input'));
      changeTimeOfYear();
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function regenerate() {
  writeHash();
  if (params.kind === 'world') return regenerateWorld();
  if (worker) worker.terminate(); // a newer request supersedes a running one
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const id = ++jobId;
  const snapshot = { ...params };
  $('progress').hidden = false;
  setProgress('Shaping', 0);
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.id !== id) return;
    if (m.type === 'progress') {
      if (m.stage === 'plates') setProgress('Placing plates', m.f);
      else if (m.stage === 'shape') setProgress('Shaping', m.f * 0.25);
      else if (m.stage === 'gullies') setProgress('Carving gullies', 0.25 + m.f * 0.5);
      else if (m.stage === 'erosion') setProgress('Water erosion', 0.75 + m.f * 0.25);
    } else if (m.type === 'done') {
      const keepView = mapParams && mapParams.size === snapshot.size && mapParams.kind === snapshot.kind;
      map = m.map || null;
      world = m.world || null;
      mapParams = snapshot;
      $('progress').hidden = true;
      $('timing').textContent = `${(m.ms / 1000).toFixed(1)} s`;
      paint(keepView);
      showInfo();
      worker.terminate();
      worker = null;
    }
  };
  worker.onerror = (e) => {
    $('progress').hidden = true;
    $('info').textContent = `Generation failed: ${e.message}`;
  };
  worker.postMessage({ id, params: snapshot });
}

function setProgress(label, f) {
  $('progress-label').textContent = label;
  $('progress-bar').style.width = `${Math.round(f * 100)}%`;
}

async function paint(keepView) {
  if (world) return paintWorld(keepView);
  const n = mapParams.size;
  const px = renderHeightmap(map, n, mapParams.seaLevel, mode);
  const img = new ImageData(px, n, n);
  const bmp = await createImageBitmap(img);
  view.wrapX = false;
  view.overlay = null;
  view.setImage(bmp, n, n, keepView);
}

// The world map is cheap to generate (the plates live on 64 x 32 cells); the cost is in the
// tiles, which workers render on demand for whatever is on screen.
function regenerateWorld() {
  if (worker) worker.terminate();
  worker = null;
  const t0 = performance.now();
  const keepView = mapParams && mapParams.kind === 'world';
  world = generateWorld(params);
  simulateElevation(world, {
    seaLevel: params.worldSea, mountainHeight: params.mountainHeight,
    continental: params.continental, landmasses: params.landmasses,
  });
  simulateTemperature(world, {
    globalTemp: params.globalTemp, tempSpread: params.tempSpread, axialTilt: params.axialTilt, spin: params.spin,
  });
  simulateWind(world);
  simulateCurrents(world);
  simulateRain(world);
  simulateHydrology(world);
  attachRivers(world);
  setTimeOfYear(world, params.yearTime);
  world.view = params.worldView;
  map = null;
  mapParams = { ...params };
  if (!tileLayer) tileLayer = new TileLayer(() => view.draw());
  tileLayer.setWorld(world);
  $('progress').hidden = true;
  $('timing').textContent = `${Math.round(performance.now() - t0)} ms`;
  paintWorld(keepView);
  showInfo();
}

function paintWorld(keepView) {
  const { plates } = world;
  document.querySelector('.legend').hidden = world.view !== 'plates';
  view.wrapX = true;
  // Motion arrows at each plate's centre, drawn in screen space so they stay crisp.
  view.overlay = world.view.startsWith('wind') ? windArrows : world.view === 'currents' ? currentArrows
    : RIVER_VIEWS.has(world.view) ? riverLines : world.view !== 'plates' ? null : (ctx, ox, oy, s) => {
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    const len = Math.min(60, Math.max(22, NX * s * 0.035));
    for (const pl of plates) {
      if (!pl.area) continue;
      const x = ox + pl.cx * s, y = oy + pl.cy * s;
      const ex = x + pl.vx * len, ey = y + pl.vy * len;
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      const a = Math.atan2(ey - y, ex - x);
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - 7 * Math.cos(a - 0.5), ey - 7 * Math.sin(a - 0.5));
      ctx.lineTo(ex - 7 * Math.cos(a + 0.5), ey - 7 * Math.sin(a + 0.5));
      ctx.closePath();
      ctx.fill();
    }
  };
  view.setTiles({ layer: tileLayer, spec: { TILE, TILE_UNITS0, maxZ: MAX_LEVEL } }, NX, NY, keepView);
}

// Flow arrows on a grid fixed to the map (so they do not swim while panning), spaced about
// 44 px apart at any zoom; length grows with speed up to `full`. `sample(x, y)` returns
// { x, y, speed } or null to skip; `colour(sample)` picks one of a few stroke colours.
function flowArrows(ctx, ox, oy, s, sample, full, colour) {
  const dpr = window.devicePixelRatio || 1;
  const W = ctx.canvas.width / dpr, Hh = ctx.canvas.height / dpr;
  const step = Math.pow(2, Math.round(Math.log2(44 / s)));
  const gap = step * s;
  const x0 = Math.max(0, Math.floor(-ox / s / step)), x1 = Math.min(NX / step, Math.ceil((W - ox) / s / step));
  const y0 = Math.max(0, Math.floor(-oy / s / step)), y1 = Math.min(NY / step, Math.ceil((Hh - oy) / s / step));
  const paths = new Map(); // colour -> Path2D
  for (let gy = y0; gy < y1; gy++) {
    for (let gx = x0; gx < x1; gx++) {
      const x = (gx + 0.5) * step, y = (gy + 0.5) * step;
      const w = sample(x, y);
      if (!w || w.speed < full * 0.04) continue;
      const c = colour(w);
      if (!paths.has(c)) paths.set(c, new Path2D());
      const p = paths.get(c);
      const len = gap * 0.75 * Math.min(1, w.speed / full);
      const dx = (w.x / w.speed) * len, dy = (w.y / w.speed) * len;
      const cx = ox + x * s, cy = oy + y * s;
      const sx = cx - dx / 2, sy = cy - dy / 2, ex = cx + dx / 2, ey = cy + dy / 2;
      const a = Math.atan2(dy, dx), hl = Math.min(6, len * 0.4);
      p.moveTo(sx, sy); p.lineTo(ex, ey);
      p.moveTo(ex - hl * Math.cos(a - 0.5), ey - hl * Math.sin(a - 0.5));
      p.lineTo(ex, ey);
      p.lineTo(ex - hl * Math.cos(a + 0.5), ey - hl * Math.sin(a + 0.5));
    }
  }
  ctx.lineCap = 'round';
  for (const [c, p] of paths) {
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.lineWidth = 3.6;
    ctx.stroke(p);
    ctx.strokeStyle = c;
    ctx.lineWidth = 1.6;
    ctx.stroke(p);
  }
}

// Rivers (built once per world in rivers.js, drawn in screen space).
const RIVER_VIEWS = new Set(['elevation', 'terrainNow']);
const rgb = (c) => `rgb(${c.map(Math.round).join(',')})`;
function riverLines(ctx, ox, oy, s) {
  const terrain = world.view === 'terrainNow';
  const L = shownLevel();
  // Judged at the cell that is drawn there, so a river stops exactly where water is shown
  // and fades into the colour that water is drawn in.
  const at = (x, y) => {
    const c = nearestCell(x, y, L, world.seed);
    const h = heightAt(world, c.x, c.y, L);
    if (isSea(world, c.x, c.y, h)) return -h;
    return lakeAt(world, c.x, c.y) ? simFieldAt(world.sim, world.sim.lakeDepth, c.x, c.y) : -1;
  };
  drawRivers(ctx, ox, oy, s, world.rivers, (d) => rgb(terrain ? waterColor(d) : elevationColor(-d)), L,
    (x, y) => at(x, y) >= 0, (x, y) => Math.max(0, at(x, y)));
}

function windArrows(ctx, ox, oy, s) {
  flowArrows(ctx, ox, oy, s, (x, y) => windAt(world, x, y, world.view === 'windNow' ? 'time' : 'wind'), 8, () => 'rgba(255,255,255,0.95)');
}

// Ocean currents, red where they carry warm water poleward, blue where cold water flows
// toward the equator.
function currentArrows(ctx, ox, oy, s) {
  flowArrows(ctx, ox, oy, s, (x, y) => (world.sim.ocean[simCellAt(world, x, y)] ? currentAt(world, x, y) : null), 0.6,
    (c) => (c.heat > 1 ? 'rgb(255,130,100)' : c.heat < -1 ? 'rgb(120,200,255)' : 'rgba(255,255,255,0.95)'));
}

// Cell level currently shown, matching the view's tile choice.
function shownLevel() {
  const dpr = window.devicePixelRatio || 1;
  return levelForZoom(Math.max(0, Math.min(MAX_LEVEL, Math.round(Math.log2((view.scale * dpr * TILE_UNITS0) / TILE)))));
}

function showInfo() {
  if (world) {
    const { plates } = world;
    if (!marker) {
      $('info').textContent = `${plates.length} plates · tap a plate`;
      return;
    }
    const L = shownLevel();
    const pl = plates[plateAt(world, marker.x, marker.y, L)];
    const h = Math.round(heightAt(world, marker.x, marker.y, L));
    const sea = isSea(world, marker.x, marker.y, h);
    const where = sea ? `${-h} m deep` : h < 0 ? `${h} m (below sea level)` : `${h} m`;
    const crust = world.sim.crust[simCellAt(world, marker.x, marker.y)] ? 'continental' : 'oceanic';
    const t = temperatureAt(world, marker.x, marker.y, L, h);
    const c = (v) => `${Math.round(v)}°`;
    if (world.view === 'zones') {
      const z = !sea ? zoneAt(world, marker.x, marker.y, L, h) : null;
      $('info').textContent = z ? `${where} · ${z} ${zoneName(z)} · ${c(t.cold)} to ${c(t.warm)} C · ${Math.round(rainAt(world, marker.x, marker.y))} mm`
        : `${where} · sea`;
    } else if (world.view === 'rain') {
      $('info').textContent = `${where} · rain ${Math.round(rainAt(world, marker.x, marker.y))} mm a year`;
    } else if (world.view === 'rainNow') {
      $('info').textContent = `${where} · rain ${Math.round(rainAt(world, marker.x, marker.y, 'time') / 12)} mm a month around ${dateOf(params.yearTime)}`;
    } else if (world.view === 'tempNow') {
      $('info').textContent = `${where} · ${c(t.now)} C around ${dateOf(params.yearTime)} · mean ${c(t.mean)}`;
    } else if (world.view === 'currents') {
      const cu = currentAt(world, marker.x, marker.y);
      const heat = Math.abs(cu.heat) < 0.5 ? '' : ` · ${cu.heat > 0 ? 'warm' : 'cold'}, ${cu.heat > 0 ? '+' : ''}${Math.round(cu.heat)}°`;
      $('info').textContent = !sea ? `${where} · land${heat ? `${heat} from the sea` : ''}`
        : `${where} · current ${cu.speed.toFixed(2)} m/s toward ${toward(cu)}${heat}`;
    } else if (world.view.startsWith('wind')) {
      const w = windAt(world, marker.x, marker.y, world.view === 'windNow' ? 'time' : 'wind');
      $('info').textContent = w.speed < 0.3 ? `${where} · calm`
        : `${where} · wind from ${windFrom(w)}, ${w.speed.toFixed(1)} m/s`;
    } else if (world.view.startsWith('temp')) {
      $('info').textContent = `${where} · mean ${c(t.mean)} C · warmest ${c(t.warm)} · coldest ${c(t.cold)}`;
    } else {
      const cell = simCellAt(world, marker.x, marker.y);
      const lake = world.sim.lakeType[cell];
      const f = world.sim.flow[cell];
      const water = sea ? '' : lake ? ` · ${lake === 2 ? 'salt' : 'fresh'} lake` : f >= RIVER_MIN ? ` · river ~${Math.round(f / 10) * 10} m³/s` : '';
      $('info').textContent = world.view === 'terrainNow'
        ? `${where}${water}${sea ? '' : ` · ${zoneName(zoneAt(world, marker.x, marker.y, L, h))}`} · ${c(t.now)} C around ${dateOf(params.yearTime)}`
        : `${where}${water} · ${c(t.mean)} C · plate ${pl.id + 1}, ${crust} crust · L${L}`;
    }
    return;
  }
  if (!map) return;
  const n = mapParams.size;
  if (!marker || marker.x >= n || marker.y >= n) {
    $('info').textContent = `${n} × ${n} blocks · tap for height`;
    return;
  }
  const y = Math.floor(map[marker.y * n + marker.x]);
  const water = y < mapParams.seaLevel ? ` · water ${mapParams.seaLevel - y} deep` : '';
  $('info').textContent = `X ${marker.x}  Z ${marker.y}  ·  Y ${y}${water}`;
}

// Compass name of where a flow is heading (currents are named by where they go).
function toward(f) {
  const a = Math.atan2(f.x, -f.y);
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((a * 180 / Math.PI + 360) / 45) % 8];
}

// Greyscale PNG, pixel value = surface Y (clamped to 0..255), one pixel per block.
function download() {
  if (!map) return; // heightmaps only for now
  const n = mapParams.size;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  c.getContext('2d').putImageData(new ImageData(renderHeightmap(map, n, mapParams.seaLevel, 'height'), n, n), 0, 0);
  c.toBlob((blob) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `heightmap-${mapParams.seed}-${n}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
}

buildControls();
regenerate();
