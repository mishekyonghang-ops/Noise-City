/* =========================================================
   map.js - Interactive 2D Noise Map (map.html)
   ========================================================= */

let reports = [];
let map = null;
let noiseZonesLayer = null;
let markersLayer = null;
let heatLayer = null;
let selectedPin = null;
let showNoiseOverlay = true;
let showPins = false;
let showRoads = true;
let roadsLayer = null;
let roadRenderer = null;
let roadData = null; // { level, box, ways } = roads already downloaded
let roadRequest = 0;
let globalLoaded = false;
const markerById = {};

// Rough roadside level (dB) and how far the noise spreads (meters) for each OpenStreetMap road type.
// These are estimates from the road type only - not measurements.
const ROAD_NOISE = {
  motorway: { db: 80, spread: 160 },
  trunk: { db: 78, spread: 140 },
  primary: { db: 75, spread: 110 },
  secondary: { db: 70, spread: 80 },
  tertiary: { db: 65, spread: 55 },
  unclassified: { db: 60, spread: 40 },
  residential: { db: 55, spread: 28 },
  living_street: { db: 52, spread: 20 }
};
const ROAD_MIN_ZOOM = 13;
const MAX_ROADS_DRAWN = 5000;

// Each road is drawn 3 times (wide faint glow, middle, thin core) so overlapping roads build up like a heat map
const ROAD_PASSES = [
  { share: 1, minPx: 8, opacity: 0.1 },
  { share: 0.5, minPx: 5, opacity: 0.18 },
  { share: 0.2, minPx: 2, opacity: 0.55 }
];


// Page Elements
const mapEl = $("map");
const form = $("noise-form");
const placeSearchInput = $("place-search");
const searchBtn = $("search-btn");
const searchStatus = $("search-status");
const locationInput = $("location-name");
const latInput = $("latitude");
const lngInput = $("longitude");
const decibelsInput = $("decibels");
const dbBadge = $("db-badge");
const sourceInput = $("source-type");
const notesInput = $("description");
const gpsBtn = $("gps-btn");
const micBtn = $("mic-btn");
const micStatus = $("mic-status");
const clearBtn = $("clear-data-btn");
const resetBtn = $("reset-data-btn");
const filterLevel = $("filter-level");
const filterSource = $("filter-source");
const reportsList = $("reports-list");
const mapFallback = $("map-fallback");
const dataSourceNote = $("data-source-note");

// Floating Toolbars, Drawers, Modal & Bottom Info Card
const floatingSearchBox = $("floating-search-box");
const reportDrawer = $("report-drawer");
const listDrawer = $("list-drawer");
const aboutModal = $("about-modal");
const toggleHeatBtn = $("toggle-heat-btn");
const togglePinsBtn = $("toggle-pins-btn");

const cardCoords = $("card-coords");
const cardPlace = $("card-place");
const cardDate = $("card-date");
const cardAvgPill = $("card-avg-pill");
const cardLaeqPill = $("card-laeq-pill");
const cardSamplesPill = $("card-samples-pill");

// ---------- 1. Start Map ----------
setupMap();
updateDbBadge(Number(decibelsInput.value));
startPage();

async function startPage() {
  updateRoadNoise();
  const mode = getSavedFeedMode();
  const cached = loadSessionLiveCache(mode);
  const userReports = loadUserReports();

  if (cached && cached.length > 0) {
    reports = [...userReports, ...cached];
    renderAll();
  } else {
    reports = [...userReports];
    await loadLiveNoise(true);
  }

  // If opened from a Dashboard hotspot link, jump directly to that spot
  const query = new URLSearchParams(window.location.search);
  const qLat = parseFloat(query.get("lat"));
  const qLng = parseFloat(query.get("lng"));

  if (!Number.isNaN(qLat) && !Number.isNaN(qLng) && map) {
    map.setView([qLat, qLng], 15);
    selectMapPoint(qLat, qLng, false);
    if (query.get("db") !== null) {
      updateInfoCard({
        lat: qLat,
        lng: qLng,
        place: query.get("location") || "Selected spot",
        date: `Measurement date ${query.get("ts") || ""}`,
        db: Number(query.get("db")),
        laeq: Number(query.get("laeq") || query.get("db")),
        samples: Number(query.get("samples") || 1)
      });
    }
  } else if (map && mode === "global" && reports.length > 0) {
    map.setView([reports[0].lat, reports[0].lng], 4);
  }

  setInterval(() => loadLiveNoise(true), 120000);
}

