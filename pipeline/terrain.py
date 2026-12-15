"""Ground elevation and the water level at which the bay can reach each spot.

A "bathtub" flood map marks every cell lower than the water as flooded, even a low yard behind a
seawall. Islanded instead asks: is there a path from open water to this cell that never climbs
above the water level? The lowest such water level is the cell's *fill level*. It is computed for
every cell at once with morphological reconstruction (the priority-flood idea), so any tide or
scenario later becomes one comparison per cell: flooded when water >= fill level.
"""
import math

import numpy as np
import planetary_computer as pc
import pystac_client
import rasterio
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from rasterio.warp import reproject
from scipy import ndimage
from skimage.morphology import reconstruction

STAC = "https://planetarycomputer.microsoft.com/api/stac/v1"
NEVER = 99.0          # fill level for cells the sea cannot reach
PIXEL_M = 3.0         # ground resolution in metres


def _catalog():
    return pystac_client.Client.open(STAC, modifier=pc.sign_inplace)


def mercator_grid(bbox, pixel_m=PIXEL_M):
    """A Web Mercator grid over bbox, so the output image lines up exactly with the web map."""
    w, s, e, n = bbox
    to_x = lambda lon: lon * 20037508.34 / 180
    to_y = lambda lat: math.log(math.tan((90 + lat) * math.pi / 360)) * 6378137
    scale = 1 / math.cos(math.radians((s + n) / 2))
    px = pixel_m * scale
    x0, x1, y0, y1 = to_x(w), to_x(e), to_y(s), to_y(n)
    width, height = int((x1 - x0) / px), int((y1 - y0) / px)
    return from_origin(x0, y1, px, px), width, height


def _mosaic(items, asset, transform, width, height, resampling, nodata):
    out = np.full((height, width), np.nan, dtype="float32")
    for it in items:
        with rasterio.open(it.assets[asset].href) as src:
            tmp = np.full((height, width), np.nan, dtype="float32")
            reproject(rasterio.band(src, 1), tmp, src_nodata=src.nodata if src.nodata is not None else nodata,
                      dst_transform=transform, dst_crs="EPSG:3857", dst_nodata=np.nan, resampling=resampling)
            fill = np.isnan(out) & ~np.isnan(tmp)
            out[fill] = tmp[fill]
    return out


TNM = "https://tnmaccess.nationalmap.gov/api/v1/products"
GDAL_ENV = {"GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR", "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif",
            "GDAL_HTTP_MULTIRANGE": "YES", "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES": "YES", "VSI_CACHE": "TRUE"}


def usgs_1m_tiles(bbox):
    import requests
    r = requests.get(TNM, params={"datasets": "Digital Elevation Model (DEM) 1 meter", "outputFormat": "JSON",
                                  "bbox": ",".join(map(str, bbox)), "max": 50}, timeout=120)
    r.raise_for_status()
    items = [{"url": i["downloadURL"], "name": i["downloadURL"].split("/")[-1], "date": i.get("publicationDate") or ""}
             for i in r.json().get("items", []) if i.get("downloadURL", "").endswith(".tif")]
    return sorted(items, key=lambda i: i["date"], reverse=True)


def _read_window_into(dem, dem_max, url, transform, width, height):
    """Read only the part of a remote 1 m GeoTIFF under our grid and fill empty cells of both grids.

    dem gets the average height in each 3 m cell (for water depth on roads); dem_max gets the highest
    (so a 0.5 m wide seawall or bulkhead still blocks water instead of being averaged away).
    """
    from rasterio.warp import transform_bounds
    from rasterio.windows import from_bounds
    x0, y1 = transform * (0, 0)
    x1, y0 = transform * (width, height)
    try:
        with rasterio.Env(**GDAL_ENV), rasterio.open(url) as src:
            b = transform_bounds("EPSG:3857", src.crs, x0, y0, x1, y1, densify_pts=21)
            win = from_bounds(*b, transform=src.transform).round_offsets().round_lengths()
            win = win.intersection(rasterio.windows.Window(0, 0, src.width, src.height))
            if win.width < 2 or win.height < 2:
                return False
            arr = src.read(1, window=win, masked=True).filled(np.nan).astype("float32")
            wt = src.window_transform(win)
            outs = []
            for rs in (Resampling.average, Resampling.max):
                tmp = np.full((height, width), np.nan, dtype="float32")
                reproject(arr, tmp, src_transform=wt, src_crs=src.crs, src_nodata=np.nan, dst_transform=transform,
                          dst_crs="EPSG:3857", dst_nodata=np.nan, resampling=rs)
                tmp[(tmp < -50) | (tmp > 3000)] = np.nan
                outs.append(tmp)
            del arr
    except Exception as e:
        print(f"  skip {url.split('/')[-1]}: {e}")
        return False
    g = np.isnan(dem) & ~np.isnan(outs[0]) & ~np.isnan(outs[1])
    dem[g] = outs[0][g]
    dem_max[g] = outs[1][g]
    return bool(g.any())


