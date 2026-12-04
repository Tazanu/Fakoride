/**
 * Dispatch.
 *
 * One trip is offered to one driver at a time, for a short window, nearest
 * first. Broadcasting to everyone is how you teach drivers to ignore the app,
 * and it is how two bikes arrive for one rider.
 *
 * Driver positions live in a Redis GEO set; losing them costs nothing worse than
 * a driver having to move once for us to see him again.
 */

import { redis, driverOfferKey, offerKey, takeTick } from "../lib/redis";
import { prisma } from "../lib/prisma";
import { env } from "../env";
import { logger } from "../lib/logger";
import { clearDriverPosition, freshDriverIds, nearbyDriverIds } from "../lib/presence";
import { emitToDriver, emitToRider } from "../realtime";
import { francs, notify } from "../lib/push";
import { roadMinutesTo } from "./routing";

export type Candidate = {
  driverId: string;
  /** As the crow flies. */
  distanceM: number;
  lat: number;
  lng: number;
  /** By road, when OSRM could say; null otherwise. */
  pickupMinutes: number | null;
};

/**
 * How many of the nearest drivers to compare by road.
 *
 * Straight-line nearest is wrong on the mountain: a bike 600 m away across the
 * valley can be ten minutes round by road while one 900 m away on the same
 * street is two. So the few nearest as the crow flies are re-ordered by road
 * time. A handful is enough — the twentieth-nearest bike is not going to win —
 * and keeps it to one quick OSRM call.
 */
const ROAD_RANK_POOL = 5;

/**
 * How many drivers to pull out of Redis before asking Postgres about them.
 *
 * Redis knows where bikes are but not whether they may drive, so the geo set is
 * always a superset: a suspended driver, one who went offline through a path
 * that did not reach Redis, a restart that left entries behind. Asking for only
 * as many as we intend to offer means one ghost sitting closest to the rider
 * sinks the whole dispatch — which is exactly what used to happen, because this
 * is called with limit 1.
 *
 * Twenty is far more than the number of bikes that will ever be within 2.5 km
 * on this corridor, and it is one Redis call either way.
 */
const CANDIDATE_POOL = 20;

/** Nearest online drivers to a pickup point, closest first. */
export async function findCandidates(opts: {
  lat: number;
  lng: number;
  vehicleType: string;
  excludeDriverIds: string[];
  limit?: number;
  /** The rider asked for a helmet, so only a bike carrying a spare qualifies. */
  requireSpareHelmet?: boolean;
  /** The rider asked for a woman driver. Narrows the pool, never widens it. */
  requireWomanDriver?: boolean;
}): Promise<Candidate[]> {
  const limit = opts.limit ?? 10;

  const raw = await nearbyDriverIds({
    lat: opts.lat,
    lng: opts.lng,
    vehicleType: opts.vehicleType,
    radiusM: env.DISPATCH_RADIUS_M,
    count: Math.max(CANDIDATE_POOL, limit + opts.excludeDriverIds.length),
  });

  const excluded = new Set(opts.excludeDriverIds);
  const nearby = raw.filter((c) => !excluded.has(c.driverId));
  if (nearby.length === 0) return [];

  // Redis knows where they are; Postgres knows whether they are allowed to drive.
  const live = await prisma.driver.findMany({
    where: { id: { in: nearby.map((c) => c.driverId) }, status: "ACTIVE", online: true },
    select: { id: true, hasSpareHelmet: true, gender: true },
  });
  const liveById = new Map(live.map((d) => [d.id, d]));

  // Anything Redis still holds that Postgres will not vouch for is a ghost:
  // a suspended driver, or an entry a crash left behind. Drop it now rather
  // than letting it sit at the front of the queue blocking real bikes.
  const ghosts = nearby.filter((c) => !liveById.has(c.driverId));
  if (ghosts.length > 0) {
    await Promise.all(ghosts.map((g) => clearDriverPosition(g.driverId, opts.vehicleType)));
    logger.info({ count: ghosts.length }, "pruned stale drivers from the geo set");
  }

  const vouched = nearby.filter((c) => liveById.has(c.driverId)).map((c) => c.driverId);
  // Two more reasons not to offer, neither of which makes him a ghost: he has
  // gone quiet, or he already has a passenger.
  //
  // A driver who is merely looking at another offer is NOT passed over. That
  // was tried: with one taxi near her, the second rider was told "no driver"
  // on the spot, when he would have been free twelve seconds later. Until a
  // booking can wait for a driver to finish deciding, two offers overlapping
  // on one screen is the lesser harm — and he can still only accept one.
  const [fresh, occupied] = await Promise.all([freshDriverIds(vouched), driversOnATrip(vouched)]);

  // The rider's preferences narrow the pool but never make somebody a ghost —
  // a driver with no spare helmet is still a perfectly good driver.
  const eligible = nearby.filter((c) => {
    const driver = liveById.get(c.driverId);
    if (!driver) return false;
    if (!fresh.has(c.driverId)) return false;
    if (occupied.has(c.driverId)) return false;
    if (opts.requireSpareHelmet && !driver.hasSpareHelmet) return false;
    if (opts.requireWomanDriver && driver.gender !== "WOMAN") return false;
    return true;
  });

  return (await byRoad(eligible, { lat: opts.lat, lng: opts.lng })).slice(0, limit);
}

