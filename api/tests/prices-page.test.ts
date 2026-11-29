/**
 * The public price list. Rendered without a database: the page is a pure
 * function of the zones and the fares, which is what makes it checkable here.
 */

import { describe, expect, it } from "vitest";
import { renderPricesPage, type PriceRow, type PriceZone } from "../src/modules/prices-page";

const MOLYKO: PriceZone = { code: "MOLYKO", name: "Molyko", town: "Buea", elevationM: 500 };
const MILE17: PriceZone = { code: "MILE17", name: "Mile 17", town: "Buea", elevationM: 450 };
const SOPPO: PriceZone = { code: "GREAT_SOPPO", name: "Great Soppo", town: "Buea", elevationM: 750 };
const MUT: PriceZone = { code: "MUTENGENE", name: "Mutengene", town: "Mutengene", elevationM: 200 };
const ZONES = [MILE17, MOLYKO, SOPPO, MUT];

const ROWS: PriceRow[] = [
  { to: MILE17, priceXaf: 300, mobilePriceXaf: 285, uphill: false },
  { to: SOPPO, priceXaf: 1000, mobilePriceXaf: 985, uphill: true },
];

const render = (over: Partial<Parameters<typeof renderPricesPage>[0]> = {}) =>
  renderPricesPage({ lang: "en", zones: ZONES, from: MOLYKO, rows: ROWS, webAppUrl: null, ...over });

describe("the public price list", () => {
  it("shows every destination with its cash and phone price", () => {
    const html = render();
    expect(html).toContain("<td>Mile 17</td><td class=\"n\">300</td><td class=\"n\">285</td>");
    expect(html).toContain("1 000");
  });

  it("marks the climbs, because the slope is why they cost more", () => {
    expect(render()).toMatch(/Great Soppo <span class="hill">up the hill<\/span>/);
  });

  it("chooses the starting place with a plain form — no script needed", () => {
    const html = render();
    expect(html).toContain('<form method="get" action="/prices"');
    expect(html).toContain('<option value="MOLYKO" selected>');
    expect(html).not.toContain("<script");
  });

  it("names the town only for places outside Buea", () => {
    const html = render({ zones: [MOLYKO, { ...MUT, name: "Ombe", town: "Tiko" }] });
    expect(html).toContain(">Ombe (Tiko)</option>");
    expect(html).toContain(">Molyko</option>");
  });

  it("keeps the starting place when switching language", () => {
    expect(render()).toContain('href="/prices?from=MOLYKO&amp;lang=fr"');
  });

  it("is in French when asked", () => {
    const html = render({ lang: "fr" });
    expect(html).toContain('<html lang="fr">');
    expect(html).toContain("Prix fixes des taxis");
    expect(html).toContain("en montée");
  });

  it("links to booking only when the web app's address is known", () => {
    expect(render()).not.toContain("Book a taxi");
    expect(render({ webAppUrl: "https://fako-ride-web.onrender.com" })).toContain(
      'href="https://fako-ride-web.onrender.com">Book a taxi',
    );
  });

  it("says so when there are no prices from a place yet", () => {
    expect(render({ rows: [] })).toContain("No prices from here yet.");
  });

  it("escapes place names", () => {
    expect(render({ rows: [{ to: { ...MILE17, name: "<b>x</b>" }, priceXaf: 300, mobilePriceXaf: 285, uphill: false }] })).not.toContain(
      "<b>x</b>",
    );
  });
});
