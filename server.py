"""
Simple local web server for NoiseMap:
1. Serves the HTML, CSS, and JS files from this folder.
2. Forwards four API routes (and caches the answers):
   /api/live-noise -> Noise-Planet open data (cached 2 minutes)
   /api/roads      -> OpenStreetMap roads for the road-noise estimate (cached 1 hour)
   /api/geocode    -> place name to coordinates (Photon, cached 1 hour)
   /api/reverse    -> coordinates to place name (Photon, cached 1 hour)
Going through our own server avoids browser CORS / certificate problems.
"""

import http.server
import json
import os
import ssl
import time
import urllib.parse
import urllib.request

PORT = 8000
NOISE_PLANET_URL = "https://data.noise-planet.org/geoserver/ows"
PHOTON_URL = "https://photon.komoot.io"
OVERPASS_URLS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

# Which OpenStreetMap road types to load (fewer roads when zoomed out)
MAJOR_ROADS = "motorway|trunk|primary|secondary|motorway_link|trunk_link|primary_link|secondary_link"
ROAD_LEVELS = {
    "major": MAJOR_ROADS,
    "medium": MAJOR_ROADS + "|tertiary|tertiary_link|unclassified",
    "all": MAJOR_ROADS + "|tertiary|tertiary_link|unclassified|residential|living_street",
}
MAX_ROAD_BOX_DEGREES = 0.4  # refuse huge areas so Overpass is not overloaded
KATHMANDU_BOX = "85.20,27.60,85.45,27.80,EPSG:4326"
NEPAL_BOX = "80.00,26.30,88.20,30.50,EPSG:4326"

NOISE_CACHE_SECONDS = 120
PLACE_CACHE_SECONDS = 3600

# Simple in-memory cache: { key: (saved_time, data_bytes) }
cache = {}


def get_cached(key, max_age, load, fresh=False):
    """Return the cached answer if it is recent enough, otherwise call load()."""
    if not fresh and key in cache and time.time() - cache[key][0] < max_age:
        return cache[key][1]
    data = load()
    cache[key] = (time.time(), data)
    return data


def download(url, timeout, headers=None, skip_ssl_check=False):
    request = urllib.request.Request(url, headers=headers or {})
    context = ssl._create_unverified_context() if skip_ssl_check else None
    with urllib.request.urlopen(request, context=context, timeout=timeout) as res:
        return res.read()


def photon(path_and_query):
    return download(
        f"{PHOTON_URL}{path_and_query}",
        timeout=8,
        headers={"User-Agent": "NoiseMap-Project/1.0"},
    )


def fetch_noise_planet(mode, bbox, limit, fresh=False):
    params = {
        "service": "WFS",
        "version": "1.1.0",
        "request": "GetFeature",
        "typeName": "noisecapture:noisecapture_area",
        "maxFeatures": limit,
        "outputFormat": "application/json",
    }
    if mode == "kathmandu":
        params["bbox"] = bbox or KATHMANDU_BOX
    elif mode == "nepal":
        params["bbox"] = bbox or NEPAL_BOX
    elif mode == "bbox" and bbox:
        params["bbox"] = bbox
    if mode in ("kathmandu", "nepal", "global"):
        params["sortBy"] = "last_measure D"

    url = f"{NOISE_PLANET_URL}?{urllib.parse.urlencode(params)}"
    key = f"{mode}|{bbox}|{limit}"
    return get_cached(
        key, NOISE_CACHE_SECONDS, lambda: download(url, 12, skip_ssl_check=True), fresh
    )


def fetch_roads(bbox, level):
    """Roads inside bbox ("south,west,north,east") as a small JSON: {"ways": [[type, [[lat, lon], ...]], ...]}"""
    south, west, north, east = [float(v) for v in bbox.split(",")]
    if north - south > MAX_ROAD_BOX_DEGREES or east - west > MAX_ROAD_BOX_DEGREES:
        raise ValueError("Area too large - zoom in")
    classes = ROAD_LEVELS.get(level, ROAD_LEVELS["major"])
    query = (
        f'[out:json][timeout:25];way["highway"~"^({classes})$"]'
        f"({south:.5f},{west:.5f},{north:.5f},{east:.5f});out geom;"
    )

    def load():
        last_error = None
        for url in OVERPASS_URLS:  # try the second server if the first one is busy
            try:
                raw = download(
                    f"{url}?data={urllib.parse.quote(query)}",
                    timeout=30,
                    headers={"User-Agent": "NoiseMap-Project/1.0"},
                )
                elements = json.loads(raw).get("elements", [])
                ways = [
                    [e["tags"]["highway"], [[round(p["lat"], 5), round(p["lon"], 5)] for p in e["geometry"]]]
                    for e in elements
                    if e.get("type") == "way" and e.get("geometry") and "highway" in e.get("tags", {})
                ]
                return json.dumps({"ways": ways}).encode("utf-8")
            except Exception as err:
                last_error = err
        raise last_error

    return get_cached(f"roads|{south:.3f},{west:.3f},{north:.3f},{east:.3f}|{level}", PLACE_CACHE_SECONDS, load)


def geocode(q, lat, lon):
    """Find one place by name. Retries once with 'ktm' spelled as 'kathmandu'."""
    bias = f"&lat={urllib.parse.quote(lat)}&lon={urllib.parse.quote(lon)}" if lat and lon else ""

    def load():
        data = photon(f"/api/?q={urllib.parse.quote(q)}&limit=1{bias}")
        if not json.loads(data).get("features") and ("ktm" in q.lower() or " " in q):
            retry_q = q.lower().replace("ktm", "kathmandu").strip()
            data = photon(f"/api/?q={urllib.parse.quote(retry_q)}&limit=1{bias}")
        return data

    return get_cached(f"geo|{q.lower()}|{lat}|{lon}", PLACE_CACHE_SECONDS, load)


def reverse_geocode(lat, lon):
    url = f"/reverse?lat={urllib.parse.quote(lat)}&lon={urllib.parse.quote(lon)}"
    return get_cached(f"rev|{lat}|{lon}", PLACE_CACHE_SECONDS, lambda: photon(url))


class SimpleNoiseHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, body, status=200):
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if not parsed.path.startswith("/api/"):
            super().do_GET()
            return

        # Read a query value, e.g. arg("limit", "150")
        query = urllib.parse.parse_qs(parsed.query)

        def arg(name, default=""):
            return query.get(name, [default])[0].strip()

        try:
            if parsed.path == "/api/live-noise":
                body = fetch_noise_planet(
                    arg("mode", "kathmandu"), arg("bbox"), arg("limit", "150"), arg("fresh", "0") == "1"
                )
            elif parsed.path == "/api/roads":
                body = fetch_roads(arg("bbox"), arg("level", "major"))
            elif parsed.path == "/api/geocode":
                body = geocode(arg("q"), arg("lat"), arg("lon"))
            elif parsed.path == "/api/reverse":
                body = reverse_geocode(arg("lat", "0"), arg("lon", "0"))
            else:
                super().do_GET()
                return
            self.send_json(body)
        except Exception as err:
            self.send_json(json.dumps({"error": str(err)}).encode("utf-8"), 502)


if __name__ == "__main__":
    # Serve the files that sit next to this script (works on Windows, Mac and Linux)
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    server = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), SimpleNoiseHandler)
    print(f"NoiseMap running at http://localhost:{PORT}")
    server.serve_forever()
