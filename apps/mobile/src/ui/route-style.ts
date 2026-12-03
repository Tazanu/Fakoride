/**
 * How a route is drawn, on the phone map and the browser map alike.
 *
 * The map's route colour on a white casing, so the line reads over a white
 * road as well as over the ground between roads.
 */

import { mapPalette } from "@/theme";

/** A route as both map libraries want it: one GeoJSON line of [lng, lat] pairs. */
export function routeFeature(line: [number, number][]): GeoJSON.Feature<GeoJSON.LineString> {
  return { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: line } };
}

export const ROUTE_LAYOUT = { "line-cap": "round", "line-join": "round" } as const;
export const ROUTE_CASING_PAINT = { "line-color": "#FFFFFF", "line-width": 8 } as const;
export const ROUTE_LINE_PAINT = { "line-color": mapPalette.route, "line-width": 4.5 } as const;
