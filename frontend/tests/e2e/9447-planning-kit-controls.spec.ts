import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, corsHeaders } from "./fixtures.js";

// #9447 (designgennemgang 17/12): Holdudtagelses dags-board bruger kittets kontroller.
//   - scope-skifteren og Sæson/Dag er `Segmented` (PAGE_TEMPLATES: aldrig en fjerde håndlavet),
//     i sætningsstil og uden guldfyld (guld er sidens ene knap).
//   - fjern-knappen er et stroke-ikon med en ægte trykflade på 44 px på telefon (P16).
//   - intet i båndet klippes (MOBILE_TASTE: intet må klippes uden tegn på mere).
// Prøven måler den rigtige side i browseren med svar fra API-fixtures; ingen database.
const riders = [
  { id: "r1", name: "P. Jensen", suitability: 61, form: 55, fatigue: 5, injured: false },
  { id: "r2", name: "M. Sørensen", suitability: 78, form: 62, fatigue: 10, injured: false },
];
const selection = { rider_ids: riders.map((r) => r.id), captain_id: "r2", sprint_captain_id: null, hunter_id: null, free_role_ids: [], is_auto_filled: false };
const distribution = {
  enabled: true, race_v3_enabled: false, season: { id: "s1", number: 1 }, currentDay: 1, focusDay: 1,
  timeline: { totalDays: 1, currentDay: 1, days: [{ day: 1, dateText: "30 Sep", terrain: "flat", hasMyRace: true }] },
  columns: [
    { id: "locked-stage", name: "La Course au Soleil", race_class: "OtherWorldTourA", race_type: "stage_race", stages: 8, stages_completed: 1,
      status: "scheduled", lineup_locked: true, window: { start: 1, end: 1 }, bindingWindow: { start: 1, end: 1 }, game_day: 1, game_day_end: 8,
      size: { min: 6, max: 8 }, withdrawn: false, counts: { selected: 2, target: 8 }, riders, selection },
    { id: "editable-one-day", name: "Hamburger Klassiker", race_class: "ProSeries", race_type: "single", stages: 1, stages_completed: 0,
      status: "scheduled", lineup_locked: false, window: { start: 2, end: 2 }, bindingWindow: { start: 2, end: 2 }, game_day: 9, game_day_end: 9,
      size: { min: 6, max: 6 }, withdrawn: false, counts: { selected: 2, target: 6 }, riders, selection },
  ], bindingMap: {},
};

const LABELS = {
  da: { scope: "Trup-fordeling", mine: "Mine løb", division: "Min division", others: "Andre divisioner", view: "Holdudtagelse", season: "Sæson", day: "Dag", remove: "Fjern rytter" },
  en: { scope: "Squad distribution", mine: "My races", division: "My division", others: "Other divisions", view: "Team selection", season: "Season", day: "Day", remove: "Remove rider" },
} as const;

