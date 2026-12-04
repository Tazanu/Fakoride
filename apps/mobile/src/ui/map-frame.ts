/**
 * Where the camera should sit, given what we know.
 *
 * Shared by the phone map and the browser map so both frame a trip the same
 * way: the midpoint of every point we have, and a zoom wide enough to hold the
 * two furthest apart. Buea is about 6 km across, so this never zooms far out.
 */

export type LatLng = { lat: number; lng: number };

/**
 * Buea, when we have nothing better.
 *
 * Never a silent fallback for a missing fix — the screens say "finding you"
 * in their own words. This is only so the map has somewhere to open.
 */
export const BUEA: LatLng = { lat: 4.1527, lng: 9.2415 };

/** Close enough to read a junction, wide enough to see where you are going. */
export const CLOSE_ZOOM = 14.5;

export function frameView(points: LatLng[]): { centre: LatLng; zoom: number } {
  if (points.length === 0) return { centre: BUEA, zoom: CLOSE_ZOOM };
  const lats = points.map((p) => p.lat);
  const lngs = points.map((p) => p.lng);
  const centre = {
    lat: (Math.min(...lats) + Math.max(...lats)) / 2,
    lng: (Math.min(...lngs) + Math.max(...lngs)) / 2,
  };
  const span = Math.max(Math.max(...lats) - Math.min(...lats), Math.max(...lngs) - Math.min(...lngs));
  if (span < 0.004) return { centre, zoom: CLOSE_ZOOM };
  // Each zoom level halves what fits: 0.008 degrees is about a kilometre
  // here, which wants roughly zoom 14.
  return { centre, zoom: Math.max(11.5, Math.min(CLOSE_ZOOM, Math.log2(0.36 / span))) };
}

/** Metres between two points, as the crow flies. Plenty for "has she moved". */
export function haversineM(a: LatLng, b: LatLng): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const dLat = r(b.lat - a.lat);
  const dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}
