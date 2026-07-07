import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const COUNTRY_ISO: Record<string, string> = {
  Singapore: "sg",
  Malaysia: "my",
  Indonesia: "id",
};

const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
const USER_AGENT = "sg-my-infra-catalog/1.0 (educational portfolio project)";
const TIMEOUT_MS = 7000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h
const MIN_INTERVAL_MS = 1100; // Nominatim policy: <= 1 request/second
const MAX_CACHE_ENTRIES = 500;

interface Candidate {
  display_name: string;
  osm_type: string;
  category: string;
  type: string;
  geojson: unknown;
}

const UPSTREAM_ERROR =
  "OpenStreetMap is rate-limiting or unavailable, try again shortly.";

// In-memory cache (per server process), keyed by normalized query.
const cache = new Map<string, { ts: number; candidates: Candidate[] }>();

// Serialize outbound calls to <= ~1 req/sec (the proxy shares one server IP).
let lastCallAt = 0;
let chain: Promise<void> = Promise.resolve();
function throttle(): Promise<void> {
  chain = chain.then(async () => {
    const wait = lastCallAt + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCallAt = Date.now();
  });
  return chain;
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const name = (sp.get("name") || "").trim();
  const country = (sp.get("country") || "").trim();
  // Only treat lon/lat as present when the param is actually supplied — a bare
  // Number(sp.get("lon")) coerces a missing param (null) to 0, which would wrongly
  // bias every coordinate-less query toward [0,0]. Absent/empty -> NaN -> no viewbox.
  const lonStr = sp.get("lon");
  const latStr = sp.get("lat");
  const lon = lonStr ? Number(lonStr) : NaN;
  const lat = latStr ? Number(latStr) : NaN;

  if (!name) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }

  const cacheKey = `${name}|${country}`.toLowerCase();
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
    return NextResponse.json({ candidates: hit.candidates });
  }

  // Build the URL with URLSearchParams so user text cannot inject params.
  const url = new URL(NOMINATIM_URL);
  url.searchParams.set("q", name);
  const iso = COUNTRY_ISO[country];
  if (iso) url.searchParams.set("countrycodes", iso);
  url.searchParams.set("polygon_geojson", "1");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "5");
  url.searchParams.set("addressdetails", "0");
  if (Number.isFinite(lon) && Number.isFinite(lat)) {
    const d = 0.15;
    // viewbox = x1,y1,x2,y2 = lon,lat,lon,lat. Soft bias only (no bounded=1).
    url.searchParams.set(
      "viewbox",
      `${lon - d},${lat - d},${lon + d},${lat + d}`,
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    await throttle();
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: controller.signal,
    });
    const ctype = res.headers.get("content-type") || "";
    if (!res.ok || !ctype.includes("json")) {
      console.error("geocode: upstream returned", res.status, ctype);
      return NextResponse.json({ error: UPSTREAM_ERROR }, { status: 502 });
    }
    const raw = (await res.json()) as Array<Record<string, unknown>>;
    const candidates: Candidate[] = (Array.isArray(raw) ? raw : [])
      .filter((r) => r && r.geojson)
      .map((r) => ({
        display_name: String(r.display_name ?? ""),
        osm_type: String(r.osm_type ?? ""),
        category: String(r.category ?? r.class ?? ""),
        type: String(r.type ?? ""),
        geojson: r.geojson,
      }));
    if (cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(cacheKey, { ts: Date.now(), candidates });
    return NextResponse.json({ candidates });
  } catch (err) {
    console.error("geocode: upstream request failed", err);
    return NextResponse.json({ error: UPSTREAM_ERROR }, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}
