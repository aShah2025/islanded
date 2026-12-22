// Headline numbers, confidence tiers and the app's index, computed with the same model the web app uses.
//   node scripts/stats.mjs    -> prints a table; writes web/data/stats.json and web/data/areas.json
//
// Confidence, per area:
//   validated  scored against real reported road closures, and caught most of them
//   modelled   passes the ordinary-tide test below, but no closure reports were checked
//   low        failed a real-world check, or failed the ordinary-tide test: on an ordinary high tide
//              (mean higher high water) real streets don't close, so a model that closes them there is
//              missing seawalls, bulkheads or tide gates. Shown with the reason, left out of totals.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { prepare, assess, raisePlan, scoreEvent } from "../web/js/model.js";

const dir = new URL("../web/data/", import.meta.url);
const meta = JSON.parse(readFileSync(new URL("areas_meta.json", dir)));
const WINDOW = ["2026-12-20", "2026-12-27"]; // this month's king tides
const CURVE = [100, 420]; // cm NAVD88, 1 cm steps
const ORDINARY = { km: 0.5, people: 25 };
// Highest water each gauge actually measured this fall (pipeline/observed_peaks.json). If the model
// cuts off this many people at a level that really happened, it must be confirmed by reports.
const PEAKS = JSON.parse(readFileSync(new URL("../pipeline/observed_peaks.json", import.meta.url)));
const RECENT_PEAK_PEOPLE = 250;
const hhmm = (i) => `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`;

