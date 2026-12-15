import { prepare, assess, raisePlan, route, cutoffLevel, scoreEvent, E } from "./model.js";
import { gauge, weather, pacific, slotOf } from "./live.js";
import { statewideLive } from "./statewide.js";

const GROUP_ORDER = ["North Coast", "North Bay", "East Bay", "San Francisco & Peninsula", "South Bay", "Central Coast", "Southern California"];
const CA_BOUNDS = [[-124.6, 32.4], [-116.6, 42.0]];

const $ = (id) => document.getElementById(id);
const fmt = (n) => Math.round(n).toLocaleString("en-US");
const tlabel = (i) => {
  const h = Math.floor(i / 4), m = (i % 4) * 15;
  const ap = h < 12 ? "AM" : "PM", hh = h % 12 || 12;
  return `${hh}:${String(m).padStart(2, "0")} ${ap}`;
};
const dlabel = (d) => new Date(d + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const ft = (cm) => `${(cm / 30.48).toFixed(1)} ft`;
const signed = (x) => `${x >= 0 ? "+" : "−"}${Math.abs(Math.round(x))}`;
const clock = (t) => { const [h, m] = t.slice(11, 16).split(":").map(Number); const ap = h < 12 ? "AM" : "PM"; return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${ap}`; };
const dayName = (d, today) => d === today ? "today" : new Date(d + "T12:00:00").toLocaleDateString("en-US", { weekday: "short" });

const SCEN = [
  { key: "live", name: "Live", desc: "gauge now + 48 h forecast", wide: true },
  { key: "tide", name: "Tide only", desc: "NOAA prediction" },
  { key: "typical", name: "Typical winter", desc: "ENSO-neutral winters" },
  { key: "elnino", name: "Strong El Niño", desc: "avg of 3 strong winters" },
  { key: "thisWinter", name: "This winter so far", desc: "last 30 days at gauge" },
  { key: "storm", name: "El Niño + storm", desc: "1-in-100 hours, El Niño winters", wide: true },
];

const S = { area: null, m: null, scen: "thisWinter", day: null, t: 32, event: null, home: null, plan: [], planOn: -1, playing: null, live: null, wx: null, follow: false, liveErr: null, index: [], state: null, firstLoad: true };
const LIVE_GAUGE_MS = 6 * 60e3, LIVE_WX_MS = 15 * 60e3;
let map, floodImg = null, floodCanvas, floodCtx, floodOut;

function offsetM(key) {
  const a = S.area;
  if (key === "tide") return 0;
  if (key === "thisWinter") return a.recent.offset;
  if (key === "live") return S.live ? S.live.residual : a.recent.offset;
  return a.offsets[key];
}
// Water level (cm NAVD88) for every 15-minute slot of a day in the current scenario. In Live mode,
// slots up to now are what the gauge measured; later ones are NOAA's prediction plus the current anomaly.
function series(day, scen = S.scen) {
  const base = S.area.tides[day];
  const off = Math.round(offsetM(scen) * 100);
  if (scen !== "live" || !S.live) return base.map((v) => v + off);
  const obs = S.live.obs.get(day);
  const now = pacific();
  return base.map((v, i) => {
    const past = day < now.date || (day === now.date && i <= slotOf(now.h, now.m));
    return past && obs && obs[i] !== null ? obs[i] : v + off;
  });
}
function level() {
  if (S.event) return Math.round(S.event.peak * 100);
  return series(S.day)[S.t];
}

// ---------- map ----------
function initMap() {
  map = new maplibregl.Map({
    container: "map",
    style: "https://tiles.openfreemap.org/styles/positron",
    center: [-122.5, 37.88], zoom: 13, attributionControl: { compact: true },
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  map.on("click", (ev) => pickHome(ev.lngLat));
  return new Promise((res) => map.on("load", res));
}

function setupLayers() {
  for (const id of ["flood", "roads-base", "roads-wet", "roads-blocked", "roads-cut", "roads-fix", "roads-route", "places", "home"]) if (map.getLayer(id)) map.removeLayer(id);
  for (const id of ["flood", "roads", "places", "home", "route"]) if (map.getSource(id)) map.removeSource(id);

  const a = S.area;
  floodCanvas = document.createElement("canvas");
  floodCanvas.width = a.image.width; floodCanvas.height = a.image.height;
  floodCtx = floodCanvas.getContext("2d");
  floodOut = floodCtx.createImageData(a.image.width, a.image.height);
  map.addSource("flood", { type: "canvas", canvas: floodCanvas, coordinates: a.image.coords, animate: false });
  map.addLayer({ id: "flood", type: "raster", source: "flood", paint: { "raster-opacity": 0.85, "raster-resampling": "nearest" } });

  const feats = a.edges.map((e, k) => ({
    type: "Feature", id: k,
    properties: { k, block: e[E.BLOCK] ?? 99999, wet: e[E.WET] ?? 99999, major: /motorway|trunk|primary|secondary/.test(a.kinds[e[E.KIND]]) ? 1 : 0 },
    geometry: { type: "LineString", coordinates: e[E.GEOM] },
  }));
  map.addSource("roads", { type: "geojson", data: { type: "FeatureCollection", features: feats } });
  const wx = (f) => ["interpolate", ["linear"], ["zoom"], 12, ["case", ["==", ["get", "major"], 1], 1.6 * f, 0.8 * f], 16, ["case", ["==", ["get", "major"], 1], 6 * f, 3.5 * f]];
  const w = wx(1);
  map.addLayer({ id: "roads-base", type: "line", source: "roads", paint: { "line-color": "#9aa6b8", "line-width": w, "line-opacity": 0.55 } });
  map.addLayer({ id: "roads-cut", type: "line", source: "roads", filter: ["in", ["get", "k"], ["literal", []]], paint: { "line-color": "#7a2ff0", "line-width": w } });
  map.addLayer({ id: "roads-wet", type: "line", source: "roads", filter: ["<=", ["get", "wet"], -9999], paint: { "line-color": "#f59e0b", "line-width": w } });
  map.addLayer({ id: "roads-blocked", type: "line", source: "roads", filter: ["<=", ["get", "block"], -9999], paint: { "line-color": "#d92d20", "line-width": wx(1.4) } });
  map.addLayer({ id: "roads-fix", type: "line", source: "roads", filter: ["in", ["get", "k"], ["literal", []]], paint: { "line-color": "#0e9f6e", "line-width": wx(2.2), "line-dasharray": [1.2, 0.6] } });
  map.addSource("route", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({ id: "roads-route", type: "line", source: "route", paint: { "line-color": "#0f1b2d", "line-width": 4, "line-opacity": 0.85 } });

  const pf = a.places.filter((p) => p.inside || p.kind === "hospital").map((p) => ({ type: "Feature", properties: { kind: p.kind, name: p.name, node: p.node }, geometry: { type: "Point", coordinates: [p.lon, p.lat] } }));
  map.addSource("places", { type: "geojson", data: { type: "FeatureCollection", features: pf } });
  map.addLayer({ id: "places", type: "circle", source: "places", filter: ["in", ["get", "kind"], ["literal", ["hospital", "fire_station"]]],
    paint: { "circle-radius": 6, "circle-color": ["match", ["get", "kind"], "hospital", "#ffffff", "#ffffff"], "circle-stroke-width": 3, "circle-stroke-color": ["match", ["get", "kind"], "hospital", "#d92d20", "#f97316"] } });
  map.addSource("home", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({ id: "home", type: "circle", source: "home", paint: { "circle-radius": 8, "circle-color": "#0f1b2d", "circle-stroke-width": 3, "circle-stroke-color": "#fff" } });

  const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10 });
  map.on("mouseenter", "places", (ev) => { const p = ev.features[0].properties; popup.setLngLat(ev.lngLat).setHTML(`<b>${p.name}</b><br>${p.kind === "hospital" ? "Hospital" : "Fire station"}`).addTo(map); });
  map.on("mouseleave", "places", () => popup.remove());

  const [w0, s0, e0, n0] = a.bbox;
  map.fitBounds([[w0, s0], [e0, n0]], { padding: 20, duration: 0 });
}

function loadFloodImage() {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, img.width, img.height).data;
      const n = img.width * img.height;
      const fill = new Int32Array(n), extra = new Uint8Array(n);
      for (let i = 0; i < n; i++) { fill[i] = ((d[i * 4] << 8) | d[i * 4 + 1]) - 1000; extra[i] = d[i * 4 + 2]; }
      floodImg = { fill, extra, n };
      res();
    };
    img.onerror = rej;
    img.src = `data/${S.area.image.file}`;
  });
}

function drawFlood(lvl) {
  const { fill, extra, n } = floodImg, px = floodOut.data;
  for (let i = 0; i < n; i++) {
    const f = fill[i];
    const o = i * 4;
    if (f > 64000 || f > lvl || f < -1500) { px[o + 3] = 0; continue; } // never floods, dry, or open sea
    const ground = f - extra[i] * 2;
    if (ground < S.mhhw) { px[o + 3] = 0; continue; } // tidal flats and marsh: wet on any normal high tide
    const depth = lvl - ground; // cm
    const t = Math.min(1, depth / 120);
    px[o] = 31 - 20 * t; px[o + 1] = 111 - 60 * t; px[o + 2] = 224 - 70 * t;
    px[o + 3] = 110 + 120 * t;
  }
  floodCtx.putImageData(floodOut, 0, 0);
  const src = map.getSource("flood");
  if (src) { src.play(); requestAnimationFrame(() => src.pause()); }
}

// ---------- panel ----------
function renderScenarios() {
  $("scenarios").innerHTML = SCEN.map((s) => {
    const off = Math.round(offsetM(s.key) * 100);
    const live = s.key === "live";
    return `<button role="radio" aria-checked="${!S.event && S.scen === s.key}" data-k="${s.key}" class="${s.wide ? "wide" : ""}${live ? " liveBtn" : ""}"${live && !S.live ? " disabled" : ""}><strong>${live ? `<i class="dot"></i>` : ""}${s.name}</strong><span>${live && !S.live ? "connecting to NOAA…" : `${off >= 0 ? "+" : ""}${off} cm · ${s.desc}`}</span></button>`;
  }).join("");
  $("scenarios").querySelectorAll("button").forEach((b) => b.onclick = () => {
    if (b.dataset.k === "live") return goNow();
    S.scen = b.dataset.k; S.event = null; S.follow = false; dayStatsCache = null; updateAll();
  });
  const r = S.area.recent;
  if (S.scen === "live") {
    $("scenNote").innerHTML = S.live
      ? `Up to now: water measured at NOAA gauge ${S.area.station.offset_station}, every 6 minutes. After now: NOAA's tide prediction plus the current anomaly (<b>${signed(S.live.residual * 100)} cm</b>), the standard short-range "persistence" forecast.`
      : `Live data from NOAA is unavailable right now${S.liveErr ? ` (${S.liveErr})` : ""}; showing "This winter so far" levels instead.`;
    return;
  }
  $("scenNote").innerHTML = `Measured at NOAA gauge ${S.area.station.offset_station}: over the last 30 days, water has run <b>${Math.round(r.offset * 100)} cm (${(r.offset / 0.3048).toFixed(1)} ft) above</b> the tide prediction. In past strong El Niño winters it averaged ${Math.round(S.area.offsets.elnino * 100)} cm.`;
}

