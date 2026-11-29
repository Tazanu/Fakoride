/**
 * Day fees against a 20% commission: the number on the driver's earnings
 * screen that makes the case for Fako Ride. It has to be right, and it has to
 * be honest in the weeks it does not flatter us.
 */

import { describe, expect, it } from "vitest";
import { compareWithCommission, COMPARED_COMMISSION_PERCENT } from "../src/modules/earnings-math";

describe("day fees against a commission", () => {
  it("compares with the 20% the big apps take", () => {
    expect(COMPARED_COMMISSION_PERCENT).toBe(20);
  });

  it("a good week: five days, 30 000 earned, 2 500 in fees — 3 500 more kept", () => {
    expect(compareWithCommission(30_000, 2_500)).toEqual({
      ratePercent: 20,
      commissionXaf: 6_000,
      feesXaf: 2_500,
      savedXaf: 3_500,
    });
  });

  it("a slow week is shown as it is: a commission would have cost less", () => {
    const c = compareWithCommission(1_500, 500);
    expect(c.commissionXaf).toBe(300);
    expect(c.savedXaf).toBe(-200);
  });

  it("no fees (testing, or a free week) keeps the whole commission", () => {
    expect(compareWithCommission(4_250, 0).savedXaf).toBe(850);
  });

  it("rounds to the franc — there are no centimes in XAF", () => {
    expect(Number.isInteger(compareWithCommission(1_234, 0).commissionXaf)).toBe(true);
  });
});
