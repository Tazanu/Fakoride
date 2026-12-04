/**
 * Home and Work.
 *
 * The two places a rider goes most, one tap from her home screen. Her ride
 * history already offers the places she has been; these are the two she
 * names herself, and they are there before her first ride.
 *
 *   GET    /me/places          both, with the zone each is priced from
 *   PUT    /me/places/:kind    set or move one (HOME or WORK)
 *   DELETE /me/places/:kind    forget one
 *
 * Only inside the area Fako Ride serves: a Home saved in Douala would be a
 * shortcut to a ride nobody can take.
 */

import { Router } from "express";
import { z } from "zod";
import type { PlaceKind } from "@prisma/client";
import { env } from "../env";
import { prisma } from "../lib/prisma";
import { ApiError, asyncHandler } from "../lib/http";
import { requireAuth } from "../middleware/auth";
import { haversineKm } from "./fare-math";
import { nearestLandmark, placeLabel, resolveZoneForPoint } from "./geo";

const KINDS = ["HOME", "WORK"] as const;

const kindParam = z
  .string()
  .transform((v) => v.toUpperCase())
  .pipe(z.enum(KINDS));

const placeBody = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  /** Her own words for it, if she gave any. Otherwise named from the nearest landmark. */
  label: z.string().trim().min(2).max(80).optional(),
});

export function placesRouter(): Router {
  const router = Router();
  router.use(requireAuth());

  router.get(
    "/",
    asyncHandler(async (req, res) => {
      const rows = await prisma.savedPlace.findMany({
        where: { userId: req.user!.sub },
        orderBy: { kind: "asc" },
      });
      const places = await Promise.all(
        rows.map(async (p) => {
          const zone = await resolveZoneForPoint(p.lat, p.lng);
          return { kind: p.kind, label: p.label, lat: p.lat, lng: p.lng, zone: { code: zone.code, name: zone.name } };
        }),
      );
      res.json({ places });
    }),
  );

  router.put(
    "/:kind",
    asyncHandler(async (req, res) => {
      const kind = kindParam.parse(req.params.kind) as PlaceKind;
      const body = placeBody.parse(req.body);

      const zone = await resolveZoneForPoint(body.lat, body.lng);
      const km = haversineKm({ lat: body.lat, lng: body.lng }, { lat: zone.centroidLat, lng: zone.centroidLng });
      if (km > env.SERVICE_AREA_KM) {
        throw new ApiError(400, "outside_service_area", "Fako Ride does not go there yet.", { km: Math.round(km) });
      }
      const near = await nearestLandmark(body.lat, body.lng);
      const label = body.label ?? placeLabel(near?.landmark.name, zone.name);

      const saved = await prisma.savedPlace.upsert({
        where: { userId_kind: { userId: req.user!.sub, kind } },
        create: { userId: req.user!.sub, kind, label, lat: body.lat, lng: body.lng },
        update: { label, lat: body.lat, lng: body.lng },
      });
      res.json({
        place: { kind: saved.kind, label: saved.label, lat: saved.lat, lng: saved.lng, zone: { code: zone.code, name: zone.name } },
      });
    }),
  );

  router.delete(
    "/:kind",
    asyncHandler(async (req, res) => {
      const kind = kindParam.parse(req.params.kind) as PlaceKind;
      await prisma.savedPlace.deleteMany({ where: { userId: req.user!.sub, kind } });
      res.json({ ok: true });
    }),
  );

  return router;
}
