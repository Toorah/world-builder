# World Planner

A browser tool for planning Minecraft worlds on a phone or tablet: generate terrain as a 2D
heightmap, then (later) pick town sites and grow towns on it. Companion to
[mc-tools](https://github.com/Toorah/mc-tools).

Static site, no build step: plain ES modules, served by GitHub Pages from `main`.

## Run locally

```
python3 -m http.server 8000
```
then open http://localhost:8000. (Module workers need http, not `file://`.)

## Terrain pipeline (`src/terrain.js`)

One cell = one block; the output is surface Y per block.

1. **Shape**: domain-warped fBm simplex noise for the continents, plus ridged multifractal
   ranges where a low-frequency mask allows mountains (and only on land).
2. **Sea level**: the threshold is the `water` quantile of the shape, so the slider is the
   share of the map under water. Land maps to `seaLevel..maxY` through a power curve
   (`lowlands`), sea to `minY..seaLevel`.
3. **Erosion**: droplet hydraulic erosion (`src/erosion.js`, the Beyer / Lague particle model)
   in block units; droplets stop at the sea. Then one 3x3 smoothing pass.

Generation runs in a Web Worker; a new request terminates the running one.

## Map

Pinch or wheel to zoom, drag to pan, double-click to zoom in. Past 8 device pixels per block
it draws the block grid, with chunk lines every 16. Tap a block for X / Z / Y.

Settings live in the URL hash, so a link reproduces the map.

**Heightmap PNG** downloads a greyscale image where pixel value = surface Y (clamped 0..255).
