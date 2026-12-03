/* =========================================================
   dashboard.js - Noise Analytics Dashboard (index.html)
   ========================================================= */

let reports = [];
const placeNameCache = {};

const liveFeedMode = $("live-feed-mode");
const refreshLiveBtn = $("refresh-live-btn");
const printReportBtn = $("print-report-btn");
const liveStatusPill = $("live-status-pill");
const dashInsight = $("dash-insight");

const comparePlaceA = $("compare-place-a");
const comparePlaceB = $("compare-place-b");
const compareBtn = $("compare-btn");
const compareResult = $("compare-result");

const dashTotal = $("dash-total");
const dashTotalSub = $("dash-total-sub");
const dashAvg = $("dash-avg");
const dashAvgSub = $("dash-avg-sub");
const dashMax = $("dash-max");
const dashMaxSub = $("dash-max-sub");
const dashQuiet = $("dash-quiet");
const dashQuietSub = $("dash-quiet-sub");

const chartLevels = $("chart-levels");
const chartWho = $("chart-who");
const topLoudestList = $("top-loudest");
const topQuietestList = $("top-quietest");
const dashTableBody = $("dash-table-body");
const dashSearch = $("dash-search");
const dashFilter = $("dash-filter");

// ---------- 1. Start Dashboard ----------
startDashboard();

async function startDashboard() {
  const mode = getSavedFeedMode();
  liveFeedMode.value = mode;

  const cached = loadSessionLiveCache(mode);
  if (cached && cached.length > 0) {
    reports = [...loadUserReports(), ...cached];
    renderHeaderStats(reports);
    renderDashboard(reports);
  }

  await refreshLiveData(false);
  setInterval(() => refreshLiveData(false), 120000);
}

// ---------- 2. Load Live Feed ----------
async function refreshLiveData(forceFresh = false) {
  const mode = liveFeedMode.value;
  setSavedFeedMode(mode);

  liveStatusPill.classList.remove("is-live");
  liveStatusPill.textContent = "⏳ Loading live data...";
  refreshLiveBtn.disabled = true;

  let livePoints = [];
  let isLive = false;
  try {
    livePoints = await fetchLiveFeed(mode, "", forceFresh);
    isLive = true;
  } catch (e) {}

  reports = [...loadUserReports(), ...livePoints];
  renderHeaderStats(reports);
  renderDashboard(reports);

  const now = new Date().toTimeString().slice(0, 8);
  liveStatusPill.classList.toggle("is-live", isLive);
  liveStatusPill.textContent = isLive ? `🟢 LIVE · Synced ${now}` : `🔴 Offline · ${now}`;
  refreshLiveBtn.disabled = false;
}

// ---------- 2B. Compare Two Places ----------
async function fetchPlaceStats(placeQuery) {
  const geoRes = await apiFetch(`/api/geocode?q=${encodeURIComponent(placeQuery)}`);
  const geoData = await geoRes.json();
  if (!geoData.features || !geoData.features.length) {
    return { query: placeQuery, found: false };
  }

  const [lng, lat] = geoData.features[0].geometry.coordinates;
  const props = geoData.features[0].properties || {};
  const label = [props.name, props.country].filter(Boolean).slice(0, 2).join(", ") || placeQuery;

  const d = 0.12;
  const bbox = `${(lng - d).toFixed(4)},${(lat - d).toFixed(4)},${(lng + d).toFixed(4)},${(lat + d).toFixed(4)},EPSG:4326`;
  const points = await fetchLiveFeed("bbox", bbox, false);

  if (!points.length) {
    return { query: placeQuery, found: true, label, lat, lng, count: 0 };
  }

  const dbs = points.map((p) => p.db);
  const avg = Number((dbs.reduce((sum, v) => sum + v, 0) / points.length).toFixed(1));
  const max = Number(Math.max(...dbs).toFixed(1));
  const min = Number(Math.min(...dbs).toFixed(1));
  const highRiskPct = percent(points.filter((p) => p.db >= 70).length, points.length);

  return { query: placeQuery, found: true, label, lat, lng, count: points.length, avg, max, min, highRiskPct };
}