// ---------- 2. Leaflet Setup & Tile Layers ----------
function setupMap() {
  if (typeof L === "undefined") {
    mapFallback.classList.remove("hidden");
    return;
  }

  map = L.map("map", {
    fadeAnimation: false,
    minZoom: 2,
    maxBounds: [[-85, -180], [85, 180]],
    maxBoundsViscosity: 1.0
  }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);

  const makeTiles = (url, nativeZoom, credit) =>
    L.tileLayer(url, { maxNativeZoom: nativeZoom, maxZoom: 18, noWrap: true, attribution: credit });
  const esri = (name) =>
    `https://server.arcgisonline.com/ArcGIS/rest/services/${name}/MapServer/tile/{z}/{y}/{x}`;

  const darkNoiseMap = makeTiles("https://tile.openstreetmap.de/{z}/{x}/{y}.png", 18, "&copy; OpenStreetMap");
  const darkSatellite = makeTiles(esri("World_Imagery"), 18, "Tiles &copy; Esri");
  const streetMap = makeTiles(esri("World_Street_Map"), 18, "Tiles &copy; Esri");
  const satelliteMap = makeTiles(esri("World_Imagery"), 18, "Tiles &copy; Esri");

  // Default layer: Dark Monochrome Street Map
  darkNoiseMap.addTo(map);
  mapEl.classList.add("tile-dark-mono");

  L.control.layers({
    "Dark Noise Map": darkNoiseMap,
    "Dark Satellite": darkSatellite,
    "Street Map": streetMap,
    "Satellite": satelliteMap
  }).addTo(map);

  map.on("baselayerchange", (e) => {
    mapEl.classList.remove("tile-dark-mono", "tile-dark-sat");
    if (e.name === "Dark Noise Map") mapEl.classList.add("tile-dark-mono");
    if (e.name === "Dark Satellite") mapEl.classList.add("tile-dark-sat");
  });

  L.control.scale({ position: "bottomleft" }).addTo(map);
  // Road-noise glow goes in its own pane, underneath the measured noise zones
  map.createPane("roadNoise");
  map.getPane("roadNoise").style.zIndex = 350;
  roadRenderer = L.canvas({ pane: "roadNoise" });
  roadsLayer = L.layerGroup().addTo(map);
  noiseZonesLayer = L.layerGroup().addTo(map);
  markersLayer = L.layerGroup().addTo(map);

  // Click anywhere on map to inspect or report noise
  map.on("click", (e) => selectMapPoint(e.latlng.lat, e.latlng.lng, true));

  // Load regional data on pan/zoom (zoom >= 3), or worldwide summary when zoomed far out
  let timer = null;
  map.on("moveend", () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      updateRoadNoise();
      if (map.getZoom() < 3) {
        if (!globalLoaded) {
          globalLoaded = true;
          mergeReports((await loadLive("global")) || []);
        }
        return;
      }

      const b = map.getBounds();
      const bbox = `${b.getWest().toFixed(4)},${b.getSouth().toFixed(4)},${b.getEast().toFixed(4)},${b.getNorth().toFixed(4)},EPSG:4326`;
      mergeReports((await loadLive("bbox", bbox)) || []);

      // Update bottom card if current screen has no measurements
      const inView = reports.filter((r) => b.contains([r.lat, r.lng]));
      if (inView.length === 0) {
        const c = map.getCenter();
        updateInfoCard({
          lat: c.lat,
          lng: c.lng,
          place: "No Noise-Planet uploads here yet",
          date: "Zoom out to see nearby mapped cities or click + Report",
          db: null
        });
      }
    }, 600);
  });
}

// ---------- 2B. Estimated Road Noise (yellow-to-red heat map) ----------
function roadColor(db) {
  if (db >= 78) return "#dc2626";
  if (db >= 72) return "#ef4444";
  if (db >= 66) return "#f97316";
  if (db >= 60) return "#fbbf24";
  return "#fde047";
}

function setRoadStatus(text) {
  $("road-status").textContent = text;
}