const out = [], index = [];
for (const info of meta) {
  const file = new URL(`${info.id}.json`, dir);
  if (!existsSync(file) || !existsSync(new URL(`${info.id}.png`, dir))) continue;
  const area = JSON.parse(readFileSync(file));
  const m = prepare(area);
  const tides = area.tides;
  const highs = Object.values(tides).map((a) => Math.max(...a));
  const mhhw = Math.round(highs.reduce((x, y) => x + y, 0) / highs.length);

  // This month's king tide peak at the area's own gauge.
  const days = Object.keys(tides).filter((d) => d >= WINDOW[0] && d <= WINDOW[1]);
  let peak = { level: -1e9 };
  for (const d of days) tides[d].forEach((v, i) => { if (v > peak.level) peak = { level: v, date: d, i }; });
  const o = area.offsets, r = area.recent;
  const scen = { tide: 0, typical: o.typical, elnino: o.elnino, thisWinter: r.offset, storm: o.storm };
  const homesTotal = Array.from(m.homesArr).reduce((x, y, i) => x + (m.dryReach[i] ? y : 0), 0);
  const row = { id: info.id, name: info.name, region: info.region, group: info.group, residents: Math.round(m.totalPop),
    homes: Math.round(homesTotal), station: area.station, mhhwCm: mhhw,
    peakDate: peak.date, peakTime: hhmm(peak.i), peakTideCm: peak.level, scenarios: {} };
  for (const [k, off] of Object.entries(scen)) {
    const lvl = peak.level + Math.round(off * 100);
    const a = assess(m, lvl);
    row.scenarios[k] = { levelCm: lvl, cutPop: Math.round(a.cutPop), cutHomes: Math.round(a.cutHomes), blockedKm: +a.blockedKm.toFixed(2) };
  }
  row.plan = raisePlan(m, row.scenarios.storm.levelCm, 5).map((p) => ({ people: Math.round(p.people), metres: p.metres, raiseCm: p.raiseCm, names: p.names }));

  // Real-world checks.
  row.events = (area.events || []).map((ev) => scoreEvent(m, area, ev));
  const checked = row.events.filter((e) => !/rain/.test(e.verdict) && e.verdict !== "n/a");
  const roads = checked.flatMap((e) => e.checks);
  const hits = roads.filter((c) => c.hit).length;
  const falseAlarm = checked.some((e) => e.verdict === "false alarm");
  const missedAll = checked.some((e) => e.verdict === "miss");

  // Ordinary-tide test.
  const ord = assess(m, mhhw);
  row.ordinary = { levelCm: mhhw, blockedKm: +ord.blockedKm.toFixed(2), cutPop: Math.round(ord.cutPop) };
  const ordFail = ord.blockedKm > ORDINARY.km || ord.cutPop >= ORDINARY.people;

  const pk = PEAKS[area.station.id];
  const pkA = pk ? assess(m, Math.round(pk.peak * 100)) : null;
  row.recentPeak = pk ? { cm: Math.round(pk.peak * 100), at: pk.t, cutPop: Math.round(pkA.cutPop), blockedKm: +pkA.blockedKm.toFixed(1) } : null;
  let tier = "modelled", issue = null;
  if (info.known_issue) { tier = "low"; issue = info.known_issue; }
  else if (ordFail) {
    tier = "low";
    issue = `On an ordinary high tide (${(mhhw / 100).toFixed(2)} m, reached most days) the model closes ${ord.blockedKm.toFixed(1)} km of road` +
      (ord.cutPop >= 1 ? ` and cuts off ${Math.round(ord.cutPop).toLocaleString("en-US")} people` : "") +
      `. That doesn't happen here, so the lidar is likely missing seawalls, bulkheads or tide gates.`;
  } else if (roads.length || falseAlarm) {
    if (falseAlarm || missedAll || hits / Math.max(roads.length, 1) < 0.7) { tier = "low"; issue = "Did not match reported flooding."; }
    else tier = "validated";
  } else if (row.recentPeak && row.recentPeak.cutPop >= RECENT_PEAK_PEOPLE) {
    tier = "low";
    issue = `Unconfirmed: at the highest water measured this fall (${(row.recentPeak.cm / 100).toFixed(2)} m, ${row.recentPeak.at.slice(0, 10)}) the model cuts off ${row.recentPeak.cutPop.toLocaleString("en-US")} people, and no reports have been checked for this area.`;
  }
  row.tier = tier; row.issue = issue;
  // The published score counts every reported closure, including rain-driven misses the tier rule sets aside.
  const reported = row.events.flatMap((e) => e.checks);
  row.validation = { hits: reported.filter((c) => c.hit).length, roads: reported.length, events: row.events.length };

  // Cut-off curve for the statewide live view: people, homes and km at every water level.
  const cut = [], hom = [], km = [];
  for (let L = CURVE[0]; L <= CURVE[1]; L++) {
    const a = assess(m, L);
    cut.push(Math.round(a.cutPop)); hom.push(Math.round(a.cutHomes)); km.push(Math.round(a.blockedKm * 10) / 10);
  }
  const firstCut = cut.findIndex((v) => v >= 1);
  const [w, s, e, n] = info.bbox;
  index.push({ ...info, center: [+((w + e) / 2).toFixed(4), +((s + n) / 2).toFixed(4)], tier, issue,
    residents: row.residents, homes: row.homes, mhhwCm: mhhw, firstCutCm: firstCut < 0 ? null : CURVE[0] + firstCut,
    validation: row.validation, recentPeak: row.recentPeak, sources: info.issue_sources || [], peak: { date: row.peakDate, time: row.peakTime, tide: row.scenarios.tide, thisWinter: row.scenarios.thisWinter },
    curve: { lo: CURVE[0], cut, homes: hom, km } });
  out.push(row);

  console.log(`\n${row.name} (${row.region}) [${tier}] residents≈${row.residents} homes≈${row.homes} gauge ${area.station.id} MHHW ${mhhw} cm` +
    ` | ordinary tide: ${row.ordinary.blockedKm} km, ${row.ordinary.cutPop} cut` + (issue ? `\n  issue: ${issue}` : ""));
  for (const [k, sc] of Object.entries(row.scenarios)) console.log(`  ${k.padEnd(11)} level ${sc.levelCm} cm  cut off ${sc.cutPop} (${sc.cutHomes} homes)  roads under ${sc.blockedKm} km`);
  row.plan.slice(0, 3).forEach((p, i) => console.log(`  fix ${i + 1}: raise ${p.metres} m by ${p.raiseCm} cm -> reconnect ${p.people} (${p.names.join(", ")})`));
  row.events.forEach((ev) => console.log(`  event ${ev.date} peak ${ev.peak} m: ${ev.verdict} | ${ev.checks.map((c) => `${c.road}:${c.hit ? "✓" : "✗"}`).join(" ")}`));
}

const order = ["validated", "modelled", "low"];
const sum = (k, f) => out.filter((r) => r.tier !== "low").reduce((t, r) => t + f(r), 0);
console.log(`\n== ${out.length} areas: ${order.map((t) => `${out.filter((r) => r.tier === t).length} ${t}`).join(", ")}`);
console.log(`   residents in counted areas ${sum(0, (r) => r.residents)}; at each area's Dec 20-27 peak: tide-only cut ${sum(0, (r) => r.scenarios.tide.cutPop)}, this winter cut ${sum(0, (r) => r.scenarios.thisWinter.cutPop)} (${sum(0, (r) => r.scenarios.thisWinter.cutHomes)} homes)`);
writeFileSync(new URL("stats.json", dir), JSON.stringify(out, null, 1));
writeFileSync(new URL("areas.json", dir), JSON.stringify(index));
