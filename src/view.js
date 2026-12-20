// Pan / pinch-zoom view of one image, for touch and mouse.
// screen = world * scale + (tx, ty), in CSS pixels.

export class MapView {
  constructor(canvas, { onTap, insets } = {}) {
    this.insets = insets || (() => ({ top: 0, right: 0, bottom: 0 }));
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onTap = onTap;
    this.image = null;
    this.w = 0;
    this.h = 0;
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this.marker = null;
    this.wrapX = false; // draw the image repeated left-right (world map)
    this.overlay = null; // optional (ctx, sx, sy, scale) painter called for each copy
    this.onPaint = null; // optional () => void after each paint (readouts of the view)
    this.tiles = null;   // TileLayer: draw tiles at a zoom-dependent level instead of an image
    this.pointers = new Map();
    this.gesture = null;

    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.up(e, true));
    canvas.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    canvas.addEventListener('dblclick', (e) => this.zoomAt(e.offsetX, e.offsetY, 2));
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  setTiles(tiles, w, h, keepView) {
    this.tiles = tiles;
    this.image = null;
    const sameSize = this.w === w && this.h === h;
    this.w = w;
    this.h = h;
    if (!keepView || !sameSize) this.fit();
    this.draw();
  }

  setImage(image, w, h, keepView) {
    this.tiles = null;
    this.image = image;
    const sameSize = this.w === w && this.h === h;
    this.w = w;
    this.h = h;
    if (!keepView || !sameSize) this.fit();
    this.draw();
  }

  fit() {
    const r = this.canvas.getBoundingClientRect();
    if (!this.w || !r.width) return;
    // Fit into the part of the screen not covered by the header and the settings panel.
    const ins = this.insets();
    const aw = Math.max(50, r.width - ins.right);
    const ah = Math.max(50, r.height - ins.top - ins.bottom);
    this.scale = Math.min(aw / this.w, ah / this.h);
    this.tx = (aw - this.w * this.scale) / 2;
    this.ty = ins.top + (ah - this.h * this.scale) / 2;
    this.draw();
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    if (this.w && this.scale === 1 && this.tx === 0) this.fit();
    this.draw();
  }

  toWorld(sx, sy) {
    return [(sx - this.tx) / this.scale, (sy - this.ty) / this.scale];
  }

  zoomAt(sx, sy, factor) {
    const r = this.canvas.getBoundingClientRect();
    const minScale = Math.min(r.width / this.w, r.height / this.h) * 0.5;
    const s = Math.min(this.tiles ? 1 << 16 : 64, Math.max(minScale, this.scale * factor));
    const [wx, wy] = this.toWorld(sx, sy);
    this.scale = s;
    this.tx = sx - wx * s;
    this.ty = sy - wy * s;
    this.draw();
  }

  local(e) {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  down(e) {
    this.canvas.setPointerCapture(e.pointerId);
    const [x, y] = this.local(e);
    this.pointers.set(e.pointerId, { x, y });
    if (this.pointers.size === 1) this.gesture = { x, y, t: performance.now(), moved: false };
    else this.gesture = null; // second finger: never a tap
  }

  move(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const [x, y] = this.local(e);
    if (this.pointers.size === 1) {
      this.tx += x - p.x;
      this.ty += y - p.y;
      if (this.gesture && Math.hypot(x - this.gesture.x, y - this.gesture.y) > 8) this.gesture.moved = true;
    } else if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const other = a === p ? b : a;
      const before = Math.hypot(p.x - other.x, p.y - other.y);
      const after = Math.hypot(x - other.x, y - other.y);
      // Pan by half the moving finger's motion, then zoom about the midpoint.
      this.tx += (x - p.x) / 2;
      this.ty += (y - p.y) / 2;
      if (before > 0) this.zoomAt((x + other.x) / 2, (y + other.y) / 2, after / before);
    }
    p.x = x;
    p.y = y;
    this.draw();
  }

  up(e, cancelled) {
    this.pointers.delete(e.pointerId);
    const g = this.gesture;
    if (!cancelled && g && !g.moved && this.pointers.size === 0 && performance.now() - g.t < 400) {
      const [wx, wy] = this.toWorld(...this.local(e));
      const tx = this.wrapX ? ((wx % this.w) + this.w) % this.w : wx;
      if (tx >= 0 && wy >= 0 && tx < this.w && wy < this.h && this.onTap) {
        if (this.tiles) this.onTap(tx, wy);
        else this.onTap(Math.floor(tx), Math.floor(wy));
      }
    }
    if (this.pointers.size === 0) this.gesture = null;
  }

  wheel(e) {
    e.preventDefault();
    const [x, y] = this.local(e);
    this.zoomAt(x, y, Math.exp(-e.deltaY * 0.0015));
  }

  setMarker(m) {
    this.marker = m;
    this.draw();
  }

