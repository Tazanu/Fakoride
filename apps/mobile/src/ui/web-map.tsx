/**
 * The browser map, on phones: nothing.
 *
 * The real implementation is `web-map.web.tsx`, which Metro picks for the web
 * bundle. This file exists so the phone bundle never pulls in maplibre-gl,
 * which needs a DOM it does not have.
 */

import type { ReactNode } from "react";
import type { LatLng } from "./map-frame";

export type WebMapProps = {
  height: number;
  here?: LatLng | null;
  driver?: LatLng | null;
  destination?: LatLng | null;
  /** The rider he is going to fetch, live: on the driver's map only. */
  rider?: LatLng | null;
  /** The road to draw, as [lng, lat] pairs. */
  route?: [number, number][] | null;
  label: string;
  /** How far the sheet below covers the map's bottom edge, in px. */
  bottomInset: number;
  children?: ReactNode;
};

export function WebMap(_props: WebMapProps): null {
  return null;
}
