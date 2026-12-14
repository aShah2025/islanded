// Headline numbers for the README and pitch, computed with the same model the web app uses.
//   node scripts/stats.mjs            -> prints a table and writes web/data/stats.json
import { readFileSync, writeFileSync } from "node:fs";
import { prepare, assess, raisePlan, scoreEvent, E } from "../web/js/model.js";

const dir = new URL("../web/data/", import.meta.url);
const index = JSON.parse(readFileSync(new URL("areas.json", dir)));
const WINDOW = ["2026-12-20", "2026-12-27"]; // this month's king tides

const out = [];
for (const info of index) {
  const area = JSON.parse(readFileSync(new URL(`${info.id}.json`, dir)));
  const m = prepare(area);
  const days = Object.keys(area.tides).filter((d) => d >= WINDOW[0] && d <= WINDOW[1]);
  let peak = { level: -1e9 };
  for (const d of days) area.tides[d].forEach((v, i) => { if (v > peak.level) peak = { level: v, date: d, i }; });
  const o = area.offsets, r = area.recent;
  const scen = {
    tide: 0, typical: o.typical, elnino: o.elnino, thisWinter: r.offset, storm: o.storm,
  };
  const row = { id: info.id, name: info.name, region: info.region, residents: Math.round(m.totalPop),
    peakDate: peak.date, peakTime: `${String(Math.floor(peak.i / 4)).padStart(2, "0")}:${String((peak.i % 4) * 15).padStart(2, "0")}`,
    peakTideCm: peak.level, scenarios: {} };
  for (const [k, off] of Object.entries(scen)) {
    const lvl = peak.level + Math.round(off * 100);
    const a = assess(m, lvl);
    row.scenarios[k] = { levelCm: lvl, cutPop: Math.round(a.cutPop), cutHomes: Math.round(a.cutHomes), blockedKm: +a.blockedKm.toFixed(2) };
  }
  const lvl = row.scenarios.storm.levelCm;
  const plan = raisePlan(m, lvl, 5);
  row.plan = plan.map((p) => ({ people: Math.round(p.people), metres: p.metres, raiseCm: p.raiseCm, names: p.names }));
  // Validation: did the model put the reported roads under water at the observed peak?
  row.events = (area.events || []).map((ev) => scoreEvent(m, area, ev));
  out.push(row);
  console.log(`\n${row.name} (${row.region}) residents≈${row.residents} peak ${row.peakDate} ${row.peakTime} tide ${row.peakTideCm} cm`);
  for (const [k, s] of Object.entries(row.scenarios)) console.log(`  ${k.padEnd(11)} level ${s.levelCm} cm  cut off ${s.cutPop} (${s.cutHomes} homes)  roads under ${s.blockedKm} km`);
  row.plan.forEach((p, i) => console.log(`  fix ${i + 1}: raise ${p.metres} m by ${p.raiseCm} cm -> reconnect ${p.people} (${p.names.join(", ")})`));
  row.events.forEach((e) => console.log(`  event ${e.date} peak ${e.peak} m: ${e.verdict} | cut ${e.cutPop}, ${e.blockedKm} km | ${e.checks.map((c) => `${c.road}:${c.hit ? "✓" : "✗"}`).join(" ")}`));
}
writeFileSync(new URL("stats.json", dir), JSON.stringify(out, null, 1));
