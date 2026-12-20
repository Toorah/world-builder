import { DEFAULTS } from './terrain.js';
import { renderHeightmap } from './render.js';
import { MapView } from './view.js';

const $ = (id) => document.getElementById(id);

// Slider definitions: id, label, min, max, step, format.
const SLIDERS = [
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
  for (const [id, label, min, max, step, fmt] of SLIDERS) {
    const row = document.createElement('label');
    row.className = 'row';
    row.innerHTML = `<span>${label}</span><output></output><input type="range" min="${min}" max="${max}" step="${step}">`;
    const input = row.querySelector('input');
    const out = row.querySelector('output');
    input.value = params[id];
    out.textContent = fmt(params[id]);
    input.addEventListener('input', () => (out.textContent = fmt(Number(input.value))));
    input.addEventListener('change', () => {
      params[id] = Number(input.value);
      regenerate();
    });
    input.dataset.param = id;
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
  $('size').value = String(params.size);
  $('size').addEventListener('change', () => {
    params.size = Number($('size').value);
    regenerate();
  });
  $('mode').addEventListener('click', () => {
    mode = mode === 'relief' ? 'height' : 'relief';
    $('mode').textContent = mode === 'relief' ? 'Relief' : 'Height';
    paint(true);
  });
  $('fit').addEventListener('click', () => view.fit());
  $('reset').addEventListener('click', () => {
    params = { ...DEFAULTS, seed: params.seed, size: params.size };
    for (const el of document.querySelectorAll('[data-param]')) {
      el.value = params[el.dataset.param];
      el.dispatchEvent(new Event('input'));
    }
    regenerate();
  });
  $('download').addEventListener('click', download);
  $('toggle').addEventListener('click', () => document.body.classList.toggle('panel-open'));
}

function regenerate() {
  writeHash();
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
      if (m.stage === 'shape') setProgress('Shaping', m.f * 0.25);
      else if (m.stage === 'gullies') setProgress('Carving gullies', 0.25 + m.f * 0.5);
      else if (m.stage === 'erosion') setProgress('Water erosion', 0.75 + m.f * 0.25);
    } else if (m.type === 'done') {
      const keepView = mapParams && mapParams.size === snapshot.size;
      map = m.map;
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
  const n = mapParams.size;
  const px = renderHeightmap(map, n, mapParams.seaLevel, mode);
  const img = new ImageData(px, n, n);
  const bmp = await createImageBitmap(img);
  view.setImage(bmp, n, n, keepView);
}

function showInfo() {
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

// Greyscale PNG, pixel value = surface Y (clamped to 0..255), one pixel per block.
function download() {
  if (!map) return;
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
