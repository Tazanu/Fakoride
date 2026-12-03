/**
 * Finding her, fast enough to be useful.
 *
 * `getCurrentPositionAsync` waits for a fresh satellite fix, and indoors — a
 * bar on the Molyko strip, the UB library, anywhere with a roof — that wait can
 * run past a minute or never resolve at all. The screen sits on a spinner and
 * she puts the phone away.
 *
 * So: take the fix the phone already has, and only go looking for a new one if
 * there isn't one or it is stale. A position from two minutes ago is wrong by a
 * couple of hundred metres at worst, which lands in the same zone, and the zone
 * is all the fare depends on. Being approximately right immediately beats being
 * exactly right after she has given up.
 */

import * as Location from "expo-location";
import { useEffect, useState } from "react";

export type Fix = { lat: number; lng: number };

/** Older than this and it is worth waiting for a new one. */
const STALE_AFTER_MS = 2 * 60_000;

/** Long enough for a cold GPS lock outdoors, short enough not to feel broken. */
const FRESH_TIMEOUT_MS = 12_000;

const toFix = (p: Location.LocationObject): Fix => ({
  lat: p.coords.latitude,
  lng: p.coords.longitude,
});

/**
 * A usable position, or null if the phone genuinely cannot say.
 *
 * Caller has already asked for permission — this does not, because the place to
 * ask is the moment the screen needs it and that is not here.
 */
export async function findMe(): Promise<Fix | null> {
  try {
    const known = await Location.getLastKnownPositionAsync({ maxAge: STALE_AFTER_MS });
    if (known) return toFix(known);
  } catch {
    // No cached fix. Normal on a phone that has just booted.
  }

  try {
    // Races the lock against a deadline: without this the promise can outlive
    // the screen that is waiting on it.
    const fresh = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), FRESH_TIMEOUT_MS)),
    ]);
    if (fresh) return toFix(fresh);
  } catch {
    // Location off at the OS level, or the fix failed outright.
  }

  // One last try with anything at all, however rough. A cell-tower fix is
  // several hundred metres out and still usually names the right zone.
  try {
    const rough = await Location.getLastKnownPositionAsync({});
    if (rough) return toFix(rough);
  } catch {
    // Nothing to be had.
  }

  return null;
}

/**
 * Where I am, as state.
 *
 * `findMe` is a promise; a map needs a value it can re-render on. Three screens
 * wanted the same six lines around it, so they live here once.
 *
 * Cheap to call: `findMe` asks for the last known fix before it asks the GPS,
 * so a second screen opening a moment later gets the answer immediately rather
 * than waking the radio again.
 *
 * **It does not ask for permission**, deliberately. A prompt should follow
 * something the person did, with a reason attached — the rider's home screen
 * asks before finding her a taxi, and the driver's asks before he goes online.
 * A map quietly wanting to draw a dot is not a reason. Without permission this
 * returns null and the map opens on the town instead, which is a fair answer
 * to a question nobody agreed to.
 */
/**
 * Where I am, kept up to date while `active`.
 *
 * `useWhereIAm` answers once, which is right for a home screen and wrong for a
 * ride: her dot sat at the pickup for the whole trip while the taxi carried her
 * across town. This starts from the same quick answer, then follows the phone
 * as it moves — every few seconds or every few metres, whichever comes later —
 * and stops following the moment `active` goes false or the screen closes.
 *
 * Same rule on permission: never asks. Without it, it stays the one answer.
 */
export function useLivePosition(active: boolean): Fix | null {
  const [fix, setFix] = useState<Fix | null>(null);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    let sub: Location.LocationSubscription | null = null;

    void findMe()
      .then((first) => {
        if (alive && first) setFix(first);
      })
      .catch(() => undefined);

    void (async () => {
      try {
        const { granted } = await Location.getForegroundPermissionsAsync();
        if (!granted || !alive) return;
        const watching = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.High, timeInterval: LIVE_EVERY_MS, distanceInterval: LIVE_EVERY_M },
          (p) => {
            if (alive) setFix(toFix(p));
          },
        );
        if (alive) sub = watching;
        else watching.remove();
      } catch {
        // Location switched off mid-ride. The last answer stands.
      }
    })();

    return () => {
      alive = false;
      sub?.remove();
    };
  }, [active]);

  return fix;
}

/** How often a live position may change, at most. */
const LIVE_EVERY_MS = 4000;
/** And how far the phone must move before it does — GPS wobbles a few metres standing still. */
const LIVE_EVERY_M = 8;

export function useWhereIAm(): Fix | null {
  const [fix, setFix] = useState<Fix | null>(null);

  useEffect(() => {
    let alive = true;
    void findMe()
      .then((next) => {
        if (alive && next) setFix(next);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  return fix;
}