/**
 * The nearest few, re-ordered by how long each would take by road.
 *
 * Without OSRM every time is null and the straight-line order stands, exactly
 * as before. A driver OSRM cannot route goes after those it can, never dropped.
 */
async function byRoad(
  drivers: { driverId: string; distanceM: number; lat: number; lng: number }[],
  pickup: { lat: number; lng: number },
): Promise<Candidate[]> {
  const head = drivers.slice(0, ROAD_RANK_POOL);
  const minutes = await roadMinutesTo(head, pickup);
  const ranked = head
    .map((d, i) => ({ ...d, pickupMinutes: minutes[i] ?? null, order: i }))
    .sort((a, b) => {
      if (a.pickupMinutes === null && b.pickupMinutes === null) return a.order - b.order;
      if (a.pickupMinutes === null) return 1;
      if (b.pickupMinutes === null) return -1;
      return a.pickupMinutes - b.pickupMinutes || a.order - b.order;
    })
    .map(({ order: _order, ...c }) => c);
  const tail = drivers.slice(ROAD_RANK_POOL).map((d) => ({ ...d, pickupMinutes: null }));
  return [...ranked, ...tail];
}

/** The statuses in which a driver has somebody to pick up or somebody in the car. */
export const CARRYING_STATUSES = ["ACCEPTED", "ARRIVED", "IN_PROGRESS"] as const;

/**
 * Which of these drivers are already on a ride.
 *
 * Nothing used to ask. A driver halfway up to Buea Town with a passenger was
 * still the nearest dot to the next rider at Molyko, was offered her ride, and
 * could accept it — two people each promised the same taxi.
 */
export async function driversOnATrip(driverIds: string[]): Promise<Set<string>> {
  if (driverIds.length === 0) return new Set();
  const rows = await prisma.trip.findMany({
    where: { driverId: { in: driverIds }, status: { in: [...CARRYING_STATUSES] } },
    select: { driverId: true },
  });
  return new Set(rows.flatMap((r) => (r.driverId ? [r.driverId] : [])));
}


/**
 * Offer a trip to the next nearest driver who has not already seen it.
 * Returns false when nobody is left, which is a real outcome, not an error.
 */
