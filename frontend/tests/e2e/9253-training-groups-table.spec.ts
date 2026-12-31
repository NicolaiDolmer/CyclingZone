// #9253 · Træning > Grupper som én tabel bag `table_training_groups_9329` (ejerens go 23/12).
// Slukket kontakt er dækket af 7947-training-w1-v2.spec.ts, som er uændret.
import { expect, test } from "./e2e-base.js";
import type { Page, TestInfo } from "@playwright/test";
import { corsHeaders, installNetworkMocks, json, login, RIDERS, stabilizePage, TEST_TEAM } from "./fixtures.js";

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const week = (session: string) => Object.fromEntries(DAYS.map((day) => [day, { session }]));
const catalog = [["sprinter", "Sprinter", "Sprinter"], ["cobbles_rider", "Cobbles rider", "Brostensrytter"], ["hill_climber", "Hill climber", "Bjergrytter"]]
  .map(([key, en, da]) => ({
    key, name: { en, da }, tagline: { en, da }, targetTypes: [], audience: null, days: Object.fromEntries(DAYS.map((day) => [day, "tempo"])),
  }));

// Opdigtede ryttere, med det længste efternavn i spillet og en lang type.
const NAMES: [string, string, string, string][] = [
  ["Aron", "Bizimana", "er", "brostensrytter"], ["Guillermo", "Fuentes", "es", "sprinter"], ["Michał", "Kaminski", "pl", "sprinter"],
  ["Jan", "Kučera", "cz", "tt"], ["Jan", "Lewandowski", "pl", "rouleur"], ["Grzegorz", "Mazurek", "pl", "puncheur"],
  ["Natnael", "Ghebreigzabhier", "er", "brostensrytter"], ["Frederik", "Pedersen", "dk", "baroudeur"], ["Quentin", "Renaud", "fr", "climber"],
  ["Marcos", "Sánchez", "co", "rouleur"], ["Joris S.", "Tielemans", "be", "sprinter"], ["Nicolò", "Vitali", "it", "climber"],
  ["Axel", "Baron", "fr", "sprinter"], ["Gijs", "Brughmans", "be", "sprinter"], ["Kobe", "Brughmans", "nl", "sprinter"],
  ["Matheus", "Correia", "br", "brostensrytter"], ["Jian", "Dai", "cn", "climber"], ["Freddie", "Foster", "gb", "climber"],
  ["Lars", "Holm", "no", "gc"], ["Tim", "Meyer", "de", "tt"], ["Henrik", "Nyström", "no", "baroudeur"], ["Daniel", "Solomon", "er", "baroudeur"],
];
const squad = NAMES.map(([firstname, lastname, nationality_code, primary_type], i) => ({
  ...RIDERS[0], id: `rider-9253-${i}`, firstname, lastname, nationality_code, primary_type, team_id: TEST_TEAM.id,
}));
const id = (lastname: string, firstname?: string) => squad.find((r) => r.lastname === lastname && (!firstname || r.firstname === firstname))!.id;
const OWN: Record<string, string> = Object.fromEntries(squad.slice(0, 12).map((r) => [
  r.id, r.primary_type === "brostensrytter" ? "cobbles_rider" : r.primary_type === "climber" ? "hill_climber" : "sprinter",
]));
type Group = { id: string; name: string; programKey: string | null; days: object; members: { riderId: string; followsGroup: boolean }[] };
export const GROUPS = (): Group[] => [
  { id: "g-sprint", name: "Sprintere", programKey: "sprinter", days: week("tempo"), members: [
    { riderId: id("Fuentes"), followsGroup: true }, { riderId: id("Kaminski"), followsGroup: false }, { riderId: id("Baron"), followsGroup: true },
  ] },
  { id: "g-climb", name: "Klatrere", programKey: "hill_climber", days: week("tempo"), members: [{ riderId: id("Renaud"), followsGroup: true }] },
  { id: "g-empty", name: "Unge", programKey: null, days: week("rest"), members: [] },
];