function clearRoads() {
  if (roadsLayer) roadsLayer.clearLayers();
}

async function updateRoadNoise() {
  if (!map || !showRoads) return;
  const zoom = map.getZoom();
  if (zoom < ROAD_MIN_ZOOM) {
    clearRoads();
    setRoadStatus("Zoom in to see estimated road noise");
    return;
  }

  // Zoomed out = only big roads, zoomed in = every street
  const level = zoom >= 16 ? "all" : zoom >= 14 ? "medium" : "major";
  const b = map.getBounds();
  const covered =
    roadData && roadData.level === level &&
    b.getSouth() >= roadData.box[0] && b.getWest() >= roadData.box[1] &&
    b.getNorth() <= roadData.box[2] && b.getEast() <= roadData.box[3];

  if (!covered) {
    const p = b.pad(0.25);
    const box = [p.getSouth(), p.getWest(), p.getNorth(), p.getEast()];
    const id = ++roadRequest;
    setRoadStatus("Loading road noise estimate...");
    try {
      const res = await apiFetch(`/api/roads?bbox=${box.map((v) => v.toFixed(4)).join(",")}&level=${level}`);
      if (!res.ok) throw new Error("roads failed");
      const data = await res.json();
      if (id !== roadRequest) return; // a newer request replaced this one
      roadData = { level, box, ways: data.ways || [] };
    } catch (e) {
      if (id === roadRequest) setRoadStatus("Road noise unavailable (needs server.py + internet). Try again.");
      return;
    }
  }
  drawRoads();
}

