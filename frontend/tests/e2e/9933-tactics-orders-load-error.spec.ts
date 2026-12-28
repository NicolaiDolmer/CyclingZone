// #9933: Kan holdets ordrer ikke hentes, må Taktik hverken vise standardordrer som holdets egne eller kunne
// gemme dem oven i de rigtige. En genindlæsning, der fejler, må ikke kassere kladden.
import { expect, test } from "./e2e-base.js";
import type { Locator, Page } from "@playwright/test";
import { evidenceShotPath, installNetworkMocks, json, login, raceResultsRoute, stabilizePage } from "./fixtures.js";

type Override = { stage_number: number; rider_id: string; race_role: string; effort: string };
type OrderRider = { rider_id: string; effort?: string; try_break?: boolean; leadout?: boolean };
type OrdersAnswer = "ok" | "error" | "empty" | "no-orders";

const RACE_ID = "00000000-0000-4000-8000-000000009933";
const LOAD_ERROR = "Kunne ikke hente din taktik til det her løb.";
const RIDERS = [
  { rider_id: "r1", name: "Ada Pedersen", race_role: "captain", nationality_code: "dk", rating: 61, form: 82, fatigue: 26, abandoned: false },
  { rider_id: "r2", name: "Mikkel Hansen", race_role: "helper", nationality_code: "nl", rating: 58, form: 77, fatigue: 33, abandoned: false },
];
const SAVED: { breakaway_stance: string; riders: OrderRider[] } = {
  breakaway_stance: "chase",
  riders: [{ rider_id: "r1", effort: "normal", try_break: false, leadout: false }, { rider_id: "r2", effort: "normal", try_break: true, leadout: false }],
};
const shots = process.env.CZ_TACTICS_LOAD_SHOTS;
const visible = (locator: Locator) => locator.filter({ visible: true }).first();

async function openTactics(page: Page, { answer = "ok" as OrdersAnswer, v6 = false, showsOrders = true, revisionReady = Promise.resolve() } = {}) {
  const state = { answer, puts: [] as unknown[], overrides: [] as Override[], foreign: null as Override | null, rolesFail: false };
  const race = {
    id: RACE_ID, name: "Tour des Alpes", race_type: "stage_race", race_class: "OtherWorldTourA", stages: 3, stages_completed: 1,
    edition_year: 2026, status: "active", engine_rules_revision: showsOrders ? "orders_gc_v1" : null, season: { id: "season-e2e", number: 1 }, pool_race: null,
  };
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { race_page_v6: v6, tactics_ready_7864: v6 } }));
  await page.route("**/rest/v1/races**", async (route) => {
    if (route.request().url().includes("select=engine_rules_revision")) await revisionReady; // fanens egen læsning af løbets regler
    return json(route, route.request().headers().accept?.includes("vnd.pgrst.object") ? race : [race]);
  });
  await page.route("**/rest/v1/race_results**", raceResultsRoute([
    { id: "res-1", stage_number: 1, result_type: "leader", rank: 1, rider_id: "r1", rider_name: "Ada Pedersen", team_id: "team-e2e", team_name: "E2E Team", finish_time: "+0:00" },
  ]));
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, [1, 2, 3].map((stage_number) => ({
    race_id: RACE_ID, stage_number, profile_type: "flat", finale_type: null, distance_km: 180, elevation_gain_m: 300, climbs: [], sprints: [], sectors: [], weather: null,
  }))));
  await page.route("**/rest/v1/race_stage_schedule**", (route) => json(route, []));
  await page.route(`**/api/races/${RACE_ID}/stage-roles`, (route) => {
    if (route.request().method() === "PUT") {
      if (state.foreign) { state.overrides = [state.foreign]; return json(route, { error: "stage_roles_conflict", errors: ["stage_roles_conflict"] }, 409); }
      return json(route, { ok: true });
    }
    if (state.rolesFail) return json(route, { error: "lookup_failed" }, 500);
    return json(route, {
      enabled: true, intention_enabled: true, valid_efforts: ["grupetto", "save", "normal", "protect", "all_out"],
      stages_completed: 1, stage_count: 3, riders: RIDERS, overrides: state.overrides, role_scope_choice: false,
    });
  });
  await page.route(`**/api/races/${RACE_ID}/team-orders**`, (route) => {
    if (route.request().method() === "PUT") { state.puts.push(route.request().postDataJSON()); return json(route, { ok: true }); }
    if (state.answer === "error") return json(route, { error: "lookup_failed" }, 500);
    if (state.answer === "empty") return json(route, null);
    const body = {
      stage_count: 3, stages_completed: 1, riders: RIDERS, stage_plan_enabled: false,
      stages: [1, 2, 3].map((n) => ({ stage_number: n, locked: n === 1, scheduled_at: null })),
    };
    return json(route, state.answer === "no-orders" ? body : { ...body, orders: [{ stage_number: 2, ...SAVED }] });
  });
  if (shots) await page.setViewportSize({ width: (page.viewportSize()?.width ?? 1280) < 768 ? 390 : 1440, height: 900 });
  await login(page);
  await page.goto(`/races/${RACE_ID}?stage=2&tab=tactics`);
  return state;
}

