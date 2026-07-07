"use client";

import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

interface Asset {
  id: number;
  name: string;
  type: string;
  country: string;
  category: string;
  location: string;
  criticality: number;
  geojson: string | null;
}

const typeIcons: Record<string, string> = {
  airport: "✈️",
  seaport: "🚢",
  rail: "🚂",
  power: "⚡",
  water: "💧",
  telecom: "📡",
  hospital: "🏥",
  university: "🎓",
  landmark: "🏛️",
  industrial: "🏭",
  government: "🏢",
  technology: "💻",
  infrastructure: "🛣️",
  "military-base": "🎖️",
};

const typeColors: Record<string, string> = {
  airport: "#FF6B6B",
  seaport: "#4ECDC4",
  rail: "#95E1D3",
  power: "#FFE66D",
  water: "#95BDFF",
  telecom: "#C7CEEA",
  hospital: "#FF8B94",
  university: "#B5EAD7",
  landmark: "#FFB7B2",
  industrial: "#BAFFC9",
  government: "#DAD2E8",
  technology: "#A8D8EA",
  infrastructure: "#AA96DA",
  "military-base": "#FCBAD3",
};

function getMarkerColor(type: string): string {
  return typeColors[type] || "#999999";
}

function getMarkerIcon(type: string): string {
  return typeIcons[type] || "📍";
}

function createMarkerElement(asset: Asset): HTMLDivElement {
  const color = getMarkerColor(asset.type);

  const div = document.createElement("div");
  div.style.cssText = `
    display: flex;
    flex-direction: column;
    align-items: center;
    cursor: pointer;
  `;

  const marker = document.createElement("div");
  marker.style.cssText = `
    background: linear-gradient(135deg, ${color} 0%, ${adjustBrightness(color, -20)} 100%);
    width: 28px;
    height: 28px;
    border-radius: 50%;
    border: 2px solid white;
    box-shadow: 0 2px 6px rgba(0,0,0,0.3);
    display: flex;
    align-items: center;
    justify-content: center;
    position: relative;
    transition: all 0.2s;
  `;

  const criticalityDot = document.createElement("div");
  const critColor = getCriticalityColor(asset.criticality);
  criticalityDot.style.cssText = `
    width: 8px;
    height: 8px;
    background: ${critColor};
    border-radius: 50%;
    border: 1px solid white;
    position: absolute;
    bottom: -2px;
    right: -2px;
  `;

  marker.appendChild(criticalityDot);

  const label = document.createElement("div");
  label.style.cssText = `
    background: ${color};
    color: white;
    padding: 4px 8px;
    border-radius: 4px;
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
    margin-top: 4px;
    box-shadow: 0 2px 4px rgba(0,0,0,0.3);
    max-width: 140px;
    text-align: center;
    overflow: hidden;
    text-overflow: ellipsis;
  `;
  label.textContent = asset.name;

  div.appendChild(marker);
  div.appendChild(label);

  return div;
}

function getCriticalityColor(level: number): string {
  const colors = {
    1: "#6ee7b7",
    2: "#a3e635",
    3: "#fbbf24",
    4: "#fb923c",
    5: "#f87171",
  };
  return colors[level as keyof typeof colors] || "#999999";
}

function adjustBrightness(color: string, percent: number): string {
  const num = parseInt(color.replace("#", ""), 16);
  const amt = Math.round(2.55 * percent);
  const R = (num >> 16) + amt;
  const G = (num >> 8 & 0x00FF) + amt;
  const B = (num & 0x0000FF) + amt;
  return "#" + (
    0x1000000 + (R < 255 ? R < 1 ? 0 : R : 255) * 0x10000 +
    (G < 255 ? G < 1 ? 0 : G : 255) * 0x100 +
    (B < 255 ? B < 1 ? 0 : B : 255)
  ).toString(16).slice(1);
}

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

export default function MapView({ assets }: { assets: Asset[] }) {
  const [map, setMap] = useState<L.Map | null>(null);
  const overlayRef = useRef<L.FeatureGroup | null>(null);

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

  useEffect(() => {
    const container = document.getElementById("map");
    if (!container) return;

    const mapInstance = L.map(container).setView([3, 102], 5);

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
    }).addTo(mapInstance);

    setMap(mapInstance);

    return () => {
      mapInstance.remove();
    };
  }, []);

  return (
    <div>
      <div id="map" className="mapwrap" />
      <div className="map-legend">
        <div className="legend-title">Asset Types & Criticality</div>
        <div className="legend-grid">
          {Object.entries(typeColors).map(([type, color]) => (
            <div key={type} className="legend-item">
              <span className="legend-dot" style={{ backgroundColor: color }}></span>
              <span className="legend-label">{type}</span>
            </div>
          ))}
        </div>
        <div className="criticality-legend">
          <div style={{ marginTop: "12px", fontSize: "12px", color: "#999" }}>
            <strong>Criticality:</strong>
            <div style={{ marginTop: "4px", fontSize: "13px" }}>
              <span style={{ color: "#6ee7b7", marginRight: "8px" }}>●●●●●</span> Level 5
            </div>
            <div style={{ fontSize: "13px" }}>
              <span style={{ color: "#f87171", marginRight: "8px" }}>●○○○○</span> Level 1
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
