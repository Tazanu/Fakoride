/**
 * The map panel, and the sheet that sits over it.
 *
 * Every screen in the rider design is the same two pieces: a map filling the
 * top, and a rounded sheet pulled up over its bottom edge so the two overlap.
 * That overlap is the whole trick — it says the sheet belongs to the map rather
 * than following it down the page — so it lives here once instead of being
 * re-derived with a different negative margin on each screen.
 *
 * **Two maps, one component.** In an installed build this is OpenStreetMap,
 * drawn by MapLibre out of a single 4.2 MB PMTiles archive holding the whole of
 * Fako Division, Idenau to Muyuka, down to zoom 14 (scripts/build-map.mjs
 * makes it; `npm run map:build` refreshes it). The archive ships inside the app, so the map
 * costs nothing to load, bills nobody per view, and works with no signal on the
 * Soppo climb. Her position, the taxi coming for her and where she is going are
 * real coordinates on it.
 *
 * Expo Go cannot load MapLibre — it is native code Expo Go was not built with —
 * and Expo Go is where the app is tried out day to day. So there the panel
 * falls back to the drawing it used before: the canvas's stylised street grid,
 * in the same palette, honest that it is a sketch. Each screen passes both the
 * real positions and where the sketch should put things, and the panel uses
 * whichever it can draw.
 *
 * MapLibre is required only when it can actually load, so Expo Go never so
 * much as evaluates it.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, StyleSheet, View, type ViewStyle } from "react-native";
import Svg, { Circle, Path, Rect } from "react-native-svg";
import { Asset } from "expo-asset";
import { isRunningInExpoGo } from "expo";
import type { CameraRef, StyleSpecification } from "@maplibre/maplibre-react-native";
import { S } from "@/content/strings";
import { useT } from "@/ui/i18n";
import { mapPalette, palette, radius, space } from "@/theme";
import { CLOSE_ZOOM, frameView, type LatLng } from "./map-frame";
import { ROUTE_CASING_PAINT, ROUTE_LAYOUT, ROUTE_LINE_PAINT, routeFeature } from "./route-style";
import { fakoStyle } from "./map-style";
import { Rise } from "./motion";
import { WebMap } from "./web-map";

const c = palette("light");
const map = mapPalette;

/** How far the sheet is pulled up over the map. Straight from the canvas. */
const OVERLAP = 26;

export type { LatLng };
/** A place in the sketch, as a fraction of its width and height. */
type SketchPoint = { x: number; y: number };

type MapLibreModule = typeof import("@maplibre/maplibre-react-native");

/** The real map's library, or null where it cannot run. Resolved once. */
const MapLibre: MapLibreModule | null = (() => {
  // In a browser the map is MapLibre GL JS instead — see web-map.web.tsx.
  if (Platform.OS === "web" || isRunningInExpoGo()) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("@maplibre/maplibre-react-native") as MapLibreModule;
  } catch {
    // A build made without the native module. The sketch is still a map of sorts.
    return null;
  }
})();

/** Whether this build draws the real map. */
export const hasRealMap = MapLibre !== null || Platform.OS === "web";

type PanelProps = {
  height: number;
  /** Where she is. The teal dot. */
  here?: LatLng | null;
  /** The taxi, once one is coming. */
  driver?: LatLng | null;
  /** Where she is going. The amber pin. */
  destination?: LatLng | null;
  /**
   * On the driver's map: the rider he is going to fetch, where her phone says
   * she is now. An amber dot in a ring — a person, not a place.
   */
  rider?: LatLng | null;
  /**
   * The road between them, as [lng, lat] pairs — from the API's routing. A
   * straight two-point line when routing could only estimate; nothing at all
   * when there is no route yet.
   */
  route?: [number, number][] | null;
  /**
   * Where the sketch puts things, for builds without the real map. Fractions
   * of the panel, chosen per screen so each composition reads as before.
   */
  sketch?: { here?: SketchPoint; driver?: SketchPoint };
  children?: ReactNode;
};

export function MapPanel(props: PanelProps) {
  if (Platform.OS === "web") return <BrowserMap {...props} />;
  return MapLibre ? <RealMap {...props} lib={MapLibre} /> : <SketchMap {...props} />;
}

function BrowserMap({ height, here, driver, destination, rider, route, children }: PanelProps) {
  const t = useT();
  return (
    <WebMap
      height={height}
      here={here}
      driver={driver}
      destination={destination}
      rider={rider}
      route={route}
      label={t(S.signIn.mapOfArea)}
      bottomInset={OVERLAP + space.sm}
    >
      {children}
    </WebMap>
  );
}

/**
 * The Fako map style, once the bundled archive is on this device.
 *
 * Bundled rather than downloaded, so the archive is a copy already inside the
 * app; `downloadAsync` only unpacks it and hands back where it landed. Null
 * until then. Shared by every native map — the panel here and the picker.
 */
