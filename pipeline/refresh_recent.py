"""Recompute "this winter so far" (last 30 days observed minus predicted) for every built area, so all
areas use the same 30-day window. Run after building, then `node scripts/stats.mjs`.

    .venv/bin/python pipeline/refresh_recent.py
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import tides as TD
from areas import AREAS
from build import OUT

for a in AREAS:
    p = OUT / f"{a['id']}.json"
    if not p.exists():
        continue
    d = json.loads(p.read_text())
    st = a.get("offset_station", a["station"])
    old = d.get("recent", {}).get("offset")
    d["recent"] = TD.recent_offset(st)
    p.write_text(json.dumps(d, separators=(",", ":")))
    print(f"{a['id']:14} gauge {st}: {old} -> {d['recent']['offset']} ({d['recent']['from']}..{d['recent']['to']})")
