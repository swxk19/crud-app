# Fetch OSM Area Geometry — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an on-demand "Fetch geometry from OpenStreetMap" button to the Add/Edit modal that pulls real area geometry (via Nominatim) into an entity's `geojson`, with a candidate picker, MultiPolygon map rendering, and removal of the project's editorial scope guardrails.

**Architecture:** A new hardened server route (`GET /api/geocode`) proxies Nominatim (throttled + cached). The client modal calls it, shows candidates, and writes the chosen GeoJSON into the existing single `geojson` field. `MapView` is refactored to render any geometry via Leaflet's `L.geoJSON`, keeping a labelled centroid pin. `validate.ts` and `/api/export` get small supporting changes; docs are updated to drop the guardrails.

**Tech Stack:** Next.js 14 App Router, TypeScript, better-sqlite3, Leaflet, plain CSS, OpenStreetMap Nominatim.

**Verification note:** This repo has **no test runner and no linter** (see CLAUDE.md). Do **not** invent `npm test`/`npm run lint`. Verification is manual: `npm run dev` (server at http://localhost:3000), `curl` against the running server, click-through in the browser, and `npm run build` for TypeScript compilation. Run `curl` commands in the **Bash** shell (Git Bash), not PowerShell.

**Reference spec:** `docs/superpowers/specs/2026-07-07-fetch-osm-area-geometry-design.md`

---

## File structure

| File | Responsibility | Action |
|------|----------------|--------|
| `app/api/geocode/route.ts` | Nominatim proxy: URL build, throttle, cache, timeout, candidate mapping | Create |
| `lib/validate.ts` | Add `"Indonesia"` to `COUNTRIES` allow-list | Modify |
| `app/api/export/route.ts` | Include `geojson` + ODbL attribution in export | Modify |
| `app/MapView.tsx` | Render any geometry via `L.geoJSON`; featureGroup overlay; centroid pin; `maxZoom` | Modify |
| `app/Catalog.tsx` | Fetch button + candidate picker + state; guardrail UI text | Modify |
| `app/globals.css` | Styles for the fetch controls + candidate list | Modify |
| `README.md`, `CLAUDE.md`, `docs/superpowers/specs/2026-07-07-sg-my-infra-catalog-design.md` | Remove editorial guardrails | Modify |

Tasks 1–4 and 6 are independent. Task 5 depends on Task 2 (the route). Do Task 5 after Task 2; the rest can be done in any order. Task 7 is a final integrated pass.

---

### Task 1: Allow Indonesia to be written

Indonesia is seeded and in the country dropdown, but `validate.ts` rejects it, so saving any Indonesia asset (including after a fetch) fails. This is the known CLAUDE.md divergence, made load-bearing by this feature.

**Files:**
- Modify: `lib/validate.ts:20`

- [ ] **Step 1: Reproduce the bug (server must be running: `npm run dev`)**

Run (Bash shell):
```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST http://localhost:3000/api/assets \
  -H "Content-Type: application/json" \
  -d '{"name":"IDN write test","type":"airport","country":"Indonesia","category":"Civilian","criticality":3}'
```
Expected: `400` (body includes `country must be one of: Singapore, Malaysia`).

- [ ] **Step 2: Add Indonesia to the allow-list**

In `lib/validate.ts`, change line 20 from:
```ts
export const COUNTRIES = ["Singapore", "Malaysia"] as const;
```
to:
```ts
export const COUNTRIES = ["Singapore", "Malaysia", "Indonesia"] as const;
```

- [ ] **Step 3: Verify the write now succeeds**

Run (Bash shell):
```bash
curl -s -X POST http://localhost:3000/api/assets \
  -H "Content-Type: application/json" \
  -d '{"name":"IDN write test","type":"airport","country":"Indonesia","category":"Civilian","criticality":3}'
```
Expected: HTTP 201 with a JSON body `{"asset":{"id":<n>,...,"country":"Indonesia",...}}`.
Cleanup (use the returned id): `curl -s -X DELETE http://localhost:3000/api/assets/<n>`

- [ ] **Step 4: Commit**

```bash
git add lib/validate.ts
git commit -m "fix: allow Indonesia in asset validation allow-list"
```

---

### Task 2: `GET /api/geocode` — Nominatim proxy

**Files:**
- Create: `app/api/geocode/route.ts`

- [ ] **Step 1: Create the route file**

Create `app/api/geocode/route.ts` with exactly:
```ts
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
  const location = (sp.get("location") || "").trim();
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

  const cacheKey = `${name}|${country}|${location}`.toLowerCase();
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
    return NextResponse.json({ candidates: hit.candidates });
  }

  // Build the URL with URLSearchParams so user text cannot inject params.
  const url = new URL(NOMINATIM_URL);
  url.searchParams.set("q", location ? `${name}, ${location}` : name);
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
    cache.set(cacheKey, { ts: Date.now(), candidates });
    return NextResponse.json({ candidates });
  } catch {
    return NextResponse.json({ error: UPSTREAM_ERROR }, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}
```

- [ ] **Step 2: Verify a real match returns candidates (server running)**

Run (Bash shell):
```bash
curl -s "http://localhost:3000/api/geocode?name=National%20University%20of%20Singapore&country=Singapore&location=Kent%20Ridge" | head -c 400
```
Expected: JSON starting `{"candidates":[{"display_name":"...","osm_type":"...","category":"...","type":"...","geojson":{"type":"...","coordinates":...`. At least one candidate with a `geojson` object.

- [ ] **Step 3: Verify the empty-name guard**

Run (Bash shell):
```bash
curl -s -o /dev/null -w "%{http_code}\n" "http://localhost:3000/api/geocode?name="
```
Expected: `400`.

- [ ] **Step 4: Verify disambiguation returns multiple candidates**

Run (Bash shell):
```bash
curl -s "http://localhost:3000/api/geocode?name=Changi%20Airport&country=Singapore" \
  | grep -o '"display_name"' | wc -l
```
Expected: a number > 1 (multiple candidates — confirms `limit=5` and the need for a picker; the top hit alone is the railway station).

- [ ] **Step 5: Commit**

```bash
git add app/api/geocode/route.ts
git commit -m "feat: add /api/geocode Nominatim proxy for geometry lookup"
```

---

### Task 3: Include geometry + attribution in export

**Files:**
- Modify: `app/api/export/route.ts`

- [ ] **Step 1: Replace the export route**

Replace the entire contents of `app/api/export/route.ts` with:
```ts
import { NextResponse } from "next/server";
import { listAssets } from "@/lib/db";

export const dynamic = "force-dynamic";

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

// Simplified JSON export: plain array of records, no graph/link-analysis format.
export async function GET() {
  const assets = listAssets({ sort: "country" });
  const simplified = assets.map((a) => ({
    name: a.name,
    type: a.type,
    country: a.country,
    category: a.category,
    location: a.location,
    criticality: a.criticality,
    source_url: a.source_url,
    notes: a.notes,
    tags: a.tags ? a.tags.split(",").map((t) => t.trim()).filter(Boolean) : [],
    geojson: a.geojson ? safeParse(a.geojson) : null,
  }));

  const payload = {
    exported_at: new Date().toISOString(),
    attribution:
      "Geometry © OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)",
    count: simplified.length,
    assets: simplified,
  };

  return new NextResponse(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": 'attachment; filename="sg-my-infra-catalog.json"',
    },
  });
}
```

- [ ] **Step 2: Verify the export shape (server running)**

Run (Bash shell):
```bash
curl -s http://localhost:3000/api/export | head -c 500
```
Expected: JSON with a top-level `"attribution": "Geometry © OpenStreetMap contributors, ODbL 1.0 ..."` and each asset object containing a `"geojson"` field (an object for seeded rows, `null` otherwise).

- [ ] **Step 3: Commit**

```bash
git add app/api/export/route.ts
git commit -m "feat: include geojson and OSM attribution in export"
```

---

### Task 4: Render any geometry in MapView (MultiPolygon + centroid pin)

The current manual `switch` (`app/MapView.tsx:192-243`) handles only Point/Polygon/LineString and the `instanceof` cleanup (`:156-160`) won't remove `L.geoJSON` groups. Replace the render effect with a `featureGroup` overlay + `L.geoJSON`, keeping the labelled pin (at the geometry centroid for areas).

**Files:**
- Modify: `app/MapView.tsx` (import line `:3`; add `popupFor` helper; replace the first `useEffect`, currently `:152-252`)

- [ ] **Step 1: Update the React import**

Change `app/MapView.tsx:3` from:
```tsx
import { useEffect, useState } from "react";
```
to:
```tsx
import { useEffect, useRef, useState } from "react";
```

- [ ] **Step 2: Add a `popupFor` helper**

Immediately below the existing `adjustBrightness` function (after `app/MapView.tsx:147`), add:
```tsx
function popupFor(asset: Asset): string {
  const critColor = getCriticalityColor(asset.criticality);
  return `
    <div style="font-size: 12px; min-width: 200px;">
      <div style="margin-bottom: 8px;">
        <strong style="display: block; font-size: 14px;">${asset.name}</strong>
        <small style="color: #666;">${asset.type}</small>
      </div>
      <div style="border-top: 1px solid #e0e0e0; padding-top: 8px;">
        <p style="margin: 4px 0;"><strong>Location:</strong> ${asset.location}</p>
        <p style="margin: 4px 0;"><strong>Country:</strong> ${asset.country}</p>
        <p style="margin: 4px 0;"><strong>Category:</strong> ${asset.category}</p>
        <p style="margin: 4px 0;">
          <strong>Criticality:</strong>
          <span style="color: ${critColor}; font-weight: bold;">
            ${"●".repeat(asset.criticality)}${"○".repeat(5 - asset.criticality)}
          </span>
        </p>
      </div>
    </div>
  `;
}
```

- [ ] **Step 3: Add the overlay ref**

Inside `MapView`, immediately after `const [map, setMap] = useState<L.Map | null>(null);` (currently `:150`), add:
```tsx
  const overlayRef = useRef<L.FeatureGroup | null>(null);
```

- [ ] **Step 4: Replace the render effect**

Replace the entire first `useEffect` block (the one that starts `useEffect(() => {` at `:152` and ends at the closing `}, [map, assets]);` at `:252`) with:
```tsx
  useEffect(() => {
    if (!map) return;

    if (!overlayRef.current) {
      overlayRef.current = L.featureGroup().addTo(map);
    }
    const overlay = overlayRef.current;
    overlay.clearLayers();

    const addLabelPin = (asset: Asset, lat: number, lon: number) => {
      const el = createMarkerElement(asset);
      const icon = L.divIcon({
        html: el.outerHTML,
        iconSize: [35, 50],
        iconAnchor: [17, 50],
        popupAnchor: [0, -50],
        className: "custom-div-icon",
      });
      L.marker([lat, lon], { icon })
        .bindPopup(popupFor(asset), { maxWidth: 300 })
        .addTo(overlay);
    };

    for (const asset of assets) {
      if (!asset.geojson) continue;
      let geo: { type?: string; coordinates?: unknown };
      try {
        geo = JSON.parse(asset.geojson);
      } catch {
        continue;
      }

      // L.geoJSON / L.marker THROW on an unsupported geometry.type or
      // non-numeric coordinates. geojson is only validated as parseable JSON
      // (no schema check), so a hand-pasted bad value must not abort the whole
      // render loop — skip the offending asset and keep going.
      try {
        if (geo.type === "Point" && Array.isArray(geo.coordinates)) {
          const [lon, lat] = geo.coordinates as [number, number];
          addLabelPin(asset, lat, lon);
        } else if (geo.type) {
          const isLine = geo.type.includes("Line");
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const gjLayer = L.geoJSON(geo as any, {
            style: {
              color: getMarkerColor(asset.type),
              weight: isLine ? 3 : 2,
              opacity: 0.8,
              fillColor: getMarkerColor(asset.type),
              fillOpacity: 0.3,
            },
          });
          gjLayer.bindPopup(popupFor(asset), { maxWidth: 300 });
          gjLayer.bindTooltip(asset.name, { sticky: true });
          gjLayer.addTo(overlay);

          const b = gjLayer.getBounds();
          if (b.isValid()) {
            const c = b.getCenter();
            addLabelPin(asset, c.lat, c.lng);
          }
        }
      } catch {
        continue;
      }
    }

    const bounds = overlay.getBounds();
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [80, 80], maxZoom: 15 });
    }
  }, [map, assets]);
```

- [ ] **Step 5: Verify a MultiPolygon renders (server running)**

In the browser at http://localhost:3000: click **+ Add asset**, set Name `MultiPolygon test`, Country `Singapore`, and paste into the GeoJSON field:
```json
{"type":"MultiPolygon","coordinates":[[[[103.98,1.35],[104.00,1.35],[104.00,1.37],[103.98,1.37],[103.98,1.35]]],[[[103.85,1.28],[103.87,1.28],[103.87,1.30],[103.85,1.30],[103.85,1.28]]]]}
```
Save → click **Show Map**.
Expected: two filled squares near Singapore, each with a name label pin at its centre; hovering a shape shows the "MultiPolygon test" tooltip; the map is not zoomed out to the whole region.

- [ ] **Step 6: Verify no layer leak on re-render**

With the map shown, change the Country filter to `Malaysia` then back to `All countries` a couple of times.
Expected: geometry does not duplicate or leave stray shapes; the map re-fits each time. (Then delete the `MultiPolygon test` asset.)

- [ ] **Step 7: Commit**

```bash
git add app/MapView.tsx
git commit -m "feat: render any GeoJSON geometry via L.geoJSON with centroid label"
```

---

### Task 5: Fetch button + candidate picker in the modal

**Files:**
- Modify: `app/Catalog.tsx` (type `:12-26`; state `:60`; `openAdd`/`openEdit`/`closeModal` `:94-122`; helpers before `return`; header sub-text `:170-173`; GeoJSON field `:349-357`; Location label `:328-336`)
- Modify: `app/globals.css` (append styles)

- [ ] **Step 1: Add the `GeoCandidate` type**

In `app/Catalog.tsx`, immediately after the `interface Asset { ... }` block (after `:26`), add:
```tsx
interface GeoCandidate {
  display_name: string;
  osm_type: string;
  category: string;
  type: string;
  geojson: unknown;
}
```

- [ ] **Step 2: Add fetch state**

In `app/Catalog.tsx`, immediately after `const [saving, setSaving] = useState(false);` (currently `:60`), add:
```tsx
  // geometry fetch
  const [geoCandidates, setGeoCandidates] = useState<GeoCandidate[]>([]);
  const [fetchingGeo, setFetchingGeo] = useState(false);
  const [geoStatus, setGeoStatus] = useState<string | null>(null);
```

- [ ] **Step 3: Reset fetch state when the modal opens/closes**

In `openAdd` (after `setFormErrors([]);`), in `openEdit` (after `setFormErrors([]);`), and in `closeModal` (before/after `setModalOpen(false);` — for `closeModal`, add after the `if (saving) return;` guard), add these two lines to each:
```tsx
    setGeoCandidates([]);
    setGeoStatus(null);
```

- [ ] **Step 4: Add the fetch handlers**

In `app/Catalog.tsx`, immediately before the `return (` of the component (after `resetFilters`, currently `:163`), add:
```tsx
  function pointCentroid(raw: string | null): { lon: number; lat: number } | null {
    if (!raw) return null;
    try {
      const g = JSON.parse(raw);
      if (g.type === "Point" && Array.isArray(g.coordinates)) {
        return { lon: Number(g.coordinates[0]), lat: Number(g.coordinates[1]) };
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  async function fetchGeometry() {
    if (!form.name.trim()) return;
    setFetchingGeo(true);
    setGeoStatus(null);
    setGeoCandidates([]);
    try {
      const sp = new URLSearchParams();
      sp.set("name", form.name);
      sp.set("country", form.country);
      if (form.location) sp.set("location", form.location);
      const c = pointCentroid(form.geojson);
      if (c) {
        sp.set("lon", String(c.lon));
        sp.set("lat", String(c.lat));
      }
      const res = await fetch(`/api/geocode?${sp.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        setGeoStatus(data.error ?? "geometry fetch failed");
        return;
      }
      if (!data.candidates || data.candidates.length === 0) {
        setGeoStatus("No OpenStreetMap match found.");
        return;
      }
      setGeoCandidates(data.candidates);
    } catch {
      setGeoStatus("network error while fetching geometry");
    } finally {
      setFetchingGeo(false);
    }
  }

  function chooseGeoCandidate(c: GeoCandidate) {
    setForm((f) => ({ ...f, geojson: JSON.stringify(c.geojson) }));
    setGeoCandidates([]);
    setGeoStatus(`Using: ${c.display_name}`);
  }
