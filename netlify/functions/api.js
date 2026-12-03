// Netlify version of server.py: same four /api routes, run on Netlify's servers.
// Needs no setup: deploy the folder and /api/* works.
const https = require("https");

const NP_URL = "https://data.noise-planet.org/geoserver/ows";
const PHOTON = "https://photon.komoot.io";
const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
const KTM_BOX = "85.20,27.60,85.45,27.80,EPSG:4326";
const NEPAL_BOX = "80.00,26.30,88.20,30.50,EPSG:4326";
const MAJOR = "motorway|trunk|primary|secondary|motorway_link|trunk_link|primary_link|secondary_link";
const LEVELS = {
  major: MAJOR,
  medium: MAJOR + "|tertiary|tertiary_link|unclassified",
  all: MAJOR + "|tertiary|tertiary_link|unclassified|residential|living_street",
};
const UA = { "User-Agent": "NoiseMap-Project/1.0" };

// Noise-Planet has certificate problems, so (like server.py) skip the check for that one host only
function getInsecure(url, ms) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { rejectUnauthorized: false, timeout: ms }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => (res.statusCode < 400 ? resolve(body) : reject(new Error("HTTP " + res.statusCode))));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

async function getText(url, ms) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return res.text();
}

exports.handler = async (event) => {
  const route = event.path.replace(/^.*\/api\//, "").replace(/^\/+/, "");
  const q = (k, d = "") => String((event.queryStringParameters || {})[k] || d).trim();
  try {
    let body;
    if (route === "live-noise") {
      const mode = q("mode", "kathmandu"), bbox = q("bbox");
      const p = new URLSearchParams({
        service: "WFS", version: "1.1.0", request: "GetFeature",
        typeName: "noisecapture:noisecapture_area",
        maxFeatures: q("limit", "150"), outputFormat: "application/json",
      });
      if (mode === "kathmandu") p.set("bbox", bbox || KTM_BOX);
      else if (mode === "nepal") p.set("bbox", bbox || NEPAL_BOX);
      else if (mode === "bbox" && bbox) p.set("bbox", bbox);
      if (["kathmandu", "nepal", "global"].includes(mode)) p.set("sortBy", "last_measure D");
      body = await getInsecure(`${NP_URL}?${p}`, 12000);
    } else if (route === "roads") {
      const [s, w, n, e] = q("bbox").split(",").map(Number);
      if (n - s > 0.4 || e - w > 0.4) throw new Error("Area too large - zoom in");
      const query = `[out:json][timeout:25];way["highway"~"^(${LEVELS[q("level")] || MAJOR})$"](${s},${w},${n},${e});out geom;`;
      let last;
      for (const base of OVERPASS) {
        try {
          const data = JSON.parse(await getText(`${base}?data=${encodeURIComponent(query)}`, 30000));
          const ways = (data.elements || [])
            .filter((el) => el.type === "way" && el.geometry && el.tags && el.tags.highway)
            .map((el) => [el.tags.highway, el.geometry.map((pt) => [Math.round(pt.lat * 1e5) / 1e5, Math.round(pt.lon * 1e5) / 1e5])]);
          body = JSON.stringify({ ways });
          break;
        } catch (err) { last = err; }
      }
      if (!body) throw last;
    } else if (route === "geocode") {
      const lat = q("lat"), lon = q("lon");
      const bias = lat && lon ? `&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}` : "";
      const search = (t) => getText(`${PHOTON}/api/?q=${encodeURIComponent(t)}&limit=1${bias}`, 8000);
      body = await search(q("q"));
      if (!(JSON.parse(body).features || []).length && (q("q").toLowerCase().includes("ktm") || q("q").includes(" "))) {
        body = await search(q("q").toLowerCase().replace("ktm", "kathmandu").trim());
      }
    } else if (route === "reverse") {
      body = await getText(`${PHOTON}/reverse?lat=${encodeURIComponent(q("lat", "0"))}&lon=${encodeURIComponent(q("lon", "0"))}`, 8000);
    } else {
      return { statusCode: 404, body: JSON.stringify({ error: "Unknown route" }) };
    }
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=120" },
      body,
    };
  } catch (err) {
    return { statusCode: 502, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ error: String(err.message || err) }) };
  }
};
