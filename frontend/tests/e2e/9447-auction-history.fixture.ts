// #9447 · Opdigtede afsluttede auktioner til prøverne og billederne af
// Auktionshistorik på tabelstandarden. Kun mock-data: navne, hold og tal er
// fundet på.
//
// Siden henter direkte fra Supabase (`auctions` og `auction_bids`) med filter,
// sortering og sideopdeling på serveren. `answerHistoryQuery` svarer som
// PostgREST gør på netop de kald, så filter, sortering og sider kan prøves.
// Prøverne bruger den i en Playwright-route (`routeHistory`); billederne
// bruger den foran preview-mockens fetch (`installHistory`), fordi
// VITE_PREVIEW_MOCK fanger kaldet i sidens egen fetch, hvor en route aldrig
// ser det.
import type { Page, Route } from "@playwright/test";

/** Holdet prøverne og preview-mocken logger ind som (src/preview/seedData.js TEST_TEAM). */
export const OWN_TEAM = { id: "team-e2e", name: "E2E Racing" };
const TEAMS = [
  { id: "team-rival-9447", name: "Regression VC" },
  { id: "team-north-9447", name: "Northwind Cycling" },
  // Et langt holdnavn: hele navnet skal kunne læses på computer.
  { id: "team-long-9447", name: "Royal Atlantic Coast Development Squad" },
  { id: "team-harbor-9447", name: "Harbor Wheelers" },
];
export const LONG_TEAM_NAME = TEAMS[2].name;

const FIRST = ["Tobias", "Mathis", "Jonas", "Sander", "Lucas", "Emil", "Noah", "Felix", "Hugo", "Anton", "Viktor", "Oskar"];
const LAST = ["Lund", "Girard", "Vermeer", "Vik", "Moreno", "Holm", "Keller", "Rossi", "Novak", "Dahl", "Berg", "Costa", "Meyer"];
const NATIONS = ["dk", "fr", "nl", "no", "es", "de", "it", "be", "si", "se"];

export interface HistoryData {
  auctions: Record<string, any>[];
  bids: Record<string, any>[];
}

/** Rækkens tilstand set fra mit hold (OWN_TEAM). */
export type HistoryKind = "won" | "sold" | "self" | "unsold" | "myUnsold" | "others";

/**
 * `count` afsluttede auktioner med faste, opdigtede værdier (samme liste hver
 * gang). Rækkefølgen efter sluttid er i = 0 nyest. Blandingen dækker alle
 * rækkens tilstande, og der er flere købte end solgte, så et byttet filter
 * eller tal kan ses:
 *   i % 7 === 0 | 4  jeg købte (hver anden uden sælger: en fri rytter;
 *                    i % 14 === 0: rytteren har siden forladt mit hold)
 *   i % 7 === 1      jeg solgte (rytteren flyttede til køberen, som i spillet)
 *   i % 7 === 2      en andens auktion uden bud (ikke solgt)
 *   i % 7 === 5      min auktion uden bud; rytteren har siden forladt mit hold
 *   i === 9          jeg købte min egen rytter tilbage (intern handel)
 *   resten           en handel mellem to andre hold
 */
export function kindOf(i: number): HistoryKind {
  if (i === 9) return "self";
  switch (i % 7) {
    case 0: case 4: return "won";
    case 1: return "sold";
    case 2: return "unsold";
    case 5: return "myUnsold";
    default: return "others";
  }
}

