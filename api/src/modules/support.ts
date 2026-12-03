/**
 * Talking to the desk: a chat with support, from inside the app.
 *
 * Until now there were two ways to reach a person. A complaint, which is a
 * form with a category and a promise to answer within a day — right for "the
 * driver overcharged me", wrong for "I left my bag in the taxi, can you call
 * him?". And the phone number, which costs credit and only works while
 * somebody is sitting by it.
 *
 * This is the third: one conversation per person, kept, that either side can
 * add to. She writes; the console shows it as waiting; an operator answers;
 * her phone is told at once (socket if the app is open, push if it is not).
 * The desk never starts a conversation — that is what SMS and push are for —
 * so a thread exists only once she has written.
 *
 * Riders and drivers alike. A driver's "the app says I owe a fee I paid" is
 * as much the desk's business as a rider's lost phone.
 */

import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { ApiError, asyncHandler, param } from "../lib/http";
import { notify } from "../lib/push";
import { requireAuth } from "../middleware/auth";
import { rateLimit, RULES } from "../middleware/rateLimit";
import { emitToOps, emitToRider } from "../realtime";

/** Enough for "what happened and where", not an essay. */
export const MAX_MESSAGE = 1000;
/** How much of a conversation one screen loads. */
const PAGE = 100;

const messageBody = z.object({
  body: z
    .string()
    .transform((s) => s.trim())
    .pipe(z.string().min(1, "Write something first.").max(MAX_MESSAGE)),
  tripId: z.string().optional(),
});

