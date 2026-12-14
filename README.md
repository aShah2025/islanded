# Islanded

**Who gets cut off when the king tide comes in, and which few roads to raise so they don't.**

Live app: https://ashah2025.github.io/islanded/

Flood maps show which streets get wet. Emergency planners need a different answer: **can every household still drive out?** A neighborhood can have dry streets and still be an island, because the one road that connects it to the rest of the city is underwater.

Islanded answers that for the low-lying shoreline of southern Marin County (Mill Valley, Strawberry, Sausalito, Larkspur and Corte Madera, about 47,000 residents), every 15 minutes through the 2026–27 king tide season, under El Niño and storm scenarios measured from real tide-gauge records. Then it does what a flood map can't: it finds the **fewest metres of road a city would have to raise to keep everyone connected**, ranked by residents reconnected per metre.

It needs no users, sensors or crowdsourcing. Everything runs on public data and works the moment the page loads. **It is live:** the app reads NOAA's tide gauge every 6 minutes and the National Weather Service every 15, shows who is cut off right now, and forecasts the next 48 hours.

## What it found

**1. California's sea level is running a foot high this winter.** Over the 30 days to Dec 12, 2026, water at the San Francisco tide gauge ran **33 cm (1.1 ft) above NOAA's tide predictions** on average. Los Angeles (+34 cm) and San Diego (+37 cm) show the same. NOAA's monthly mean sea level confirms it independently: November 2026 at San Francisco was **31 cm above the 2014–25 November average**, **the highest monthly sea level in the gauge's record, which goes back to 1854**, above every month of the 1982–83, 1997–98 and 2015–16 El Niños. In those strong El Niño winters, water averaged only 15 cm above prediction.

**2. That turns this month's king tides into a connectivity problem.** At the peak of the Dec 20–27 king tides (Dec 24, 10:30 AM):

| Scenario (added to NOAA's tide prediction) | Water level | Residents cut off | Occupied homes | Road impassable |
|---|---|---|---|---|
| NOAA prediction alone | 2.22 m | **972** | 310 | 10.6 km |
| Typical winter (+3 cm) | 2.25 m | 1,408 | 422 | 11.8 km |
| Average strong El Niño (+15 cm) | 2.37 m | 4,497 | 1,679 | 44.8 km |
| **This winter so far (+33 cm)** | **2.55 m** | **6,305** | **2,415** | **64.8 km** |
| Strong El Niño + storm hour (+59 cm) | 2.81 m | 7,750 | 3,207 | 82.0 km |

Of about 47,400 residents in the two mapped areas. "Cut off" means no road from their street to the wider region has less than 15 cm of water on it.

**3. A few hundred metres of road decide who gets stranded.** At the storm scenario, raising **278 m of Gate 6 Road** in Sausalito by 58 cm reconnects about 438 people; **138 m of East Strawberry Drive** by 32 cm reconnects 123; **210 m of El Camino Drive** in Corte Madera by 38 cm reconnects 182. The app lists the plan for any water level.

All numbers come from [scripts/stats.mjs](scripts/stats.mjs) running the same model as the app.


## Live mode

Open the app and it starts on **Live**:

- **Right now:** the water NOAA's San Francisco gauge measured in the last 6 minutes, how far it is running above the tide table, and who is cut off at this moment.
- **Next 48 hours:** NOAA's tide prediction plus the current anomaly, held constant (the standard short-range "persistence" forecast). The app lists each window when someone is cut off, how many people and homes, and when it ends.
- **Weather:** active National Weather Service alerts for the area (such as a Coastal Flood Advisory), current conditions, and a warning when heavy rain is forecast at high water, because storm drains can't empty into a full bay and Islanded models sea water only.
- **Always current:** it re-checks the gauge every 6 minutes and the weather every 15, and moves the map forward every 15 minutes. No keys, no server: the browser calls the public APIs directly.

## How it works

```
USGS 3DEP lidar (1 m) ──► ground height, 3 m grid (mean + max)
ESA WorldCover ─────────► open water connected to the sea
                              │
                              ▼
            fill level: the lowest water level at which the sea
            can flow to each cell (morphological reconstruction)
                              │
OpenStreetMap roads ──────────┤──► every road segment gets the water level at
                              │    which any point of it is under 15 cm
                              ▼
NOAA tide predictions ──► water level, every 15 min ──► graph search from the
NOAA gauge history  ───► + El Niño / storm offsets      edge of the map: who can
Census ACS / CDC SVI ─► residents per street            still reach the region?
                                                              │
                                                              ▼
                                              minimum-raise plan (Dijkstra where
                                              flooded road costs its length)
```

1. **Where the sea can actually reach.** Terrain is USGS 1 m lidar (the newest survey covering each area; 2018 for southern Marin), resampled to 3 m twice: the average height for water depth, and the *maximum* so a thin wall or kerb still blocks water. Drainage channels and ponds behind the shoreline (ground below 1.2 m NAVD88 that is not open bay) are treated as closed, because on the Bay they drain out through flap gates and pumps. A plain "bathtub" map floods every cell below the water line, including low ground behind a seawall. Islanded computes, for every 3 m cell, the lowest water level at which there is a path from open water that never climbs higher than the water. That is one pass of morphological reconstruction by erosion (the priority-flood algorithm). Afterwards any water level is a single comparison per cell, which is why the browser can animate a whole day.
2. **When a road closes.** Each road segment between intersections is sampled every 2 m. Its *block level* is the lowest water level at which some point is under 15 cm of water, the depth at which the National Weather Service and FEMA advise ordinary cars not to drive. Bridges and elevated roads are exempt.
3. **How high the water gets.** NOAA's official tide predictions every 15 minutes, November 2026 to February 2027, in NAVD88 (the lidar's datum). On top of that, offsets measured from each gauge's own hourly record as *observed minus predicted*:
   - **Typical winter:** mean over ENSO-neutral winters (2012–13, 2013–14, 2016–17, 2019–20)
   - **Strong El Niño:** mean over 1997–98, 2015–16 and 2023–24
   - **El Niño + storm:** the 99th-percentile hour in those El Niño winters
   - **This winter so far:** the last 30 days of preliminary 6-minute data at the gauge
