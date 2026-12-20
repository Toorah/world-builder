# World Builder

A browser tool for planning Minecraft worlds on a phone or tablet: generate terrain as a 2D
heightmap, then (later) pick town sites and grow towns on it. Companion to
[mc-tools](https://github.com/Toorah/mc-tools).

Static site, no build step: plain ES modules, served by GitHub Pages from `main`.

## Run locally

```
python3 -m http.server 8000
```
then open http://localhost:8000. (Module workers need http, not `file://`.)

## World map (`src/plates.js`)

The default map. A naive 2:1 rectangle, no projection; x wraps around, y does not.
Tectonic plates are a weighted Voronoi diagram (plate seeds with random weights for size
variation, wrapped x distance) over a position warped by horizontally tiling noise for
irregular borders. Plates are continental or oceanic and have a random motion vector;
borders are classed by relative motion as converging (red), spreading (blue) or sliding
past (yellow). Tap a plate for its type and share of the map.

## Terrain pipeline (`src/terrain.js`)

One cell = one block; the output is surface Y per block.

1. **Shape**: domain-warped fBm simplex noise for the continents, plus ridged multifractal
   ranges where a low-frequency mask allows mountains (and only on land).
2. **Sea level**: the threshold is the `water` quantile of the shape, so the slider is the
   share of the map under water. Land maps to `seaLevel..maxY` through a power curve
   (`lowlands`), sea to `minY..seaLevel`.
3. **Gullies**: Rune Skovbo Johansen's Advanced Terrain Erosion Filter
   (`src/erosionFilter.js`, ported from [Shadertoy](https://www.shadertoy.com/view/wXcfWn),
   MPL-2.0, see the [write-up](https://blog.runevision.com/2026/03/fast-and-gorgeous-erosion-filter.html)).
   It needs smooth input, so the shape uses fewer noise octaves while it is on. It is tapered
   to nothing at the shoreline and never raises the sea floor.
4. **Water erosion** (optional, off by default): droplet hydraulic erosion (`src/erosion.js`,
   the Beyer / Lague particle model) in block units; droplets stop at the sea. Then one 3x3
   smoothing pass.

`src/erosionFilter.js` is under the Mozilla Public License 2.0 (header in the file).

Generation runs in a Web Worker; a new request terminates the running one.

## Map

Pinch or wheel to zoom, drag to pan, double-click to zoom in. Past 8 device pixels per block
it draws the block grid, with chunk lines every 16. Tap a block for X / Z / Y.

Settings live in the URL hash, so a link reproduces the map.

**Heightmap PNG** downloads a greyscale image where pixel value = surface Y (clamped 0..255).
