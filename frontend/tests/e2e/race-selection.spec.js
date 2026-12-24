// #1307: holdudtagelses-flow — vælg 6, sæt kaptajn, gem.
//
// Testen mocker:
//   - Supabase REST-laget (races + race_results) så RaceDetailPage loader et
//     "scheduled" løb og renderer RaceSelectionPanel.
//   - GET /api/races/:id/selection så panelet henter rytterliste + størrelsesgrænser.
//   - PUT /api/races/:id/selection: fanger request-body og asserterer rider_ids +
//     captain_id (fuld trup i basis-testen, delvis trup i #4295-testene nederst).
//
// Mønster følger race-detail.spec.js: stabilizePage → installNetworkMocks →
// spec-specifikke overrides (LIFO, senest registrerede matcher først) → login → goto.
import { test, expect } from "./e2e-base.js";
import {
  installNetworkMocks,
  login,
  stabilizePage,
  json,
  corsHeaders,
} from "./fixtures.js";

const RACE_ID = "00000000-0000-4000-8000-000000001307";

const SCHEDULED_RACE = {
  id: RACE_ID,
  name: "E2E Classic",
  race_type: "single",
  race_class: "ProSeries",
  stages: 1,
  edition_year: 2026,
  status: "scheduled",
  season: { id: "season-e2e", number: 1 },
  pool_race: null,
};

// 9 ryttere — rider-8 (index 8) er skadet.
const SELECTION_RIDERS = Array.from({ length: 9 }, (_, i) => ({
  id: `sel-r${i}`,
  name: `Rider ${i}`,
  suitability: 70 - i,
  form: 55,
  fatigue: 10,
  injured: i === 8,
}));