  draw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.paint();
    });
  }

  paint() {
    this.onPaint?.();
    const { ctx, canvas } = this;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#0d1b2a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!this.image && !this.tiles) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.tiles) return this.paintTiles(ctx, dpr);
    // Past ~2 screen pixels per block, show blocks as hard squares.
    ctx.imageSmoothingEnabled = this.scale * dpr < 2;
    // Copies to draw: just one, or as many as cover the screen when wrapping.
    const r = this.canvas.getBoundingClientRect();
    const sw = this.w * this.scale;
    let k0 = 0, k1 = 0;
    if (this.wrapX) {
      k0 = Math.floor(-this.tx / sw);
      k1 = Math.floor((r.width - this.tx) / sw);
    }
    for (let k = k0; k <= k1; k++) {
      const ox = this.tx + k * sw;
      ctx.drawImage(this.image, ox, this.ty, sw, this.h * this.scale);
      if (this.overlay) this.overlay(ctx, ox, this.ty, this.scale);
    }

    if (!this.wrapX && this.scale * dpr >= 8) this.paintGrid(ctx);

    for (let k = k0; k <= k1 && this.marker; k++) {
      const sx = this.tx + k * sw + (this.marker.x + 0.5) * this.scale;
      const sy = this.ty + (this.marker.y + 0.5) * this.scale;
      const rad = Math.max(6, this.scale * 0.6);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#fff';
      ctx.beginPath();
      ctx.arc(sx, sy, rad, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = '#000';
      ctx.beginPath();
      ctx.arc(sx, sy, rad + 2, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // Tile pyramid: zoom z has tiles of tileUnits0 / 2^z map units, TILE pixels each. Pick the
  // z whose pixels are closest to device pixels; draw a coarser cached tile while one renders.
  paintTiles(ctx, dpr) {
    const T = this.tiles;
    const { TILE, TILE_UNITS0, maxZ } = T.spec;
    const r = this.canvas.getBoundingClientRect();
    const z = Math.max(0, Math.min(maxZ, Math.round(Math.log2((this.scale * dpr * TILE_UNITS0) / TILE))));
    const span = TILE_UNITS0 / (1 << z);
    const spx = span * this.scale;
    const cols = Math.round(this.w / span), rows = Math.round(this.h / span);
    const tx0 = Math.floor(-this.tx / spx), tx1 = Math.floor((r.width - this.tx) / spx);
    const ty0 = Math.max(0, Math.floor(-this.ty / spx)), ty1 = Math.min(rows - 1, Math.floor((r.height - this.ty) / spx));
    ctx.imageSmoothingEnabled = true;
    const wanted = [];
    const cx = (tx0 + tx1) / 2, cy = (ty0 + ty1) / 2;
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const wx = ((tx % cols) + cols) % cols;
        const sx = this.tx + tx * spx, sy = this.ty + ty * spx;
        const bmp = T.layer.get(z, wx, ty);
        if (bmp) {
          ctx.drawImage(bmp, sx, sy, spx + 0.5, spx + 0.5);
          if (!T.layer.fresh(z, wx, ty)) wanted.push([z, wx, ty, (tx - cx) ** 2 + (ty - cy) ** 2]);
          continue;
        }
        wanted.push([z, wx, ty, (tx - cx) ** 2 + (ty - cy) ** 2]);
        // Fallback: the nearest coarser tile that is cached, cropped to this tile's area.
        for (let zz = z - 1; zz >= 0; zz--) {
          const d = z - zz;
          const p = T.layer.get(zz, wx >> d, ty >> d);
          if (!p) continue;
          const sub = TILE / (1 << d);
          ctx.drawImage(p, (wx % (1 << d)) * sub, (ty % (1 << d)) * sub, sub, sub, sx, sy, spx + 0.5, spx + 0.5);
          break;
        }
      }
    }
    wanted.sort((a, b) => a[3] - b[3]); // centre of the screen first
    T.layer.want(wanted.map(([a, b, c]) => [a, b, c]));

    // Overlay and marker once per horizontal copy of the map on screen.
    const sw = this.w * this.scale;
    const k0 = Math.floor(-this.tx / sw), k1 = Math.floor((r.width - this.tx) / sw);
    for (let k = k0; k <= k1; k++) {
      const ox = this.tx + k * sw;
      if (this.overlay) this.overlay(ctx, ox, this.ty, this.scale);
      if (this.marker) {
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#fff';
        ctx.beginPath();
        ctx.arc(ox + this.marker.x * this.scale, this.ty + this.marker.y * this.scale, 8, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }

  // Block grid when zoomed far in; chunk lines (16 blocks) stronger.
  paintGrid(ctx) {
    const r = this.canvas.getBoundingClientRect();
    const [x0, y0] = this.toWorld(0, 0).map((v) => Math.max(0, Math.floor(v)));
    const [x1, y1] = this.toWorld(r.width, r.height);
    const xe = Math.min(this.w, Math.ceil(x1)), ye = Math.min(this.h, Math.ceil(y1));
    ctx.lineWidth = 1;
    for (let pass = 0; pass < 2; pass++) {
      ctx.strokeStyle = pass === 0 ? 'rgba(0,0,0,0.12)' : 'rgba(0,0,0,0.45)';
      ctx.beginPath();
      for (let x = x0; x <= xe; x++) {
        if ((x % 16 === 0) !== (pass === 1)) continue;
        const sx = Math.round(this.tx + x * this.scale) + 0.5;
        ctx.moveTo(sx, this.ty + y0 * this.scale);
        ctx.lineTo(sx, this.ty + ye * this.scale);
      }
      for (let y = y0; y <= ye; y++) {
        if ((y % 16 === 0) !== (pass === 1)) continue;
        const sy = Math.round(this.ty + y * this.scale) + 0.5;
        ctx.moveTo(this.tx + x0 * this.scale, sy);
        ctx.lineTo(this.tx + xe * this.scale, sy);
      }
      ctx.stroke();
    }
  }
}