4. **Who is cut off.** All road ends that leave the study area join one node, *the region*. At each water level, a graph search from that node over passable roads finds every street that can still get out. Residents on the rest are islanded. Population comes from Census tract counts (via CDC's Social Vulnerability Index file), scaled to the part of the tract inside the area and shared across OpenStreetMap homes, with apartment buildings weighted more than houses. Each Census block group's share follows its count of **occupied** homes (ACS table B25002), so blocks full of vacant or seasonal homes get fewer residents. Occupancy is only used as a block-group total; no single home is ever marked occupied or empty.
5. **What to fix first.** For a given water level, Dijkstra runs from the region with dry road costing 0 and flooded road costing its length. That gives every cut-off street its cheapest reconnection: the fewest metres of road to raise. Candidates are scored by residents reconnected per metre; the best is taken, and the search repeats. The plan reports how many centimetres each stretch must rise.

The network model ([web/js/model.js](web/js/model.js)) is one file shared by the web app and by [scripts/stats.mjs](scripts/stats.mjs), which produces every number in this README. The pitch and the app can't disagree.

## Does it match what actually happened?

For every real flood day we could find with named road closures, Islanded takes the **observed** peak water at the NOAA gauge and checks whether each reported road is flagged impassable. No tuning per event: the model is built once and scored.

| Day | Gauge peak | Reported | Model |
|---|---|---|---|
| Jan 3, 2026 | 2.58 m | Shoreline Hwy (US-101 / SR-1 connector at Manzanita) closed | ✓ |
| Jan 5, 2026 | 2.34 m | Lucky Dr, Fifer Ave, Doherty Dr (Larkspur) closed | ✓ ✓ ✓ |
| Jan 6, 2026 | 2.03 m | Flooding at Manzanita during an atmospheric river | ✗ (rain, not modelled) |
| Nov 19, 2026 | 2.17 m | Caltrans: US-101 / SR-1 tidal flooding | ✓ |
| Nov 23, 2026 | 2.44 m | Miller Ave, Redwood Hwy Frontage Rd (Mill Valley) closed | ✓ ✓ |
| Nov 23, 2026 | 2.44 m | Lucky Dr, Golden Hind Psg, Creekside Dr, Via La Brisa, Riviera Dr | ✓ ✓ ✓ ✓ ✗ |

**11 of 13 reported closures caught.** The misses: a rain-driven day (Islanded models the sea only) and Riviera Drive in Larkspur Marina, which flooded when Corte Madera Creek overtopped a bank the lidar shows as higher.

What this test can't show is over-flagging: news lists closures, not every street that stayed dry. Where we had a "stayed dry" report (Alameda, Nov 24, 2026) the model over-flagged, and we held that area back. In Corte Madera, the model floods the town centre above about 2.26 m through a drainage pathway that pumps may block; Nov 23 reports (2.44 m) don't mention it, so treat Corte Madera numbers above that level as an upper bound.

### Tested, not published yet

| Area | Why it's held back |
|---|---|
| Alameda & Bay Farm Island | False alarm on a day officials reported dry. Bay Farm is built around lagoons held at a fixed level by tide gates and pumps, which the model treats as open bay. Needs tide-gate locations. |
| San Francisco Embarcadero | Missed the Jan 3 flooding. The road sits on the seawall and flooded from waves and drains, which a still-water model can't see. |
| Balboa Island, Naples, Mission Beach | Held back by thin seawalls that bare-earth lidar removes, so the model floods streets the walls protect. Needs seawall crest heights. |

Publishing only where the model matches reality is the point: a planner can trust the areas that are on the map.


## What it can't tell you

- **Rain isn't modelled.** Islanded is sea water only. Storm drains backing up and runoff from heavy rain make real floods worse, and that's the most likely reason it misses Jan 6, 2026.
- **Culverts and tide gates** are invisible to lidar. A culvert under a road embankment can let water through earlier; a closed tide gate can keep it out.
- **Local tide differences, waves and wind setup** add error of roughly ±10–20 cm. Both areas use the San Francisco gauge; NOAA's tidal datums show Richardson Bay high tides within 1 cm of it.
- **It answers "can a car drive out", not "is a home flooded".**
- **Resident counts are estimates** from tract totals spread over homes, not addresses.
- **The fix list is a greedy plan**, strong but not proven optimal, and it doesn't estimate construction cost.

## Related work

- [FloodRoute](https://www.thearknewspaper.com/live/strawberry-resident-launches-flood-app-based-on-the-tides) (iOS, Marin County) shows which roads are at risk at a given tide height. Islanded differs in asking who is *cut off* rather than which roads are wet, in modelling El Niño and storm offsets from gauge records, in giving hour-by-hour windows, and in producing a road-raising plan.
- [NOAA Sea Level Rise Viewer](https://coast.noaa.gov/slr/) maps long-term inundation with a connectivity approach; Islanded applies a similar idea to day-by-day king tides and to the road network.

## Data

| Data | Source | Use |
|---|---|---|
| Bare-earth elevation, 1 m lidar DEMs | USGS 3D Elevation Program (The National Map) | ground height |
| Land cover 10 m, 2021 | ESA WorldCover, via Planetary Computer | open water |
| Tide predictions, observed water levels, datums | NOAA CO-OPS API | water levels and scenarios |
| Roads, homes, hospitals, fire stations | © OpenStreetMap contributors (ODbL) | network and residents |
| Tract population | US Census Bureau ACS 2018–22, via CDC/ATSDR SVI 2022 | residents |
| Tract boundaries | US Census Bureau cartographic boundaries 2022 | residents |
| Occupied vs vacant homes, block group | US Census Bureau ACS 2018–22, table B25002 (bulk summary file) | residents |
| Live water level and predictions | NOAA CO-OPS API, San Francisco gauge 9414290, every 6 min | live mode |
| Alerts and hourly forecast | National Weather Service API (api.weather.gov), every 15 min | live mode |
| Basemap | OpenFreeMap / OpenMapTiles | map |

## Run it yourself

```bash
uv venv --python 3.12 .venv && uv pip install --python .venv/bin/python -r pipeline/requirements.txt
mkdir -p .cache/census
curl -L -o .cache/census/tracts.zip https://www2.census.gov/geo/tiger/GENZ2022/shp/cb_2022_06_tract_500k.zip
curl -L -o .cache/census/svi.csv https://svi.cdc.gov/Documents/Data/2022/csv/states/SVI_2022_US.csv
.venv/bin/python pipeline/build.py        # writes web/data/
node scripts/stats.mjs                    # headline numbers
python3 -m http.server 8765 -d web        # open http://localhost:8765
```

Add a neighborhood by adding an entry to [pipeline/areas.py](pipeline/areas.py), with any reported flood days so it gets scored.

## License

Code: MIT. Data keeps its source licences (OpenStreetMap data is ODbL).