const saveButtons = (page: Page) => page.getByRole("button", { name: /^Gem (etape|taktik)/ });

for (const v6 of [false, true]) {
  for (const answer of ["error", "empty", "no-orders"] as const) {
    test(`taktik (#9933): ordrerne kan ikke hentes (${answer}, ${v6 ? "løbssiden v6" : "klassisk side"}): fejlen vises, og intet kan gemmes`, async ({ page }) => {
      const state = await openTactics(page, { answer, v6 });
      const message = page.getByText(LOAD_ERROR, { exact: true }).filter({ visible: true });
      if (shots) {
        await expect(page.getByTestId("race-tactics-tab").or(message).filter({ visible: true }).first()).toBeVisible();
        const view = (page.viewportSize()?.width ?? 0) < 768 ? "telefon" : "computer";
        await page.screenshot({ path: evidenceShotPath(`pr-screens/taktik-hentefejl/${shots}-${v6 ? "v6" : "klassisk"}-${view}.png`), scale: "css" });
      }
      await expect(message).toHaveCount(1);
      await expect(saveButtons(page), "standardordrer må ikke kunne gemmes oven i de rigtige").toHaveCount(0);

      state.answer = "ok";
      await visible(page.getByRole("button", { name: "Prøv igen", exact: true })).click();
      await expect(visible(page.getByTestId("race-tactics-tab"))).toBeVisible();
      await expect(message).toHaveCount(0);
      expect(state.puts, "intet er sendt").toHaveLength(0);
    });
  }
}

/** Et rollegem, der ender i konflikt med et andet vindue. Klassisk side; svarer med det, prøverne spørger til. */
async function reachConflict(page: Page, state: Awaited<ReturnType<typeof openTactics>>) {
  const panel = visible(page.getByTestId("race-tactics-tab"));
  await visible(panel.getByRole("button", { name: "Sæt intention" })).click();
  await visible(panel.getByRole("button", { name: /^Alt ud/ })).click();
  state.foreign = { stage_number: 2, rider_id: "r1", race_role: "captain", effort: "save" };
  await visible(panel.getByRole("button", { name: "Gem etape 2" })).click();
  const loadNew = () => visible(panel.getByRole("button", { name: "Hent den nye", exact: true }));
  await expect(loadNew(), "konflikten er læst færdig").toBeVisible();
  return {
    loadNew,
    keepMine: () => visible(panel.getByRole("button", { name: "Behold mine", exact: true })),
    draft: panel.getByText("Alt ud", { exact: true }).filter({ visible: true }),
    message: panel.getByText(LOAD_ERROR, { exact: true }).filter({ visible: true }),
  };
}

