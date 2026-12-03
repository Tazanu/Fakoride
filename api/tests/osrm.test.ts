/**
 * Road routing: what we ask OSRM, what we make of its answer, and that a sick
 * OSRM can never stop a ride.
 *
 * Against a stand-in speaking OSRM's documented HTTP contract
 * (/route/v1 and /table/v1), so the request shape is asserted, not assumed.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { estimateRoute, osrmMinutesTo, osrmRoute, OSRM_TIMEOUT_MS } from "../src/modules/osrm";
import { standIn, type StandIn } from "./helpers/standin";

const MOLYKO = { lat: 4.1559, lng: 9.2893 };
const MILE17 = { lat: 4.1505, lng: 9.2958 };

describe("the estimate, when there is no OSRM", () => {
  it("is the straight line times the road factor, at town speed, never under a minute", () => {
    const r = estimateRoute([MOLYKO, MILE17]);
    expect(r.source).toBe("estimate");
    expect(r.km).toBeGreaterThan(0.9);
    expect(r.km).toBeLessThan(1.2);
    expect(r.minutes).toBeGreaterThanOrEqual(1);
    expect(r.line).toEqual([
      [MOLYKO.lng, MOLYKO.lat],
      [MILE17.lng, MILE17.lat],
    ]);
  });

  it("standing still is still a minute, not zero", () => {
    expect(estimateRoute([MOLYKO, MOLYKO]).minutes).toBe(1);
  });
});

describe("a route from OSRM", () => {
  let osrm: StandIn;
  beforeAll(async () => {
    osrm = await standIn(() => ({
      json: {
        code: "Ok",
        routes: [
          {
            distance: 2340,
            duration: 300,
            geometry: { coordinates: [[9.2893, 4.1559], [9.291, 4.153], [9.2958, 4.1505]] },
          },
        ],
      },
    }));
  });
  afterAll(() => osrm.close());

  it("asks for a driving route, longitude first, with the line as GeoJSON", async () => {
    await osrmRoute(osrm.url, [MOLYKO, MILE17]);
    const call = osrm.calls.at(-1)!;
    expect(call.path).toBe(
      "/route/v1/driving/9.2893,4.1559;9.2958,4.1505?overview=simplified&geometries=geojson",
    );
  });

  it("returns road km, minutes scaled for traffic, and the road's own line", async () => {
    const r = await osrmRoute(osrm.url, [MOLYKO, MILE17], 1.3);
    expect(r).toEqual({
      km: 2.34,
      minutes: 7, // 5 min of empty road × 1.3, rounded
      line: [[9.2893, 4.1559], [9.291, 4.153], [9.2958, 4.1505]],
      source: "osrm",
    });
  });

  it("says nothing — null, not an error — when OSRM finds no route", async () => {
    osrm.answer(() => ({ json: { code: "NoRoute", routes: [] } }));
    expect(await osrmRoute(osrm.url, [MOLYKO, MILE17])).toBeNull();
  });

  it("and when OSRM fails outright", async () => {
    osrm.answer(() => ({ status: 500, text: "boom" }));
    expect(await osrmRoute(osrm.url, [MOLYKO, MILE17])).toBeNull();
  });

  it("and when OSRM is too slow — a booking never waits on it", async () => {
    osrm.answer(() => ({ delayMs: OSRM_TIMEOUT_MS + 500, json: { code: "Ok", routes: [] } }));
    const started = Date.now();
    expect(await osrmRoute(osrm.url, [MOLYKO, MILE17])).toBeNull();
    expect(Date.now() - started).toBeLessThan(OSRM_TIMEOUT_MS + 400);
  });

  it("and when nothing is listening at all", async () => {
    expect(await osrmRoute("http://127.0.0.1:9", [MOLYKO, MILE17])).toBeNull();
  });
});

describe("minutes by road for dispatch", () => {
  let osrm: StandIn;
  beforeAll(async () => {
    osrm = await standIn(() => ({ json: { code: "Ok", durations: [[600], [null], [120]] } }));
  });
  afterAll(() => osrm.close());

  it("asks one table: every driver as a source, the pickup as the one destination", async () => {
    const a = { lat: 4.16, lng: 9.28 };
    const b = { lat: 4.17, lng: 9.27 };
    const c = { lat: 4.15, lng: 9.29 };
    const minutes = await osrmMinutesTo(osrm.url, [a, b, c], MOLYKO, 1);
    expect(osrm.calls.at(-1)!.path).toBe(
      "/table/v1/driving/9.28,4.16;9.27,4.17;9.29,4.15;9.2893,4.1559?sources=0;1;2&destinations=3&annotations=duration",
    );
    // A driver OSRM cannot reach is null, not zero and not dropped.
    expect(minutes).toEqual([10, null, 2]);
  });

  it("is all nulls when OSRM cannot be asked, so dispatch keeps its own order", async () => {
    expect(await osrmMinutesTo("http://127.0.0.1:9", [MOLYKO, MILE17], MOLYKO)).toEqual([null, null]);
  });

  it("asks nothing for nobody", async () => {
    const before = osrm.calls.length;
    expect(await osrmMinutesTo(osrm.url, [], MOLYKO)).toEqual([]);
    expect(osrm.calls.length).toBe(before);
  });
});

describe("through stops on the way", () => {
  it("the estimate goes through each stop in order, and adds the legs", () => {
    const via = { lat: 4.153, lng: 9.291 };
    const r = estimateRoute([MOLYKO, via, MILE17]);
    expect(r.line).toEqual([
      [MOLYKO.lng, MOLYKO.lat],
      [via.lng, via.lat],
      [MILE17.lng, MILE17.lat],
    ]);
    expect(r.km).toBeGreaterThanOrEqual(estimateRoute([MOLYKO, MILE17]).km);
  });

  it("OSRM is asked for every point in order", async () => {
    const osrm = await standIn(() => ({
      json: { code: "Ok", routes: [{ distance: 3000, duration: 400, geometry: { coordinates: [[1, 2], [3, 4]] } }] },
    }));
    const via = { lat: 4.153, lng: 9.291 };
    await osrmRoute(osrm.url, [MOLYKO, via, MILE17]);
    expect(osrm.calls.at(-1)!.path).toBe(
      "/route/v1/driving/9.2893,4.1559;9.291,4.153;9.2958,4.1505?overview=simplified&geometries=geojson",
    );
    await osrm.close();
  });
});
