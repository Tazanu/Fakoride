/**
 * A map you move under a fixed pin, on a phone.
 *
 * The landmark list covers the places everybody names. It cannot cover a
 * compound behind a church in Bonduma, and a rider whose place is not in it
 * had no way to book at all. This is the way: drag the map until the pin in
 * the middle sits on the spot, and the screen around it names it from the
 * nearest landmark.
 *
 * The pin is drawn by the screen, not here — it never moves, the map does.
 * This only reports where the middle of the map is, each time it stops.
 *
 * The browser has its own, map-picker.web.tsx. Where the native map cannot
 * load — Expo Go — `canPickOnMap` is false and the screens do not offer it.
 */

import { useEffect, useRef } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import type { CameraRef } from "@maplibre/maplibre-react-native";
import { mapPalette } from "@/theme";
import { nativeMapLibre, useNativeFakoStyle } from "./map";
import type { LatLng } from "./map-frame";

export const canPickOnMap = nativeMapLibre !== null;

export type MapPickerProps = {
  /** Where the map opens. */
  start: LatLng;
  /** Somewhere to move to — "my location" — changed to send it there. */
  target?: LatLng | null;
  /** Close enough to tell one gate from the next. */
  zoom?: number;
  /** The middle of the map, each time it comes to rest. */
  onCentre: (at: LatLng) => void;
  style?: ViewStyle;
};

export function MapPicker({ start, target, zoom = 16.5, onCentre, style }: MapPickerProps) {
  const fako = useNativeFakoStyle();
  const camera = useRef<CameraRef>(null);

  useEffect(() => {
    if (target) camera.current?.easeTo({ center: [target.lng, target.lat], zoom, duration: 400 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.lat, target?.lng]);

  const lib = nativeMapLibre;
  if (!lib) return null;
  const { Camera, Map: MapView } = lib;

  return (
    <View style={[styles.box, style]}>
      {fako ? (
        <MapView
          style={StyleSheet.absoluteFill}
          mapStyle={fako}
          // Pan and zoom, nothing else: a tilted or turned map makes "the pin
          // is on my gate" harder to judge, not easier.
          touchRotate={false}
          touchPitch={false}
          logo={false}
          attribution={false}
          compass={false}
          scaleBar={false}
          onRegionDidChange={(e) => {
            const [lng, lat] = e.nativeEvent.center;
            onCentre({ lat, lng });
          }}
        >
          <Camera ref={camera} initialViewState={{ center: [start.lng, start.lat], zoom }} />
        </MapView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flex: 1, backgroundColor: mapPalette.ground, overflow: "hidden" },
});
