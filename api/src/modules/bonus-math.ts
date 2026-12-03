/**
 * Weekly ride bonuses, as arithmetic: what the tiers are and how far a driver
 * is along them. Apart from the database so it can be tested on its own; see
 * bonuses.ts for when they are paid.
 */

export type BonusTier = { rides: number; xaf: number };

/**
 * "40:2000,70:4000" → [{40, 2000}, {70, 4000}], fewest rides first.
 *
 * Written the way a person types it into Render. Anything unreadable is left
 * out rather than taking the API down: a typo in a bonus must not stop rides.
 */
export function parseTiers(raw: string): BonusTier[] {
  const tiers = new Map<number, number>();
  for (const part of raw.split(",")) {
    const m = part.trim().match(/^(\d+)\s*:\s*(\d+)$/);
    if (!m) continue;
    const rides = Number(m[1]);
    const xaf = Number(m[2]);
    if (rides > 0 && xaf > 0) tiers.set(rides, xaf);
  }
  return [...tiers.entries()].map(([rides, xaf]) => ({ rides, xaf })).sort((a, b) => a.rides - b.rides);
}

export type BonusProgress = {
  /** Rides that count towards this week's bonuses so far. */
  rides: number;
  tiers: (BonusTier & { earned: boolean })[];
  /** The next one to reach, and how many rides short of it. Null when all are reached. */
  next: (BonusTier & { ridesToGo: number }) | null;
  earnedXaf: number;
};

/** Where a driver stands this week. `paid` is the tiers already paid out, by ride count. */
export function bonusProgress(tiers: BonusTier[], rides: number, paid: Set<number>): BonusProgress {
  const marked = tiers.map((t) => ({ ...t, earned: paid.has(t.rides) || rides >= t.rides }));
  const nextTier = marked.find((t) => !t.earned) ?? null;
  return {
    rides,
    tiers: marked,
    next: nextTier ? { rides: nextTier.rides, xaf: nextTier.xaf, ridesToGo: nextTier.rides - rides } : null,
    earnedXaf: marked.filter((t) => t.earned).reduce((sum, t) => sum + t.xaf, 0),
  };
}

/** The tiers this many rides has reached that have not been paid yet. */
export function tiersDue(tiers: BonusTier[], rides: number, paid: Set<number>): BonusTier[] {
  return tiers.filter((t) => rides >= t.rides && !paid.has(t.rides));
}