let dayStatsCache = null;
function dayStats() {
  if (dayStatsCache) return dayStatsCache;
  const out = {};
  for (const d of Object.keys(S.area.tides).sort()) {
    const arr = series(d);
    let mx = -1e9, mi = 0;
    arr.forEach((v, i) => { if (v > mx) { mx = v; mi = i; } });
    out[d] = { peak: mx, peakI: mi, raw: Math.max(...S.area.tides[d]) };
  }
  // A day "cuts someone off" if its peak level does. Assess only at distinct peaks (cheap).
  for (const d of Object.keys(out)) out[d].cut = assess(S.m, out[d].peak).cutPop;
  const raws = Object.values(out).map((o) => o.raw).sort((a, b) => b - a);
  const kingCut = raws[Math.floor(raws.length * 0.12)];
  for (const d of Object.keys(out)) out[d].king = out[d].raw >= kingCut;
  dayStatsCache = out;
  return out;
}

function renderDays() {
  const ds = dayStats();
  const vals = Object.values(ds).map((o) => o.peak);
  const lo = Math.min(...vals) - 10, hi = Math.max(...vals);
  const maxCut = Math.max(1, ...Object.values(ds).map((o) => o.cut));
  $("days").innerHTML = Object.entries(ds).map(([d, o]) =>
    `<button role="option" aria-selected="${d === S.day}" data-d="${d}" class="${o.king ? "king" : ""}" style="height:${8 + 46 * (o.peak - lo) / (hi - lo)}px;${o.cut >= 1 ? `background:color-mix(in srgb, #7a2ff0 ${Math.round(25 + 75 * Math.sqrt(o.cut / maxCut))}%, #e9e0fb)` : ""}" title="${dlabel(d)}: peak ${ft(o.peak)} at ${tlabel(o.peakI)}${o.cut >= 1 ? ` · ${fmt(o.cut)} cut off` : ""}"></button>`).join("");
  $("days").querySelectorAll("button").forEach((b) => b.onclick = () => { S.day = b.dataset.d; S.event = null; S.follow = false; S.t = ds[S.day].peakI; updateAll(); });
  const sel = $("days").querySelector('[aria-selected="true"]');
  // Centre the selected day inside the strip only; scrollIntoView would also scroll the side panel.
  if (sel) { const box = $("days"); box.scrollLeft = sel.offsetLeft - box.offsetLeft - box.clientWidth / 2 + sel.clientWidth / 2; }
}

function renderCurve(lvl) {
  const vals = series(S.day);
  const thr = S.cutLevel ?? null;
  const lo = Math.min(...vals, thr ?? 1e9) - 15, hi = Math.max(...vals, thr ?? -1e9) + 15;
  const y = (v) => 72 - 66 * (v - lo) / (hi - lo);
  const x = (i) => i * 400 / 95;
  const d = vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  let svg = `<path d="${d} L400,72 L0,72Z" fill="#e6efff"/><path d="${d}" fill="none" stroke="#0b5cd5" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
  if (thr !== null && thr < hi) {
    svg += `<line x1="0" x2="400" y1="${y(thr)}" y2="${y(thr)}" stroke="#7a2ff0" stroke-width="1.5" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>`;
    svg += `<text x="4" y="${y(thr) - 4}" font-size="10" fill="#7a2ff0">first street cut off</text>`;
  }
  svg += `<line x1="${x(S.t)}" x2="${x(S.t)}" y1="0" y2="72" stroke="#0f1b2d" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`;
  $("curve").innerHTML = svg;
}

// Lowest water level at which anyone in this area is cut off (bisection).
function firstCutLevel(m) {
  let lo = -100, hi = 800;
  if (assess(m, hi).cutPop < 1) return null;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (assess(m, mid).cutPop >= 1) hi = mid; else lo = mid; }
  return hi;
}

function windowNote() {
  if (S.event) { $("windowNote").textContent = ""; return; }
  const arr = series(S.day);
  const spans = []; let start = null;
  arr.forEach((v, i) => {
    const c = S.cutLevel !== null && v >= S.cutLevel;
    if (c && start === null) start = i;
    if ((!c || i === arr.length - 1) && start !== null) { spans.push([start, c ? i : i - 1]); start = null; }
  });
  $("windowNote").innerHTML = spans.length
    ? `Someone here is cut off ${spans.map(([a, b]) => `<b>${tlabel(a)}–${tlabel(b + 1)}</b>`).join(" and ")}.`
    : `No one here is cut off on this day in this scenario.`;
}

function renderPlan(lvl) {
  S.plan = raisePlan(S.m, lvl, 5);
  const el = $("plan");
  if (!S.plan.length) { el.innerHTML = `<li class="none">Everyone can drive out at this water level.</li>`; map.setFilter("roads-fix", ["in", ["get", "k"], ["literal", []]]); return; }
  el.innerHTML = S.plan.map((p, i) => `<li data-i="${i}"><b>Raise ${fmt(p.metres)} m</b> of ${p.names.length ? p.names.slice(0, 2).join(" / ") : "unnamed road"} by <b>${p.raiseCm} cm</b><div class="sub">reconnects ≈ <b>${fmt(p.people)}</b> residents · ${fmt(p.people / Math.max(p.metres, 1) * 100)} per 100 m</div></li>`).join("");
  el.querySelectorAll("li").forEach((li) => {
    li.onclick = () => {
      const p = S.plan[+li.dataset.i];
      el.querySelectorAll("li").forEach((x) => x.classList.toggle("on", x === li));
      const coords = p.edges.flatMap((k) => S.area.edges[k][E.GEOM]);
      const lons = coords.map((c) => c[0]), lats = coords.map((c) => c[1]);
      map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 160, maxZoom: 17 });
    };
  });
  map.setFilter("roads-fix", ["in", ["get", "k"], ["literal", S.plan.flatMap((p) => p.edges)]]);
}

function headline(a, lvl) {
  const isNow = S.scen === "live" && S.follow && !S.event;
  const when = S.event ? S.event.label : isNow ? `Right now (${tlabel(S.t)})` : `${dlabel(S.day)}, ${tlabel(S.t)}`;
  const homes = a.cutHomes >= 1 ? ` (about ${fmt(a.cutHomes)} occupied homes)` : "";
  if (a.cutPop >= 1) return `${when}: <em>${fmt(a.cutPop)} people</em>${homes} in ${S.area.name} can't drive out.`;
  if (a.blockedKm > 0.05) return `${when}: ${a.blockedKm.toFixed(1)} km of road under water, but every street still has a way out.`;
  return `${when}: roads in ${S.area.name} stay open.`;
}

function nearestNode(lngLat) {
  let best = -1, bd = Infinity;
  const cos = Math.cos(lngLat.lat * Math.PI / 180);
  S.area.nodes.forEach(([x, y], i) => { const d = ((x - lngLat.lng) * cos) ** 2 + (y - lngLat.lat) ** 2; if (d < bd) { bd = d; best = i + 1; } });
  return { node: best, metres: Math.sqrt(bd) * 111320 };
}

function pickHome(lngLat) {
  const { node, metres } = nearestNode(lngLat);
  if (metres > 400) { S.home = null; renderHome(); return; }
  S.home = { node, lngLat, cut: cutoffLevel(S.m, node) };
  renderHome();
}

function renderHome(lvl = level()) {
  const el = $("home");
  const src = map.getSource("home"), rsrc = map.getSource("route");
  if (!S.home) { el.className = "home empty"; el.textContent = "No place picked yet. Click a street on the map."; src?.setData({ type: "FeatureCollection", features: [] }); rsrc?.setData({ type: "FeatureCollection", features: [] }); return; }
  const [x, y] = S.area.nodes[S.home.node - 1];
  src.setData({ type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "Point", coordinates: [x, y] }, properties: {} }] });
  el.className = "home";
  if (!S.m.dryReach[S.home.node]) { el.innerHTML = "This street isn't connected to the public road network in OpenStreetMap, so Islanded can't judge it."; return; }
  const c = S.home.cut;
  const cutNow = c !== null && lvl >= c;
  let html = cutNow ? `<div class="big bad">Cut off right now.</div>` : `<div class="big ok">You can drive out right now.</div>`;
  html += c === null ? `<div>This street stays connected at any water level we model.</div>`
    : `<div>Cut off once water reaches <b>${ft(c)}</b> (${(c / 100).toFixed(2)} m NAVD88)${c - lvl > 0 ? `, ${Math.round(c - lvl)} cm above the current level` : ""}.</div>`;
  if (!S.event && c !== null) {
    const arr = series(S.day);
    const first = arr.findIndex((v) => v >= c);
    if (first >= 0) {
      let last = first; while (last + 1 < arr.length && arr[last + 1] >= c) last++;
      html += `<div>On ${dlabel(S.day)}: leave before <b>${tlabel(first)}</b> or wait until <b>${tlabel(last + 1)}</b>.</div>`;
    }
    const days = Object.keys(S.area.tides).filter((d) => Math.max(...series(d)) >= c).length;
    html += `<div class="sub">${days} day${days === 1 ? "" : "s"} this season with a cut-off in this scenario.</div>`;
  }
  // Route to nearest hospital (via the region edge if outside)
  const r = route(S.m, S.home.node, 0, lvl);
  rsrc.setData({ type: "FeatureCollection", features: r ? r.edges.map((k) => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: S.area.edges[k][E.GEOM] } })) : [] });
  if (r) html += `<div class="sub">Shortest dry route out of the area: ${(r.length / 1000).toFixed(1)} km (black line).</div>`;
  el.innerHTML = html;
}

