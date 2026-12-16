// Renders the demo video frame by frame with headless Chrome: title cards from stage.html, and the
// real app (served locally) for every product shot. Each frame is set up, rendered, then captured, so
// motion is smooth however slow the map is.
//   node video/capture.mjs <framesDir> [scene ...]
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(process.argv[2] || path.join(HERE, "frames"));
const ONLY = process.argv.slice(3);
const APP = process.env.APP_URL || "http://localhost:8765/";
const FPS = 30;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const out = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.pow(1 - x, 3));
const lerp = (a, b, k) => a + (b - a) * k;
const win = (t, a, b, f = 0.45) => Math.min(out((t - a) / f), out((b - t) / f)); // fade in at a, out at b

// ---------- Chrome / CDP ----------
const port = 9400 + Math.floor(Math.random() * 400);
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new", `--remote-debugging-port=${port}`, "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
  "--hide-scrollbars", "--allow-file-access-from-files", `--user-data-dir=${process.env.TMPDIR}/islanded-video-${port}`, "about:blank"], { stdio: "ignore" });
let ws;
for (let i = 0; i < 60 && !ws; i++) {
  try {
    const t = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    const page = t.find((x) => x.type === "page");
    if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
  } catch {}
  await sleep(250);
}
if (ws.readyState !== 1) await new Promise((r) => ws.addEventListener("open", r));
let id = 0;
const pending = new Map(), handlers = [];
ws.addEventListener("message", (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  else if (d.method) handlers.forEach((h) => h(d));
});
const send = (method, params = {}, ms = 20000) => new Promise((r, rej) => {
  const i = ++id;
  const timer = setTimeout(() => { pending.delete(i); rej(new Error(`CDP timeout: ${method}`)); }, ms);
  pending.set(i, (d) => { clearTimeout(timer); r(d); });
  ws.send(JSON.stringify({ id: i, method, params }));
});
async function ev(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(`${expr.slice(0, 80)} -> ${r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text}`);
  return r.result?.result?.value;
}
const waitFor = async (expr, ms = 45000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr).catch(() => false)) return; await sleep(250); } throw new Error("timeout: " + expr); };

await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1.5, mobile: false });

// Expose the app's module state to the capture script by appending one line to app.js as it loads.
await send("Fetch.enable", { patterns: [{ urlPattern: "*js/app.js*", requestStage: "Response" }] });
handlers.push(async (d) => {
  if (d.method !== "Fetch.requestPaused") return;
  const { requestId } = d.params;
  const b = await send("Fetch.getResponseBody", { requestId });
  let src = b.result.base64Encoded ? Buffer.from(b.result.body, "base64").toString() : b.result.body;
  src += "\n;window.__V = { S, map: () => map, updateAll, updateTimeOnly, goNow, resetDays: () => { dayStatsCache = null; } };\n";
  await send("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/javascript" }], body: Buffer.from(src).toString("base64") });
});

