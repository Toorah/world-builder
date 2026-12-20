// Tile cache and worker pool for the world map. Tiles are rendered off the main thread and
// cached per (z, tx, ty); only tiles currently on screen are queued, newest view first.

import { TILE } from './plates.js';

const MAX_CACHED = 400;

export class TileLayer {
  constructor(onTile) {
    this.onTile = onTile;
    this.cache = new Map(); // key -> ImageBitmap, in least-recently-used order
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

  setWorld(world) {
    this.gen++;
    this.world = world;
    for (const b of this.cache.values()) b.close?.();
    this.cache.clear();
    this.pending.clear();
    this.queue = [];
    for (const w of this.workers) w.postMessage({ type: 'world', world, gen: this.gen });
  }

  key(z, tx, ty) { return `${z}/${tx}/${ty}`; }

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
      return !this.cache.has(k) && !this.pending.has(k);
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
        this.cache.set(m.key, bmp);
        while (this.cache.size > MAX_CACHED) {
          const oldest = this.cache.keys().next().value;
          this.cache.get(oldest).close?.();
          this.cache.delete(oldest);
        }
        this.onTile();
      }
    }
    this.pump();
  }
}
