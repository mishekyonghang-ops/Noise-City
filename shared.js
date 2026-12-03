/* =========================================================
   shared.js - Common helper functions for Dashboard and Map
   ========================================================= */

const STORAGE_KEY = "noisemap_user_reports_v3";
const FEED_MODE_KEY = "noisemap_feed_mode_v2";
const DEFAULT_CENTER = [27.705, 85.320]; // Kathmandu
const DEFAULT_ZOOM = 13;

// Short helper: $("some-id") instead of document.getElementById("some-id")
const $ = (id) => document.getElementById(id);

// Categorize decibel (dB) level into color + label
function getNoiseMeta(db) {
  if (db < 50) return { key: "quiet", label: "Quiet", color: "#22c55e", badgeClass: "badge-quiet" };
  if (db < 70) return { key: "moderate", label: "Moderate", color: "#eab308", badgeClass: "badge-moderate" };
  if (db < 85) return { key: "loud", label: "Loud", color: "#f97316", badgeClass: "badge-loud" };
  return { key: "severe", label: "Very Loud", color: "#ef4444", badgeClass: "badge-severe" };
}

// Save and load user-submitted reports from browser localStorage
function loadUserReports() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(saved) ? saved : [];
  } catch (e) {
    return [];
  }
}

// Only user reports are saved (Noise-Planet ones have ids starting with "nc-")
function saveUserReports(allReports) {
  const userOnly = allReports.filter((r) => !isLiveReport(r));
  localStorage.setItem(STORAGE_KEY, JSON.stringify(userOnly));
}

function isLiveReport(report) {
  return String(report.id).startsWith("nc-");
}

function getSavedFeedMode() {
  return localStorage.getItem(FEED_MODE_KEY) || "nepal";
}

function setSavedFeedMode(mode) {
  localStorage.setItem(FEED_MODE_KEY, mode);
}

// Convert Noise-Planet GeoJSON into simple report objects
function mapFeaturesToReports(features) {
  return (features || [])
    .filter((f) => f.bbox && f.properties && f.properties.la50 != null)
    .map((f) => {
      const p = f.properties;
      const lng = Number(((f.bbox[0] + f.bbox[2]) / 2).toFixed(5));
      const lat = Number(((f.bbox[1] + f.bbox[3]) / 2).toFixed(5));
      const la50 = Number(p.la50.toFixed(1));
      const laeq = p.laeq != null ? Number(p.laeq.toFixed(1)) : la50;
      const region = p.tzid === "Asia/Kathmandu" ? "Nepal" : (p.tzid ? p.tzid.replace("_", " ") : "NoiseCapture");

      let polygon = null;
      if (f.geometry && f.geometry.type === "Polygon" && f.geometry.coordinates[0]) {
        polygon = f.geometry.coordinates[0].map(([x, y]) => [Number(y.toFixed(5)), Number(x.toFixed(5))]);
      }

      return {
        id: `nc-${p.pk_area}`,
        location: `${region} (#${p.pk_area})`,
        lat,
        lng,
        polygon,
        db: la50,
        laeq,
        source: "NoiseCapture",
        notes: `Live Noise-Planet measurement (LA50: ${la50} dB, LAeq: ${laeq} dB, ${p.measure_count || 1} samples).`,
        confirmations: p.measure_count || 1,
        timestamp: (p.last_measure || "").slice(0, 16).replace("T", " ")
      };
    });
}

// Simple 2-minute sessionStorage cache so switching pages is instant
function loadSessionLiveCache(mode) {
  try {
    const cached = JSON.parse(sessionStorage.getItem(`noisemap_cache_v3_${mode}`) || "null");
    if (cached && Date.now() - cached.ts < 120000) return cached.points;
  } catch (e) {}
  return null;
}

// Fetch live Noise-Planet data through our local server (/api/live-noise)
async function fetchLiveFeed(mode, bbox = "", fresh = false) {
  const limit = bbox || mode === "nepal" ? 400 : mode === "global" ? 200 : 150;
  let url = `/api/live-noise?mode=${encodeURIComponent(mode)}&limit=${limit}`;
  if (bbox) url += `&bbox=${encodeURIComponent(bbox)}`;
  if (fresh) url += "&fresh=1";

  const res = await apiFetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error("Failed to load live noise data");

  const geojson = await res.json();
  let features = geojson.features || [];
  if (mode === "nepal" && !bbox) {
    features = features.filter((f) => f.properties && f.properties.tzid === "Asia/Kathmandu");
  }
  const points = mapFeaturesToReports(features);

  if (!bbox) {
    try {
      sessionStorage.setItem(`noisemap_cache_v3_${mode}`, JSON.stringify({ ts: Date.now(), points }));
    } catch (e) {}
  }
  return points;
}