export function useNativeFakoStyle(): StyleSpecification | null {
  const [uri, setUri] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const asset = Asset.fromModule(require("../../assets/map/fako.pmtiles"));
    void asset
      .downloadAsync()
      .then(() => {
        if (alive) setUri(asset.localUri ?? asset.uri);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return useMemo(() => (uri ? (fakoStyle(uri) as StyleSpecification) : null), [uri]);
}

/** The native map library, for the picker. Null where only the sketch can draw. */
export const nativeMapLibre = MapLibre;

function RealMap({ height, here, driver, destination, rider, route, children, lib }: PanelProps & { lib: MapLibreModule }) {
  // MapView, not Map: the library's name would shadow JavaScript's own Map.
  const { Camera, Map: MapView, Marker, GeoJSONSource, Layer } = lib;
  const t = useT();
  const style = useNativeFakoStyle();

  /**
   * Frame whatever we actually know about: the midpoint of every point we
   * have, and a zoom wide enough to hold the two furthest apart. Buea is about
   * 6 km across, so this never has to zoom far out.
   */
  const points = [here, driver, destination, rider].filter(Boolean) as LatLng[];
  const key = JSON.stringify(points);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const view = useMemo(() => frameView(points), [key]);

  /**
   * Keep up with what we learn. The first render usually has no fix yet, and
   * the taxi moves every few seconds after that — eased, because a map that
   * snaps each time a position arrives reads as a glitch.
   */
  const camera = useRef<CameraRef>(null);
  useEffect(() => {
    camera.current?.easeTo({ center: [view.centre.lng, view.centre.lat], zoom: view.zoom, duration: 450 });
  }, [view]);

  return (
    <View style={[styles.map, { height }]} accessible accessibilityLabel={t(S.signIn.mapOfArea)}>
      {style ? (
        <MapView
          style={StyleSheet.absoluteFill}
          mapStyle={style}
          // Nothing to tap. The map is orientation, not a thing to explore —
          // every action on these screens lives in the sheet below it.
          dragPan={false}
          touchZoom={false}
          touchRotate={false}
          touchPitch={false}
          doubleTapZoom={false}
          logo={false}
          attribution={false}
          compass={false}
          scaleBar={false}
        >
          <Camera ref={camera} initialViewState={{ center: [view.centre.lng, view.centre.lat], zoom: view.zoom }} />

          {/* The road, under the pins: a white casing, then the route colour. */}
          {route && route.length >= 2 ? (
            <GeoJSONSource id="route" data={routeFeature(route)}>
              <Layer id="route-casing" type="line" layout={ROUTE_LAYOUT} paint={ROUTE_CASING_PAINT} />
              <Layer id="route-line" type="line" layout={ROUTE_LAYOUT} paint={ROUTE_LINE_PAINT} />
            </GeoJSONSource>
          ) : null}

          {destination ? (
            <Marker lngLat={[destination.lng, destination.lat]}>
              <View style={styles.destination} />
            </Marker>
          ) : null}

          {driver ? (
            <Marker lngLat={[driver.lng, driver.lat]}>
              <View style={styles.driver} />
            </Marker>
          ) : null}

          {rider ? (
            <Marker lngLat={[rider.lng, rider.lat]}>
              <View style={styles.riderRing}>
                <View style={styles.rider} />
              </View>
            </Marker>
          ) : null}

          {here ? (
            <Marker lngLat={[here.lng, here.lat]}>
              <View style={styles.hereRing}>
                <View style={styles.here} />
              </View>
            </Marker>
          ) : null}
        </MapView>
      ) : (
        // The ground colour while the archive unpacks. A white flash under an
        // ivory sheet is worse than half a second of the map's own background.
        <View style={[StyleSheet.absoluteFill, { backgroundColor: map.ground }]} />
      )}

      {children}
    </View>
  );
}

/**
 * The drawing, for builds that cannot run the real map.
 *
 * The design canvas's stylised street grid: the same block colours, the same
 * white roads, her marker and a driver's dotted run. It never claims to show
 * a street anybody could navigate by.
 */
function SketchMap({ height, sketch, driver, children }: PanelProps) {
  const w = 390;
  const t = useT();
  const h = height;
  const here = sketch?.here ?? { x: 0.5, y: 0.55 };
  // The sketch shows a driver when the screen has one to show, wherever the
  // screen asked for him to be drawn.
  const coming = sketch?.driver ?? (driver ? { x: 0.3, y: 0.74 } : undefined);
  const hx = here.x * w;
  const hy = here.y * h;

  return (
    <View style={[styles.map, { height }]}>
      <Svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} accessibilityLabel={t(S.signIn.mapOfArea)}>
        <Rect width={w} height={h} fill={map.ground} />

        {/* City blocks. Four, placed off-grid so it reads as a town. */}
        <Rect x={22} y={h * 0.08} width={112} height={h * 0.17} rx={6} fill={map.block} />
        <Rect x={238} y={h * 0.06} width={126} height={h * 0.19} rx={6} fill={map.block} />
        <Rect x={34} y={h * 0.52} width={104} height={h * 0.22} rx={6} fill={map.block} />
        <Rect x={244} y={h * 0.5} width={122} height={h * 0.25} rx={6} fill={map.block} />

        {/* Roads. White, and wider than feels right — they read as gaps. */}
        <Path d={`M-10 ${h * 0.42} L400 ${h * 0.38}`} stroke={map.road} strokeWidth={17} fill="none" />
        <Path d={`M-10 ${h * 0.78} L400 ${h * 0.76}`} stroke={map.road} strokeWidth={13} fill="none" />
        <Path d={`M178 -10 L202 ${h + 10}`} stroke={map.road} strokeWidth={15} fill="none" />
        <Path d={`M330 ${h * 0.2} L302 ${h + 10}`} stroke={map.lane} strokeWidth={8} fill="none" />

        {/* A driver on the way: a dotted run to her, and the car at its end. */}
        {coming ? (
          <>
            <Path
              d={`M${coming.x * w} ${coming.y * h} C${(coming.x * w + hx) / 2} ${coming.y * h} ${hx} ${(coming.y * h + hy) / 2} ${hx} ${hy}`}
              stroke={map.route}
              strokeWidth={5}
              strokeLinecap="round"
              strokeDasharray="1 11"
              fill="none"
            />
            <Circle cx={coming.x * w} cy={coming.y * h} r={17} fill={map.pin} />
          </>
        ) : null}

        {/* Her. A soft halo, then a hard dot with a white ring. */}
        <Circle cx={hx} cy={hy} r={26} fill={map.here} opacity={0.16} />
        <Circle cx={hx} cy={hy} r={9} fill={map.route} stroke={map.road} strokeWidth={3} />
      </Svg>

      {children}
    </View>
  );
}

/**
 * The sheet.
 *
 * Pulled up over the map by `OVERLAP` and rounded only at the top, so the map
 * appears to run underneath it.
 */
export function Sheet({
  children,
  style,
  handle = true,
}: {
  children: ReactNode;
  style?: ViewStyle;
  /** The little grab bar. Present when the sheet is the page's main body. */
  handle?: boolean;
}) {
  // The entrance lives here rather than on each screen: every sheet in the app
  // is this component, so this is the one place it can be consistent — and the
  // one place to change it if it ever turns out to be a millisecond too slow.
  return (
    <Rise style={[styles.sheet, style]}>
      {handle ? <View style={styles.handle} /> : null}
      {children}
    </Rise>
  );
}

/** A floating control over the map: 48×48, white, softly bordered. */
export function MapButton({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[styles.mapButton, style]}>{children}</View>;
}

/** The white pill that floats over the map — "3 taxis near you". */
export function MapPill({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[styles.mapPill, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  map: { backgroundColor: map.ground, overflow: "hidden" },

  /* Her own position: a dot inside a soft ring, as on the canvas. */
  hereRing: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: map.here,
    opacity: 0.9,
    alignItems: "center",
    justifyContent: "center",
  },
  here: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: map.route,
    borderWidth: 2.5,
    borderColor: c.card,
  },
  /* On his map, the rider he is fetching: amber like her pin, ringed like a person. */
  riderRing: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: "rgba(217, 119, 6, 0.28)",
    alignItems: "center",
    justifyContent: "center",
  },
  rider: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: map.pin,
    borderWidth: 2.5,
    borderColor: c.card,
  },
  /* The taxi coming for her. Solid, and bigger than her dot's centre. */
  driver: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: map.route,
    borderWidth: 3,
    borderColor: c.card,
  },
  /* Where she is going. Amber, the one warm mark on the map. */
  destination: {
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: map.pin,
    borderWidth: 3,
    borderColor: c.card,
  },

  sheet: {
    flexGrow: 1,
    marginTop: -OVERLAP,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    backgroundColor: c.paper,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
  },
  handle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: c.lineStrong,
    alignSelf: "center",
    marginBottom: space.md,
  },

  mapButton: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    backgroundColor: c.card,
    borderWidth: 1,
    borderColor: c.edge,
    alignItems: "center",
    justifyContent: "center",
  },
  mapPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    height: 40,
    paddingHorizontal: space.md,
    borderRadius: radius.chip,
    backgroundColor: c.card,
    borderWidth: 1,
    borderColor: c.edge,
  },
});
