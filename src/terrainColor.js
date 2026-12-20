// Natural colours, as the ground would look from orbit at the time of year set: vegetation
// from how wet the place is against how much could evaporate (desert, steppe, grass, forest),
// tinted by warmth (tropical, temperate, boreal), tundra and ice where summers are cold, bare
// rock high up, snow where it is freezing now, sea ice on freezing seas.

import { temperatureAt } from './climate.js';
import { rainAt } from './rain.js';

function mix(a, b, t) {
  t = Math.min(1, Math.max(0, t));
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const SAND_HOT = [212, 186, 140], SAND_COLD = [170, 158, 132];
const STEPPE_HOT = [170, 150, 95], STEPPE_COLD = [140, 135, 100];
const GRASS_HOT = [125, 128, 62], GRASS_COLD = [105, 120, 72];
const FOREST_TROPIC = [28, 72, 30], FOREST_TEMPERATE = [52, 88, 44], FOREST_BOREAL = [38, 60, 44];
const TUNDRA = [128, 122, 104], ICE = [236, 241, 246], SNOW = [244, 246, 250], ROCK = [118, 110, 102];
const SEA_ICE = [222, 230, 238];
export const SALT_FLAT = [222, 216, 200];

// Water colour by depth in metres, the same for sea, lakes and rivers, so a river mouth takes
// the colour of the shallow coast it runs into.
const WATER = [[0, [74, 138, 160]], [30, [50, 110, 146]], [200, [38, 92, 132]], [1500, [22, 52, 96]], [4000, [12, 26, 62]]];
export function waterColor(d) {
  for (let i = 1; i < WATER.length; i++) {
    const [b, cb] = WATER[i];
    if (d <= b) {
      const [a, ca] = WATER[i - 1];
      return mix(ca, cb, (d - a) / (b - a));
    }
  }
  return WATER[WATER.length - 1][1];
}

export function terrainColor(world, x, y, L, h, sea) {
  const t = temperatureAt(world, x, y, L, h);
  if (sea) {
    const c = waterColor(-h);
    return t.now < -1.8 ? mix(c, SEA_ICE, smooth(-1.8, -6, t.now)) : c;
  }
  const warm = t.warm, mean = t.mean;
  if (warm < 0) return ICE; // ice cap: never thaws
  const p = rainAt(world, x, y);
  const pet = Math.max(100, 300 + 30 * mean);
  const a = p / pet; // wetness: below ~0.2 desert, ~0.5 steppe, ~1 grass, wetter forest
  const hot = smooth(5, 20, mean);
  const sand = mix(SAND_COLD, SAND_HOT, hot);
  const steppe = mix(STEPPE_COLD, STEPPE_HOT, hot);
  const grass = mix(GRASS_COLD, GRASS_HOT, hot);
  const forest = mean > 18 ? mix(FOREST_TEMPERATE, FOREST_TROPIC, smooth(18, 24, mean))
    : mix(FOREST_BOREAL, FOREST_TEMPERATE, smooth(-2, 8, mean));
  let c = a < 0.2 ? mix(sand, steppe, smooth(0.08, 0.2, a))
    : a < 0.55 ? mix(steppe, grass, smooth(0.2, 0.55, a))
      : mix(grass, forest, smooth(0.55, 1.3, a));
  // Short cool summers: no trees (tundra), then ice.
  c = mix(c, TUNDRA, smooth(12, 8, warm));
  c = mix(c, ICE, smooth(3, 0, warm));
  // Bare rock above the tree and grass line (lower where it is colder).
  c = mix(c, ROCK, smooth(2200, 3600, h - 60 * Math.max(0, mean)) * 0.8);
  // Snow cover now: where it freezes, if any precipitation falls.
  if (t.now < 0 && p > 50) c = mix(c, SNOW, smooth(0, -6, t.now));
  return c;
}
