// Statewide live view: every mapped California shoreline at once.
// Each area's index entry carries a precomputed cut-off curve (people, homes and km of road at every
// water level), so the live water at its NOAA gauge turns into "who is cut off" without loading the area.
import { gauge, pacific, slotOf } from "./live.js";

export const lookup = (curve, key, cm) => {
  const k = Math.round(cm) - curve.lo;
  if (k < 0) return 0;
  const arr = curve[key];
  return arr[Math.min(k, arr.length - 1)];
};

/** Latest reading, anomaly and 48-hour persistence forecast at every gauge, applied to every area. */
export async function statewideLive(index) {
  const stations = [...new Set(index.map((a) => a.station))];
  const got = await Promise.allSettled(stations.map((s) => gauge(s)));
  const G = {};
  stations.forEach((s, i) => { if (got[i].status === "fulfilled") G[s] = got[i].value; });
  const now = pacific(), nowI = slotOf(now.h, now.m);
  const rows = index.map((a) => {
    const g = G[a.station];
    if (!g) return { ...a, live: null };
    const res = Math.round(g.residual * 100);
    let max = -1e9, at = null, n = 0;
    for (const d of [...g.pred.keys()].sort().filter((d) => d >= now.date).slice(0, 3)) {
      g.pred.get(d).forEach((v, i) => {
        if (v === null || (d === now.date && i < nowI) || n >= 192) return;
        n++;
        if (v + res > max) { max = v + res; at = { d, i }; }
      });
    }
    const nowCm = Math.round(g.latest.v * 100);
    return { ...a, live: {
      station: g.station, latestT: g.latest.t, nowCm, residualCm: res,
      nowCut: lookup(a.curve, "cut", nowCm), nowHomes: lookup(a.curve, "homes", nowCm),
      maxCm: max, maxAt: at, maxCut: lookup(a.curve, "cut", max), maxHomes: lookup(a.curve, "homes", max),
    } };
  });
  return { rows, stations: Object.keys(G).length, of: stations.length, fetchedAt: Date.now() };
}
