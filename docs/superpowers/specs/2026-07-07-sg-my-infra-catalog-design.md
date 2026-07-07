# SG/MY Public Infrastructure Catalog — Design

Date: 2026-07-07

## Purpose

A small CRUD web app cataloguing **publicly known categories** of critical
infrastructure in Singapore and Malaysia (civilian and military-class, at a
general/public level). Educational portfolio project. Persistence via a
server-side SQLite database (beyond browser localStorage).

## Scope

This app is a public reference catalogue of well-known, publicly documented
facilities. As of the 2026-07-07 geometry-fetch feature it stores real map
geometry (including precise area polygons) fetched from OpenStreetMap; the earlier
"city/region text only / no precise coordinates" guardrail no longer applies. See
`2026-07-07-fetch-osm-area-geometry-design.md`.

## Stack

- Next.js 14 (App Router) + TypeScript.
- SQLite via `better-sqlite3` (file `data/catalog.db`).
- Server-side API routes for all CRUD.
- Plain CSS (no external UI deps). Local-only run; deploy optional/later.

## Data model — `assets` table

| field        | type   | notes                                              |
|--------------|--------|----------------------------------------------------|
| id           | INTEGER PK | autoincrement                                  |
| name         | TEXT   | e.g. "Changi Airport"                              |
| type         | TEXT   | airport / seaport / power / water / telecom / rail / military-base |
| country      | TEXT   | "Singapore" or "Malaysia"                          |
| category     | TEXT   | "Civilian" or "Military"                           |
| location     | TEXT   | general area only, e.g. "Changi, East Region"      |
| criticality  | INTEGER| 1–5 (public/subjective importance rating)          |
| source_url   | TEXT   | public reference link (Wikipedia/official site)    |
| notes        | TEXT   | free text                                          |
| tags         | TEXT   | comma-separated                                    |
| created_at   | TEXT   | ISO timestamp                                      |
| updated_at   | TEXT   | ISO timestamp                                      |

## API

- `GET  /api/assets` — list, supports query filters: `country`, `type`,
  `category`, `q` (name search), `sort`.
- `POST /api/assets` — create.
- `GET  /api/assets/:id` — read one.
- `PUT  /api/assets/:id` — update.
- `DELETE /api/assets/:id` — delete.
- `GET  /api/export` — download all rows as a simplified JSON array
  (plain fields, no graph/Cypher format).

## UI (single page)

- Header + "Add asset" button (opens modal form).
- Filter bar: country, type, category dropdowns + text search + sort select.
- Table of assets with inline Edit / Delete actions.
- Criticality shown as a small 1–5 badge.
- "Export JSON" button hits `/api/export`.
- Empty + loading states.

## Seed data

~12–15 well-known public sites across SG & MY (Changi Airport, Tuas Port,
Marina Bay water/PUB facilities, KLIA, Port Klang, Bakun/Tuas power, telco
exchanges, MRT/KTM rail, publicly acknowledged bases such as Paya Lebar /
Butterworth as *category* entries). All from public knowledge, city-level only.

## Testing / verification

- Manual CRUD smoke test through the running app.
- Verify DB file persists across restarts.
- Verify export returns valid JSON.

## Out of scope (YAGNI)

Auth, multi-user, maps, real-time OSINT ingestion, deployment automation.
