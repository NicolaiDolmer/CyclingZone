// #9329 · Opdigtet trup til Mit holds tabel: prøven (9329-squad-table-standard.spec.ts)
// og billederne (9329-squad-table.shots.ts) bruger den samme. Ingen rigtige ryttere.
import type { Page, Route } from "@playwright/test";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage, RIDERS, TEST_TEAM } from "./fixtures.js";
import { wantsObject } from "../../src/preview/mockHandlers.js";
import { ABILITY_KEYS } from "../../src/lib/generated/abilityRegistry.js";

const FIRST = ["Asta", "Bo", "Carl", "Dan", "Erik", "Finn", "Gorm", "Hans", "Ivar", "Jens"];
const LAST = ["Alfa", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf"];
const ROLES = ["gc", "brostensrytter", "tt", "climber", "sprinter", "puncheur", "rouleur"];
const WORDS = [12, 35, 55, 75, 95];

/** Prøvens faste tidspunkt; openSquad sætter browserens ur til det samme. */
const NOW = Date.parse("2026-12-20T14:00:00Z");
const INJURED_UNTIL = new Date(NOW + 9 * 86_400_000).toISOString().slice(0, 10);

type SquadRow = Record<string, unknown> & { id: string; firstname: string; lastname: string };

function rider(i: number, over: Record<string, unknown> = {}): SquadRow {
  return {
    id: `sq-rider-${i}`,
    // Også et langt navn (22 tegn), der stadig skal stå helt og på én linje. Et endnu
    // længere (30 tegn) er på vej ind og ses under Næste sæson.
    firstname: i === 5 ? "Bonaventure" : FIRST[i % FIRST.length],
    lastname: i === 5 ? "Zeremariam" : `${LAST[i % LAST.length]}sen`,
    birthdate: `${1991 + (i % 9)}-03-0${1 + (i % 9)}`,
    nationality_code: ["dk", "se", "no", "nl", "fr", "it", "es"][i % 7],
    team_id: TEST_TEAM.id, pending_team_id: null, is_academy: false, squad: "senior", is_retired: false, is_u25: false,
    base_value: 2_400_000 - i * 70_000, market_value: 2_400_000 - i * 70_000, prize_earnings_bonus: 0, current_production_value: null,
    salary: 240_000 - i * 7_000,
    // Sæson 1 er den aktive i mocken: to kontrakter udløber.
    contract_length: 2, contract_end_season: i === 2 || i === 9 ? 1 : 2 + (i % 4),
    popularity: WORDS[i % 5], reputation: WORDS[i % 5],
    primary_type: ROLES[i % 7], secondary_type: i % 3 === 2 ? null : ROLES[(i + 3) % 7],
    best_role: ROLES[(i + 1) % 7], best_role_rating: 78 - i,
    rider_derived_abilities: {
      ...Object.fromEntries(ABILITY_KEYS.map((key: string, n: number) => [key, 34 + ((i * 7 + n * 11) % 58)])),
      // Én klar etapeløbsrytter: det længste rollenavn på dansk skal med i breddeprøverne.
      ...(i === 2 ? { time_trial: 64 } : {}),
    },
    rider_condition: null,
    ...over,
  };
}

/** 20 seniorer, 3 U23 og 2 juniorer; nr. 3 er på vej ud, og én er på vej ind. */
export const SQUAD: SquadRow[] = [
  ...Array.from({ length: 20 }, (_, i) => rider(i, i === 3 ? { pending_team_id: "team-other" } : i === 9 ? { rider_condition: { injured_until: INJURED_UNTIL } } : {})),
  ...Array.from({ length: 3 }, (_, i) => rider(20 + i, { is_academy: true, squad: "u23", is_u25: true, birthdate: `200${4 + i}-05-02` })),
  ...Array.from({ length: 2 }, (_, i) => rider(23 + i, { is_academy: true, squad: "junior", is_u25: true, birthdate: `2008-05-0${2 + i}` })),
];
export const INCOMING: SquadRow[] = [rider(40, { firstname: "Bonaventure Alexander", lastname: "Kommende", team_id: "team-other", pending_team_id: TEST_TEAM.id })];
/** Tre mærker på én rytter: skadet, 35+ og udløb. */
export const THREE_MARKS = SQUAD[9];
export const LISTED = SQUAD[1];
export const ON_AUCTION = SQUAD[4];
/** Med `leaving`: frigivelsen venter på et etapeløb, og en anden rytters kontrakt er udløbet. */
export const LEAVING = SQUAD[6];
export const EXPIRED = SQUAD[7];
export const LEAVING_RACE = "Tour of the Alps";
export const ASKING_PRICE = 1_250_000;
export const CURRENT_BID = 980_000;

const ALL = [...SQUAD, ...INCOMING];
const estimates = Object.fromEntries(ALL.map((r, i) => [r.id, {
  level: 3,
  potentialView: { hidden: false, value: 88 - i, certainty: ["unsure", "fair", "sure"][i % 3], previousValue: null, previousCertainty: null, changedAt: null },
  prognosisView: { hidden: false, value: 86 - i },
}]));

function preflight(route: Route): boolean {
  if (route.request().method() !== "OPTIONS") return false;
  void route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
  return true;
}

export interface SquadOptions {
  /** `table_team_9329`. */
  tableSwitch: boolean;
  /** `tanstack_table_9074`, som er den tabel, Trup har i dag, når den er tændt. */
  shared?: boolean;
  lang?: string;
  leaving?: boolean;
  /** Ryttere, hvis kontrakt også udløber i denne sæson. */
  expiring?: string[];
  /** Kontoens gemte valg, fx { table_column_order_team: "value,rating" }. */
  prefs?: Record<string, string>;
}

/** Ruterne for truppen, med de kontakter og den visning, spillerne har i dag. */
export async function installSquad(page: Page, { tableSwitch, shared = true, leaving = false, expiring = [], prefs = {} }: SquadOptions): Promise<{ saved: Record<string, string> }> {
  const saved: Record<string, string> = { ...prefs };
  const flags = { tanstack_table_9074: shared, sentence_case_8725: true, table_team_9329: tableSwitch };
  const on = (glob: string, answer: (route: Route) => unknown) => page.route(glob, (route) => (preflight(route) ? undefined : answer(route)));
  await on("**/api/feature-flags**", (route) => json(route, { flags, ...flags }));
  await on("**/api/display-flags", (route) => json(route, { rider_best_role_display: true, youth_squad_pages: true, rider_reputation_enabled: true }));
  await on("**/api/scouting/estimates**", (route) => json(route, { teamId: TEST_TEAM.id, maxLevel: 3, estimates }));
  await on("**/api/youth-squads", (route) => json(route, {
    seasonNumber: 1,
    squads: Object.fromEntries(["u23", "junior"].map((squad) => [squad, { riderIds: SQUAD.filter((r) => r.squad === squad).map((r) => r.id) }])),
    caps: { u23: 30, junior: 30 },
  }));
  if (leaving) await on("**/api/me/pending-releases", (route) => json(route, [{ riderId: LEAVING.id, raceId: "race-1", raceName: LEAVING_RACE }]));
  await on("**/api/me/ui-prefs", (route) => {
    if (route.request().method() === "GET") return json(route, { prefs: saved, available: true });
    const body = (route.request().postDataJSON() ?? {}) as Record<string, any>;
    Object.assign(saved, body.prefs ?? (body.key ? { [body.key]: body.value } : {}));
    return json(route, { prefs: saved, available: true });
  });
  await on("**/rest/v1/transfer_listings*", (route) => json(route, [{ id: "listing-1", rider_id: LISTED.id, asking_price: ASKING_PRICE, status: "open" }]));
  await on("**/rest/v1/auctions**", (route) => (route.request().url().includes("current_bidder_id=eq.")
    ? json(route, [])
    : json(route, [{ id: "auction-1", rider_id: ON_AUCTION.id, current_price: CURRENT_BID, calculated_end: new Date(NOW + 5 * 3_600_000).toISOString(), status: "active", is_flash: false }])));
  await on("**/rest/v1/riders**", (route) => {
    const url = decodeURIComponent(route.request().url());
    const rows = url.includes("pending_team_id=eq.") ? INCOMING : url.includes(`team_id=eq.${TEST_TEAM.id}`) ? SQUAD.map((r) => (leaving && r === EXPIRED ? { ...r, contract_end_season: 0 } : expiring.includes(r.id) ? { ...r, contract_end_season: 1 } : r)) : RIDERS;
    return json(route, wantsObject(route.request().headers().accept || "") ? (rows[0] || {}) : rows);
  });
  return { saved };
}

export async function openSquad(page: Page, options: SquadOptions): Promise<{ saved: Record<string, string> }> {
  await page.clock.setFixedTime(new Date(NOW));
  await stabilizePage(page);
  await installNetworkMocks(page);
  const state = await installSquad(page, options);
  // Et husket "tændt" vælger tabellen, før rækkerne tegnes, som ved spillerens andet besøg.
  if (options.tableSwitch) await page.addInitScript(() => localStorage.setItem("cz-table-standard:team", "1"));
  if (options.shared !== false) await page.addInitScript(() => localStorage.setItem("cz-tanstack-table-9074", "1"));
  if (options.lang) await page.addInitScript((l: string) => sessionStorage.setItem("e2e_lang", l), options.lang);
  await login(page);
  await page.goto("/team");
  await page.locator("main table tbody tr").nth(SQUAD.length - 1).waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  return state;
}
