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
