import { generate } from './terrain.js';
import { generatePlates } from './plates.js';

self.onmessage = (e) => {
  const { id, params } = e.data;
  const t0 = performance.now();
  const progress = (stage, f) => self.postMessage({ id, type: 'progress', stage, f });
  if (params.kind === 'world') {
    const world = generatePlates(params, progress);
    self.postMessage({ id, type: 'done', world, ms: performance.now() - t0 }, [world.plateOf.buffer, world.boundary.buffer]);
  } else {
    const map = generate(params, progress);
    self.postMessage({ id, type: 'done', map, ms: performance.now() - t0 }, [map.buffer]);
  }
};
