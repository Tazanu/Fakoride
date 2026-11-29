/**
 * The public price list: /prices.
 *
 * A fixed price is the whole product, and until now nobody could see one
 * without installing the app. This page shows them to anyone — a student
 * checking what Molyko to Mile 17 costs before she trusts us, somebody who
 * searched "taxi price Buea", a driver deciding whether to join. Yango shows
 * "popular routes, from 700 FCFA" on its site; this shows every route, exactly.
 *
 * Plain HTML like the other public pages: no script, no web font, a few
 * kilobytes. Choosing a starting place is a form that submits with a GET, so
 * it works on the cheapest browser with JavaScript off.
 */

import type { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { env } from "../env";
import { MIN_FARE_XAF, isHillFare } from "./fare-math";
import { escapeHtml } from "./share-page";
import { langOf, page, type Lang } from "./public-pages";

export type PriceZone = { code: string; name: string; town: string; elevationM: number };
export type PriceRow = { to: PriceZone; priceXaf: number; mobilePriceXaf: number; uphill: boolean };

/** Where the page starts when nobody has chosen: the university, where most rides begin. */
export const DEFAULT_FROM = "MOLYKO";

const WORDS = {
  en: {
    title: "Fixed taxi prices",
    intro:
      "Every Fako Ride price is fixed before you get in. Your driver cannot ask for more, in rain or at night. Prices are per ride, not per person.",
    from: "From",
    show: "Show prices",
    to: "To",
    cash: "Cash",
    phone: "MoMo / Orange",
    uphill: "up the hill",
    none: "No prices from here yet.",
    book: "Book a taxi",
    francs: "FCFA",
    note: "Paying by MoMo or Orange Money costs a little less, because it costs us less.",
  },
  fr: {
    title: "Prix fixes des taxis",
    intro:
      "Chaque prix Fako Ride est fixé avant que vous montiez. Votre chauffeur ne peut pas demander plus, sous la pluie comme la nuit. Les prix sont par course, pas par personne.",
    from: "Départ",
    show: "Voir les prix",
    to: "Destination",
    cash: "Espèces",
    phone: "MoMo / Orange",
    uphill: "en montée",
    none: "Pas encore de prix depuis cet endroit.",
    book: "Réserver un taxi",
    francs: "FCFA",
    note: "Payer par MoMo ou Orange Money coûte un peu moins cher, car cela nous coûte moins cher.",
  },
} as const;

/** "1 000" — how prices are written here, with a thin space between thousands. */
const francs = (n: number) => n.toLocaleString("fr-FR").replace(/ | /g, " ");

export function renderPricesPage(opts: {
  lang: Lang;
  zones: PriceZone[];
  from: PriceZone;
  rows: PriceRow[];
  webAppUrl: string | null;
}): string {
  const w = WORDS[opts.lang];
  const options = opts.zones
    .map(
      (z) =>
        `<option value="${escapeHtml(z.code)}"${z.code === opts.from.code ? " selected" : ""}>${escapeHtml(z.name)}${
          z.town !== "Buea" ? ` (${escapeHtml(z.town)})` : ""
        }</option>`,
    )
    .join("");

  const rows = opts.rows.length
    ? opts.rows
        .map(
          (r) => `<tr><td>${escapeHtml(r.to.name)}${
            r.uphill ? ` <span class="hill">${escapeHtml(w.uphill)}</span>` : ""
          }</td><td class="n">${francs(r.priceXaf)}</td><td class="n">${francs(r.mobilePriceXaf)}</td></tr>`,
        )
        .join("")
    : `<tr><td colspan="3" class="muted">${escapeHtml(w.none)}</td></tr>`;

  const book = opts.webAppUrl
    ? `<p><a class="book" href="${escapeHtml(opts.webAppUrl)}">${escapeHtml(w.book)}</a></p>`
    : "";

  const body = `
<h1>${escapeHtml(w.title)}</h1>
<p>${escapeHtml(w.intro)}</p>
<form method="get" action="/prices" class="card">
  <label for="from"><strong>${escapeHtml(w.from)}</strong></label>
  <select id="from" name="from">${options}</select>
  <input type="hidden" name="lang" value="${opts.lang}">
  <button type="submit">${escapeHtml(w.show)}</button>
</form>
<table>
  <thead><tr><th>${escapeHtml(w.to)}</th><th class="n">${escapeHtml(w.cash)}</th><th class="n">${escapeHtml(w.phone)}</th></tr></thead>
  <tbody>${rows}</tbody>
</table>
<p class="muted">${escapeHtml(w.francs)}. ${escapeHtml(w.note)}</p>
${book}`;

  return page(opts.lang, `${w.title} — ${opts.from.name}`, "/prices", body, {
    query: `from=${encodeURIComponent(opts.from.code)}`,
    description: `${w.title}: ${opts.from.name}. ${w.intro}`,
    extraStyle: PRICES_STYLE,
  });
}

const PRICES_STYLE = `
  form{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  select,button{font:inherit;padding:10px 12px;border-radius:10px;border:1px solid #C9D2CE;min-height:44px}
  select{flex:1 1 180px;background:#fff;color:#14211F}
  button{background:#0F5F58;color:#fff;border-color:#0F5F58;font-weight:600}
  table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #DDE3E0;border-radius:12px;overflow:hidden;margin:8px 0 12px}
  th,td{padding:10px 12px;border-bottom:1px solid #EEF1EF;text-align:left}
  th{font-size:13px;color:#5B6B67;font-weight:600}
  .n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
  .hill{font-size:12px;color:#8A5A00;background:#FFF3DA;border-radius:6px;padding:1px 6px;white-space:nowrap}
  .book{display:inline-block;background:#0F5F58;color:#fff;text-decoration:none;padding:12px 18px;border-radius:12px}
`;

/** GET /prices?from=CODE&lang=fr */
export async function pricesHandler(req: Request, res: Response): Promise<void> {
  const lang = langOf(req);
  const zones = await prisma.zone.findMany({
    select: { id: true, code: true, name: true, town: true, elevationM: true },
    orderBy: [{ town: "asc" }, { name: "asc" }],
  });
  const asked = typeof req.query.from === "string" ? req.query.from.toUpperCase() : DEFAULT_FROM;
  const from = zones.find((z) => z.code === asked) ?? zones.find((z) => z.code === DEFAULT_FROM) ?? zones[0];
  if (!from) {
    res.status(503).send("No zones yet.");
    return;
  }

  const fares = await prisma.fare.findMany({
    where: { fromZoneId: from.id, vehicleType: "CAR", toZoneId: { not: from.id } },
    select: { priceXaf: true, toZone: { select: { code: true, name: true, town: true, elevationM: true } } },
  });
  const rows: PriceRow[] = fares
    .map((f) => ({
      to: f.toZone,
      priceXaf: f.priceXaf,
      mobilePriceXaf: Math.max(MIN_FARE_XAF, f.priceXaf - env.MOBILE_PAYMENT_DISCOUNT_XAF),
      uphill: isHillFare({ lat: 0, lng: 0, elevationM: from.elevationM }, { lat: 0, lng: 0, elevationM: f.toZone.elevationM }),
    }))
    .sort((a, b) => a.priceXaf - b.priceXaf || a.to.name.localeCompare(b.to.name));

  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("cache-control", "public, max-age=300");
  res.send(renderPricesPage({ lang, zones, from, rows, webAppUrl: env.WEB_APP_URL || null }));
}
