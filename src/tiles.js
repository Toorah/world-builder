// Tile cache and worker pool for the world map. Tiles are rendered off the main thread and
// cached per (z, tx, ty); only tiles currently on screen are queued, newest view first.

import { TILE } from './plates.js';

const MAX_CACHED = 400;

export class TileLayer {
  constructor(onTile) {
    this.onTile = onTile;
    this.cache = new Map(); // key -> ImageBitmap, in least-recently-used order
    this.gens = new Map();  // key -> generation the cached tile was drawn for
    this.pending = new Set();
    this.queue = [];
    this.gen = 0;
    this.world = null;
    const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
    this.workers = [];
    for (let i = 0; i < n; i++) {
      const w = new Worker(new URL('./tileWorker.js', import.meta.url), { type: 'module' });
      w.busy = false;
      w.onmessage = (e) => this.done(w, e.data);
      w.onerror = (e) => console.error('tile worker:', e.message);
      this.workers.push(w);
    }
  }

  // A new time of year: only the time fields change. Tiles already drawn stay on screen
  // until their replacement arrives (no blank frames while animating).
  setTime(world) {
    this.gen++;
    this.world = world;
    this.pending.clear();
    this.queue = [];
    const sim = world.sim;
    const time = { season: sim.season, wind: sim.wind.time, rain: sim.rain.time };
    for (const w of this.workers) w.postMessage({ type: 'time', time, gen: this.gen });
  }

  // Whether a cached tile was drawn for the current state (false: stale, shown until redrawn).
  fresh(z, tx, ty) {
    return this.gens.get(this.key(z, tx, ty)) === this.gen;
  }

  setWorld(world) {
    this.gen++;
    this.world = world;
    for (const b of this.cache.values()) b.close?.();
    this.cache.clear();
    this.gens.clear();
    this.pending.clear();
    this.queue = [];
    // Functions do not cross to a worker; each worker rebuilds the rivers from the simulation.
    const plain = { ...world, carve: undefined, rivers: undefined };
    for (const w of this.workers) w.postMessage({ type: 'world', world: plain, gen: this.gen });
  }

  key(z, tx, ty) { return `${z}/${tx}/${ty}`; }

  // Nothing queued or rendering.
  idle() { return !this.queue.length && !this.pending.size; }

  // Cached tile or undefined; marks it recently used.
  get(z, tx, ty) {
    const k = this.key(z, tx, ty);
    const b = this.cache.get(k);
    if (b) {
      this.cache.delete(k);
      this.cache.set(k, b);
    }
    return b;
  }

  // Replace the queue with the tiles the view wants now (in order of preference).
  want(list) {
    this.queue = list.filter(([z, tx, ty]) => {
      const k = this.key(z, tx, ty);
      return !this.fresh(z, tx, ty) && !this.pending.has(k);
    });
    this.pump();
  }

  pump() {
    for (const w of this.workers) {
      if (w.busy || !this.queue.length) continue;
      const [z, tx, ty] = this.queue.shift();
      const key = this.key(z, tx, ty);
      this.pending.add(key);
      w.busy = true;
      w.postMessage({ gen: this.gen, key, z, tx, ty });
    }
  }

  async done(w, m) {
    w.busy = false;
    this.pending.delete(m.key);
    if (m.px && m.gen === this.gen) {
      const bmp = await createImageBitmap(new ImageData(m.px, TILE, TILE));
      if (m.gen === this.gen) {
        this.cache.get(m.key)?.close?.();
        this.cache.delete(m.key);
        this.cache.set(m.key, bmp);
        this.gens.set(m.key, m.gen);
        while (this.cache.size > MAX_CACHED) {
          const oldest = this.cache.keys().next().value;
          this.cache.get(oldest).close?.();
          this.cache.delete(oldest);
          this.gens.delete(oldest);
        }
        this.onTile();
      }
    }
    this.pump();
  }
}
