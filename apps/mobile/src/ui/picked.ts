/**
 * A pickup she set on the map, in place of where the phone says she is.
 *
 * GPS is often wrong in the ways that matter here: indoors at the UB library
 * it is a block out, under a roof it may never come, and she may be booking
 * for where she will be in ten minutes rather than where she stands. Setting
 * the pickup on the map answers all three. Home and the confirm screen both
 * read it, so one choice holds for the whole booking.
 *
 * Held in memory for this session only. It is forgotten once a ride is booked
 * or she asks for her own position again — a pickup from yesterday's ride
 * would be a taxi sent to the wrong end of town.
 */

import { useSyncExternalStore } from "react";
import type { LatLng } from "./map-frame";

export type PickedPlace = LatLng & {
  /** What the driver reads: "Near Malingo Junction, Malingo". */
  label: string;
  /** The zone it resolved to, for the fare. */
  zone: { code: string; name: string };
};

let pickup: PickedPlace | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const fn of listeners) fn();
}

export function setPickedPickup(place: PickedPlace | null): void {
  pickup = place;
  emit();
}

export function usePickedPickup(): PickedPlace | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => pickup,
    () => pickup,
  );
}
