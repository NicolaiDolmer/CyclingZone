import { expect, test } from "./e2e-base.js";
import { ACTIVE_SEASON, installNetworkMocks, json, login, RIDERS, stabilizePage, TEST_TEAM } from "./fixtures.js";

// #9785: sæsonskiftet slipper også ungdomsryttere uden kontrakt fri (#5864), så forsiden skal tælle dem med.
// Fanen Kontrakter, som rækken åbner, viser alle trupper.
const rider = (id: string, squad: "senior" | "u23" | "junior", expires: boolean, sold = false) => ({
  ...RIDERS[0], id, squad, is_academy: squad !== "senior", is_retired: false, pending_team_id: sold ? "another-team" : null,
  contract_end_season: ACTIVE_SEASON.season_number + (expires ? 0 : 2),
});
const ROSTER = [
  rider("s1", "senior", true), rider("s2", "senior", true), rider("solgt", "senior", true, true),
  ...["s3", "s4", "s5", "s6", "s7"].map((id) => rider(id, "senior", false)),
  rider("u1", "u23", true), rider("j1", "junior", true), rider("j2", "junior", true), rider("j3", "junior", false),
];

test("forsiden tæller kontrakter i alle trupper, men kun førsteholdet i holdets størrelse (#9785)", async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
  await page.route("**/rest/v1/riders?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("team_id") !== `eq.${TEST_TEAM.id}` || !query.get("select")?.includes("contract_end_season")) return route.fallback();
    // Svar som databasen: et filter i opslaget fjerner rækkerne.
    return json(route, ROSTER.filter((r) => query.get("is_academy") !== "eq.false" || !r.is_academy));
  });
  await login(page);
  await page.goto("/dashboard");
  const card = page.locator('[data-dashboard-card="nextActions"]');
  await expect(card.getByRole("link", { name: "5 rytteres kontrakter udløber ved sæsonskiftet" })).toBeVisible();
  // Kun førsteholdet tæller i holdets størrelse: otte af de tolv.
  await expect(page.getByText("Division 2 · 8 ryttere")).toBeVisible();
});