for (const loseResponse of [false, true]) {
test(loseResponse ? "manager ser gemt efter mistet svar på udtagelsen" : "manager kan udtage hold og gemme", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);

  const phase = process.env.CZ_8714_PHASE === "before" ? "before" : "after";
  const measureSave = Boolean(process.env.CZ_8714_PHASE) && !loseResponse;
  if (measureSave) await page.setViewportSize({ width: 1440, height: 950 });
  if (measureSave) await page.setViewportSize({ width: 1440, height: 950 });

  // Override races-tabellen så RaceDetailPage finder SCHEDULED_RACE.
  // Følger race-detail.spec.js: registreres efter installNetworkMocks → vinder (LIFO).
  await page.route("**/rest/v1/races**", (route) => {
    const wantsObject = (route.request().headers().accept || "").includes(
      "vnd.pgrst.object"
    );
    return json(route, wantsObject ? SCHEDULED_RACE : [SCHEDULED_RACE]);
  });

  // race_results er tom — det er et scheduleret løb, ingen resultater endnu.
  await page.route("**/rest/v1/race_results**", (route) =>
    json(route, [])
  );

  // Stash PUT-body så vi kan assertere payload efter klikket.
  let capturedBody = null;
  let putCalls = 0;
  let readsAfterWrite = 0;

  // Override GET + PUT på selection-endpointet.
  // Registreres EFTER installNetworkMocks → matcher FØR fixtures' generiske **/api/** handler.
  await page.route(`**/api/races/${RACE_ID}/selection`, async (route) => {
    const request = route.request();

    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }

    if (request.method() === "PUT") {
      putCalls++;
      try {
        capturedBody = JSON.parse(request.postData() || "{}");
      } catch {
        capturedBody = {};
      }
      if (loseResponse) return route.abort("failed");
      if (measureSave) await new Promise((resolve) => setTimeout(resolve, 900));
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: corsHeaders(request),
        body: JSON.stringify({ ok: true }),
      });
    }

    if (capturedBody) readsAfterWrite++;
    // The server saved the write even when the client missed its response.
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: corsHeaders(request),
      body: JSON.stringify({
        enabled: true,
        race: SCHEDULED_RACE,
        size: { min: 6, max: 8 },
        selection: capturedBody ? { ...capturedBody, is_auto_filled: false } : null,
        riders: SELECTION_RIDERS,
        availableCount: 8,
      }),
    });
  });

  await login(page);
  await page.goto(`/races/${RACE_ID}`);

  // #4613: løbssiden er T3 (hero + faner), og siden åbner på Overblik.
  // Holdudtagelsen bor i Hold-fanen.
  await page.getByRole("tab", { name: "Hold" }).click();

  // Panelet loader og er synligt.
  const panel = page.getByTestId("race-selection-panel");
  await expect(panel).toBeVisible();

  // Skadet rytter (Rider 8) skal være disabled fra starten.
  await expect(panel.getByRole("checkbox", { name: /Rider 8/ })).toBeDisabled();

  // Vælg den fulde trup — 8 raske ryttere (Rider 0-7; Rider 8 er skadet).
  // NB: en fuld trup er ikke længere et KRAV for at gemme (#4295 fjernede #1906's
  // blokering; se de to #4295-tests nederst i filen). Denne test dækker stadig det
  // normale flow hvor manageren fylder feltet helt op.
  for (let i = 0; i < 8; i++) {
    await panel.getByRole("checkbox", { name: new RegExp(`Rider ${i}`) }).check();
  }

  // Tæller viser "8/8 udtaget" (DA-locale — stabilizePage sætter cz_lang=da).
  await expect(panel.getByText(/8\/8/)).toBeVisible();

  // Sæt kaptajn — første combobox er kaptajn-select, vælg index 1 (første rytteroption).
  await panel.getByRole("combobox").first().selectOption({ index: 1 });

  // Forward-guard (#1834): ingen efterkommer i panelet må overflowe vandret.
  // En 5-kolonne rytter-tabel tvang en overflow-x-scroll-container på 393px-
  // viewporten; under Pixel 5 (isMobile) skævvred det Playwrights elementFromPoint
  // hit-test på gem-knappen nedenunder → klik "intercepted". Stablede mobil-kort
  // fjerner overflow'en. Denne deterministiske check fanger en regression FØR det
  // bliver et flaky hit-test-timeout (CI-font-afhængigt, advisory frontend-smoke).
  const horizOverflow = await panel.evaluate((section) => {
    const vw = document.documentElement.clientWidth;
    return [...section.querySelectorAll("*")]
      .filter((e) => e.scrollWidth - e.clientWidth > 1 || e.getBoundingClientRect().right > vw + 1)
      .map((e) => `${e.tagName}.${(typeof e.className === "string" ? e.className : "").slice(0, 30)}`);
  });
  expect(horizOverflow, "panelet må ikke overflowe vandret på mobil").toEqual([]);

  // Gem-knappen skal nu være aktiveret (fuld trup på 8 = max + kaptajn sat).
  // Tekst er "Gem udtagelse" i DA-locale.
  const saveBtn = panel.getByRole("button", { name: /gem udtagelse/i });
  await expect(saveBtn).toBeEnabled();
  if (measureSave) await saveBtn.evaluate((element) => {
    element.addEventListener("click", () => performance.mark("lineup-save"), { once: true });
  });
  await saveBtn.click();
  if (measureSave) {
    await expect(panel.getByRole("button", { name: /^Gemmer/ })).toBeDisabled();
    const ms = await page.evaluate(() => {
      const start = performance.getEntriesByName("lineup-save").at(-1)?.startTime;
      if (start == null) throw new Error("Missing lineup save event");
      return Math.round(performance.now() - start);
    });
    console.log("8714 " + JSON.stringify({ phase, width: page.viewportSize()?.width, action: "lineup-save", samples: [ms] }));
  }

  // Succesbesked vises: "Udtagelsen er gemt." i DA-locale.
  await expect(panel.getByText(/udtagelsen er gemt/i)).toBeVisible();

  // Assertér PUT-body: 8 rider_ids (fuld trup) + captain_id sat.
  expect(capturedBody).not.toBeNull();
  expect(Array.isArray(capturedBody.rider_ids)).toBe(true);
  expect(capturedBody.rider_ids).toHaveLength(8);
  expect(capturedBody.captain_id).not.toBeNull();
  expect(capturedBody.captain_id).not.toBe("");
  // Captain skal være én af de valgte ryttere.
  expect(capturedBody.rider_ids).toContain(capturedBody.captain_id);
  expect(putCalls).toBe(1);
  expect(readsAfterWrite).toBe(loseResponse ? 1 : 0);
});
}

