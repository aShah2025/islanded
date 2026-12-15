"""NOAA CO-OPS tide data: king tide predictions and El Nino / storm offsets measured from past winters.

All water levels are metres above NAVD88, the same vertical datum as the USGS lidar elevation,
so a tide level can be compared directly with the ground.
"""
import datetime as dt
import json
from pathlib import Path

import numpy as np
import pandas as pd
import requests

API = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter"
CACHE = Path(__file__).resolve().parent.parent / ".cache" / "noaa"
CACHE.mkdir(parents=True, exist_ok=True)

# Winters (Dec 1 - end of Feb) used to measure how far water ran above the tide prediction.
EL_NINO_WINTERS = [1997, 2015, 2023]          # strong El Nino: 1997-98, 2015-16, 2023-24
BASELINE_WINTERS = [2012, 2013, 2016, 2019]   # ENSO-neutral or weak winters for comparison


def _get(params):
    key = "_".join(f"{k}={v}" for k, v in sorted(params.items()))
    path = CACHE / f"{key}.json"
    if path.exists():
        return json.loads(path.read_text())
    base = {"units": "metric", "format": "json", "application": "islanded_hackathon"}
    r = requests.get(API, params={**base, **params}, timeout=60)
    r.raise_for_status()
    data = r.json()
    if "error" in data:
        raise RuntimeError(f"NOAA error for {params}: {data['error']}")
    path.write_text(json.dumps(data))
    return data


def predictions(station, start, end, interval="15", tz="lst_ldt"):
    """Tide predictions as a Series in metres NAVD88, fetched a month at a time."""
    out = []
    cur = start
    while cur <= end:
        stop = min(end, (cur.replace(day=1) + dt.timedelta(days=32)).replace(day=1) - dt.timedelta(days=1))
        d = _get({"product": "predictions", "station": station, "datum": "NAVD", "interval": interval,
                  "time_zone": tz, "begin_date": cur.strftime("%Y%m%d"), "end_date": stop.strftime("%Y%m%d")})
        out += d["predictions"]
        cur = stop + dt.timedelta(days=1)
    s = pd.Series([float(p["v"]) for p in out], index=pd.to_datetime([p["t"] for p in out]))
    return s[~s.index.duplicated()]


def observed_hourly(station, start, end):
    """Verified hourly water heights (GMT), metres NAVD88. Requests are capped at a year each."""
    d = _get({"product": "hourly_height", "station": station, "datum": "NAVD", "time_zone": "gmt",
              "begin_date": start.strftime("%Y%m%d"), "end_date": end.strftime("%Y%m%d")})
    rows = [r for r in d.get("data", []) if r["v"] not in ("", None)]
    return pd.Series([float(r["v"]) for r in rows], index=pd.to_datetime([r["t"] for r in rows]))


def observed_6min(station, day, tz="lst_ldt"):
    d = _get({"product": "water_level", "station": station, "datum": "NAVD", "time_zone": tz,
              "begin_date": day.strftime("%Y%m%d"), "end_date": day.strftime("%Y%m%d")})
    rows = [r for r in d.get("data", []) if r["v"] not in ("", None)]
    return pd.Series([float(r["v"]) for r in rows], index=pd.to_datetime([r["t"] for r in rows]))


def winter_residuals(station, year):
    """Observed minus predicted water level, hourly, for Dec 1 `year` to Feb end `year+1`."""
    start, end = dt.date(year, 12, 1), dt.date(year + 1, 3, 1) - dt.timedelta(days=1)
    try:
        obs = observed_hourly(station, start, end)
    except Exception as e:  # station may not have records that far back
        print(f"  no observations for {station} winter {year}: {e}")
        return None
    pred = predictions(station, start, end, interval="h", tz="gmt")
    res = (obs - pred).dropna()
    return res if len(res) > 24 * 30 else None


def scenario_offsets(station):
    """How much higher than NOAA's prediction the water ran, in metres, from past winters.

    typical  : mean residual over ENSO-neutral winters (includes sea level rise since the tidal epoch)
    elnino   : mean residual over strong El Nino winters
    storm    : 99th percentile hourly residual in strong El Nino winters (a stormy day in such a winter)
    """
    en = {y: r for y in EL_NINO_WINTERS if (r := winter_residuals(station, y)) is not None}
    base = {y: r for y in BASELINE_WINTERS if (r := winter_residuals(station, y)) is not None}
    en_all, base_all = pd.concat(en.values()), pd.concat(base.values())
    label = lambda y: f"{y}-{str(y + 1)[2:]}"
    return {
        "typical": round(float(base_all.mean()), 3),
        "elnino": round(float(en_all.mean()), 3),
        "storm": round(float(np.percentile(en_all, 99)), 3),
        "winters_elnino": [label(y) for y in en],
        "winters_baseline": [label(y) for y in base],
    }


# "This winter so far" uses one fixed, published window for every area (30 days to Dec 13, 2026), so
# the scenario and the write-up stay reproducible. The live view uses the latest hour's residual instead.
RECENT_END = dt.date(2026, 12, 13)


def recent_offset(station, days=30, end=None):
    """Mean observed-minus-predicted over `days` days ending `end`: how high this winter is running."""
    end = end or RECENT_END
    start = end - dt.timedelta(days=days - 1)
    d = _get({"product": "water_level", "station": station, "datum": "NAVD", "time_zone": "gmt",
              "begin_date": start.strftime("%Y%m%d"), "end_date": end.strftime("%Y%m%d")})
    rows = [r for r in d.get("data", []) if r["v"] not in ("", None)]
    obs = pd.Series([float(r["v"]) for r in rows], index=pd.to_datetime([r["t"] for r in rows]))
    pred = predictions(station, start, end, interval="6", tz="gmt")
    res = (obs - pred).dropna()
    return {"offset": round(float(res.mean()), 3), "from": str(start), "to": str(end),
            "hours": round(len(res) / 10)}


def season_series(station, start, end):
    """15-minute predictions per day, in centimetres NAVD88, for the browser."""
    s = predictions(station, start, end, interval="15")
    days = {}
    for day, grp in s.groupby(s.index.date):
        if len(grp) == 96:
            days[str(day)] = [int(round(v * 100)) for v in grp.values]
    return days


def msl_navd(station):
    """Mean sea level at the gauge, in metres above NAVD88 (NOAA tidal datums, current epoch)."""
    path = CACHE / f"datums_{station}.json"
    if path.exists():
        d = json.loads(path.read_text())
    else:
        r = requests.get(f"https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations/{station}/datums.json",
                         params={"units": "metric"}, timeout=60)
        r.raise_for_status()
        d = r.json()
        path.write_text(json.dumps(d))
    v = {x["name"]: x["value"] for x in d.get("datums", []) if x.get("value") is not None}
    return round(v["MSL"] - v["NAVD88"], 3)
