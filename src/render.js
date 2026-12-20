// Heightmap -> RGBA pixels. Pure, shared by the page and the Node preview script.

function lerp(a, b, t) { return a + (b - a) * t; }
function mix(c1, c2, t) { return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)]; }

// Elevation bands above sea level, in blocks.
const LAND = [
  [0, [214, 200, 150]],   // beach
  [3, [118, 160, 82]],    // lowland grass
  [30, [86, 132, 64]],
  [60, [110, 122, 78]],   // upland
  [95, [128, 118, 104]],  // rock
  [125, [150, 146, 142]],
  [140, [240, 242, 246]], // snow
];

function landColor(above) {
  for (let i = 1; i < LAND.length; i++) {
    if (above < LAND[i][0]) {
      const [a, ca] = LAND[i - 1];
      const [b, cb] = LAND[i];
      return mix(ca, cb, (above - a) / (b - a));
    }
  }
  return LAND[LAND.length - 1][1];
}

// mode: 'relief' (colour + hillshade) | 'height' (grey, pixel value = Y clamped 0..255)
export function renderHeightmap(map, n, seaLevel, mode = 'relief', out = null) {
  const px = out || new Uint8ClampedArray(n * n * 4);
  if (mode === 'height') {
    for (let i = 0; i < n * n; i++) {
      const v = Math.max(0, Math.min(255, Math.floor(map[i])));
      px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = v;
      px[i * 4 + 3] = 255;
    }
    return px;
  }

  // Light from the north-west, 45 degrees up.
  const lx = -0.5, ly = -0.5, lz = 0.7071;
  for (let y = 0; y < n; y++) {
    const y0 = y > 0 ? y - 1 : y, y1 = y < n - 1 ? y + 1 : y;
    for (let x = 0; x < n; x++) {
      const x0 = x > 0 ? x - 1 : x, x1 = x < n - 1 ? x + 1 : x;
      const i = y * n + x;
      const h = Math.floor(map[i]);
      const gx = (map[y * n + x1] - map[y * n + x0]) / (x1 - x0);
      const gy = (map[y1 * n + x] - map[y0 * n + x]) / (y1 - y0);
      let c;
      let shade = 1;
      if (h < seaLevel) {
        const depth = seaLevel - map[i];
        c = mix([70, 140, 190], [18, 48, 100], Math.min(1, depth / 30));
      } else {
        const slope = Math.sqrt(gx * gx + gy * gy);
        c = landColor(h - seaLevel);
        // Cliffs read as rock whatever their height.
        if (slope > 1.2 && h - seaLevel > 2) c = mix(c, [120, 112, 104], Math.min(1, (slope - 1.2) / 1.5));
        // Lambert shading with a normal from the gradient (1 cell = 1 block, so it is to scale).
        const inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
        const dot = (-gx * lx - gy * ly + lz) * inv;
        shade = 0.45 + 0.75 * Math.max(0, dot);
      }
      const o = i * 4;
      px[o] = c[0] * shade;
      px[o + 1] = c[1] * shade;
      px[o + 2] = c[2] * shade;
      px[o + 3] = 255;
    }
  }
  return px;
}