// #3520 (spillerforslag, carpediemjbp): klik på rytternavnet skal åbne en profil-popup
// i stedet for at (dobbelt-)vælge rytteren. Checkboxen forbliver den ENESTE vælger.
test("klik på rytternavn åbner profil-popup uden at ændre udtagelsen", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);

  await page.route("**/rest/v1/races**", (route) => {
    const wantsObject = (route.request().headers().accept || "").includes("vnd.pgrst.object");
    return json(route, wantsObject ? SCHEDULED_RACE : [SCHEDULED_RACE]);
  });
  await page.route("**/rest/v1/race_results**", (route) => json(route, []));

  await page.route(`**/api/races/${RACE_ID}/selection`, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: corsHeaders(request),
      body: JSON.stringify({
        enabled: true,
        race: SCHEDULED_RACE,
        size: { min: 6, max: 8 },
        selection: null,
        riders: SELECTION_RIDERS,
        availableCount: 8,
      }),
    });
  });

  await login(page);
  await page.goto(`/races/${RACE_ID}`);

  // #4613: løbssiden er T3 (hero + faner), og siden åbner på Overblik.
  // Holdudtagelsen bor i Hold-fanen.
  await page.getByRole("tab", { name: "Hold" }).click();

  const panel = page.getByTestId("race-selection-panel");
  await expect(panel).toBeVisible();

  // Ingen ryttere er valgt endnu.
  await expect(panel.getByRole("checkbox", { name: /Rider 0/ })).not.toBeChecked();

  // Klik på navnet (knap, ikke checkbox) — åbner popup, ændrer IKKE udtagelsen.
  await panel.getByRole("button", { name: /Rider 0/ }).click();
  const modal = page.getByTestId("rider-mini-profile-modal");
  await expect(modal).toBeVisible();
  await expect(modal.getByText("Rider 0")).toBeVisible();

  // Checkboxen er stadig unchecked — popuppen rørte ikke sel.
  await expect(panel.getByRole("checkbox", { name: /Rider 0/ })).not.toBeChecked();
  // Tælleren viser stadig 0 valgt.
  await expect(panel.getByText(/0\/8/)).toBeVisible();

  // Escape lukker popuppen.
  await page.keyboard.press("Escape");
  await expect(modal).toBeHidden();

  // Popuppen kan også lukkes ved klik på Luk-knappen (X) — samme knap på tværs af
  // viewports. Backdrop-klik testes IKKE her: på mobil er panelet en fuld-skærms
  // sheet (w-full h-full, #3520-AC), så der er intet synligt backdrop at klikke på.
  await panel.getByRole("button", { name: /Rider 1/ }).click();
  await expect(modal).toBeVisible();
  await modal.getByRole("button", { name: /luk/i }).click();
  await expect(modal).toBeHidden();

  // Checkboxen virker stadig upåvirket efter popup-interaktionen.
  await panel.getByRole("checkbox", { name: /Rider 0/ }).check();
  await expect(panel.getByRole("checkbox", { name: /Rider 0/ })).toBeChecked();
  await expect(panel.getByText(/1\/8/)).toBeVisible();
});

// #3520: backdrop-klik lukker popuppen på desktop (der er intet backdrop at klikke på,
// på mobil er panelet en fuld-skærms sheet — testet ovenfor via Luk-knappen i stedet).
test("klik udenfor rytterprofil-popuppen lukker den (desktop)", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "backdrop findes kun ved en centreret modal (desktop)");
  await stabilizePage(page);
  await installNetworkMocks(page);

  await page.route("**/rest/v1/races**", (route) => {
    const wantsObject = (route.request().headers().accept || "").includes("vnd.pgrst.object");
    return json(route, wantsObject ? SCHEDULED_RACE : [SCHEDULED_RACE]);
  });
  await page.route("**/rest/v1/race_results**", (route) => json(route, []));
  await page.route(`**/api/races/${RACE_ID}/selection`, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: corsHeaders(request),
      body: JSON.stringify({
        enabled: true,
        race: SCHEDULED_RACE,
        size: { min: 6, max: 8 },
        selection: null,
        riders: SELECTION_RIDERS,
        availableCount: 8,
      }),
    });
  });

  await login(page);
  await page.goto(`/races/${RACE_ID}`);

  // #4613: løbssiden er T3 (hero + faner), og siden åbner på Overblik.
  // Holdudtagelsen bor i Hold-fanen.
  await page.getByRole("tab", { name: "Hold" }).click();

  const panel = page.getByTestId("race-selection-panel");
  await panel.getByRole("button", { name: /Rider 0/ }).click();
  const modal = page.getByTestId("rider-mini-profile-modal");
  await expect(modal).toBeVisible();

  // Klik i toppen af viewporten — uden for det centrerede kort — lukker popuppen.
  await page.mouse.click(5, 5);
  await expect(modal).toBeHidden();
  // Udtagelsen er stadig uændret.
  await expect(panel.getByRole("checkbox", { name: /Rider 0/ })).not.toBeChecked();
});

