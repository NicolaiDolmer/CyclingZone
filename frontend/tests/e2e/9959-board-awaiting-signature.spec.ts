import { expect, test } from "./e2e-base.js";
import { installBoardStatusMock, installNetworkMocks, json, login, makeBoardStatus, stabilizePage } from "./fixtures.js";

// #9959: mens årsmødet er åbent, siger bestyrelseskortet at planen venter på underskrift
// og viser ikke den gamle plans dom. Uden åbent årsmøde er kortet uændret.
// Browserens ur står stille, og fristen regnes ud fra samme tidspunkt (AGENTS 16).
const NOW = new Date("2026-12-27T12:00:00Z");

const category = (key: string, label: string, score_pct: number) => ({ key, label, score: score_pct / 100, score_pct });
const EXPIRED_STATUS = makeBoardStatus({
  plans: {
    "5yr": null,
    "3yr": null,
    "1yr": {
      board: { satisfaction: 72, focus: "balanced", budget_modifier: 1.1, negotiation_status: "pending", current_goals: [] },
      plan_duration: 1,
      snapshots: [],
      is_expired: true,
      outlook: {
        feedback: { headline_key: "feedback.expired.headline", summary_key: "feedback.expired.summary", signal_hints: [] },
        score_breakdown: { categories: {
          results: category("results", "Resultater", 0), economy: category("economy", "Økonomi", 100),
          identity: category("identity", "Identitet", 100), ranking: category("ranking", "Rangering", 60),
        } },
      },
      request_options: [],
    },
  },
});

async function openDashboard(page: any, meeting: unknown) {
  await page.clock.setFixedTime(NOW);
  await installNetworkMocks(page);
  await stabilizePage(page);
  await installBoardStatusMock(page, EXPIRED_STATUS);
  await page.route("**/api/board/meeting", (route: any) => (route.request().method() === "GET" ? json(route, meeting) : route.fallback()));
  await login(page);
  return page.locator('[data-dashboard-card="board"]');
}

test("åbent årsmøde: planen venter på underskrift, og de gamle tal er skjult (#9959)", async ({ page }) => {
  const deadlineAt = new Date(NOW.getTime() + 4.5 * 24 * 60 * 60 * 1000).toISOString();
  const card = await openDashboard(page, { available: true, mandate: { id: "m1", seasonNumber: 7, deadlineAt } });
  await expect(card.getByText("Planen for sæson 7 venter på din underskrift")).toBeVisible();
  await expect(card.getByText("Årsmødet er åbent. Du har 5 dage til at svare.")).toBeVisible();
  await expect(card.getByText("Planen er udløbet")).toHaveCount(0);
  await expect(card.getByText("Rangering")).toHaveCount(0);
  await expect(card.getByText("Tilfredshed")).toBeVisible();
  await expect(page.getByText("Bestyrelsen har foreslået planen for sæson 7.")).toBeVisible();
});

test("intet åbent årsmøde: kortet er som før (#9959)", async ({ page }) => {
  const card = await openDashboard(page, { available: false, reason: "signed" });
  await expect(card.getByText("Planen er udløbet")).toBeVisible();
  await expect(card.getByText("Rangering")).toBeVisible();
  await expect(card.locator("[data-board-awaiting-signature]")).toHaveCount(0);
});
