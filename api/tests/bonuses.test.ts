/**
 * Weekly ride bonuses: reading the tiers as typed, and where a driver stands.
 */

import { describe, expect, it } from "vitest";
import { bonusProgress, parseTiers, tiersDue } from "../src/modules/bonus-math";

describe("the tiers, as typed into Render", () => {
  it("reads rides:xaf pairs, fewest rides first", () => {
    expect(parseTiers("70:4000, 40:2000")).toEqual([
      { rides: 40, xaf: 2000 },
      { rides: 70, xaf: 4000 },
    ]);
  });

  it("is nothing when empty — bonuses off", () => {
    expect(parseTiers("")).toEqual([]);
  });

  it("skips what it cannot read rather than failing", () => {
    expect(parseTiers("40:2000,abc,70:,0:500,90:0, 100 : 6000")).toEqual([
      { rides: 40, xaf: 2000 },
      { rides: 100, xaf: 6000 },
    ]);
  });
});

describe("where he stands", () => {
  const tiers = parseTiers("40:2000,70:4000");

  it("names the next tier and how far off it is", () => {
    const p = bonusProgress(tiers, 12, new Set());
    expect(p.next).toEqual({ rides: 40, xaf: 2000, ridesToGo: 28 });
    expect(p.earnedXaf).toBe(0);
  });

  it("counts a tier reached as earned", () => {
    const p = bonusProgress(tiers, 45, new Set([40]));
    expect(p.tiers.map((t) => t.earned)).toEqual([true, false]);
    expect(p.next?.ridesToGo).toBe(25);
    expect(p.earnedXaf).toBe(2000);
  });

  it("has nothing next once every tier is reached", () => {
    expect(bonusProgress(tiers, 80, new Set([40, 70])).next).toBeNull();
  });
});

describe("what is due", () => {
  const tiers = parseTiers("40:2000,70:4000");

  it("is the tier just reached", () => {
    expect(tiersDue(tiers, 40, new Set())).toEqual([{ rides: 40, xaf: 2000 }]);
  });

  it("is never a tier already paid", () => {
    expect(tiersDue(tiers, 41, new Set([40]))).toEqual([]);
  });

  it("pays both when one ride somehow crosses two", () => {
    expect(tiersDue(tiers, 70, new Set())).toHaveLength(2);
  });
});
