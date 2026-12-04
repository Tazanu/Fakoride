/**
 * The trip lifecycle.
 *
 * REQUESTED → OFFERED → ACCEPTED → ARRIVED → IN_PROGRESS → COMPLETED
 *
 * Two rules hold the whole thing together:
 *   1. The price is quoted once, at request time, and never recalculated. A fare
 *      that can move after booking is the thing we are replacing.
 *   2. Every transition appends a TripEvent. A driver's phone dropping signal on
 *      the Soppo climb must never be able to lose a trip record.
 */

import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { Payment, Prisma, TripStatus } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { env } from "../env";
import { ApiError, asyncHandler, param } from "../lib/http";
import { requireAuth } from "../middleware/auth";
import { rateLimit, RULES } from "../middleware/rateLimit";
import { redis, offerKey, driverActiveTripKey, driverOfferKey } from "../lib/redis";
import { resolveZoneForPoint, nearestLandmark, placeLabel } from "./geo";
import { quoteWithStops, quoteZonePair } from "./fares";
import { MAX_STOPS } from "./fare-math";

/** Within this of a stop, the taxi has been there. */
const STOP_REACHED_KM = 0.15;

/** A stop on the way, as stored on the trip. */
export type TripStop = { lat: number; lng: number; label: string; zone: string; zoneId: string };

/** The stops a trip row holds, typed. Older rows and straight rides have none. */
export function tripStops(raw: unknown): TripStop[] {
  return Array.isArray(raw) ? (raw as TripStop[]) : [];
}
import { CARRYING_STATUSES, offerToNextDriver } from "./dispatch";
import { recordFare } from "./ledger";
import { chargeTripFare, fareState, fareStates, takeCashInstead } from "./payments/service";
import { tripShareRouter } from "./share";
import { tripSosRouter } from "./safety";
import { tripPhotoRouter } from "./profile";
import { emitToDriver, emitToRider, emitToTrip } from "../realtime";
import { notify } from "../lib/push";
import { oneAtATime } from "../lib/locks";
import { logger } from "../lib/logger";
import { haversineKm } from "./fare-math";
import { roadRoute } from "./routing";
import { driverPosition } from "../lib/presence";
import { NO_DISCOUNT, riderDiscount, settlePromotions } from "./promos";
import { awardWeeklyBonuses } from "./bonuses";
import { BadPhoneError, normalisePhone } from "../lib/phone";
import { SHARE_WHILE, forgetRiderPosition, riderPosition, shareRiderPosition } from "./rider-position";

/** Long enough for "the blue gate behind the Presbyterian church", short enough to read at a glance. */
export const PICKUP_NOTE_MAX = 100;

const createSchema = z.object({
  pickupLat: z.number(),
  pickupLng: z.number(),
  pickupLabel: z.string().trim().max(120).optional(),
  /** Where exactly she is, in her words: "blue gate behind the church". */
  pickupNote: z.string().trim().max(PICKUP_NOTE_MAX).optional(),
  toZone: z.string().min(2),
  dropLabel: z.string().trim().max(120).optional(),
  dropLat: z.number().optional(),
  dropLng: z.number().optional(),
  /** Stops on the way, in order — at most MAX_STOPS. Priced into the fare. */
  stops: z
    .array(z.object({ lat: z.number(), lng: z.number(), label: z.string().trim().max(120).optional() }))
    .max(MAX_STOPS)
    .default([]),
  paymentMethod: z.enum(["CASH", "MOMO", "ORANGE_MONEY"]).default("CASH"),
  vehicleType: z.enum(["MOTO", "CAR"]).default("CAR"),
  /**
   * The two chips on the confirm screen. They narrow who may be offered the
   * trip and never touch the price — a rider asking for a helmet is asking for
   * something the driver should already carry, not buying an upgrade.
   */
  needsHelmet: z.boolean().default(false),
  womanDriverOnly: z.boolean().default(false),
  /**
   * A ride for somebody else — her mother at Great Soppo, a guest at the
   * motor park. The driver looks for them and calls them, not her. She pays
   * and follows the ride as usual.
   */
  passenger: z
    .object({
      name: z.string().trim().min(2).max(60),
      // Any length: a wrong number is answered by the phone check below with
      // its own message, not as a generic bad request.
      phone: z.string().trim().min(1).max(20),
    })
    .optional(),
});

/** A ride that is still happening, from the rider's side. */
const LIVE_FOR_RIDER: TripStatus[] = ["REQUESTED", "OFFERED", "ACCEPTED", "ARRIVED", "IN_PROGRESS"];
/** And from the driver's: once he has taken it, until he finishes it. */
const LIVE_FOR_DRIVER: TripStatus[] = ["ACCEPTED", "ARRIVED", "IN_PROGRESS"];

function generatePin(): string {
  return String(crypto.randomInt(0, 10_000)).padStart(4, "0");
}

/**
 * Move a trip on — only if it is still where the caller saw it.
 *
 * This used to read the status, check it, and then write the new one: two
 * steps, so requests that arrived together all passed the check. Five taps on
 * FINISH RIDE completed one trip five times — counted five times, logged five
 * times, and the rider asked to pay more than once.
 *
 * Now the check is part of the write. The status moves from one of `from` to
 * `to` in a single statement, and if somebody else moved it first nothing is
 * written and the caller is told the trip has moved on. Whatever follows a
 * transition — the fare, the count, the notifications — therefore runs once.
 */