function renderCompareBox(place, isQuieter) {
  if (!place.found) {
    return `
      <div class="compare-box">
        <h4>${escapeHtml(place.query)}</h4>
        <p class="hint" style="margin: 0.4rem 0 0;">Place not found. Try a clearer city or area name.</p>
      </div>
    `;
  }

  const mapUrl = `map.html?lat=${place.lat.toFixed(5)}&lng=${place.lng.toFixed(5)}&location=${encodeURIComponent(place.label)}`;

  if (place.count === 0) {
    return `
      <div class="compare-box">
        <div class="compare-box-top">
          <h4>${escapeHtml(place.label)}</h4>
          <span class="badge badge-moderate">0 readings</span>
        </div>
        <p class="hint" style="margin-bottom: 0.6rem;">No Noise-Planet readings recorded in this area yet.</p>
        <a href="${mapUrl}" class="btn-link">View area on map →</a>
      </div>
    `;
  }

  const meta = getNoiseMeta(place.avg);
  return `
    <div class="compare-box ${isQuieter ? "is-quieter" : ""}">
      <div class="compare-box-top">
        <h4>${escapeHtml(place.label)}</h4>
        <span class="badge ${meta.badgeClass}">${isQuieter ? "🌿 Quieter · " : ""}${place.avg} dB avg</span>
      </div>
      <div class="compare-metrics">
        <div><span>Real Readings</span><strong>${place.count}</strong></div>
        <div><span>High Risk (70+ dB)</span><strong>${place.highRiskPct}%</strong></div>
        <div><span>Loudest Spot</span><strong>${place.max} dB</strong></div>
        <div><span>Quietest Spot</span><strong>${place.min} dB</strong></div>
      </div>
      <a href="${mapUrl}" class="btn-link">Open ${escapeHtml(place.label)} on map →</a>
    </div>
  `;
}

async function comparePlaces() {
  const nameA = comparePlaceA.value.trim();
  const nameB = comparePlaceB.value.trim();
  if (!nameA || !nameB) {
    compareResult.innerHTML = `<div class="compare-summary">Please enter both Place A and Place B to compare.</div>`;
    return;
  }

  compareBtn.disabled = true;
  compareResult.innerHTML = `<div class="compare-summary">⏳ Fetching live Noise-Planet data for ${escapeHtml(nameA)} and ${escapeHtml(nameB)}...</div>`;

  try {
    const [a, b] = await Promise.all([fetchPlaceStats(nameA), fetchPlaceStats(nameB)]);

    let summary = "Comparison complete using real Noise-Planet readings.";
    let quieterSide = "";
    if (a.count > 0 && b.count > 0) {
      const diff = Math.abs(a.avg - b.avg).toFixed(1);
      if (a.avg < b.avg) {
        quieterSide = "a";
        summary = `🌿 ${a.label} is quieter than ${b.label} by ${diff} dB (${a.avg} dB vs ${b.avg} dB average).`;
      } else if (b.avg < a.avg) {
        quieterSide = "b";
        summary = `🌿 ${b.label} is quieter than ${a.label} by ${diff} dB (${b.avg} dB vs ${a.avg} dB average).`;
      } else {
        summary = `Both ${a.label} and ${b.label} average ${a.avg} dB.`;
      }
    }

    compareResult.innerHTML = `
      <div class="compare-summary">${escapeHtml(summary)}</div>
      <div class="compare-grid">
        ${renderCompareBox(a, quieterSide === "a")}
        ${renderCompareBox(b, quieterSide === "b")}
      </div>
    `;
  } catch (e) {
    compareResult.innerHTML = `<div class="compare-summary">Could not compare right now. Please try again.</div>`;
  } finally {
    compareBtn.disabled = false;
  }
}

// ---------- 3. Real Place Name Lookup & Distinct Spots ----------
function pickDistinctSpots(sortedList, count = 5) {
  const chosen = [];
  for (const item of sortedList) {
    const tooClose = chosen.some(
      (c) => Math.abs(c.lat - item.lat) < 0.0025 && Math.abs(c.lng - item.lng) < 0.0025
    );
    if (!tooClose) chosen.push(item);
    if (chosen.length >= count) break;
  }
  return chosen;
}

async function getPlaceName(item) {
  if (!isLiveReport(item)) return item.location;
  const key = `${item.lat.toFixed(4)},${item.lng.toFixed(4)}`;
  if (placeNameCache[key]) return placeNameCache[key];

  try {
    const res = await apiFetch(`/api/reverse?lat=${item.lat.toFixed(5)}&lon=${item.lng.toFixed(5)}`);
    const data = await res.json();
    if (data.features && data.features.length) {
      const p = data.features[0].properties;
      const parts = [p.name, p.street, p.city || p.county || p.state].filter(Boolean);
      const clean = [...new Set(parts)].slice(0, 2).join(", ");
      if (clean) {
        placeNameCache[key] = clean;
        item.placeName = clean;
        return clean;
      }
    }
  } catch (e) {}
  return item.location;
}

