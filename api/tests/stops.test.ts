/**
 * Pricing a ride with stops on the way: each leg from the table, a small fee
 * per stop, and never less than going straight there.
 */

import { describe, expect, it } from "vitest";
import { fareWithStops, MAX_STOPS, MIN_FARE_XAF } from "../src/modules/fare-math";

describe("a ride with stops", () => {
  it("allows two stops", () => {
    expect(MAX_STOPS).toBe(2);
  });

  it("adds the legs and a fee per stop", () => {
    // Molyko → Malingo (200), Malingo → Mile 17 (300), one stop at 100.
    expect(fareWithStops({ directXaf: 300, legsXaf: [200, 300], stopFeeXaf: 100 })).toBe(600);
  });

  it("a leg inside one zone costs only the stop fee", () => {
    // A stop at a shop in Molyko on the way to Mile 17.
    expect(fareWithStops({ directXaf: 300, legsXaf: [null, 300], stopFeeXaf: 100 })).toBe(400);
  });

  it("never comes to less than going straight there", () => {
    expect(fareWithStops({ directXaf: 900, legsXaf: [200, 200], stopFeeXaf: 0 })).toBe(900);
  });

  it("without stops it is the direct fare", () => {
    expect(fareWithStops({ directXaf: 450, legsXaf: [450], stopFeeXaf: 100 })).toBe(450);
  });

  it("is in 50s and never under the floor", () => {
    const f = fareWithStops({ directXaf: 0, legsXaf: [null, null], stopFeeXaf: 30 });
    expect(f % 50).toBe(0);
    expect(f).toBeGreaterThanOrEqual(MIN_FARE_XAF);
  });
});
