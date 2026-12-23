// #9690 · Opdigtede afsluttede og aktive auktioner til prøverne og billederne af
// Aktivitet > Historik. Kun mock-data: navne, hold og beløb er fundet på.
import { readFileSync } from "node:fs";
import type { Page, Route } from "@playwright/test";

export const DA = JSON.parse(readFileSync(new URL("../../public/locales/da/activity.json", import.meta.url), "utf8"));
export const DA_COMMON = JSON.parse(readFileSync(new URL("../../public/locales/da/common.json", import.meta.url), "utf8"));

/** Holdet prøverne logger ind som (src/preview/seedData.js TEST_TEAM). */
const ME = "team-e2e";
const RIVAL = { id: "team-rival-9690", name: "Regression VC" };
const NORTH = { id: "team-north-9690", name: "Northwind Cycling" };
const HARBOR = { id: "team-harbor-9690", name: "Harbor Wheelers" };
const BANK = { id: "team-bank-9690", name: "Banken" };
const MY_TEAM = { id: ME, name: "E2E Racing" };

const ended = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 11, 0) - minutes * 60_000).toISOString();
let seq = 0;
function completed(first: string, opts: {
  seller: { id: string; name: string } | null;
  winner: { id: string; name: string } | null;
  riderTeam: string | null;
  price: number;
  guaranteed?: boolean;
  guaranteedPrice?: number;
}) {
  seq += 1;
  return {
    id: `auction-9690-${seq}`,
    current_price: opts.price,
    guaranteed_price: opts.guaranteedPrice ?? null,
    actual_end: ended(seq * 10),
    status: "completed",
    is_guaranteed_sale: Boolean(opts.guaranteed),
    seller_team_id: opts.seller?.id ?? null,
    current_bidder_id: opts.winner?.id ?? null,
    rider: { id: `rider-9690-${seq}`, firstname: first, lastname: "Prøve", market_value: opts.price, team_id: opts.riderTeam },
    seller: opts.seller ? { name: opts.seller.name } : null,
    winner: opts.winner ? { name: opts.winner.name } : null,
  };
}

// Én række pr. tilfælde. Rytterens hold i dag er sat, så den gamle regel
// ("rytteren står stadig hos sælgeren") ville give et andet mærke, hvor den kan.
export const CASES = [
  { rider: "Kasper", badge: DA.badge.bought, detail: `Fra: ${RIVAL.name}`, amount: "410.000 CZ$",
    row: completed("Kasper", { seller: RIVAL, winner: MY_TEAM, riderTeam: ME, price: 410000 }), name: "mit køb" },
  { rider: "Bastian", badge: DA.badge.bought, detail: `Fra: ${RIVAL.name}`, amount: "220.000 CZ$",
    row: completed("Bastian", { seller: RIVAL, winner: MY_TEAM, riderTeam: HARBOR.id, price: 220000 }), name: "mit køb, rytteren er siden solgt videre" },
  { rider: "Silas", badge: DA.badge.sold, detail: `Til: ${NORTH.name}`, amount: "300.000 CZ$",
    row: completed("Silas", { seller: MY_TEAM, winner: NORTH, riderTeam: NORTH.id, price: 300000 }), name: "mit salg" },
  { rider: "Malthe", badge: DA.badge.noBids, detail: "", amount: null,
    row: completed("Malthe", { seller: MY_TEAM, winner: null, riderTeam: ME, price: 150000 }), name: "min auktion uden bud, rytteren er hos mig" },
  { rider: "Aksel", badge: DA.badge.noBids, detail: "", amount: null,
    row: completed("Aksel", { seller: MY_TEAM, winner: null, riderTeam: HARBOR.id, price: 120000 }), name: "min auktion uden bud, rytteren er væk" },
  // Banken betaler den garanterede pris, ikke startprisen (current_price).
  { rider: "Valdemar", badge: DA.badge.sold, detail: "", amount: "175.000 CZ$",
    row: completed("Valdemar", { seller: MY_TEAM, winner: null, riderTeam: BANK.id, price: 180000, guaranteed: true, guaranteedPrice: 175000 }), name: "garanteret salg" },
  { rider: "Storm", badge: DA.badge.lost, detail: "", amount: "260.000 CZ$",
    row: completed("Storm", { seller: RIVAL, winner: NORTH, riderTeam: NORTH.id, price: 260000 }), name: "en auktion jeg tabte" },
  { rider: "Johan", badge: DA.badge.bought, detail: `Fra: ${MY_TEAM.name}`, amount: "90.000 CZ$",
    row: completed("Johan", { seller: MY_TEAM, winner: MY_TEAM, riderTeam: ME, price: 90000 }), name: "intern handel (jeg købte min egen rytter tilbage)" },
  // Et køb uden sælger har ingen Fra-linje.
  { rider: "Emil", badge: DA.badge.bought, detail: "", amount: "75.000 CZ$",
    row: completed("Emil", { seller: null, winner: MY_TEAM, riderTeam: ME, price: 75000 }), name: "mit køb af en rytter uden sælger" },
];

