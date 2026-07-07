# SG / MY Infrastructure Catalog

A small CRUD web app cataloguing **publicly known** categories of critical
infrastructure in Singapore, Malaysia, and Indonesia. Educational portfolio
project. (The project name predates the Indonesia entries, which now appear in
the seed data and country filter.)

## What it is (and isn't)

This is a public reference catalogue of well-known facilities (airports,
seaports, power, water, telecom, rail, publicly-acknowledged bases) at a
**general city/region level**.

It intentionally does **not** contain: named individuals,
source-reliability/confidence grading, or any link-analysis / graph export. It
is not an intelligence or targeting tool. Assets may carry an optional GeoJSON
geometry — approximate point/line/area centroids used only to render the
overview map.

## Stack

- Next.js 14 (App Router) + TypeScript
- SQLite (`better-sqlite3`) — server-side persistence in `data/catalog.db`
- Leaflet (via `react-leaflet`) for the map view, with OpenStreetMap tiles
- Plain CSS, no component/UI framework

## Run

```bash
npm install
npm run dev
# open http://localhost:3000
```

The database file `data/catalog.db` is created and seeded automatically on
first run. It survives restarts; delete it to reseed from scratch.

## Features

- Create / read / update / delete assets
- Filter by country, type, class; full-text search; sort
- Criticality rating (1–5)
- Optional GeoJSON geometry per asset (Point / LineString / Polygon), rendered
  on a toggleable Leaflet map
- Simplified JSON export at `/api/export`

## API

| Method | Path              | Purpose                          |
|--------|-------------------|----------------------------------|
| GET    | `/api/assets`     | list (filters: country/type/category/q/sort) |
| POST   | `/api/assets`     | create                           |
| GET    | `/api/assets/:id` | read one                         |
| PUT    | `/api/assets/:id` | update                           |
| DELETE | `/api/assets/:id` | delete                           |
| GET    | `/api/export`     | download simplified JSON         |
