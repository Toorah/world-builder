import { renderTile } from './worldRender.js';

let world = null;
let gen = -1;

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'world') {
    world = m.world;
    gen = m.gen;
    return;
  }
  if (m.type === 'time') {
    world.sim.season = m.time.season;
    world.sim.wind.time = m.time.wind;
    world.sim.rain.time = m.time.rain;
    gen = m.gen;
    return;
  }
  if (m.gen !== gen) {
    self.postMessage({ gen: m.gen, key: m.key, px: null }); // stale: free the slot
    return;
  }
  const px = renderTile(world, m.z, m.tx, m.ty);
  self.postMessage({ gen, key: m.key, px }, [px.buffer]);
};
