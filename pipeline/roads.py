"""Road network, homes and emergency services from OpenStreetMap, with a flood level on every road.

Each road edge (intersection to intersection) gets two numbers, in metres NAVD88:
  wet   : the water level at which sea water first reaches any point of it
  block : the water level at which some point is under 15 cm of water, the depth at which
          the US National Weather Service and FEMA advise ordinary cars not to drive
A tide, El Nino or storm scenario then blocks every edge whose `block` is at or below the water.
"""
import json
import math
import time
from pathlib import Path

import numpy as np
import requests
from pyproj import Transformer
from scipy.spatial import cKDTree

OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]
CACHE = Path(__file__).resolve().parent.parent / ".cache" / "osm"
CACHE.mkdir(parents=True, exist_ok=True)
BLOCK_DEPTH = 0.15
DRIVABLE = ("motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|"
            "tertiary|tertiary_link|unclassified|residential|living_street|road")
RESIDENTIAL = {"house", "residential", "apartments", "detached", "semidetached_house", "terrace",
               "bungalow", "dormitory", "houseboat", "yes"}
WEIGHT = {"apartments": 8, "residential": 4, "dormitory": 20, "terrace": 3}
TO_M = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)


def overpass(name, query):
    path = CACHE / f"{name}.json"
    qpath = CACHE / f"{name}.query"
    # The query (with its bounding box) is saved beside the cache, so a cached file from a different box,
    # e.g. an area that was renamed or moved, is fetched again instead of silently reused.
    if path.exists() and qpath.exists() and qpath.read_text() != query:
        path.unlink()
    if path.exists():
        try:
            return json.loads(path.read_text())
        except ValueError:
            path.unlink()  # an error page cached by an older version: fetch again
    for attempt in range(10):
        url = OVERPASS[attempt % len(OVERPASS)]
        try:
            r = requests.post(url, data={"data": query}, timeout=300,
                              headers={"User-Agent": "islanded-hackathon/0.1"})
            if r.status_code == 200:
                try:
                    data = r.json()  # Overpass can answer 200 with an HTML error page
                except ValueError:
                    data = None
                if data is not None and "elements" in data:
                    path.write_text(r.text)
                    qpath.write_text(query)
                    return data
        except requests.RequestException:
            pass
        time.sleep(min(90, 15 * (attempt + 1)))
    raise RuntimeError(f"Overpass failed for {name}")


def _bb(b):
    w, s, e, n = b
    return f"{s},{w},{n},{e}"


def fetch(area):
    b = _bb(area["bbox"])
    roads = overpass(f"{area['id']}_roads", f"""[out:json][timeout:240];
way["highway"~"^({DRIVABLE})$"]["access"!~"private|no"]["area"!="yes"]({b});
out body; >; out skel qt;""")
    w, s, e, n = area["bbox"]
    pad = 0.06
    big = _bb((w - pad, s - pad, e + pad, n + pad))
    places = overpass(f"{area['id']}_places", f"""[out:json][timeout:240];
(nwr["amenity"="hospital"]["emergency"!="no"]({big});
 nwr["amenity"="fire_station"]({b});
 nwr["amenity"~"^(school|police)$"]({b}););
out center tags;""")
    buildings = overpass(f"{area['id']}_buildings", f"""[out:json][timeout:240];
way["building"]({b});
out center tags;""")
    return roads, places, buildings


def build_graph(roads, bbox, exclude=()):
    """Split OSM ways at intersections. Nodes outside bbox merge into one node, OUT = the wider region.
    `exclude` boxes (west, south, east, north) inside the bbox belong to a neighbouring area and count as outside."""
    w, s, e, n = bbox
    coords = {el["id"]: (el["lon"], el["lat"]) for el in roads["elements"] if el["type"] == "node"}
    ways = [el for el in roads["elements"] if el["type"] == "way"]
    use = {}
    for way in ways:
        for i, nd in enumerate(way["nodes"]):
            use[nd] = use.get(nd, 0) + (2 if i in (0, len(way["nodes"]) - 1) else 1)
    inside = lambda nd: (w <= coords[nd][0] <= e and s <= coords[nd][1] <= n and
                         not any(x0 <= coords[nd][0] <= x1 and y0 <= coords[nd][1] <= y1 for x0, y0, x1, y1 in exclude))
    edges = []
    for way in ways:
        tags = way.get("tags", {})
        elevated = tags.get("bridge", "no") not in ("no",) or tags.get("tunnel", "no") not in ("no",) \
            or tags.get("layer", "0").lstrip("-").isdigit() and int(tags.get("layer", "0")) > 0
        nds = [nd for nd in way["nodes"] if nd in coords]
        start = 0
        for i in range(1, len(nds)):
            if use[nds[i]] > 1 or i == len(nds) - 1:
                seg = nds[start:i + 1]
                if any(inside(nd) for nd in seg):
                    edges.append({"a": seg[0], "b": seg[-1], "nodes": seg, "elevated": bool(elevated),
                                  "name": tags.get("name") or tags.get("ref") or "", "kind": tags["highway"]})
                start = i
    return coords, edges, inside