function drawRoads() {
  clearRoads();
  if (!showRoads || !roadData) return;

  // meters per screen pixel, so the glow keeps its real-world width when zooming
  const zoom = map.getZoom();
  const metersPerPixel = (156543.03 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / 2 ** zoom;

  const ways = roadData.ways
    .map(([type, points]) => ({ points, ...(ROAD_NOISE[type.replace("_link", "")] || ROAD_NOISE.residential) }))
    .sort((a, b) => b.db - a.db)
    .slice(0, MAX_ROADS_DRAWN)
    .reverse(); // loudest roads are drawn last, on top

  ROAD_PASSES.forEach((pass) => {
    ways.forEach((w) => {
      L.polyline(w.points, {
        renderer: roadRenderer,
        pane: "roadNoise",
        color: roadColor(w.db),
        weight: Math.min(80, Math.max(pass.minPx, (2 * w.spread * pass.share) / metersPerPixel)),
        opacity: pass.opacity,
        lineCap: "round",
        lineJoin: "round",
        interactive: false
      }).addTo(roadsLayer);
    });
  });
  setRoadStatus(`Road noise estimate · ${ways.length} roads`);
}

// ---------- 3. Live Data Loading ----------
// Red banner at the top of the map (it was only used for "tiles failed" before)
function showMapNotice(text) {
  mapFallback.querySelector("p").textContent = text;
  mapFallback.classList.remove("hidden");
}

// Load live Noise-Planet data. Returns a list, or null if loading failed
// (and tells the user why instead of failing silently).
async function loadLive(mode, bbox = "") {
  try {
    const points = await fetchLiveFeed(mode, bbox);
    mapFallback.classList.add("hidden");
    return points;
  } catch (e) {
    showMapNotice("Live noise data could not load. Check your internet connection and try again. The map itself still works.");
    return null;
  }
}

function mergeReports(newItems) {
  const seen = new Set(reports.map((r) => String(r.id)));
  const fresh = newItems.filter((item) => !seen.has(String(item.id)));
  reports.push(...fresh);
  if (fresh.length > 0) renderAll();
}

async function loadLiveNoise(keepUserReports) {
  dataSourceNote.textContent = "Loading live Noise-Planet data...";
  const loaded = await loadLive(getSavedFeedMode());
  const ok = loaded !== null;
  const live = loaded || [];

  const userOnly = keepUserReports ? reports.filter((r) => !isLiveReport(r)) : [];
  reports = [...userOnly, ...live];
  renderAll();

  dataSourceNote.innerHTML = ok
    ? `Showing <strong>${live.length}</strong> live <a href="https://noise-planet.org/" target="_blank" rel="noopener">Noise-Planet</a> readings + your reports.`
    : "Live feed unavailable. Showing local reports only.";
}

// ---------- 4. Selecting Spots & Bottom Card ----------
function findNearest(lat, lng, maxMeters = 1600) {
  if (!map) return null;
  let closest = null;
  let minMeters = maxMeters;

  reports.forEach((r) => {
    const dist = map.distance([lat, lng], [r.lat, r.lng]);
    if (dist <= minMeters) {
      minMeters = dist;
      closest = { report: r, meters: dist };
    }
  });
  return closest;
}

async function selectMapPoint(lat, lng, lookupAddress) {
  latInput.value = lat.toFixed(5);
  lngInput.value = lng.toFixed(5);

  if (selectedPin) selectedPin.setLatLng([lat, lng]);
  else selectedPin = L.marker([lat, lng]).addTo(map);

  showNearestInCard(lat, lng, "Checking live Noise-Planet data nearby...");
  if (lookupAddress) reverseGeocode(lat, lng);

  // Query Noise-Planet around clicked coordinates
  const d = 0.015;
  const bbox = `${(lng - d).toFixed(4)},${(lat - d).toFixed(4)},${(lng + d).toFixed(4)},${(lat + d).toFixed(4)},EPSG:4326`;
  mergeReports((await loadLive("bbox", bbox)) || []);

  showNearestInCard(lat, lng, "0 Noise-Planet community uploads in this area yet — click + Report to add one");
}

function showNearestInCard(lat, lng, fallbackDate) {
  const nearest = findNearest(lat, lng);
  if (nearest) {
    const r = nearest.report;
    const away = nearest.meters > 120 ? ` (~${Math.round(nearest.meters)} m away)` : "";
    updateInfoCard({
      lat,
      lng,
      place: locationInput.value.trim() || r.location,
      date: `Measurement date ${r.timestamp}${away}`,
      db: r.db,
      laeq: r.laeq,
      samples: r.confirmations
    });
  } else {
    updateInfoCard({
      lat,
      lng,
      place: locationInput.value.trim() || "Selected spot",
      date: fallbackDate,
      db: null
    });
  }
}

// Show one report (live or user) in the bottom card
function showReportInCard(r, date = `Measurement date ${r.timestamp}`) {
  updateInfoCard({
    lat: r.lat,
    lng: r.lng,
    place: r.location,
    date,
    db: r.db,
    laeq: r.laeq,
    samples: r.confirmations
  });
}

function updateInfoCard({ lat, lng, place, date, db, laeq, samples }) {
  cardCoords.textContent = `${Number(lat).toFixed(4)}, ${Number(lng).toFixed(4)}`;
  cardPlace.textContent = place ? `· ${place}` : "";
  cardDate.textContent = date;

  if (db == null) {
    cardAvgPill.textContent = "LA50: -- dB";
    cardLaeqPill.textContent = "LAeq: -- dB";
    cardSamplesPill.textContent = "Samples: --";
    cardAvgPill.className = "db-pill db-pill-muted";
    cardLaeqPill.className = "db-pill db-pill-muted";
    cardSamplesPill.className = "db-pill db-pill-muted";
    return;
  }

  const la50 = Number(db).toFixed(1);
  const laeqVal = Number(laeq != null ? laeq : db).toFixed(1);
  cardAvgPill.textContent = `LA50: ${la50} dB`;
  cardLaeqPill.textContent = `LAeq: ${laeqVal} dB`;
  cardSamplesPill.textContent = `Samples: ${samples || 1}`;
  cardAvgPill.className = `db-pill db-pill-${getNoiseMeta(db).key}`;
  cardLaeqPill.className = `db-pill db-pill-${getNoiseMeta(laeq != null ? laeq : db).key}`;
  cardSamplesPill.className = "db-pill db-pill-muted";
}

// ---------- 5. Render Red Noise Overlay, Pins & List ----------
function getFilteredReports() {
  return reports.filter((r) => {
    const levelOk = filterLevel.value === "all" || getNoiseMeta(r.db).key === filterLevel.value;
    const sourceOk = filterSource.value === "all" || r.source === filterSource.value;
    return levelOk && sourceOk;
  });
}

function renderAll() {
  const visible = getFilteredReports();
  renderHeaderStats(visible);
  renderMapLayers(visible);
  renderList(visible);
}

function getRedStyle(db) {
  if (db >= 75) return { color: "#dc2626", fillColor: "#dc2626", fillOpacity: 0.72, weight: 1.5 };
  if (db >= 60) return { color: "#ef4444", fillColor: "#ef4444", fillOpacity: 0.54, weight: 1.2 };
  return { color: "#f87171", fillColor: "#f87171", fillOpacity: 0.36, weight: 1 };
}

function renderMapLayers(list) {
  if (!map) return;
  noiseZonesLayer.clearLayers();
  markersLayer.clearLayers();
  if (heatLayer) {
    map.removeLayer(heatLayer);
    heatLayer = null;
  }

  // Red heatmap + hexagonal noise polygons
  Object.keys(markerById).forEach((k) => delete markerById[k]);
  if (showNoiseOverlay && list.length > 0) {
    if (typeof L.heatLayer === "function") {
      const heatPoints = list.map((r) => {
        const val = r.laeq != null ? r.laeq : r.db;
        return [r.lat, r.lng, Math.min(1, Math.max(0.28, (val - 38) / 52))];
      });
      heatLayer = L.heatLayer(heatPoints, {
        radius: 28,
        blur: 18,
        maxZoom: 17,
        minOpacity: 0.35,
        gradient: {
          0.18: "rgba(252, 165, 165, 0.55)",
          0.42: "rgba(248, 113, 113, 0.75)",
          0.70: "rgba(239, 68, 68, 0.90)",
          1.0: "#b91c1c"
        }
      }).addTo(map);
    }

    list.forEach((r) => {
      const style = getRedStyle(r.laeq != null ? r.laeq : r.db);
      const shape = Array.isArray(r.polygon) && r.polygon.length >= 3
        ? L.polygon(r.polygon, style)
        : L.circle([r.lat, r.lng], { radius: 95, ...style });

      shape.on("click", (e) => {
        L.DomEvent.stopPropagation(e);
        selectMapPoint(r.lat, r.lng, false);
        showReportInCard(r);
      });
      shape.addTo(noiseZonesLayer);
    });
  }

  // Optional clickable pin markers
  if (showPins) {
    list.forEach((r) => {
      const meta = getNoiseMeta(r.db);
      const pin = L.circleMarker([r.lat, r.lng], {
        radius: 6.5,
        color: "#ffffff",
        weight: 2,
        fillColor: "#dc2626",
        fillOpacity: 0.95
      });
      pin.bindPopup(`
        <div>
          <strong>${escapeHtml(r.location)}</strong><br/>
          <span class="badge ${meta.badgeClass}" style="margin:4px 0;">${r.db} dB · ${meta.label}</span><br/>
          <small>Source: ${escapeHtml(r.source)} · ${escapeHtml(r.timestamp)}</small>
          <div class="popup-actions">
            <button class="popup-btn" onclick="confirmReport('${escapeHtml(r.id)}')">👍 Confirm (${r.confirmations})</button>
            <button class="popup-btn popup-btn-danger" onclick="deleteReport('${escapeHtml(r.id)}')">Delete</button>
          </div>
        </div>
      `);
      pin.addTo(markersLayer);
      markerById[r.id] = pin;
    });
  }

  if (list.length > 0 && cardDate.textContent.includes("Select a zone")) {
    showReportInCard(list[0]);
  }
}

function renderList(list) {
  reportsList.innerHTML = "";
  if (list.length === 0) {
    reportsList.innerHTML = `<li class="hint">No reports match your filter.</li>`;
    return;
  }

  const sorted = [...list].sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  sorted.forEach((r) => {
    const meta = getNoiseMeta(r.db);
    const li = document.createElement("li");
    li.className = "report-item";
    li.style.borderLeftColor = "#dc2626";
    li.innerHTML = `
      <div class="report-top">
        <span class="report-title">${escapeHtml(r.location)}</span>
        <span class="badge ${meta.badgeClass}">${r.db} dB</span>
      </div>
      ${r.notes ? `<p class="report-notes">${escapeHtml(r.notes)}</p>` : ""}
      <div class="report-meta">
        <span>${escapeHtml(r.source)} · 👍 ${r.confirmations}</span>
        <span>${escapeHtml(r.timestamp)}</span>
      </div>
    `;
    li.addEventListener("click", () => {
      map.setView([r.lat, r.lng], 15);
      selectMapPoint(r.lat, r.lng, false);
      showReportInCard(r);
      if (markerById[r.id]) markerById[r.id].openPopup();
    });
    reportsList.appendChild(li);
  });
}

// ---------- 6. Search, GPS, Mic & Form Events ----------
function updateDbBadge(db) {
  const meta = getNoiseMeta(db);
  dbBadge.textContent = `${db} dB · ${meta.label}`;
  dbBadge.className = `badge ${meta.badgeClass}`;
}

// Build a short place name from a Photon search result
function placeLabel(p) {
  return [p.name, p.street, p.city || p.district].filter(Boolean).slice(0, 2).join(", ");
}

async function searchPlace() {
  const q = placeSearchInput.value.trim();
  if (!q) return (searchStatus.textContent = "Enter a place name.");
  searchStatus.textContent = "Searching...";

  try {
    const c = map.getCenter();
    const res = await apiFetch(`/api/geocode?q=${encodeURIComponent(q)}&lat=${c.lat.toFixed(4)}&lon=${c.lng.toFixed(4)}`);
    const data = await res.json();
    if (!data.features || !data.features.length) {
      searchStatus.textContent = "Place not found.";
      return;
    }
    const [lng, lat] = data.features[0].geometry.coordinates;
    const p = data.features[0].properties;
    const label = placeLabel(p) || q;

    locationInput.value = label;
    map.setView([lat, lng], 15);
    selectMapPoint(lat, lng, false);
    searchStatus.textContent = `Found: ${label}`;
  } catch (e) {
    searchStatus.textContent = "Search unavailable right now.";
  }
}

async function reverseGeocode(lat, lng) {
  try {
    const res = await apiFetch(`/api/reverse?lat=${lat.toFixed(5)}&lon=${lng.toFixed(5)}`);
    const data = await res.json();
    if (data.features && data.features.length) {
      const p = data.features[0].properties;
      const label = placeLabel(p);
      if (label) {
        locationInput.value = label;
        cardPlace.textContent = `· ${label}`;
      }
    }
  } catch (e) {}
}

function locateUser() {
  if (!navigator.geolocation) {
    cardDate.textContent = "GPS not supported in this browser — click the map instead.";
    return;
  }
  gpsBtn.textContent = "Locating...";
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      map.setView([pos.coords.latitude, pos.coords.longitude], 15);
      selectMapPoint(pos.coords.latitude, pos.coords.longitude, true);
      gpsBtn.textContent = "📍 Use My Current Location";
    },
    () => {
      cardDate.textContent = "Location access unavailable here — click anywhere on the map instead.";
      gpsBtn.textContent = "📍 Location unavailable (click map)";
      setTimeout(() => { gpsBtn.textContent = "📍 Use My Current Location"; }, 3000);
    }
  );
}

