"""Build the data the Islanded web app runs on: one JSON + one flood image per study area.

    .venv/bin/python pipeline/build.py            # all areas
    .venv/bin/python pipeline/build.py marin sf   # some areas
"""
import datetime as dt
import json
import sys
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
from pyproj import Transformer
from shapely.geometry import box

sys.path.insert(0, str(Path(__file__).parent))
import roads as R
import terrain as T
import tides as TD
from areas import AREAS

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "data"
OUT.mkdir(parents=True, exist_ok=True)
SEASON = (dt.date(2026, 11, 1), dt.date(2027, 2, 28))
TO_M = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)

def image_corners(transform, width, height):
    """Corners of the flood image [top-left, top-right, bottom-right, bottom-left] as lon/lat."""
    back = Transformer.from_crs("EPSG:3857", "EPSG:4326", always_xy=True)
    x0, y0 = transform * (0, 0)
    x1, y1 = transform * (width, height)
    (w, e), (n, s) = back.transform([x0, x1], [y0, y0])[0], back.transform([x0, x0], [y0, y1])[1]
    return [[round(w, 7), round(n, 7)], [round(e, 7), round(n, 7)], [round(e, 7), round(s, 7)], [round(w, 7), round(s, 7)]]


def load_tracts(bbox):
    t = gpd.read_file(f"zip://{ROOT / '.cache/census/tracts.zip'}").to_crs(4326)
    svi = pd.read_csv(ROOT / ".cache/census/svi.csv", usecols=["FIPS", "E_TOTPOP", "EP_AGE65", "RPL_THEMES"],
                      dtype={"FIPS": str})
    t = t.merge(svi, left_on="GEOID", right_on="FIPS")
    area = box(*bbox)
    t = t[t.intersects(area)].copy()
    tm = t.to_crs(3857)
    frac = tm.intersection(gpd.GeoSeries([box(*bbox)], crs=4326).to_crs(3857).iloc[0]).area / tm.area
    t["pop_in"] = t["E_TOTPOP"].clip(lower=0) * frac.values
    t["pop"] = t["E_TOTPOP"]
    # Occupied homes in the whole tract (ACS B25002), for the tract's people per occupied home.
    acs = pd.read_csv(ROOT / ".cache/census/acs_b25002.dat", sep="|", dtype={"GEO_ID": str},
                      usecols=["GEO_ID", "B25002_E002"])
    acs = acs[acs["GEO_ID"].str.startswith("1500000US06")]
    occ = acs.assign(T=acs["GEO_ID"].str[9:20]).groupby("T")["B25002_E002"].sum()
    t["per_home"] = t["E_TOTPOP"] / t["GEOID"].map(occ).where(lambda v: v > 0)
    return t


def load_blockgroups(bbox):
    """Census block groups in the area with ACS 2018-22 housing occupancy (table B25002)."""
    bg = gpd.read_file(f"zip://{ROOT / '.cache/census/bg.zip'}").to_crs(4326)
    acs = pd.read_csv(ROOT / ".cache/census/acs_b25002.dat", sep="|", dtype={"GEO_ID": str},
                      usecols=["GEO_ID", "B25002_E001", "B25002_E002", "B25002_E003"])
    acs = acs[acs["GEO_ID"].str.startswith("1500000US06")]
    acs["BG"] = acs["GEO_ID"].str[9:]
    bg = bg.merge(acs, left_on="GEOID", right_on="BG")
    bg = bg[bg.intersects(box(*bbox))].copy()
    bm = bg.to_crs(3857)
    frac = bm.intersection(gpd.GeoSeries([box(*bbox)], crs=4326).to_crs(3857).iloc[0]).area / bm.area
    bg["units_in"] = bg["B25002_E001"].clip(lower=0) * frac.values
    bg["occ_in"] = bg["B25002_E002"].clip(lower=0) * frac.values
    bg["vac_in"] = bg["B25002_E003"].clip(lower=0) * frac.values
    return bg


def people_and_homes(buildings, bbox, node_xy, ids):
    tracts = load_tracts(bbox)
    bgs = load_blockgroups(bbox)
    people, homes = R.assign_people(buildings, tracts, node_xy, ids, bgs)
    occ = {"units": int(round(bgs["units_in"].sum())), "occupied": int(round(bgs["occ_in"].sum())),
           "vacant": int(round(bgs["vac_in"].sum())), "blockgroups": int(len(bgs)),
           "source": "ACS 2018-22 5-year, table B25002 (block group)"}
    return tracts, people, homes, occ


