/**
 * Where she is, while he is coming for her.
 *
 * The pickup is a point taken when she booked. Ten minutes later she has
 * walked out to the main road so he will not have to climb to her gate, and
 * he drives to a pin she left behind. So between "accepted" and "she is in
 * the car" her phone sends where it is, and only her driver is told.
 *
 * Narrow on purpose:
 *   - only the rider of that trip may send it;
 *   - only while ACCEPTED or ARRIVED — not before a driver has the trip, and
 *     not once the ride has started, when they are in the same car;
 *   - only her driver hears it, never the share link and never the console;
 *   - nothing is written to Postgres. One Redis key per trip, gone two
 *     minutes after her last position, which is what the privacy notice says.
 */

import type { TripStatus } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { redis } from "../lib/redis";

/** While the taxi is on its way to her, or waiting at the kerb. */
export const SHARE_WHILE: TripStatus[] = ["ACCEPTED", "ARRIVED"];

/** A position older than this is no longer where she is. */
export const RIDER_POSITION_TTL_S = 120;

export const riderPositionKey = (tripId: string) => `trip:${tripId}:rider_pos`;

export type RiderPosition = {
  lat: number;
  lng: number;
  /** Metres, as her phone reports it. Null when it did not say. */
  accuracy: number | null;
  /** When the server received it, ISO. */
  at: string;
};

/**
 * The position she sent, or null if it is not one. Pure, so it is tested on
 * its own: a phone with location half-off sends nonsense, and nonsense must
 * not move a pin on his map.
 */
export function cleanPosition(raw: unknown): Omit<RiderPosition, "at"> | null {
  if (!raw || typeof raw !== "object") return null;
  const { lat, lng, accuracy } = raw as Record<string, unknown>;
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  // 0,0 is what a phone with no fix sometimes says. It is in the sea off Ghana.
  if (lat === 0 && lng === 0) return null;
  const acc =
    typeof accuracy === "number" && Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= 10_000
      ? Math.round(accuracy)
      : null;
  return { lat, lng, accuracy: acc };
}

export type ShareResult =
  | { ok: true; driverId: string; position: RiderPosition }
  | { ok: false; reason: "bad_position" | "no_trip" | "not_yours" | "not_now" };

/**
 * Take her position for her trip. The caller tells her driver: the socket
 * handler and the REST fallback both do, so this stays free of the socket.
 */
export async function shareRiderPosition(userId: string, tripId: string, raw: unknown): Promise<ShareResult> {
  const clean = cleanPosition(raw);
  if (!clean) return { ok: false, reason: "bad_position" };

  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    select: { riderId: true, driverId: true, status: true },
  });
  if (!trip) return { ok: false, reason: "no_trip" };
  if (trip.riderId !== userId) return { ok: false, reason: "not_yours" };
  if (!trip.driverId || !SHARE_WHILE.includes(trip.status)) return { ok: false, reason: "not_now" };

  const position: RiderPosition = { ...clean, at: new Date().toISOString() };
  await redis.set(riderPositionKey(tripId), JSON.stringify(position), "EX", RIDER_POSITION_TTL_S);
  return { ok: true, driverId: trip.driverId, position };
}

/** Her last position for this trip, or null when there is none or it went stale. */
export async function riderPosition(tripId: string): Promise<RiderPosition | null> {
  const raw = await redis.get(riderPositionKey(tripId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as RiderPosition;
  } catch {
    return null;
  }
}

/** Once she is in the car, or the ride is over: forget where she was. */
export async function forgetRiderPosition(tripId: string): Promise<void> {
  await redis.del(riderPositionKey(tripId));
}
