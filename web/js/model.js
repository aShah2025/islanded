// Islanded network model. Pure functions, shared by the web app and scripts/stats.mjs.
//
// Area data (from pipeline/build.py):
//   nodes[i-1] = [lon, lat] for node i; node 0 is OUT, the road network beyond the study area
//   pop[i-1]   = estimated residents whose nearest road node is i
//   homes[i-1] = estimated occupied homes there (Census block-group occupancy; optional)
//   edges[k]   = [a, b, wetCm, blockCm, lengthM, nameIdx, kindIdx, elevated, geometry]
// All water levels are centimetres above NAVD88.

export const E = { A: 0, B: 1, WET: 2, BLOCK: 3, LEN: 4, NAME: 5, KIND: 6, ELEV: 7, GEOM: 8 };

export function prepare(area) {
  const n = area.nodes.length + 1;
  const adj = Array.from({ length: n }, () => []);
  area.edges.forEach((e, k) => { adj[e[E.A]].push(k); adj[e[E.B]].push(k); });
  const pop = new Float64Array(n);
  area.pop.forEach((p, i) => { pop[i + 1] = p; });
  const homes = new Float64Array(n);
  (area.homes || []).forEach((h, i) => { homes[i + 1] = h; });
  const m = { ...area, n, adj, popArr: pop, homesArr: homes };
  // Roads that can't reach the wider region even when dry (private loops, gaps in the map)
  // are left out of every count, so a data gap is never reported as a flood.
  m.dryReach = reach(m, () => true, 0);
  m.totalPop = 0;
  for (let i = 1; i < n; i++) if (m.dryReach[i]) m.totalPop += pop[i];
  return m;
}

export const isBlocked = (e, levelCm) => e[E.BLOCK] !== null && e[E.BLOCK] <= levelCm;
export const isWet = (e, levelCm) => e[E.WET] !== null && e[E.WET] <= levelCm;

// Nodes reachable from `start` using edges that pass `open(edge, k)`.
export function reach(m, open, start = 0) {
  const seen = new Uint8Array(m.n);
  const stack = [start];
  seen[start] = 1;
  while (stack.length) {
    const u = stack.pop();
    for (const k of m.adj[u]) {
      const e = m.edges[k];
      if (!open(e, k)) continue;
      const v = e[E.A] === u ? e[E.B] : e[E.A];
      if (!seen[v]) { seen[v] = 1; stack.push(v); }
    }
  }
  return seen;
}

// Who is cut off from the wider region at a water level, and which roads are under water.
export function assess(m, levelCm, raised = new Set()) {
  const open = (e, k) => raised.has(k) || !isBlocked(e, levelCm);
  const ok = reach(m, open, 0);
  let cutPop = 0, cutHomes = 0, cutNodes = 0;
  const cut = new Uint8Array(m.n);
  for (let i = 1; i < m.n; i++) {
    if (m.dryReach[i] && !ok[i]) { cut[i] = 1; cutPop += m.popArr[i]; cutHomes += m.homesArr[i]; cutNodes++; }
  }
  let blockedKm = 0, wetKm = 0;
  m.edges.forEach((e, k) => {
    if (raised.has(k)) return;
    if (isBlocked(e, levelCm)) blockedKm += e[E.LEN] / 1000;
    else if (isWet(e, levelCm)) wetKm += e[E.LEN] / 1000;
  });
  return { cut, cutPop, cutHomes, cutNodes, blockedKm, wetKm, reachable: ok };
}

// Binary heap for Dijkstra.
class Heap {
  constructor() { this.a = []; }
  push(x) { const a = this.a; a.push(x); let i = a.length - 1; while (i) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() { const a = this.a, top = a[0], last = a.pop(); if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let s = i; if (l < a.length && a[l][0] < a[s][0]) s = l; if (r < a.length && a[r][0] < a[s][0]) s = r; if (s === i) break; [a[s], a[i]] = [a[i], a[s]]; i = s; } } return top; }
  get size() { return this.a.length; }
}

// Shortest route by length, avoiding blocked roads. Returns { edges, length } or null.
export function route(m, from, to, levelCm, raised = new Set()) {
  const dist = new Float64Array(m.n).fill(Infinity), via = new Int32Array(m.n).fill(-1);
  const h = new Heap();
  dist[from] = 0; h.push([0, from]);
  while (h.size) {
    const [d, u] = h.pop();
    if (d > dist[u]) continue;
    if (u === to) break;
    for (const k of m.adj[u]) {
      const e = m.edges[k];
      if (!raised.has(k) && isBlocked(e, levelCm)) continue;
      const v = e[E.A] === u ? e[E.B] : e[E.A];
      const nd = d + e[E.LEN];
      if (nd < dist[v]) { dist[v] = nd; via[v] = k; h.push([nd, v]); }
    }
  }
  if (!isFinite(dist[to])) return null;
  const path = [];
  for (let v = to; v !== from;) { const k = via[v]; path.push(k); const e = m.edges[k]; v = e[E.A] === v ? e[E.B] : e[E.A]; }
  return { edges: path.reverse(), length: dist[to] };
}

