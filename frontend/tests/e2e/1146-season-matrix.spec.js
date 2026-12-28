// #1146 — sæsonmatrixen (rytter × løbsdag) i Season-visningen. Targeted spec
// (verify-affected-niveau, ikke fuld suite — orkestratoren ejer e2e-slottet).
// Egen route-override for GET /api/races/selection/season (endpointet findes
// endnu ikke i den delte preview-mock, #1146 er den første forbruger) — samme
// LIFO-override-mønster som 4165-planning-load-error.spec.js.
import { test, expect } from "./e2e-base.js"; // #4248: auto-fixture for uncaught JS-fejl
import { installNetworkMocks, login, stabilizePage, corsHeaders, evidenceShotPath } from "./fixtures.js";

const ABILITIES = Object.fromEntries(
  ["climbing", "time_trial", "sprint", "punch", "endurance", "cobblestone", "acceleration",
    "recovery", "tactics", "positioning", "flat", "tempo", "durability", "aggression", "descending"]
    .map((k) => [k, 60])
);

const SEASON_MATRIX_BODY = {
  enabled: true,
  season: { id: "season-e2e-1", number: 1 },
  ownPoolId: 2,
  readOnly: false,
  races: [
    { id: "r1", name: "Grand Prix de Namur", raceClass: "Class2", stages: 1, status: "scheduled", stagesCompleted: 0,
      gameDayStart: 12, gameDayEnd: 12, restGameDays: [], sizeMin: 6, sizeMax: 6, demandVector: { sprint: 1 } },
    { id: "r2", name: "Tour des Hauts Plateaux", raceClass: "ProSeries", stages: 4, status: "scheduled", stagesCompleted: 0,
      gameDayStart: 14, gameDayEnd: 17, restGameDays: [16], sizeMin: 6, sizeMax: 6, demandVector: { climbing: 0.6, tempo: 0.4 } },
    { id: "r3", name: "Giro Veneto", raceClass: "Class1", stages: 1, status: "scheduled", stagesCompleted: 0,
      gameDayStart: 20, gameDayEnd: 20, restGameDays: [], sizeMin: 6, sizeMax: 6, demandVector: { climbing: 1 } },
  ],
  riders: [
    { id: "rider-1", name: "Ada Pedersen", primaryType: "climber", secondaryType: null, abilities: ABILITIES, injured: false },
    { id: "rider-2", name: "Bo Madsen", primaryType: "sprinter", secondaryType: null, abilities: ABILITIES, injured: false },
    { id: "rider-3", name: "Cecilie Holm", primaryType: "allrounder", secondaryType: null, abilities: ABILITIES, injured: false },
  ],
  entries: [
    { raceId: "r1", riderId: "rider-1", raceRole: "captain" },
    { raceId: "r1", riderId: "rider-2", raceRole: "helper" },
    { raceId: "r2", riderId: "rider-1", raceRole: "captain" },
  ],
  dayDates: [
    { gameDay: 12, date: "2026-07-02" },
    { gameDay: 14, date: "2026-07-04" }, { gameDay: 15, date: "2026-07-05" },
    { gameDay: 16, date: "2026-07-06" }, { gameDay: 17, date: "2026-07-07" },
    { gameDay: 20, date: "2026-07-10" },
  ],
};

// #4323-opfølgning (akse-konvertering, ejer-låst 27-28/8, spillertest-punkt 6):
// endagsløb inde i et GT-spænd (samme form som mockHandlers.js's Ocean Road
// Classic på Giro della Penisolas dag 3) — dag 15 ligger inde i r2's spænd
// (14-17) OG r4's egen (15-15). Efter akse-konverteringen bliver det to
// ADSKILTE kolonner side om side (ikke længere ét delt "hvilket løb"-valg),
// så gitteret får ÉN kolonne mere end de øvrige tests' seed. Egen body (ikke
// i SEASON_MATRIX_BODY), samme grund som før: et overlap i det DELTE seed
// ville ændre kolonnetallet og knække de andre tests' antagelser.
const MULTI_RACE_DAY_BODY = {
  ...SEASON_MATRIX_BODY,
  races: [
    ...SEASON_MATRIX_BODY.races,
    { id: "r4", name: "Ocean Road Classic", raceClass: "OtherWorldTourC", stages: 1, status: "scheduled", stagesCompleted: 0,
      gameDayStart: 15, gameDayEnd: 15, restGameDays: [], sizeMin: 6, sizeMax: 6, demandVector: { cobblestone: 0.6, punch: 0.4 } },
  ],
};

