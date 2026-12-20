import { generate } from './terrain.js';

self.onmessage = (e) => {
  const { id, params } = e.data;
  const t0 = performance.now();
  const map = generate(params, (stage, f) => self.postMessage({ id, type: 'progress', stage, f }));
  self.postMessage({ id, type: 'done', map, ms: performance.now() - t0 }, [map.buffer]);
};
