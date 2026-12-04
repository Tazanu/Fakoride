import cors from "cors";
import express from "express";
import helmet from "helmet";
import pinoHttp from "pino-http";
import { env } from "./env";
import { logger } from "./lib/logger";
import { rateLimit, RULES } from "./middleware/rateLimit";
import { errorHandler, notFoundHandler } from "./lib/http";
import { authRouter } from "./modules/auth";
import { geoRouter } from "./modules/geo";
import { profileRouter } from "./modules/profile";
import { trustedContactsRouter } from "./modules/contacts";
import { accountRouter } from "./modules/account";
import { faresRouter } from "./modules/fares";
import { driversRouter } from "./modules/drivers";
import { tripsRouter } from "./modules/trips";
import { adminRouter } from "./modules/admin";
import { demandRouter } from "./modules/demand";
import { complaintsRouter } from "./modules/safety";
import { publicShareRouter } from "./modules/share";
import { driverPaymentsRouter, paymentsWebhookRouter } from "./modules/payments/routes";
import { publicPagesRouter } from "./modules/public-pages";
import { invitesRouter } from "./modules/promos";
import { adminSupportRouter, supportRouter } from "./modules/support";
import { placesRouter } from "./modules/places";

export function createApp(): express.Express {
  const app = express();
  app.set("trust proxy", env.TRUST_PROXY);

  app.use(helmet());
  // Every origin used to be welcome. Nothing calls this API from another
  // website, so by default no other website may — see CORS_ORIGINS.
  app.use(cors({ origin: env.CORS_ORIGINS.length > 0 ? env.CORS_ORIGINS : false }));
  app.use(express.json({ limit: "256kb" }));
  app.use(pinoHttp({ logger }));

  // Before the limiter, both. Render asks for /health every few seconds, and
  // the webhook is the payment provider — authenticated by its secret and
  // checked against the provider itself, so a burst of them is not a flood.
  app.get("/health", (_req, res) => {
    res.json({ ok: true, service: "fako-ride-api", env: env.NODE_ENV });
  });
  app.use("/payments", paymentsWebhookRouter());

  app.use(rateLimit(RULES.everything));

  // The Terms, the Privacy policy, how to delete an account, the support number.
  app.use(publicPagesRouter());

  app.use("/auth", authRouter());
  app.use("/geo", geoRouter());
  // Who to call. Public: somebody who cannot sign in needs it most.
  app.get("/support", (_req, res) => {
    const digits = (v?: string) => (v ? v.replace(/[^\d+]/g, "") : null);
    const phone = digits(env.SUPPORT_PHONE);
    res.json({ phone, whatsapp: digits(env.SUPPORT_WHATSAPP) ?? phone, email: env.SUPPORT_EMAIL });
  });

  app.use("/me/contacts", trustedContactsRouter());
  app.use("/me/invite", invitesRouter());
  // Not /support: that is the public help page anybody can open.
  app.use("/me/support", supportRouter());
  // Home and Work, one tap from the home screen.
  app.use("/me/places", placesRouter());
  // A copy of your data, and deleting your account.
  app.use("/me", accountRouter());
  app.use("/me", profileRouter());
  app.use("/fares", faresRouter({ mobileDiscountXaf: env.MOBILE_PAYMENT_DISCOUNT_XAF }));
  app.use("/drivers", driversRouter());
  // Mounted alongside, not inside, so the money routes stay in one file.
  app.use("/drivers", driverPaymentsRouter());
  app.use("/trips", tripsRouter());
  app.use("/demand", demandRouter());
  app.use("/admin/support", adminSupportRouter());
  app.use("/admin", adminRouter());
  app.use("/complaints", complaintsRouter());
  // Unauthenticated: the person watching a trip opens a link, nothing more.
  app.use("/share", publicShareRouter());

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
