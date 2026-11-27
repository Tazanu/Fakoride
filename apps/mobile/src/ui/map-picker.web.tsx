/**
 * A map you move under a fixed pin, in a browser.
 *
 * The same job as map-picker.tsx, drawn by MapLibre GL JS from the same Fako
 * archive and style as the browser's other maps (see web-map.web.tsx). It only
 * reports where the middle of the map is each time it stops moving; the pin
 * itself belongs to the screen.
 */

import "maplibre-gl/dist/maplibre-gl.css";
import maplibregl from "maplibre-gl";
import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { mapPalette } from "@/theme";
import type { LatLng } from "./map-frame";
import type { MapPickerProps } from "./map-picker";
import { fakoStyle } from "./map-style";
import { KEY, loadArchive } from "./web-map.web";

export const canPickOnMap = true;

export function MapPicker({ start, target, zoom = 16.5, onCentre, style }: MapPickerProps) {
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<maplibregl.Map | null>(null);
  // The newest callback, without rebuilding the map every render.
  const report = useRef(onCentre);
  report.current = onCentre;

  useEffect(() => {
    let alive = true;
    void loadArchive()
      .then(() => {
        if (!alive || !host.current) return;
        const m = new maplibregl.Map({
          container: host.current,
          style: fakoStyle(KEY) as maplibregl.StyleSpecification,
          center: [start.lng, start.lat],
          zoom,
          // Pan and zoom only. A turned or tilted map makes it harder, not
          // easier, to say whether the pin is on her gate.
          dragRotate: false,
          pitchWithRotate: false,
          attributionControl: false,
        });
        m.touchZoomRotate.disableRotation();
        m.addControl(new maplibregl.AttributionControl({ compact: true }), "top-right");
        const tell = () => {
          const c = m.getCenter();
          report.current({ lat: c.lat, lng: c.lng } satisfies LatLng);
        };
        m.on("moveend", tell);
        m.on("load", tell);
        instance.current = m;
      })
      .catch((error: unknown) => {
        console.warn("[fako-ride] the picker map could not load", error);
      });
    return () => {
      alive = false;
      instance.current?.remove();
      instance.current = null;
    };
    // Built once; `start` is only where it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (target) instance.current?.easeTo({ center: [target.lng, target.lat], zoom, duration: 400 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.lat, target?.lng]);

  return (
    <View style={[styles.box, style]}>
      <div ref={host} style={{ position: "absolute", inset: 0 }} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flex: 1, backgroundColor: mapPalette.ground, overflow: "hidden" },
});
