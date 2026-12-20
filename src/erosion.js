// Droplet-based hydraulic erosion (the particle model popularised by Hans Theobald Beyer's
// thesis and Sebastian Lague's "Coding Adventure: Hydraulic Erosion").
// Heights are in blocks, one cell per block, so slopes are real Minecraft slopes.

export const EROSION_DEFAULTS = {
  inertia: 0.05,        // how much a droplet keeps its direction
  capacity: 4,          // sediment capacity factor
  minCapacity: 0.01,
  erodeSpeed: 0.3,
  depositSpeed: 0.3,
  evaporate: 0.02,
  gravity: 4,
  lifetime: 48,
  radius: 3,
  maxErodePerStep: 2,   // blocks; stops a single fast droplet digging a well
  stopBelow: -Infinity, // a droplet that reaches this height (the sea) ends there
};

function makeBrush(radius) {
  const offs = [];
  const ws = [];
  let total = 0;
  const r = Math.ceil(radius);
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < radius) {
        const w = 1 - d / radius;
        offs.push([dx, dy]);
        ws.push(w);
        total += w;
      }
    }
  }
  return { offs, ws: ws.map((w) => w / total) };
}

// map: Float32Array of size*size heights, modified in place.
// floor: heights are never eroded below this (stops digging under the sea floor).
export function erode(map, size, droplets, rand, opts = {}, onProgress = null, floor = -Infinity) {
  const o = { ...EROSION_DEFAULTS, ...opts };
  const { offs, ws } = makeBrush(o.radius);
  const n = size;
  const reportEvery = Math.max(1, Math.floor(droplets / 50));

  // bilinear height and gradient at (x, y)
  function sample(x, y, out) {
    const cx = x | 0, cy = y | 0;
    const fx = x - cx, fy = y - cy;
    const i = cy * n + cx;
    const nw = map[i], ne = map[i + 1], sw = map[i + n], se = map[i + n + 1];
    out.gx = (ne - nw) * (1 - fy) + (se - sw) * fy;
    out.gy = (sw - nw) * (1 - fx) + (se - ne) * fx;
    out.h = nw * (1 - fx) * (1 - fy) + ne * fx * (1 - fy) + sw * (1 - fx) * fy + se * fx * fy;
  }

  const s = { h: 0, gx: 0, gy: 0 };
  const s2 = { h: 0, gx: 0, gy: 0 };
  const lim = n - 2;

  for (let d = 0; d < droplets; d++) {
    let x = rand() * lim;
    let y = rand() * lim;
    let dx = 0, dy = 0;
    let speed = 1, water = 1, sediment = 0;

    for (let step = 0; step < o.lifetime; step++) {
      const cx = x | 0, cy = y | 0;
      const fx = x - cx, fy = y - cy;
      sample(x, y, s);
      if (s.h < o.stopBelow) break;

      dx = dx * o.inertia - s.gx * (1 - o.inertia);
      dy = dy * o.inertia - s.gy * (1 - o.inertia);
      const len = Math.sqrt(dx * dx + dy * dy);
      if (len < 1e-9) break;
      dx /= len; dy /= len;
      x += dx; y += dy;
      if (x < 0 || y < 0 || x >= lim || y >= lim) break;

      sample(x, y, s2);
      const dh = s2.h - s.h;
      const cap = Math.max(-dh * speed * water * o.capacity, o.minCapacity);
      const i = cy * n + cx;

      if (sediment > cap || dh > 0) {
        const dep = dh > 0 ? Math.min(dh, sediment) : (sediment - cap) * o.depositSpeed;
        sediment -= dep;
        map[i] += dep * (1 - fx) * (1 - fy);
        map[i + 1] += dep * fx * (1 - fy);
        map[i + n] += dep * (1 - fx) * fy;
        map[i + n + 1] += dep * fx * fy;
      } else {
        const amount = Math.min((cap - sediment) * o.erodeSpeed, -dh, o.maxErodePerStep);
        for (let k = 0; k < offs.length; k++) {
          const bx = cx + offs[k][0], by = cy + offs[k][1];
          if (bx < 0 || by < 0 || bx >= n || by >= n) continue;
          const j = by * n + bx;
          const room = map[j] - floor;
          if (room <= 0) continue;
          const e = Math.min(amount * ws[k], room);
          map[j] -= e;
          sediment += e;
        }
      }

      speed = Math.sqrt(Math.max(0, speed * speed - dh * o.gravity));
      water *= 1 - o.evaporate;
    }

    if (onProgress && d % reportEvery === 0) onProgress(d / droplets);
  }
}
