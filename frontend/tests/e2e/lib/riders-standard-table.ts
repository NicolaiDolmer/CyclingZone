import type { Page } from "@playwright/test";
import { corsHeaders, installNetworkMocks, json, login, TEST_TEAM, TEST_USER } from "../fixtures.js";

// #9329 · Rytterdatabasen med opdigtede ryttere og den færdige tabels egen kontakt.
// Navne og tal er testdata; ingen ryttere fra spillet.

const ABILITIES = [
  "climbing", "time_trial", "prolog", "flat", "tempo", "sprint", "acceleration", "punch",
  "endurance", "recovery", "durability", "descending", "cobblestone", "positioning", "aggression", "tactics",
];
const FIRST = ["Alfa", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel", "India", "Juliett"];
const LAST = ["Testesen", "Prøvdahl", "Eksempelgaard", "Van der Testenberghe", "Demo"];
const NATIONS = ["dk", "fr", "es", "nl", "be", "no"];
const ROLES = ["sprinter", "climber", "rouleur", "time_trialist", "puncheur"];

export function testRiders(count: number) {
  return Array.from({ length: count }, (_, i) => {
    const team = i % 4 === 0 ? { id: TEST_TEAM.id, name: TEST_TEAM.name } : i % 3 === 0 ? { id: `team-${i % 5}`, name: `Prøvehold ${i % 5}` } : null;
    const abilities = Object.fromEntries(ABILITIES.map((key, n) => [key, 20 + ((i * 7 + n * 11) % 60)]));
    return {
      id: `test-rider-${i}`,
      firstname: FIRST[i % FIRST.length],
      lastname: `${LAST[i % LAST.length]}${i >= 50 ? ` ${i}` : ""}`,
      nationality_code: NATIONS[i % NATIONS.length],
      birthdate: `${1994 + (i % 13)}-04-12`,
      base_value: 4_000_000 - i * 37_000,
      market_value: 4_000_000 - i * 37_000,
      salary: 120_000 - i * 900,
      contract_length: 2,
      contract_end_season: 3,
      is_u25: i % 3 === 0,
      popularity: i % 90,
      primary_type: ROLES[i % ROLES.length],
      secondary_type: i % 2 ? ROLES[(i + 2) % ROLES.length] : null,
      team_id: team?.id ?? null,
      team,
      rider_derived_abilities: abilities,
      ...abilities,
    };
  });
}

export interface StandardTableSetup {
  flags?: Record<string, boolean>;
  prefs?: Record<string, string>;
  riders?: number;
  lang?: string;
  /** Enheden har set kontakten før (standard). */
  returning?: boolean;
  analytics?: boolean;
  /** Kontoens valg kan ikke hentes eller gemmes; prøven kan ændre det undervejs. */
  down?: { get?: boolean; put?: boolean };
}

/** Sætter mocks op og logger ind. Returnerer kontoens valg, som siden gemmer dem. */
export async function openRiders(page: Page, { flags = {}, prefs = {}, riders = 50, lang = "da", returning = true, analytics = false, down = {} }: StandardTableSetup = {}, path = "/riders") {
  const account: { prefs: Record<string, string>; puts: Record<string, string>[]; down: { get?: boolean; put?: boolean } } = { prefs: { ...prefs }, puts: [], down: { ...down } };
  const list = testRiders(riders);
  await installNetworkMocks(page);
  await page.route(/\/rest\/v1\/(riders|rider_database\w*)\?/, (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    const params = new URL(request.url()).searchParams;
    const ids = params.get("id")?.match(/^in\.\((.*)\)$/)?.[1]?.split(",").map((id) => id.replaceAll('"', ""));
    // Spillets navnesøgning (applyNameSearch) sender bogstavklasser: \m[aàá…][l…]. Det første bogstav i hver er søgeordet.
    const pattern = (params.get("or") ?? "").match(/firstname\.imatch\.(?:"?)\\+m((?:\[[^\]]+\]|[^,)"])+)/)?.[1];
    const name = pattern?.replace(/\[(.)[^\]]*\]/g, "$1").toLowerCase();
    const rows = list.filter((r) => (!ids || ids.includes(r.id)) && (!name || `${r.firstname} ${r.lastname}`.toLowerCase().includes(name)));
    if ((request.headers().accept ?? "").includes("vnd.pgrst.object")) return json(route, rows[0] ?? {});
    return route.fulfill({
      status: 200,
      headers: { ...corsHeaders(request), "content-type": "application/json", "content-range": `0-${Math.max(0, rows.length - 1)}/${rows.length}` },
      body: JSON.stringify(rows),
    });
  });
  await page.route("**/api/feature-flags*", (route) => json(route, { flags }));
  await page.route("**/api/me/ui-prefs", (route) => {
    const request = route.request();
    if (request.method() === "PUT" ? account.down.put : account.down.get) return route.fulfill({ status: 503, json: { error: "down" } });
    if (request.method() === "PUT") {
      const body = request.postDataJSON().prefs as Record<string, string>;
      account.puts.push(body);
      account.prefs = { ...account.prefs, ...body };
      return json(route, { ok: true, prefs: account.prefs, available: true });
    }
    return json(route, { prefs: account.prefs, available: true });
  });
  await page.route("**/api/scouting/estimates", (route) => {
    const ids: string[] = route.request().postDataJSON()?.riderIds ?? [];
    return json(route, {
      teamId: TEST_TEAM.id,
      maxLevel: 3,
      estimates: Object.fromEntries(ids.map((id, i) => [id, i % 4 === 0 ? { lo: 4, hi: 4, level: 3 } : { hidden: true, level: 0 }])),
    });
  });
  await page.addInitScript((code) => localStorage.setItem("cz_lang", code), "da");
  // Et gentaget besøg: enheden husker, at tabellens egen kontakt er tændt.
  if (flags.table_rider_database_9329 && returning) {
    await page.addInitScript(() => localStorage.setItem("cz-table-standard:rider_database", "1"));
  }
  // Samtykkebjælken ville dække knapperne nederst i kolonnearket.
  await page.addInitScript((allowed) =>
    localStorage.setItem("cz_consent_v1", JSON.stringify({ version: 1, necessary: true, analytics: allowed, marketing: false, decidedAt: "2026-01-01T00:00:00.000Z" })), analytics);
  await login(page);
  if (lang !== "da") await page.addInitScript((code) => localStorage.setItem("cz_lang", code), lang);
  await page.goto(path);
  await page.getByTestId("table-title-bar").first().waitFor();
  await page.getByRole("link", { name: /Testesen/ }).filter({ visible: true }).first().waitFor();
  return account;
}

export const STANDARD_ON = { table_rider_database_9329: true, tanstack_table_9074: true, potential_estimate_display: false };
export { TEST_USER };
