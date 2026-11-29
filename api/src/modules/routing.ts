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
const cacheKey = (from: LatLng, to: LatLng) =>
  `route:${round(from.lat)},${round(from.lng)};${round(to.lat)},${round(to.lng)}`;

/** Said once per process, not on every request, when OSRM is down. */
let warned = false;

export async function roadRoute(from: LatLng, to: LatLng): Promise<Route> {
  if (!env.OSRM_URL) return estimateRoute(from, to);

  const key = cacheKey(from, to);
  const cached = await redis.get(key).catch(() => null);
  if (cached) {
    try {
      return JSON.parse(cached) as Route;
    } catch {
      // A bad entry is just a miss.
    }
  }

  const route = await osrmRoute(env.OSRM_URL, from, to, env.ROUTE_TRAFFIC_FACTOR);
  if (!route) {
    if (!warned) {
      warned = true;
      logger.warn({ osrm: env.OSRM_URL }, "routing: OSRM did not answer — using straight-line estimates");
    }
    return estimateRoute(from, to);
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
