"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const MapView = dynamic(() => import("./MapView"), { ssr: false });

const TYPES = ["airport", "seaport", "power", "water", "telecom", "rail", "military-base", "hospital", "university", "landmark", "industrial", "government", "technology", "infrastructure"] as const;
const COUNTRIES = ["Singapore", "Malaysia", "Indonesia"] as const;
const CATEGORIES = ["Civilian", "Military"] as const;

interface Asset {
  id: number;
  name: string;
  type: string;
  country: string;
  category: string;
  location: string;
  criticality: number;
  source_url: string;
  notes: string;
  tags: string;
  geojson: string | null;
  created_at: string;
  updated_at: string;
}

interface GeoCandidate {
  display_name: string;
  osm_type: string;
  category: string;
  type: string;
  geojson: unknown;
}

type FormState = Omit<Asset, "id" | "created_at" | "updated_at">;

const EMPTY_FORM: FormState = {
  name: "",
  type: "airport",
  country: "Singapore",
  category: "Civilian",
  location: "",
  criticality: 3,
  source_url: "",
  notes: "",
  tags: "",
  geojson: null,
};

export default function Catalog() {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // filters
  const [country, setCountry] = useState("");
  const [type, setType] = useState("");
  const [category, setCategory] = useState("");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState("name");

  // modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  // geometry fetch
  const [geoCandidates, setGeoCandidates] = useState<GeoCandidate[]>([]);
  const [fetchingGeo, setFetchingGeo] = useState(false);
  const [geoStatus, setGeoStatus] = useState<string | null>(null);
  const fetchGenRef = useRef(0);

  // map
  const [showMap, setShowMap] = useState(false);

  const queryString = useMemo(() => {
    const sp = new URLSearchParams();
    if (country) sp.set("country", country);
    if (type) sp.set("type", type);
    if (category) sp.set("category", category);
    if (q) sp.set("q", q);
    if (sort) sp.set("sort", sort);
    return sp.toString();
  }, [country, type, category, q, sort]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/assets?${queryString}`);
      if (!res.ok) throw new Error(`request failed (${res.status})`);
      const data = await res.json();
      setAssets(data.assets);
    } catch (e) {
      setError(e instanceof Error ? e.message : "failed to load");
    } finally {
      setLoading(false);
    }
  }, [queryString]);

  useEffect(() => {
    load();
  }, [load]);

  function openAdd() {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFormErrors([]);
    setGeoCandidates([]);
    setGeoStatus(null);
    fetchGenRef.current++;
    setFetchingGeo(false);
    setModalOpen(true);
  }

  function openEdit(a: Asset) {
    setEditingId(a.id);
    setForm({
      name: a.name,
      type: a.type,
      country: a.country,
      category: a.category,
      location: a.location,
      criticality: a.criticality,
      source_url: a.source_url,
      notes: a.notes,
      tags: a.tags,
      geojson: a.geojson,
    });
    setFormErrors([]);
    setGeoCandidates([]);
    setGeoStatus(null);
    fetchGenRef.current++;
    setFetchingGeo(false);
    setModalOpen(true);
  }

  function closeModal() {
    if (saving) return;
    setGeoCandidates([]);
    setGeoStatus(null);
    fetchGenRef.current++;
    setFetchingGeo(false);
    setModalOpen(false);
  }

  async function submitForm(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormErrors([]);
    try {
      const url = editingId ? `/api/assets/${editingId}` : "/api/assets";
      const method = editingId ? "PUT" : "POST";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (!res.ok) {
        setFormErrors(data.details ?? [data.error ?? "save failed"]);
        return;
      }
      setModalOpen(false);
      await load();
    } catch {
      setFormErrors(["network error while saving"]);
    } finally {
      setSaving(false);
    }
  }

  async function remove(a: Asset) {
    if (!confirm(`Delete "${a.name}"?`)) return;
    const res = await fetch(`/api/assets/${a.id}`, { method: "DELETE" });
    if (res.ok) await load();
    else alert("delete failed");
  }

  function resetFilters() {
    setCountry("");
    setType("");
    setCategory("");
    setQ("");
    setSort("name");
  }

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
    const gen = ++fetchGenRef.current;
    setFetchingGeo(true);
    setGeoStatus(null);
    setGeoCandidates([]);
    try {
      const sp = new URLSearchParams();
      sp.set("name", form.name);
      sp.set("country", form.country);
      const c = pointCentroid(form.geojson);
      if (c) {
        sp.set("lon", String(c.lon));
        sp.set("lat", String(c.lat));
      }
      const res = await fetch(`/api/geocode?${sp.toString()}`);
      const data = await res.json();
      if (fetchGenRef.current !== gen) return; // modal changed since this fetch started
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
      if (fetchGenRef.current === gen) setGeoStatus("network error while fetching geometry");
    } finally {
      if (fetchGenRef.current === gen) setFetchingGeo(false);
    }
  }

  function chooseGeoCandidate(c: GeoCandidate) {
    setForm((f) => ({ ...f, geojson: JSON.stringify(c.geojson) }));
    setGeoCandidates([]);
    setGeoStatus(`Using: ${c.display_name}`);
  }

  return (
    <main className="wrap">
      <header className="topbar">
        <div>
          <h1>SG / MY Infrastructure Catalog</h1>
          <p className="sub">
            Public reference of Singapore, Malaysia &amp; Indonesia infrastructure,
            with map geometry sourced from OpenStreetMap.
          </p>
        </div>
        <div className="actions">
          <button className={`btn ${showMap ? "primary" : "ghost"}`} onClick={() => setShowMap(!showMap)}>
            {showMap ? "Hide Map" : "Show Map"}
          </button>
          <a className="btn ghost" href="/api/export">Export JSON</a>
          <button className="btn primary" onClick={openAdd}>+ Add asset</button>
        </div>
      </header>

      <section className="filters">
        <input
          className="search"
          placeholder="Search name, location, tags…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select value={country} onChange={(e) => setCountry(e.target.value)}>
          <option value="">All countries</option>
          {COUNTRIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>
          {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All classes</option>
          {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="name">Sort: Name</option>
          <option value="criticality">Sort: Criticality</option>
          <option value="country">Sort: Country</option>
          <option value="type">Sort: Type</option>
          <option value="newest">Sort: Newest</option>
        </select>
        <button className="btn ghost" onClick={resetFilters}>Reset</button>
      </section>

      {showMap && <MapView assets={assets} />}

      {error && <div className="banner error">Error: {error}</div>}

      {loading ? (
        <div className="banner">Loading…</div>
      ) : assets.length === 0 ? (
        <div className="empty">
          <p>No assets match your filters.</p>
          <button className="btn primary" onClick={openAdd}>+ Add the first one</button>
        </div>
      ) : (
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Type</th>
                <th>Country</th>
                <th>Class</th>
                <th>Location</th>
                <th>Geometry</th>
                <th>Criticality</th>
                <th>Tags</th>
                <th className="right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {assets.map((a) => (
                <tr key={a.id}>
                  <td>
                    <div className="name">{a.name}</div>
                    {a.source_url && (
                      <a className="srclink" href={a.source_url} target="_blank" rel="noreferrer">
                        source ↗
                      </a>
                    )}
                  </td>
                  <td><span className="chip">{a.type}</span></td>
                  <td>{a.country}</td>
                  <td>
                    <span className={`chip ${a.category === "Military" ? "mil" : "civ"}`}>
                      {a.category}
                    </span>
                  </td>
                  <td>{a.location || "—"}</td>
                  <td>{a.geojson ? (() => {
                    try {
                      const geo = JSON.parse(a.geojson);
                      return <span className="chip">{geo.type}</span>;
                    } catch {
                      return "—";
                    }
                  })() : "—"}</td>
                  <td><CriticalityBadge level={a.criticality} /></td>
                  <td className="tags">
                    {a.tags
                      ? a.tags.split(",").map((t) => t.trim()).filter(Boolean).map((t) => (
                          <span key={t} className="tag">{t}</span>
                        ))
                      : "—"}
                  </td>
                  <td className="right">
                    <button className="btn small" onClick={() => openEdit(a)}>Edit</button>
                    <button className="btn small danger" onClick={() => remove(a)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="count">{assets.length} asset{assets.length === 1 ? "" : "s"} shown</p>

      {modalOpen && (
        <div className="overlay" onClick={closeModal}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>{editingId ? "Edit asset" : "Add asset"}</h2>
            {formErrors.length > 0 && (
              <ul className="formerrors">
                {formErrors.map((e) => <li key={e}>{e}</li>)}
              </ul>
            )}
            <form onSubmit={submitForm}>
              <label>
                Name
                <input
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  required
                />
              </label>

              <div className="row">
                <label>
                  Type
                  <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                    {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </label>
                <label>
                  Country
                  <select value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })}>
                    {COUNTRIES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </label>
                <label>
                  Class
                  <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                    {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </label>
              </div>

              <div className="row">
                <label className="grow">
                  Location
                  <input
                    value={form.location}
                    onChange={(e) => setForm({ ...form, location: e.target.value })}
                    placeholder="e.g. Changi, East Region"
                  />
                </label>
                <label>
                  Criticality (1–5)
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={form.criticality}
                    onChange={(e) => setForm({ ...form, criticality: Number(e.target.value) })}
                  />
                </label>
              </div>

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

              <label>
                Source URL
                <input
                  value={form.source_url}
                  onChange={(e) => setForm({ ...form, source_url: e.target.value })}
                  placeholder="https://…"
                />
              </label>

              <label>
                Tags (comma-separated)
                <input
                  value={form.tags}
                  onChange={(e) => setForm({ ...form, tags: e.target.value })}
                  placeholder="transport, hub"
                />
              </label>

              <label>
                Notes
                <textarea
                  rows={3}
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                />
              </label>

              <div className="modal-actions">
                <button type="button" className="btn ghost" onClick={closeModal} disabled={saving}>
                  Cancel
                </button>
                <button type="submit" className="btn primary" disabled={saving}>
                  {saving ? "Saving…" : editingId ? "Save changes" : "Create"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </main>
  );
}

function CriticalityBadge({ level }: { level: number }) {
  const clamped = Math.max(1, Math.min(5, level));
  return (
    <span className={`crit crit-${clamped}`} title={`Criticality ${clamped}/5`}>
      {"●".repeat(clamped)}
      <span className="crit-dim">{"●".repeat(5 - clamped)}</span>
    </span>
  );
}
