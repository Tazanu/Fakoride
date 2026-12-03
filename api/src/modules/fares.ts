/**
 * The fare service: reads the table, falls back to the formula for a pair nobody
 * has priced yet, and serves the destination list the home screen is built from.
 *
 * Fako Ride does not run a meter. A trip costs what the table says it costs for
 * that directed zone pair, and the rider sees that number before committing.
 * The arithmetic itself lives in ./fare-math so it can be tested without a
 * database and reused in the apps.
 */

import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { asyncHandler, ApiError, param } from "../lib/http";
import { requireAuth } from "../middleware/auth";
import { resolveZoneForPoint } from "./geo";
import {
  computeFormulaFare,
  fareWithStops,
  isHillFare,
  motoFareFromCar,
  roadKm,
  MAX_STOPS,
  MIN_FARE_XAF,
  type FarePoint,
} from "./fare-math";
import { env } from "../env";
import { riderDiscount } from "./promos";

/** Whether motos run in this zone — see MOTO_ZONES. */
export function motoAllowedIn(zoneCode: string): boolean {
  return env.MOTO_ZONES.includes(zoneCode.toUpperCase());
}

export * from "./fare-math";

export type Quote = {
  fromZoneCode: string;
  toZoneCode: string;
  vehicleType: "MOTO" | "CAR";
  priceXaf: number;
  mobilePriceXaf: number;
  hillFare: boolean;
  source: "FORMULA" | "FIELD";
};

/**
 * Look up the quoted price for a zone pair. The table is authoritative; the
 * formula is only a fallback for a pair nobody has priced yet.
 */
export async function quoteZonePair(opts: {
  fromZoneId: string;
  toZoneId: string;
  vehicleType?: "MOTO" | "CAR";
  mobileDiscountXaf: number;
}): Promise<Quote> {
  const vehicleType = opts.vehicleType ?? "CAR";

  if (opts.fromZoneId === opts.toZoneId) {
    throw new ApiError(400, "same_zone", "Pickup and drop-off are in the same zone.");
  }

  const [fromZone, toZone] = await Promise.all([
    prisma.zone.findUnique({ where: { id: opts.fromZoneId } }),
    prisma.zone.findUnique({ where: { id: opts.toZoneId } }),
  ]);
  if (!fromZone || !toZone) throw new ApiError(404, "zone_not_found", "Unknown zone.");

  // A moto only where both ends run bikes. Asked anywhere else, say so — a
  // price for a ride nobody will come to make is worse than none.
  if (vehicleType === "MOTO" && !(motoAllowedIn(fromZone.code) && motoAllowedIn(toZone.code))) {
    throw new ApiError(422, "moto_not_here", "Moto rides are not offered between these places.");
  }

  const row = await prisma.fare.findUnique({
    where: {
      fromZoneId_toZoneId_vehicleType: {
        fromZoneId: opts.fromZoneId,
        toZoneId: opts.toZoneId,
        vehicleType,
      },
    },
  });

  // For motos, only a price somebody set in the field counts. Databases seeded
  // before the taxi pivot still hold FORMULA moto rows at what are now taxi
  // prices; those are leftovers, not prices, and the share of the taxi fare
  // below is the better guess until a human sets the pair.
  const usable = row && (vehicleType === "CAR" || row.source === "FIELD") ? row : null;

  let priceXaf: number;
  if (usable) {
    priceXaf = usable.priceXaf;
  } else if (vehicleType === "MOTO") {
    // No moto row yet: a share of what the taxi costs for the same pair.
    const car = await prisma.fare.findUnique({
      where: {
        fromZoneId_toZoneId_vehicleType: { fromZoneId: opts.fromZoneId, toZoneId: opts.toZoneId, vehicleType: "CAR" },
      },
      select: { priceXaf: true },
    });
    const carPrice = car?.priceXaf ?? computeFormulaFare(zonePoint(fromZone), zonePoint(toZone));
    priceXaf = motoFareFromCar(carPrice, env.MOTO_FARE_PERCENT);
  } else {
    priceXaf = computeFormulaFare(zonePoint(fromZone), zonePoint(toZone));
  }

  return {
    fromZoneCode: fromZone.code,
    toZoneCode: toZone.code,
    vehicleType,
    priceXaf,
    mobilePriceXaf: Math.max(MIN_FARE_XAF, priceXaf - opts.mobileDiscountXaf),
    hillFare: isHillFare(zonePoint(fromZone), zonePoint(toZone)),
    source: usable?.source ?? "FORMULA",
  };
}

function zonePoint(z: { centroidLat: number; centroidLng: number; elevationM: number }): FarePoint {
  return { lat: z.centroidLat, lng: z.centroidLng, elevationM: z.elevationM };
}

/**
 * A quote for a ride with stops on the way (see fareWithStops). With no stops
 * it is exactly quoteZonePair. `stops` in the answer says how many were priced.
 */