export function buildHistory(count = 34): HistoryData {
  const auctions: Record<string, any>[] = [];
  const bids: Record<string, any>[] = [];
  for (let i = 0; i < count; i++) {
    const other = TEAMS[i % TEAMS.length];
    const another = TEAMS[(i + 1) % TEAMS.length];
    const kind = kindOf(i);
    const seller = kind === "self" || kind === "sold" || kind === "myUnsold" ? OWN_TEAM
      : kind === "won" && i % 2 === 0 ? null : other;
    const winner = kind === "self" || kind === "won" ? OWN_TEAM
      : kind === "unsold" || kind === "myUnsold" ? null : another;
    // Faldende sluttid og en pris, der ikke følger tiden, så sortering på pris
    // giver en anden rækkefølge end sortering på tid.
    const day = String(28 - Math.floor(i / 2)).padStart(2, "0");
    const hour = String(20 - (i % 2) * 3).padStart(2, "0");
    const price = 150000 + ((i * 137) % 29) * 35000;
    // Hvor rytteren står i dag: hos vinderen efter et salg, hos sælgeren uden
    // salg, og nogle gange videre til et tredje hold (fyret eller solgt igen).
    // Siden må aldrig aflede købt/solgt af det.
    const leftSince = (kind === "won" && i % 14 === 0) || kind === "myUnsold";
    const riderTeam = leftSince ? other : (winner ?? seller ?? other);
    const rider = {
      id: `r9447-${i}`,
      firstname: FIRST[i % FIRST.length],
      lastname: LAST[(i * 5) % LAST.length],
      birthdate: `${1992 + (i % 12)}-0${1 + (i % 9)}-1${i % 9}`,
      is_u25: false,
      nationality_code: NATIONS[i % NATIONS.length],
      team_id: riderTeam.id,
    };
    const id = `a9447-${i}`;
    auctions.push({
      id,
      current_price: price,
      actual_end: `2026-10-${day}T${hour}:15:00.000Z`,
      status: "completed",
      is_guaranteed_sale: false,
      seller_team_id: seller?.id ?? null,
      current_bidder_id: winner?.id ?? null,
      rider,
      seller,
      winner,
    });
    if (!winner) continue;
    // Hver tredje solgte auktion er en budkrig mellem to hold; resten har bud fra ét hold.
    const rival = winner.id === other.id ? another : other;
    const war = i % 3 === 0 && rival.id !== winner.id;
    const bidCount = war ? 3 + (i % 4) : 1 + (i % 2);
    for (let n = 0; n < bidCount; n++) {
      const last = n === bidCount - 1;
      const team = war && !last && (bidCount - 1 - n) % 2 === 1 ? rival : winner;
      bids.push({
        id: `b9447-${i}-${n}`,
        auction_id: id,
        team_id: team.id,
        amount: price - (bidCount - 1 - n) * 10000,
        bid_time: `2026-10-${day}T${hour}:${String(n).padStart(2, "0")}:00.000Z`,
        team: { name: team.name },
      });
    }
  }
  return { auctions, bids };
}

/**
 * Svarer på sidens Supabase-kald som PostgREST. Selvstændig funktion uden ydre
 * referencer: den sendes også som tekst ind i browseren (`installHistory`).
 * Returnerer null for kald, der ikke er historikkens.
 */
export function answerHistoryQuery(rawUrl: string, data: HistoryData): { rows: Record<string, any>[]; total: number } | null {
  const url = new URL(rawUrl);
  const table = url.pathname.split("/").pop();
  const params = url.searchParams;
  if (table === "seasons" && params.get("select")?.includes("start_date") && params.get("select")?.includes("end_date")) {
    return {rows: [
      {number: 6, status: "completed", start_date: "2026-09-01", end_date: "2026-09-30"},
      {number: 7, status: "active", start_date: "2026-10-01", end_date: "2026-10-31"},
    ], total: 2};
  }
  if (table === "auction_bids") {
    const filter = params.get("auction_id") ?? "";
    if (filter.startsWith("eq.")) {
      const rows = data.bids
        .filter((b) => b.auction_id === filter.slice(3))
        .sort((a, b) => String(a.bid_time).localeCompare(String(b.bid_time)));
      return { rows, total: rows.length };
    }
    if (filter.startsWith("in.(")) {
      const ids = filter.slice(4, -1).split(",").map((id) => id.replace(/^"|"$/g, ""));
      const rows = data.bids.filter((b) => ids.includes(b.auction_id));
      return { rows, total: rows.length };
    }
    return null;
  }
  if (table !== "auctions" || params.get("status") !== "eq.completed") return null;
  let rows = data.auctions.slice();
  for (const limit of params.getAll("actual_end")) {
    if (limit.startsWith("gte.")) rows = rows.filter(a => a.actual_end >= limit.slice(4));
    if (limit.startsWith("lt.")) rows = rows.filter(a => a.actual_end < limit.slice(3));
  }
  const after = params.get("id");
  if (after?.startsWith("gt.")) rows = rows.filter(a => a.id > after.slice(3));
  for (const column of ["current_bidder_id", "seller_team_id"]) {
    for (const filter of params.getAll(column)) {
      if (filter.startsWith("eq.")) rows = rows.filter((a) => a[column] === filter.slice(3));
      else if (filter.startsWith("neq.")) rows = rows.filter((a) => a[column] != null && a[column] !== filter.slice(4));
      else if (filter === "not.is.null") rows = rows.filter((a) => a[column] != null);
    }
  }
  const order = (params.get("order") ?? "").split(",").filter(Boolean).map((part) => part.split("."));
  rows.sort((a, b) => {
    for (const [column, dir] of order) {
      const av = a[column];
      const bv = b[column];
      const cmp = typeof av === "number" && typeof bv === "number" ? av - bv : String(av ?? "").localeCompare(String(bv ?? ""));
      if (cmp !== 0) return dir === "desc" ? -cmp : cmp;
    }
    return 0;
  });
  const total = rows.length;
  if (params.has("limit")) {
    const offset = Number(params.get("offset") ?? 0);
    rows = rows.slice(offset, offset + Number(params.get("limit")));
  }
  return { rows, total };
}

