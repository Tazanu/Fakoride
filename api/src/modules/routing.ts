/**
 * Routes for the product: OSRM when it is configured, the estimate when not,
 * with a short Redis cache in front.
 *
 * The cache key rounds both ends to about 10 m. A rider's screen asking every
 * few seconds while the taxi crawls along Molyko road would otherwise send
 * OSRM the same question dozens of times a minute.
 */

import { env } from "../env";
import { redis } from "../lib/redis";
import { logger } from "../lib/logger";
import type { LatLng } from "./fare-math";
import { estimateRoute, osrmMinutesTo, osrmRoute, type Route } from "./osrm";

export type { Route } from "./osrm";

/** A route is worth keeping this long: roads do not move, only the taxi does. */
const CACHE_SECONDS = 600;

const round = (n: number) => n.toFixed(4);
const cacheKey = (points: LatLng[]) => `route:${points.map((p) => `${round(p.lat)},${round(p.lng)}`).join(";")}`;

/** Said once per process, not on every request, when OSRM is down. */
let warned = false;

/** From one point to another, through any stops on the way, in order. */
export async function roadRoute(from: LatLng, to: LatLng, via: LatLng[] = []): Promise<Route> {
  const points = [from, ...via, to];
  if (!env.OSRM_URL) return estimateRoute(points);

  const key = cacheKey(points);
  const cached = await redis.get(key).catch(() => null);
  if (cached) {
    try {
      return JSON.parse(cached) as Route;
    } catch {
      // A bad entry is just a miss.
    }
  }

  const route = await osrmRoute(env.OSRM_URL, points, env.ROUTE_TRAFFIC_FACTOR);
  if (!route) {
    if (!warned) {
      warned = true;
      logger.warn({ osrm: env.OSRM_URL }, "routing: OSRM did not answer — using straight-line estimates");
    }
    return estimateRoute(points);
  }
  warned = false;
  await redis.set(key, JSON.stringify(route), "EX", CACHE_SECONDS).catch(() => undefined);
  return route;
}

/** Road minutes from each origin to one point; nulls when OSRM is not there. */
export async function roadMinutesTo(origins: LatLng[], to: LatLng): Promise<(number | null)[]> {
  if (!env.OSRM_URL) return origins.map(() => null);
  return osrmMinutesTo(env.OSRM_URL, origins, to, env.ROUTE_TRAFFIC_FACTOR);
}