async function transition(
  tripId: string,
  from: TripStatus[],
  to: TripStatus,
  actor: string,
  data: Record<string, unknown> = {},
) {
  const updated = await prisma.$transaction(async (tx) => {
    const moved = await tx.trip.updateMany({
      where: { id: tripId, status: { in: from } },
      data: { status: to, ...data } as Prisma.TripUncheckedUpdateManyInput,
    });
    if (moved.count === 0) {
      const now = await tx.trip.findUnique({ where: { id: tripId }, select: { status: true } });
      throw new ApiError(
        409,
        "wrong_state",
        `This trip is ${(now?.status ?? "gone").toLowerCase()} and cannot change that way.`,
      );
    }
    await tx.tripEvent.create({ data: { tripId, status: to, actor } });
    return tx.trip.findUniqueOrThrow({ where: { id: tripId } });
  });
  // She is in the car, or the ride is off: her driver no longer needs to
  // know where she is standing, so neither do we.
  if (!SHARE_WHILE.includes(to)) await forgetRiderPosition(tripId);
  return updated;
}

/** Load a trip and check the caller is actually part of it. */
async function loadTripForDriver(tripId: string, userId: string) {
  const driver = await prisma.driver.findUnique({ where: { userId } });
  if (!driver) throw new ApiError(403, "not_a_driver", "This account is not a driver.");
  const trip = await prisma.trip.findUnique({ where: { id: tripId } });
  if (!trip) throw new ApiError(404, "no_trip", "That trip does not exist.");
  return { trip, driver };
}

function expectStatus(actual: TripStatus, allowed: TripStatus[]): void {
  if (!allowed.includes(actual)) {
    throw new ApiError(409, "wrong_state", `This trip is ${actual.toLowerCase()} and cannot change that way.`);
  }
}

/**
 * Finish a ride that is in progress, and do everything finishing means.
 *
 * One function because three callers end rides: the driver pressing Finish, an
 * operator ending one from the console, and the watchdog closing one whose
 * driver never did. All three must write the same fare, count the same trip and
 * tell the same people — a ride ended by ops that never reached the ledger
 * would be a fare the driver earned and cannot see.
 *
 * Throws `wrong_state` if the ride is not in progress, which is also what stops
 * two of those callers finishing the same ride twice.
 */
export async function completeTrip(
  tripId: string,
  actor: string,
  meta?: Prisma.InputJsonObject,
): Promise<Payment | null> {
  const trip = await transition(tripId, ["IN_PROGRESS"], "COMPLETED", actor, { completedAt: new Date() });
  if (meta) {
    await prisma.tripEvent.create({ data: { tripId, status: "COMPLETED", actor, meta } });
  }
  // Cash is already in his hand, so that entry is written now. A mobile
  // fare only becomes a ledger entry when the provider confirms it landed —
  // completing the trip must not depend on Fapshi being reachable from the
  // Soppo climb, and a declined prompt must not show up as earnings.
  await recordFare(tripId);
  await settlePromotions(tripId).catch((err) => {
    logger.error({ tripId, err: String(err) }, "could not settle the ride's discount or invite");
  });
  if (trip.driverId) {
    await awardWeeklyBonuses(trip.driverId).catch((err) => {
      logger.error({ tripId, err: String(err) }, "could not pay the weekly bonus");
    });
  }
  const fare = await chargeTripFare(tripId).catch((err) => {
    logger.error({ tripId, err: String(err) }, "could not start the mobile charge");
    return null;
  });
  if (trip.driverId) {
    await prisma.driver.update({ where: { id: trip.driverId }, data: { tripCount: { increment: 1 } } });
    await redis.del(driverActiveTripKey(trip.driverId));
    // When it was not him who ended it, this is how his phone learns.
    if (actor !== trip.driverId) emitToDriver(trip.driverId, "trip:completed", { tripId, priceXaf: trip.priceXaf });
  }

  emitToRider(trip.riderId, "trip:completed", { tripId, priceXaf: trip.priceXaf });
  emitToTrip(tripId, "trip:status", { tripId, status: "COMPLETED" });
  logger.info({ tripId, driverId: trip.driverId, actor }, "trip completed");
  return fare;
}

/** Every status in which a ride is still going on. */
export const LIVE_TRIP_STATUSES: TripStatus[] = ["REQUESTED", "OFFERED", "ACCEPTED", "ARRIVED", "IN_PROGRESS"];

/**
 * End a ride from outside it: an operator at the console, or the watchdog.
 *
 * Neither rider nor driver can cancel once the ride has started, and that is
 * right — but it left no way out at all when a ride had plainly died. A driver
 * whose phone broke mid-trip held his rider's account shut indefinitely,
 * because she may only have one ride running. This is the way out. No fare is
 * written and nothing is charged: if money changed hands, ops ends the ride as
 * completed instead.
 */
export async function cancelTripFromOutside(tripId: string, actor: string, reason: string): Promise<void> {
  const before = await prisma.trip.findUnique({ where: { id: tripId }, select: { driverId: true, riderId: true } });
  if (!before) throw new ApiError(404, "no_trip", "That trip does not exist.");

  await transition(tripId, LIVE_TRIP_STATUSES, "CANCELLED_BY_OPS", actor, {
    cancelledAt: new Date(),
    cancelReason: reason,
  });
  await redis.del(offerKey(tripId));
  if (before.driverId) {
    await redis.del(driverActiveTripKey(before.driverId));
    emitToDriver(before.driverId, "trip:cancelled", { tripId });
  }
  emitToRider(before.riderId, "trip:cancelled_by_ops", { tripId });
  emitToTrip(tripId, "trip:status", { tripId, status: "CANCELLED_BY_OPS" });
  logger.info({ tripId, actor, reason }, "trip ended from outside");
}