// #1954: et løb i en ANDEN pulje/division (backend GET → eligible:false) må ikke
// vise et fuldt udtageligt panel der først fejler ved gem — kun en read-only forklaring.
test("fremmed-pulje-løb viser read-only forklaring, ikke et udtageligt panel", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);

  await page.route("**/rest/v1/races**", (route) => {
    const wantsObject = (route.request().headers().accept || "").includes("vnd.pgrst.object");
    return json(route, wantsObject ? SCHEDULED_RACE : [SCHEDULED_RACE]);
  });
  await page.route("**/rest/v1/race_results**", (route) => json(route, []));

  await page.route(`**/api/races/${RACE_ID}/selection`, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    // GET → eligible:false (fremmed pulje). PUT bør aldrig kaldes fra denne tilstand.
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: corsHeaders(request),
      body: JSON.stringify({
        enabled: true,
        eligible: false,
        race: SCHEDULED_RACE,
        size: { min: 6, max: 8 },
        selection: null,
        riders: SELECTION_RIDERS,
        availableCount: 8,
      }),
    });
  });

  await login(page);
  await page.goto(`/races/${RACE_ID}`);

  // #4613: løbssiden er T3 (hero + faner), og siden åbner på Overblik.
  // Holdudtagelsen bor i Hold-fanen.
  await page.getByRole("tab", { name: "Hold" }).click();

  // Read-only forklaring vises; det fulde udtagelses-panel gør IKKE.
  await expect(page.getByTestId("race-selection-wrong-pool")).toBeVisible();
  await expect(page.getByText(/anden division/i)).toBeVisible();
  await expect(page.getByTestId("race-selection-panel")).toHaveCount(0);
  // Ingen gem-knap at fejle på.
  await expect(page.getByRole("button", { name: /gem udtagelse/i })).toHaveCount(0);
});

// #4295 (spiller-rapport 27/8, knud_r_flink): en FOERSTEGANGS-udtagelse (selection: null,
// tilstanden efter "Ryd alt" eller en kalender-rebuild) kunne ikke gemmes med faerre end
// size.max ryttere. #4175's escape-ventil hvilede paa availableCount, som er hele den raske
// trup og aldrig traekker bundne ryttere fra, saa den udloeste aldrig for et hold med
// ryttere nok paa papiret. Denne test daekker praecis det hul: 29 ledige paa papiret,
// 7-mands felt, 4 valgte, ingen gemt udtagelse.
test("#4295 delvis trup kan gemmes ved en foerstegangs-udtagelse", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);

  await page.route("**/rest/v1/races**", (route) => {
    const wantsObject = (route.request().headers().accept || "").includes("vnd.pgrst.object");
    return json(route, wantsObject ? SCHEDULED_RACE : [SCHEDULED_RACE]);
  });
  await page.route("**/rest/v1/race_results**", (route) => json(route, []));

  let capturedBody = null;
  await page.route(`**/api/races/${RACE_ID}/selection`, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    if (request.method() === "PUT") {
      try { capturedBody = JSON.parse(request.postData() || "{}"); } catch { capturedBody = {}; }
      return route.fulfill({ status: 200, contentType: "application/json", headers: corsHeaders(request), body: JSON.stringify({ ok: true }) });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: corsHeaders(request),
      body: JSON.stringify({
        enabled: true,
        race: SCHEDULED_RACE,
        size: { min: 7, max: 7 },
        selection: null,
        riders: SELECTION_RIDERS,
        // Stor trup paa papiret: praecis den vaerdi der fik #4175's ventil til at tie.
        availableCount: 29,
        bound_riders: [],
      }),
    });
  });

  await login(page);
  await page.goto(`/races/${RACE_ID}`);

  // #4613: løbssiden er T3 (hero + faner), og siden åbner på Overblik.
  // Holdudtagelsen bor i Hold-fanen.
  await page.getByRole("tab", { name: "Hold" }).click();

  const panel = page.getByTestId("race-selection-panel");
  await expect(panel).toBeVisible();

  // 4 af 7 pladser + kaptajn.
  for (let i = 0; i < 4; i++) {
    await panel.getByRole("checkbox", { name: new RegExp(`Rider ${i}`) }).check();
  }
  await expect(panel.getByText(/4\/7/)).toBeVisible();
  await panel.getByRole("combobox").first().selectOption({ index: 1 });

  // Hint-linjen er en NEUTRAL oplysning, ikke en blokering: 3 aabne pladser, og der er
  // frie ryttere nok til gulvet (8 raske minus de 4 valgte). Assistenten fylder kun op til 6 (#9791).
  const hint = panel.getByTestId("selection-partial-hint");
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText(/3 pladser står åbne/);
  await expect(hint).toHaveText(/Assistenten fylder op til 6 ryttere/);
  // Den gamle, loegnagtige fejltekst ("Du kan hoejst udtage 7 ryttere" ved for FAA
  // valgte) maa ikke vises nogen steder i panelet.
  await expect(panel.getByText(/højst udtage/i)).toHaveCount(0);

  // Gem er aktiv og gemmer faktisk de 4.
  const saveBtn = panel.getByRole("button", { name: /gem udtagelse/i });
  await expect(saveBtn).toBeEnabled();
  await saveBtn.click();
  await expect(panel.getByText(/udtagelsen er gemt/i)).toBeVisible();

  expect(capturedBody).not.toBeNull();
  expect(capturedBody.rider_ids).toHaveLength(4);
  expect(capturedBody.rider_ids).toContain(capturedBody.captain_id);
});

