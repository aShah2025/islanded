"""Recompute residents and occupied homes per road node without rebuilding terrain or tides.

    .venv/bin/python pipeline/refresh_people.py
"""
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import roads as R
from areas import AREAS
from build import OUT, TO_M, people_and_homes

for a in AREAS:
    p = OUT / f"{a['id']}.json"
    d = json.loads(p.read_text())
    _, _, buildings = R.fetch(a)
    n = len(d["nodes"])
    xy = np.array(TO_M.transform([x for x, _ in d["nodes"]], [y for _, y in d["nodes"]])).T
    ids = list(range(n))
    tracts, people, homes, occ = people_and_homes(buildings, a["bbox"], xy, ids)
    old = sum(d["pop"])
    d["pop"] = [round(people.get(i, 0.0), 2) for i in ids]
    d["homes"] = [round(homes.get(i, 0.0), 2) for i in ids]
    d["occupancy"] = occ
    p.write_text(json.dumps(d, separators=(",", ":")))
    print(f"{a['id']}: residents {old:.0f} -> {sum(d['pop']):.0f}, occupied homes {sum(d['homes']):.0f}, {occ}")
