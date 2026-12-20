// Climate zones: the Köppen-Geiger classification (thresholds as in Peel, Finlayson and
// McMahon 2007), from the warmest and coldest month, the yearly mean temperature and the rain
// of the two halves of the year. Each zone also gets the vegetation it usually carries, which
// is what "biome" means here.
//
// Monthly values come from the two half-year states, which are the extremes of the seasonal
// cycle: the driest month is the drier half's rate, the wettest the wetter half's.

import { temperatureAt } from './climate.js';
import { rainAt } from './rain.js';
import { heightAt } from './elevation.js';
import { NY } from './plates.js';

export const ZONES = {
  Af: ['Tropical rainforest', [0, 0, 255]],
  Am: ['Tropical monsoon forest', [0, 120, 255]],
  Aw: ['Tropical savanna', [70, 170, 250]],
  BWh: ['Hot desert', [255, 0, 0]],
  BWk: ['Cold desert', [255, 150, 150]],
  BSh: ['Hot steppe', [245, 165, 0]],
  BSk: ['Cold steppe', [255, 220, 100]],
  Csa: ['Mediterranean, hot summer', [255, 255, 0]],
  Csb: ['Mediterranean, warm summer', [200, 200, 0]],
  Csc: ['Mediterranean, cool summer', [150, 150, 0]],
  Cwa: ['Humid subtropical, dry winter', [150, 255, 150]],
  Cwb: ['Subtropical highland, dry winter', [100, 200, 100]],
  Cwc: ['Cold subtropical highland', [50, 150, 50]],
  Cfa: ['Humid subtropical', [200, 255, 80]],
  Cfb: ['Oceanic', [100, 255, 80]],
  Cfc: ['Subpolar oceanic', [50, 200, 0]],
  Dsa: ['Continental, hot dry summer', [255, 0, 255]],
  Dsb: ['Continental, warm dry summer', [200, 0, 200]],
  Dsc: ['Subarctic, dry summer', [150, 50, 150]],
  Dsd: ['Subarctic, dry summer, severe winter', [150, 100, 150]],
  Dwa: ['Continental, hot summer, dry winter', [170, 175, 255]],
  Dwb: ['Continental, warm summer, dry winter', [90, 120, 220]],
  Dwc: ['Subarctic, dry winter', [75, 80, 180]],
  Dwd: ['Subarctic, dry severe winter', [50, 0, 135]],
  Dfa: ['Humid continental, hot summer', [0, 255, 255]],
  Dfb: ['Humid continental, warm summer', [55, 200, 255]],
  Dfc: ['Subarctic (taiga)', [0, 125, 125]],
  Dfd: ['Subarctic, severe winter (taiga)', [0, 70, 95]],
  ET: ['Tundra', [178, 178, 178]],
  EF: ['Ice cap', [102, 102, 102]],
};

// Months a year above t degrees, for a cosine cycle between cold and warm.
function monthsAbove(t, warm, cold) {
  if (warm <= t) return 0;
  if (cold >= t) return 12;
  const mean = (warm + cold) / 2, amp = (warm - cold) / 2;
  return (Math.acos((t - mean) / amp) / Math.PI) * 12;
}

// Köppen code at (x, y) seen at level L (land; the sea has none).
export function zoneAt(world, x, y, L, h = heightAt(world, x, y, L)) {
  const { mean, warm, cold } = temperatureAt(world, x, y, L, h);
  const north = rainAt(world, x, y, 'north'), south = rainAt(world, x, y, 'south');
  const nh = y < NY / 2;
  // Rates in mm a year during each half: the half-year totals are half of them.
  const summer = nh ? north : south, winter = nh ? south : north;
  const map = (summer + winter) / 2;
  if (warm < 10) return warm > 0 ? 'ET' : 'EF';

  const share = summer / Math.max(1e-6, summer + winter);
  const pth = 2 * mean + (share >= 0.7 ? 28 : share <= 0.3 ? 0 : 14); // MAP below 10x this is arid
  if (map < 10 * pth) return (map < 5 * pth ? 'BW' : 'BS') + (mean >= 18 ? 'h' : 'k');

  const sDry = summer / 12, sWet = summer / 12, wDry = winter / 12, wWet = winter / 12;
  const dry = Math.min(sDry, wDry);
  if (cold >= 18) {
    if (dry >= 60) return 'Af';
    return dry >= 100 - map / 25 ? 'Am' : 'Aw';
  }
  const group = cold > 0 ? 'C' : 'D';
  let second = 'f';
  if (sDry < 40 && sDry < wWet / 3) second = 's';
  else if (wDry < sWet / 10) second = 'w';
  let third;
  if (warm >= 22) third = 'a';
  else if (monthsAbove(10, warm, cold) >= 4) third = 'b';
  else if (group === 'D' && cold < -38) third = 'd';
  else third = 'c';
  return group + second + third;
}

export function zoneColor(code) {
  return ZONES[code][1];
}
export function zoneName(code) {
  return ZONES[code][0];
}