def build_area(a):
    print(f"\n== {a['id']}: {a['name']}")
    bbox = a["bbox"]
    transform, width, height = T.mercator_grid(bbox)
    print(f"  grid {width}x{height}")
    dem, dem_max, dem_src = T.elevation(bbox, transform, width, height)
    # Water thresholds follow local mean sea level (0.75 m NAVD88 at Long Beach to 1.05 m in the
    # Carquinez Strait); they were set at San Francisco, where MSL is 0.97 m.
    msl = TD.msl_navd(a["station"])
    sea, sea_src = T.open_water(bbox, transform, width, height, dem_max, low_below=msl - 0.47)
    dem_src["water"] = sea_src
    # A 10 m water pixel can overlap a seawall: only seed water where the lidar ground is actually low.
    sea &= np.isnan(dem_max) | (dem_max < msl + 0.03)
    print(f"  dem coverage 1m={dem_src['lidar_1m_coverage']} lidar={dem_src['lidar_coverage']} tiles={len(dem_src['usgs_1m_tiles'])}, sea cells {int(sea.sum())}")
    barrier, n_int = T.close_interior_drainage(dem, dem_max, sea, below=msl + 0.23)
    dem_src["msl_navd"] = msl
    dem_src["interior_drainage_cells"] = n_int
    fill = T.fill_levels(barrier, sea)
    if a.get("exclude"):
        # Parts of the map that belong to a neighbouring area: never shown as flooded here.
        inv = ~transform
        for x0, y0, x1, y1 in a["exclude"]:
            (mx0, my1), (mx1, my0) = TO_M.transform(x0, y1), TO_M.transform(x1, y0)
            c0, r0 = inv * (mx0, my1); c1, r1 = inv * (mx1, my0)
            fill[max(0, int(r0)):max(0, int(r1) + 1), max(0, int(c0)):max(0, int(c1) + 1)] = np.inf
    T.encode_png(dem, fill, OUT / f"{a['id']}.png")

    roads, places, buildings = R.fetch(a)
    coords, edges, inside = R.build_graph(roads, bbox, a.get("exclude", ()))
    edges = R.edge_levels(edges, coords, inside, dem, fill, transform)

    # Node table: index 0 is OUT (every road end outside the study area).
    ids = sorted({nd for e in edges for nd in (e["a"], e["b"]) if inside(nd)})
    index = {nd: i + 1 for i, nd in enumerate(ids)}
    node = lambda nd: index.get(nd, 0)
    nodes = [[round(coords[nd][0], 6), round(coords[nd][1], 6)] for nd in ids]
    names, kinds = [], []
    out_edges = []
    for e in edges:
        a_, b_ = node(e["a"]), node(e["b"])
        if a_ == b_:
            continue
        geom = []
        for nd in e["nodes"]:
            geom.append([round(coords[nd][0], 6), round(coords[nd][1], 6)])
        nm = e["name"]
        if nm not in names:
            names.append(nm)
        if e["kind"] not in kinds:
            kinds.append(e["kind"])
        cm = lambda v: None if v is None else int(round(v * 100))
        out_edges.append([a_, b_, cm(e["wet"]), cm(e["block"]), int(round(e["length"])),
                          names.index(nm), kinds.index(e["kind"]), 1 if e["elevated"] else 0, geom])

    node_xy = np.array(TO_M.transform([n[0] for n in nodes], [n[1] for n in nodes])).T
    tracts, people, homes, occ = people_and_homes(buildings, bbox, node_xy, ids)
    pop = [round(people.get(nd, 0.0), 2) for nd in ids]
    hom = [round(homes.get(nd, 0.0), 2) for nd in ids]

    from scipy.spatial import cKDTree
    tree = cKDTree(node_xy)
    w, s, e_, n = bbox
    pl = []
    for el in places["elements"]:
        lon = el.get("lon", el.get("center", {}).get("lon"))
        lat = el.get("lat", el.get("center", {}).get("lat"))
        if lon is None:
            continue
        tags = el.get("tags", {})
        kind = tags["amenity"]
        ins = w <= lon <= e_ and s <= lat <= n
        if kind != "hospital" and not ins:
            continue
        snap = int(tree.query(TO_M.transform(lon, lat))[1]) + 1 if ins else 0
        pl.append({"kind": kind, "name": tags.get("name", kind.replace("_", " ").title()),
                   "lon": round(lon, 6), "lat": round(lat, 6), "node": snap, "inside": ins})

    st = a["station"]
    off_st = a.get("offset_station", st)
    print("  tides…")
    data = {
        "id": a["id"], "name": a["name"], "region": a["region"], "bbox": bbox,
        "image": {"file": f"{a['id']}.png", "width": width, "height": height, "coords": image_corners(transform, width, height)},
        "station": {"id": st, "name": a["station_name"], "offset_station": off_st},
        "offsets": TD.scenario_offsets(off_st),
        "recent": TD.recent_offset(off_st),
        "tides": TD.season_series(st, *SEASON),
        "nodes": nodes, "pop": pop, "homes": hom, "occupancy": occ, "edges": out_edges, "names": names, "kinds": kinds, "places": pl,
        "dem": dem_src,
        "tracts": {"count": int(len(tracts)), "pop_in": int(tracts["pop_in"].sum())},
    }
    evs = []
    for ev in a.get("events", []):
        d = dt.date.fromisoformat(ev["date"])
        obs = TD.observed_6min(st, d)
        pred = TD.predictions(st, d, d, interval="6")
        evs.append({**ev, "peak": round(float(obs.max()), 3), "peak_time": obs.idxmax().strftime("%H:%M"),
                    "predicted_peak": round(float(pred.max()), 3)})
    data["events"] = evs
    (OUT / f"{a['id']}.json").write_text(json.dumps(data, separators=(",", ":")))
    print(f"  nodes {len(nodes)} edges {len(out_edges)} residents≈{sum(pop):.0f} places {len(pl)}")
    return {"id": a["id"], "name": a["name"], "region": a["region"], "bbox": bbox}


META_KEYS = ("id", "name", "region", "group", "bbox", "station", "station_name", "known_issue", "issue_sources")


if __name__ == "__main__":
    # .venv/bin/python pipeline/build.py [--force] [area ...]
    # Areas build independently (several processes can run at once); scripts/stats.mjs then writes
    # the index (areas.json) from areas_meta.json and whichever area files exist.
    import traceback
    args = sys.argv[1:]
    force = "--force" in args
    want = {x for x in args if not x.startswith("--")}
    (OUT / "areas_meta.json").write_text(json.dumps([{k: a[k] for k in META_KEYS if k in a} for a in AREAS], indent=1))
    for a in AREAS:
        if want and a["id"] not in want:
            continue
        if not force and (OUT / f"{a['id']}.json").exists() and (OUT / f"{a['id']}.png").exists():
            print(f"skip {a['id']} (built)")
            continue
        try:
            build_area(a)
        except Exception:
            print(f"FAILED {a['id']}")
            traceback.print_exc()