function renderEvents() {
  const evs = S.area.events || [];
  $("eventsSec").hidden = !evs.length;
  if (!evs.length) return;
  $("events").innerHTML = evs.map((e, i) => {
    const sc = scoreEvent(S.m, S.area, e);
    const marks = sc.checks.map((c) => `<span class="chk ${c.hit ? "y" : "n"}">${c.hit ? "✓" : "✗"} ${c.road}</span>`).join(" ");
    const tag = `<span class="verdict v-${sc.verdict.split(" ")[0].replace(/[^a-z]/g, "")}">${sc.verdict}</span>`;
    return `<button data-i="${i}" aria-pressed="${S.event === e}"><b>${e.label}</b> ${tag}<br>Peak ${e.peak.toFixed(2)} m at ${e.peak_time} (NOAA predicted ${e.predicted_peak.toFixed(2)})<br><span class="rep">${e.report}</span>${marks ? `<div class="marks">Model at that peak: ${marks}</div>` : `<div class="marks">Model at that peak: ${sc.blockedKm} km impassable, ${fmt(sc.cutPop)} cut off</div>`}</button>`;
  }).join("");
  $("events").querySelectorAll("button").forEach((b) => b.onclick = () => { const e = evs[+b.dataset.i]; S.event = S.event === e ? null : e; updateAll(); });
}