// Update the 3 summary pills in the top navigation bar
function renderHeaderStats(list) {
  if (!$("stat-total")) return;

  const sum = list.reduce((total, r) => total + r.db, 0);
  $("stat-total").textContent = list.length;
  $("stat-avg").textContent = list.length ? `${Math.round(sum / list.length)} dB` : "-- dB";
  $("stat-max").textContent = list.length ? `${Math.max(...list.map((r) => r.db))} dB` : "-- dB";
}

// Prevent HTML injection when inserting text into templates
function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ---------- API layer: works with OR without server.py ----------
// 1) Try our own server first (/api/... from server.py or the Netlify function).
// 2) If that is not there (for example the page was opened by double-click),
//    call the public services directly from the browser.
// It returns a normal Response, so the code that uses it does not change.
const NP_URL = "https://data.noise-planet.org/geoserver/ows";
const PHOTON = "https://photon.komoot.io";
const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
const KTM_BOX = "85.20,27.60,85.45,27.80,EPSG:4326";
const NEPAL_BOX = "80.00,26.30,88.20,30.50,EPSG:4326";
const ROAD_TYPES = {
  major: "motorway|trunk|primary|secondary|motorway_link|trunk_link|primary_link|secondary_link",
  medium: "motorway|trunk|primary|secondary|motorway_link|trunk_link|primary_link|secondary_link|tertiary|tertiary_link|unclassified",
  all: "motorway|trunk|primary|secondary|motorway_link|trunk_link|primary_link|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street",
};

function withTimeout(ms) {
  return typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined;
}

async function getJson(url, ms) {
  const res = await fetch(url, { signal: withTimeout(ms) });
  if (!res.ok) throw new Error("Request failed: " + res.status);
  return res.json();
}

async function directApi(path) {
  const u = new URL(path, "http://x");
  const q = (k, d = "") => (u.searchParams.get(k) || d).trim();

  if (u.pathname === "/api/live-noise") {
    const mode = q("mode", "kathmandu");
    const bbox = q("bbox");
    const p = new URLSearchParams({
      service: "WFS", version: "1.1.0", request: "GetFeature",
      typeName: "noisecapture:noisecapture_area",
      maxFeatures: q("limit", "150"), outputFormat: "application/json",
    });
    if (mode === "kathmandu") p.set("bbox", bbox || KTM_BOX);
    else if (mode === "nepal") p.set("bbox", bbox || NEPAL_BOX);
    else if (mode === "bbox" && bbox) p.set("bbox", bbox);
    if (["kathmandu", "nepal", "global"].includes(mode)) p.set("sortBy", "last_measure D");
    return getJson(`${NP_URL}?${p}`, 15000);
  }

  if (u.pathname === "/api/roads") {
    const [south, west, north, east] = q("bbox").split(",").map(Number);
    if (north - south > 0.4 || east - west > 0.4) throw new Error("Area too large - zoom in");
    const classes = ROAD_TYPES[q("level")] || ROAD_TYPES.major;
    const query = `[out:json][timeout:25];way["highway"~"^(${classes})$"](${south},${west},${north},${east});out geom;`;
    let lastErr;
    for (const base of OVERPASS) {
      try {
        const data = await getJson(`${base}?data=${encodeURIComponent(query)}`, 30000);
        const ways = (data.elements || [])
          .filter((e) => e.type === "way" && e.geometry && e.tags && e.tags.highway)
          .map((e) => [e.tags.highway, e.geometry.map((p) => [Math.round(p.lat * 1e5) / 1e5, Math.round(p.lon * 1e5) / 1e5])]);
        return { ways };
      } catch (err) { lastErr = err; }
    }
    throw lastErr;
  }

  if (u.pathname === "/api/geocode") {
    const lat = q("lat"), lon = q("lon");
    const bias = lat && lon ? `&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}` : "";
    const search = (text) => getJson(`${PHOTON}/api/?q=${encodeURIComponent(text)}&limit=1${bias}`, 8000);
    let data = await search(q("q"));
    if (!(data.features || []).length && (q("q").toLowerCase().includes("ktm") || q("q").includes(" "))) {
      data = await search(q("q").toLowerCase().replace("ktm", "kathmandu").trim());
    }
    return data;
  }

  if (u.pathname === "/api/reverse") {
    return getJson(`${PHOTON}/reverse?lat=${encodeURIComponent(q("lat", "0"))}&lon=${encodeURIComponent(q("lon", "0"))}`, 8000);
  }

  throw new Error("Unknown API route");
}

async function apiFetch(path, options = {}) {
  // Same-origin server only exists on http(s) pages
  if (window.location.protocol !== "file:") {
    try {
      const res = await fetch(path, options);
      const type = res.headers.get("content-type") || "";
      if (res.ok && type.includes("json")) return res;
    } catch (e) { /* no server here - fall through to direct calls */ }
  }
  const data = await directApi(path);
  return new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
}
