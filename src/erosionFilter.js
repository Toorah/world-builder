// Phacelle Noise and Advanced Terrain Erosion Filter, ported from GLSL to JavaScript.
//
// Phacelle Noise function copyright (c) 2025 Rune Skovbo Johansen
// Advanced Terrain Erosion Filter copyright (c) 2025 Rune Skovbo Johansen
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Source: https://www.shadertoy.com/view/wXcfWn
// Write-up: https://blog.runevision.com/2026/03/fast-and-gorgeous-erosion-filter.html
//
// The port keeps the algorithm as published; vectors are unrolled into scalars.

const TAU = 6.28318530717959;

function fract(x) { return x - Math.floor(x); }
function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
function mix(a, b, t) { return a + (b - a) * t; }

// hash from the shader's Common tab, returns components in [-1, 1].
function hashX(x, y) {
  const kx = 0.3183099, ky = 0.3678794;
  const ax = x * kx + ky, ay = y * ky + kx;
  const f = fract(ax * ay * (ax + ay));
  return -1 + 2 * fract(16 * kx * f);
}
function hashY(x, y) {
  const kx = 0.3183099, ky = 0.3678794;
  const ax = x * kx + ky, ay = y * ky + kx;
  const f = fract(ax * ay * (ax + ay));
  return -1 + 2 * fract(16 * ky * f);
}

// Returns [cos, sin, sideDirX, sideDirY] like the GLSL vec4.
const ph = new Float64Array(4);
function phacelleNoise(px, py, dirX, dirY, freq, offset, normalization) {
  const sideX = -dirY * freq * TAU;
  const sideY = dirX * freq * TAU;
  offset *= TAU;
  const ix = Math.floor(px), iy = Math.floor(py);
  const fx = px - ix, fy = py - iy;
  let cx = 0, cy = 0, wsum = 0;
  for (let i = -1; i <= 2; i++) {
    for (let j = -1; j <= 2; j++) {
      const gx = ix + i, gy = iy + j;
      const vx = fx - i - hashX(gx, gy) * 0.5;
      const vy = fy - j - hashY(gx, gy) * 0.5;
      let w = Math.exp(-(vx * vx + vy * vy) * 2) - 0.01111;
      if (w <= 0) continue;
      wsum += w;
      const wave = vx * sideX + vy * sideY + offset;
      cx += Math.cos(wave) * w;
      cy += Math.sin(wave) * w;
    }
  }
  cx /= wsum;
  cy /= wsum;
  const mag = Math.max(1 - normalization, Math.sqrt(cx * cx + cy * cy));
  ph[0] = cx / mag;
  ph[1] = cy / mag;
  ph[2] = sideX;
  ph[3] = sideY;
  return ph;
}

function powInv(t, power) { return 1 - Math.pow(1 - clamp01(t), power); }
function easeOut(t) { const v = 1 - clamp01(t); return 1 - v * v; }
function smoothStart(t, smoothing) {
  if (t >= smoothing) return t - 0.5 * smoothing;
  return (0.5 * t * t) / smoothing;
}

export const FILTER_DEFAULTS = {
  strength: 0.22,
  gullyWeight: 0.5,
  detail: 1.5,
  rounding: [0.1, 0.0, 0.1, 2.0], // ridges, creases, input multiplier, per-octave multiplier
  onset: [1.25, 1.25, 2.8, 1.5],
  assumedSlope: [0.7, 1.0],
  scale: 0.15,
  octaves: 5,
  lacunarity: 2,
  gain: 0.5,
  cellScale: 0.7,
  normalization: 0.5,
};

// p: point; h, sx, sy: input height and slope; fadeTarget: -1 at valleys .. 1 at peaks.
// Returns [heightDelta, slopeDeltaX, slopeDeltaY, magnitude, ridgeMap] in `out`.
export function erosionFilter(px, py, h, sx, sy, fadeTarget, o, out) {
  let strength = o.strength * o.scale;
  fadeTarget = Math.max(-1, Math.min(1, fadeTarget));
  const h0 = h, sx0 = sx, sy0 = sy;
  let freq = 1 / (o.scale * o.cellScale);
  const slopeLength = Math.max(Math.hypot(sx, sy), 1e-10);
  let magnitude = 0;
  let roundingMult = 1;
  const [rRidge, rCrease, rInput, rOctave] = o.rounding;
  const [onX, onY, onZ, onW] = o.onset;
  const roundingForInput = mix(rCrease, rRidge, clamp01(fadeTarget + 0.5)) * rInput;
  let combiMask = easeOut(smoothStart(slopeLength * onX, roundingForInput * onX));
  let ridgeMask = easeOut(slopeLength * onZ);
  let ridgeFade = fadeTarget;
  let gx = mix(sx, (sx / slopeLength) * o.assumedSlope[0], o.assumedSlope[1]);
  let gy = mix(sy, (sy / slopeLength) * o.assumedSlope[0], o.assumedSlope[1]);

  for (let i = 0; i < o.octaves; i++) {
    const gl = Math.hypot(gx, gy);
    const nx = gl > 1e-10 ? gx / gl : gx;
    const ny = gl > 1e-10 ? gy / gl : gy;
    const p = phacelleNoise(px * freq, py * freq, nx, ny, o.cellScale, 0.25, o.normalization);
    const dzx = p[2] * -freq, dzy = p[3] * -freq;
    const sloping = Math.abs(p[1]);
    const sgn = Math.sign(p[1]);
    gx += sgn * dzx * strength * o.gullyWeight;
    gy += sgn * dzy * strength * o.gullyWeight;

    // gullies: height p[0], slope p[1] * dz
    const gh = p[0], gsx = p[1] * dzx, gsy = p[1] * dzy;
    const fh = mix(fadeTarget, gh * o.gullyWeight, combiMask);
    const fsx = mix(0, gsx * o.gullyWeight, combiMask);
    const fsy = mix(0, gsy * o.gullyWeight, combiMask);
    h += fh * strength;
    sx += fsx * strength;
    sy += fsy * strength;
    magnitude += strength;
    fadeTarget = fh;

    const roundingForOctave = mix(rCrease, rRidge, clamp01(gh + 0.5)) * roundingMult;
    const newMask = easeOut(smoothStart(sloping * onY, roundingForOctave * onY));
    combiMask = powInv(combiMask, o.detail) * newMask;

    ridgeFade = mix(ridgeFade, gh, ridgeMask);
    ridgeMask *= easeOut(sloping * onW);

    strength *= o.gain;
    freq *= o.lacunarity;
    roundingMult *= rOctave;
  }
  out[0] = h - h0;
  out[1] = sx - sx0;
  out[2] = sy - sy0;
  out[3] = magnitude;
  out[4] = ridgeFade * (1 - ridgeMask);
  return out;
}