// ---------- live ----------
function nowPos() { const p = pacific(); return { ...p, i: slotOf(p.h, p.m) }; }
const wc = (t) => Date.parse(`${t.length === 16 ? t : t.slice(0, 16)}:00Z`); // wall-clock string -> comparable ms
const slotT = (x) => `${x.d}T${String(Math.floor(x.i / 4)).padStart(2, "0")}:${String((x.i % 4) * 15).padStart(2, "0")}`;
const slotEnd = (x) => x.i === 95 ? `${x.d}T23:59` : slotT({ d: x.d, i: x.i + 1 });

function injectTides() {
  if (!S.live) return;
  for (const [d, arr] of S.live.pred) if (!S.area.tides[d] && arr.every((v) => v !== null)) S.area.tides[d] = arr;
}

function goNow() {
  if (!S.live) return;
  const n = nowPos();
  S.scen = "live"; S.event = null; S.follow = true; dayStatsCache = null;
  if (S.area.tides[n.date]) { S.day = n.date; S.t = n.i; }
  updateAll();
}

// Who gets cut off over the next 48 hours in the live forecast.
function outlook() {
  const now = nowPos();
  const days = Object.keys(S.area.tides).sort().filter((d) => d >= now.date).slice(0, 3);
  const memo = new Map();
  const at = (lvl) => { if (!memo.has(lvl)) memo.set(lvl, assess(S.m, lvl)); return memo.get(lvl); };
  const slots = [];
  for (const d of days) series(d, "live").forEach((v, i) => { if ((d > now.date || i >= now.i) && slots.length < 192) slots.push({ d, i, v }); });
  if (!slots.length) return null;
  let peak = slots[0];
  for (const x of slots) if (x.v > peak.v) peak = x;
  const wins = []; let cur = null;
  for (const x of slots) {
    const a = at(x.v);
    if (a.cutPop >= 1) {
      if (!cur) cur = { from: x, to: x, max: a.cutPop, homes: a.cutHomes };
      else { cur.to = x; if (a.cutPop > cur.max) { cur.max = a.cutPop; cur.homes = a.cutHomes; } }
    } else if (cur) { wins.push(cur); cur = null; }
  }
  if (cur) wins.push(cur);
  return { now, peak, wins, peakCut: at(peak.v) };
}

