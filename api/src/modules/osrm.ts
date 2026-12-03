/**
 * Road routes from OSRM, and an honest estimate when there is no OSRM.
 *
 * Until now every distance in the product was a straight line times 1.15 and
 * every time a guess. On the mountain that is wrong in both directions: the
 * Molyko–Checkpoint road bends round the hill, and a junction 600 m away as the
 * crow flies can be a 2 km drive. OSRM answers on the actual roads, from the
 * same OpenStreetMap data as the map.
 *
 * Nothing in here touches Redis or the database, so the arithmetic and the
 * OSRM contract can be tested against a stand-in with nothing running.
 *
 * **Routing must never stop a ride.** Every call has a short deadline, and any
 * failure — OSRM down, slow, or answering nonsense — falls back to the estimate
 * the app has always used, marked as such.
 */

import { haversineKm, ROAD_FACTOR, type LatLng } from "./fare-math";

/** A route: how far, how long, and the line to draw, as [lng, lat] pairs. */
export type Route = {
  km: number;
  minutes: number;
  line: [number, number][];
  /** "osrm" when it followed the roads; "estimate" when it is the straight-line guess. */
  source: "osrm" | "estimate";
};

/** Average speed in town for the estimate, km/h. Taxis, hills, and Molyko at five. */
export const ESTIMATE_KMH = 18;

/** OSRM's car profile drives empty roads; Buea's are not. Scales its times. */
export const DEFAULT_TRAFFIC_FACTOR = 1.3;

/** Long enough for a healthy OSRM, short enough that a booking never waits on a sick one. */
export const OSRM_TIMEOUT_MS = 1500;

const minutesFrom = (value: number) => Math.max(1, Math.round(value));

/** The straight-line guess: what every screen showed before OSRM. Through each point in order. */
export function estimateRoute(points: LatLng[]): Route {
  let straight = 0;
  for (let i = 1; i < points.length; i++) straight += haversineKm(points[i - 1]!, points[i]!);
  const km = straight * ROAD_FACTOR;
  return {
    km: Number(km.toFixed(2)),
    minutes: minutesFrom((km / ESTIMATE_KMH) * 60),
    line: points.map((p) => [p.lng, p.lat] as [number, number]),
    source: "estimate",
  };
}

type OsrmRouteReply = {
  code?: string;
  routes?: { distance: number; duration: number; geometry?: { coordinates?: [number, number][] } }[];
};

/**
 * One route along the roads, or null when OSRM could not give one.
 *
 * Null rather than throwing: the caller always has the estimate to fall back
 * on, and a routing failure is never the rider's problem.
 */
export async function osrmRoute(
  baseUrl: string,
  /** Start, any stops in order, end. */
  points: LatLng[],
  trafficFactor = DEFAULT_TRAFFIC_FACTOR,
): Promise<Route | null> {
  if (points.length < 2) return null;
  const url =
    `${baseUrl.replace(/\/+$/, "")}/route/v1/driving/` +
    `${points.map((p) => `${p.lng},${p.lat}`).join(";")}?overview=simplified&geometries=geojson`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(OSRM_TIMEOUT_MS) });
    if (!res.ok) return null;
    const body = (await res.json()) as OsrmRouteReply;
    const best = body.code === "Ok" ? body.routes?.[0] : undefined;
    const line = best?.geometry?.coordinates;
    if (!best || !line || line.length < 2) return null;
    return {
      km: Number((best.distance / 1000).toFixed(2)),
      minutes: minutesFrom((best.duration / 60) * trafficFactor),
      line,
      source: "osrm",
    };
  } catch {
    return null;
  }
}

type OsrmTableReply = { code?: string; durations?: (number | null)[][] };

/**
 * Minutes by road from each origin to one destination, in the same order.
 *
 * For dispatch: of the drivers nearest as the crow flies, which is nearest by
 * road. Null for any origin OSRM could not reach, and all null when OSRM
 * itself could not be asked — the caller keeps its straight-line order then.
 */
export async function osrmMinutesTo(
  baseUrl: string,
  origins: LatLng[],
  to: LatLng,
  trafficFactor = DEFAULT_TRAFFIC_FACTOR,
): Promise<(number | null)[]> {
  const none = origins.map(() => null);
  if (origins.length === 0) return none;
  const points = [...origins, to].map((p) => `${p.lng},${p.lat}`).join(";");
  const sources = origins.map((_, i) => i).join(";");
  const url =
    `${baseUrl.replace(/\/+$/, "")}/table/v1/driving/${points}` +
    `?sources=${sources}&destinations=${origins.length}&annotations=duration`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(OSRM_TIMEOUT_MS) });
    if (!res.ok) return none;
    const body = (await res.json()) as OsrmTableReply;
    if (body.code !== "Ok" || !body.durations) return none;
    return origins.map((_, i) => {
      const seconds = body.durations?.[i]?.[0];
      return typeof seconds === "number" ? minutesFrom((seconds / 60) * trafficFactor) : null;
    });
  } catch {
    return none;
  }
}