export async function openGroups(page: Page, { groups: seed = [], lang = "en", dark = false, on = true, known = on }: { groups?: Group[]; lang?: string; dark?: boolean; on?: boolean; known?: boolean } = {}) {
  let groups = seed;
  const writes: { method: string; path: string; body: Record<string, unknown> }[] = [];
  await stabilizePage(page);
  await page.clock.setFixedTime(new Date("2026-12-23T12:00:00Z"));
  await installNetworkMocks(page);
  await page.route("**/api/feature-flags", (route) => json(route, { flags: {
    training_groups: true, training_programs: true, training_program_cells: true, training_w1_v2: true, sentence_case_8725: true, table_training_groups_9329: on,
  } }));
  await page.route("**/rest/v1/riders**", (route) => route.request().method() === "OPTIONS"
    ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) }) : json(route, squad));
  await page.route("**/api/training/me**", (route) => json(route, {
    enabled: true, betaTester: true, teamId: TEST_TEAM.id, plans: { [id("Brughmans", "Kobe")]: { focus: "sprint", intensity: "hard" } },
    condition: {}, progress: {}, capped: {}, trainability: {}, weekPlan: null, racingToday: {}, effortLevels: true,
    riderWeekPlans: Object.fromEntries(Object.keys(OWN).map((r) => [r, week("tempo")])),
  }));
  await page.route(/\/api\/training\/(programs|groups)(?:\/[^?]*)?(?:\?.*)?$/, (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === "GET" && path.endsWith("/forecast/week")) return json(route, { available: false, days: [] });
    if (req.method() === "GET") return json(route, path.endsWith("/groups") ? { enabled: true, groups } : { enabled: true, cellsEnabled: true, catalog, assigned: OWN, seeds: {} });
    const body = (req.postDataJSON() ?? {}) as Record<string, unknown>;
    writes.push({ method: req.method(), path, body });
    if (req.method() === "POST" && path.endsWith("/groups")) {
      groups = [...groups, { id: "g-new", name: String(body.name), programKey: null, days: week("tempo"), members: (body.riderIds as string[]).map((riderId) => ({ riderId, followsGroup: true })) }];
    }
    return json(route, { ok: true, groups });
  });
  await login(page);
  // Enheden husker, at kontakten er tændt, som ved andet besøg.
  if (known) await page.addInitScript(() => localStorage.setItem("cz-table-standard:training_groups", "1"));
  await page.addInitScript(([l, d]) => {
    window.localStorage.setItem("cz_lang", l);
    if (d) window.localStorage.setItem("cz-theme", "dark");
  }, [lang, dark ? "1" : ""]);
  await page.goto("/training?tab=groups");
  if (!on || !known) { await expect(page.getByTestId("groups-v2")).toBeVisible(); return writes; }
  await expect(page.locator('[data-table-engine="standard"]')).toBeVisible();
  await expect(page.getByTestId("groups-v2-rider")).toHaveCount(squad.length);
  return writes;
}
const isPhone = (info: TestInfo) => info.project.name.startsWith("mobile");
async function shot(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(`${name}.png`), animations: "disabled" });
}
const rowOf = (page: Page, name: string) => page.getByTestId("groups-v2-rider").filter({ hasText: name });
/** Intet stikker ud: hverken siden, rammen eller en tekst i en celle. */
const overflow = (page: Page) => page.evaluate(() => {
  const table = document.querySelector('[data-table-engine="standard"] table')!;
  const frame = table.parentElement!;
  const cut = [...table.querySelectorAll("th, td")].filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.textContent);
  return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, frame: frame.scrollWidth - frame.clientWidth, cut };
});

test("uden grupper: én Ny gruppe-knap, og Add to group virker på alle ryttere", async ({ page }, info) => {
  const writes = await openGroups(page);
  await expect(page.getByTestId("groups-v2-new")).toHaveCount(1);
  await expect(page.getByTestId("groups-v2-group")).toHaveCount(0);
  const add = page.getByTestId("groups-v2-move");
  await expect(add).toHaveCount(squad.length);
  for (const button of await add.all()) await expect(button).toBeEnabled();
  await expect(add.first()).toHaveText(isPhone(info) ? "Add" : "Add to group");
  await expect(rowOf(page, "Bizimana")).toContainText("Own plan: Cobbles rider");
  await expect(rowOf(page, "Kobe")).toContainText("Fixed choice");
  await expect(rowOf(page, "Gijs")).toContainText("Assistant");

  // Rytteren er valgt i vinduet og bliver i valget, når en type vælges.
  await rowOf(page, "Bizimana").getByTestId("groups-v2-move").click();
  const dialog = page.getByTestId("training-group-dialog");
  await expect(dialog.getByRole("checkbox", { name: "Aron Bizimana" })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { checked: true })).toHaveCount(1);
  await dialog.getByRole("button", { name: /sprinter/i }).click();
  await expect(dialog.getByRole("checkbox", { name: "Aron Bizimana" })).toBeChecked();
  await page.getByTestId("training-group-name").fill("Classics");
  await page.getByTestId("training-group-save").click();
  await expect(page.getByTestId("groups-v2-group")).toHaveCount(1);
  expect(writes[0].body.riderIds).toContain(id("Bizimana"));
});