def _retry(fn, tries=5):
    import time
    for i in range(tries):
        try:
            return fn()
        except Exception as e:
            if i == tries - 1:
                raise
            print(f"  retry after: {e}")
            time.sleep(5 * (i + 1))


def elevation(bbox, transform, width, height):
    """Bare-earth elevation in NAVD88 metres, best source first:
    1. USGS 3DEP 1 m lidar DEMs (The National Map), newest survey wins where they overlap
    2. USGS 3DEP 2 m lidar DTM on Planetary Computer
    3. USGS 3DEP 1/3 arc-second (10 m) seamless DEM for anything left
    """
    dem = np.full((height, width), np.nan, dtype="float32")
    dem_max = dem.copy()
    tiles = _retry(lambda: usgs_1m_tiles(bbox))
    used = []
    for t in tiles:
        if _read_window_into(dem, dem_max, t["url"], transform, width, height):
            used.append(t["name"])
    cov1 = float(1 - np.isnan(dem).mean())
    cat = _catalog()
    if np.isnan(dem).any():
      try:
        lidar = _retry(lambda: list(cat.search(collections=["3dep-lidar-dtm"], bbox=bbox).items()))
        lidar.sort(key=lambda i: i.properties.get("end_datetime") or i.properties.get("datetime") or "", reverse=True)
        dem2 = _retry(lambda: _mosaic(lidar, "data", transform, width, height, Resampling.bilinear, -9999))
        g = np.isnan(dem) & ~np.isnan(dem2)
        dem[g] = dem2[g]
        dem_max[g] = dem2[g]
      except Exception as e:
        print(f"  2 m lidar fallback unavailable: {e}")
    gaps = np.isnan(dem)
    source = {"usgs_1m_tiles": used, "lidar_1m_coverage": round(cov1, 4),
              "lidar_coverage": round(float(1 - gaps.mean()), 4)}
    if gaps.any():
      try:
        seamless = _retry(lambda: [i for i in cat.search(collections=["3dep-seamless"], bbox=bbox).items() if i.properties.get("gsd") == 10])
        dem10 = _retry(lambda: _mosaic(seamless, "data", transform, width, height, Resampling.bilinear, -999999))
        dem[gaps] = dem10[gaps]
        dem_max[gaps] = dem10[gaps]
      except Exception as e:
        print(f"  10 m fallback unavailable, gaps left empty: {e}")
    bad = (dem < -50) | (dem > 3000)
    dem[bad] = np.nan
    dem_max[bad] = np.nan
    return dem, dem_max, source


def _edge_connected(mask):
    labels, _ = ndimage.label(mask, structure=np.ones((3, 3)))
    edge = np.unique(np.concatenate([labels[0], labels[-1], labels[:, 0], labels[:, -1]]))
    return np.isin(labels, edge[edge > 0])


def open_water(bbox, transform, width, height, dem_max=None, low_below=0.5):
    """Permanent water from ESA WorldCover 10 m (class 80), kept only where it connects to the map edge.

    Requiring a link to the edge keeps out freshwater ponds and lagoons behind gates, which the sea
    cannot fill directly.
    """
    # Lidar: hydro-flattened water and tidal channels sit well below mean sea level (~0.9-1.0 m NAVD88
    # on this coast). Ground under 0.5 m that links to the map edge is open water.
    low = np.zeros((height, width), bool) if dem_max is None else (np.isnan(dem_max) | (dem_max < low_below))
    try:
        items = _retry(lambda: list(_catalog().search(collections=["esa-worldcover"], bbox=bbox).items()), tries=2)
        items.sort(key=lambda i: i.properties.get("esa_worldcover:product_version", ""), reverse=True)
        wc = _retry(lambda: _mosaic(items, "map", transform, width, height, Resampling.nearest, 0), tries=2)
        water = (wc == 80) | low
        source = "worldcover+lidar"
    except Exception as e:
        print(f"  WorldCover unavailable, using lidar only: {e}")
        water = low
        source = "lidar"
    return _edge_connected(water), source