function renderLive() {
  const el = $("liveSec");
  if (!S.live) {
    el.hidden = false;
    el.innerHTML = `<div class="liveTop"><i class="dot off"></i><b>LIVE</b> <span>${S.liveErr ? `NOAA gauge unavailable (${S.liveErr}). Retrying every 6 minutes.` : "Connecting to the NOAA tide gauge…"}</span></div>`;
    return;
  }
  const L = S.live, o = outlook();
  const today = nowPos().date;
  const lat = L.latest;
  let html = `<div class="liveTop"><i class="dot"></i><b>LIVE</b> <span>NOAA ${L.station} gauge · <span id="liveAge"></span></span></div>
    <div class="liveNow"><div class="lv">${lat.v.toFixed(2)} m</div><div class="lvs">water at ${clock(lat.t)}<br><b>${signed(L.residual * 100)} cm</b> vs the tide table</div></div>`;
  if (o) {
    const nm = S.area.name;
    if (o.wins.length) {
      html += `<div class="liveOut bad">` + o.wins.slice(0, 2).map((w) =>
        `<div><b>${fmt(w.max)} people</b>${w.homes >= 1 ? ` (≈${fmt(w.homes)} homes)` : ""} cut off ${dayName(w.from.d, today)} <b>${clock(slotT(w.from))}–${clock(slotEnd(w.to))}</b></div>`).join("") +
        `<div class="sub">forecast for ${nm}, next 48 hours</div></div>`;
    } else {
      html += `<div class="liveOut ok"><div><b>No one cut off</b> in the next 48 hours.</div><div class="sub">Highest water ${(o.peak.v / 100).toFixed(2)} m, ${dayName(o.peak.d, today)} ${clock(slotT(o.peak))}${o.peakCut.blockedKm > 0.05 ? `: ${o.peakCut.blockedKm.toFixed(1)} km of road under water` : ""}. Someone here is cut off from ${(S.cutLevel / 100).toFixed(2)} m.</div></div>`;
    }
  }
  const W = S.wx;
  if (W) {
    for (const a of W.alerts.slice(0, 3)) {
      const flood = /flood|surf|tide|storm/i.test(a.event);
      html += `<div class="alert ${flood ? "flood" : ""}"><b>${a.event}</b>${a.ends ? ` until ${new Date(a.ends).toLocaleString("en-US", { timeZone: "America/Los_Angeles", weekday: "short", hour: "numeric", minute: "2-digit" })}` : ""}<span>National Weather Service</span></div>`;
    }
    const h0 = W.hourly[0];
    if (h0) html += `<div class="wx">Now: ${h0.temp}°${h0.unit}, ${h0.text.toLowerCase()} · wind ${h0.dir} ${h0.wind}</div>`;
    // Rain at high water: drains can't empty into a full bay, which this model doesn't include.
    const spans = o?.wins.length ? o.wins.map((w) => [slotT(w.from), slotEnd(w.to)]) : o ? [[slotT(o.peak), slotT(o.peak)]] : [];
    const wet = W.hourly.filter((h) => h.rain >= 50 && spans.some(([a, b]) => wc(h.start) >= wc(a) - 2 * 3600e3 && wc(h.start) <= wc(b) + 2 * 3600e3));
    if (wet.length) {
      const top = wet.reduce((x, y) => (y.rain > x.rain ? y : x));
      html += `<div class="alert rain"><b>Rain at high tide: ${top.rain}% chance ${dayName(top.start.slice(0, 10), today)} ${clock(top.start)}</b><span>Storm drains back up when the bay is full. Islanded models sea water only, so real flooding may be worse than shown.</span></div>`;
    } else {
      const maxRain = W.hourly.slice(0, 48).reduce((x, y) => (y.rain > x.rain ? y : x), W.hourly[0]);
      if (maxRain && maxRain.rain >= 30) html += `<div class="wx">Rain: up to ${maxRain.rain}% chance ${dayName(maxRain.start.slice(0, 10), today)} ${clock(maxRain.start)}, not at high tide.</div>`;
    }
  }
  if (!(S.scen === "live" && S.follow && !S.event)) html += `<button id="goNow" class="nowBtn">Show right now on the map</button>`;
  el.innerHTML = html;
  el.hidden = false;
  const b = $("goNow"); if (b) b.onclick = goNow;
  tickAge();
}