// Resolve hotspot names cleanly one by one so Photon never throttles
async function resolveHotspotsSequentially(items, listEl) {
  const rows = listEl.querySelectorAll(".hotspot-name");
  for (let i = 0; i < items.length; i++) {
    const name = await getPlaceName(items[i]);
    if (rows[i] && name) rows[i].textContent = name;
  }
}

// ---------- 4. Render KPIs, Insight, Charts & Hotspots ----------
function percent(part, whole) {
  return Math.round((part / whole) * 100);
}

function renderDashboard(list) {
  const total = list.length;
  dashTotal.textContent = total;

  if (total === 0) {
    dashTotalSub.textContent = "No measurements";
    dashAvg.textContent = "-- dB";
    dashAvgSub.textContent = "WHO daytime limit: 55 dB";
    dashMax.textContent = "-- dB";
    dashMaxSub.textContent = "--";
    dashQuiet.textContent = "0";
    dashQuietSub.textContent = "0% of total";
    dashInsight.className = "insight-banner";
    dashInsight.textContent = "No readings loaded yet. Click Refresh or open the Interactive Map to report noise.";
    chartLevels.innerHTML = chartWho.innerHTML = `<p class="hint">No data to display.</p>`;
    topLoudestList.innerHTML = topQuietestList.innerHTML = `<li class="hint">No measurements yet.</li>`;
    dashTableBody.innerHTML = `<tr><td colspan="7" class="hint">No measurements available.</td></tr>`;
    return;
  }

  const ncCount = list.filter((r) => r.source === "NoiseCapture").length;
  dashTotalSub.textContent = `${ncCount} NoiseCapture · ${total - ncCount} Community`;

  const avg = list.reduce((sum, r) => sum + r.db, 0) / total;
  dashAvg.textContent = `${avg.toFixed(1)} dB`;
  dashAvgSub.textContent =
    avg > 70 ? "Above 70 dB high-risk level"
      : avg > 55 ? "Above WHO 55 dB daytime limit"
      : "Within WHO 55 dB daytime limit";

  const loudToQuiet = [...list].sort((a, b) => b.db - a.db);
  const loudest = loudToQuiet[0];
  dashMax.textContent = `${loudest.db} dB`;
  dashMaxSub.textContent = loudest.placeName || `${loudest.lat.toFixed(3)}, ${loudest.lng.toFixed(3)}`;
  getPlaceName(loudest).then((name) => {
    dashMaxSub.textContent = name;
  });

  const countBetween = (low, high) => list.filter((r) => r.db >= low && r.db < high).length;
  const quietCount = countBetween(-Infinity, 50);
  const highRiskCount = countBetween(70, Infinity);
  const highRiskPct = percent(highRiskCount, total);
  dashQuiet.textContent = quietCount;
  dashQuietSub.textContent = `${percent(quietCount, total)}% of measured zones`;

  // Automated Health & Action Insight Banner
  const scope = liveFeedMode.options[liveFeedMode.selectedIndex]?.text || "Selected region";
  if (avg >= 70) {
    dashInsight.className = "insight-banner insight-danger";
    dashInsight.innerHTML = `<strong>🚨 High Noise Alert (${escapeHtml(scope)}):</strong> Average level is <strong>${avg.toFixed(1)} dB</strong> (${highRiskPct}% of zones exceed 70 dB). Priority actions: traffic calming, honking enforcement, and roadside green buffers.`;
  } else if (avg > 55) {
    dashInsight.className = "insight-banner insight-warn";
    dashInsight.innerHTML = `<strong>⚠️ Elevated Urban Noise (${escapeHtml(scope)}):</strong> Average level is <strong>${avg.toFixed(1)} dB</strong> — <strong>${(avg - 55).toFixed(1)} dB above</strong> the WHO 55 dB daytime guideline (${highRiskPct}% high-risk zones).`;
  } else {
    dashInsight.className = "insight-banner insight-ok";
    dashInsight.innerHTML = `<strong>✅ Safe Acoustic Zone (${escapeHtml(scope)}):</strong> Average level is <strong>${avg.toFixed(1)} dB</strong>, within the WHO 55 dB daytime comfort limit.`;
  }

  // Chart 1: 4 Decibel Categories
  renderBars(chartLevels, total, [
    { label: "Quiet (< 50 dB)", count: quietCount, color: "#22c55e" },
    { label: "Moderate (50–69 dB)", count: countBetween(50, 70), color: "#eab308" },
    { label: "Loud (70–84 dB)", count: countBetween(70, 85), color: "#f97316" },
    { label: "Very Loud (85+ dB)", count: countBetween(85, Infinity), color: "#ef4444" }
  ]);

  // Chart 2: WHO Health Exposure Limits
  renderBars(chartWho, total, [
    { label: "Safe (< 55 dB WHO Limit)", count: countBetween(-Infinity, 55), color: "#16a34a" },
    { label: "Caution (55–69 dB)", count: countBetween(55, 70), color: "#f59e0b" },
    { label: "High Risk (70+ dB)", count: highRiskCount, color: "#dc2626" }
  ]);

  // Top 5 Distinct Loudest & Quietest Spots
  renderHotspotList(topLoudestList, pickDistinctSpots(loudToQuiet, 5));
  renderHotspotList(topQuietestList, pickDistinctSpots([...loudToQuiet].reverse(), 5));

  renderTable();
}

