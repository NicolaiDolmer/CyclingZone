// #9514 · Opdigtede prøvedata til Indbakkens samlede beskeder (spec og billeder).
// Alle navne og beløb er opdigtede. Formen er den, backenden skriver.
import type { Page, Route } from "@playwright/test";
import { corsHeaders, TEST_USER } from "./fixtures.js";

const MINUTE = 60_000;
// Fast ur (regel 16): browserens ur stilles til samme tidspunkt i installInbox.
export const NOW = Date.parse("2026-12-18T10:00:00.000Z");
export const ago = (minutes: number) => new Date(NOW - minutes * MINUTE).toISOString();

export type Row = Record<string, unknown> & { id: string; type: string; is_read: boolean; created_at: string };

export function row(id: string, type: string, minutes: number, extra: Record<string, unknown> = {}): Row {
  return {
    id: `notif-9514-${id}`, user_id: TEST_USER.id, type, title: type, message: type,
    related_id: null, is_read: false, created_at: ago(minutes), metadata: {}, ...extra,
  };
}

const SIGNED = [
  ["9514aaaa-0000-4000-8000-000000000001", "Søren Lindegreen"],
  ["9514aaaa-0000-4000-8000-000000000002", "Émile Vauclarin"],
  ["9514aaaa-0000-4000-8000-000000000003", "Mads Tornager"],
  ["9514aaaa-0000-4000-8000-000000000004", "Rhys Penhallow"],
] as const;

/** Fire underskrifter: to rækker pr. rytter, som academyIntake.js skriver dem. */
export const ACADEMY_ROWS: Row[] = SIGNED.flatMap(([riderId, name], index) => {
  const minutes = 14 - index * 3;
  return [
    row(`contract-${index}`, "contract_expiring", minutes + 0.05, {
      related_id: riderId,
      metadata: {
        riderId, titleCode: "notif.contractExpiring.title", messageCode: "notif.contractExpiring.squadMessage",
        messageParams: { rider: name, squadKey: "notif.contractSquad.junior", season: 6 },
      },
    }),
    row(`signed-${index}`, "academy_signed", minutes, {
      related_id: riderId,
      metadata: {
        titleCode: "notif.academySigned.title", messageCode: "notif.academySigned.message",
        riderName: name, contractEndSeason: 6,
      },
    }),
  ];
}).sort((a, b) => b.created_at.localeCompare(a.created_at));

const roster = (...riders: [string, string, number][]) => riders.map(([rider, squad, value]) => ({ rider, squad, value }));
const keyed = (code: string, messageParams: Record<string, unknown> = {}, titleParams: Record<string, unknown> = {}, message = "message") =>
  ({ titleCode: `notif.${code}.title`, messageCode: `notif.${code}.${message}`, titleParams, messageParams });

/** Et sæsonskifte, som backenden skriver det: ni rækker for ét hold. */
export const SEASON_ROWS: Row[] = [
  row("ss", "season_started", 20, { metadata: keyed("seasonStarted", { number: 7, amount: 486864 }, { number: 7 }, "messageWithSponsor") }),
  row("se", "season_ended", 21, {
    related_id: "9514bbbb-0000-4000-8000-000000000006",
    metadata: keyed("seasonEnded", {
      rank: 1, rankOrdinal: "1st", poolSize: 24, division: 4, points: 1840, prize: 212500,
      rider: "Emil Eksempel", riderPoints: 402, nextSeason: 7, nextDivision: 3,
    }, { number: 6 }, "messagePersonal"),
  }),
  row("rel", "contract_expired_release", 22, {
    metadata: keyed("contractReleasedSummary", {
      season: 6, contractRiders: roster(["Anton Prøve", "senior", 182000], ["Birk Opdigtet", "senior", 95000], ["Carl Tænkt", "u23", 61000], ["David Fiktiv", "junior", 24000]),
    }),
  }),
  row("ret", "rider_retired", 23, { metadata: keyed("riderRetired", { name: "Erik Påfund", age: 38 }, { name: "Erik Påfund" }) }),
  row("exp", "contract_expiring", 22, {
    metadata: keyed("contractExpiringSummary", {
      season: 7, contractRiders: roster(
        ["Frode Testrup", "senior", 310000], ["Gustav Skitse", "senior", 204000], ["Holger Model", "senior", 150000],
        ["Ivan Udkast", "u23", 88000], ["Jonas Kladde", "u23", 72000], ["Karl Attrap", "junior", 31000]),
    }),
  }),
  row("pro", "board_update", 24, { metadata: keyed("divisionPromoted", { division: 3 }) }),
  row("pool", "board_update", 23.5, { metadata: keyed("poolReseeded", { pool: "Division 3, pulje B" }) }),
  row("meet", "board_update", 19, { metadata: keyed("boardMandateOpened", { chairman: "Vagn Formand", season: 7, days: 5 }, {}, "messageWithChairman") }),
  row("jun", "squad_below_minimum", 18, {
    metadata: {
      squad: "junior", seasonNumber: 7, titleCode: "notif.squadBelowMinimum.titleJunior", titleParams: {},
      messageCode: "notif.squadBelowMinimum.messageJunior", messageParams: { count: 4, min: 6 },
    },
  }),
];

/** Almindelige beskeder omkring de samlede, så listen ligner en rigtig indbakke. */
export const OTHER_ROWS: Row[] = [
  row("offer", "transfer_offer_received", 180, { title: "Nyt transfertilbud", message: "Hold Fjeldby tilbyder 275.000 CZ$ for Emil Eksempel." }),
  row("salary", "salary_paid", 60 * 30, { is_read: true, title: "Løn udbetalt", message: "Der er trukket 182.000 CZ$ i løn for denne runde." }),
];

/** Indbakkens kald mod prøvedata. "Markér læst" og "slet" ændrer rækkerne, som i databasen. */
export async function installInbox(page: Page, seed: Row[], flags: Record<string, boolean>) {
  await page.clock.setSystemTime(NOW);
  let rows = [...seed].map((item) => ({ ...item })).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const writes: { method: string; ids: string[] }[] = [];
  await page.route("**/api/feature-flags**", (route: Route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    return route.fulfill({ status: 200, contentType: "application/json", headers: corsHeaders(route.request()), body: JSON.stringify({ flags }) });
  });
  await page.route("**/rest/v1/notifications**", (route: Route) => {
    const request = route.request();
    const method = request.method();
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    const query = new URL(request.url()).searchParams;
    const idFilter = query.get("id");
    const ids = idFilter ? rows.filter((item) => idFilter.includes(String(item.id))).map((item) => item.id) : rows.map((item) => item.id);
    if (method === "PATCH") {
      writes.push({ method, ids });
      for (const item of rows) if (ids.includes(item.id)) item.is_read = true;
    }
    if (method === "DELETE") {
      writes.push({ method, ids });
      rows = rows.filter((item) => !ids.includes(item.id));
    }
    const unreadOnly = query.get("is_read") === "eq.false";
    const result = unreadOnly ? rows.filter((item) => !item.is_read) : rows;
    return route.fulfill({
      status: 200, contentType: "application/json",
      headers: { ...corsHeaders(request), "Access-Control-Expose-Headers": "Content-Range", "Content-Range": `0-${Math.max(0, result.length - 1)}/${result.length}` },
      body: method === "GET" ? JSON.stringify(result) : "[]",
    });
  });
  return { writes, rows: () => rows };
}
