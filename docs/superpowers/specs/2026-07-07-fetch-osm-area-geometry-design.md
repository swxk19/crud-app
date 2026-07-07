# Design: Fetch area geometry from OpenStreetMap

**Date:** 2026-07-07
**Status:** Approved for implementation planning

## Problem

Entities in the catalogue almost all carry a `Point` geometry, so the map shows
only dots. The `geojson` field and the renderer already *support* polygons, but
there is no data and no easy way to give an entity a real **area**. We want a way
to pull real geometry from the internet and consolidate it into each entity's
`geojson`.

## Goal

Add an on-demand **"Fetch geometry from OpenStreetMap"** action to the Add/Edit
modal. It queries OpenStreetMap (Nominatim) server-side for the entity, presents
matching candidates, and — on the user's selection — fills the existing `geojson`
field with the returned geometry (**exact**, as OSM provides it: Point / LineString
/ Polygon / MultiPolygon). The user reviews and saves as normal.

### Non-goals

- No bulk / automatic enrichment of the ~90 seed entities. Enrichment is manual,
  one entity at a time, through the modal.
- No new drawing/editing UI for hand-authoring geometry.
- No geometry simplification or bounding-box reduction — geometry is stored exactly
  as OSM returns it (explicit decision).

## Decisions log (from brainstorming + design review)

| # | Decision | Rationale |
|---|----------|-----------|
| D1 | Source = OpenStreetMap **Nominatim** `search` with `polygon_geojson=1` | Free, no key, returns GeoJSON geometry directly, matches the OSM tiles the map already uses. |
| D2 | Trigger = **on-demand button** in the Add/Edit modal (not batch/bulk) | User reviews each match before saving; keeps the app self-contained. |
| D3 | Store **exact geometry** as returned (incl. MultiPolygon) | User's choice; most accurate. Requires MultiPolygon rendering support. |
| D4 | Fetch enabled for **all types incl. `military-base`** | Data is public OSM; guardrail being removed (see below). One row affected: Lumut Naval Base. |
| D5 | Fetch **overwrites the textarea only**, never the saved record | User must click Save; nothing is lost on a mis-fetch. |
| D6 | Show a **candidate picker** (`limit=5`), not blind top-hit | Verified live: `q=Changi Airport&limit=1` returns the *railway station*, not the airport. |
| D7 | Enriched polygons keep a **labelled centroid pin** + `fitBounds` `maxZoom` clamp | Preserves the name label; prevents a big admin-boundary match from zooming the map out to a whole state. |
| D8 | `/api/export` **includes `geojson`** + a top-level ODbL attribution field | Guardrail removed; redistributing OSM geometry requires attribution. |
| D9 | **Remove the project's editorial guardrails** (docs + UI + old spec) | User request; makes the code and docs internally consistent with the feature. |

## Architecture

Preserves the existing request flow (`Catalog.tsx` → `/api/*` → `lib/*` → SQLite)
and the route conventions in CLAUDE.md (`export const dynamic = "force-dynamic"`
on every `app/api/` route).

### 1. Server route — `GET /api/geocode`

New file `app/api/geocode/route.ts`, `export const dynamic = "force-dynamic"`.
Acts as a thin, hardened proxy to Nominatim (server-side is required: CORS, the
mandatory identifying `User-Agent`, and shared rate-limit compliance).

