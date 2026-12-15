// Live conditions from public APIs that need no key and allow browser requests:
//   NOAA CO-OPS: observed water level (6-minute, preliminary) and tide predictions at the gauge
//   National Weather Service: active alerts and the hourly forecast for the area
// All times are Pacific wall-clock ("YYYY-MM-DDTHH:MM"), matching the app's 15-minute day slots.

const COOPS = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter";
const NWS = "https://api.weather.gov";
const TZ = "America/Los_Angeles";

const coops = (p) => `${COOPS}?${new URLSearchParams({ datum: "NAVD", units: "metric", time_zone: "lst_ldt", format: "json", application: "islanded", ...p })}`;
async function json(url, opts = {}, ms = 20000) {
  // A slow or hung API answer must not hold up the page: give up after `ms`.
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { ...opts, signal: ctl.signal });
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Pacific wall-clock parts of a Date. */
export function pacific(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, h: +p.hour, m: +p.minute, stamp: `${p.year}${p.month}${p.day} ${p.hour}:${p.minute}` };
}
export const slotOf = (h, m) => h * 4 + Math.floor(m / 15);

/** Put a 6-minute series onto 15-minute day slots (cm). :00 and :30 are exact; :15 and :45 average :12/:18 and :42/:48. */
function toSlots(points) {
  const byT = new Map(points.map((p) => [p.t, p.v]));
  const days = new Map();
  const dates = [...new Set(points.map((p) => p.t.slice(0, 10)))];
  for (const d of dates) {
    const arr = new Array(96).fill(null);
    for (let i = 0; i < 96; i++) {
      const h = String(Math.floor(i / 4)).padStart(2, "0"), mm = (i % 4) * 15;
      const at = (m) => byT.get(`${d}T${h}:${String(m).padStart(2, "0")}`);
      let v = at(mm);
      if (v === undefined) { const a = at(mm - 3), b = at(mm + 3); v = a !== undefined && b !== undefined ? (a + b) / 2 : undefined; }
      if (v !== undefined) arr[i] = Math.round(v * 100);
    }
    days.set(d, arr);
  }
  return days;
}

/**
 * Gauge now: last 26 hours observed, predictions from 26 hours ago to 50 hours ahead, and the current
 * anomaly (observed minus predicted, averaged over the last hour). The forecast ahead is the official
 * tide prediction plus that anomaly, held constant: the simple "persistence" forecast.
 */
export async function gauge(station) {
  const start = pacific(new Date(Date.now() - 26 * 3600e3));
  const [o, p] = await Promise.all([
    json(coops({ product: "water_level", station, range: "26" })),
    json(coops({ product: "predictions", station, interval: "6", begin_date: start.stamp, range: "76" })),
  ]);
  if (!o.data?.length || !p.predictions?.length) throw new Error("no gauge data");
  const obs = o.data.filter((x) => x.v !== "").map((x) => ({ t: x.t.replace(" ", "T"), v: +x.v }));
  const pred = p.predictions.map((x) => ({ t: x.t.replace(" ", "T"), v: +x.v }));
  const predAt = new Map(pred.map((x) => [x.t, x.v]));
  const latest = obs[obs.length - 1];
  const res = (n) => obs.slice(-n).filter((x) => predAt.has(x.t)).map((x) => x.v - predAt.get(x.t));
  let r = res(10);
  if (r.length < 3) r = res(30);
  const residual = r.length ? r.reduce((a, b) => a + b, 0) / r.length : 0;
  return {
    stationId: station,
    station: o.metadata?.name || station,
    latest: { ...latest, pred: predAt.get(latest.t) ?? null },
    residual,
    obs: toSlots(obs),
    pred: toSlots(pred),
    fetchedAt: Date.now(),
  };
}

/** NWS alerts in effect at a point, and the next 60 hours of the hourly forecast. */
export async function weather(lat, lon) {
  const pt = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const accept = { headers: { Accept: "application/geo+json" } };
  const [alerts, point] = await Promise.all([json(`${NWS}/alerts/active?point=${pt}`, accept), json(`${NWS}/points/${pt}`, accept)]);
  const hourly = await json(point.properties.forecastHourly, accept);
  return {
    alerts: (alerts.features || []).map((f) => f.properties).map((a) => ({
      event: a.event, severity: a.severity, headline: a.headline, ends: a.ends || a.expires, onset: a.onset || a.effective,
    })),
    hourly: (hourly.properties?.periods || []).slice(0, 60).map((h) => ({
      start: h.startTime.slice(0, 16), temp: h.temperature, unit: h.temperatureUnit,
      rain: h.probabilityOfPrecipitation?.value ?? 0, wind: h.windSpeed, dir: h.windDirection, text: h.shortForecast,
    })),
    office: point.properties.gridId,
    fetchedAt: Date.now(),
  };
}