GATE_PX = 0   # optional: seal channels narrower than ~2*GATE_PX*3 m = 18 m: culverts and outfalls are assumed gated


def seal_small_channels(dem_max, sea, radius=GATE_PX):
    """Grayscale morphological closing: fills troughs narrower than the disk, keeps everything else.

    On San Francisco Bay, drainage outfalls through levees and culverts under roads almost always
    carry one-way flap gates that keep the tide out. Lidar sees the channel but not the gate, so a
    plain connectivity model sends the bay up every outfall into towns behind the levees. Closing
    the barrier surface seals channels under ~18 m wide; wide tidal creeks and sloughs stay open.
    """
    yy, xx = np.mgrid[-radius:radius + 1, -radius:radius + 1]
    disk = (xx ** 2 + yy ** 2) <= radius ** 2
    g = np.where(np.isnan(dem_max), -20.0, dem_max)
    g[sea] = -20.0
    closed = ndimage.grey_closing(g, footprint=disk)
    return np.maximum(g, closed)


PUMPED_BELOW = 1.2  # m NAVD88: interior water and channels lower than this, not open to the bay


def close_interior_drainage(dem, dem_max, sea, below=PUMPED_BELOW):
    """Treat drainage channels and ponds behind the shoreline as closed to the tide.

    Ground this low that is not part of the open bay is drainage inside a levee (ditches, lagoons,
    pump-station forebays). Around the Bay these drain out through flap gates and pumps, so the tide
    can't flow back up them. Marking them as barriers stops the model sending the bay along a
    town's own storm-drain channels; land higher than this still floods if the shoreline is topped.
    """
    interior = (np.where(np.isnan(dem), 99, dem) < below) & ~sea
    out = dem_max.copy()
    out[interior] = np.nan   # NaN and not sea -> never floods
    return out, int(interior.sum())


def fill_levels(dem_max, sea, gate_px=GATE_PX):
    """Lowest water level (m NAVD88) at which the sea can reach each cell, travelling 8-connected.

    Uses the highest ground in each cell, so thin walls hold water back, with small channels sealed
    (see seal_small_channels). Cells with no elevation data are treated as never flooding.
    """
    barrier = seal_small_channels(dem_max, sea, gate_px) if gate_px else np.where(np.isnan(dem_max), -20.0, dem_max)
    ground = np.where(np.isnan(dem_max) & ~sea, NEVER, barrier).astype("float64")
    ground[sea] = -20.0
    seed = np.full_like(ground, max(NEVER, float(ground.max())))
    seed[sea] = -20.0
    filled = reconstruction(seed, ground, method="erosion", footprint=np.ones((3, 3)))
    filled[sea] = -20.0
    return filled.astype("float32")


def encode_png(dem, fill, path, max_level=6.0):
    """Pack the flood model into an RGB image for the browser.

    R,G: fill level in centimetres + 1000 (16-bit), 65535 = never floods below max_level
    B  : extra depth below the fill level, (fill - ground) in 2 cm steps, capped at 255
    The browser colours a pixel when water >= fill and its depth = (water - fill) + B*0.02.
    """
    from PIL import Image
    f = np.where(fill > max_level, 65535, np.clip(np.round(fill * 100) + 1000, 0, 65534)).astype("uint16")
    ground = np.where(np.isnan(dem), fill, dem)
    extra = np.clip(np.round((fill - ground) / 0.02), 0, 255).astype("uint8")
    extra[f == 65535] = 0
    rgb = np.dstack([(f >> 8).astype("uint8"), (f & 255).astype("uint8"), extra])
    Image.fromarray(rgb, "RGB").save(path, optimize=True)
