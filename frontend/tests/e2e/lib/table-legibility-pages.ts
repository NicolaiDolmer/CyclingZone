// #9329 · De ni tabeller med lange, opdigtede navne og store tal, så prøven rammer det trange.
import { expect, type Page, type Route } from "@playwright/test";
import { ABILITY_KEYS } from "../../../src/lib/generated/abilityRegistry.js";
import { AUCTIONS, json, RIVAL_TEAM, TEST_TEAM } from "../fixtures.js";
import { rankingRiders, rankingStats } from "../9329-rider-rankings.data";
import { buildListings } from "../9329-transfers-table.fixture";
import { openSquad } from "../9329-squad-table.fixture";
import { openRiders } from "./riders-standard-table";
import { openStandings } from "./standings-mobile-mock";

const NOW = Date.parse("2026-12-20T14:00:00Z");
const NAMES = [["Emil", "Prøvesen"], ["Maximiliano", "Vandenbroek Castellet"], ["Jonas", "Testgaard"], ["Pierre-Emmanuel", "de la Fontaine"], ["Ida", "Berg"], ["Santiago", "Rodríguez Hernández"], ["Lars", "van der Heijden"], ["Tom", "Lee"]];
const NATIONS = ["dk", "be", "no", "fr", "se", "es", "nl", "gb"];
const TEAMS = ["Team Hansen Pro Cycling", "Northern Lights Velo Club", "Alpine CC", "Skybound Racing Collective"];
const ROLES = ["climber", "sprinter", "time_trialist", "puncheur", "rouleur", "gc", "brostensrytter"];

const abilities = (i: number) => Object.fromEntries(ABILITY_KEYS.map((key: string, n: number) => [key, 40 + ((i * 7 + n * 13) % 50)]));
const rider = (i: number) => ({
  firstname: NAMES[i % 8][0], lastname: NAMES[i % 8][1], nationality_code: NATIONS[i % 8],
  birthdate: `${1994 + (i % 10)}-03-0${1 + (i % 9)}`, market_value: 12_345_678 - i * 431_000, base_value: 12_345_678 - i * 431_000,
  salary: 1_234_567 - i * 43_000, prize_earnings_bonus: 0, is_u25: i % 4 === 0,
  primary_type: ROLES[i % 7], secondary_type: i % 2 ? ROLES[(i + 3) % 7] : null, rider_derived_abilities: abilities(i),
});
const isRead = (route: Route) => route.request().method() === "GET";

async function auctions(page: Page) {
  await page.clock.setFixedTime(new Date(NOW));
  const rows = Array.from({ length: 20 }, (_, i) => ({
    ...AUCTIONS[0], id: `a-${i}`, rider_id: `ar-${i}`, calculated_end: new Date(NOW + (i + 1) * 3_100_000).toISOString(),
    current_bidder_id: i % 5 === 0 ? TEST_TEAM.id : i % 5 === 4 ? null : `b-${i}`,
    current_bidder: i % 5 === 0 ? TEST_TEAM : i % 5 === 4 ? null : { id: `b-${i}`, name: TEAMS[i % 4] },
    current_price: 6_175_000 - i * 211_000, is_flash: i % 6 === 1, seller: { id: `s-${i}`, name: TEAMS[(i + 1) % 4] }, seller_team_id: `s-${i}`,
    rider: { ...AUCTIONS[0].rider, id: `ar-${i}`, ...rider(i), team_id: i % 3 === 1 ? `s-${i}` : null, ...abilities(i) },
  }));
  await page.route("**/rest/v1/auctions?*", (route) => {
    const url = route.request().url();
    if (!isRead(route) || !url.includes("status=in.")) return route.fallback();
    return json(route, url.includes("current_bidder_id=eq.") ? rows.filter((a) => a.current_bidder_id === TEST_TEAM.id) : rows);
  });
}

async function watchlist(page: Page) {
  const rows = Array.from({ length: 24 }, (_, i) => ({
    id: `wl-${i}`, note: i === 3 ? "Følg op i næste sæson" : null, created_at: `2026-06-01T10:${10 + i}:00.000Z`,
    rider: { id: `w-${i}`, team_id: i % 3 ? `t-${i}` : null, team: i % 3 ? { id: `t-${i}`, name: TEAMS[i % 4] } : null, ...rider(i) },
  }));
  await page.route("**/rest/v1/rider_watchlist**", (route) => json(route, isRead(route) ? rows : []));
  for (const table of ["auctions", "transfer_listings"]) await page.route(`**/rest/v1/${table}**`, (route) => json(route, []));
}

async function globalRank(page: Page) {
  const rows = Array.from({ length: 60 }, (_, i) => ({
    team_id: i === 2 ? TEST_TEAM.id : `g-${i + 1}`, name: i === 2 ? TEST_TEAM.name : `${TEAMS[i % 4]} ${i}`, division: i < 12 ? 1 : i < 36 ? 2 : 3,
    banked_points: 8200 - i * 118, season_points: 1950 - i * 21, global_points: 10_150 - i * 139, active_recent: true, is_rookie: i % 9 === 6, global_rank: i + 1,
  }));
  await page.route("**/api/rankings/global*", (route) => json(route, { data: new URL(route.request().url()).searchParams.get("team_id") ? rows.filter((r) => r.team_id === TEST_TEAM.id) : rows }));
  const ranked = rows.filter((r) => !r.is_rookie).map((r, i) => ({ team_id: r.team_id, global_rank: r.global_rank + [1, 4, 0, 7, 2, 0, 11][i % 7] }));
  for (const table of ["global_rank_weekly_snapshot", "global_rank_season_start_snapshot"]) await page.route(`**/rest/v1/${table}*`, (route) => json(route, ranked));
}

