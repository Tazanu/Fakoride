/**
 * The gazetteer's own sanity: the mistakes that are easy to make adding a
 * zone by hand, and quiet once made — a code used twice, a point typed with
 * its latitude and longitude swapped, a landmark filed under the wrong zone.
 */

import { describe, expect, it } from "vitest";
import { ZONES } from "../src/data/fako";
import { haversineKm } from "../src/modules/fare-math";

/** The box OSRM routes over and the app's map covers (osrm/Dockerfile). */
const FAKO = { west: 8.9, south: 3.9, east: 9.55, north: 4.4 };

describe("the Fako gazetteer", () => {
  it("uses each zone code once", () => {
    const codes = ZONES.map((z) => z.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("puts every zone and landmark inside Fako, where the map and the router reach", () => {
    for (const z of ZONES) {
      for (const p of [z, ...z.landmarks]) {
        expect(p.lng, `${z.code} ${"name" in p ? p.name : ""}`).toBeGreaterThan(FAKO.west);
        expect(p.lng).toBeLessThan(FAKO.east);
        expect(p.lat).toBeGreaterThan(FAKO.south);
        expect(p.lat).toBeLessThan(FAKO.north);
      }
    }
  });

  it("files each landmark under a zone it is actually near", () => {
    for (const z of ZONES) {
      for (const l of z.landmarks) {
        expect(haversineKm(z, l), `${l.name} in ${z.code}`).toBeLessThan(2);
      }
    }
  });

  it("has Limbe and Tiko, with the codes MOTO_ZONES names", () => {
    const codes = new Set(ZONES.map((z) => z.code));
    expect(codes.has("LIMBE_DOWN_BEACH")).toBe(true);
    expect(codes.has("TIKO_TOWN")).toBe(true);
    expect(ZONES.filter((z) => z.town === "Limbe").length).toBeGreaterThanOrEqual(4);
  });

  it("finds a Limbe zone nearest to a point in Limbe", () => {
    const mile1 = { lat: 4.022, lng: 9.207 };
    const nearest = [...ZONES].sort((a, b) => haversineKm(a, mile1) - haversineKm(b, mile1))[0];
    expect(nearest.town).toBe("Limbe");
  });
});