test("taktik (#9933): fejler genindlæsningen efter en konflikt, står kladden og valgene der stadig", async ({ page }) => {
  const state = await openTactics(page);
  const breakFor = () => visible(page.getByTestId("race-tactics-tab").getByRole("button", { name: "Mikkel Hansen forsøger at komme med i udbruddet" }));
  await expect(breakFor(), "den gemte ordre vises").toHaveAttribute("aria-pressed", "true");
  await breakFor().click();
  const { loadNew, keepMine, draft, message } = await reachConflict(page, state);

  state.answer = "error";
  await loadNew().click();
  await expect(message).toHaveCount(1);
  await expect(breakFor(), "ordrekladden står").toHaveAttribute("aria-pressed", "false");
  await expect(draft, "intentionen står").not.toHaveCount(0);
  await expect(keepMine()).toBeEnabled();

  state.answer = "ok";
  await loadNew().click();
  await expect(breakFor(), "nu er den nye udgave hentet").toHaveAttribute("aria-pressed", "true");
  await expect(message).toHaveCount(0);
  await expect(draft).toHaveCount(0);
  expect(state.puts, "ingen ordre er sendt undervejs").toHaveLength(0);
});

test("taktik (#9933): på løbssiden v6 står kladden også, når genindlæsningen efter en konflikt fejler", async ({ page }) => {
  const state = await openTactics(page, { v6: true });
  const phone = (page.viewportSize()?.width ?? 1280) < 768;
  const panel = page.locator('[data-race-page-version="v6"]').getByTestId("race-tactics-tab");
  await expect(panel).toBeVisible();
  if (phone) await panel.locator("[data-tactics-phone-rider=r1] button[aria-haspopup=dialog]").click();
  const row = phone ? page.getByTestId("tactics-phone-rider-sheet") : panel.locator("[data-tactics-rider=r1]").filter({ visible: true });
  const hard = () => visible(row.getByRole("group", { name: /Indsats for/ }).getByRole("button", { name: /^Hård/ }));
  await hard().click();
  await expect(hard()).toHaveAttribute("aria-pressed", "true");
  state.foreign = { stage_number: 2, rider_id: "r1", race_role: "captain", effort: "save" };
  await visible((phone ? row : panel).getByRole("button", { name: /^Gem etape 2/ })).click();
  const scope = phone ? row : panel; // på telefon dækker rytterens ark siden
  const loadNew = () => visible(scope.getByRole("button", { name: "Hent den nye", exact: true }));
  await expect(loadNew()).toBeVisible();

  state.answer = "error";
  await loadNew().click();
  await expect(visible(scope.getByText(LOAD_ERROR, { exact: true }))).toBeVisible();
  await expect(hard(), "kladden står").toHaveAttribute("aria-pressed", "true");
  expect(state.puts, "ingen ordre er sendt").toHaveLength(0);

  state.answer = "ok";
  await loadNew().click();
  await expect(hard(), "nu er den nye udgave hentet").toHaveAttribute("aria-pressed", "false");
});

test("taktik (#9933): et løb uden ordrer på siden kræver dem ikke, og kladden overlever en fejlet hentning", async ({ page }) => {
  const state = await openTactics(page, { answer: "error", showsOrders: false });
  const { loadNew, draft, message } = await reachConflict(page, state);

  state.rolesFail = true;
  await loadNew().click();
  await expect(message).toHaveCount(1);
  await expect(draft, "kladden står").not.toHaveCount(0);

  state.rolesFail = false;
  await loadNew().click();
  await expect(draft, "rollerne er hentet, selv om ordrerne stadig fejler").toHaveCount(0);
  await expect(message).toHaveCount(0);
  expect(state.puts).toHaveLength(0);
});

test("taktik (#9933): kan ordrerne ikke hentes, begynder ingen kladde, før siden ved, om løbet viser dem", async ({ page }) => {
  let answerRevision = () => {};
  const revisionReady = new Promise<void>((done) => { answerRevision = done; });
  const ordersFailed = page.waitForResponse((r) => r.url().includes("/team-orders") && r.status() === 500);
  await openTactics(page, { answer: "error", revisionReady });
  await ordersFailed;
  await page.waitForTimeout(500); // siden når at tegne sit svar
  await expect(page.getByTestId("race-tactics-tab").filter({ visible: true })).toHaveCount(0);
  answerRevision();
  await expect(visible(page.getByText(LOAD_ERROR, { exact: true }))).toBeVisible();
});
