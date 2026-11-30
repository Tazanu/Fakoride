/**
 * Money off a ride: the first-ride discount and invite-a-friend credits.
 *
 * The rule that shapes all of it: **the driver never pays for a promotion.**
 * Whatever comes off the rider's price, Fako pays the driver itself, as a
 * DISCOUNT_TOPUP ledger entry written when the ride completes. His fare is the
 * zone price, as it would have been.
 *
 * Both apply only to rides paid by MoMo or Orange Money. Cash goes from her
 * hand to his and we never see it; a cash discount would be Fako sending money
 * to drivers for rides it cannot confirm were paid at all, and two friends
 * with a few SIM cards could farm it.
 *
 *   First ride   FIRST_RIDE_DISCOUNT_XAF off her first ride, if she has never
 *                finished one. A cancelled first ride does not use it up.
 *   Invites      She shares a six-letter code. A new rider enters it before
 *                her own first ride. When that friend finishes a phone-paid
 *                ride, she gets INVITE_REWARD_XAF off her next phone-paid ride.
 *                Once per friend, whatever happens after.
 *
 * Both are 0 (off) unless somebody decides to spend the money.
 */

import { Prisma } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { env } from "../env";
import { prisma } from "../lib/prisma";
import { ApiError, asyncHandler } from "../lib/http";
import { logger } from "../lib/logger";
import { francs, notify } from "../lib/push";
import { requireAuth } from "../middleware/auth";
import { cappedDiscount, newInviteCode, normaliseCode } from "./promo-math";

export type DiscountReason = "FIRST_RIDE" | "INVITE_CREDIT";

export type Discount = {
  discountXaf: number;
  reason: DiscountReason | null;
  creditId: string | null;
};

export const NO_DISCOUNT: Discount = { discountXaf: 0, reason: null, creditId: null };

/** The discount this rider would get on a phone-paid ride costing `payXaf`. */
export async function riderDiscount(riderId: string, payXaf: number): Promise<Discount> {
  if (env.FIRST_RIDE_DISCOUNT_XAF > 0) {
    const finished = await prisma.trip.count({ where: { riderId, status: "COMPLETED" } });
    if (finished === 0) {
      const xaf = cappedDiscount(payXaf, env.FIRST_RIDE_DISCOUNT_XAF);
      if (xaf > 0) return { discountXaf: xaf, reason: "FIRST_RIDE", creditId: null };
    }
  }
  // Oldest first. One live ride per rider, so a credit is never on two rides.
  const credit = await prisma.rideCredit.findFirst({
    where: { userId: riderId, usedTripId: null },
    orderBy: { createdAt: "asc" },
  });
  if (credit) {
    const xaf = cappedDiscount(payXaf, credit.amountXaf);
    if (xaf > 0) return { discountXaf: xaf, reason: "INVITE_CREDIT", creditId: credit.id };
  }
  return NO_DISCOUNT;
}

/**
 * Called once a ride has completed: spend the credit it used, and reward
 * whoever invited this rider. Each step is guarded so running it twice
 * changes nothing. The driver's top-up is not here: it waits for the fare to
 * land (see payDiscountTopup).
 */
export async function settlePromotions(tripId: string): Promise<void> {
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    select: {
      id: true,
      status: true,
      riderId: true,
      paymentMethod: true,
      creditId: true,
      rider: { select: { invitedById: true } },
    },
  });
  if (!trip || trip.status !== "COMPLETED") return;

  if (trip.creditId) {
    await prisma.rideCredit.updateMany({
      where: { id: trip.creditId, usedTripId: null },
      data: { usedTripId: tripId, usedAt: new Date() },
    });
  }

  const inviterId = trip.rider.invitedById;
  if (inviterId && trip.paymentMethod !== "CASH" && env.INVITE_REWARD_XAF > 0) {
    try {
      await prisma.rideCredit.create({
        data: { userId: inviterId, amountXaf: env.INVITE_REWARD_XAF, inviteeId: trip.riderId },
      });
      notify(inviterId, "invite_reward", { price: francs(env.INVITE_REWARD_XAF) });
      logger.info({ inviterId, inviteeId: trip.riderId, tripId }, "invite rewarded");
    } catch (err) {
      // Already rewarded for this friend: the unique inviteeId said no.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
    }
  }
}

