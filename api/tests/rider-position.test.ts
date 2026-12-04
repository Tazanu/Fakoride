/**
 * What counts as a position from her phone. A phone with location half-off
 * sends nonsense, and nonsense must not move a pin on her driver's map.
 */

import { describe, expect, it } from "vitest";
import { SHARE_WHILE, cleanPosition } from "../src/modules/rider-position";

describe("cleanPosition", () => {
  it("takes a real position in Buea", () => {
    expect(cleanPosition({ lat: 4.1531, lng: 9.2764 })).toEqual({ lat: 4.1531, lng: 9.2764, accuracy: null });
  });

  it("keeps the accuracy her phone reports, in whole metres", () => {
    expect(cleanPosition({ lat: 4.15, lng: 9.27, accuracy: 12.6 })?.accuracy).toBe(13);
  });

  it("drops an accuracy that is not a sensible number, but keeps the position", () => {
    expect(cleanPosition({ lat: 4.15, lng: 9.27, accuracy: -3 })).toEqual({ lat: 4.15, lng: 9.27, accuracy: null });
    expect(cleanPosition({ lat: 4.15, lng: 9.27, accuracy: "12" })?.accuracy).toBeNull();
  });

  it("refuses 0,0 — what a phone with no fix sometimes says", () => {
    expect(cleanPosition({ lat: 0, lng: 0 })).toBeNull();
  });

  it("refuses anything that is not two numbers on the globe", () => {
    expect(cleanPosition(null)).toBeNull();
    expect(cleanPosition("4.15,9.27")).toBeNull();
    expect(cleanPosition({ lat: "4.15", lng: 9.27 })).toBeNull();
    expect(cleanPosition({ lat: Number.NaN, lng: 9.27 })).toBeNull();
    expect(cleanPosition({ lat: 91, lng: 9.27 })).toBeNull();
    expect(cleanPosition({ lat: 4.15, lng: 181 })).toBeNull();
  });
});

describe("when her position is shared", () => {
  it("only while he is on his way or waiting at the kerb", () => {
    expect(SHARE_WHILE).toEqual(["ACCEPTED", "ARRIVED"]);
  });
});
