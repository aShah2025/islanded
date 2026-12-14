import { prepare, assess, raisePlan, route, cutoffLevel, scoreEvent, E } from "./model.js";

const $ = (id) => document.getElementById(id);
const fmt = (n) => Math.round(n).toLocaleString("en-US");
const tlabel = (i) => {
  const h = Math.floor(i / 4), m = (i % 4) * 15;
  const ap = h < 12 ? "AM" : "PM", hh = h % 12 || 12;
  return `${hh}:${String(m).padStart(2, "0")} ${ap}`;
};
const dlabel = (d) => new Date(d + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const ft = (cm) => `${(cm / 30.48).toFixed(1)} ft`;

const SCEN = [
  { key: "tide", name: "Tide only", desc: "NOAA prediction" },
  { key: "typical", name: "Typical winter", desc: "ENSO-neutral winters" },
  { key: "elnino", name: "Strong El Niño", desc: "avg of 3 strong winters" },
  { key: "thisWinter", name: "This winter so far", desc: "last 30 days at gauge" },
  { key: "storm", name: "El Niño + storm", desc: "1-in-100 hours, El Niño winters", wide: true },
];

const S = { area: null, m: null, scen: "thisWinter", day: null, t: 32, event: null, home: null, plan: [], planOn: -1, playing: null };
let map, floodImg = null, floodCanvas, floodCtx, floodOut;

function offsetM(key) {
  const a = S.area;
  if (key === "tide") return 0;
  if (key === "thisWinter") return a.recent.offset;
  return a.offsets[key];
}
function level() {
  if (S.event) return Math.round(S.event.peak * 100);
  return S.area.tides[S.day][S.t] + Math.round(offsetM(S.scen) * 100);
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
    return `<button role="radio" aria-checked="${!S.event && S.scen === s.key}" data-k="${s.key}" class="${s.wide ? "wide" : ""}"><strong>${s.name}</strong><span>${off >= 0 ? "+" : ""}${off} cm · ${s.desc}</span></button>`;
  }).join("");
  $("scenarios").querySelectorAll("button").forEach((b) => b.onclick = () => { S.scen = b.dataset.k; S.event = null; dayStatsCache = null; updateAll(); });
  const r = S.area.recent;
  $("scenNote").innerHTML = `Measured at NOAA gauge ${S.area.station.offset_station}: over the last 30 days, water has run <b>${Math.round(r.offset * 100)} cm (${(r.offset / 0.3048).toFixed(1)} ft) above</b> the tide prediction. In past strong El Niño winters it averaged ${Math.round(S.area.offsets.elnino * 100)} cm.`;
}

let dayStatsCache = null;
function dayStats() {
  if (dayStatsCache) return dayStatsCache;
  const off = Math.round(offsetM(S.scen) * 100);
  const out = {};
  for (const [d, arr] of Object.entries(S.area.tides)) {
    let mx = -1e9, mi = 0;
    arr.forEach((v, i) => { if (v > mx) { mx = v; mi = i; } });
    out[d] = { peak: mx + off, peakI: mi, raw: mx };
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
  $("days").querySelectorAll("button").forEach((b) => b.onclick = () => { S.day = b.dataset.d; S.event = null; S.t = ds[S.day].peakI; updateAll(); });
  const sel = $("days").querySelector('[aria-selected="true"]');
  if (sel) sel.scrollIntoView({ block: "nearest", inline: "center" });
}

function renderCurve(lvl) {
  const arr = S.area.tides[S.day], off = Math.round(offsetM(S.scen) * 100);
  const vals = arr.map((v) => v + off);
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
  const arr = S.area.tides[S.day], off = Math.round(offsetM(S.scen) * 100);
  const spans = []; let start = null;
  arr.forEach((v, i) => {
    const c = S.cutLevel !== null && v + off >= S.cutLevel;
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
  const when = S.event ? S.event.label : `${dlabel(S.day)}, ${tlabel(S.t)}`;
  if (a.cutPop >= 1) return `${when}: <em>${fmt(a.cutPop)} people</em> in ${S.area.name} can't drive out.`;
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
    const arr = S.area.tides[S.day], off = Math.round(offsetM(S.scen) * 100);
    const first = arr.findIndex((v) => v + off >= c);
    if (first >= 0) {
      let last = first; while (last + 1 < arr.length && arr[last + 1] + off >= c) last++;
      html += `<div>On ${dlabel(S.day)}: leave before <b>${tlabel(first)}</b> or wait until <b>${tlabel(last + 1)}</b>.</div>`;
    }
    const days = Object.entries(S.area.tides).filter(([, a]) => Math.max(...a) + off >= c).length;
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
  setupLayers();
  await loadFloodImage();
  updateAll();
  history.replaceState(null, "", `#${id}`);
}

async function main() {
  const [index] = await Promise.all([fetch("data/areas.json").then((r) => r.json()), initMap()]);
  $("areaSel").innerHTML = index.map((a) => `<option value="${a.id}">${a.name} · ${a.region}</option>`).join("");
  const want = location.hash.slice(1);
  const first = index.find((a) => a.id === want)?.id || index[0].id;
  $("areaSel").value = first;
  $("areaSel").onchange = (e) => loadArea(e.target.value);
  $("time").oninput = (e) => { S.t = +e.target.value; updateTimeOnly(); };
  $("time").onchange = () => updateAll();
  $("play").onclick = () => {
    if (S.playing) { clearInterval(S.playing); S.playing = null; $("play").textContent = "▶"; updateAll(); return; }
    S.event = null; $("play").textContent = "❚❚";
    S.playing = setInterval(() => { S.t = (S.t + 1) % 96; $("time").value = S.t; updateTimeOnly(); }, 140);
  };
  $("aboutBtn").onclick = () => $("about").showModal();
  fetch("data/held_back.json").then((r) => r.json()).then((h) => {
    $("held").innerHTML = h.map((x) => `<li><b>${x.name}</b> (${x.region}): ${x.why}</li>`).join("");
    $("heldSec").hidden = !h.length;
  }).catch(() => {});
  fetch("data/stats.json").then((r) => r.json()).then((st) => {
    if (st.length < 2) return;
    const sum = (k) => st.reduce((t, r) => t + r.scenarios[k].cutPop, 0);
    const now = sum("thisWinter"), tide = sum("tide");
    $("statewide").innerHTML = `At the peak of the <b>Dec 20–27 king tides</b>, if water keeps running as high as it has this winter, <b>${fmt(now)} residents</b> of southern Marin's shoreline can't drive out, vs ${fmt(tide)} on NOAA's tide prediction alone.`;
    $("statewide").hidden = false;
  }).catch(() => {});
  await loadArea(first);
}

main();