async function mockSelectionSeason(page, body = SEASON_MATRIX_BODY) {
  await page.route("**/api/races/selection/season**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return route.fulfill({ status: 200, contentType: "application/json", headers: corsHeaders(request), body: JSON.stringify(body) });
  });
}

// #5124 (ejer 1/10): mobilvisningen ligger bag stadie-flaget
// season_matrix_mobile. Beta-testerens svar fra GET /api/feature-flags.
async function mockMobileFlag(page) {
  await page.route("**/api/feature-flags**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return route.fulfill({
      status: 200, contentType: "application/json", headers: corsHeaders(request),
      body: JSON.stringify({ flags: { season_matrix_mobile: true } }),
    });
  });
}

test.describe("Sæsonmatrix (#1146)", () => {
  test.beforeEach(async ({ page }) => {
    await stabilizePage(page);
    await installNetworkMocks(page);
    await mockSelectionSeason(page);
  });

  test("gitteret viser rytter-rækker, løbsdags-kolonner og en gemt udtagelse som ét sammenhængende spænd", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await login(page);
    await page.goto("/planning?view=season");

    await expect(page.getByRole("heading", { name: "Udtagelsesmatrix" })).toBeVisible();
    await expect(page.getByTestId("season-matrix-desktop").getByText("Ada Pedersen")).toBeVisible();
    await expect(page.getByTestId("season-matrix-desktop").getByText("Bo Madsen")).toBeVisible();

    // #4217/#3470: Tour des Hauts Plateaux (gameDay 14-17, hviledag 16) er ÉT
    // sammenhængende spænd for Ada — findes som ét klikbart element med
    // rolle+løbsnavn i sin title, ikke fire separate dag-celler.
    const gtCell = page.getByTitle(/Ada Pedersen, Tour des Hauts Plateaux/);
    await expect(gtCell).toHaveCount(1);

    // Ingen ugemte ændringer endnu → "Gem plan" er ikke synlig (kontrakt #4: kun
    // ÉN gold knap, og kun når kladden reelt afviger fra serveren).
    await expect(page.getByRole("button", { name: "Gem plan" })).toHaveCount(0);

    await page.screenshot({ path: evidenceShotPath(`pr-screens/1146-season-matrix-${testInfo.project.name}.png`), fullPage: false });
  });

  test("celle-klik åbner en popover (ikke en klik-cyklus); vælger man en rolle, laves en kladde-ændring og 'Gem plan' vises", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await login(page);
    await page.goto("/planning?view=season");
    await expect(page.getByRole("heading", { name: "Udtagelsesmatrix" })).toBeVisible();

    // Cecilie Holm er ikke udtaget til Giro Veneto (r3, dag 20) — en tom, klikbar celle.
    // Dagen har kun ÉT valgbart løb, så popoveren viser løbsnavnet som header UDEN
    // en løbsvælger (kontrakt 2a).
    const emptyCell = page.getByTitle(/Cecilie Holm, Giro Veneto/);
    await expect(emptyCell).toBeVisible();
    await emptyCell.click();

    const popover = page.getByRole("dialog");
    await expect(popover).toBeVisible();
    await expect(popover.getByText("Giro Veneto")).toBeVisible();
    await expect(popover.getByRole("listbox", { name: "Hvilket løb" })).toHaveCount(0);

    // Ingen ugemte ændringer FØR et rollevalg — popoveren alene ændrer ikke kladden.
    await expect(page.getByRole("button", { name: "Gem plan" })).toHaveCount(0);

    await popover.getByRole("option", { name: "C Kaptajn" }).click();
    await expect(popover).toBeHidden(); // klik vælger OG lukker (kontrakt 2b)

    await expect(page.getByRole("button", { name: "Gem plan" })).toBeVisible();
    await expect(page.getByTitle(/Cecilie Holm, Giro Veneto: Kaptajn/)).toBeVisible();
  });

  test("flerløbs-dag (akse-konvertering, kontrakt #7): to løb der deler en kalenderdag vises som ADSKILTE kolonner — en tom celle peger entydigt på sit eget løb, ingen løbsvælger", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockSelectionSeason(page, MULTI_RACE_DAY_BODY); // LIFO-override af beforeEach's default body
    await login(page);
    await page.goto("/planning?view=season");
    await expect(page.getByRole("heading", { name: "Udtagelsesmatrix" })).toBeVisible();

    // Bo Madsen er ikke udtaget til Tour des Hauts Plateaux (r2, dag 14-17) —
    // fire ADSKILTE tomme celler, én pr. løbsdag (kontrakt #7: ingen delt
    // kolonne længere, uanset at dag 15 også dækkes af Ocean Road Classic).
    const gtEmptyCells = page.getByTitle(/Bo Madsen, Tour des Hauts Plateaux: ikke udtaget/);
    await expect(gtEmptyCells).toHaveCount(4);
    // Ocean Road Classic (r4, dag 15) er sin EGEN, adskilte tomme celle.
    const oceanEmptyCell = page.getByTitle(/Bo Madsen, Ocean Road Classic: ikke udtaget/);
    await expect(oceanEmptyCell).toHaveCount(1);

    // Klik på Ocean Road Classics egen celle åbner DENS popover direkte —
    // ingen "hvilket løb"-vælger (den er væk sammen med de delte kolonner).
    await oceanEmptyCell.click();
    const popover = page.getByRole("dialog");
    await expect(popover).toBeVisible();
    await expect(popover.getByText("Ocean Road Classic")).toBeVisible();
    await expect(popover.getByRole("listbox", { name: "Hvilket løb" })).toHaveCount(0);
    await popover.getByRole("option", { name: "C Kaptajn" }).click();

    await expect(page.getByRole("button", { name: "Gem plan" })).toBeVisible();
    // Rytteren sidder nu i Ocean Road Classic, ikke i GT'en.
    await expect(page.getByTitle(/Bo Madsen, Ocean Road Classic: Kaptajn/)).toHaveCount(1);
    await expect(page.getByTitle(/Bo Madsen, Tour des Hauts Plateaux: ikke udtaget/)).toHaveCount(4);

    // Refutations-fund (#4323, 27/8, still gyldig efter akse-konverteringen):
    // Bo sidder nu i Ocean Road Classic (dag 15), hvis spænd overlapper GT'ens
    // spænd (dag 14-17). Åbner man en GT-celle (dag 14, GT's EGEN kolonne),
    // skal GT'en vises LÅST med navngivet årsag — spillertest-punkt 2+3:
    // årsagen er popoverens HOVEDINDHOLD (samme i18n-nøgle som rytterpuljens
    // #3410-fix), ikke skjult undertekst under et forvirrende kandidat-navn.
    const gtDay14Cell = page.getByTitle(/Bo Madsen, Tour des Hauts Plateaux: ikke udtaget/).first();
    await gtDay14Cell.click();
    const lockedPopover = page.getByRole("dialog");
    await expect(lockedPopover).toBeVisible();
    await expect(lockedPopover.getByText("Låst · kører Ocean Road Classic")).toBeVisible();
    await expect(lockedPopover.getByRole("listbox", { name: "Rolle" })).toHaveCount(0);

    // Låst betyder låst: intet klik i den låste popover må ændre kladden.
    await expect(page.getByRole("button", { name: "Gem plan" })).toBeVisible();
    await expect(page.getByTitle(/Bo Madsen, Tour des Hauts Plateaux: ikke udtaget/)).toHaveCount(4);
  });

  // Flag fra (default: den generiske /api/**-fallback svarer {} paa
  // GET /api/feature-flags): den fulde tabel, praecis som foer #5124.
  test("mobil 375px (flag fra): vandret scroll + sticky rytter-kolonne, dag-kolonne-headeren har et tap-mål ≥24px", async ({ page }, testInfo) => {
    await login(page);
    await page.goto("/planning?view=season");
    await expect(page.getByRole("heading", { name: "Udtagelsesmatrix" })).toBeVisible();

    await page.setViewportSize({ width: 375, height: 812 });
    await expect(page.getByRole("heading", { name: "Udtagelsesmatrix" })).toBeVisible();
    await expect(page.getByTestId("season-matrix-mobile")).toHaveCount(0);

    // Body scroller ALDRIG vandret (hård regel) — kun gitterets egen container gør.
    const bodyOverflowX = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
    expect(bodyOverflowX).toBe(true);

    const dayHeaderButton = page.locator("thead tr:nth-child(3) button").first();
    const box = await dayHeaderButton.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(24);

    // #4323: cellepopoverens rollevalg er også tap-mål, ikke kun gitterets egne
    // celler — samme ≥24px-regel gælder.
    const emptyCell = page.getByTitle(/Cecilie Holm, Giro Veneto/);
    await emptyCell.click();
    const popover = page.getByRole("dialog");
    await expect(popover).toBeVisible();
    const roleOption = popover.getByRole("option").first();
    const roleBox = await roleOption.boundingBox();
    expect(roleBox?.height ?? 0).toBeGreaterThanOrEqual(24);

    await page.screenshot({ path: evidenceShotPath(`pr-screens/1146-season-matrix-mobile-375-${testInfo.project.name}.png`), fullPage: false });
  });

  test("beta mobil 375px: ét løb, tre løbsdage, Før/Senere og cellevalg uden vandret scroll", async ({ page }, testInfo) => {
    await mockMobileFlag(page);
    await login(page);
    await page.goto("/planning?view=season");
    await expect(page.getByRole("heading", { name: "Udtagelsesmatrix" })).toBeVisible();

    await page.setViewportSize({ width: 375, height: 812 });
    await expect(page.getByRole("heading", { name: "Udtagelsesmatrix" })).toBeVisible();

    const mobile = page.getByTestId("season-matrix-mobile");
    await expect(mobile).toBeVisible();
    await expect(page.getByTestId("season-matrix-desktop")).toBeHidden();
    await mobile.getByLabel("Løb").selectOption("r2");
    await expect(mobile.getByText("Dage 1-3 af 4")).toBeVisible();
    await expect(mobile.getByRole("button", { name: "Før" })).toBeDisabled();
    await mobile.getByRole("button", { name: "Senere" }).click();
    await expect(mobile.getByText("Dage 2-4 af 4")).toBeVisible();
    await expect(mobile.getByRole("button", { name: "Senere" })).toBeDisabled();
    await expect(mobile.getByText("Løbsdag 18", { exact: true })).toBeVisible();

    // Hele siden og selve matrixen holder sig inden for telefonens bredde.
    const bodyOverflowX = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
    expect(bodyOverflowX).toBe(true);
    const matrixOverflowX = await mobile.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    expect(matrixOverflowX).toBe(true);

    const dayHeaderButton = mobile.locator("thead button").first();
    const box = await dayHeaderButton.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(24);

    // #4323: cellepopoverens rollevalg er også tap-mål, ikke kun gitterets egne
    // celler — samme ≥24px-regel gælder.
    await mobile.getByLabel("Løb").selectOption("r3");
    const emptyCell = mobile.getByTitle(/Cecilie Holm, Giro Veneto/);
    await emptyCell.click();
    const popover = page.getByRole("dialog");
    await expect(popover).toBeVisible();
    const roleOption = popover.getByRole("option").first();
    const roleBox = await roleOption.boundingBox();
    expect(roleBox?.height ?? 0).toBeGreaterThanOrEqual(24);

    await page.screenshot({ path: evidenceShotPath(`pr-screens/5124-season-matrix-beta-mobile-375-${testInfo.project.name}.png`), fullPage: false });
  });

  test("#5124 beta mobil: overlap-løb vælger egen celle, bevarer ugemt vagt og gemmer ét samlet diff", async ({ page }) => {
    await mockSelectionSeason(page, MULTI_RACE_DAY_BODY);
    let savedChanges = null;
    await page.route("**/api/races/selection/bulk", async (route) => {
      savedChanges = route.request().postDataJSON()?.changes;
      await route.fulfill({ status: 200, contentType: "application/json", headers: corsHeaders(route.request()), body: "{}" });
    });
    await mockMobileFlag(page);
    await login(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/planning?view=season");
    const mobile = page.getByTestId("season-matrix-mobile");
    await expect(mobile).toBeVisible();
    await mobile.getByLabel("Løb").selectOption("r4");
    await expect(mobile.getByText("Løbsdag 16", { exact: true })).toBeVisible();
    await mobile.getByTitle(/Bo Madsen, Ocean Road Classic: ikke udtaget/).click();
    await page.getByRole("dialog").getByRole("option", { name: "C Kaptajn" }).click();
    await expect(mobile.getByTitle(/Bo Madsen, Ocean Road Classic: Kaptajn/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Gem plan" })).toBeVisible();
    const blockedReload = await page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(blockedReload).toBe(true);
    await page.getByRole("button", { name: "Gem plan" }).click();
    await expect.poll(() => savedChanges).not.toBeNull();
    expect(savedChanges).toHaveLength(1);
    expect(savedChanges[0].raceId).toBe("r4");
    expect(savedChanges[0].captain_id).toBe("rider-2");
  });
});
