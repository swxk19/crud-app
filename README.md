# SG / MY Infrastructure Catalog

A small CRUD web app cataloguing **publicly known** categories of critical
infrastructure in Singapore, Malaysia, and Indonesia. Educational portfolio
project. (The project name predates the Indonesia entries, which now appear in
the seed data and country filter.)

## What it is

A public reference catalogue of well-known facilities (airports, seaports, power,
water, telecom, rail, publicly-acknowledged bases) across Singapore, Malaysia, and
Indonesia. Each asset can carry a GeoJSON geometry — a point or an area polygon —
which can be fetched on demand from OpenStreetMap and rendered on the overview map.

Geometry sourced from OpenStreetMap is © OpenStreetMap contributors, ODbL 1.0.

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
- GeoJSON geometry per asset (Point / LineString / Polygon / MultiPolygon),
  fetchable from OpenStreetMap and rendered on a toggleable Leaflet map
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