```

- [ ] **Step 5: Replace the GeoJSON field with field + fetch controls + candidate list**

Replace the existing GeoJSON `<label>` block (currently `:349-357`) with:
```tsx
              <label>
                Area geometry (GeoJSON)
                <textarea
                  rows={4}
                  value={form.geojson ?? ""}
                  onChange={(e) => setForm({ ...form, geojson: e.target.value || null })}
                  placeholder={'{"type":"Point","coordinates":[lon,lat]} — or fetch from OpenStreetMap below'}
                />
              </label>

              <div className="geo-fetch">
                <button
                  type="button"
                  className="btn ghost"
                  onClick={fetchGeometry}
                  disabled={fetchingGeo || !form.name.trim()}
                >
                  {fetchingGeo ? "Fetching…" : "Fetch geometry from OpenStreetMap"}
                </button>
                {geoStatus && <span className="geo-status">{geoStatus}</span>}
              </div>
              <p className="geo-attr">Geometry © OpenStreetMap contributors (ODbL)</p>

              {geoCandidates.length > 0 && (
                <ul className="geo-candidates">
                  {geoCandidates.map((c, i) => (
                    <li key={`${c.osm_type}-${i}`}>
                      <button
                        type="button"
                        className="geo-cand"
                        onClick={() => chooseGeoCandidate(c)}
                      >
                        <span className="geo-cand-name">{c.display_name}</span>
                        <span className="geo-cand-meta">
                          {[c.osm_type, c.category, c.type].filter(Boolean).join(" · ")}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
```

- [ ] **Step 6: Remove the guardrail UI text (header sub-text)**

Replace the header sub-text (currently `:170-173`):
```tsx
          <p className="sub">
            Public reference of well-known Singapore &amp; Malaysia infrastructure. General
            (city/region) locations only.
          </p>
```
with:
```tsx
          <p className="sub">
            Public reference of Singapore, Malaysia &amp; Indonesia infrastructure,
            with map geometry sourced from OpenStreetMap.
          </p>
```

- [ ] **Step 7: Remove the guardrail UI text (Location label)**

Replace the Location `<label>` (currently `:329-336`):
```tsx
                <label className="grow">
                  Location (city / region)
                  <input
                    value={form.location}
                    onChange={(e) => setForm({ ...form, location: e.target.value })}
                    placeholder="e.g. Changi, East Region"
                  />
                </label>
```
with:
```tsx
                <label className="grow">
                  Location
                  <input
                    value={form.location}
                    onChange={(e) => setForm({ ...form, location: e.target.value })}
                    placeholder="e.g. Changi, East Region"
                  />
                </label>
```

- [ ] **Step 8: Add styles**

Append to the end of `app/globals.css`:
```css
/* geometry fetch */
.geo-fetch {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: -4px 0 6px;
  flex-wrap: wrap;
}
.geo-status { font-size: 0.8rem; color: var(--muted); }
.geo-attr { font-size: 0.72rem; color: var(--muted); margin: 0 0 12px; }
.geo-candidates {
  list-style: none;
  margin: 0 0 14px;
  padding: 0;
  max-height: 220px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 8px;
}
.geo-candidates li { border-bottom: 1px solid var(--border); }
.geo-candidates li:last-child { border-bottom: none; }
.geo-cand {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  text-align: left;
  background: transparent;
  border: none;
  color: var(--text);
  padding: 8px 10px;
  cursor: pointer;
  font: inherit;
}
.geo-cand:hover { background: var(--panel-2); }
.geo-cand-name { font-size: 0.85rem; }
.geo-cand-meta { font-size: 0.72rem; color: var(--muted); }
```

- [ ] **Step 9: Verify the end-to-end fetch (server running)**

In the browser: **Edit** the *National University of Singapore* row → click **Fetch geometry from OpenStreetMap**.
Expected: a candidate list appears (name + `osm_type · category · type` line). Click the university candidate → the GeoJSON textarea fills with a Polygon → **Save changes** succeeds (no validation error) → **Show Map** shows the NUS area with a centred label.

- [ ] **Step 10: Verify disambiguation + disabled state**

Edit *Changi Airport* → Fetch → confirm **multiple** candidates listed and the aerodrome (not "station") is selectable. Then open **+ Add asset** with an empty Name → confirm the Fetch button is **disabled**.

- [ ] **Step 11: Commit**

```bash
git add app/Catalog.tsx app/globals.css
git commit -m "feat: add OSM geometry fetch button with candidate picker"
```

---

### Task 6: Remove editorial guardrails from docs

**Files:**
- Modify: `README.md:8-19` and `README.md:43-45`
- Modify: `CLAUDE.md` ("What this is" section)
- Modify: `docs/superpowers/specs/2026-07-07-sg-my-infra-catalog-design.md:12-21`

- [ ] **Step 1: README — "What it is (and isn't)" section**

Replace `README.md:8-19` (the `## What it is (and isn't)` section, from the heading through the paragraph ending "...render the overview map.") with:
```markdown
## What it is

A public reference catalogue of well-known facilities (airports, seaports, power,
water, telecom, rail, publicly-acknowledged bases) across Singapore, Malaysia, and
Indonesia. Each asset can carry a GeoJSON geometry — a point or an area polygon —
which can be fetched on demand from OpenStreetMap and rendered on the overview map.

Geometry sourced from OpenStreetMap is © OpenStreetMap contributors, ODbL 1.0.
```

- [ ] **Step 2: README — Features geometry bullet**

Replace `README.md:43-45`:
```markdown
- Optional GeoJSON geometry per asset (Point / LineString / Polygon), rendered
  on a toggleable Leaflet map
```
with:
```markdown
- GeoJSON geometry per asset (Point / LineString / Polygon / MultiPolygon),
  fetchable from OpenStreetMap and rendered on a toggleable Leaflet map
```

- [ ] **Step 3: CLAUDE.md — "What this is" section**

Replace the `## What this is` section in `CLAUDE.md` (the paragraph beginning "A single-page CRUD app..." and ending "...for the stated scope guardrails).") with:
```markdown
## What this is

A single-page CRUD app cataloguing publicly-known infrastructure across Singapore,
Malaysia, and Indonesia (airports, ports, power, water, telecom, rail, etc.).
Educational portfolio project. Entities carry real map geometry (points and area
polygons) that can be fetched on demand from OpenStreetMap; see the geometry-fetch
design in `docs/superpowers/specs/2026-07-07-fetch-osm-area-geometry-design.md`.
```

- [ ] **Step 4: Old spec — replace the guardrails section**

Replace `docs/superpowers/specs/2026-07-07-sg-my-infra-catalog-design.md:12-21` (the `## Explicit scope guardrails (non-negotiable)` heading and its bullet list) with:
```markdown
## Scope

This app is a public reference catalogue of well-known, publicly documented
facilities. As of the 2026-07-07 geometry-fetch feature it stores real map
geometry (including precise area polygons) fetched from OpenStreetMap; the earlier
"city/region text only / no precise coordinates" guardrail no longer applies. See
`2026-07-07-fetch-osm-area-geometry-design.md`.
```

- [ ] **Step 5: Verify the guardrail language is gone**

Run (Bash shell):
```bash
grep -rn "not an intelligence\|targeting tool\|No precise coordinates\|city/region) locations only" \
  README.md CLAUDE.md docs/superpowers/specs/2026-07-07-sg-my-infra-catalog-design.md app/Catalog.tsx
```
Expected: no matches (exit code 1, no output).

- [ ] **Step 6: Commit**

```bash
git add README.md CLAUDE.md docs/superpowers/specs/2026-07-07-sg-my-infra-catalog-design.md
git commit -m "docs: remove editorial scope guardrails for OSM geometry feature"
```

---

### Task 7: Integrated verification

**Files:** none (verification only)

- [ ] **Step 1: TypeScript + production build**

Run:
```bash
npm run build
```
Expected: build completes with no TypeScript errors (this is the only compile/type gate — there is no separate typecheck/lint script).

- [ ] **Step 2: Full manual smoke test**

Run `npm run dev`, then walk the spec's verification list:
1. Edit *NUS* → Fetch → pick university → Save → map shows the area with a label.
2. Edit *Changi Airport* → Fetch → multiple candidates; airport selectable (not the station).
3. Confirm a MultiPolygon/admin-boundary match renders and `maxZoom` keeps the view sane.
4. Edit an Indonesia row (e.g. *Soekarno-Hatta*) → Save → succeeds.
5. Fetch for *PLN Power Grid* → clean "No OpenStreetMap match found." message; textarea untouched.
6. Toggle filters/map repeatedly → no geometry duplication or orphan layers.
7. Open `/api/export` → valid JSON, `geojson` present per record, top-level `attribution` present.

Expected: all seven pass. Fix and re-verify any that don't before considering the feature complete.

- [ ] **Step 3: Final commit (if any verification fixes were made)**

```bash
git add -A
git commit -m "chore: verification fixes for OSM geometry feature"
```
(Skip if nothing changed.)

---

## Self-review

**Spec coverage:** D1/D2 Nominatim on-demand → Task 2 + Task 5. D3 exact geometry → Task 2 (no reduction) + Task 4 (MultiPolygon render). D4 military allowed → no type gate on the button (Task 5). D5 overwrite textarea only → `chooseGeoCandidate` sets form state, save is separate (Task 5). D6 candidate picker → Task 2 `limit=5` + Task 5 list. D7 centroid pin + maxZoom → Task 4. D8 export geojson + attribution → Task 3. D9 guardrail removal (README, CLAUDE.md, old spec, Catalog sub-text + Location label) → Task 6 + Task 5 steps 6–7. Indonesia write fix (M1) → Task 1. Route hardening (M3/M4/M5) → Task 2. Layer-leak fix (M2) → Task 4. All spec sections covered.

**Placeholder scan:** No TBD/TODO; every code step shows complete code; every verification step has an exact command and expected result.

**Type/name consistency:** `GeoCandidate` fields (`display_name`, `osm_type`, `category`, `type`, `geojson`) match the route's `Candidate` mapping and the JSX usage. `overlayRef`/`clearLayers()`/`getBounds()` used consistently in Task 4. `fetchGeometry`/`chooseGeoCandidate`/`pointCentroid` names consistent between handler definitions (Task 5 step 4) and JSX (step 5). `popupFor` defined once (Task 4 step 2) and used for both pins and geometry layers.

---

## Post-verification amendments (2026-07-07)

These changes were applied after implementing the plan, driven by findings from the
integrated verification pass (Task 7). They **supersede** the corresponding lines in
Tasks 2 and 5 — a fresh implementation should follow the amended behaviour below.

1. **Drop `location` from the Nominatim query (supersedes Task 2 Step 1 + Task 5 Step 4).**
   Verification showed that appending an asset's compound `location` (e.g. `"Kent Ridge,
   West Region"`) over-constrains the free-text search: the flagship *National University
   of Singapore* lookup returned **0** candidates, whereas name+country alone returns the
   university polygon. The `viewbox` (from the entity's existing point) already biases by
   location.
   - `route.ts`: query is `q = name` (not `name, location`); cache key is `name|country`
     (not `name|country|location`); the `location` param is no longer read/used.
   - `Catalog.tsx` `fetchGeometry`: no longer sends `&location=…`.

2. **Log caught upstream errors (adds to Task 2 Step 1).** The final `catch` in the route
   now `console.error("geocode: upstream request failed", err)` before returning the
   generic 502, so a real bug isn't hidden behind the "rate-limiting" message.

3. **Cap the in-memory cache (adds to Task 2 Step 1).** `const MAX_CACHE_ENTRIES = 500;`
   with FIFO eviction (`cache.delete(cache.keys().next().value)`) before each `cache.set`,
   so a stream of unique queries can't grow the Map without bound.

4. **Guard against stale fetch responses (adds to Task 5).** `Catalog.tsx` keeps a
   `fetchGenRef` (`useRef(0)`); `fetchGeometry` captures `const gen = ++fetchGenRef.current`
   at the start and ignores its own response if `fetchGenRef.current !== gen`;
   `openAdd`/`openEdit`/`closeModal` bump `fetchGenRef.current` and reset `fetchingGeo`.
   Prevents an in-flight fetch from populating a different asset's modal after open/close.

Also applied during implementation (build gate): `@types/leaflet` was added as a dev
dependency — without it, `import L from "leaflet"` trips `TS7016` under `strict` and fails
`next build`.