/**
 * Pay the driver what was taken off for the rider, in the same transaction
 * that writes his fare: when her phone payment lands, or when he takes cash
 * after it did not. Never before — a ride nobody paid for costs Fako nothing,
 * which is also what keeps a made-up ride from being worth anything.
 */
export async function payDiscountTopup(
  db: Pick<Prisma.TransactionClient, "trip" | "ledgerEntry">,
  tripId: string,
  driverId: string,
): Promise<void> {
  const trip = await db.trip.findUnique({ where: { id: tripId }, select: { discountXaf: true, discountReason: true } });
  if (!trip || trip.discountXaf <= 0) return;
  const paid = await db.ledgerEntry.findFirst({ where: { tripId, type: "DISCOUNT_TOPUP" }, select: { id: true } });
  if (paid) return;
  await db.ledgerEntry.create({
    data: {
      driverId,
      tripId,
      type: "DISCOUNT_TOPUP",
      amountXaf: trip.discountXaf,
      note:
        trip.discountReason === "INVITE_CREDIT"
          ? "Rider's invite credit, paid by Fako"
          : "Rider's first-ride discount, paid by Fako",
    },
  });
}

// --- invite codes -----------------------------------------------------------

async function inviteCodeFor(userId: string): Promise<string> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { inviteCode: true } });
  if (user?.inviteCode) return user.inviteCode;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const updated = await prisma.user.update({ where: { id: userId }, data: { inviteCode: newInviteCode() } });
      return updated.inviteCode!;
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
    }
  }
  throw new ApiError(503, "no_code", "Could not make an invite code. Try again.");
}

/** Mounted at /me/invite. */
export function invitesRouter(): Router {
  const router = Router();

  /** Her code, what it is worth, and how it has gone so far. */
  router.get(
    "/",
    requireAuth(),
    asyncHandler(async (req, res) => {
      const userId = req.user!.sub;
      const enabled = env.INVITE_REWARD_XAF > 0;
      const [me, finished, invited, credits] = await Promise.all([
        prisma.user.findUnique({ where: { id: userId }, select: { invitedById: true } }),
        prisma.trip.count({ where: { riderId: userId, status: "COMPLETED" } }),
        prisma.user.count({ where: { invitedById: userId } }),
        prisma.rideCredit.findMany({ where: { userId }, select: { amountXaf: true, usedTripId: true } }),
      ]);
      res.json({
        enabled,
        code: enabled ? await inviteCodeFor(userId) : null,
        rewardXaf: env.INVITE_REWARD_XAF,
        firstRideXaf: env.FIRST_RIDE_DISCOUNT_XAF,
        invitedCount: invited,
        rewardedCount: credits.length,
        creditXaf: credits.filter((c) => !c.usedTripId).reduce((sum, c) => sum + c.amountXaf, 0),
        // A code is entered before a first ride, and only once.
        canRedeem: enabled && finished === 0 && !me?.invitedById,
        wasInvited: !!me?.invitedById,
      });
    }),
  );

  /** A new rider entering the code a friend gave her. */
  router.post(
    "/redeem",
    requireAuth(),
    asyncHandler(async (req, res) => {
      if (env.INVITE_REWARD_XAF <= 0) throw new ApiError(404, "invites_off", "Invites are not running just now.");
      const { code: raw } = z.object({ code: z.string().min(1).max(20) }).parse(req.body);
      const code = normaliseCode(raw);
      const userId = req.user!.sub;

      const inviter = await prisma.user.findUnique({ where: { inviteCode: code }, select: { id: true, name: true, deletedAt: true } });
      if (!inviter || inviter.deletedAt) throw new ApiError(404, "invite_not_found", "That code is not one we know.");
      if (inviter.id === userId) throw new ApiError(400, "own_code", "That is your own code. Give it to a friend.");

      const finished = await prisma.trip.count({ where: { riderId: userId, status: "COMPLETED" } });
      if (finished > 0) throw new ApiError(409, "not_new", "Invite codes are for riders who have not taken a ride yet.");

      // Only if nobody invited her yet: the check and the write are one step.
      const set = await prisma.user.updateMany({
        where: { id: userId, invitedById: null },
        data: { invitedById: inviter.id, invitedAt: new Date() },
      });
      if (set.count === 0) throw new ApiError(409, "already_invited", "You have already entered a friend's code.");

      res.json({ ok: true, inviterName: inviter.name?.split(" ")[0] ?? null, firstRideXaf: env.FIRST_RIDE_DISCOUNT_XAF });
    }),
  );

  return router;
}