**Query params:** `name` (required), `country`, `lon`, `lat` (optional — the
entity's existing point, for result biasing).

> **Amended 2026-07-07 (post-verification):** `location` is no longer part of the
> Nominatim query. Appending each asset's compound location (e.g. "Kent Ridge, West
> Region") over-constrained the free-text search — the flagship "National University
> of Singapore" lookup returned **0** results, while name+country alone returns the
> university polygon. The `viewbox` (from the entity's point) already supplies the
> location bias. The route still tolerates a `location` param but ignores it.

**Behaviour:**

1. If `name` is empty → `400 { error: "name is required" }`.
2. Build the URL with `new URL(...)` + `searchParams.set(...)` (never string
   concatenation — user text must not be able to inject/override params):
   ```
   https://nominatim.openstreetmap.org/search
     ?q=<name>
     &countrycodes=<sg|my|id>     // omitted if country not in the whitelist map
     &polygon_geojson=1
     &format=jsonv2
     &limit=5
     &addressdetails=0
     [&viewbox=x1,y1,x2,y2]       // lon,lat,lon,lat — a small box around lon/lat
   ```
   - Country → ISO map: `{ Singapore: "sg", Malaysia: "my", Indonesia: "id" }`.
     Unknown/absent country → omit `countrycodes` entirely.
   - `viewbox` **soft-biases** results toward the existing point. **Do not** set
     `bounded=1` (it would hard-filter and could drop the only correct match). Box =
     ~±0.15° around `lon,lat`, corners ordered `x1,y1,x2,y2` = `lon,lat,lon,lat`.
3. Fetch with an `AbortController` timeout (~7 s) and a descriptive `User-Agent`
   header (e.g. `sg-my-infra-catalog/1.0 (educational project; <contact>)`).
4. Response handling:
   - Non-2xx (esp. 403/429) or non-JSON `content-type` → `502 { error: "OpenStreetMap
     is rate-limiting or unavailable, try again shortly." }`.
   - Empty array `[]` → `200 { candidates: [] }` (distinct from an error — "no match").
   - Otherwise → `200 { candidates: [...] }`, each candidate:
     `{ display_name, osm_type, category, type, geojson }` (the bare GeoJSON geometry
     from Nominatim's `geojson` field — verified present with `polygon_geojson=1`).

**Rate-limit + cache (Nominatim usage policy):**
- Serialize outbound requests to **≤ 1 request/second** (a module-level promise chain
  / simple timestamp gate — the proxy shares one server IP across all users).
- **In-memory cache** keyed by the normalized query (`name|country`,
  lower-cased/trimmed), storing the candidate list. TTL ~24 h. Cache hits skip the
  outbound call and the throttle. Capped with FIFO eviction (500 entries) so a stream
  of unique queries can't grow it without bound. Caught upstream errors are logged
  (`console.error`) before returning the generic 502 message.

### 2. Client UX — Add/Edit modal (`app/Catalog.tsx`)

Beside the GeoJSON textarea ([Catalog.tsx:349-357](../../../app/Catalog.tsx#L349-L357)):

- **Button:** "Fetch geometry from OpenStreetMap". Disabled when `form.name` is empty
  or a fetch is in flight (prevents double-click). Shows "Fetching…" while loading.
- **On click:** derive `lon,lat` from the current `form.geojson` if it parses to a
  point-ish geometry (use its first coordinate / bbox center); call
  `/api/geocode?name=…&country=…[&lon=&lat=]`. A generation counter guards against a
  stale in-flight response landing in a different asset's modal after open/close.
- **Candidates:** render the returned list inline (name + a small
  `osm_type · category · type` line so a station-vs-airport mismatch is visible).
  Clicking a candidate writes `JSON.stringify(candidate.geojson)` into the textarea
  and collapses the list. The user then reviews and Saves.
- **Empty / error:** inline status message ("No OpenStreetMap match found." /
  the route's error text). Textarea unchanged.
- **Attribution caption** under the field: "Geometry © OpenStreetMap contributors
  (ODbL)".
- New local state only (candidates, fetch-loading, fetch-status); no change to the
  existing submit flow. Enabled for all types including `military-base` (D4).

### 3. Renderer — MultiPolygon support + safety (`app/MapView.tsx`)

The current manual `switch` on `geo.type`
([MapView.tsx:192-243](../../../app/MapView.tsx#L192-L243)) handles only
Point/Polygon/LineString and manually flips `[lon,lat]→[lat,lon]`. Replace the
non-Point branches with Leaflet's native `L.geoJSON(...)`, which accepts any GeoJSON
geometry (Point/LineString/Polygon/**MultiPolygon**/MultiLineString), consumes
`[lon,lat]` order itself, and exposes `.getBounds()`.

- Keep the existing custom divIcon pin+label for `Point` geometry (via a
  `pointToLayer` callback, or by branching Point out before `L.geoJSON`).
- For non-Point geometry: add the `L.geoJSON` layer styled by asset type (reuse
  `getMarkerColor`), bind the existing popup, bind the asset **name as a tooltip**,
  and add a **labelled centroid pin** at the layer's `getBounds().getCenter()` so the
  entity keeps its name label on the map (D7).
- **Layer lifecycle fix:** the current `instanceof`-based cleanup
  ([MapView.tsx:156-160](../../../app/MapView.tsx#L156-L160)) will not remove
  `L.GeoJSON` groups and would leak/duplicate on every re-render (the effect re-runs
  on filter/search/save). Replace with a single dedicated overlay
  `L.featureGroup().addTo(map)`; add all pins + geometry layers to it; call
  `overlay.clearLayers()` at the top of each update; compute bounds from
  `overlay.getBounds()`.
- **`fitBounds`** ([MapView.tsx:250](../../../app/MapView.tsx#L250)): add
  `{ maxZoom: 15, padding: [80,80] }` so a large admin-boundary match can't zoom the
  whole view out to a state/country.

No change needed to the Catalog "Geometry" column
([Catalog.tsx:259-266](../../../app/Catalog.tsx#L259-L266)) — it just prints
`geo.type` and will show "MultiPolygon" fine.

### 4. Validation + DB

- **`lib/validate.ts`:** add `"Indonesia"` to `COUNTRIES`. Without this, saving *any*
  Indonesia row fails (`validateAsset` runs on POST and PUT), which this feature makes
  load-bearing because `id` is a valid fetch country. Keep the three duplicated lists
  in sync per CLAUDE.md (only `validate.ts` needs the change here; `Catalog.tsx`
  already lists Indonesia; `MapView.tsx` maps are keyed by *type*, not country).
- `geojson` continues to be validated only as *parseable JSON* — MultiPolygon passes
  unchanged. No schema change; a fetched polygon replaces the point in the single
  `geojson` field.

### 5. Export (`app/api/export/route.ts`)

- Add each asset's `geojson` (parsed to an object, or `null`) to every exported record.
- Add a top-level `attribution` (or `licence`) field:
  `"Geometry © OpenStreetMap contributors, ODbL 1.0 (https://osm.org/copyright)"`.

## Guardrail removal (D9) — complete edit scope

The project's self-imposed *"public reference / not a targeting tool / general
city-region level / approximate centroids"* framing is removed for consistency with
this feature. Concretely:

- `README.md` — the "What it is (and isn't)" section (city/region-only, "not an
  intelligence or targeting tool", "approximate … centroids") and the geometry
  wording under Features.
- `CLAUDE.md` — the "public reference catalogue, not an intelligence/targeting tool"
  scope note and related guardrail references.
- `app/Catalog.tsx` — the header sub-text "General (city/region) locations only"
  ([Catalog.tsx:170-173](../../../app/Catalog.tsx#L170-L173)) and the form label /
  placeholder "Location (city / region)" / "e.g. Changi, East Region"
  ([Catalog.tsx:330](../../../app/Catalog.tsx#L330)).
- `docs/superpowers/specs/2026-07-07-sg-my-infra-catalog-design.md` — the
  "Explicit scope guardrails (non-negotiable)" section, including the "No precise
  coordinates — location is city/region text only" line, which this feature directly
  contradicts.

The underlying data is public OpenStreetMap geometry for well-known public sites, so
this is an editorial/scope change, not a new data-collection capability. The single
`military-base` row (Lumut Naval Base) receiving an exact boundary is an intentional,
recorded outcome of D4.

## Error handling summary

| Situation | Behaviour |
|-----------|-----------|
| `name` empty | Button disabled; route returns 400 if called directly. |
| No OSM match (`[]`) | Inline "No OpenStreetMap match found."; textarea unchanged. |
| Nominatim 403/429 | "OpenStreetMap is rate-limiting… try again shortly." |
| Timeout / network / non-JSON | Same friendly upstream-error message. |
| Wrong feature returned | User sees the candidate list and picks the right one (or none). |
| Abstract entity (grid/network) | Usually no polygon → no-match path; user may keep the point. |

## Files touched

- **New:** `app/api/geocode/route.ts`
- **Edit:** `app/Catalog.tsx`, `app/MapView.tsx`, `lib/validate.ts`,
  `app/api/export/route.ts`
- **Docs:** `README.md`, `CLAUDE.md`, and the old spec's guardrails section.

## Verification (manual — no test runner or linter)

Run `npm run dev`, then:

1. **Happy path (area):** Edit *National University of Singapore* → Fetch → pick the
   university candidate → confirm a Polygon fills the textarea → Save → Show Map →
   confirm the area renders with a centred name label, map not zoomed out excessively.
2. **Disambiguation:** Edit *Changi Airport* → Fetch → confirm multiple candidates
   appear and the airport (not the railway station) is selectable.
3. **MultiPolygon path:** pick an entity that resolves to an admin boundary → confirm
   it renders (exercises the `L.geoJSON` path) and `maxZoom` keeps the view sane.
4. **Indonesia write:** Edit any Indonesia row (e.g. *Soekarno-Hatta*) → Save →
   confirm it succeeds (validates the `validate.ts` fix).
5. **No-match:** Fetch for *PLN Power Grid* → confirm a clean "no match" message, no
   crash, textarea untouched.
6. **Re-render/leak:** toggle filters and the map a few times → confirm geometry
   doesn't duplicate or leave orphan layers.
7. **Export:** open `/api/export` → confirm valid JSON, `geojson` present per record,
   and the top-level attribution field.