function tickAge() {
  const el = $("liveAge");
  if (el && S.live) {
    const min = Math.round((Date.now() - S.live.fetchedAt) / 60e3);
    el.textContent = min < 1 ? "updated just now" : `updated ${min} min ago`;
  }
  // Keep the map on the current 15 minutes while following.
  if (S.follow && S.scen === "live" && !S.event && S.live) {
    const n = nowPos();
    if (S.area.tides[n.date] && (n.date !== S.day || n.i !== S.t)) { S.day = n.date; S.t = n.i; dayStatsCache = null; updateAll(); }
  }
}

async function refreshGauge() {
  try {
    S.live = await gauge(S.area.station.id);
    S.liveErr = null;
    injectTides();
  } catch (e) {
    S.liveErr = navigator.onLine === false ? "offline" : "couldn't reach NOAA";
    console.warn("live gauge", e);
  }
  dayStatsCache = null;
  if (S.follow) { const n = nowPos(); if (S.area.tides[n.date]) { S.day = n.date; S.t = n.i; } }
  updateAll();
}

async function refreshWx() {
  const [w, s, e, n] = S.area.bbox;
  try { S.wx = await weather((s + n) / 2, (w + e) / 2); } catch (err) { console.warn("weather", err); }
  renderLive();
}

// ---------- statewide ----------
function renderTier() {
  const a = S.index.find((x) => x.id === S.area.id), el = $("tierNote");
  if (!a) { el.hidden = true; return; }
  el.className = `tier t-${a.tier}`;
  el.innerHTML = a.tier === "validated"
    ? `<b>Validated.</b> On real flood days it caught ${a.validation.hits} of ${a.validation.roads} reported road closures.`
    : a.tier === "modelled"
      ? `<b>Modelled.</b> Passes the ordinary-tide test (nothing closes on a normal daily high tide), but not yet checked against reported closures.`
      : `<b>Low confidence.</b> ${a.issue} Left out of statewide totals.`;
  el.hidden = false;
}

