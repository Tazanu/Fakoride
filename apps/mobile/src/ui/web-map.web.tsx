/**
 * The real map, in a browser.
 *
 * MapLibre React Native is native code and has no web build, so in a browser
 * the same map is drawn by MapLibre GL JS instead: the same 4.2 MB PMTiles
 * archive of Fako, the same style from `map-style.ts`, the same three marks.
 *
 * The archive is fetched once, whole, and read from memory. Asking for byte
 * ranges would be lighter, but Metro's dev server and a static host do not
 * all answer Range requests, and 4.2 MB once is a fair price for a map that
 * then never touches the network again.
 */

import "maplibre-gl/dist/maplibre-gl.css";
import maplibregl from "maplibre-gl";
import { PMTiles, Protocol, type RangeResponse, type Source } from "pmtiles";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Asset } from "expo-asset";
import { mapPalette, palette } from "@/theme";
import { frameView, type LatLng } from "./map-frame";
import { fakoStyle } from "./map-style";
import { ROUTE_CASING_PAINT, ROUTE_LAYOUT, ROUTE_LINE_PAINT, routeFeature } from "./route-style";
import type { WebMapProps } from "./web-map";

const c = palette("light");
const map = mapPalette;

/** The name the style's `pmtiles://` URL uses for the archive. */
export const KEY = "fako";

/** A PMTiles source over bytes already in memory. */
class MemorySource implements Source {
  constructor(private readonly bytes: ArrayBuffer) {}
  getKey(): string {
    return KEY;
  }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    return { data: this.bytes.slice(offset, offset + length) };
  }
}

/**
 * The archive, loaded and registered with MapLibre. Once per page, however
 * many screens mount a map.
 */
let ready: Promise<void> | null = null;
export function loadArchive(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      const asset = Asset.fromModule(require("../../assets/map/fako.pmtiles"));
      const response = await fetch(asset.uri);
      if (!response.ok) throw new Error(`map archive: HTTP ${response.status}`);
      const protocol = new Protocol();
      protocol.add(new PMTiles(new MemorySource(await response.arrayBuffer())));
      maplibregl.addProtocol("pmtiles", protocol.tile);
    })();
    // A failed load should be retried by the next screen, not remembered.
    ready.catch(() => {
      ready = null;
    });
  }
  return ready;
}

/** The ring round the rider's live dot: the pin's amber, faint. */
const RIDER_HALO = "rgba(217, 119, 6, 0.28)";

/** A marker's element, styled like the phone's. */
function dot(size: number, fill: string, ring: number, halo?: string): HTMLElement {
  const outer = document.createElement("div");
  if (halo) {
    Object.assign(outer.style, {
      width: "30px",
      height: "30px",
      borderRadius: "15px",
      background: halo,
      opacity: "0.9",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
    });
  }
  const inner = document.createElement("div");
  Object.assign(inner.style, {
    width: `${size}px`,
    height: `${size}px`,
    borderRadius: `${size / 2}px`,
    background: fill,
    border: `${ring}px solid ${c.card}`,
    boxSizing: "border-box",
  });
  if (!halo) return inner;
  outer.appendChild(inner);
  return outer;
}

export function WebMap({ height, here, driver, destination, rider, route, label, bottomInset, children }: WebMapProps) {
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<maplibregl.Map | null>(null);
  const marks = useRef<{ here?: maplibregl.Marker; driver?: maplibregl.Marker; destination?: maplibregl.Marker; rider?: maplibregl.Marker }>({});
  const [loaded, setLoaded] = useState(false);

  // Build the map once the archive is in.
  useEffect(() => {
    let alive = true;
    void loadArchive()
      .then(() => {
        if (!alive || !host.current) return;
        const start = frameView([]);
        const m = new maplibregl.Map({
          container: host.current,
          style: fakoStyle(KEY) as maplibregl.StyleSpecification,
          center: [start.centre.lng, start.centre.lat],
          zoom: start.zoom,
          // Orientation, not a thing to explore — as on the phone.
          interactive: false,
          attributionControl: false,
        });
        // OpenStreetMap's licence asks for the credit, so the browser shows
        // it — bottom left, lifted clear of the sheet that overlaps the map's
        // bottom edge, and away from the locate button on the right.
        m.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-left");
        const corner = host.current.querySelector<HTMLElement>(".maplibregl-ctrl-bottom-left");
        if (corner) corner.style.bottom = `${bottomInset}px`;
        m.on("load", () => {
          if (alive) setLoaded(true);
        });
        instance.current = m;
      })
      .catch((error: unknown) => {
        console.warn("[fako-ride] the browser map could not load", error);
      });
    return () => {
      alive = false;
      instance.current?.remove();
      instance.current = null;
      marks.current = {};
    };
  }, []);

  // Place the marks and frame them, every time what we know changes.
  const key = JSON.stringify([here, driver, destination, rider]);
  useEffect(() => {
    const m = instance.current;
    if (!m || !loaded) return;

    const place = (name: "here" | "driver" | "destination" | "rider", at: LatLng | null | undefined, make: () => HTMLElement) => {
      const existing = marks.current[name];
      if (!at) {
        existing?.remove();
        delete marks.current[name];
        return;
      }
      if (existing) existing.setLngLat([at.lng, at.lat]);
      else marks.current[name] = new maplibregl.Marker({ element: make() }).setLngLat([at.lng, at.lat]).addTo(m);
    };
    // Destination first so her own dot always sits on top.
    place("destination", destination, () => dot(16, map.pin, 3));
    place("driver", driver, () => dot(18, map.route, 3));
    place("here", here, () => dot(14, map.route, 2.5, map.here));
    // The rider he is fetching, live: amber like her pickup pin, in a ring so
    // it reads as a person who can move rather than a place.
    place("rider", rider, () => dot(14, map.pin, 2.5, RIDER_HALO));

    const view = frameView([here, driver, destination, rider].filter(Boolean) as LatLng[]);
    m.easeTo({ center: [view.centre.lng, view.centre.lat], zoom: view.zoom, duration: 450 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, loaded]);

  // The road, under the pins (markers are DOM, so any layer is beneath them).
  const routeKey = route && route.length >= 2 ? JSON.stringify(route) : "";
  useEffect(() => {
    const m = instance.current;
    if (!m || !loaded) return;
    const source = m.getSource("route") as maplibregl.GeoJSONSource | undefined;
    if (!route || route.length < 2) {
      if (m.getLayer("route-line")) m.removeLayer("route-line");
      if (m.getLayer("route-casing")) m.removeLayer("route-casing");
      if (source) m.removeSource("route");
      return;
    }
    const data = routeFeature(route);
    if (source) {
      source.setData(data);
      return;
    }
    m.addSource("route", { type: "geojson", data });
    m.addLayer({ id: "route-casing", type: "line", source: "route", layout: ROUTE_LAYOUT, paint: ROUTE_CASING_PAINT });
    m.addLayer({ id: "route-line", type: "line", source: "route", layout: ROUTE_LAYOUT, paint: ROUTE_LINE_PAINT });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey, loaded]);

  return (
    <View style={[styles.map, { height }]} accessible accessibilityLabel={label}>
      <div ref={host} style={{ position: "absolute", inset: 0 }} />
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  map: { backgroundColor: map.ground, overflow: "hidden" },
});