function renderBars(container, total, rows) {
  container.innerHTML = rows
    .map((row) => {
      const pct = percent(row.count, total);
      return `
        <div class="bar-row">
          <div class="bar-label-row">
            <span>${row.label}</span>
            <span>${row.count} (${pct}%)</span>
          </div>
          <div class="bar-track">
            <div class="bar-fill" style="width: ${pct}%; background: ${row.color};"></div>
          </div>
        </div>
      `;
    })
    .join("");
}

function openOnMap(item) {
  const params = new URLSearchParams({
    lat: item.lat,
    lng: item.lng,
    location: item.placeName || item.location,
    db: item.db,
    laeq: item.laeq != null ? item.laeq : item.db,
    samples: item.confirmations,
    ts: item.timestamp
  });
  window.location.href = `map.html?${params.toString()}`;
}

function renderHotspotList(container, items) {
  container.innerHTML = "";
  items.forEach((item) => {
    const meta = getNoiseMeta(item.db);
    const li = document.createElement("li");
    li.className = "hotspot-item";
    const initialTitle = item.placeName || `${item.lat.toFixed(4)}, ${item.lng.toFixed(4)} (${item.location})`;

    li.innerHTML = `
      <div>
        <div class="hotspot-name">${escapeHtml(initialTitle)}</div>
        <div class="hotspot-meta">${item.lat.toFixed(4)}, ${item.lng.toFixed(4)} · ${item.confirmations} samples · ${escapeHtml(item.timestamp)}</div>
      </div>
      <span class="badge ${meta.badgeClass}">${item.db} dB</span>
    `;
    li.addEventListener("click", () => openOnMap(item));
    container.appendChild(li);
  });
  resolveHotspotsSequentially(items, container);
}

// ---------- 5. Searchable Measurements Table ----------
function renderTable() {
  const query = dashSearch.value.trim().toLowerCase();
  const level = dashFilter.value;

  const filtered = reports
    .filter((r) => {
      const text = `${r.placeName || ""} ${r.location} ${r.source}`.toLowerCase();
      const textOk = !query || text.includes(query);
      const levelOk = level === "all" || getNoiseMeta(r.db).key === level;
      return textOk && levelOk;
    })
    .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))
    .slice(0, 50);

  dashTableBody.innerHTML = "";
  if (filtered.length === 0) {
    dashTableBody.innerHTML = `<tr><td colspan="7" class="hint">No matching measurements.</td></tr>`;
    return;
  }

  filtered.forEach((r) => {
    const meta = getNoiseMeta(r.db);
    const tr = document.createElement("tr");
    tr.className = "clickable-row";
    tr.innerHTML = `
      <td>
        <strong>${escapeHtml(r.placeName || r.location)}</strong><br/>
        <small class="hint">${r.lat.toFixed(4)}, ${r.lng.toFixed(4)}</small>
      </td>
      <td><strong>${r.db} dB</strong></td>
      <td>${r.laeq != null ? r.laeq : r.db} dB</td>
      <td><span class="badge ${meta.badgeClass}">${meta.label}</span></td>
      <td>${escapeHtml(r.source)}</td>
      <td>${r.confirmations}</td>
      <td>${escapeHtml(r.timestamp)}</td>
    `;
    tr.addEventListener("click", () => openOnMap(r));
    dashTableBody.appendChild(tr);
  });
}

// ---------- Event Listeners ----------
liveFeedMode.addEventListener("change", () => refreshLiveData(false));
refreshLiveBtn.addEventListener("click", () => refreshLiveData(true));
printReportBtn.addEventListener("click", () => window.print());
compareBtn.addEventListener("click", comparePlaces);
[comparePlaceA, comparePlaceB].forEach((input) => {
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      comparePlaces();
    }
  });
});
dashSearch.addEventListener("input", renderTable);
dashFilter.addEventListener("change", renderTable);