export const ACTIVE = [
  { id: "auction-9690-a1", current_price: 140000, calculated_end: "2026-12-01T13:00:00Z", status: "active", is_guaranteed_sale: false,
    seller_team_id: ME, current_bidder_id: NORTH.id,
    rider: { id: "rider-9690-a1", firstname: "Ludvig", lastname: "Aktiv", market_value: 140000, team_id: ME },
    seller: { name: MY_TEAM.name }, current_bidder: { name: NORTH.name } },
  { id: "auction-9690-a2", current_price: 95000, calculated_end: "2026-12-01T14:00:00Z", status: "active", is_guaranteed_sale: false,
    seller_team_id: ME, current_bidder_id: null,
    rider: { id: "rider-9690-a2", firstname: "Elias", lastname: "Aktiv", market_value: 95000, team_id: ME },
    seller: { name: MY_TEAM.name }, current_bidder: null },
  { id: "auction-9690-a3", current_price: 205000, calculated_end: "2026-12-01T15:00:00Z", status: "extended", is_guaranteed_sale: false,
    seller_team_id: RIVAL.id, current_bidder_id: ME,
    rider: { id: "rider-9690-a3", firstname: "Victor", lastname: "Aktiv", market_value: 205000, team_id: RIVAL.id },
    seller: { name: RIVAL.name }, current_bidder: { name: MY_TEAM.name } },
  // En fri rytter uden sælger, hvor jeg ikke fører: den gamle fører-regel gælder stadig.
  { id: "auction-9690-a4", current_price: 60000, calculated_end: "2026-12-01T16:00:00Z", status: "active", is_guaranteed_sale: false,
    seller_team_id: null, current_bidder_id: ME,
    rider: { id: "rider-9690-a4", firstname: "Theo", lastname: "Aktiv", market_value: 60000, team_id: null },
    seller: null, current_bidder: { name: MY_TEAM.name } },
];
export const ACTIVE_EXPECTED = [
  { rider: "Ludvig", badge: DA.badge.seller, detail: `Højeste byder: ${NORTH.name}` },
  { rider: "Elias", badge: DA.badge.seller, detail: DA.detail.noBidsYet },
  { rider: "Victor", badge: DA.badge.winner, detail: `Fører: ${MY_TEAM.name}` },
  { rider: "Theo", badge: DA.badge.winner, detail: `Fører: ${MY_TEAM.name}` },
];

export async function routeAuctions(page: Page) {
  await page.route("**/rest/v1/auctions?**", async (route: Route) => {
    const url = decodeURIComponent(route.request().url());
    const body = url.includes("status=eq.completed") ? CASES.map((c) => c.row)
      : url.includes("status=in.(active,extended)") ? ACTIVE
      : null;
    if (!body || route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": route.request().headers().origin || "*", "access-control-allow-credentials": "true" },
      body: JSON.stringify(body),
    });
  });
}