test("slukket kontakt: den gamle visning, uden tabellen", async ({ page }) => {
  await openGroups(page, { on: false });
  await expect(page.locator('[data-table-engine="standard"]')).toHaveCount(0);
  await expect(page.getByText("Make your first group")).toBeVisible();
});

test("første besøg efter tænding: listen skifter ikke, mens den kan ses; næste gang er det tabellen", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(/StandardDataTable[^/]*\.js/, async (route) => { await held; await route.continue(); });
  await openGroups(page, { known: false });
  await expect(page.getByText("Make your first group")).toBeVisible();
  const loaded = page.waitForResponse(/StandardDataTable[^/]*\.js/);
  release();
  await loaded;
  await page.waitForTimeout(500);
  await expect(page.locator('[data-table-engine="standard"]')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-table-engine="standard"]')).toBeVisible();
});

test("computer: kolonnerne kan skjules og sættes tilbage fra titellinjen", async ({ page }, info) => {
  test.skip(isPhone(info), "på telefonen kan kolonnerne ikke trækkes");
  await openGroups(page);
  await page.getByTestId("table-columns-open").click();
  await expect(page.getByRole("dialog")).toContainText("Reset to standard");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("navnet åbner profilen, og programmet åbner ugen", async ({ page }) => {
  await openGroups(page);
  await expect(rowOf(page, "Bizimana").getByRole("link", { name: "Aron Bizimana" })).toHaveAttribute("href", `/riders/${id("Bizimana")}`);
  await rowOf(page, "Bizimana").getByTestId("groups-v2-open-week").click();
  await expect(page.getByTestId("program-w1-plan-for")).toHaveValue(`rider:${id("Bizimana")}`);
});

test("sortering: kun den aktive kolonne er markeret, og rækkerne følger", async ({ page }) => {
  await openGroups(page);
  const names = () => page.getByTestId("groups-v2-rider").getByRole("link").allTextContents();
  expect((await names()).slice(0, 2)).toEqual(["Axel Baron", "Aron Bizimana"]);
  await page.getByRole("button", { name: "Rider", exact: true }).click();
  await expect(page.getByRole("columnheader", { name: "Rider" })).toHaveAttribute("aria-sort", "descending");
  expect((await names())[0]).toBe("Nicolò Vitali");
  await page.getByRole("button", { name: "Type", exact: true }).click();
  await expect(page.locator('th[aria-sort="ascending"], th[aria-sort="descending"]')).toHaveCount(1);
});

test("med grupper: gruppens linje har alle handlinger, og rytteren kan flyttes", async ({ page }) => {
  const writes = await openGroups(page, { groups: GROUPS() });
  const sprint = page.getByTestId("groups-v2-group").filter({ hasText: "Sprintere" });
  await expect(page.getByTestId("groups-v2-group")).toHaveCount(3);
  await expect(sprint.getByTestId("groups-v2-rider")).toHaveCount(3);
  await expect(page.getByTestId("groups-v2-ungrouped").getByTestId("groups-v2-rider")).toHaveCount(squad.length - 4);
  await expect(page.getByRole("rowheader", { name: /Sprintere/ })).toContainText("3 riders · Sprinter");
  await expect(page.getByTestId("groups-v2-group").filter({ hasText: "Unge" })).toContainText("No riders in this group yet");

  await sprint.getByTestId("groups-v2-follow-again").click();
  await expect.poll(() => writes.length).toBe(1);
  await sprint.getByTestId("groups-v2-follow-all").click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes.map((w) => w.path)).toEqual(Array(2).fill("/api/training/groups/g-sprint/follow"));

  await sprint.getByTestId("groups-v2-members").click();
  await expect(page.getByTestId("training-group-name")).toHaveValue("Sprintere");
  await page.keyboard.press("Escape");

  await rowOf(page, "Fuentes").getByTestId("groups-v2-move").click();
  await page.getByTestId("program-r5-move-target").selectOption("g-climb");
  await page.getByTestId("program-r5-move-confirm").click();
  await expect.poll(() => writes.filter((w) => w.path.endsWith("/groups/g-climb")).length).toBe(1);

  // Menuen: alle punkter kan ses og trykkes, også på den sidste gruppe.
  const last = page.getByTestId("groups-v2-group").last();
  await last.getByTestId("groups-v2-menu").click();
  const menu = page.getByRole("menu");
  for (const item of await menu.getByRole("menuitem").all()) await expect(item).toBeInViewport({ ratio: 1 });
  await menu.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByTestId("groups-v2-delete-go")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Open the week for Klatrere" }).click();
  await expect(page.getByTestId("program-w1-plan-for")).toHaveValue("group:g-climb");
});

test("er der kun én gruppe, laver Move to group en ny gruppe med rytteren i", async ({ page }) => {
  await openGroups(page, { groups: GROUPS().slice(0, 1) });
  await rowOf(page, "Fuentes").getByTestId("groups-v2-move").click();
  await expect(page.getByTestId("training-group-dialog").getByRole("checkbox", { name: "Guillermo Fuentes" })).toBeChecked();
});

test("tastatur: pil ned går videre til næste gruppe, og Enter åbner menuen", async ({ page }, info) => {
  test.skip(isPhone(info), "tastaturet prøves på computeren");
  await openGroups(page, { groups: GROUPS() });
  const sprint = page.getByTestId("groups-v2-group").first();
  await sprint.getByTestId("groups-v2-rider").last().getByRole("link").focus();
  await page.keyboard.press("ArrowDown");
  await expect(rowOf(page, "Renaud").getByRole("link")).toBeFocused();
  await sprint.getByTestId("groups-v2-menu").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sprint.getByTestId("groups-v2-menu")).toBeFocused();
});