// The engineering plan: which flooded stretches to raise first.
//
// Each round, run Dijkstra outward from OUT where open road costs nothing and a flooded road costs
// its length. That gives, for every cut-off node, the fewest metres of road that would have to be
// raised to reconnect it. Group cut-off nodes by the raise they'd need, score each candidate raise
// by residents reconnected per metre of road, take the best, and repeat until everyone is
// reconnected or the step limit is hit. Greedy, so it is a strong plan rather than a proven optimum.
export function raisePlan(m, levelCm, maxSteps = 8) {
  const raised = new Set();
  const steps = [];
  for (let step = 0; step < maxSteps; step++) {
    const now = assess(m, levelCm, raised);
    if (now.cutPop < 1) break;
    const cost = new Float64Array(m.n).fill(Infinity), via = new Int32Array(m.n).fill(-1);
    const h = new Heap();
    cost[0] = 0; h.push([0, 0]);
    while (h.size) {
      const [d, u] = h.pop();
      if (d > cost[u]) continue;
      for (const k of m.adj[u]) {
        const e = m.edges[k];
        const flooded = !raised.has(k) && isBlocked(e, levelCm);
        const v = e[E.A] === u ? e[E.B] : e[E.A];
        const nd = d + (flooded ? e[E.LEN] : 0);
        if (nd < cost[v]) { cost[v] = nd; via[v] = k; h.push([nd, v]); }
      }
    }
    // For every cut-off node, the set of flooded edges on its cheapest way out.
    const pathOf = (v) => {
      const ks = [];
      while (v !== 0 && via[v] >= 0) { const k = via[v], e = m.edges[k]; if (!raised.has(k) && isBlocked(e, levelCm)) ks.push(k); v = e[E.A] === v ? e[E.B] : e[E.A]; }
      return ks;
    };
    const candidates = new Map();
    for (let i = 1; i < m.n; i++) {
      if (!now.cut[i] || !isFinite(cost[i])) continue;
      const ks = pathOf(i);
      if (!ks.length) continue;
      const key = ks.slice().sort((x, y) => x - y).join(",");
      if (!candidates.has(key)) candidates.set(key, ks);
    }
    let best = null;
    for (const ks of candidates.values()) {
      const trial = new Set([...raised, ...ks]);
      const gain = now.cutPop - assess(m, levelCm, trial).cutPop;
      const metres = ks.reduce((s, k) => s + m.edges[k][E.LEN], 0);
      const score = gain / Math.max(metres, 10);
      if (gain >= 1 && (!best || score > best.score)) best = { ks, gain, metres, score };
    }
    if (!best) break;
    best.ks.forEach((k) => raised.add(k));
    const raiseCm = Math.max(...best.ks.map((k) => levelCm - m.edges[k][E.BLOCK] + 1));
    const names = [...new Set(best.ks.map((k) => m.names[m.edges[k][E.NAME]]).filter(Boolean))];
    steps.push({ edges: best.ks, people: best.gain, metres: best.metres, raiseCm, names });
  }
  return steps;
}

// Water level over a day for a scenario: NOAA prediction plus a measured offset.
export function dayLevels(area, date, offsetM) {
  const t = area.tides[date];
  return t ? t.map((v) => v + Math.round(offsetM * 100)) : null;
}

// Hours of a day during which anyone is cut off, and the peak.
export function dayTimeline(m, levels) {
  const out = [];
  for (let i = 0; i < levels.length; i++) {
    const a = assess(m, levels[i]);
    out.push({ i, level: levels[i], cutPop: a.cutPop, blockedKm: a.blockedKm });
  }
  return out;
}

// Lowest water level at which a node is cut off: found by bisection on the level.
export function cutoffLevel(m, node, lo = -100, hi = 600) {
  if (!m.dryReach[node]) return null;
  if (assess(m, hi).reachable[node]) return null;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (assess(m, mid).reachable[node]) lo = mid; else hi = mid;
  }
  return hi;
}

// Score the model on a real flood day: are the roads people reported under water flagged
// impassable at the observed peak water level? A day officials called dry should show little.
export function scoreEvent(m, area, ev) {
  const lvl = Math.round(ev.peak * 100);
  const a = assess(m, lvl);
  const norm = (s) => (s || "").toLowerCase().replace(/^the /, "");
  const checks = (ev.roads || []).map((road) => {
    const ks = [];
    area.edges.forEach((e, k) => { if (norm(area.names[e[E.NAME]]) === norm(road)) ks.push(k); });
    const hit = ks.some((k) => isBlocked(area.edges[k], lvl));
    const wet = ks.some((k) => isWet(area.edges[k], lvl));
    return { road, found: ks.length > 0, hit, wet };
  });
  let verdict;
  if (ev.expect_dry) verdict = a.blockedKm < 1 && a.cutPop < 100 ? "match" : "false alarm";
  else if (!checks.length) verdict = "n/a";
  else {
    const n = checks.filter((c) => c.hit).length;
    verdict = n === checks.length ? "match" : n > 0 ? "partial" : ev.rain ? "miss (rain-driven)" : "miss";
  }
  return { date: ev.date, label: ev.label, peak: ev.peak, cutPop: Math.round(a.cutPop), blockedKm: +a.blockedKm.toFixed(2), checks, verdict };
}