function renderState() {
  const el = $("stateSec"), idx = S.index;
  if (!idx.length) return;
  const today = nowPos().date;
  const counted = idx.filter((a) => a.tier !== "low");
  const pop = counted.reduce((t, a) => t + a.residents, 0);
  const kingNow = counted.reduce((t, a) => t + a.peak.thisWinter.cutPop, 0);
  const kingTide = counted.reduce((t, a) => t + a.peak.tide.cutPop, 0);
  let html = `<div class="stTop"><b>California</b><span>${idx.length} shorelines · ${new Set(idx.map((a) => a.station)).size} NOAA gauges</span><button id="stateMapBtn" class="ghost">Statewide map</button></div>`;
  const L = S.state;
  if (L) {
    const rows = L.rows.filter((r) => r.live && r.tier !== "low");
    const nowCut = rows.reduce((t, r) => t + r.live.nowCut, 0);
    const soon = rows.filter((r) => r.live.maxCut >= 1).sort((a, b) => b.live.maxCut - a.live.maxCut);
    html += `<div class="stLive"><i class="dot"></i><div><b>${nowCut >= 1 ? `${fmt(nowCut)} people cut off right now` : "No one cut off right now"}</b> across ${rows.length} live shorelines.` +
      (soon.length
        ? ` Next 48 hours: <b>${soon.length} shoreline${soon.length > 1 ? "s" : ""}</b> with people cut off; worst is ${soon[0].name}, ${fmt(soon[0].live.maxCut)} people ${dayName(soon[0].live.maxAt.d, today)} ${clock(slotT(soon[0].live.maxAt))}.`
        : " No cut-offs forecast in the next 48 hours.") + `</div></div>`;
  } else {
    html += `<div class="stLive"><i class="dot off"></i><div>Reading ${new Set(idx.map((a) => a.station)).size} NOAA tide gauges…</div></div>`;
  }
  html += `<div class="stKing">At this month's king tides (Dec 20–27), if water keeps running as high as it has this winter: <b>${fmt(kingNow)} residents cut off</b> across ${counted.length} mapped shorelines (${fmt(pop)} residents), vs ${fmt(kingTide)} on NOAA's tide tables alone.</div>`;
  const live = new Map((L?.rows || []).map((r) => [r.id, r.live]));
  const sorted = [...idx].sort((a, b) => (a.tier === "low") - (b.tier === "low") || (live.get(b.id)?.maxCut || 0) - (live.get(a.id)?.maxCut || 0) || GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
  html += `<details id="stDetails"${S.stateOpen ? " open" : ""}><summary>All ${idx.length} shorelines, live</summary><ol class="stList">` + sorted.map((a) => {
    const lv = live.get(a.id);
    const v = a.tier === "low" ? "low confidence" : !lv ? "–" : lv.maxCut >= 1 ? `<b>${fmt(lv.maxCut)}</b> cut off ${dayName(lv.maxAt.d, today)}` : "clear 48 h";
    return `<li data-id="${a.id}" class="${a.id === S.area?.id ? "on" : ""}"><i class="tb t-${a.tier}" title="${a.tier}"></i><span class="n">${a.name}<small>${a.region}</small></span><span class="v">${v}</span></li>`;
  }).join("") + `</ol></details>`;
  el.innerHTML = html; el.hidden = false;
  $("stDetails").ontoggle = (e) => { S.stateOpen = e.target.open; };
  $("stateMapBtn").onclick = () => map.fitBounds(CA_BOUNDS, { padding: 30, duration: 1200 });
  el.querySelectorAll(".stList li").forEach((li) => li.onclick = () => chooseArea(li.dataset.id));
  const src = map.getSource("areas");
  if (src) src.setData(areaPoints());
}

function areaPoints() {
  const live = new Map((S.state?.rows || []).map((r) => [r.id, r.live]));
  return { type: "FeatureCollection", features: S.index.map((a) => ({ type: "Feature", geometry: { type: "Point", coordinates: a.center },
    properties: { id: a.id, name: a.name, tier: a.tier, cut: a.tier === "low" ? 0 : live.get(a.id)?.maxCut || 0 } })) };
}

function setupAreaMarkers() {
  map.addSource("areas", { type: "geojson", data: areaPoints() });
  map.addLayer({ id: "areas", type: "circle", source: "areas", maxzoom: 11.5, paint: {
    "circle-color": ["match", ["get", "tier"], "validated", "#0e9f6e", "modelled", "#0b5cd5", "#9aa6b8"],
    "circle-radius": ["+", 6, ["*", 1.2, ["sqrt", ["get", "cut"]]]],
    "circle-opacity": 0.85, "circle-stroke-width": 2, "circle-stroke-color": "#fff" } });
  map.addLayer({ id: "areas-label", type: "symbol", source: "areas", minzoom: 6.5, maxzoom: 11.5,
    layout: { "text-field": ["get", "name"], "text-size": 11, "text-offset": [0, 1.3], "text-anchor": "top", "text-font": ["Noto Sans Regular"] },
    paint: { "text-color": "#0f1b2d", "text-halo-color": "#fff", "text-halo-width": 1.5 } });
  map.on("click", "areas", (e) => chooseArea(e.features[0].properties.id));
  map.on("mouseenter", "areas", () => { map.getCanvas().style.cursor = "pointer"; });
  map.on("mouseleave", "areas", () => { map.getCanvas().style.cursor = ""; });
}

function chooseArea(id) {
  $("areaSel").value = id;
  loadArea(id);
}

async function refreshState() {
  try { S.state = await statewideLive(S.index); } catch (e) { console.warn("statewide", e); }
  renderState();
}

function updateAll() {
  const lvl = level();
  const a = assess(S.m, lvl);
  drawFlood(lvl);
  map.setFilter("roads-blocked", ["<=", ["get", "block"], lvl]);
  map.setFilter("roads-wet", ["all", ["<=", ["get", "wet"], lvl], [">", ["get", "block"], lvl]]);
  const cutEdges = [];
  S.area.edges.forEach((e, k) => { if (a.cut[e[E.A]] || a.cut[e[E.B]]) cutEdges.push(k); });
  map.setFilter("roads-cut", ["in", ["get", "k"], ["literal", cutEdges]]);
  $("headline").innerHTML = headline(a, lvl) + (S.area.id === "larkspur" && lvl > 226 ? `<span class="areaNote" style="display:block;font-size:12px;font-weight:500;margin-top:8px">Above 2.26 m this includes central Corte Madera, which may be protected by pumps the model can't see: treat as an upper bound.</span>` : "");
  $("kCut").textContent = fmt(a.cutPop);
  $("kRoad").textContent = a.blockedKm.toFixed(1);
  $("kLevel").textContent = `${(lvl / 100).toFixed(2)} m`;
  $("dayLabel").textContent = S.event ? "" : dlabel(S.day);
  $("timeLabel").textContent = S.event ? "" : tlabel(S.t);
  $("time").value = S.t;
  $("time").disabled = !!S.event;
  renderScenarios();
  renderDays();
  renderCurve(lvl);
  windowNote();
  renderPlan(lvl);
  renderHome(lvl);
  renderEvents();
  renderLive();
}

function updateTimeOnly() {
  const lvl = level();
  const a = assess(S.m, lvl);
  drawFlood(lvl);
  map.setFilter("roads-blocked", ["<=", ["get", "block"], lvl]);
  map.setFilter("roads-wet", ["all", ["<=", ["get", "wet"], lvl], [">", ["get", "block"], lvl]]);
  const cutEdges = [];
  S.area.edges.forEach((e, k) => { if (a.cut[e[E.A]] || a.cut[e[E.B]]) cutEdges.push(k); });
  map.setFilter("roads-cut", ["in", ["get", "k"], ["literal", cutEdges]]);
  $("headline").innerHTML = headline(a, lvl);
  $("kCut").textContent = fmt(a.cutPop);
  $("kRoad").textContent = a.blockedKm.toFixed(1);
  $("kLevel").textContent = `${(lvl / 100).toFixed(2)} m`;
  $("timeLabel").textContent = tlabel(S.t);
  renderCurve(lvl);
}

async function loadArea(id) {
  const area = await fetch(`data/${id}.json`).then((r) => r.json());
  S.area = area; S.m = prepare(area); S.event = null; S.home = null; dayStatsCache = null;
  S.cutLevel = firstCutLevel(S.m);
  // Mean higher high water over the season: ground below it is wet on an ordinary day.
  const highs = Object.values(area.tides).map((a) => Math.max(...a));
  S.mhhw = highs.reduce((x, y) => x + y, 0) / highs.length;
  // Default: the highest tide of this month's king tide window, else the season's highest.
  const ds = dayStats();
  const win = Object.keys(ds).filter((d) => d >= "2026-12-20" && d <= "2026-12-27");
  const pool = win.length ? win : Object.keys(ds);
  S.day = pool.reduce((b, d) => (ds[d].peak > ds[b].peak ? d : b), pool[0]);
  S.t = ds[S.day].peakI;
  injectTides();
  if (S.scen === "live" && S.follow) { const n = nowPos(); if (area.tides[n.date]) { S.day = n.date; S.t = n.i; } }
  dayStatsCache = null;
  setupLayers();
  await loadFloodImage();
  const [w, s, e, n] = area.bbox;
  map.fitBounds([[w, s], [e, n]], { padding: 10, duration: S.firstLoad ? 0 : 1500 });
  S.firstLoad = false;
  renderTier();
  updateAll();
  renderState();
  history.replaceState(null, "", `#${id}`);
  if (S.live && S.live.stationId !== area.station.id) await refreshGauge();
  if (S.live) refreshWx();
}

async function main() {
  const [index] = await Promise.all([fetch("data/areas.json").then((r) => r.json()), initMap()]);
  S.index = index;
  $("areaSel").innerHTML = GROUP_ORDER.filter((g) => index.some((a) => a.group === g)).map((g) => `<optgroup label="${g}">` +
    index.filter((a) => a.group === g).map((a) => `<option value="${a.id}">${a.name} · ${a.region}${a.tier === "low" ? " (low confidence)" : ""}</option>`).join("") +
    `</optgroup>`).join("");
  setupAreaMarkers();
  const low = index.filter((a) => a.tier === "low");
  $("held").innerHTML = low.map((x) => `<li><b>${x.name}</b> (${x.region}): ${x.issue}</li>`).join("");
  $("heldSec").hidden = !low.length;
  const want = location.hash.slice(1);
  const first = index.find((a) => a.id === want)?.id || index[0].id;
  $("areaSel").value = first;
  $("areaSel").onchange = (e) => loadArea(e.target.value);
  $("time").oninput = (e) => { S.t = +e.target.value; S.follow = false; updateTimeOnly(); };
  $("time").onchange = () => updateAll();
  $("play").onclick = () => {
    if (S.playing) { clearInterval(S.playing); S.playing = null; $("play").textContent = "▶"; updateAll(); return; }
    S.event = null; S.follow = false; $("play").textContent = "❚❚";
    S.playing = setInterval(() => { S.t = (S.t + 1) % 96; $("time").value = S.t; updateTimeOnly(); }, 140);
  };
  $("aboutBtn").onclick = () => $("about").showModal();
  await loadArea(first);
  // Go live: the gauge every 6 minutes, the weather every 15, the clock every 30 seconds.
  await refreshGauge();
  if (S.live) goNow();
  refreshWx();
  refreshState();
  setInterval(refreshGauge, LIVE_GAUGE_MS);
  setInterval(refreshState, LIVE_GAUGE_MS);
  setInterval(refreshWx, LIVE_WX_MS);
  setInterval(tickAge, 30e3);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && S.live && Date.now() - S.live.fetchedAt > LIVE_GAUGE_MS) refreshGauge(); });
}

main();
