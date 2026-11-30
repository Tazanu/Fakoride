/**
 * Money off a ride: how much, and the invite codes people read to each other.
 */

import { describe, expect, it } from "vitest";
import { cappedDiscount, newInviteCode, normaliseCode } from "../src/modules/promo-math";
import { MIN_TRANSFER_XAF } from "../src/modules/payments/provider";

describe("how much comes off", () => {
  it("takes the whole discount off an ordinary fare", () => {
    expect(cappedDiscount(285, 150)).toBe(150);
  });

  it("always leaves something for the phone to pay", () => {
    // A 200 ride with 150 off would be a 50 franc payment the provider refuses.
    expect(cappedDiscount(200, 150)).toBe(200 - MIN_TRANSFER_XAF);
    expect(200 - cappedDiscount(200, 150)).toBeGreaterThanOrEqual(MIN_TRANSFER_XAF);
  });

  it("is nothing when the promotion is off", () => {
    expect(cappedDiscount(500, 0)).toBe(0);
  });

  it("is never negative, even on a price at the floor", () => {
    expect(cappedDiscount(80, 150)).toBe(0);
  });
});

describe("invite codes", () => {
  it("are six letters with nothing to misread", () => {
    for (let i = 0; i < 200; i += 1) {
      const code = newInviteCode();
      expect(code).toMatch(/^[A-Z2-9]{6}$/);
      expect(code).not.toMatch(/[01OIL]/);
    }
  });

  it("differ from one rider to the next", () => {
    const codes = new Set(Array.from({ length: 500 }, () => newInviteCode()));
    expect(codes.size).toBeGreaterThan(495);
  });

  it("are read the way people type them", () => {
    expect(normaliseCode(" k7m-p2q ")).toBe("K7MP2Q");
    expect(normaliseCode("k7m p2q")).toBe("K7MP2Q");
  });
});
