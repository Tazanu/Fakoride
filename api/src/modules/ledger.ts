/**
 * The ledger.
 *
 * Fako Ride does not take a cut of fares, so most entries here are a record of
 * money we never touched: the rider hands cash to the driver and the driver keeps
 * all of it. The only thing we actually charge is a flat access fee, once per
 * service day a driver actually worked.
 *
 * Sign convention: positive is money to the driver, negative is money from him.
 */

import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { env } from "../env";
import { logger } from "../lib/logger";
import {
  overdueFeeCutoff,
  serviceDate,
  serviceDateKey,
  startOfServiceDay,
  startOfServiceWeek,
  WAT_OFFSET_MINUTES,
} from "../lib/time";
import { compareWithCommission, foldEarningsDays, type CommissionComparison, type EarningsDay } from "./earnings-math";
import { weekBonus } from "./bonuses";
import type { BonusProgress } from "./bonus-math";

export { foldEarningsDays } from "./earnings-math";
export type { EarningsDay, FeeRow, LedgerRow } from "./earnings-math";

const MS_PER_DAY = 86_400_000;

/**
 * Record a completed cash fare.
 *
 * Informational: the rider put the notes in the driver's hand and we never
 * touched them. Writing it down is how the earnings screen can show him a week
 * that matches what is in his pocket.
 *
 * Mobile fares are deliberately NOT written here. Money that has only been
 * *asked* for is not money, and a fare whose MoMo prompt is declined must never
 * have appeared in his earnings — so a FARE_MOBILE entry is written by the
 * payment service, and only when the provider confirms it landed.
 */
export async function recordFare(tripId: string): Promise<void> {
  const trip = await prisma.trip.findUnique({ where: { id: tripId } });
  if (!trip?.driverId) return;
  if (trip.paymentMethod !== "CASH") return;

  const existing = await prisma.ledgerEntry.findFirst({ where: { tripId, type: "FARE_CASH" } });
  if (existing) return; // completing twice must not pay twice

  await prisma.ledgerEntry.create({
    data: {
      driverId: trip.driverId,
      tripId,
      type: "FARE_CASH",
      amountXaf: trip.priceXaf,
      note: "Collected directly by the driver",
    },
  });
}

/**
 * Charge the access fee for a driver's working day.
 *
 * Called when a driver first goes online on a given day — never on a schedule.
 * A driver who stayed off the road on a ghost-town Monday is never charged for
 * it, and the unique constraint makes a second call that day a no-op.
 *
 * The day is a Cameroon day, not a UTC one. Going online at half past midnight
 * must not be billed as yesterday, and an evening trip must not land in
 * tomorrow's earnings — see lib/time.
 */
export async function ensureAccessFee(driverId: string, when: Date = new Date()): Promise<void> {
  if (!env.CHARGE_ACCESS_FEES) return;
  const date = serviceDate(when);

  try {
    await prisma.$transaction(async (tx) => {
      await tx.accessFeeCharge.create({
        data: { driverId, serviceDate: date, amountXaf: env.ACCESS_FEE_XAF },
      });
      await tx.ledgerEntry.create({
        data: {
          driverId,
          type: "ACCESS_FEE",
          amountXaf: -env.ACCESS_FEE_XAF,
          note: `Access fee for ${serviceDateKey(when)}`,
        },
      });
    });
    logger.info({ driverId, serviceDate: date }, "access fee raised");
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return; // already charged today
    throw err;
  }
}

export type OverdueFees = {
  /** Total of the fees old enough to stop him. Zero means he may go online. */
  owedXaf: number;
  /** The service days they are for, oldest first, as `YYYY-MM-DD`. */
  days: string[];
};

/**
 * The access fees a driver has left unpaid for too long.
 *
 * The fee is the only thing Fako Ride charges for. It was raised every day and
 * asked for four times, and after the fourth refusal nothing happened at all:
 * a driver who kept his MoMo empty drove for nothing, for as long as he liked.
 * Now a fee that has aged past ACCESS_FEE_BLOCK_AFTER_DAYS stops him going
 * online until it is paid. Fees still inside their grace are not counted —
 * a man whose debit failed this morning must be able to earn the money today.
 */
export async function overdueAccessFees(driverId: string, now: Date = new Date()): Promise<OverdueFees> {
  if (!env.CHARGE_ACCESS_FEES) return { owedXaf: 0, days: [] };
  const cutoff = overdueFeeCutoff(now, env.ACCESS_FEE_BLOCK_AFTER_DAYS);
  if (!cutoff) return { owedXaf: 0, days: [] };

  const charges = await prisma.accessFeeCharge.findMany({
    where: { driverId, paid: false, serviceDate: { lte: cutoff } },
    orderBy: { serviceDate: "asc" },
    select: { serviceDate: true, amountXaf: true },
  });
  return {
    owedXaf: charges.reduce((sum, c) => sum + c.amountXaf, 0),
    days: charges.map((c) => c.serviceDate.toISOString().slice(0, 10)),
  };
}

export type DriverBalance = {
  earnedXaf: number;
  feesXaf: number;
  keptXaf: number;
  tripCount: number;
};