let frameDir, frameNo;
async function shot() {
  let r;
  for (let k = 0; ; k++) {
    try { r = await send("Page.captureScreenshot", { format: "jpeg", quality: 94, optimizeForSpeed: true }, 15000); break; }
    catch (e) { if (k >= 3) throw e; console.error(`retry screenshot ${frameNo}`); await send("Page.bringToFront").catch(() => {}); }
  }
  writeFileSync(path.join(frameDir, `${String(frameNo++).padStart(5, "0")}.jpg`), Buffer.from(r.result.data, "base64"));
}
async function scene(name, seconds, setup, step) {
  if (ONLY.length && !ONLY.includes(name)) return false;
  frameDir = path.join(OUT, name); rmSync(frameDir, { recursive: true, force: true }); mkdirSync(frameDir, { recursive: true }); frameNo = 0;
  if (setup) await setup();
  const n = Math.round(seconds * FPS);
  const t0 = Date.now();
  for (let f = 0; f < n; f++) { await step(f / FPS, f); await shot(); }
  console.log(`${name}: ${n} frames in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  return true;
}

// ---------- title cards ----------
const STAGE = pathToFileURL(path.join(HERE, "stage.html")).href;
const cards = [["open", 5.6], ["question", 6.0], ["chart", 9.6], ["anomaly", 7.0], ["title", 5.0], ["tiers", 10.0], ["end", 6.5]];
const IDX0 = JSON.parse((await import("node:fs")).readFileSync(path.join(HERE, "../web/data/areas.json"), "utf8"));
if (!ONLY.length || cards.some(([c]) => ONLY.includes(c))) {
  await send("Page.navigate", { url: STAGE });
  await waitFor(`typeof window.render === "function" && Array.isArray(window.SF)`);
  // The tiers card stacks real frames from the "tour" scene (render that scene first) and counts tiers from the data.
  const tierN = (k) => IDX0.filter((a) => a.tier === k).length;
  const fr = (n) => pathToFileURL(path.join(OUT, "tour", `${String(n).padStart(5, "0")}.jpg`)).href;
  await ev(`(() => { window.setCards(${JSON.stringify({ n: IDX0.length, validated: tierN("validated"), modelled: tierN("modelled"), low: tierN("low"),
    imgs: [fr(150), fr(330), fr(510)] })}); return true; })()`);
  for (const [c, dur] of cards) await scene(c, dur, null, async (t) => { await ev(`render(${JSON.stringify(c)}, ${t})`); });
}

// ---------- the app ----------
const appScenes = ["live", "statewide", "tour", "tide", "winter", "fix", "address", "replay"];
// Southern Marin totals for captions, from the same stats file as the README.
const STATS = JSON.parse((await import("node:fs")).readFileSync(path.join(HERE, "../web/data/stats.json"), "utf8"));
const SM = STATS.filter((r) => r.id === "marin" || r.id === "larkspur");
const smSum = (k) => SM.reduce((t, r) => t + r.scenarios[k].cutPop, 0);
const AREAS_IDX = JSON.parse((await import("node:fs")).readFileSync(path.join(HERE, "../web/data/areas.json"), "utf8"));
const nLow = AREAS_IDX.filter((a) => a.tier === "low").length, nAll = AREAS_IDX.length;
const ST = (id) => STATS.find((r) => r.id === id);
const marinOffset = Math.round(STATS.find((r) => r.id === "marin").scenarios.thisWinter.levelCm - STATS.find((r) => r.id === "marin").scenarios.tide.levelCm);
if (!ONLY.length || appScenes.some((c) => ONLY.includes(c))) {
  await send("Page.navigate", { url: `${APP}#marin` });
  await waitFor(`!!window.__V && !!window.__V.S.live && /m$/.test(document.getElementById("kLevel").textContent)`);
  await sleep(1500);
  await ev(`(() => {
    const st = document.createElement("style");
    st.textContent = \`
      .maplibregl-ctrl-top-right { display: none !important; }
      #vcap { position: fixed; left: 444px; top: 22px; max-width: 600px; background: rgba(15,27,45,0.93); color: #fff; border-radius: 14px;
        padding: 14px 18px 15px; font: 650 22px/1.28 -apple-system, "SF Pro Display", sans-serif; letter-spacing: -0.01em;
        box-shadow: 0 10px 30px rgba(15,27,45,0.28); z-index: 9999; opacity: 0; }
      #vcap .k { font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; color: #9fb6ff; font-weight: 750; margin-bottom: 5px; }
      #vcap .k.r { color: #ff8a8d; }
      #vcap small { display: block; font-weight: 500; font-size: 15px; line-height: 1.4; color: #c4d0e3; margin-top: 6px; letter-spacing: 0; }
      #vcur { position: fixed; width: 28px; height: 28px; z-index: 10001; pointer-events: none; left: -100px; top: -100px; filter: drop-shadow(0 2px 3px rgba(0,0,0,0.35)); }
      #vring { position: fixed; width: 10px; height: 10px; margin: -5px 0 0 -5px; border: 3px solid #7a2ff0; border-radius: 50%; z-index: 10000; pointer-events: none; opacity: 0; }
      .vhl { box-shadow: 0 0 0 3px #7a2ff0, 0 0 0 9px rgba(122,47,240,0.18) !important; border-radius: 12px; }
      .live .liveAge { }
    \`;
    document.head.appendChild(st);
    document.body.insertAdjacentHTML("beforeend", '<div id="vcap"></div><div id="vring"></div><svg id="vcur" viewBox="0 0 24 24"><path d="M4 2l15 10-6.5 1.4L16 21l-3 1.4-3.4-7.6L4 19z" fill="#0f1b2d" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>');
    return true;
  })()`);

  const settle = () => ev(`new Promise((r) => { const m = __V.map(); let done = false;
    const fin = () => { if (!done) { done = true; requestAnimationFrame(() => requestAnimationFrame(() => r(true))); } };
    m.once("idle", fin); m.triggerRepaint(); setTimeout(fin, 4000); })`);
  const cap = (html, a) => ev(`(() => { const c = document.getElementById("vcap"); if (c.dataset.h !== ${JSON.stringify(html)}) { c.innerHTML = ${JSON.stringify(html)}; c.dataset.h = ${JSON.stringify(html)}; }
    c.style.opacity = ${a.toFixed(3)}; c.style.transform = "translateY(${((1 - a) * -10).toFixed(1)}px)"; return true; })()`);
  const capAt = async (t, list) => { // list of [from, to, html]; one visible at a time
    const cur = list.find(([a, b]) => t >= a - 0.01 && t <= b + 0.01);
    if (cur) await cap(cur[2], win(t, cur[0], cur[1])); else await cap("", 0);
  };
  const cursor = (x, y, show = 1) => ev(`(() => { const c = document.getElementById("vcur"); c.style.left = "${x - 4}px"; c.style.top = "${y - 2}px"; c.style.opacity = ${show}; return true; })()`);
  const ring = (x, y, k) => ev(`(() => { const r = document.getElementById("vring"); r.style.left = "${x}px"; r.style.top = "${y}px";
    r.style.opacity = ${k > 0 && k < 1 ? (1 - k).toFixed(3) : 0}; r.style.transform = "scale(${(1 + k * 4).toFixed(2)})"; return true; })()`);
  const center = (sel) => ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  const panelTarget = (sel, pad = 14) => ev(`(() => { const p = document.getElementById("panel"), e = document.querySelector(${JSON.stringify(sel)});
    return Math.max(0, e.getBoundingClientRect().top - p.getBoundingClientRect().top + p.scrollTop - ${pad}); })()`);
  const scrollPanel = (y) => ev(`document.getElementById("panel").scrollTop = ${Math.round(y)}`);
  const hl = (sel, on) => ev(`(() => { document.querySelectorAll(${JSON.stringify(sel)}).forEach((e) => e.classList.toggle("vhl", ${on})); return true; })()`);
  const cam = (c, z) => ev(`(() => { __V.map().jumpTo({ center: [${c[0]}, ${c[1]}], zoom: ${z} }); return true; })()`);
  const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.innerText || ""`);
  const fmt = (n) => Math.round(n).toLocaleString("en-US");
  const kcut = async () => +(await text("#kCut")).replace(/,/g, "");
  // Move the cursor from a to b during [t0, t1]; click at t1 (ring until t1 + 0.5).
  const moveClick = async (t, a, b, t0, t1) => {
    const k = ease((t - t0) / (t1 - t0));
    const x = lerp(a[0], b[0], k), y = lerp(a[1], b[1], k);
    await cursor(x, y, t < t0 - 0.4 ? 0 : 1);
    await ring(b[0], b[1], (t - t1) / 0.5);
  };

  // 1. Live now
  let liveCap = [];
  await scene("live", 11.0, async () => {
    await ev(`(() => { __V.goNow(); return true; })()`);
    await scrollPanel(0); await cam([-122.505, 37.882], 13.15); await cursor(-100, -100, 0);
    const lv = await text("#liveSec .lv"), lvs = await text("#liveSec .lvs");
    const at = (lvs.match(/water at (.+)/) || [])[1] || "", anom = (lvs.match(/([+−-]\d+) cm/) || [])[1] || "";
    const outl = (await text("#liveSec .liveOut div")).trim();
    liveCap = [
      [0.4, 5.3, `<div class="k r">● Live · right now</div>NOAA's San Francisco tide gauge, read every 6 minutes<small>${lv} of water at ${at.trim()}, ${anom.replace(/^[+]/, "")} cm ${anom.startsWith("−") || anom.startsWith("-") ? "below" : "above"} the tide table. ${outl}</small>`],
      [5.6, 10.8, `<div class="k r">● Live · next 48 hours</div>Who gets cut off, and when<small>Tide prediction plus today's measured anomaly, with National Weather Service alerts and rain timing. Refreshes on its own.</small>`],
    ];
  }, async (t) => {
    await cam([-122.505, 37.882], lerp(13.15, 13.45, ease(t / 11.0)));
    await hl("#liveSec", t > 1.0 && t < 10.7);
    await capAt(t, liveCap);
    await settle();
  });

  // 1b. Statewide: fly out to all of California.
  let sw = {};
  await scene("statewide", 12.5, async () => {
    await waitFor(`!!window.__V.S.state`);
    await hl("#liveSec", false);
    await ev(`(() => { const d = document.getElementById("stDetails"); if (d) d.open = true; __V.S.stateOpen = true; return true; })()`);
    sw.from = await ev(`(() => { const m = __V.map(), c = m.getCenter(); return [c.lng, c.lat, m.getZoom()]; })()`);
    sw.to = await ev(`(() => { const c = __V.map().cameraForBounds([[-124.6, 32.4], [-116.6, 42.0]], { padding: 40 }); return [c.center.lng, c.center.lat, c.zoom]; })()`);
    sw.y0 = 0; sw.y1 = await panelTarget("#stateSec", 12);
  }, async (t) => {
    const k = ease((t - 0.4) / 3.6);
    await cam([lerp(sw.from[0], sw.to[0], k), lerp(sw.from[1], sw.to[1], k)], lerp(sw.from[2], sw.to[2], k));
    await scrollPanel(lerp(sw.y0, sw.y1, ease((t - 0.6) / 1.4)));
    await hl("#stateSec", t > 1.8 && t < 12.3);
    await capAt(t, [
      [0.3, 6.0, `<div class="k r">● Live · statewide</div>${nAll} shorelines, Crescent City to Imperial Beach<small>15 NOAA tide gauges read every 6 minutes: who is cut off now, and who will be in the next 48 hours.</small>`],
      [6.2, 12.3, `<div class="k">How far to trust it</div>Every area is checked three ways<small>Real road closures, an ordinary-high-tide test, and this fall's measured peak. ${nLow} areas fail, and the app says why: tide gates, levees and seawalls the lidar can't see.</small>`],
    ]);
    await settle();
  });

  // 1c. Tour three of the newest shorelines at their own king-tide peak with this winter's water.
  const fmtT = (hm) => { const [h, m] = hm.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
  const ml = ST("mosslanding"), lb = ST("longbeach"), co = ST("coronado");
  const TOUR = [
    { id: "mosslanding", r: ml, cap: `<div class="k">New · Moss Landing</div>${fmt(ml.scenarios.thisWinter.cutPop)} people cut off, ${fmtT(ml.peakTime)} Dec ${+ml.peakDate.slice(8)}<small>With this winter's water. Raising ${ml.plan[0].metres} m of ${ml.plan[0].names[0]} by ${ml.plan[0].raiseCm} cm reconnects about ${ml.plan[0].people}.</small>` },
    { id: "longbeach", r: lb, cap: `<div class="k r">New · low confidence</div>Downtown Long Beach fails a check<small>On an ordinary daily high tide the model closes ${lb.ordinary.blockedKm.toFixed(1)} km of road. That doesn't happen, so harbor walls are missing from the lidar. The app says so, and leaves it out of every total.</small>` },
    { id: "coronado", r: co, cap: `<div class="k">New · Coronado</div>No one cut off, even with this winter's water<small>We found no reports of flooding here this fall either. A clean result is a result too.</small>` },
  ];
  const SEG = 6.0;
  let tourAt = -1;
  await scene("tour", TOUR.length * SEG, async () => {
    await hl("#stateSec", false);
    await ev(`(() => { const b = document.querySelector('#scenarios button[data-k="thisWinter"]'); if (b) b.click(); return true; })()`);
  }, async (t) => {
    const i = Math.min(TOUR.length - 1, Math.floor(t / SEG)), a = TOUR[i], lt = t - i * SEG;
    if (i !== tourAt) {
      tourAt = i;
      await ev(`(() => { const s = document.getElementById("areaSel"); s.value = "${a.id}"; s.dispatchEvent(new Event("change")); return true; })()`);
      await waitFor(`location.hash === "#${a.id}" && __V.S.area && __V.S.area.id === "${a.id}"`);
      await sleep(900);
      const [h, m] = a.r.peakTime.split(":").map(Number);
      await ev(`(() => { const S = __V.S; S.follow = false; S.event = null; S.home = null; S.scen = "thisWinter"; S.day = "${a.r.peakDate}"; S.t = ${h * 4 + m / 15}; __V.resetDays(); __V.updateAll(); return true; })()`);
      a.cam = await ev(`(() => { const ar = __V.S.index.find((x) => x.id === "${a.id}"); const c = __V.map().cameraForBounds([[ar.bbox[0], ar.bbox[1]], [ar.bbox[2], ar.bbox[3]]], { padding: 30 }); return [c.center.lng, c.center.lat, c.zoom]; })()`);
      await scrollPanel(await panelTarget("#tierNote", 80));
    }
    await cam([a.cam[0], a.cam[1]], a.cam[2] - 0.35 + 0.45 * ease(lt / SEG));
    await hl("#tierNote", lt > 0.6 && lt < SEG - 0.3);
    await capAt(t, TOUR.map((x, k) => [k * SEG + 0.3, k * SEG + SEG - 0.3, x.cap]));
    await settle();
  });

  // 2. Dec 24 king tide, NOAA prediction only: the water comes in.
  const DAY = "2026-12-24", T0 = 28, T1 = 42;
  await scene("tide", 13.0, async () => {
    await hl("#liveSec", false); await hl("#stateSec", false); await hl("#tierNote", false);
    if ((await ev("location.hash")) !== "#marin") {
      await ev(`(() => { const s = document.getElementById("areaSel"); s.value = "marin"; s.dispatchEvent(new Event("change")); return true; })()`);
      await waitFor(`location.hash === "#marin" && __V.S.area && __V.S.area.id === "marin"`); await sleep(900);
    }
    await ev(`(() => { const S = __V.S; S.scen = "tide"; S.follow = false; S.event = null; S.home = null; S.day = "${DAY}"; S.t = ${T0}; __V.resetDays(); __V.updateAll(); return true; })()`);
    await scrollPanel(await panelTarget(".hero", 12));
  }, async (t) => {
    const slot = Math.round(lerp(T0, T1, out((t - 0.6) / 7.0)));
    await ev(`(() => { const S = __V.S; if (S.t !== ${slot}) { S.t = ${slot}; __V.updateTimeOnly(); } return true; })()`);
    await cam([lerp(-122.508, -122.513, ease(t / 13.0)), lerp(37.881, 37.877, ease(t / 13.0))], lerp(13.55, 14.05, ease(t / 13.0)));
    await hl(".hero", t > 3.8);
    await capAt(t, [
      [0.3, 3.3, `<div class="k">Thu, Dec 24 · king tide</div>NOAA's tide prediction alone<small>Watch the water come in, 7:00 to 10:30 AM.</small>`],
      [3.6, 8.1, `<span style="color:#ff6b6f">Red</span>: roads too deep to drive<small>15 cm of water or more, the depth the National Weather Service says not to drive through.</small>`],
      [8.3, 12.8, `<span style="color:#b48cff">Purple</span>: dry streets with no way out<small>Every road out is flooded. The people who live there are islanded.</small>`],
    ]);
    await settle();
  });
  await ev(`(() => { __V.updateAll(); return true; })()`);

  // 3. This winter is running a foot high.
  let before = 0, after = 0, homes = "";
  await scene("winter", 10.5, async () => {
    await hl(".hero", false);
    before = await kcut();
  }, async (t, f) => {
    const btn = await center('#scenarios button[data-k="thisWinter"]');
    await moveClick(t, [980, 600], btn, 0.9, 2.1);
    if (f === Math.round(2.1 * FPS)) {
      await ev(`(() => { document.querySelector('#scenarios button[data-k="thisWinter"]').click(); return true; })()`);
      after = await kcut();
      homes = ((await text("#headline")).match(/about ([\d,]+) occupied homes/) || [])[1] || "";
    }
    await hl(".hero", t > 2.2 && t < 10.3);
    await cam([-122.513, 37.877], lerp(14.05, 13.6, ease((t - 2.2) / 4)));
    await capAt(t, [
      [0.3, 2.3, `<div class="k">This winter</div>Now add what the gauge has measured<small>+${marinOffset} cm above the tide tables, on average, for the past month.</small>`],
      [2.6, 10.2, `<div class="k">Same tide, this winter's water</div>${fmt(before)} → ${fmt(after || before)} people cut off here<small>${homes ? `About ${homes} occupied homes. ` : ""}Across southern Marin: ${smSum("tide").toLocaleString("en-US")} → ${smSum("thisWinter").toLocaleString("en-US")} residents.</small>`],
    ]);
    await settle();
  });

  // 4. What to fix: the raise plan at the El Niño + storm scenario.
  let fixCam = null, fixCap = "", fixSub = "";
  await scene("fix", 12.5, async () => {
    await hl(".hero", false);
    await cursor(-100, -100, 0);
  }, async (t, f) => {
    if (f === 0) {
      const b = await center('#scenarios button[data-k="storm"]');
      fixCam = { stormBtn: b };
    }
    if (!fixCam.li) await moveClick(t, [700, 640], fixCam.stormBtn, 0.4, 1.3);
    if (f === Math.round(1.3 * FPS)) await ev(`(() => { document.querySelector('#scenarios button[data-k="storm"]').click(); return true; })()`);
    if (t > 1.5 && t <= 3.0) {
      if (!fixCam.y0) { fixCam.y0 = await ev(`document.getElementById("panel").scrollTop`); fixCam.y1 = await panelTarget("#plan", 60); }
      await scrollPanel(lerp(fixCam.y0, fixCam.y1, ease((t - 1.5) / 1.4)));
    }
    if (t > 3.0 && !fixCam.li) {
      fixCam.li = await center("#plan li");
      const li = (await text("#plan li")).split("\n");
      fixCap = li[0]; fixSub = li[1] || "";
      // Ask the app where its own "zoom to this fix" would go, then fly there ourselves, frame by frame.
      fixCam.from = await ev(`(() => { const m = __V.map(), c = m.getCenter(); return [c.lng, c.lat, m.getZoom()]; })()`);
      await ev(`(() => { document.querySelector("#plan li").click(); return true; })()`);
      fixCam.to = await ev(`new Promise((r) => { const m = __V.map(); const done = () => { const c = m.getCenter(); r([c.lng, c.lat, m.getZoom()]); }; m.once("moveend", done); setTimeout(done, 3000); })`);
      await cam(fixCam.from, fixCam.from[2]);
    }
    if (fixCam.li && t <= 4.2) await moveClick(t, fixCam.stormBtn, fixCam.li, 3.0, 3.6);
    if (t > 4.2) await cursor(-100, -100, 0);
    if (fixCam.to) {
      const k = ease((t - 3.7) / 2.6);
      const z = lerp(fixCam.from[2], fixCam.to[2], k) - Math.sin(Math.PI * k) * 0.6;
      await cam([lerp(fixCam.from[0], fixCam.to[0], k), lerp(fixCam.from[1], fixCam.to[1], k)], z);
    }
    await hl("#plan li:first-child", t > 3.6);
    await capAt(t, [
      [0.3, 3.4, `<div class="k">Strong El Niño + storm</div>Which roads should a city raise first?<small>Islanded searches for the fewest metres of road that reconnect the most people.</small>`],
      [3.8, 12.3, `<div class="k" style="color:#5fe3a8">Fix #1</div>${fixCap}<small>${fixSub.replace("reconnects ≈", "Reconnects about")}. Green dashes show the stretch.</small>`],
    ]);
    await settle();
  });

  // 5. Check an address.
  let home = {};
  await scene("address", 9.5, async () => { await hl("#plan li", false); }, async (t, f) => {
    if (f === 0) home.pt = await ev(`(() => { const r = document.getElementById("map").getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    await moveClick(t, [1100, 650], home.pt, 0.3, 1.2);
    if (f === Math.round(1.2 * FPS)) {
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: home.pt[0], y: home.pt[1], button: "left", clickCount: 1 });
      await sleep(300);
      home.y0 = await ev(`document.getElementById("panel").scrollTop`); home.y1 = await panelTarget("#homeSec", 14);
      home.when = ((await text("#home")).match(/leave before (.+?) or wait until (.+?)\./) || []);
    }
    if (home.y1 !== undefined) await scrollPanel(lerp(home.y0, home.y1, ease((t - 1.4) / 1.2)));
    if (t > 2.0) await cursor(-100, -100, 0);
    await hl("#home", t > 2.6);
    await capAt(t, [
      [0.3, 9.3, `<div class="k">Check an address</div>Click any street${home.when?.[1] ? `: leave before ${home.when[1]}, or wait until ${home.when[2]}` : ""}<small>Plus the dry route out (black line) and how many days this season the street gets cut off.</small>`],
    ]);
    await settle();
  });

  // 6. Does it match reality? Replay Nov 23 in Larkspur & Corte Madera.
  let rep = {};
  await scene("replay", 13.5, async () => {
    await hl("#home", false);
    await ev(`(() => { const s = document.getElementById("areaSel"); s.value = "larkspur"; s.dispatchEvent(new Event("change")); return true; })()`);
    await waitFor(`location.hash === "#larkspur" && document.querySelectorAll("#events button").length === 2`);
    await sleep(800);
    await cam([-122.516, 37.933], 13.55);
    await scrollPanel(await panelTarget("#eventsSec", 14));
  }, async (t, f) => {
    if (f === 0) rep.btn = await center("#events button:nth-of-type(2)");
    await moveClick(t, [1000, 600], rep.btn, 0.4, 1.4);
    if (f === Math.round(1.4 * FPS)) await ev(`(() => { document.querySelectorAll("#events button")[1].click(); return true; })()`);
    if (t > 2.0) await cursor(-100, -100, 0);
    if (t > 7.3) {
      if (rep.y0 === undefined) { rep.y0 = await ev(`document.getElementById("panel").scrollTop`); rep.y1 = await panelTarget("#heldSec", 14); }
      await scrollPanel(lerp(rep.y0, rep.y1, ease((t - 7.3) / 1.4)));
    }
    await cam([-122.516, 37.933], lerp(13.55, 13.8, ease(t / 13.5)));
    await hl("#events button:nth-of-type(2)", t > 1.6 && t < 7.4);
    await hl("#heldSec", t > 8.8);
    await capAt(t, [
      [0.3, 3.6, `<div class="k">Does it match reality?</div>Replay real floods at the water the gauge measured<small>Nov 23, 2026: peak 2.44 m. Each reported closure is checked against the model.</small>`],
      [3.8, 7.4, `<div class="k" style="color:#5fe3a8">6 real flood days</div>11 of 13 reported road closures caught<small>No tuning per event. The misses stay in: one rain-driven day, one creek overtopping.</small>`],
      [7.6, 13.3, `<div class="k">Honest by design</div>Areas that fail a check stay on the map, labelled<small>${nLow} of ${nAll} are low confidence, each with the reason, and none of them count toward the totals.</small>`],
    ]);
    await settle();
  });
}

ws.close();
chrome.kill();
console.log("done");