const COBBLES: Record<string, string> = { en: "Cobbles specialist", da: "Brostensrytter", es: "Especialista en adoquines", fr: "Spécialiste des pavés", nl: "Kasseienspecialist" };
for (const lang of ["en", "da", "es", "fr", "nl"]) {
  test(`pladsen: alt kan læses på alle bredder (${lang})`, async ({ page }, info) => {
    test.setTimeout(90_000);
    await openGroups(page, { groups: GROUPS(), lang });
    const widths = isPhone(info) ? [390, 375, 360, 320] : [1440, 1024, 768];
    for (const width of widths) {
      await page.setViewportSize({ width, height: isPhone(info) ? 844 : 900 });
      await page.reload();
      await expect(page.getByTestId("groups-v2-rider")).toHaveCount(squad.length);
      await page.evaluate(() => document.fonts.ready);
      expect.soft(await overflow(page), `${lang} ${width}`).toEqual({ page: 0, frame: 0, cut: [] });
      // Typen er der altid: i sin kolonne, eller under navnet på de smalleste telefoner.
      await expect.soft(rowOf(page, "Bizimana"), `type ${lang} ${width}`).toContainText(COBBLES[lang]);
    }
  });
}

test("computer: 33 px rækker. Telefon: 44 px at trykke på", async ({ page }, info) => {
  await openGroups(page);
  const row = rowOf(page, "Baron");
  const height = (await row.boundingBox())!.height;
  if (!isPhone(info)) { expect(height).toBeGreaterThanOrEqual(32); expect(height).toBeLessThanOrEqual(34); return; }
  for (const testid of ["groups-v2-move", "groups-v2-open-week"]) {
    const hit = await row.getByTestId(testid).evaluate((el) => {
      const box = el.getBoundingClientRect();
      const x = box.left + box.width / 2; const mid = box.top + box.height / 2;
      let up = 0; let down = 0;
      while (up < 40 && el.contains(document.elementFromPoint(x, mid - up - 1))) up += 1;
      while (down < 40 && el.contains(document.elementFromPoint(x, mid + down + 1))) down += 1;
      return { height: up + down, width: box.width };
    });
    expect(hit.height, testid).toBeGreaterThanOrEqual(43);
    expect(hit.width, testid).toBeGreaterThanOrEqual(44);
  }
});

test("billeder", async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize(isPhone(info) ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await openGroups(page, { lang: "da", dark: true });
  await expect(page.getByRole("columnheader")).toHaveText([/^Nation/, /^Rytter/, /^Type/, /^Program/, /^Gruppe/]);
  await shot(page, info, "uden-grupper");
});
test("billeder med grupper", async ({ page }, info) => {
  await page.setViewportSize(isPhone(info) ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await openGroups(page, { lang: "da", dark: true, groups: GROUPS() });
  // Som på tegningen: alle fire kolonner ved 390 px, også med holdets længste navne og typer.
  await expect.soft(page.getByRole("columnheader")).toHaveText([/^Nation/, /^Rytter/, /^Type/, /^Program/, /^Gruppe/]);
  await shot(page, info, "med-grupper");
  await page.setViewportSize(isPhone(info) ? { width: 320, height: 640 } : { width: 1024, height: 768 });
  await page.reload();
  await expect(page.getByTestId("groups-v2-rider")).toHaveCount(squad.length);
  await shot(page, info, "smal");
});