/** What a push can carry before a phone cuts it off anyway. */
export function preview(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

type Line = { id: string; fromUs: boolean; body: string; tripId: string | null; createdAt: Date };

const lineFields = { id: true, fromUs: true, body: true, tripId: true, createdAt: true } as const;

/** Mounted at /me/support: her side of the conversation. */
export function supportRouter(): Router {
  const router = Router();

  /** The conversation, oldest first, and it counts as read once she has it. */
  router.get(
    "/",
    requireAuth(),
    asyncHandler(async (req, res) => {
      const userId = req.user!.sub;
      const thread = await prisma.supportThread.findUnique({ where: { userId } });
      const messages: Line[] = thread
        ? (
            await prisma.supportMessage.findMany({
              where: { threadId: userId },
              orderBy: { createdAt: "desc" },
              take: PAGE,
              select: lineFields,
            })
          ).reverse()
        : [];
      if (thread) await prisma.supportThread.update({ where: { userId }, data: { userReadAt: new Date() } });
      res.json({ messages, waitingOnUs: thread?.waitingOnUs ?? false });
    }),
  );

  /** How many of our answers she has not opened. For the dot on the Help row. */
  router.get(
    "/unread",
    requireAuth(),
    asyncHandler(async (req, res) => {
      const userId = req.user!.sub;
      const thread = await prisma.supportThread.findUnique({ where: { userId }, select: { userReadAt: true } });
      const unread = thread
        ? await prisma.supportMessage.count({
            where: {
              threadId: userId,
              fromUs: true,
              ...(thread.userReadAt ? { createdAt: { gt: thread.userReadAt } } : {}),
            },
          })
        : 0;
      res.json({ unread });
    }),
  );

  router.post(
    "/",
    requireAuth(),
    rateLimit(RULES.supportMessages),
    asyncHandler(async (req, res) => {
      const userId = req.user!.sub;
      const body = messageBody.parse(req.body);

      // A ride she names must be one she was on, either side of it. Anything
      // else is dropped rather than refused: the message matters more.
      let tripId: string | null = null;
      if (body.tripId) {
        const trip = await prisma.trip.findFirst({
          where: { id: body.tripId, OR: [{ riderId: userId }, { driver: { userId } }] },
          select: { id: true },
        });
        tripId = trip?.id ?? null;
      }

      const now = new Date();
      await prisma.supportThread.upsert({
        where: { userId },
        create: { userId, waitingOnUs: true, lastMessageAt: now, userReadAt: now },
        update: { waitingOnUs: true, lastMessageAt: now, userReadAt: now },
      });
      const message = await prisma.supportMessage.create({
        data: { threadId: userId, fromUs: false, body: body.body, tripId },
        select: lineFields,
      });

      emitToOps("support:message", { userId });
      res.status(201).json(message);
    }),
  );

  return router;
}

/** Mounted at /admin/support: the desk's side. */
export function adminSupportRouter(): Router {
  const router = Router();
  router.use(requireAuth("ADMIN"));

  /** Every conversation, the ones waiting for us first, then the latest. */
  router.get(
    "/",
    asyncHandler(async (req, res) => {
      const show = z.enum(["waiting", "all"]).default("waiting").parse(req.query.show);
      const threads = await prisma.supportThread.findMany({
        where: show === "waiting" ? { waitingOnUs: true } : {},
        orderBy: [{ waitingOnUs: "desc" }, { lastMessageAt: "desc" }],
        take: 100,
        include: {
          user: { select: { name: true, phone: true, role: true, driver: { select: { plate: true } } } },
          messages: { orderBy: { createdAt: "desc" }, take: 1, select: { body: true, fromUs: true } },
        },
      });
      const waiting = show === "waiting" ? threads.length : await prisma.supportThread.count({ where: { waitingOnUs: true } });
      res.json({
        waiting,
        threads: threads.map((t) => ({
          userId: t.userId,
          name: t.user.name,
          phone: t.user.phone,
          plate: t.user.driver?.plate ?? null,
          waitingOnUs: t.waitingOnUs,
          lastMessageAt: t.lastMessageAt,
          last: t.messages[0] ? { body: preview(t.messages[0].body, 160), fromUs: t.messages[0].fromUs } : null,
        })),
      });
    }),
  );

  /** One conversation, with who it is and their last few rides beside it. */
  router.get(
    "/:userId",
    asyncHandler(async (req, res) => {
      const userId = param(req, "userId");
      const thread = await prisma.supportThread.findUnique({
        where: { userId },
        include: {
          user: { select: { name: true, phone: true, driver: { select: { id: true, plate: true } } } },
        },
      });
      if (!thread) throw new ApiError(404, "no_thread", "Nobody by that id has written to us.");
      const driverId = thread.user.driver?.id;
      const [messages, rides] = await Promise.all([
        prisma.supportMessage.findMany({
          where: { threadId: userId },
          orderBy: { createdAt: "desc" },
          take: PAGE,
          select: { ...lineFields, authorId: true },
        }),
        prisma.trip.findMany({
          where: { OR: [{ riderId: userId }, ...(driverId ? [{ driverId }] : [])] },
          orderBy: { requestedAt: "desc" },
          take: 5,
          select: {
            id: true,
            status: true,
            pickupLabel: true,
            dropLabel: true,
            priceXaf: true,
            paymentMethod: true,
            requestedAt: true,
            driver: { select: { plate: true } },
          },
        }),
      ]);
      res.json({
        person: {
          userId,
          name: thread.user.name,
          phone: thread.user.phone,
          plate: thread.user.driver?.plate ?? null,
        },
        waitingOnUs: thread.waitingOnUs,
        messages: messages.reverse(),
        rides: rides.map((r) => ({
          id: r.id,
          status: r.status,
          route: `${r.pickupLabel} → ${r.dropLabel}`,
          priceXaf: r.priceXaf,
          paymentMethod: r.paymentMethod,
          plate: r.driver?.plate ?? null,
          requestedAt: r.requestedAt,
        })),
      });
    }),
  );

  /** An answer. It reaches her phone straight away. */
  router.post(
    "/:userId",
    asyncHandler(async (req, res) => {
      const userId = param(req, "userId");
      const { body } = messageBody.parse(req.body);
      const thread = await prisma.supportThread.findUnique({ where: { userId }, select: { userId: true } });
      if (!thread) throw new ApiError(404, "no_thread", "Nobody by that id has written to us.");

      const now = new Date();
      const [message] = await prisma.$transaction([
        prisma.supportMessage.create({
          data: { threadId: userId, fromUs: true, authorId: req.user!.sub, body },
          select: lineFields,
        }),
        prisma.supportThread.update({ where: { userId }, data: { waitingOnUs: false, lastMessageAt: now } }),
      ]);

      emitToRider(userId, "support:message", message);
      notify(userId, "support_reply", { text: preview(body) }, { screen: "support" });
      res.status(201).json(message);
    }),
  );

  /** Nothing to say back ("thank you"), but no longer waiting on us either. */
  router.post(
    "/:userId/done",
    asyncHandler(async (req, res) => {
      const userId = param(req, "userId");
      const updated = await prisma.supportThread.updateMany({ where: { userId }, data: { waitingOnUs: false } });
      if (updated.count === 0) throw new ApiError(404, "no_thread", "Nobody by that id has written to us.");
      res.json({ ok: true });
    }),
  );

  return router;
}
