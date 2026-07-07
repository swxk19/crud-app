# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A single-page CRUD app cataloguing publicly-known infrastructure across Singapore,
Malaysia, and Indonesia (airports, ports, power, water, telecom, rail, etc.).
Educational portfolio project. Positioned as a *public reference catalogue*, not an
intelligence/targeting tool — keep new data to well-known, publicly-documented
civilian/public sites (see `README.md` and `docs/superpowers/specs/` for the stated
scope guardrails).

## Commands

```bash
npm install
npm run dev      # dev server at http://localhost:3000
npm run build    # production build
npm run start    # serve the production build
```

There is **no test runner and no linter configured** — `package.json` has only
`dev`/`build`/`start`. Verification is manual: run the app, exercise CRUD, confirm
`/api/export` returns valid JSON. Do not invent `npm test`/`npm run lint` commands.

## Architecture

Next.js 14 App Router + TypeScript, server-side SQLite via `better-sqlite3`, plain CSS.

**Request flow:** `app/page.tsx` → `app/Catalog.tsx` (one large `"use client"`
component holding *all* UI state: filters, modal form, map toggle) → calls the
`/api/assets*` routes → `lib/db.ts` query helpers → SQLite. `app/MapView.tsx` is
imported via `next/dynamic` with `ssr: false` because Leaflet touches `window`.

**Database (`lib/db.ts`):** A single lazy connection (`getDb()`) opens/creates
`data/catalog.db` (WAL mode) on first request and creates the `assets` table.
It seeds from `lib/seed.ts` **only when the table is empty**, so restarts preserve
user edits. To reseed from scratch, delete `data/catalog.db` (and its `-wal`/`-shm`
files). The DB files are gitignored.

**Native-module constraint:** `better-sqlite3` is a native addon and must stay out
of the bundle — this is why `next.config.mjs` lists it under
`serverComponentsExternalPackages`, and why every route under `app/api/` sets
`export const dynamic = "force-dynamic"` (they hit the DB at request time and must
not be statically evaluated at build).

**Validation (`lib/validate.ts`):** Single gate for all writes — both `POST` and
`PUT` run `validateAsset()` before touching the DB. It trims strings, coerces/rounds
`criticality`, defaults it to 3, and enforces that `type`/`country`/`category` are in
its allow-lists. `geojson` is validated only as *parseable JSON* (no schema check),
stored as a raw text string, nullable.

**Sorting is whitelisted:** `listAssets` maps the `sort` param through the `SORTABLE`
record rather than interpolating it — this is deliberate (ORDER BY can't be
parameterized). All `WHERE` filter values *are* parameterized. Preserve this pattern
when adding filters or sort options.

## Gotchas when editing

- **The type/country/category lists are duplicated in three places** and must be kept
  in sync manually: `lib/validate.ts` (`TYPES`/`COUNTRIES`/`CATEGORIES`),
  `app/Catalog.tsx` (its own local copies for the dropdowns), and `app/MapView.tsx`
  (`typeIcons` + `typeColors` maps keyed by type). Adding a new asset type means
  editing all of them.

- **Known divergence — Indonesia:** `lib/seed.ts` and the `Catalog.tsx` dropdown both
  include `"Indonesia"`, but `lib/validate.ts` `COUNTRIES` only allows
  `["Singapore", "Malaysia"]`. Result: seeded Indonesia rows display fine, but
  creating or updating (`POST`/`PUT`) any Indonesia asset **fails validation**. If you
  touch country handling, add `"Indonesia"` to `validate.ts` to reconcile this.

- **GeoJSON coordinate order:** GeoJSON stores `[lon, lat]`; Leaflet expects
  `[lat, lon]`. `MapView.tsx` flips them on render. Keep coordinates as `[lon, lat]`
  in seed/stored data.

- **Path alias:** imports use `@/*` → repo root (see `tsconfig.json`), e.g.
  `@/lib/db`.
