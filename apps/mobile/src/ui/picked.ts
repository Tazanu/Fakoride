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
  return useSyncExternalStore(subscribe, () => pickup, () => pickup);
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/**
 * Stops on the way, chosen on the map, in order — up to two.
 *
 * Held here for the same reason as the pickup: the picker adds one and goes
 * back, and the confirm screen reads the list. Cleared once the ride is booked.
 */
let stops: PickedPlace[] = [];

export const MAX_STOPS = 2;

export function addPickedStop(place: PickedPlace): void {
  if (stops.length >= MAX_STOPS) return;
  stops = [...stops, place];
  emit();
}

export function removePickedStop(index: number): void {
  stops = stops.filter((_, i) => i !== index);
  emit();
}

export function clearPickedStops(): void {
  if (stops.length === 0) return;
  stops = [];
  emit();
}

export function usePickedStops(): PickedPlace[] {
  return useSyncExternalStore(subscribe, () => stops, () => stops);
}