export function tripsRouter(): Router {
  const router = Router();

  /** Rider books. The fare is fixed here and nowhere else. */
  router.post(
    "/",
    requireAuth("RIDER", "ADMIN"),
    rateLimit(RULES.bookings),
    asyncHandler(async (req, res) => {
      const body = createSchema.parse(req.body);
      // Her passenger's number, in the one shape the dialler and SMS take.
      let passenger: { name: string; phone: string } | null = null;
      if (body.passenger) {
        try {
          passenger = { name: body.passenger.name, phone: normalisePhone(body.passenger.phone) };
        } catch (err) {
          if (err instanceof BadPhoneError) {
            throw new ApiError(400, "bad_passenger_phone", "That is not a Cameroon phone number.");
          }
          throw err;
        }
      }

      const fromZone = await resolveZoneForPoint(body.pickupLat, body.pickupLng);
      const toZone = await prisma.zone.findUnique({ where: { code: body.toZone } });
      if (!toZone) throw new ApiError(404, "zone_not_found", "Unknown drop-off.");

      // A drop-off picked on the map can be anywhere the map goes. The fare is
      // the zone's, so a point miles past the zone would be carried there at
      // the zone's price. The picker says so before she gets here; this is the
      // check that holds when the app is wrong or old.
      if (body.dropLat !== undefined && body.dropLng !== undefined) {
        const km = haversineKm(
          { lat: body.dropLat, lng: body.dropLng },
          { lat: toZone.centroidLat, lng: toZone.centroidLng },
        );
        if (km > env.SERVICE_AREA_KM) {
          throw new ApiError(422, "outside_service_area", "That drop-off is outside the area Fako Ride serves.", {
            km: Math.round(km),
          });
        }
      }

      // Stops on the way: each named the way people say it, each inside the
      // area, each in its zone so its legs can be priced from the table.
      const stops: TripStop[] = [];
      for (const s of body.stops) {
        const zone = await resolveZoneForPoint(s.lat, s.lng);
        if (haversineKm(s, { lat: zone.centroidLat, lng: zone.centroidLng }) > env.SERVICE_AREA_KM) {
          throw new ApiError(422, "outside_service_area", "That stop is outside the area Fako Ride serves.");
        }
        const near = s.label ? null : await nearestLandmark(s.lat, s.lng);
        stops.push({
          lat: s.lat,
          lng: s.lng,
          label: s.label ?? placeLabel(near?.landmark.name, zone.name),
          zone: zone.code,
          zoneId: zone.id,
        });
      }

      const quote = await quoteWithStops({
        fromZoneId: fromZone.id,
        stopZoneIds: stops.map((s) => s.zoneId),
        toZoneId: toZone.id,
        vehicleType: body.vehicleType,
        mobileDiscountXaf: env.MOBILE_PAYMENT_DISCOUNT_XAF,
      });

      // Money off is for phone-paid rides only (see promos.ts), and Fako pays
      // it to the driver when the ride completes.
      const discount =
        body.paymentMethod === "CASH" ? NO_DISCOUNT : await riderDiscount(req.user!.sub, quote.mobilePriceXaf);
      const priceXaf =
        body.paymentMethod === "CASH" ? quote.priceXaf : quote.mobilePriceXaf - discount.discountXaf;
      const near = body.pickupLabel ? null : await nearestLandmark(body.pickupLat, body.pickupLng);

      // One live ride per rider. This was never checked — the app had words for
      // "you already have a ride running" and the API never said it — so a
      // double-tap booked two rides and sent two drivers to one person. Under
      // a lock per rider, so taps that arrive together cannot both pass.
      const trip = await oneAtATime(`book:${req.user!.sub}`, async (tx) => {
        const running = await tx.trip.findFirst({
          where: { riderId: req.user!.sub, status: { in: LIVE_FOR_RIDER } },
          select: { id: true },
        });
        if (running) {
          throw new ApiError(409, "trip_in_progress", "You already have a ride running.", { tripId: running.id });
        }
        return tx.trip.create({
          data: {
            riderId: req.user!.sub,
            fromZoneId: fromZone.id,
            toZoneId: toZone.id,
            pickupLat: body.pickupLat,
            pickupLng: body.pickupLng,
            pickupLabel: body.pickupLabel ?? placeLabel(near?.landmark.name, fromZone.name),
            pickupNote: body.pickupNote || null,
            ...(passenger ? { passengerName: passenger.name, passengerPhone: passenger.phone } : {}),
            ...(stops.length ? { stops } : {}),
            dropLat: body.dropLat ?? toZone.centroidLat,
            dropLng: body.dropLng ?? toZone.centroidLng,
            dropLabel: body.dropLabel ?? toZone.name,
            priceXaf,
            discountXaf: discount.discountXaf,
            discountReason: discount.reason,
            creditId: discount.creditId,
            paymentMethod: body.paymentMethod,
            vehicleType: body.vehicleType,
            needsHelmet: body.needsHelmet,
            womanDriverOnly: body.womanDriverOnly,
            pin: generatePin(),
          },
        });
      });
      await prisma.tripEvent.create({ data: { tripId: trip.id, status: "REQUESTED", actor: req.user!.sub } });

      const offered = await offerToNextDriver(trip.id);

      res.status(201).json({
        id: trip.id,
        status: offered ? "OFFERED" : "NO_DRIVER_FOUND",
        priceXaf: trip.priceXaf,
        discountXaf: trip.discountXaf,
        discountReason: trip.discountReason,
        paymentMethod: trip.paymentMethod,
        pin: trip.pin,
        pickupLabel: trip.pickupLabel,
        dropLabel: trip.dropLabel,
        hillFare: quote.hillFare,
        needsHelmet: trip.needsHelmet,
        womanDriverOnly: trip.womanDriverOnly,
      });
    }),
  );

  /**
   * The Trips tab: what this account has actually done.
   *
   * Serves a rider his own trips and a driver his own, because the two apps ask
   * the same question and there is no reason to answer it twice.
   */
  router.get(
    "/",
    requireAuth(),
    asyncHandler(async (req, res) => {
      const { limit, before } = z
        .object({
          limit: z.coerce.number().int().min(1).max(50).default(20),
          before: z.coerce.date().optional(),
        })
        .parse(req.query);

      const driver =
        req.user!.role === "DRIVER"
          ? await prisma.driver.findUnique({ where: { userId: req.user!.sub }, select: { id: true } })
          : null;

      const trips = await prisma.trip.findMany({
        where: {
          ...(driver ? { driverId: driver.id } : { riderId: req.user!.sub }),
          ...(before ? { requestedAt: { lt: before } } : {}),
        },
        orderBy: { requestedAt: "desc" },
        take: limit,
        select: {
          id: true,
          status: true,
          priceXaf: true,
          paymentMethod: true,
          pickupLabel: true,
          dropLabel: true,
          requestedAt: true,
          completedAt: true,
          toZone: { select: { code: true, name: true } },
        },
      });
      // So the list can say which rides were never paid for.
      const fares = await fareStates(trips);

      res.json({
        trips: trips.map((t) => ({ ...t, fare: fares.get(t.id) })),
        // A cursor rather than a page number: trips arrive while you scroll.
        nextBefore: trips.length === limit ? trips[trips.length - 1]!.requestedAt : null,
      });
    }),
  );

  /**
   * The one-tap chips at the top of the home screen.
   *
   * Where this rider actually goes, priced from where he is standing right now.
   * This is the density rule doing real work: two taps saved on the trip he
   * takes four times a week, and the price is on the chip before he commits.
   */
  router.get(
    "/repeats",
    requireAuth("RIDER", "ADMIN"),
    asyncHandler(async (req, res) => {
      const q = z
        .object({
          fromZone: z.string().optional(),
          fromLat: z.coerce.number().optional(),
          fromLng: z.coerce.number().optional(),
          limit: z.coerce.number().int().min(1).max(6).default(3),
        })
        .parse(req.query);

      let fromZone: { id: string; code: string; name: string };
      if (q.fromZone) {
        const zone = await prisma.zone.findUnique({ where: { code: q.fromZone } });
        if (!zone) throw new ApiError(404, "zone_not_found", "Unknown pickup zone.");
        fromZone = zone;
      } else if (q.fromLat !== undefined && q.fromLng !== undefined) {
        fromZone = await resolveZoneForPoint(q.fromLat, q.fromLng);
      } else {
        throw new ApiError(400, "missing_pickup", "Give either fromZone or fromLat/fromLng.");
      }

      const history = await prisma.trip.groupBy({
        by: ["toZoneId"],
        where: { riderId: req.user!.sub, status: "COMPLETED" },
        _count: { _all: true },
        _max: { completedAt: true },
        orderBy: [{ _count: { toZoneId: "desc" } }, { _max: { completedAt: "desc" } }],
        take: q.limit + 1, // one spare, in case the top one is where he already is
      });

      const repeats = [];
      for (const row of history) {
        if (row.toZoneId === fromZone.id) continue; // he is already there
        if (repeats.length >= q.limit) break;

        const quote = await quoteZonePair({
          fromZoneId: fromZone.id,
          toZoneId: row.toZoneId,
          mobileDiscountXaf: env.MOBILE_PAYMENT_DISCOUNT_XAF,
        });

        // What he called it last time, not what the gazetteer calls it.
        const last = await prisma.trip.findFirst({
          where: { riderId: req.user!.sub, toZoneId: row.toZoneId, status: "COMPLETED" },
          orderBy: { completedAt: "desc" },
          select: { dropLabel: true, toZone: { select: { code: true, name: true } } },
        });
        if (!last) continue;

        repeats.push({
          zone: last.toZone.code,
          name: last.toZone.name,
          label: last.dropLabel,
          tripCount: row._count._all,
          priceXaf: quote.priceXaf,
          mobilePriceXaf: quote.mobilePriceXaf,
          hillFare: quote.hillFare,
        });
      }

      res.json({ from: { code: fromZone.code, name: fromZone.name }, repeats });
    }),
  );

  /**
   * The ride this account is in the middle of, if any.
   *
   * The app only knew which ride was running while the screen for it was
   * open. Close the app on the way to Molyko — or let Android close it — and
   * opening it again landed on the home screen with no way back: the taxi
   * still coming, the PIN unreachable, Get help gone. Booking again only said
   * "you already have a ride running". This is how the app finds it again.
   *
   * `?side=rider` or `?side=driver` says which half of the app is asking,
   * because one account can be a driver who also rides: his rider screen must
   * not be handed the ride he is driving. Without it, a driver is answered as
   * a driver. Declared before "/:id", or "current" would be read as a trip id.
   */
  router.get(
    "/current",
    requireAuth(),
    asyncHandler(async (req, res) => {
      const side = z.enum(["rider", "driver"]).optional().parse(req.query.side);
      const asDriver = side ? side === "driver" : req.user!.role === "DRIVER";
      const driver = asDriver
        ? await prisma.driver.findUnique({ where: { userId: req.user!.sub }, select: { id: true } })
        : null;
      // The driver half of an account with no driver record has no ride.
      const trip =
        asDriver && !driver
          ? null
          : await prisma.trip.findFirst({
              where: driver
                ? { driverId: driver.id, status: { in: LIVE_FOR_DRIVER } }
                : { riderId: req.user!.sub, status: { in: LIVE_FOR_RIDER } },
              orderBy: { requestedAt: "desc" },
              select: { id: true, status: true, pickupLabel: true, dropLabel: true },
            });
      res.json({ trip });
    }),
  );

  /**
   * The road this ride is on right now, and how long it will take.
   *
   * Which road depends on where the ride is: the taxi coming to her before
   * pickup, the taxi carrying her to the drop-off after. Before a driver is
   * found, the whole journey as a preview. The rider and her driver may ask;
   * both screens call it again as the taxi moves, which the routing cache
   * absorbs.
   *
   * `leg` says which of those it is, so a screen can say "arrives in 4 min" or
   * "drop-off in 9 min" rather than an unlabelled number.
   */
  router.get(
    "/:id/route",
    requireAuth(),
    asyncHandler(async (req, res) => {
      const trip = await prisma.trip.findUnique({
        where: { id: param(req, "id") },
        select: {
          riderId: true,
          status: true,
          vehicleType: true,
          pickupLat: true,
          pickupLng: true,
          dropLat: true,
          dropLng: true,
          driverId: true,
          driver: { select: { userId: true } },
          toZone: { select: { centroidLat: true, centroidLng: true } },
          stops: true,
        },
      });
      if (!trip) throw new ApiError(404, "no_trip", "That trip does not exist.");
      const isRider = trip.riderId === req.user!.sub;
      const isDriver = trip.driver?.userId === req.user!.sub;
      if (!isRider && !isDriver && req.user!.role !== "ADMIN") {
        throw new ApiError(403, "not_yours", "That trip is not yours.");
      }

      // Stops on the way. Once the taxi has been within STOP_REACHED_KM of one
      // it is done — remembered in Redis — so the road ahead stops leading
      // back to it.
      const stops = tripStops(trip.stops);
      const reachedKey = `trip:${param(req, "id")}:stops-reached`;

      const pickup = { lat: trip.pickupLat, lng: trip.pickupLng };
      const drop = {
        lat: trip.dropLat ?? trip.toZone.centroidLat,
        lng: trip.dropLng ?? trip.toZone.centroidLng,
      };
      const taxi = trip.driverId ? await driverPosition(trip.driverId, trip.vehicleType) : null;

      let leg: "to_pickup" | "to_drop" | "journey";
      let from = pickup;
      let to = drop;
      let via: { lat: number; lng: number }[] = stops;
      if ((trip.status === "ACCEPTED" || trip.status === "ARRIVED") && taxi) {
        leg = "to_pickup";
        from = taxi;
        to = pickup;
        via = [];
      } else if (trip.status === "IN_PROGRESS") {
        leg = "to_drop";
        from = taxi ?? pickup;
        if (stops.length) {
          if (taxi) {
            const reachedNow = stops
              .map((s, i) => (haversineKm(taxi, s) <= STOP_REACHED_KM ? String(i) : null))
              .filter((i): i is string => i !== null);
            if (reachedNow.length) {
              await redis.sadd(reachedKey, ...reachedNow);
              await redis.expire(reachedKey, 6 * 60 * 60);
            }
          }
          const reached = new Set(await redis.smembers(reachedKey));
          // Everything up to the last stop reached is behind him.
          const last = Math.max(-1, ...[...reached].map(Number));
          via = stops.slice(last + 1);
        }
      } else {
        leg = "journey";
      }

      res.json({ leg, stopsAhead: via.length, ...(await roadRoute(from, to, via)) });
    }),
  );

  router.get(
    "/:id",
    requireAuth(),
    asyncHandler(async (req, res) => {
      const trip = await prisma.trip.findUnique({
        where: { id: param(req, "id") },
        include: {
          driver: { include: { user: { select: { name: true, phone: true, deletedAt: true } } } },
          fromZone: { select: { code: true, name: true } },
          toZone: { select: { code: true, name: true } },
          rider: { select: { name: true, photoKey: true, phone: true } },
        },
      });
      if (!trip) throw new ApiError(404, "no_trip", "That trip does not exist.");

      const isRider = trip.riderId === req.user!.sub;
      const isDriver = trip.driver?.userId === req.user!.sub;
      if (!isRider && !isDriver && req.user!.role !== "ADMIN") {
        throw new ApiError(403, "not_yours", "That trip is not yours.");
      }
      const liveForDriver = isDriver && LIVE_FOR_DRIVER.includes(trip.status);

      res.json({
        id: trip.id,
        status: trip.status,
        priceXaf: trip.priceXaf,
        // Taken off her price and paid to him by Fako: a first ride or an
        // invite credit. His fare is priceXaf + discountXaf.
        discountXaf: trip.discountXaf,
        discountReason: trip.discountReason,
        paymentMethod: trip.paymentMethod,
        pickupLabel: trip.pickupLabel,
        dropLabel: trip.dropLabel,
        from: trip.fromZone,
        to: trip.toZone,
        /**
         * Where those two places actually are.
         *
         * The labels are what a person reads; these are what the map draws.
         * Until now only the labels were sent, so a real map could show the
         * taxi moving but not where it was going.
         */
        pickup: { lat: trip.pickupLat, lng: trip.pickupLng },
        drop: { lat: trip.dropLat, lng: trip.dropLng },
        // Where at the pickup she is standing, in her words. Null when she
        // left it blank.
        pickupNote: trip.pickupNote,
        // Who is being picked up, when it is not her. The driver looks for
        // and calls this person; she sees it so she knows it was set.
        passenger: trip.passengerName
          ? {
              name: trip.passengerName,
              phone: liveForDriver || isRider ? trip.passengerPhone : null,
            }
          : null,
        // Stops on the way, in order. Empty for a ride straight there.
        stops: tripStops(trip.stops).map(({ lat, lng, label, zone }) => ({ lat, lng, label, zone })),
        // Only the rider reads the PIN out; the driver types what he is told.
        pin: isRider ? trip.pin : undefined,
        // So the app asks once and then stops asking.
        ...(isRider ? { riderStars: trip.riderStars } : {}),
        // Who he is picking up, while he is picking her up. The sign-in screen
        // has always told riders "drivers see this when they accept your ride";
        // until now nothing sent it. First name only, and only while it is live.
        //
        // Her number too, for the same window and no longer. His "Call her"
        // button dialled nothing — the number was never sent — while the
        // privacy page tells both sides they can call each other during a ride.
        ...(liveForDriver
          ? {
              rider: {
                firstName: trip.rider.name?.split(" ")[0] ?? null,
                hasPhoto: trip.rider.photoKey !== null,
                phone: trip.rider.phone,
                // Where she is now, if her phone has said in the last two
                // minutes — the socket pushes it as it moves; this is for a
                // driver who opens the screen in between. Only until she is
                // in the car.
                riderPosition: SHARE_WHILE.includes(trip.status) ? await riderPosition(trip.id) : null,
              },
            }
          : {}),
        // Where the money stands. Both phones used to say "paid" the moment the
        // ride ended, whatever the provider went on to say.
        fare: isRider || isDriver || req.user!.role === "ADMIN" ? await fareState(trip) : undefined,
        driver: trip.driver
          ? {
              name: trip.driver.user.name,
              // Null once he has deleted his account: the column then holds
              // a placeholder, and a Call button must not dial it.
              phone: trip.driver.user.deletedAt ? null : trip.driver.user.phone,
              plate: trip.driver.plate,
              rating: trip.driver.rating,
              // Zero means "new" — the 5.0 every driver starts on is not a rating.
              ratingCount: trip.driver.ratingCount,
              tripCount: trip.driver.tripCount,
              verified: trip.driver.status === "ACTIVE",
              // "ID checked · helmet on board" — both halves of that line.
              hasSpareHelmet: trip.driver.hasSpareHelmet,
            }
          : null,
        needsHelmet: trip.needsHelmet,
        womanDriverOnly: trip.womanDriverOnly,
        requestedAt: trip.requestedAt,
        acceptedAt: trip.acceptedAt,
        startedAt: trip.startedAt,
        completedAt: trip.completedAt,
      });
    }),
  );

  /**
   * Her position, when her phone's socket is down. The socket's
   * `rider:position` is the normal way; see modules/rider-position for who
   * may send it and when.
   */
  router.post(
    "/:id/rider-position",
    requireAuth(),
    asyncHandler(async (req, res) => {
      const tripId = param(req, "id");
      const shared = await shareRiderPosition(req.user!.sub, tripId, req.body);
      if (!shared.ok) {
        if (shared.reason === "bad_position") throw new ApiError(400, "bad_position", "That is not a position.");
        if (shared.reason === "no_trip") throw new ApiError(404, "no_trip", "That trip does not exist.");
        if (shared.reason === "not_yours") throw new ApiError(403, "not_yours", "That trip is not yours.");
        throw new ApiError(409, "not_now", "Your position is only shared while your taxi is on its way.");
      }
      emitToDriver(shared.driverId, "trip:rider_position", { tripId, ...shared.position });
      res.json({ ok: true });
    }),
  );

  /** Driver accepts — only the driver currently holding the offer. */
  router.post(
    "/:id/accept",
    requireAuth("DRIVER"),
    asyncHandler(async (req, res) => {
      const { trip, driver } = await loadTripForDriver(param(req, "id"), req.user!.sub);
      expectStatus(trip.status, ["OFFERED"]);

      const holder = await redis.get(offerKey(trip.id));
      if (holder !== driver.id) {
        throw new ApiError(409, "offer_gone", "That request has moved to another rider.");
      }

      // One passenger at a time. Dispatch no longer offers to a driver who is
      // carrying somebody, but an offer made a second before he accepted
      // another could still be sitting on his screen — so it is asked here too.
      const carrying = await prisma.trip.findFirst({
        where: { driverId: driver.id, status: { in: [...CARRYING_STATUSES] } },
        select: { id: true },
      });
      if (carrying) {
        throw new ApiError(409, "finish_current_ride", "Finish the ride you are on first.", { tripId: carrying.id });
      }
      await redis.del(offerKey(trip.id), driverOfferKey(driver.id));

      const updated = await transition(trip.id, ["OFFERED"], "ACCEPTED", driver.id, {
        driverId: driver.id,
        acceptedAt: new Date(),
      });

      // So a position ping knows which trip room to broadcast into. Expires on
      // its own: a driver whose phone dies mid-trip must not pin this forever.
      await redis.set(driverActiveTripKey(driver.id), trip.id, "EX", 4 * 3600);

      emitToRider(trip.riderId, "trip:accepted", { tripId: trip.id, driverId: driver.id });
      notify(trip.riderId, "accepted", { plate: driver.plate, pickup: trip.pickupLabel }, { tripId: trip.id });
      emitToTrip(trip.id, "trip:status", { tripId: trip.id, status: "ACCEPTED" });
      res.json({ status: updated.status, pickupLabel: updated.pickupLabel, priceXaf: updated.priceXaf });
    }),
  );

  router.post(
    "/:id/arrived",
    requireAuth("DRIVER"),
    asyncHandler(async (req, res) => {
      const { trip, driver } = await loadTripForDriver(param(req, "id"), req.user!.sub);
      if (trip.driverId !== driver.id) throw new ApiError(403, "not_yours", "That trip is not yours.");
      expectStatus(trip.status, ["ACCEPTED"]);

      await transition(trip.id, ["ACCEPTED"], "ARRIVED", driver.id, { arrivedAt: new Date() });
      emitToRider(trip.riderId, "trip:arrived", { tripId: trip.id });
      notify(trip.riderId, "arrived", { plate: driver.plate, pickup: trip.pickupLabel }, { tripId: trip.id });
      emitToTrip(trip.id, "trip:status", { tripId: trip.id, status: "ARRIVED" });
      res.json({ status: "ARRIVED" });
    }),
  );

  /** The PIN gate. No correct PIN, no trip — safety check and fraud check in one. */
  router.post(
    "/:id/start",
    requireAuth("DRIVER"),
    asyncHandler(async (req, res) => {
      const { pin } = z.object({ pin: z.string().regex(/^\d{4}$/) }).parse(req.body);
      const { trip, driver } = await loadTripForDriver(param(req, "id"), req.user!.sub);
      if (trip.driverId !== driver.id) throw new ApiError(403, "not_yours", "That trip is not yours.");
      expectStatus(trip.status, ["ACCEPTED", "ARRIVED"]);

      const supplied = Buffer.from(pin);
      const expected = Buffer.from(trip.pin);
      const ok = supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
      if (!ok) {
        await prisma.tripEvent.create({
          data: { tripId: trip.id, status: trip.status, actor: driver.id, meta: { pinAttemptFailed: true } },
        });
        throw new ApiError(400, "wrong_pin", "That code does not match. Ask the rider to read it again.");
      }

      await transition(trip.id, ["ACCEPTED", "ARRIVED"], "IN_PROGRESS", driver.id, {
        pinVerified: true,
        startedAt: new Date(),
      });
      emitToRider(trip.riderId, "trip:started", { tripId: trip.id });
      emitToTrip(trip.id, "trip:status", { tripId: trip.id, status: "IN_PROGRESS" });
      res.json({ status: "IN_PROGRESS" });
    }),
  );

  router.post(
    "/:id/complete",
    requireAuth("DRIVER"),
    asyncHandler(async (req, res) => {
      const { trip, driver } = await loadTripForDriver(param(req, "id"), req.user!.sub);
      if (trip.driverId !== driver.id) throw new ApiError(403, "not_yours", "That trip is not yours.");
      expectStatus(trip.status, ["IN_PROGRESS"]);

      const fare = await completeTrip(trip.id, driver.id);
      res.json({
        status: "COMPLETED",
        priceXaf: trip.priceXaf,
        paymentMethod: trip.paymentMethod,
        // PENDING means a prompt is on the rider's phone and he should wait for
        // it; FAILED means take the cash before the rider walks away.
        payment: fare ? { id: fare.id, status: fare.status } : null,
      });
    }),
  );

  router.post(
    "/:id/cancel",
    requireAuth(),
    asyncHandler(async (req, res) => {
      const { reason } = z.object({ reason: z.string().max(200).optional() }).parse(req.body ?? {});
      const trip = await prisma.trip.findUnique({ where: { id: param(req, "id") }, include: { driver: true } });
      if (!trip) throw new ApiError(404, "no_trip", "That trip does not exist.");
      expectStatus(trip.status, ["REQUESTED", "OFFERED", "ACCEPTED", "ARRIVED"]);

      const byRider = trip.riderId === req.user!.sub;
      const byDriver = trip.driver?.userId === req.user!.sub;
      if (!byRider && !byDriver) throw new ApiError(403, "not_yours", "That trip is not yours.");

      if (byRider) {
        await transition(trip.id, ["REQUESTED", "OFFERED", "ACCEPTED", "ARRIVED"], "CANCELLED_BY_RIDER", req.user!.sub, {
          cancelledAt: new Date(),
          cancelReason: reason ?? null,
        });
        await redis.del(offerKey(trip.id));
        if (trip.driverId) {
          await redis.del(driverActiveTripKey(trip.driverId));
          emitToDriver(trip.driverId, "trip:cancelled", { tripId: trip.id });
        }
        emitToTrip(trip.id, "trip:status", { tripId: trip.id, status: "CANCELLED_BY_RIDER" });
        res.json({ status: "CANCELLED_BY_RIDER" });
        return;
      }

      /**
       * A driver dropping out is not the end of the rider's trip.
       *
       * The cancellation is recorded as an event and the trip goes back into
       * the queue, excluding the driver who walked away. Writing
       * CANCELLED_BY_DRIVER onto the trip itself would make re-offering
       * impossible, because dispatch only picks up REQUESTED and OFFERED — the
       * rider would sit watching a spinner that can never resolve.
       */
      const cancellingDriverId = trip.driverId;
      if (!cancellingDriverId) throw new ApiError(409, "wrong_state", "That trip has no driver to cancel it.");

      await prisma.$transaction([
        prisma.tripEvent.create({
          data: {
            tripId: trip.id,
            status: "CANCELLED_BY_DRIVER",
            actor: req.user!.sub,
            meta: { driverId: cancellingDriverId, reason: reason ?? null },
          },
        }),
        prisma.trip.update({
          where: { id: trip.id },
          data: {
            status: "REQUESTED",
            driverId: null,
            acceptedAt: null,
            arrivedAt: null,
            cancelReason: reason ?? null,
            offeredDriverIds: trip.offeredDriverIds.includes(cancellingDriverId)
              ? undefined
              : { push: cancellingDriverId },
          },
        }),
      ]);
      await redis.del(offerKey(trip.id), driverActiveTripKey(cancellingDriverId));

      emitToRider(trip.riderId, "trip:driver_cancelled", { tripId: trip.id });
      notify(trip.riderId, "driver_cancelled", {}, { tripId: trip.id });
      const requeued = await offerToNextDriver(trip.id);
      res.json({ status: requeued ? "OFFERED" : "NO_DRIVER_FOUND", requeued });
    }),
  );

  /**
   * "Leave it" on the offer card.
   *
   * Distinct from cancelling: nothing has been agreed yet, so this is not a
   * broken promise to a rider and must not be recorded as one. It moves the
   * trip to the next nearest bike immediately rather than making the rider wait
   * out the twelve seconds.
   */
  router.post(
    "/:id/decline",
    requireAuth("DRIVER"),
    asyncHandler(async (req, res) => {
      const { trip, driver } = await loadTripForDriver(param(req, "id"), req.user!.sub);
      expectStatus(trip.status, ["OFFERED"]);

      const holder = await redis.get(offerKey(trip.id));
      if (holder !== driver.id) throw new ApiError(409, "offer_gone", "That request has already moved on.");

      await redis.del(offerKey(trip.id), driverOfferKey(driver.id));
      await prisma.tripEvent.create({
        data: { tripId: trip.id, status: "OFFERED", actor: driver.id, meta: { declined: true } },
      });

      const offered = await offerToNextDriver(trip.id);
      res.json({ declined: true, passedOn: offered });
    }),
  );

  /**
   * "Try again" on a phone payment that did not go through.
   *
   * Only for the rider, only for a finished ride she chose to pay by phone,
   * and never a second prompt while one is already on her phone: the charge
   * hands back the one in flight rather than sending another.
   */
  router.post(
    "/:id/pay-again",
    requireAuth("RIDER"),
    asyncHandler(async (req, res) => {
      const trip = await prisma.trip.findUnique({ where: { id: param(req, "id") } });
      if (!trip || trip.riderId !== req.user!.sub) throw new ApiError(404, "no_trip", "That trip does not exist.");
      if (trip.status !== "COMPLETED") throw new ApiError(409, "not_completed", "This ride is not finished yet.");
      if (trip.paymentMethod === "CASH") throw new ApiError(409, "pays_cash", "This ride is paid in cash.");

      const before = await fareState(trip);
      if (before.state === "PAID" || before.state === "PAID_IN_CASH") {
        throw new ApiError(409, "already_paid", "This ride is already paid.");
      }
      await chargeTripFare(trip.id);
      res.json({ fare: await fareState(trip) });
    }),
  );

  /** The driver took cash for a fare her phone did not pay. See takeCashInstead. */
  router.post(
    "/:id/paid-cash",
    requireAuth("DRIVER"),
    asyncHandler(async (req, res) => {
      const { trip, driver } = await loadTripForDriver(param(req, "id"), req.user!.sub);
      if (trip.driverId !== driver.id) throw new ApiError(403, "not_yours", "That trip is not yours.");
      if (trip.status !== "COMPLETED") throw new ApiError(409, "not_completed", "Finish the ride first.");
      if (trip.paymentMethod === "CASH") {
        // Already recorded when he finished it; nothing to change.
        res.json({ fare: await fareState(trip) });
        return;
      }
      res.json({ fare: await takeCashInstead(trip.id, driver.id) });
    }),
  );

  router.post(
    "/:id/rate",
    requireAuth("RIDER"),
    asyncHandler(async (req, res) => {
      const { stars, comment } = z
        .object({ stars: z.number().int().min(1).max(5), comment: z.string().max(500).optional() })
        .parse(req.body);

      const trip = await prisma.trip.findUnique({ where: { id: param(req, "id") } });
      if (!trip || trip.riderId !== req.user!.sub) throw new ApiError(404, "no_trip", "That trip does not exist.");
      if (trip.status !== "COMPLETED" || !trip.driverId) {
        throw new ApiError(409, "not_completed", "You can only rate a finished trip.");
      }

      const driverId = trip.driverId;
      await prisma.$transaction(async (tx) => {
        // Once per ride. Every call used to count as a new rating, so one
        // rider tapping one star a hundred times could sink a driver. Marking
        // the trip rated is the same statement that checks it was not.
        const marked = await tx.trip.updateMany({
          where: { id: trip.id, ratedAt: null },
          data: { riderStars: stars, ratedAt: new Date() },
        });
        if (marked.count === 0) throw new ApiError(409, "already_rated", "You have already rated this ride.");

        // The average in one statement, from the row as it is now, so ratings
        // that arrive together cannot overwrite each other's arithmetic.
        await tx.$executeRaw`
          UPDATE "Driver"
          SET "rating" = ("rating" * "ratingCount" + ${stars}) / ("ratingCount" + 1),
              "ratingCount" = "ratingCount" + 1
          WHERE "id" = ${driverId}`;
        await tx.tripEvent.create({
          data: { tripId: trip.id, status: "COMPLETED", actor: req.user!.sub, meta: { stars, comment: comment ?? null } },
        });
      });

      res.json({ rated: true });
    }),
  );

  // Both hang off one trip, so they mount here rather than at the top level.
  router.use("/:id/share", tripShareRouter());
  router.use("/:id/sos", tripSosRouter());
  // Recognising each other at the kerb. Guarded by trip membership, not by role.
  router.use("/:id/photo", tripPhotoRouter());

  return router;
}
