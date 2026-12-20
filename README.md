# World Builder

A browser tool for planning Minecraft worlds on a phone or tablet: generate terrain as a 2D
heightmap, then (later) pick town sites and grow towns on it. Companion to
[mc-tools](https://github.com/Toorah/mc-tools).

Static site, no build step: plain ES modules. Used through a Claude artifact preview; there is no GitHub Pages build.

## Run locally

```
python3 -m http.server 8000
```
then open http://localhost:8000. (Module workers need http, not `file://`.)

## World map (`src/plates.js`, `src/tiles.js`)

The default map. A naive 2:1 rectangle, no projection; x wraps around, y does not.

It is cell based, with levels of detail. Level 0 is a 64 x 32 grid of jittered points (their
Voronoi cells); each level halves the spacing, up to level 12. Any level can be evaluated at
any point without storing the others. Plates are grown over the level-0 cells (a Dijkstra
flood fill with random edge costs and per-plate growth weights); a finer cell takes the plate
of the coarser cell its slightly jittered point falls in, recursively, so plate borders follow
the cells of the level on screen and gain detail as you zoom.

The view is a tile pyramid: zoom z shows level-z cells (~16 per 256-pixel tile), rendered by a
pool of workers (`src/tileWorker.js`) for the tiles on screen only, with a coarser cached tile
standing in while one renders.

Plates are continental or oceanic and have a random motion vector; borders are classed by
relative motion as converging (red), spreading (blue) or sliding past (yellow). Tap for the
plate and the cell under your finger.

### Elevation (`src/elevation.js`)

Simulated on a fixed level (`SIM_LEVEL` = 2: 256 x 128 cells), the level that later climate
simulations will share. Continental crust is grown from a few random landmass seeds up to the
requested share, independently of the plates, so continents can straddle plate borders. Each
simulation cell gets its distance to the nearest plate border and the cell across it, its
distance to the crust edge, and (oceanic only) its distance from a spreading border as a
stand-in for crust age (multi-source Dijkstra). Then metres from rules: land sits just above
sea level and slopes to a shelf at the crust edge; the ocean floor is ~2.5 km deep at ridges
and deepens to ~4.8 km with age, rising to the shelf near land; converging borders build collision ranges
(continent-continent), coastal ranges plus a trench (ocean under continent) or an island arc
plus a trench (ocean-ocean); spreading borders make mid-ocean ridges or rift valleys; sliding
borders get broken relief. Wrapping noise adds inland seas, islands and plateaus.

Finer levels take a Gaussian-weighted average of nearby simulation cells plus noise octaves
finer than the simulation (rugged where high), so coasts and hills sharpen as you zoom while
the large shape stays put. Each displayed cell is one colour (hypsometric tint) lit by the
slope across it. Sliders: sea level and mountain height.

### Temperature (`src/climate.js`)

Yearly mean: a sea-level latitude curve (about 27 C at the equator, -24 C at the poles),
scaled about its midpoint by the equator-pole range slider and moved by the global
temperature slider, minus 6.5 C per km of altitude. Seasonal swing (warmest minus coldest
month) grows with latitude and with distance from the sea (breadth-first over the simulation
cells), scaled by the axial tilt. No currents or winds yet; later steps adjust this. Views:
yearly mean, warmest month, coldest month, with the sea muted so coasts read.

### Wind (`src/climate.js`)

Surface wind for each half of the year (northern summer, southern summer) and their yearly
mean, on the simulation level.

- Belts from the three circulation cells per hemisphere: trade winds toward the equator
  (0-30°), westerlies toward the pole (30-60°), polar easterlies, calm belts between. They shift
  toward the summer hemisphere by 0.3 × the axial tilt.
- **Spin**: eastward (like Earth) or westward. Westward flips the east-west part of every belt
  and the Coriolis turn, so trade winds blow from the west.
- Seasonal heating: land warmer than the rest of its latitude draws air in, colder land pushes
  it out; the flow is turned right in the north and left in the south (mirrored by the spin).
  Uses the land/sea contrast only, not altitude.
- Land friction; mountains block the uphill part of the wind and the flow goes round them.

**Axial tilt** sets the size of the seasonal swing (0° = no seasons, Earth 23.5°).
Shown as arrows over muted relief; tap for direction (where it comes from) and speed.

### Ocean currents (`src/ocean.js`)

Yearly mean surface currents from a Stommel model: the curl of the yearly wind spins the ocean
into gyres, friction slows them, and beta (the Coriolis effect changing with latitude) pushes
each gyre against the western shore of its basin, where the narrow fast currents run. Solved as
a stream function that is zero on every coast (over-relaxed Gauss-Seidel, 400 sweeps, ω 1.6;
1.9 diverges). Westward spin flips beta, so the strong currents hug eastern shores instead.
Speeds are scaled so the fastest is 1.5 m/s.

Heat: poleward flow is warmer than the water around it, equatorward flow colder (speed × the
temperature gradient with latitude). The anomaly is spread over nearby sea, fades inland over
roughly one simulation cell, and is added to the temperature. Arrows: red warm, blue cold.

### Rainfall (`src/rain.js`)

Moisture per simulation cell, stepped to a steady state for each half of the year:
evaporation from the sea up to what the air holds (steeply more over warm water, less over
ice), a little from land; carried by that season's wind (donor-cell upwind steps plus mixing);
rained out at a base rate, more where winds converge (tropical rain belt), less where they
diverge (subtropical deserts), much more where wind climbs a slope (smoothed heights) and less
where it descends, plus any excess over saturation. About half the rain over land evaporates
again (recycling), so interiors are not bone dry. Rain shadow follows from the windward slope
taking the water. Scaled so the planet's mean is 1000 mm a year.

### Climate zones (`src/biomes.js`)

Köppen-Geiger classification with the thresholds of Peel, Finlayson and McMahon (2007), using
the warmest/coldest month, the yearly mean and the rain of the two half-years (the driest month
is the drier half's rate). Standard Köppen colours; tap for the code, its name, the temperature
range and the yearly rain. Known bias: the naive rectangle gives polar rows the same width as
the equator, so ice cap and tundra cover far more of the map than of a real planet's area.

### Rivers and lakes (`src/hydro.js`)

Runoff = rain beyond potential evaporation (300 + 30·T mm a year) plus a tenth of the rest.
Ocean = below-sea cells joined to at least 64 others; smaller enclosed pockets are dry
depressions or lakes (`isSea`). Basins are priority-flooded from the coast; water goes to the
steepest lower neighbour on the filled surface and is summed downstream (m³/s). A pooled basin
at least 150 m deep at its deepest is a lake; its open water is the part 100 m deep or more
(shallower is marsh/floodplain, water runs through). A river cuts through the rim of a shallow basin instead of filling it: a
basin stays a lake only if deeper than 150 m + 200 m per tenfold of inflow above 200 m³/s, so
lakes and closed basins are left where water is scarce or basins deep. A lake gets the rain on its surface and
loses 1.2 × potential evaporation; if that beats its inflow it stops overflowing and shrinks to
the lowest cells it can keep: a salt lake, with no river below it. Rivers are drawn from
cells carrying 400 m³/s or more, width by discharge (`src/rivers.js`): each cell step is a
Catmull-Rom curve through its main upstream cell and the next cell down, with sine meanders
(zero at both ends) whose finer octaves fade in as the step grows on screen; mouths run on half
a step so they reach the finer coastline and are cut where the coast (or a lake shore) of the
zoom shown begins.

Each river has a bed: the ground (or a lake's surface) along its course, never rising
downstream and at most 150 m below the filled surface, so a river that breached a rim runs in a
gorge through it. The fine terrain is shaped along every river: within a valley 20–80 km wide
(by discharge) the ground blends toward the bed, hills cut down and hollows filled to a
floodplain, so at any zoom a river runs in its valley, never over a hill. Mouths drop to 40 m
below sea level (estuary).

Water is coloured by depth on one ramp, sea, lakes and rivers alike (river depth
0.27·Q^0.39 m). Over its last three steps a river fades into the colour of the water it
flows into, as deep as that water is shown where they meet.

The bar at the top shows the level of detail on screen and its cell size (LOD 0 ≈ 625 km,
halving per level). The whole-map view draws LOD 2 (≈156 km, the simulation level) and every zoom step adds a
level up to LOD 12. Elevation-based views are not drawn as cells: colour, relief shading and
wetness are computed on a lattice of the level's spacing (about 4 screen pixels) and blended
per pixel; the shore is where the blended wetness crosses zero, so coastlines are smooth and
land and water colours never smear into each other. The plates view still shows cells.

### Terrain, natural colours (`src/terrainColor.js`)

Ground colour from wetness (rain ÷ potential evaporation: desert, steppe, grass, forest) tinted
by warmth (tropical, temperate, boreal), tundra and ice where summers are cold, bare rock high
up, snow where it is freezing at the time of year set, sea ice below -1.8 °C, lakes and salt
flats. Follows the Time of year slider (▶ on Elevation switches to it).

### Time of year

The **Time of year** slider (0 = 1 January) blends the two half-year states by a seasonal
factor that peaks in mid July / mid January (temperatures lag the solstice by about a month).
It reruns nothing: the "at time of year" views (temperature, wind, rainfall) just redraw.
Currents stay yearly. **▶** animates it a week per step, waiting for the visible tiles before the
next step (slow devices play slower rather than fall behind); tiles of the previous step stay on
screen until replaced (`TileLayer.setTime`, stale-but-shown tiles).

### Area

The map is read as equirectangular for the maths, not the drawing: a cell covers cos(latitude)
of an equatorial cell's area and is that much shorter east-west. Landmass seeds are picked and
the continental share counted by area; distance to sea, slopes, wind transport, wind curl and the
current solver use the shorter east-west distances; the rain mean is area-weighted.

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