def _sample(line_m, step=2.0):
    pts = [line_m[0]]
    for (x0, y0), (x1, y1) in zip(line_m[:-1], line_m[1:]):
        d = math.hypot(x1 - x0, y1 - y0)
        k = max(1, int(d / step))
        pts += [(x0 + (x1 - x0) * t / k, y0 + (y1 - y0) * t / k) for t in range(1, k + 1)]
    return np.array(pts)


def edge_levels(edges, coords, inside, dem, fill, transform):
    """wet/block water levels for each edge, from the fill level and ground under the road."""
    inv = ~transform
    H, W = fill.shape
    for ed in edges:
        lonlat = [coords[nd] for nd in ed["nodes"]]
        xs, ys = TO_M.transform([p[0] for p in lonlat], [p[1] for p in lonlat])
        pts = _sample(list(zip(xs, ys)))
        ed["length"] = float(sum(math.hypot(x1 - x0, y1 - y0) for x0, y0, x1, y1 in zip(xs[:-1], ys[:-1], xs[1:], ys[1:])))
        if ed["elevated"]:
            ed["wet"] = ed["block"] = None
            continue
        cols, rows = inv * (pts[:, 0], pts[:, 1])
        cols, rows = np.floor(cols).astype(int), np.floor(rows).astype(int)
        ok = (rows >= 0) & (rows < H) & (cols >= 0) & (cols < W)
        if not ok.any():
            ed["wet"] = ed["block"] = None
            continue
        f, g = fill[rows[ok], cols[ok]].astype(float), dem[rows[ok], cols[ok]].astype(float)
        g = np.where(np.isnan(g), f, g)
        wet = float(np.min(np.maximum(f, g)))
        block = float(np.min(np.maximum(f, g + BLOCK_DEPTH)))
        ed["wet"] = round(wet, 3) if wet < 10 else None
        ed["block"] = round(block, 3) if block < 10 else None
    return edges


def assign_people(buildings, tracts, node_xy, node_ids, blockgroups=None):
    """Estimate residents and occupied homes at each road node.

    Tract population (CDC/Census) is shared across the homes OpenStreetMap maps in the tract. When
    Census block groups are given, each block group's share follows its count of *occupied* housing
    units (ACS B25002), so areas with many vacant or seasonal homes get fewer residents. Occupancy is
    only ever used as a block-group total: no individual home is labelled occupied or vacant.
    Returns (people, homes): dicts of node id -> residents, node id -> occupied homes.
    """
    from shapely.geometry import Point
    pts, wts = [], []
    for el in buildings["elements"]:
        t = el.get("tags", {}).get("building", "yes")
        if t not in RESIDENTIAL or "center" not in el:
            continue
        pts.append((el["center"]["lon"], el["center"]["lat"]))
        wts.append(WEIGHT.get(t, 1))
    if not pts:
        return {}, {}
    import geopandas as gpd
    g = gpd.GeoDataFrame({"w": wts}, geometry=[Point(p) for p in pts], crs="EPSG:4326")
    cols = ["FIPS", "pop_in", "geometry"] + (["per_home"] if "per_home" in tracts else [])
    g = gpd.sjoin(g, tracts[cols], how="inner", predicate="within").drop(columns="index_right")
    if blockgroups is not None and len(blockgroups):
        g = gpd.sjoin(g, blockgroups[["BG", "occ_in", "geometry"]], how="left", predicate="within").drop(columns="index_right")
        # Occupied homes per unit of building weight in each block group, spread over its mapped homes.
        g["h"] = g["w"] * g["occ_in"].fillna(0) / g.groupby("BG")["w"].transform("sum")
        g["h"] = g["h"].fillna(0)
    else:
        g["h"] = g["w"]
    # pop_in = tract population x share of the tract's land inside the study area, shared in proportion to h.
    tot = g.groupby("FIPS")["h"].transform("sum")
    share = np.where(tot > 0, g["h"] / tot.where(tot > 0, 1), g["w"] / g.groupby("FIPS")["w"].transform("sum"))
    g["people"] = g["pop_in"] * share
    if blockgroups is not None and "per_home" in g:
        # Sharing a tract's people by land area can put a big rural tract's population into a few
        # homes (Moss Landing). Never place more than 1.5x the tract's own people per occupied home.
        cap = g.groupby("FIPS")["h"].transform("sum") * g["per_home"] * 1.5
        put = g.groupby("FIPS")["people"].transform("sum")
        g["people"] = np.where(cap.notna() & (put > cap), g["people"] * cap / put.where(put > 0, 1), g["people"])
    xs, ys = TO_M.transform(g.geometry.x.values, g.geometry.y.values)
    _, idx = cKDTree(node_xy).query(np.c_[xs, ys])
    people, homes = {}, {}
    for i, p, h in zip(idx, g["people"].values, g["h"].values):
        k = node_ids[i]
        people[k] = people.get(k, 0) + float(p)
        homes[k] = homes.get(k, 0) + (float(h) if blockgroups is not None else 0.0)
    return people, homes