/** Prøverne: svarer på historikkens kald i en Playwright-route (oven på installNetworkMocks). */
export interface RouteOptions {
  /** Statuskode for bud-kaldet (fx 500 for at prøve et fejlet kald). */
  bidsStatus?: number;
  /** Ventetid i ms før svaret på et kald; prøver sene svar ved hurtige skift. */
  delay?: (url: string) => number;
  /** Sand: historikkens rækkekald (ikke nøgletallene) svarer med 500. */
  failRows?: () => boolean;
  /** Sand: nøgletallenes kald (købt og solgt) svarer med 500. */
  failTotals?: () => boolean;
}

/** Sidens rækkekald (ikke nøgletallenes): det eneste, der beder om ryttere. */
export const isRowsRequest = (url: string) => url.includes("/auctions?") && url.includes("rider");

export async function routeHistory(page: Page, data: HistoryData, options: RouteOptions = {}): Promise<void> {
  const handler = async (route: Route) => {
    const request = route.request();
    const answer = request.method() === "GET" ? answerHistoryQuery(request.url(), data) : null;
    if (!answer) return route.fallback();
    const wait = options.delay?.(request.url()) ?? 0;
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    const headers = {
      "access-control-allow-origin": request.headers().origin || "*",
      "access-control-allow-credentials": "true",
      "access-control-expose-headers": "Content-Range",
    };
    if (options.failTotals?.() && request.url().includes("/auctions?") && !isRowsRequest(request.url())) {
      return route.fulfill({ status: 500, contentType: "application/json", headers, body: JSON.stringify({ message: "e2e" }) });
    }
    if (options.failRows?.() && isRowsRequest(request.url())) {
      return route.fulfill({ status: 500, contentType: "application/json", headers, body: JSON.stringify({ message: "e2e" }) });
    }
    if (options.bidsStatus && request.url().includes("/auction_bids")) {
      return route.fulfill({ status: options.bidsStatus, contentType: "application/json", headers, body: JSON.stringify({ message: "e2e" }) });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { ...headers, "Content-Range": `0-${Math.max(answer.rows.length - 1, 0)}/${answer.total}` },
      body: JSON.stringify(answer.rows),
    }).catch(() => {});
  };
  await page.route("**/rest/v1/seasons?**", handler);
  await page.route("**/rest/v1/auctions?**", handler);
  await page.route("**/rest/v1/auction_bids?**", handler);
}

/**
 * Billederne: lægger svarene ind foran preview-mockens fetch. Kører før sidens
 * egne scripts: `window.fetch` får en setter, og hvert lag siden lægger på
 * (mocken, fejlmåling) pakkes ind, så historikkens kald besvares her.
 */
export async function installHistory(page: Page, data: HistoryData): Promise<void> {
  await page.addInitScript(({ source, history }) => {
    type Input = Parameters<typeof fetch>[0];
    type Init = Parameters<typeof fetch>[1];
    const answerQuery = (0, eval)(`(${source})`) as (url: string, data: unknown) => { rows: unknown[]; total: number } | null;
    const respond = (input: Input, init: Init): Response | null => {
      const request = typeof input === "object" && "url" in input ? input : null;
      const url = typeof input === "string" ? input : request?.url ?? String(input);
      const method = String(init?.method || request?.method || "GET").toUpperCase();
      if (method !== "GET" || !/\/rest\/v1\/(auctions|auction_bids|seasons)\?/.test(url)) return null;
      const answer = answerQuery(url, history);
      if (!answer) return null;
      return new Response(JSON.stringify(answer.rows), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "content-range": `0-${Math.max(answer.rows.length - 1, 0)}/${answer.total}`,
        },
      });
    };
    const wrap = (next: typeof fetch): typeof fetch => (input, init) => {
      const response = respond(input, init);
      return response ? Promise.resolve(response) : next(input, init);
    };
    let current = wrap(window.fetch.bind(window));
    Object.defineProperty(window, "fetch", {
      configurable: true,
      get: () => current,
      set: (next: typeof fetch) => { current = wrap(next); },
    });
  }, { source: answerHistoryQuery.toString(), history: data });
}
