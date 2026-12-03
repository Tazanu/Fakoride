/**
 * Weekly ride bonuses for drivers.
 *
 * The big apps keep drivers with streak bonuses paid out of the commission
 * they take. Fako takes no commission, so a bonus here is Fako's own money,
 * and it is off until somebody decides to spend it: WEEKLY_BONUS_TIERS, e.g.
 * "40:2000,70:4000" — 2 000 FCFA at 40 rides in a week, 4 000 more at 70.
 *
 * The week is the earnings screen's: Monday to Sunday, Cameroon time. A tier
 * is paid the moment the ride that reaches it completes, as a BONUS ledger
 * entry — earnings, held with his mobile fares for payout — and once only:
 * DriverBonus is unique per driver, week and tier.
 *
 * What counts: completed rides. Not a ride he booked for himself from his own
 * account, which is the obvious way to farm a bonus.
 */

import { Prisma } from "@prisma/client";
import { env } from "../env";
import { prisma } from "../lib/prisma";
import { logger } from "../lib/logger";
import { francs, notify } from "../lib/push";
import { startOfServiceWeek, WAT_OFFSET_MINUTES } from "../lib/time";
import { bonusProgress, parseTiers, tiersDue, type BonusProgress, type BonusTier } from "./bonus-math";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** The tiers as configured, or none: bonuses off. */
export function weeklyTiers(): BonusTier[] {
  return parseTiers(env.WEEKLY_BONUS_TIERS);
}

/** The service week holding `at`: its Monday as a date, and its bounds in real UTC. */
function week(at: Date) {
  const monday = startOfServiceWeek(at);
  const from = new Date(monday.getTime() - WAT_OFFSET_MINUTES * 60_000);
  return { monday, from, to: new Date(from.getTime() + WEEK_MS) };
}

async function ridesInWeek(driverId: string, from: Date, to: Date): Promise<number> {
  const driver = await prisma.driver.findUnique({ where: { id: driverId }, select: { userId: true } });
  if (!driver) return 0;
  return prisma.trip.count({
    where: {
      driverId,
      status: "COMPLETED",
      completedAt: { gte: from, lt: to },
      riderId: { not: driver.userId },
    },
  });
}

async function paidTiers(driverId: string, monday: Date): Promise<Set<number>> {
  const rows = await prisma.driverBonus.findMany({ where: { driverId, weekStart: monday }, select: { rides: true } });
  return new Set(rows.map((r) => r.rides));
}

/** Where he stands this week, for the earnings screen. Null when bonuses are off. */
export async function weekBonus(driverId: string, at: Date = new Date()): Promise<BonusProgress | null> {
  const tiers = weeklyTiers();
  if (tiers.length === 0) return null;
  const { monday, from, to } = week(at);
  const [rides, paid] = await Promise.all([ridesInWeek(driverId, from, to), paidTiers(driverId, monday)]);
  return bonusProgress(tiers, rides, paid);
}

/**
 * Pay whatever tiers his rides this week have reached and not been paid.
 * Called when a ride completes. Safe to call twice: the second finds them paid.
 */
export async function awardWeeklyBonuses(driverId: string, at: Date = new Date()): Promise<BonusTier[]> {
  const tiers = weeklyTiers();
  if (tiers.length === 0) return [];
  const { monday, from, to } = week(at);
  const [rides, paid] = await Promise.all([ridesInWeek(driverId, from, to), paidTiers(driverId, monday)]);

  const awarded: BonusTier[] = [];
  for (const tier of tiersDue(tiers, rides, paid)) {
    try {
      await prisma.$transaction(async (tx) => {
        const entry = await tx.ledgerEntry.create({
          data: {
            driverId,
            type: "BONUS",
            amountXaf: tier.xaf,
            note: `Weekly bonus: ${tier.rides} rides`,
          },
        });
        await tx.driverBonus.create({
          data: { driverId, weekStart: monday, rides: tier.rides, amountXaf: tier.xaf, ledgerEntryId: entry.id },
        });
      });
      awarded.push(tier);
    } catch (err) {
      // Another completion paid it a moment ago; the transaction took the
      // ledger entry back with it.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
    }
  }

  if (awarded.length > 0) {
    const driver = await prisma.driver.findUnique({ where: { id: driverId }, select: { userId: true } });
    const total = awarded.reduce((sum, t) => sum + t.xaf, 0);
    const reached = Math.max(...awarded.map((t) => t.rides));
    if (driver) notify(driver.userId, "bonus_earned", { price: francs(total), rides: reached });
    logger.info({ driverId, tiers: awarded, rides }, "weekly bonus paid");
  }
  return awarded;
}
