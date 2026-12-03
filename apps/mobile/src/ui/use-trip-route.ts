/**
 * The road a live ride is on, kept current — for her ride screen and his.
 *
 * Asked again straight away when the ride changes stage (accepted → arrived →
 * in progress: the road changes from "to her" to "to where she is going"),
 * and as the taxi moves — but not more than every few seconds, because a
 * position arrives every three and each question costs her data and the
 * server a routing call. A slow heartbeat covers a taxi standing still.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { TripRoute } from "@/api/rider";

/** Fastest a moving taxi re-asks for its route. */
const MOVED_EVERY_MS = 10_000;
/** And how often it asks anyway, moving or not. */
const HEARTBEAT_MS = 30_000;

export function useTripRoute(
  /** How to ask; null while there is no live ride to route. */
  load: (() => Promise<TripRoute>) | null,
  /** Changes when the ride changes stage. Asks at once. */
  stage: string,
  /** Changes as the taxi moves. Asks, at most every ten seconds. */
  moved: string,
): TripRoute | null {
  const [route, setRoute] = useState<TripRoute | null>(null);
  const loader = useRef(load);
  loader.current = load;
  const lastAt = useRef(0);
  const active = load !== null;

  const ask = useCallback(() => {
    const l = loader.current;
    if (!l) return;
    lastAt.current = Date.now();
    void l()
      .then(setRoute)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!active) {
      setRoute(null);
      return;
    }
    ask();
  }, [active, stage, ask]);

  useEffect(() => {
    if (!active || Date.now() - lastAt.current < MOVED_EVERY_MS) return;
    ask();
  }, [active, moved, ask]);

  useEffect(() => {
    if (!active) return;
    const beat = setInterval(ask, HEARTBEAT_MS);
    return () => clearInterval(beat);
  }, [active, ask]);

  return route;
}