for (const language of ["en", "da"] as const) {
  test(`planning day board uses the kit's Segmented and a real remove target (${language})`, async ({ page }) => {
    await stabilizePage(page);
    await page.clock.install({ time: new Date("2026-09-30T12:00:00Z") });
    await installNetworkMocks(page);
    await page.route("**/api/races/distribution**", (route) => {
      const request = route.request();
      return route.fulfill({ status: request.method() === "OPTIONS" ? 204 : 200, contentType: "application/json",
        headers: corsHeaders(request), body: request.method() === "OPTIONS" ? undefined : JSON.stringify(distribution) });
    });
    await login(page);
    await page.goto("/planning?tab=selection&view=day");
    const board = page.getByTestId("race-hub-board");
    await expect(board).toBeVisible();
    if (language === "en") {
      await page.evaluate(async () => {
        const i18n = (window as typeof window & { __i18n: { changeLanguage: (language: string) => Promise<unknown> } }).__i18n;
        await i18n.changeLanguage("en");
      });
    }
    const labels = LABELS[language];

    // Fund 1: scope-skifteren er én Segmented-gruppe med tre segmenter i sætningsstil.
    const scope = board.getByRole("group", { name: labels.scope, exact: true });
    await expect(scope.getByRole("button")).toHaveText([labels.mine, labels.division, labels.others]);
    await expect(scope.getByRole("button", { name: labels.mine, exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(scope.getByRole("button", { name: labels.others, exact: true })).toHaveAttribute("aria-pressed", "false");
    // Fund 2: Sæson/Dag er samme komponent.
    const view = page.getByRole("group", { name: labels.view, exact: true });
    await expect(view.getByRole("button")).toHaveText([labels.season, labels.day]);
    await expect(view.getByRole("button", { name: labels.day, exact: true })).toHaveAttribute("aria-pressed", "true");

    const looks = await page.evaluate(() => {
      const style = (el: Element) => getComputedStyle(el);
      const groups = [...document.querySelectorAll('[role="group"]')].filter((g) => g.querySelector("button[aria-pressed]"));
      return groups.flatMap((g) => [...g.querySelectorAll("button")].map((b) => ({
        text: b.textContent, pressed: b.getAttribute("aria-pressed"), transform: style(b).textTransform,
        spacing: style(b).letterSpacing, bg: style(b).backgroundColor, color: style(b).color,
        radius: style(g).borderTopLeftRadius,
      })));
    });
    expect(looks.length).toBeGreaterThanOrEqual(5);
    for (const b of looks) {
      expect(b.transform, `${b.text}: ingen versaler`).toBe("none");
      expect(b.spacing, `${b.text}: ingen spærring`).toBe("normal");
      expect(b.radius, `${b.text}: 5 px radius`).toBe("5px");
    }
    // Det aktive segment er guldtekst på en tonet flade: tekst og flade må ikke være samme
    // udfyldte knap som sidens guldknap (hvid/mørk tekst på fuld guld).
    const active = looks.filter((b) => b.pressed === "true");
    expect(active.map((b) => b.text)).toEqual([labels.day, labels.mine]);
    expect(new Set(active.map((b) => `${b.bg}|${b.color}`)).size, "de to aktive segmenter ser ens ud").toBe(1);
    // Fladen er gennemsigtig tonet (10 % guld), aldrig en fuldt udfyldt guldknap.
    const alpha = /(?:\/|,)\s*(0?\.\d+)\)$/.exec(active[0].bg)?.[1];
    expect(alpha, `aktiv flade er tonet: ${active[0].bg}`).toBeDefined();
    expect(Number(alpha)).toBeLessThan(0.5);

    // Fund 4: intet i båndet klippes. Segmented har overflow-hidden, så en for bred gruppe
    // ville forsvinde uden tegn; mål derfor både gruppen og båndet.
    const overflow = await scope.evaluate((group) => {
      const band = group.parentElement!.parentElement!;
      const viewport = document.documentElement.clientWidth;
      return {
        group: group.scrollWidth - group.clientWidth,
        band: band.scrollWidth - band.clientWidth,
        page: document.documentElement.scrollWidth - viewport,
        right: [...band.querySelectorAll("button, span")].map((el) => el.getBoundingClientRect().right).reduce((a, b) => Math.max(a, b), 0) - viewport,
      };
    });
    expect(overflow.group).toBeLessThanOrEqual(0);
    expect(overflow.band).toBeLessThanOrEqual(0);
    expect(overflow.page).toBeLessThanOrEqual(0);
    expect(overflow.right).toBeLessThanOrEqual(0);

    // Fund 3: fjern-knappen i både låst og redigerbar række er et stroke-ikon, ikke et tegn.
    const touch = await page.evaluate(() => matchMedia("(max-width: 640px), (pointer: coarse)").matches);
    for (const id of ["locked-stage", "editable-one-day"]) {
      const column = page.locator(`#race-col-${id}`);
      const removes = column.getByRole("button", { name: labels.remove, exact: true });
      await expect(removes).toHaveCount(2);
      const remove = removes.first();
      await expect(remove.locator("svg")).toHaveCount(1);
      await expect(remove).toHaveText("");
      // Mobilens faste bundmenu kan dække en knap, der allerede er inden for viewporten.
      await remove.evaluate((button) => button.scrollIntoView({ block: "center", behavior: "instant" }));
      const box = (await remove.boundingBox())!;
      if (touch) {
        expect(box.width, `${id}: trykflade bredde`).toBeGreaterThanOrEqual(44);
        expect(box.height, `${id}: trykflade højde`).toBeGreaterThanOrEqual(44);
        const nextBox = (await removes.nth(1).boundingBox())!;
        expect(box.y + box.height, `${id}: trykfladerne overlapper ikke mellem rækker`).toBeLessThanOrEqual(nextBox.y);
        const limit = await column.evaluate((card) => {
          const next = card.nextElementSibling?.getBoundingClientRect();
          return next && next.top === card.getBoundingClientRect().top ? next.left : document.documentElement.clientWidth;
        });
        expect(box.x + box.width, `${id}: trykfladen når ikke ind i nabokortet eller ud af skærmen`).toBeLessThanOrEqual(limit);
        const edgeHitsRemove = await remove.evaluate((button) => {
          const rect = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(rect.right - 1, rect.top + rect.height / 2));
        });
        expect(edgeHitsRemove, `${id}: tappet i yderkanten rammer fjern-knappen`).toBe(true);
      } else {
        // Pc-opskriften er uændret: 24 px kolonne.
        expect(Math.round(box.width)).toBe(24);
      }
      const nameWidths = await column.getByTestId("race-rider-name").first().evaluate((name) => {
        const row = name.closest<HTMLElement>(".grid")!;
        const width = name.getBoundingClientRect().width;
        // Samme gitter som på main før ændringen af fjern-knappen (#9483).
        row.style.gridTemplateColumns = "minmax(0,1.2fr) minmax(0,1fr) minmax(0,.75fr) minmax(0,.55fr) 1.5rem";
        const baseline = name.getBoundingClientRect().width;
        row.style.removeProperty("grid-template-columns");
        return { width, baseline };
      });
      expect(nameWidths.width, `${id}: mindst samme navnebredde som på main`).toBeGreaterThanOrEqual(nameWidths.baseline);
      // Kolonnerne står stadig under deres overskrifter (overskriftsrækken har samme gitter).
      const formHead = (await column.getByTestId("race-number-headings").locator("span").nth(3).boundingBox())!;
      const formCell = (await column.getByTestId("race-rider-form").first().boundingBox())!;
      expect(Math.abs((formHead.x + formHead.width) - (formCell.x + formCell.width))).toBeLessThan(1);
    }
  });
}

test("the remove target still removes the rider and marks the board unsaved", async ({ page }) => {
  await stabilizePage(page);
  await page.clock.install({ time: new Date("2026-09-30T12:00:00Z") });
  await installNetworkMocks(page);
  await page.route("**/api/races/distribution**", (route) => {
    const request = route.request();
    return route.fulfill({ status: request.method() === "OPTIONS" ? 204 : 200, contentType: "application/json",
      headers: corsHeaders(request), body: request.method() === "OPTIONS" ? undefined : JSON.stringify(distribution) });
  });
  await login(page);
  await page.goto("/planning?tab=selection&view=day");
  const column = page.locator("#race-col-editable-one-day");
  await expect(column.getByTestId("race-rider-name")).toHaveText(["P. Jensen", "M. Sørensen"]);
  await column.getByRole("button", { name: "Fjern rytter", exact: true }).first().click();
  await expect(column.getByTestId("race-rider-name")).toHaveText(["M. Sørensen"]);
  await expect(page.getByRole("button", { name: "Gem ændringer", exact: true })).toBeVisible();
});

// Fund 5: med sentence_case_8725 tændt (som i prod) står statusmærket og puljens
// overskrift uden versaler og uden spærring.
test("small labels on the day board follow sentence case when the flag is on", async ({ page }) => {
  await stabilizePage(page);
  await page.clock.install({ time: new Date("2026-09-30T12:00:00Z") });
  await installNetworkMocks(page);
  await page.route("**/api/races/distribution**", (route) => {
    const request = route.request();
    return route.fulfill({ status: request.method() === "OPTIONS" ? 204 : 200, contentType: "application/json",
      headers: corsHeaders(request), body: request.method() === "OPTIONS" ? undefined : JSON.stringify(distribution) });
  });
  await page.route("**/api/feature-flags**", (route) => {
    const request = route.request();
    return route.fulfill({ status: request.method() === "OPTIONS" ? 204 : 200, contentType: "application/json",
      headers: corsHeaders(request), body: request.method() === "OPTIONS" ? undefined : JSON.stringify({ flags: { sentence_case_8725: true } }) });
  });
  await login(page);
  await page.goto("/planning?tab=selection&view=day");
  await expect(page.locator("html")).toHaveAttribute("data-sentence-case", "");
  const board = page.getByTestId("race-hub-board");
  const labels = [
    board.getByText(/^Ledige ryttere · /),
    page.locator("#race-col-editable-one-day").getByText(/^\d+ \/ \d+ · /),
  ];
  for (const label of labels) {
    await expect(label).toBeVisible();
    const style = await label.evaluate((el) => {
      const s = getComputedStyle(el);
      return { transform: s.textTransform, spacing: s.letterSpacing };
    });
    expect(style).toEqual({ transform: "none", spacing: "normal" });
  }
});