window.confirmReport = function (id) {
  const item = reports.find((r) => String(r.id) === String(id));
  if (!item) return;
  item.confirmations += 1;
  saveUserReports(reports);
  renderAll();
};

window.deleteReport = function (id) {
  reports = reports.filter((r) => String(r.id) !== String(id));
  saveUserReports(reports);
  renderAll();
};

decibelsInput.addEventListener("input", (e) => updateDbBadge(Number(e.target.value)));
filterLevel.addEventListener("change", renderAll);
filterSource.addEventListener("change", renderAll);
searchBtn.addEventListener("click", searchPlace);
placeSearchInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); searchPlace(); } });
gpsBtn.addEventListener("click", locateUser);
$("map-locate-btn").addEventListener("click", locateUser);

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const c = map ? map.getCenter() : { lat: DEFAULT_CENTER[0], lng: DEFAULT_CENTER[1] };
  const lat = Number.isNaN(parseFloat(latInput.value)) ? c.lat : parseFloat(latInput.value);
  const lng = Number.isNaN(parseFloat(lngInput.value)) ? c.lng : parseFloat(lngInput.value);
  const db = parseInt(decibelsInput.value, 10);

  const newReport = {
    id: Date.now(),
    location: locationInput.value.trim() || `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
    lat,
    lng,
    db,
    laeq: db,
    source: sourceInput.value,
    notes: notesInput.value.trim(),
    confirmations: 1,
    timestamp: new Date().toISOString().slice(0, 16).replace("T", " ")
  };
  reports.push(newReport);
  saveUserReports(reports);
  renderAll();
  showReportInCard(newReport, `Submitted ${newReport.timestamp}`);

  reportDrawer.classList.add("hidden");
  form.reset();
  decibelsInput.value = 65;
  updateDbBadge(65);
});

micBtn.addEventListener("click", async () => {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return (micStatus.textContent = "Microphone not supported.");
  }
  try {
    micBtn.disabled = true;
    micStatus.textContent = "Listening for 3 seconds...";
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const analyser = ctx.createAnalyser();
    ctx.createMediaStreamSource(stream).connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    const samples = [];

    const tick = setInterval(() => {
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += ((data[i] - 128) / 128) ** 2;
      const rms = Math.sqrt(sum / data.length);
      samples.push(Math.min(105, Math.max(35, Math.round(20 * Math.log10(rms + 0.0001) + 95))));
    }, 150);

    setTimeout(() => {
      clearInterval(tick);
      stream.getTracks().forEach((t) => t.stop());
      ctx.close();
      const avg = Math.round(samples.reduce((a, b) => a + b, 0) / samples.length);
      decibelsInput.value = avg;
      updateDbBadge(avg);
      micStatus.textContent = `Estimated ~${avg} dB (uncalibrated mic).`;
      micBtn.disabled = false;
    }, 3000);
  } catch (e) {
    micStatus.textContent = "Microphone permission denied.";
    micBtn.disabled = false;
  }
});

// Toolbar & Drawer Buttons
function ensureReportCoords() {
  if ((!latInput.value || !lngInput.value) && map) {
    const c = map.getCenter();
    selectMapPoint(c.lat, c.lng, false);
  }
}

$("toggle-search-btn").addEventListener("click", () => {
  floatingSearchBox.classList.toggle("hidden");
  if (!floatingSearchBox.classList.contains("hidden")) placeSearchInput.focus();
});
$("close-search-btn").addEventListener("click", () => floatingSearchBox.classList.add("hidden"));
$("toggle-report-btn").addEventListener("click", () => {
  listDrawer.classList.add("hidden");
  reportDrawer.classList.toggle("hidden");
  if (!reportDrawer.classList.contains("hidden")) ensureReportCoords();
});
$("close-report-btn").addEventListener("click", () => reportDrawer.classList.add("hidden"));
$("card-report-btn").addEventListener("click", () => {
  listDrawer.classList.add("hidden");
  reportDrawer.classList.remove("hidden");
  ensureReportCoords();
});
$("toggle-list-btn").addEventListener("click", () => {
  reportDrawer.classList.add("hidden");
  listDrawer.classList.toggle("hidden");
});
$("close-list-btn").addEventListener("click", () => listDrawer.classList.add("hidden"));
$("open-about-btn").addEventListener("click", () => aboutModal.classList.remove("hidden"));
$("close-about-btn").addEventListener("click", () => aboutModal.classList.add("hidden"));
aboutModal.addEventListener("click", (e) => { if (e.target === aboutModal) aboutModal.classList.add("hidden"); });

$("toggle-roads-btn").addEventListener("click", (e) => {
  showRoads = !showRoads;
  e.currentTarget.classList.toggle("active", showRoads);
  if (showRoads) {
    updateRoadNoise();
  } else {
    clearRoads();
    setRoadStatus("");
  }
});
toggleHeatBtn.addEventListener("click", () => {
  showNoiseOverlay = !showNoiseOverlay;
  toggleHeatBtn.classList.toggle("active", showNoiseOverlay);
  renderMapLayers(getFilteredReports());
});
togglePinsBtn.addEventListener("click", () => {
  showPins = !showPins;
  togglePinsBtn.classList.toggle("active", showPins);
  renderMapLayers(getFilteredReports());
});
clearBtn.addEventListener("click", () => {
  reports = [];
  globalLoaded = false;
  saveUserReports(reports);
  renderAll();
  dataSourceNote.textContent = "Map cleared.";
});
resetBtn.addEventListener("click", () => {
  filterLevel.value = "all";
  filterSource.value = "all";
  globalLoaded = false;
  loadLiveNoise(true);
});