async function riderRankings(page: Page) {
  const riders = rankingRiders(60);
  const stats = rankingStats(riders);
  await page.route("**/api/rankings/riders?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    return params.has("top") || params.has("rider_ids") ? route.fallback() : json(route, { data: stats.map((s) => ({ ...s, season_id: params.get("season_id") })) });
  });
  await page.route("**/rest/v1/riders?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (!isRead(route) || !(params.get("select") ?? "").includes("is_retired")) return route.fallback();
    const from = Number((route.request().headers().range ?? "").split("-")[0]) || Number(params.get("offset")) || 0;
    return json(route, from > 0 ? [] : riders);
  });
}

async function teamProfile(page: Page) {
  const riders = Array.from({ length: 24 }, (_, i) => ({ id: `p-${i}`, ...rider(i), rider_condition: null, is_academy: false, pending_team_id: null, current_production_value: null }));
  await page.route("**/rest/v1/riders**", (route) => {
    const url = decodeURIComponent(route.request().url());
    if (!isRead(route)) return route.fallback();
    if (url.includes("pending_team_id=eq.")) return json(route, []);
    return url.includes(`team_id=eq.${RIVAL_TEAM.id}`) ? json(route, riders) : route.fallback();
  });
}

const transfers = (price: number | null) => (page: Page) =>
  page.route("**/api/transfers*", (route) => json(route, isRead(route) ? buildListings(24).map((l) => (price ? { ...l, auto_accept_price: price } : l)) : []));

export interface TablePage {
  flag: string;
  url: string;
  mock?: (page: Page) => Promise<unknown>;
  flags?: Record<string, boolean>;
  standings?: boolean;
  /** Ryttere på eget hold; 50 = fuld trup, så Auktioner viser beskeden i stedet for byd-feltet. */
  riders?: number;
  /** Siden har sin egen åbner (fx Mit Hold); `on` er den nye tabels kontakt. */
  open?: (page: Page, on: boolean) => Promise<unknown>;
  /** Dagens overskrift → de kolonner, den er blevet til. */
  nowCalled?: Record<string, string[]>;
}

// Ejeren 24/12: Sælger og Til salg er skjult fra start, og Bedste rolle nu er kommet til.
// Begge kan slås til i Kolonner og står i arket (prøvet i 9329-transfers-table.spec.ts).
const HIDDEN_ON_MARKET = { sælger: [], "til salg": [] };

export const TABLES = {
  Rytterdatabasen: { flag: "rider_database", url: "/riders", nowCalled: { "#2": ["ønskeliste"] } },
  Auktioner: { flag: "auctions", url: "/auctions?tab=all", mock: auctions, nowCalled: { "højeste bud tid tilbage byd": ["højeste bud", "tid tilbage", "byd"] } },
  "Auktioner med plads i truppen": { flag: "auctions", url: "/auctions?tab=all", mock: auctions, riders: 12, nowCalled: { "højeste bud tid tilbage byd": ["højeste bud", "tid tilbage", "byd"] } },
  Ønskeliste: { flag: "watchlist", url: "/watchlist", mock: watchlist, nowCalled: { "#2": ["compare"], "#3": ["ønskeliste"] } },
  Verden: { flag: "global_rank", url: "/standings?tab=global", mock: globalRank },
  Rytterranglisten: { flag: "rider_rankings", url: "/standings?tab=riders", mock: riderRankings },
  Stilling: { flag: "standings", url: "/standings", standings: true },
  Holdprofil: { flag: "team_profile", url: `/teams/${RIVAL_TEAM.id}`, mock: teamProfile },
  Transfers: { flag: "transfers", url: "/transfers", mock: transfers(null), nowCalled: HIDDEN_ON_MARKET },
  "Mit Hold": { flag: "team", url: "/team", open: async (page, on) => { await openSquad(page, { tableSwitch: on }); await tableReady(page, on); } },
  "Transfers med auto-pris": { flag: "transfers", url: "/transfers", flags: { auto_accept_enabled: true }, mock: transfers(1_750_000), nowCalled: HIDDEN_ON_MARKET },
} as const satisfies Record<string, TablePage>;

/** Åbner en af tabellerne på dansk med den nye tabel tændt eller slukket. Små labels er tændt som i drift. */
export async function openTable(page: Page, name: keyof typeof TABLES, on: boolean) {
  const table: TablePage = TABLES[name];
  if (table.open) return table.open(page, on);
  const flags = { tanstack_table_9074: true, potential_estimate_display: true, sentence_case_8725: true, ...table.flags, [`table_${table.flag}_9329`]: on };
  await page.addInitScript(([key, value]) => {
    localStorage.setItem("cz_sentence_case_8725", "1");
    localStorage.setItem(key, value);
  }, [`cz-table-standard:${table.flag}`, on ? "1" : "0"]);
  if (table.standings) {
    await openStandings(page);
    await page.route("**/api/feature-flags*", (route) => json(route, { flags }));
  } else {
    await openRiders(page, { flags, riders: table.riders ?? 50 });
    await table.mock?.(page);
  }
  await page.goto(table.url);
  if (table.standings) await page.reload();
  await tableReady(page, on);
}

/** Venter på rækkerne og på, at bredden ligger stille. */
export async function tableReady(page: Page, on = true) {
  const target = page.locator(on ? '[data-table-engine="standard"] table' : "main table").filter({ visible: true }).last();
  await target.locator("tbody tr").nth(1).waitFor();
  // Tal og estimater hentes efter rækkerne: mål først, når tabellen har samme bredde to gange i træk.
  let width = -1;
  await expect.poll(async () => {
    const last = width;
    width = await target.evaluate((el) => el.scrollWidth);
    return width === last;
  }, { intervals: [400] }).toBe(true);
}