export async function quoteWithStops(opts: {
  fromZoneId: string;
  stopZoneIds: string[];
  toZoneId: string;
  vehicleType?: "MOTO" | "CAR";
  mobileDiscountXaf: number;
}): Promise<Quote & { stops: number }> {
  const direct = await quoteZonePair(opts);
  if (opts.stopZoneIds.length === 0) return { ...direct, stops: 0 };

  const chain = [opts.fromZoneId, ...opts.stopZoneIds, opts.toZoneId];
  const legsXaf: (number | null)[] = [];
  for (let i = 1; i < chain.length; i++) {
    const a = chain[i - 1]!;
    const b = chain[i]!;
    legsXaf.push(
      a === b
        ? null
        : (await quoteZonePair({ fromZoneId: a, toZoneId: b, vehicleType: opts.vehicleType, mobileDiscountXaf: 0 }))
            .priceXaf,
    );
  }
  const priceXaf = fareWithStops({ directXaf: direct.priceXaf, legsXaf, stopFeeXaf: env.STOP_FEE_XAF });
  return {
    ...direct,
    priceXaf,
    mobilePriceXaf: Math.max(MIN_FARE_XAF, priceXaf - opts.mobileDiscountXaf),
    stops: opts.stopZoneIds.length,
  };
}

/** "4.15,9.28;4.16,9.29" → points. At most MAX_STOPS; anything else is refused. */
export function parseStops(raw: string | undefined): { lat: number; lng: number }[] {
  if (!raw) return [];
  const points = raw.split(";").map((pair) => {
    const [lat, lng] = pair.split(",").map(Number);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new ApiError(400, "bad_stops", "Stops are lat,lng;lat,lng.");
    return { lat: lat!, lng: lng! };
  });
  if (points.length > MAX_STOPS) throw new ApiError(400, "too_many_stops", `At most ${MAX_STOPS} stops.`);
  return points;
}

// --- routes ----------------------------------------------------------------

const quoteQuery = z.object({
  fromLat: z.coerce.number().optional(),
  fromLng: z.coerce.number().optional(),
  fromZone: z.string().optional(),
  toZone: z.string(),
  vehicleType: z.enum(["MOTO", "CAR"]).default("CAR"),
  /** Stops on the way, "lat,lng;lat,lng". */
  stops: z.string().optional(),
});

export function faresRouter(config: { mobileDiscountXaf: number }): Router {
  const router = Router();

  /** Every drop-off reachable from a zone, with its price. This is the home screen. */
  router.get(
    "/from/:zoneCode",
    asyncHandler(async (req, res) => {
      const zone = await prisma.zone.findUnique({ where: { code: param(req, "zoneCode") } });
      if (!zone) throw new ApiError(404, "zone_not_found", "Unknown zone.");

      const fares = await prisma.fare.findMany({
        where: { fromZoneId: zone.id, vehicleType: "CAR" },
        include: { toZone: true },
        orderBy: { priceXaf: "asc" },
      });

      res.json({
        from: { code: zone.code, name: zone.name },
        destinations: fares.map((f) => ({
          code: f.toZone.code,
          name: f.toZone.name,
          priceXaf: f.priceXaf,
          mobilePriceXaf: Math.max(MIN_FARE_XAF, f.priceXaf - config.mobileDiscountXaf),
          hillFare: isHillFare(zonePoint(zone), zonePoint(f.toZone)),
          distanceKm: Number(roadKm(zonePoint(zone), zonePoint(f.toZone)).toFixed(2)),
          source: f.source,
        })),
      });
    }),
  );

  /** A single quote, by zone codes or by a GPS point we resolve to a zone. */
  router.get(
    "/quote",
    requireAuth(),
    asyncHandler(async (req, res) => {
      const q = quoteQuery.parse(req.query);

      let fromZoneId: string;
      if (q.fromZone) {
        const z = await prisma.zone.findUnique({ where: { code: q.fromZone } });
        if (!z) throw new ApiError(404, "zone_not_found", "Unknown pickup zone.");
        fromZoneId = z.id;
      } else if (q.fromLat !== undefined && q.fromLng !== undefined) {
        fromZoneId = (await resolveZoneForPoint(q.fromLat, q.fromLng)).id;
      } else {
        throw new ApiError(400, "missing_pickup", "Give either fromZone or fromLat/fromLng.");
      }

      const toZone = await prisma.zone.findUnique({ where: { code: q.toZone } });
      if (!toZone) throw new ApiError(404, "zone_not_found", "Unknown drop-off zone.");

      const stopZoneIds: string[] = [];
      for (const s of parseStops(q.stops)) stopZoneIds.push((await resolveZoneForPoint(s.lat, s.lng)).id);

      const quote = await quoteWithStops({
        fromZoneId,
        stopZoneIds,
        toZoneId: toZone.id,
        vehicleType: q.vehicleType,
        mobileDiscountXaf: config.mobileDiscountXaf,
      });
      // Hers alone: a first ride, or a credit from a friend she invited. Only
      // on a phone-paid ride, so it comes off the mobile price.
      const discount = await riderDiscount(req.user!.sub, quote.mobilePriceXaf);

      res.json({
        ...quote,
        discount: discount.discountXaf > 0 ? { xaf: discount.discountXaf, reason: discount.reason } : null,
        // Where a drop-off chosen from the list is taken to: the zone's middle.
        // The confirm screen draws the route there before she books.
        toCentroid: { lat: toZone.centroidLat, lng: toZone.centroidLng },
      });
    }),
  );

  return router;
}