// #4295: hint-linjen skal tale om ryttere der er frie til NETOP dette loeb. Bundne ryttere
// (udtaget i et overlappende loeb) taeller med i availableCount, men kan ikke bruges her.
// Med gulvet (ejer-beslutning 27/8: mindst 6 udtagne for at stille op) er det praecis den
// forskel der afgoer konsekvensen: 4 valgte + 0 frie naar aldrig 6, saa holdet stiller ikke
// op. Havde vi talt paa availableCount (29), ville panelet have lovet et auto-fyld der ikke
// kan ske. Tallene er testens egen fixture, ikke en rapporteret spiller-situation.
test("#4295 konsekvens-linjen: ingen frie ryttere til dette loeb → holdet stiller ikke op", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);

  await page.route("**/rest/v1/races**", (route) => {
    const wantsObject = (route.request().headers().accept || "").includes("vnd.pgrst.object");
    return json(route, wantsObject ? SCHEDULED_RACE : [SCHEDULED_RACE]);
  });
  await page.route("**/rest/v1/race_results**", (route) => json(route, []));

  let capturedBody = null;
  await page.route(`**/api/races/${RACE_ID}/selection`, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    if (request.method() === "PUT") {
      try { capturedBody = JSON.parse(request.postData() || "{}"); } catch { capturedBody = {}; }
      return route.fulfill({ status: 200, contentType: "application/json", headers: corsHeaders(request), body: JSON.stringify({ ok: true }) });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: corsHeaders(request),
      body: JSON.stringify({
        enabled: true,
        race: SCHEDULED_RACE,
        size: { min: 7, max: 7 },
        selection: null,
        riders: SELECTION_RIDERS,
        availableCount: 29,
        // Rider 4-7 er bundet i et andet loeb, Rider 8 er skadet → kun Rider 0-3 er frie.
        bound_riders: [4, 5, 6, 7].map((i) => ({
          rider_id: `sel-r${i}`, bound_race_id: "other-race", bound_race_name: "Overlappende loeb",
        })),
      }),
    });
  });

  await login(page);
  await page.goto(`/races/${RACE_ID}`);

  // #4613: løbssiden er T3 (hero + faner), og siden åbner på Overblik.
  // Holdudtagelsen bor i Hold-fanen.
  await page.getByRole("tab", { name: "Hold" }).click();

  const panel = page.getByTestId("race-selection-panel");
  await expect(panel).toBeVisible();
  // Bundne ryttere kan ikke vaelges.
  await expect(panel.getByRole("checkbox", { name: /Rider 4/ })).toBeDisabled();

  for (let i = 0; i < 4; i++) {
    await panel.getByRole("checkbox", { name: new RegExp(`Rider ${i}`) }).check();
  }
  await panel.getByRole("combobox").first().selectOption({ index: 1 });

  // Alle frie ryttere er brugt: 4 valgte, 0 tilbage, og gulvet er 6. Panelet siger
  // konsekvensen i klar tekst FOER klikket, ikke i en toast bagefter.
  const hint = panel.getByTestId("selection-partial-hint");
  await expect(hint).toHaveAttribute("data-outlook", "willNotStart");
  await expect(hint).toHaveText(/Færre end 6 ryttere/);
  await expect(hint).toHaveText(/stiller ikke op i dette løb/);

  // Gem er stadig aabent: gulvet ligger paa deltagelsen, ikke paa Gem-knappen.
  const saveBtn = panel.getByRole("button", { name: /gem udtagelse/i });
  await expect(saveBtn).toBeEnabled();
  await saveBtn.click();
  await expect(panel.getByText(/udtagelsen er gemt/i)).toBeVisible();
  expect(capturedBody.rider_ids).toHaveLength(4);
});

