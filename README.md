# Doheny Surf

Personal surf and weather page for Doheny State Beach. Static site on GitHub Pages, data refreshed every 3 hours by a GitHub Action. No API keys.

## Data sources (all free, no key)
- **Swell / waves:** Open-Meteo Marine API
- **Wind, temp, rain:** Open-Meteo Forecast API (also gives 92 days of rain history)
- **Tides:** NOAA CO-OPS (optional, needs a station ID)

Open-Meteo's free tier is for non-commercial use. This is personal, so it's fine.

## "Good day" rule
A day is good when, averaged over 6am–4pm local time:
- Waves are 1–3 ft
- Swell period is 8+ seconds
- No rain (daily total under 0.1 mm), no thunderstorm code
- No rain in the 3 days before

Wind is shown on each card but does not affect the verdict.

## Setup
1. Create a GitHub repo and push this folder to it.
2. **Settings → Pages:** Source = "Deploy from a branch", branch `main`, folder `/docs`.
3. **Find the tide station:** search NOAA's station list for Dana Point / Doheny, or use the Metadata API at `https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json`. Then **Settings → Secrets and variables → Actions → Variables**, add `TIDE_STATION` with the ID. Without it, the page still works and shows "Tide data not configured".
4. **Verify the coordinates** in `scripts/fetch.mjs` (`LAT`, `LON`). They're approximate.
5. **Actions → Update surf data → Run workflow** to get the first data file.

## Run locally
```bash
TIDE_STATION=<id> node scripts/fetch.mjs
# then open docs/index.html via any static server, e.g.
python3 -m http.server -d docs 8000
```