/** Totals over an arbitrary window. */
export async function driverBalance(driverId: string, since: Date): Promise<DriverBalance> {
  const entries = await prisma.ledgerEntry.findMany({
    where: { driverId, createdAt: { gte: since } },
    select: { type: true, amountXaf: true },
  });

  let earnedXaf = 0;
  let feesXaf = 0;
  let tripCount = 0;
  for (const e of entries) {
    if (e.type === "FARE_CASH" || e.type === "FARE_MOBILE") {
      earnedXaf += e.amountXaf;
      tripCount += 1;
    } else if (e.type === "DISCOUNT_TOPUP" || e.type === "BONUS") {
      earnedXaf += e.amountXaf;
    } else if (e.type === "ACCESS_FEE") {
      // Negated, not made absolute: a fee is written negative, and a waived
      // one is written back positive and has to cancel it rather than double it.
      feesXaf += -e.amountXaf;
    }
    // A PAYOUT is money reaching him, not money taken from him: it moves what
    // we are holding into his own MoMo and must never read as a fee. An
    // ADJUSTMENT is a correction ops made and is not his earnings either.
  }

  return { earnedXaf, feesXaf, keptXaf: earnedXaf - feesXaf, tripCount };
}

// --- the week, one bar per day --------------------------------------------

export type WeekEarnings = {
  from: string;
  to: string;
  days: EarningsDay[];
  earnedXaf: number;
  feesXaf: number;
  keptXaf: number;
  tripCount: number;
  daysWorked: number;
  feesPaidCount: number;
  /** The same fares under a 20% commission, against the day fees paid here. */
  commission: CommissionComparison;
  /** How far along this week's ride bonuses he is. Null when bonuses are off. */
  bonus: BonusProgress | null;
};

/** The earnings screen: Monday to Sunday, in Cameroon time. */
export async function weeklyEarnings(driverId: string, at: Date = new Date()): Promise<WeekEarnings> {
  const weekStart = startOfServiceWeek(at);
  const from = new Date(weekStart.getTime() - WAT_OFFSET_MINUTES * 60_000); // WAT midnight, as real UTC
  const to = new Date(from.getTime() + 7 * MS_PER_DAY);

  const [ledger, fees] = await Promise.all([
    prisma.ledgerEntry.findMany({
      where: { driverId, createdAt: { gte: from, lt: to } },
      select: { type: true, amountXaf: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.accessFeeCharge.findMany({
      where: {
        driverId,
        serviceDate: { gte: weekStart, lt: new Date(weekStart.getTime() + 7 * MS_PER_DAY) },
      },
      select: { serviceDate: true, amountXaf: true, paid: true },
    }),
  ]);

  const days = foldEarningsDays({ from, to: new Date(to.getTime() - 1), ledger, fees });
  const earnedXaf = days.reduce((sum, d) => sum + d.earnedXaf, 0);
  const feesXaf = days.reduce((sum, d) => sum + d.feeXaf, 0);

  return {
    from: days[0]?.date ?? serviceDateKey(from),
    to: days[days.length - 1]?.date ?? serviceDateKey(to),
    days,
    earnedXaf,
    feesXaf,
    keptXaf: earnedXaf - feesXaf,
    tripCount: days.reduce((sum, d) => sum + d.tripCount, 0),
    daysWorked: days.filter((d) => d.worked).length,
    feesPaidCount: fees.filter((f) => f.paid).length,
    commission: compareWithCommission(earnedXaf, feesXaf),
    bonus: await weekBonus(driverId, at),
  };
}

export type TodaySummary = {
  date: string;
  tripCount: number;
  earnedXaf: number;
  /** Always zero, and said out loud. It is the whole pitch to a driver. */
  commissionXaf: 0;
  accessFee: { amountXaf: number; paid: boolean } | null;
  keptXaf: number;
};

/** The three numbers across the top of the driver's home screen. */
export async function todaySummary(driverId: string, at: Date = new Date()): Promise<TodaySummary> {
  const dayStart = startOfServiceDay(at);

  const [fares, fee] = await Promise.all([
    prisma.ledgerEntry.findMany({
      where: {
        driverId,
        createdAt: { gte: dayStart },
        type: { in: ["FARE_CASH", "FARE_MOBILE", "DISCOUNT_TOPUP", "BONUS"] },
      },
      select: { amountXaf: true, type: true },
    }),
    // Fees switched off: today costs him nothing, whatever was raised before.
    env.CHARGE_ACCESS_FEES
      ? prisma.accessFeeCharge.findUnique({
          where: { driverId_serviceDate: { driverId, serviceDate: serviceDate(at) } },
          select: { amountXaf: true, paid: true },
        })
      : Promise.resolve(null),
  ]);

  const earnedXaf = fares.reduce((sum, f) => sum + f.amountXaf, 0);

  return {
    date: serviceDateKey(at),
    tripCount: fares.filter((f) => f.type === "FARE_CASH" || f.type === "FARE_MOBILE").length,
    earnedXaf,
    commissionXaf: 0,
    accessFee: fee ? { amountXaf: fee.amountXaf, paid: fee.paid } : null,
    keptXaf: earnedXaf - (fee?.amountXaf ?? 0),
  };
}