// #4295: hint-linjen lover at assistenten fylder de aabne pladser. Det sker IKKE i et
// loeb der allerede er i gang: raceEntryGenerator fryser ethvert loeb med
// stages_completed > 0 (#1825) og springer det over for alle hold. Uden `!raceLive`
// viste panelet to modstridende saetninger samtidig, og hinten var den falske.
//
// #4613 flyttede vagten et trin op: naar flaget er faldet, er Hold-fanen
// read-only og udtagelses-panelet renderes slet ikke (RaceTeamTab viser kun
// RaceSelectionPanel i fase "before"). Den falske hint kan derfor ikke naa
// skaermen overhovedet — det er DET testen holder fast i nu.
test("#4295 et loeb i gang har ingen udtagelse og ingen hint-linje", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);

  // Etapeloeb midt i afviklingen: status er stadig 'scheduled' hele vejen (#1825),
  // saa det er stages_completed der afgoer om loebet er live.
  const LIVE_RACE = { ...SCHEDULED_RACE, race_type: "stage", stages: 5, stages_completed: 2 };

  await page.route("**/rest/v1/races**", (route) => {
    const wantsObject = (route.request().headers().accept || "").includes("vnd.pgrst.object");
    return json(route, wantsObject ? LIVE_RACE : [LIVE_RACE]);
  });
  await page.route("**/rest/v1/race_results**", (route) => json(route, []));

  await page.route(`**/api/races/${RACE_ID}/selection`, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: corsHeaders(request),
      body: JSON.stringify({
        enabled: true,
        race: LIVE_RACE,
        size: { min: 7, max: 7 },
        // Delvis trup der ALLEREDE er gemt: 4 af 7 pladser, tre staar aabne.
        selection: { rider_ids: ["sel-r0", "sel-r1", "sel-r2", "sel-r3"], captain_id: "sel-r0" },
        riders: SELECTION_RIDERS,
        availableCount: 8,
        bound_riders: [],
      }),
    });
  });

  // #4613: Hold-fanen laeser stage-roles under/efter loebet — /selection gater
  // selv paa status 'scheduled' og kan derfor ikke bruges her.
  await page.route(`**/api/races/${RACE_ID}/stage-roles`, (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: corsHeaders(request),
      body: JSON.stringify({
        enabled: true,
        intention_enabled: true,
        valid_efforts: ["grupetto", "save", "normal", "protect", "all_out"],
        stages_completed: LIVE_RACE.stages_completed,
        stage_count: LIVE_RACE.stages,
        riders: [
          { rider_id: "sel-r0", name: "Rider 0", race_role: "captain", abandoned: false },
          { rider_id: "sel-r1", name: "Rider 1", race_role: "helper", abandoned: false },
        ],
        overrides: [],
      }),
    });
  });

  await login(page);
  await page.goto(`/races/${RACE_ID}`);

  // #4613: løbssiden er T3 (hero + faner), og siden åbner på Overblik.
  // Holdudtagelsen bor i Hold-fanen.
  await page.getByRole("tab", { name: "Hold" }).click();

  // Hold-fanen er den read-only trup, ikke udtagelsen ...
  await expect(page.getByTestId("race-team-tab")).toBeVisible();
  await expect(page.getByTestId("race-selection-panel")).toHaveCount(0);
  // ... og intet sted paa siden loves det at assistenten fylder de tre aabne pladser.
  await expect(page.getByTestId("selection-partial-hint")).toHaveCount(0);
});
