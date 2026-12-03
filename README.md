# NoiseMap – Interactive Community Urban Noise Monitoring System

A simple, two-page web application for monitoring and mapping urban noise levels using live community data from **Noise-Planet (NoiseCapture)** plus user-submitted noise reports.

---

## Simple File Structure (Easy to Explain)

| File | Role | Plain Explanation |
| :--- | :--- | :--- |
| `index.html` | **Dashboard Page** | The home page showing KPI cards, Compare Two Places, noise level & WHO charts, loudest/quietest hotspots, and a searchable log. |
| `map.html` | **Map Page** | Dedicated full-screen Leaflet map with a dark monochrome street layer and red noise exposure zones. |
| `style.css` | **Design** | Shared styling for both pages (cards, buttons, drawers, dark map filter, mobile layout). |
| `shared.js` | **Shared Helpers** | Common functions used by both pages: dB color categories, `localStorage` save/load, and fetching `/api/live-noise`. |
| `dashboard.js` | **Dashboard Logic** | Calculates averages, compares two places side by side, builds bar charts, resolves street/area names, and sorts hotspots. |
| `map.js` | **Map Logic** | Draws Leaflet map + red noise zones/heatmap, handles place search, map clicks, GPS, and microphone estimation. |
| `logo.svg` | **Logo & Favicon** | Custom horizontal acoustic waveform SVG logo (also shown in the page header). |
| `server.py` | **Local Server & Proxy** | Serves the files in its own folder and forwards `/api/live-noise`, `/api/roads`, `/api/geocode`, and `/api/reverse` with caching. |

---

## How It Works (Step-by-Step for Presentations)

1. **Data Collection:** Real community measurements (`LA50`, `LAeq`, sample count, and hexagon area) come from Noise-Planet's open WFS API via `server.py`. Users can also add their own readings by clicking the map, using GPS, or estimating ambient sound with their microphone.
2. **Analytics & Comparison (`index.html`):** `dashboard.js` summarizes all measurements into 4 KPI cards, a WHO acoustic health banner, a side-by-side **Compare Two Places** tool, 2 horizontal bar charts, Top 5 Loudest/Quietest spots, and a searchable table.
3. **Road Noise Estimate (`map.js`):** the yellow-to-red road glow is an *estimate*. `server.py` downloads roads from OpenStreetMap (Overpass API) and `map.js` gives each road type a typical dB level (motorway ≈ 80 dB … residential ≈ 55 dB) and draws a glow whose width matches how far that noise spreads. It is not a measurement and is clearly labelled as an estimate in the app.
4. **Interactive Mapping (`map.html`):** `map.js` displays a high-contrast dark monochrome street map overlaid with crimson/red noise zones and a red heatmap. Clicking any spot shows nearby noise data; clicking a Noise-Planet zone displays its exact `LA50`, `LAeq`, and sample count.

---

## How to Run

**Easiest:** just double-click `map.html` or `index.html`. The pages fall back to calling the public data services directly, so no server is needed (internet required).

**On Netlify:** drag the whole folder to Netlify. `netlify.toml` and `netlify/functions/api.js` provide the same `/api/...` routes that `server.py` does.

## How to Run Locally (optional, with server.py)

1. Extract `NoiseMap.zip` and open the `NoiseMap` folder.
2. Windows: just double-click `start.bat` (it starts the server and opens the website). Or start the server yourself (Windows: `python server.py`, Mac/Linux: `python3 server.py`):

```bash
python server.py
```

3. Open `http://localhost:8000` in your browser.
