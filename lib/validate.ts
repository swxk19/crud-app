import type { AssetInput } from "./db";

export const TYPES = [
  "airport",
  "seaport",
  "power",
  "water",
  "telecom",
  "rail",
  "military-base",
  "hospital",
  "university",
  "landmark",
  "industrial",
  "government",
  "technology",
  "infrastructure",
] as const;

export const COUNTRIES = ["Singapore", "Malaysia", "Indonesia"] as const;
export const CATEGORIES = ["Civilian", "Military"] as const;

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  value?: AssetInput;
}

function asString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export function validateAsset(body: unknown): ValidationResult {
  const errors: string[] = [];
  const b = (body ?? {}) as Record<string, unknown>;

  const name = asString(b.name);
  const type = asString(b.type);
  const country = asString(b.country);
  const category = asString(b.category);
  const location = asString(b.location);
  const source_url = asString(b.source_url);
  const notes = asString(b.notes);
  const tags = asString(b.tags);

  let criticality = Number(b.criticality);
  if (!Number.isFinite(criticality)) criticality = 3;
  criticality = Math.round(criticality);

  let geojson: string | null = null;
  if (b.geojson !== null && b.geojson !== undefined) {
    const geojsonStr = asString(b.geojson);
    if (geojsonStr) {
      try {
        JSON.parse(geojsonStr);
        geojson = geojsonStr;
      } catch {
        errors.push("geojson must be valid JSON");
      }
    }
  }

  if (!name) errors.push("name is required");
  if (!TYPES.includes(type as (typeof TYPES)[number])) errors.push(`type must be one of: ${TYPES.join(", ")}`);
  if (!COUNTRIES.includes(country as (typeof COUNTRIES)[number])) errors.push(`country must be one of: ${COUNTRIES.join(", ")}`);
  if (!CATEGORIES.includes(category as (typeof CATEGORIES)[number])) errors.push(`category must be one of: ${CATEGORIES.join(", ")}`);
  if (criticality < 1 || criticality > 5) errors.push("criticality must be between 1 and 5");
  if (source_url && !/^https?:\/\//i.test(source_url)) errors.push("source_url must start with http:// or https://");

  if (errors.length) return { ok: false, errors };

  return {
    ok: true,
    errors: [],
    value: { name, type, country, category, location, criticality, source_url, notes, tags, geojson },
  };
}
