import { test, expect } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage, TEST_TEAM } from "./fixtures.js";
import { clubMockRoute } from "../../src/preview/clubMock.js";

// #8389: teksterne til Klub og Sponsorer hentes først, når fladen åbnes, ikke i
// første indlæsning. Prøven holder dem tilbage, mens sidens data ER kommet, og
// kræver at spilleren ser loaderen og aldrig rå nøgler ("page.title").
const RAW_KEY = /(^|\s)(page|tabs|empty|finance|tracks|facilities|effect|staff|error)\.[a-zA-Z_]+(\.[a-zA-Z_]+)*/;

const TEAM_PROFILE = {
  staff: [],
  facilities: [{ track: "training", tier: 2, effectLive: true, effectiveBonus: 0.02, staff: null }],
};
const CONTRACT = {
  contract: { sponsor_name: "Alta Cycles", guaranteed_base: 544000, per_race_day_rate: 2400, length_seasons: 2, start_season: 1, bonus_clauses: [] },
  season: { number: 2, stagesTotal: 84, transactions: [] },
};

const CASES = [
  { name: "Klub", ns: "klub", path: "/klub", data: "**/api/club/facilities*", text: /^Klub$/i },
  { name: "the club tab on a team page", ns: "klub", path: `/teams/${TEST_TEAM.id}?tab=club`, data: "**/api/teams/*/public-profile*", text: /^Tier 2 \/ 5$/ },
  { name: "the sponsor tab on Finance", ns: "sponsor", path: "/finance?tab=sponsors", data: "**/api/sponsor/contract*", text: /Alta Cycles/ },
  { name: "Sponsors", ns: "sponsor", path: "/sponsors", data: null, text: /^Sponsorer$/i },
];

for (const { name, ns, path, data, text } of CASES) {
  test(`${name} never shows raw keys while its copy is pending (#8389)`, async ({ page }) => {
    await stabilizePage(page);
    await installNetworkMocks(page);
    await page.route(/\/api\/(club|staff)\//, async (route) => {
      const request = route.request();
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
      const url = new URL(request.url());
      const res = clubMockRoute(request.method(), url.pathname, url.search, null);
      return res ? json(route, res.body) : route.fallback();
    });
    await page.route("**/api/teams/*/public-profile*", (route) => json(route, TEAM_PROFILE));
    await page.route("**/api/sponsor/contract*", (route) => json(route, CONTRACT));
    await login(page);

    let requested = false;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    await page.route(`**/locales/*/${ns}.json*`, async (route) => {
      requested = true;
      await pending;
      await route.fallback();
    });
    // Data hentes samtidig med teksten, ikke bagefter.
    const dataArrived = data ? page.waitForResponse(data) : null;
    const main = page.getByRole("main");
    try {
      await page.goto(path, { waitUntil: "domcontentloaded" });
      await expect.poll(() => requested).toBe(true);
      await dataArrived;
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      expect(await main.innerText()).not.toMatch(RAW_KEY);
      await expect(main.getByText(text)).toHaveCount(0);
    } finally {
      release();
    }
    await expect(main.getByText(text).first()).toBeVisible();
    expect(await main.innerText()).not.toMatch(RAW_KEY);
  });
}
