// Fetches swell, weather and tide data for Doheny and writes docs/data.json.
// No API keys. Run locally with: node scripts/fetch.mjs
// Set TIDE_STATION to a NOAA station ID to include tide times (see README).

import { writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const LAT = 33.4597; // approx. Doheny State Beach, verify before relying on it
const LON = -117.6988;
const TZ = 'America/Los_Angeles';
const TIDE_STATION = process.env.TIDE_STATION || '';
const FORECAST_DAYS = 7;
const PAST_DAYS = 92;        // Open-Meteo max; used for rain history
const MARINE_PAST_DAYS = 7;  // history shown on the page
const SURF_START = 6;        // local hour, start of surf window
const SURF_END = 16;         // local hour, end of surf window (exclusive)
const M_TO_FT = 3.28084;
const RAIN_MM = 0.1;         // a day counts as "rain" at or above this total
const DRY_DAYS_REQUIRED = 3; // no rain in the 3 days before the surf day

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT = `${ROOT}/docs/data.json`;

const addDays = (ymd, n) => {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const mean = (arr) => {
  const v = arr.filter(Number.isFinite);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
};
const round = (n, p = 1) => (Number.isFinite(n) ? Math.round(n * 10 ** p) / 10 ** p : null);

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'doheny-surf-personal' } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${url}`);
  return res.json();
}

const today = new Date().toLocaleDateString('en-CA', { timeZone: TZ });

const marineUrl =
  `https://marine-api.open-meteo.com/v1/marine?latitude=${LAT}&longitude=${LON}` +
  `&timezone=${encodeURIComponent(TZ)}&past_days=${MARINE_PAST_DAYS}&forecast_days=${FORECAST_DAYS}` +
  `&hourly=wave_height,wave_period,swell_wave_height,swell_wave_period`;

const forecastUrl =
  `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}` +
  `&timezone=${encodeURIComponent(TZ)}&past_days=${PAST_DAYS}&forecast_days=${FORECAST_DAYS}` +
  `&hourly=temperature_2m,precipitation,weather_code,wind_speed_10m,wind_direction_10m` +
  `&wind_speed_unit=mph&temperature_unit=fahrenheit`;

const tideUrl = TIDE_STATION
  ? `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions` +
    `&application=doheny-surf&station=${TIDE_STATION}` +
    `&begin_date=${today.replaceAll('-', '')}&end_date=${addDays(today, FORECAST_DAYS).replaceAll('-', '')}` +
    `&datum=MLLW&time_zone=lst_ldt&units=english&interval=hilo&format=json`
  : null;

const [marine, forecast] = await Promise.all([getJson(marineUrl), getJson(forecastUrl)]);

// Tides are optional: a bad station ID should not block the swell and weather update.
let tides = null;
if (tideUrl) {
  try {
    tides = await getJson(tideUrl);
    if (!tides.predictions) {
      console.warn(`Tide response had no predictions (${tides.error?.message ?? 'unknown error'}). Continuing without tides.`);
      tides = null;
    }
  } catch (err) {
    console.warn(`Tide fetch failed, continuing without tides: ${err.message}`);
  }
}

// Merge both hourly feeds by local timestamp "YYYY-MM-DDTHH:MM".
const hourly = {};
const m = marine.hourly;
m.time.forEach((t, i) => {
  hourly[t] = {
    ...hourly[t],
    waveM: m.wave_height[i],
    wavePer: m.wave_period[i],
    swellM: m.swell_wave_height[i],
    swellPer: m.swell_wave_period[i],
  };
});
const f = forecast.hourly;
f.time.forEach((t, i) => {
  hourly[t] = {
    ...hourly[t],
    tempF: f.temperature_2m[i],
    precip: f.precipitation[i],
    code: f.weather_code[i],
    windMph: f.wind_speed_10m[i],
    windDir: f.wind_direction_10m[i],
  };
});

// Daily roll-up.
const daily = {};
for (const [t, h] of Object.entries(hourly)) {
  const date = t.slice(0, 10);
  const hr = Number(t.slice(11, 13));
  const d = (daily[date] ??= { precip: 0, thunder: false, surf: [] });
  d.precip += h.precip ?? 0;
  if ([95, 96, 99].includes(h.code)) d.thunder = true;
  if (hr >= SURF_START && hr < SURF_END) d.surf.push(h);
}
const dates = Object.keys(daily).sort();
const wet = (date) => (daily[date]?.precip ?? 0) >= RAIN_MM;

// dryBefore[date] = consecutive dry days immediately before that date.
const dryBefore = {};
let run = 0;
let daysSinceRain = null;
for (const date of dates) {
  dryBefore[date] = run;
  run = wet(date) ? 0 : run + 1;
  if (date === today) daysSinceRain = run; // 0 = it rained today
}

const tideByDate = {};
for (const p of tides?.predictions ?? []) {
  const date = p.t.slice(0, 10);
  (tideByDate[date] ??= []).push({ time: p.t.slice(11, 16), type: p.type === 'H' ? 'High' : 'Low', ft: round(Number(p.v)) });
}

function evaluate(date) {
  const d = daily[date];
  if (!d || d.surf.length === 0) return null;

  const waveFt = mean(d.surf.map((h) => h.waveM)) * M_TO_FT;
  const swellPer = mean(d.surf.map((h) => h.swellPer));
  const windMph = mean(d.surf.map((h) => h.windMph));
  const tempF = mean(d.surf.map((h) => h.tempF));
  const windDir = mean(d.surf.map((h) => h.windDir));
  const dry = dryBefore[date] ?? 0;

  const reasons = [];
  if (!(waveFt >= 1 && waveFt <= 3)) reasons.push(`waves ${round(waveFt)} ft (want 1–3)`);
  if (!(swellPer >= 8)) reasons.push(`swell ${round(swellPer)} s (want 8+)`);
  if (d.thunder) reasons.push('thunderstorm forecast');
  if (wet(date)) reasons.push(`rain ${round(d.precip)} mm`);
  if (dry < DRY_DAYS_REQUIRED) reasons.push(`rain in last ${DRY_DAYS_REQUIRED} days`);

  return {
    date,
    good: reasons.length === 0,
    reasons,
    waveFt: round(waveFt),
    swellPeriod: round(swellPer),
    windMph: round(windMph, 0),
    windDir: round(windDir, 0),
    tempF: round(tempF, 0),
    precipMm: round(d.precip),
    dryDaysBefore: dry,
    tides: tideByDate[date] ?? [],
  };
}

const days = dates
  .filter((date) => date >= addDays(today, -3) && date <= addDays(today, FORECAST_DAYS - 1))
  .map(evaluate)
  .filter(Boolean);

const out = {
  updated: new Date().toISOString(),
  location: 'Doheny State Beach, Dana Point, CA',
  today,
  tideStation: TIDE_STATION || null,
  daysSinceRain,
  rules: {
    waveFt: '1–3 ft (mean 6am–4pm)',
    swellPeriodS: '8+ s (mean 6am–4pm)',
    rain: `none (daily total under ${RAIN_MM} mm)`,
    thunder: 'none',
    dryDaysBefore: DRY_DAYS_REQUIRED,
  },
  days,
};

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(out, null, 2) + '\n');
console.log(`Wrote ${OUT} with ${days.length} days (${days.filter((d) => d.good).length} good).`);