export async function offerToNextDriver(tripId: string): Promise<boolean> {
  const trip = await prisma.trip.findUnique({ where: { id: tripId } });
  if (!trip) return false;
  if (trip.status !== "REQUESTED" && trip.status !== "OFFERED") return false;

  const [candidate] = await findCandidates({
    lat: trip.pickupLat,
    lng: trip.pickupLng,
    vehicleType: trip.vehicleType,
    excludeDriverIds: trip.offeredDriverIds,
    limit: 1,
    requireSpareHelmet: trip.needsHelmet,
    requireWomanDriver: trip.womanDriverOnly,
  });

  if (!candidate) {
    await prisma.$transaction([
      prisma.trip.update({ where: { id: tripId }, data: { status: "NO_DRIVER_FOUND" } }),
      prisma.tripEvent.create({
        data: {
          tripId,
          status: "NO_DRIVER_FOUND",
          actor: "system",
          // Which constraint emptied the pool, so the app can offer to drop it
          // rather than just telling the rider there are no bikes.
          meta: { needsHelmet: trip.needsHelmet, womanDriverOnly: trip.womanDriverOnly },
        },
      }),
    ]);
    await redis.del(offerKey(tripId));
    emitToRider(trip.riderId, "trip:no_driver", {
      tripId,
      needsHelmet: trip.needsHelmet,
      womanDriverOnly: trip.womanDriverOnly,
    });
    notify(trip.riderId, "no_driver", {}, { tripId });
    logger.info({ tripId }, "no driver available");
    return false;
  }

  await prisma.$transaction([
    prisma.trip.update({
      where: { id: tripId },
      data: { status: "OFFERED", offeredDriverIds: { push: candidate.driverId } },
    }),
    prisma.tripEvent.create({
      data: { tripId, status: "OFFERED", actor: "system", meta: { driverId: candidate.driverId } },
    }),
  ]);

  await redis.set(offerKey(tripId), candidate.driverId, "EX", env.OFFER_TTL_SECONDS + 3);

  const offer = {
    tripId,
    // His fare: what she pays plus anything Fako took off for her and pays
    // him itself. A first-ride discount must not make a ride look cheaper.
    priceXaf: trip.priceXaf + trip.discountXaf,
    fromFakoXaf: trip.discountXaf,
    pickupLabel: trip.pickupLabel,
    // Where at the pickup she is, if she said. Read before he accepts: "behind
    // the church" can decide whether the ride is worth his while.
    pickupNote: trip.pickupNote,
    // Who he is collecting, when it is not the person who booked. First name
    // only until he accepts; the number comes with the trip.
    passengerName: trip.passengerName ? trip.passengerName.split(" ")[0] : null,
    // How many stops on the way. A ride with two stops is a longer job than
    // its two ends suggest, and he should know before he takes it.
    stopCount: Array.isArray(trip.stops) ? trip.stops.length : 0,
    dropLabel: trip.dropLabel,
    pickupDistanceM: Math.round(candidate.distanceM),
    // By road, when OSRM could say. "4 min away" is what he decides on;
    // "1.2 km" across the valley can be twice that.
    pickupMinutes: candidate.pickupMinutes,
    paymentMethod: trip.paymentMethod,
    // He has already been filtered for it, but he still has to remember to
    // hand it over when he gets there.
    needsHelmet: trip.needsHelmet,
    expiresInSeconds: env.OFFER_TTL_SECONDS,
  };
  emitToDriver(candidate.driverId, "trip:offer", offer);

  // Kept by driver as well, so an app opened from the notification can fetch it.
  await redis.set(
    driverOfferKey(candidate.driverId),
    JSON.stringify({ ...offer, expiresAt: Date.now() + env.OFFER_TTL_SECONDS * 1000 }),
    "EX",
    env.OFFER_TTL_SECONDS + 3,
  );

  // And to the phone, for when the app is not open — which is most of the time
  // a driver is waiting. Its life is the offer's: arriving after it has expired
  // would send him to a ride that has already gone to somebody else.
  const offered = await prisma.driver.findUnique({ where: { id: candidate.driverId }, select: { userId: true } });
  if (offered) {
    notify(
      offered.userId,
      "offer",
      { price: francs(trip.priceXaf + trip.discountXaf), pickup: trip.pickupLabel, drop: trip.dropLabel },
      { tripId },
      env.OFFER_TTL_SECONDS,
    );
  }

  logger.info({ tripId, driverId: candidate.driverId }, "trip offered");
  return true;
}

/**
 * Move on any offer whose window has closed.
 *
 * A sweeper rather than a per-offer timer on purpose: a timer dies with the
 * process and leaves a rider watching a spinner forever. This survives restarts.
 */
export function startDispatchSweeper(intervalMs = 2000): NodeJS.Timeout {
  return setInterval(() => {
    // One instance per tick: two sweeping at once would both move the same
    // expired offer on to the next driver.
    void takeTick("dispatch-sweep", intervalMs - 100)
      .then((mine) => (mine ? sweepExpiredOffers() : undefined))
      .catch((err) => logger.error({ err }, "dispatch sweep failed"));
  }, intervalMs);
}

export async function sweepExpiredOffers(): Promise<void> {
  const cutoff = new Date(Date.now() - env.OFFER_TTL_SECONDS * 1000);

  const stale = await prisma.trip.findMany({
    where: { status: "OFFERED" },
    select: { id: true, events: { where: { status: "OFFERED" }, orderBy: { at: "desc" }, take: 1 } },
    take: 50,
  });

  for (const trip of stale) {
    const offeredAt = trip.events[0]?.at;
    if (!offeredAt || offeredAt > cutoff) continue;
    // Still held by a live offer key? Leave it alone.
    if (await redis.exists(offerKey(trip.id))) continue;
    logger.info({ tripId: trip.id }, "offer expired, moving to next driver");
    await offerToNextDriver(trip.id);
  }
}
