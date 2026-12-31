// #9723 · Løbscenteret med løbet først, bag race_centre_v2_9723.
import { test, expect } from "./e2e-base.js";
import type { Page } from "@playwright/test";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";
import { FROZEN_NOW, installRaceCentre, type InstallOptions, type SceneName } from "./9723-race-centre-data.ts";

// Klokkeslættene følger spillerens ur (#9090), og prøverne forventer dansk tid; GitHub kører i UTC.
test.use({ timezoneId: "Europe/Copenhagen" });

async function open(page: Page, scene: SceneName, options: InstallOptions = { on: true }) {
  await stabilizePage(page);
  await page.clock.setFixedTime(FROZEN_NOW);
  await installNetworkMocks(page);
  const installed = await installRaceCentre(page, scene, options);
  await login(page);
  await page.goto("/race-centre");
  const main = page.locator("main");
  if (options.on) await expect(main.locator("[data-race-centre=v2]")).toBeVisible();
  return { main, ...installed };
}
const gold = (page: Page) => page.locator("main").locator("a, button").filter({ visible: true }).evaluateAll((els) =>
  els.filter((el) => el.className.split(" ").includes("bg-cz-accent")).map((el) => el.textContent?.trim()));

test("live: løbet øverst med profil, mærker, afstand, egne ryttere og sidste hændelse", async ({ page }) => {
  const { main } = await open(page, "live");
  const lead = main.getByRole("region", { name: "Tour de Zone" });
  await expect(lead.getByRole("heading", { name: "Tour de Zone" })).toBeVisible();
  await expect(lead.locator("[data-km-to-go]")).toHaveText("84 km igen");
  await expect(lead.locator("[data-mark]")).toHaveCount(2);
  await expect(lead.locator("[data-gap]")).toHaveText(/^Udbruddet er 3:\d\d( \(\d+(,\d)? km\))? foran feltet$/);
  await expect(lead.getByText("Foran feltet: Journal")).toBeVisible();
  await expect(lead.getByText(/Halvorsen/)).toBeVisible();
  await expect(lead.getByText("Sidste hændelse")).toBeVisible();
  // Sidens eneste guldknap er "Se live" øverst.
  expect(await gold(page)).toEqual(["Se live"]);
  await expect(lead.getByRole("link", { name: "Se live" })).toHaveAttribute("href", "/races/race-live?stage=5");

  // Resten af dagen: U23 og junior, én linje og én handling pr. løb; kommende før kørte.
  const rest = main.locator("[data-race-row]");
  await expect(rest).toHaveCount(2);
  await expect(rest.nth(0)).toContainText("Coppa Giovani");
  await expect(rest.nth(1)).toContainText("Grand Prix Juniores");
  // Handlingen og løbets navn fører samme sted hen.
  for (const row of await rest.all()) {
    const hrefs = await row.getByRole("link").evaluateAll((els) => els.map((el) => el.getAttribute("href")));
    expect(hrefs.length).toBeGreaterThanOrEqual(2);
    expect(new Set(hrefs).size).toBe(1);
  }
  // Andres løb vises ikke, før en division er valgt.
  await expect(main.getByText("Vuelta Iberica")).toHaveCount(0);
  await expect(main.getByText("Vælg de divisioner, du vil følge.")).toBeVisible();
});

for (const [scene, count] of [["lukket-gruppe", 0], ["gruppe-aabnet", 1]] as const) {
  test(`#10002 ${scene}: løbet står ${count ? "der" : "ikke"} blandt de andre divisioners løb`, async ({ page }) => {
    const { main } = await open(page, scene);
    const others = main.locator("[data-other-divisions]");
    await others.locator("summary").first().click();
    await expect(others.getByText("Rundt om Fjorden").first()).toBeVisible();
    await expect(others.locator("[data-race-row]").filter({ hasText: "Giro Senza Squadre" })).toHaveCount(count);
  });
}

test("live uden løbshistorie: kun det, vi ved, og ingen opdigtet afstand", async ({ page }) => {
  const { main } = await open(page, "live-uden-historie");
  const lead = main.getByRole("region", { name: "Tour de Zone" });
  await expect(lead.getByText("I dag kl. 16:15")).toBeVisible();
  await expect(lead.getByText(/Journal/)).toBeVisible();
  await expect(lead.locator("[data-mark], [data-gap], [data-km-to-go]")).toHaveCount(0);
});

for (const [scene, title] of [
  ["udgaaet-tidligere", "udgik på en tidligere etape"],
  ["skadet-ved-start", "var skadet ved starten på 1. etape"],
  ["startede-aldrig", "aldrig startede i etapeløbet"],
] as const) {
  test(`en rytter, der ${title}, står ikke som kørende`, async ({ page }) => {
    const { main } = await open(page, scene);
    const lead = main.getByRole("region", { name: "Tour de Zone" });
    await expect(lead.getByText(/Halvorsen/)).toBeVisible();
    await expect(lead.getByText(/Pedersen/)).toHaveCount(0);
  });
}

for (const [scene, title] of [["skadet-efter-start", "etapeløb"], ["endagsloeb-skadet-efter-start", "endagsløb"]] as const) {
  test(`${title}: startede i dag og blev skadet i træningen bagefter, står stadig som kørende`, async ({ page }) => {
    const { main } = await open(page, scene);
    await expect(main.getByRole("region", { name: "Tour de Zone" }).getByText(/Pedersen/)).toBeVisible();
  });
}

test("historien skrives lidt efter resultatet: siden henter den selv uden genindlæsning", async ({ page }) => {
  const { main, releaseTimeline } = await open(page, "live", { on: true, lateTimeline: true });
  const lead = main.getByRole("region", { name: "Tour de Zone" });
  await expect(lead.getByText(/Journal/)).toBeVisible();
  await expect(lead.getByText("Etapen er i gang.", { exact: false })).toBeVisible();
  await expect(lead.locator("[data-km-to-go]")).toHaveCount(0);
  releaseTimeline();
  // Sidens eget genforsøg efter 15 sekunder; uret spoles, så prøven ikke venter på det.
  await page.clock.fastForward(16_000);
  await expect(lead.locator("[data-km-to-go]")).toHaveText("84 km igen");
});

test("historien er mere end tre minutter forsinket: siden henter den stadig selv", async ({ page }) => {
  let asked = 0;
  page.on("request", (r) => { if (r.method() === "GET" && r.url().includes("/timeline")) asked += 1; });
  const { main, releaseTimeline } = await open(page, "live", { on: true, lateTimeline: true });
  const lead = main.getByRole("region", { name: "Tour de Zone" });
  // Første forsøg og de tolv tætte er brugt; derefter spørges der én gang i minuttet.
  for (let tries = 1; tries <= 13; tries += 1) {
    await expect.poll(() => asked).toBe(tries);
    await page.waitForTimeout(50);
    if (tries < 13) await page.clock.fastForward(16_000);
  }
  await expect(lead.locator("[data-km-to-go]")).toHaveCount(0);
  releaseTimeline();
  await page.clock.fastForward(61_000);
  await expect(lead.locator("[data-km-to-go]")).toHaveText("84 km igen");
});

test("midnat: den nye dag hentes, og en åben vælger bliver stående", async ({ page }) => {
  const { main, setScene } = await open(page, "live");
  await main.getByRole("button", { name: "Vælg divisioner" }).click();
  const dialog = page.getByRole("dialog", { name: "Vælg divisioner" });
  await expect(dialog).toBeVisible();
  setScene("ingen-loeb-i-dag");
  await page.clock.setFixedTime(new Date("2026-08-17T22:00:30Z"));
  await page.clock.fastForward(61_000);
  // Den nye dag er på siden bag vælgeren, og vælgeren virker stadig.
  await expect(main.getByText("Ronde van Vlaanderen")).toBeAttached();
  await expect(main.getByText("Tour de Zone")).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("checkbox", { name: "Division 3 B" }).check();
  await expect(dialog.getByRole("checkbox", { name: "Division 3 B" })).toBeChecked();
});

test("intet live: holdets næste løb med nedtælling og udtagelsens status", async ({ page }) => {
  const { main } = await open(page, "intet-live");
  const lead = main.getByRole("region", { name: "Ronde van Vlaanderen" });
  await expect(lead.locator("[data-countdown]")).toContainText("2");
  await expect(lead.getByText("I dag kl. 19:00")).toBeVisible();
  await expect(lead.locator("[data-selection-status]")).toContainText("4");
  await expect(lead.getByRole("link", { name: "Gennemgå taktik" })).toBeVisible();
  await expect(main.getByRole("link", { name: "Udtag ryttere: Coppa Giovani" })).toBeVisible();
  expect(await gold(page)).toEqual([]);
});

test("ingen løb i dag: næste løb, holdet ikke er meldt fra, med dato og vej til planlægningen", async ({ page }) => {
  const { main } = await open(page, "ingen-loeb-i-dag");
  const lead = main.getByRole("region", { name: "Ronde van Vlaanderen" });
  await expect(lead.getByText("Ingen løb for dit hold i dag")).toBeVisible();
  await expect(lead.getByText(/Torsdag.*20\. august kl\. 12:00/)).toBeVisible();
  await expect(lead.getByRole("link", { name: "Åbn planlægning" })).toHaveAttribute("href", "/planning");
  await expect(main.getByText("Trofeo Afmeldt")).toHaveCount(0);
  await expect(main.getByText("Resten af din dag")).toHaveCount(0);
});

test("valgte divisioner: tastatur, gemt på kontoen og husket ved genindlæsning", async ({ page }) => {
  const { main, saved } = await open(page, "live");
  const choose = main.getByRole("button", { name: "Vælg divisioner" });
  await choose.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Vælg divisioner" });
  await expect(dialog.getByRole("group", { name: "U23" })).toBeVisible();
  // Holdets egne divisioner står der ikke: de vises altid.
  await expect(dialog.getByRole("checkbox", { name: "Division 2 A" })).toHaveCount(0);
  const box = dialog.getByRole("checkbox", { name: "Division 3 B" });
  await box.focus();
  await page.keyboard.press("Space");
  await expect(box).toBeChecked();
  await dialog.getByRole("checkbox", { name: "U23 Division 2" }).check();
  await expect.poll(() => saved.at(-1)).toBe("3,22");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(choose).toBeFocused();
  await expect(main.getByText("Vuelta Iberica")).toBeVisible();

  // En anden enhed: intet husket i browseren, kun kontoen.
  await page.evaluate(() => Object.keys(localStorage).filter((k) => /pref/i.test(k)).forEach((k) => localStorage.removeItem(k)));
  await page.reload();
  await expect(main.getByText("Vuelta Iberica")).toBeVisible();
  await expect(main.getByText("Rundt om Fjorden")).toBeVisible();
});

test("et valg, der ikke kan gemmes, siges højt", async ({ page }) => {
  const { main } = await open(page, "live", { on: true, failSave: true });
  await main.getByRole("button", { name: "Vælg divisioner" }).click();
  const dialog = page.getByRole("dialog", { name: "Vælg divisioner" });
  await dialog.getByRole("checkbox", { name: "Division 3 B" }).check();
  await expect(dialog.getByRole("alert")).toContainText("Dit valg blev ikke gemt.", { timeout: 20_000 });
});

test("vælgeren lukkes, før gemningen fejler: siden siger det, og Prøv igen gemmer", async ({ page }) => {
  const { main, saved, allowSave } = await open(page, "live", { on: true, failSave: true });
  await main.getByRole("button", { name: "Vælg divisioner" }).click();
  const dialog = page.getByRole("dialog", { name: "Vælg divisioner" });
  await dialog.getByRole("checkbox", { name: "Division 3 B" }).check();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  const alert = main.getByRole("alert");
  await expect(alert).toContainText("Dit valg blev ikke gemt.", { timeout: 20_000 });
  allowSave();
  await alert.getByRole("button").click();
  await expect.poll(() => saved.at(-1)).toBe("3");
  await expect(alert).toHaveCount(0);
});

test("390 px: ingen vandret rulning, og trykfladerne er mindst 44 px på touch", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { main } = await open(page, "valgte-divisioner");
  await expect(main.locator("[data-race-row]")).toHaveCount(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const small = await main.locator("[data-race-centre=v2]").locator("a, button").filter({ visible: true }).evaluateAll((els) =>
    (matchMedia("(pointer: coarse)").matches ? els.filter((el) => el.getBoundingClientRect().height < 44).map((el) => el.textContent) : []));
  expect(small).toEqual([]);
});

// ── Ikke dårligere end det gamle Løbscenter (sammenligningen 24/12) ─────────

test("egne løb først, derefter løb uden egne ryttere; tilstanden står altid, også uden egne ryttere", async ({ page }) => {
  const { main } = await open(page, "blandet-dag");
  const rows = main.locator("[data-race-row]");
  await expect(rows).toHaveCount(4);
  // Tastaturets rækkefølge er billedets: på smalle skærme står filmknappen nederst.
  const wide = (page.viewportSize()?.width ?? 0) >= 1280;
  expect(await rows.locator("a[aria-label]").filter({ visible: true }).evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")))).toEqual([
    expect.stringContaining("Ronde van Vlaanderen"), ...(wide ? ["Se løbsfilmen: Omloop Vroeg", "Fuldt resultat: Omloop Vroeg"] : ["Fuldt resultat: Omloop Vroeg", "Se løbsfilmen: Omloop Vroeg"]), "Se løbet: Tour Sans Nous", "Fuldt resultat: GP Middag",
  ]);
  const unridden = rows.nth(2);
  await expect(unridden.getByText("Live", { exact: true }).filter({ visible: true })).toHaveCount(1);
  await expect(unridden.getByText("Dit hold kører ikke med")).toBeVisible();
  await expect(unridden.getByText("Etapen er i gang.", { exact: false })).toBeVisible();
  await expect(unridden.getByRole("progressbar", { name: "Etapens afspilning" })).toBeVisible();
  await expect(rows.nth(0).getByText("om 2 timer 30 min").filter({ visible: true })).toHaveCount(1);
  await expect(rows.nth(0).getByText("Opstillingen er klar, 4 af 4 ryttere valgt.")).toBeVisible();
  await expect(rows.nth(1).getByText("Afsluttet").filter({ visible: true })).toHaveCount(1);
  await expect(main.getByRole("heading", { name: "Resten af din dag" })).toBeVisible();
});

test("kørte løb: top 3 med egen rytter markeret, også uden egne ryttere, og løbsfilmen på egne løb", async ({ page }) => {
  const { main } = await open(page, "blandet-dag");
  const row = (name: string) => main.locator("[data-race-row]").filter({ hasText: name });
  await expect(row("Omloop Vroeg").getByRole("listitem")).toHaveText([/^1\s*Sean Brady$/, /^2\s*Ruben Halvorsen\s*Din rytter$/, /^3\s*Félix Morel$/]);
  await expect(row("Omloop Vroeg").getByText(/Din bedste/)).toHaveCount(0);
  await expect(row("GP Middag").getByRole("listitem")).toHaveText([/^1\s*Marco Testa$/, /^2\s*Sean Brady$/, /^3\s*Louis Prøve$/]);
  await expect(row("GP Middag").getByText("Din rytter")).toHaveCount(0);
  await expect(row("GP Middag").getByRole("link", { name: /Se løbsfilmen/ })).toHaveCount(0);
  await expect(row("Omloop Vroeg").getByRole("link", { name: "Se løbsfilmen: Omloop Vroeg" })).toHaveAttribute("href", "/races/race-early?stage=1");
  // Løb, der stadig afspilles eller ikke er kørt, røber intet.
  await expect(main.locator("[data-race-row]:not([data-race-row=finished]) [data-row-result]")).toHaveCount(0);
  expect(await gold(page)).toEqual(["Se live"]);
});

test("egen rytter uden for top 3: holdets bedste står under etapens top 3", async ({ page }) => {
  const { main } = await open(page, "live");
  const row = main.locator("[data-race-row]").filter({ hasText: "Grand Prix Juniores" });
  await expect(row.getByRole("listitem")).toHaveText([/Marco Testa/, /Sean Brady/, /Louis Prøve/]);
  await expect(row.getByText("Din bedste: 14 Ruben Halvorsen")).toBeVisible();
  await expect(row.getByText("Samlet Fører")).toHaveCount(0);
});

for (const width of [390, 768, 1024, 1280, 1440]) {
  test(`${width} px på dansk og fransk: resultatet står på hver sin linje, og knappernes tekst brydes ikke`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const { main } = await open(page, "blandet-dag");
    await expect(main.locator("[data-row-result]").getByRole("listitem")).toHaveCount(6);
    const danish = await main.locator("[data-row-result]").getByRole("listitem").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)));
    expect(Math.max(...danish)).toBeLessThanOrEqual(22);
    await page.evaluate(() => window.sessionStorage.setItem("e2e_lang", "fr"));
    await page.reload();
    await expect(main.getByRole("link", { name: "Regarder le film de la course: Omloop Vroeg" })).toBeVisible();
    const row = main.locator("[data-race-row]").filter({ hasText: "Omloop Vroeg" });
    await expect(row.getByRole("listitem")).toHaveCount(3);
    const tops = await row.getByRole("listitem").evaluateAll((els) => els.map((el) => [Math.round(el.getBoundingClientRect().top), Math.round(el.getBoundingClientRect().height)]));
    expect(new Set(tops.map(([top]) => top)).size).toBe(3);
    expect(Math.max(...tops.map(([, height]) => height))).toBeLessThanOrEqual(22);
    const lines = await row.locator("a[aria-label]").filter({ visible: true }).evaluateAll((els) => els.map((el) => { const r = document.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].filter((x) => x.height > 12 && x.width > 20).map((x) => Math.round(x.top))).size; }));
    expect(lines).toEqual([1, 1]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });
}

test("resultatet mangler: siden siger det kun, når svaret er tomt, og aldrig efter en fejl", async ({ page }) => {
  const { main } = await open(page, "intet-live");
  const row = main.locator("[data-race-row=finished]");
  await expect(row.getByText("Der er endnu ikke offentliggjort resultater for denne etape.")).toBeVisible();
  await expect(row.getByRole("link", { name: /Se løbsfilmen/ })).toHaveCount(0);
});

test("resultatet kunne ikke hentes: rækken og vejen til løbet er der stadig", async ({ page }) => {
  await stabilizePage(page);
  await page.clock.setFixedTime(FROZEN_NOW);
  await installNetworkMocks(page);
  await installRaceCentre(page, "blandet-dag", { on: true });
  await page.route("**/rest/v1/race_results?**", (route) => (new URL(route.request().url()).searchParams.has("or")
    ? route.fulfill({ status: 400, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: "{}" }) : route.fallback()));
  await login(page);
  const failed = page.waitForResponse((r) => r.url().includes("race_results") && r.status() === 400);
  await page.goto("/race-centre");
  await failed;
  const row = page.locator("[data-race-row]").filter({ hasText: "Omloop Vroeg" });
  await expect(row.getByRole("link", { name: "Fuldt resultat: Omloop Vroeg" })).toBeVisible();
  await expect(row.getByRole("link", { name: "Se løbsfilmen: Omloop Vroeg" })).toBeVisible();
  await expect(page.getByText(/ikke offentliggjort/)).toHaveCount(0);
  // Siden siger det og kan prøve igen (#9723).
  const alert = page.locator("main").getByRole("alert").filter({ hasText: "Etapens resultater kunne ikke indlæses." });
  await expect(alert).toHaveCount(1);
  await page.unroute("**/rest/v1/race_results?**");
  await alert.getByRole("button", { name: "Prøv igen" }).click();
});

test("kun etapeløbenes resultater fejler: endagsløbets top 3 står der stadig", async ({ page }) => {
  await stabilizePage(page);
  await page.clock.setFixedTime(FROZEN_NOW);
  await installNetworkMocks(page);
  await installRaceCentre(page, "begge-slags", { on: true });
  await page.route("**/rest/v1/race_results?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    return query.has("or") && query.get("result_type") === "eq.stage"
      ? route.fulfill({ status: 400, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: "{}" }) : route.fallback();
  });
  await login(page);
  await page.goto("/race-centre");
  await expect(page.getByText("Endags Vinder")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Marco Testa")).toHaveCount(0);
  await expect(page.locator("main").getByRole("alert").filter({ hasText: "Etapens resultater kunne ikke indlæses." })).toHaveCount(1);
});

/** Holder svarene på de kald, `match` peger på, tilbage, til prøven slipper dem. */
async function hold(page: Page, match: (url: string) => boolean) {
  let release = () => {};
  const released = new Promise<void>((done) => { release = done; });
  await page.route("**/rest/v1/**", async (route) => { if (match(route.request().url())) await released; return route.fallback(); });
  return () => release();
}

for (const [title, scene, match, done] of [
  ["resultaterne", "blandet-dag", (url: string) => url.includes("race_results") && url.includes("rank.lte.3"), "Ruben Halvorsen"],
  ["næste løb", "holdet-koerer-ikke-i-dag", (url: string) => /scheduled_at=gt\./.test(url), "Ronde van Vlaanderen"],
  ["at der ikke er flere løb", "ikke-flere-loeb", (url: string) => /scheduled_at=gt\./.test(url), "GP Middag"],
] as const) {
  test(`første visning venter på ${title}, så intet på siden flytter sig bagefter`, async ({ page }) => {
    await stabilizePage(page);
    await page.clock.setFixedTime(FROZEN_NOW);
    await installNetworkMocks(page);
    await installRaceCentre(page, scene, { on: true });
    await login(page);
    const release = await hold(page, match);
    const asked = page.waitForRequest((r) => match(r.url()));
    await page.goto("/race-centre");
    await asked;
    const main = page.locator("main");
    await expect(main.locator("[data-race-centre=v2]").getByRole("status")).toBeVisible();
    await expect(main.locator("[data-race-row]")).toHaveCount(0);
    release();
    await expect(main.getByText(done).filter({ visible: true }).first()).toBeVisible();
    await expect(main.locator("[data-race-row=finished]").getByRole("listitem").first()).toBeVisible();
  });
}

test("holdet kører ikke i dag: divisionens løb kaldes ikke holdets egne", async ({ page }) => {
  const { main } = await open(page, "holdet-koerer-ikke-i-dag");
  await expect(main.getByText("Ingen løb for dit hold i dag")).toBeVisible();
  await expect(main.getByRole("heading", { name: "Division 2 A" })).toBeVisible();
  await expect(main.getByRole("heading", { name: "Dine løb i dag" })).toHaveCount(0);
  await expect(main.locator("[data-race-row]").filter({ hasText: "GP Middag" }).getByRole("listitem")).toHaveCount(3);
});

test("et nyt løb slutter, og svaret fejler: de viste resultater bliver stående", async ({ page }) => {
  const failTables: string[] = [];
  const { main } = await open(page, "blandet-dag", { on: true, failTables });
  await expect(main.locator("[data-row-result]")).toHaveCount(2);
  failTables.push("race_results");
  const failed = page.waitForResponse((r) => r.url().includes("race_results") && r.status() === 400);
  await page.clock.setFixedTime(new Date("2026-08-17T14:41:00Z"));
  await page.clock.fastForward(16_000);
  await failed;
  await expect(main.locator("[data-race-row=finished]")).toHaveCount(3);
  await expect(main.locator("[data-row-result]")).toHaveCount(2);
  await expect(main.getByText(/ikke offentliggjort/)).toHaveCount(0);
});

test("to etapeløb: den sidste etape slutter, mens siden er åben, og resultatet hentes selv", async ({ page }) => {
  const { main, setScene } = await open(page, "to-etapeloeb");
  await expect(main.locator("[data-row-result]")).toHaveCount(3);
  await expect(main.getByText("Beta Anden")).toHaveCount(0);
  // Både løbet og etapenummeret er allerede hentet via de andre etaper; kun parret er nyt.
  setScene("to-etapeloeb-faerdige");
  await page.clock.setFixedTime(new Date("2026-08-17T14:41:00Z"));
  await page.clock.fastForward(61_000);
  await expect(main.locator("[data-race-row=finished]")).toHaveCount(4);
  await expect(main.getByText("Beta Anden")).toBeVisible();
  await expect(main.locator("[data-row-result]")).toHaveCount(4);
  await expect(main.getByText(/ikke offentliggjort/)).toHaveCount(0);
});

test("live-løbet har fremdrift, starttid og navn som link, også uden historie", async ({ page }) => {
  const { main } = await open(page, "live-uden-historie");
  const lead = main.getByRole("region", { name: "Tour de Zone" });
  await expect(lead.getByRole("progressbar", { name: "Etapens afspilning" })).toHaveAttribute("aria-valuenow", "50");
  await expect(lead.getByRole("link", { name: "Tour de Zone", exact: true })).toHaveAttribute("href", "/races/race-live?stage=5");
  await expect(main.getByText("Dagens løb, fra første nedtælling til sidste resultat.")).toBeVisible();
});

test("starttiden bliver stående, når km igen vises", async ({ page }) => {
  const { main } = await open(page, "live");
  const lead = main.getByRole("region", { name: "Tour de Zone" });
  await expect(lead.locator("[data-km-to-go]")).toBeVisible();
  await expect(lead.getByText("I dag kl. 16:15")).toBeVisible();
});

test("ingen løb i dag: det næste løb kan åbnes fra navnet", async ({ page }) => {
  const { main } = await open(page, "ingen-loeb-i-dag");
  await expect(main.getByRole("link", { name: "Ronde van Vlaanderen", exact: true })).toHaveAttribute("href", "/races/race-later?stage=1");
});

test("rundt i divisionerne: foldet sammen med antal, åbnes med tastatur, og valgte løb gentages ikke", async ({ page }) => {
  const { main } = await open(page, "live");
  const others = main.locator("[data-other-divisions]");
  await expect(others.locator("summary")).toContainText(/Rundt i divisionerne\s*2/);
  await expect(others.locator("[data-race-row]")).toHaveCount(0);
  await expect(others.locator("summary").getByText("Live")).toBeVisible();
  await others.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(others.locator("[data-race-row]")).toHaveCount(2);
  await expect(others.locator("[data-race-row]").first()).toContainText("Vuelta Iberica");
  await expect(others.locator("summary").getByText("Live")).toHaveCount(0);
  await expect(others.locator("[data-race-row] a svg")).toHaveCount(0); // afspil-ikonet er kun til egne løb
  await expect(others.getByRole("link", { name: "Se løbet: Vuelta Iberica" })).toBeVisible();
  await expect(others.getByRole("progressbar")).toHaveCount(1);
  // Listen er stadig åben, når spilleren kommer tilbage fra et løb.
  // Som en spiller: tryk på løbet, se løbssiden, og gå tilbage. To hurtige sideindlæsninger afbrød
  // kodefilerne, og appens egen redning genindlæste siden midt i prøven.
  await others.getByRole("link", { name: "Se løbet: Vuelta Iberica" }).click();
  await expect(page).toHaveURL(/\/races\/race-other/);
  await expect(main.getByRole("heading", { name: "Vuelta Iberica", level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/race-centre$/);
  await expect(others.locator("[data-race-row]")).toHaveCount(2);
  await main.getByRole("button", { name: "Vælg divisioner" }).click();
  await page.getByRole("dialog").getByRole("checkbox", { name: "Division 3 B" }).check();
  await page.keyboard.press("Escape");
  await expect(others.locator("[data-race-row]")).toHaveCount(1);
  await expect(main.getByText("Vuelta Iberica")).toHaveCount(1);
});

test("udtagelsens status kan ikke hentes: siden siger det i rækken", async ({ page }) => {
  const { main } = await open(page, "live", { on: true, failSelection: true });
  await expect(main.locator("[data-race-row=upcoming]").getByText("Opstillings-status er ikke tilgængelig for dette løb.")).toBeVisible({ timeout: 20_000 });
});

test("divisionsvalget kan ikke hentes: siden siger det og påstår ikke, at intet er valgt", async ({ page }) => {
  const { main, allowPrefs } = await open(page, "live", { on: true, failPrefs: true });
  await expect(main.getByRole("alert")).toContainText("Dine valgte divisioner kunne ikke hentes.", { timeout: 20_000 });
  await expect(main.getByText("Vælg de divisioner, du vil følge.")).toHaveCount(0);
  allowPrefs();
  await main.getByRole("alert").getByRole("button").click();
  await expect(main.getByText("Vælg de divisioner, du vil følge.")).toBeVisible();
  await expect(main.getByRole("alert")).toHaveCount(0);
});

test("fejlen forsvinder også, når valget bliver hentet ad en anden vej end Prøv igen", async ({ page }) => {
  const { main, allowPrefs } = await open(page, "live", { on: true, failPrefs: true });
  await expect(main.getByRole("alert")).toBeVisible({ timeout: 20_000 });
  allowPrefs();
  await main.getByRole("button", { name: "Vælg divisioner" }).click();
  const box = page.getByRole("dialog").getByRole("checkbox", { name: "Division 3 B" });
  await box.check();
  await expect(main.getByText("Vuelta Iberica")).toBeVisible();
  await box.uncheck();
  await page.keyboard.press("Escape");
  await expect(main.getByText("Vælg de divisioner, du vil følge.")).toBeVisible();
  await expect(main.getByRole("alert")).toHaveCount(0);
});

test("den eneste gemte division er nu holdets egen: siden påstår ikke, at spilleren følger nogen", async ({ page }) => {
  const { main } = await open(page, "fulgt-er-nu-egen");
  await expect(main.getByText("Vælg de divisioner, du vil følge.")).toBeVisible();
  await expect(main.getByText("Ingen løb i dag i de divisioner, du følger.")).toHaveCount(0);
});

test("listen over divisioner fejler: dagens løb vises alligevel", async ({ page }) => {
  const { main, allowTables } = await open(page, "live", { on: true, failTables: ["league_divisions", "team_youth_race_opt_outs"] });
  await expect(main.getByRole("region", { name: "Tour de Zone" })).toBeVisible({ timeout: 20_000 });
  await expect(main.getByText("Dagens løb kunne ikke hentes")).toHaveCount(0);
  await expect(main.getByRole("button", { name: "Vælg divisioner" })).toHaveCount(0);
  const alert = main.getByRole("alert").filter({ hasText: "Dine valgte divisioner kunne ikke hentes." });
  await expect(alert).toBeVisible();
  allowTables();
  await alert.getByRole("button", { name: "Prøv igen" }).click();
  await expect(main.getByRole("button", { name: "Vælg divisioner" })).toBeVisible();
  await expect(alert).toHaveCount(0);
});

test("træningsvalget kan ikke hentes: en ungdomstrup uden ryttere bedes ikke om at udtage", async ({ page }) => {
  const { main } = await open(page, "intet-live", { on: true, failTables: ["team_youth_race_opt_outs"] });
  await expect(main.getByRole("region", { name: "Ronde van Vlaanderen" })).toBeVisible({ timeout: 20_000 });
  await expect(main.getByRole("link", { name: /Udtag ryttere/ })).toHaveCount(0);
});

test("låste løb: hverken et løb uden holdet eller et, hvor alle er udgået, står som næste løb", async ({ page }) => {
  const { main } = await open(page, "laaste-loeb");
  await expect(main.getByRole("region", { name: "Ronde van Vlaanderen" })).toBeVisible();
  for (const name of ["Tour Startet", "Tour de Zone"]) {
    const row = main.locator("[data-race-row=upcoming]").filter({ hasText: name });
    await expect(row.getByText("Dit hold kører ikke med")).toBeVisible();
    await expect(row.getByRole("link", { name: `Se løbet: ${name}` })).toBeVisible();
  }
  await expect(main.getByRole("link", { name: /Udtag ryttere/ })).toHaveCount(0);
});

test("over 60 låste etaper før holdets næste løb: det findes alligevel", async ({ page }) => {
  const { main } = await open(page, "langt-til-naeste");
  await expect(main.getByRole("region", { name: "Ronde van Vlaanderen" })).toBeVisible();
  await expect(main.getByText("Dit hold har ingen kommende løb")).toHaveCount(0);
});

test("et løb, der kører, røber intet resultat, selv om svaret findes", async ({ page }) => {
  const { main } = await open(page, "resultat-under-afspilning");
  await expect(main.getByRole("region", { name: "Tour de Zone" })).toBeVisible();
  await main.locator("[data-other-divisions] summary").click();
  await expect(main.locator("[data-race-row=live]").filter({ hasText: "Vuelta Iberica" })).toBeVisible();
  await expect(main.getByText("Marco Testa")).toBeVisible(); // et kørt løb viser sit resultat
  await expect(main.getByText(/Hemmelig/)).toHaveCount(0);
});

test("divisionsvalget vises fra browserens kopi: siden siger, at kontoens valg ikke kunne hentes", async ({ page }) => {
  await open(page, "valgte-divisioner");
  await expect(page.locator("main").getByText("Vuelta Iberica")).toBeVisible();
  await page.route("**/api/me/ui-prefs**", (route) => route.fulfill({ status: 400, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: "{}" }));
  await page.reload();
  await expect(page.locator("main").getByText("Vuelta Iberica")).toBeVisible();
  await expect(page.locator("main").getByRole("alert")).toContainText("Dine valgte divisioner kunne ikke hentes.", { timeout: 20_000 });
});

test("ikke plads til valget: siden siger det uden en knap, der ikke kan hjælpe", async ({ page }) => {
  const { main } = await open(page, "live", { on: true, tooLong: true });
  await main.getByRole("button", { name: "Vælg divisioner" }).click();
  const dialog = page.getByRole("dialog", { name: "Vælg divisioner" });
  await dialog.getByRole("checkbox", { name: "Division 3 B" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Dit valg blev ikke gemt.");
  await expect(dialog.getByRole("alert").getByRole("button")).toHaveCount(0);
});

test("fanen står åben, til det næste løb er begyndt: et kørt løb står ikke som kommende", async ({ page }) => {
  const { main } = await open(page, "ingen-loeb-i-dag");
  const next = main.getByRole("region", { name: "Ronde van Vlaanderen" });
  await expect(next.locator("[data-countdown]")).toBeVisible();
  await page.clock.setFixedTime(new Date("2026-08-20T12:00:00Z"));
  await page.clock.fastForward(61_000);
  await expect(next.getByRole("link", { name: "Se live" })).toBeVisible();
  await expect(next.locator("[data-countdown]")).toHaveCount(0);
});

test("det øverste kort har samme højde, før og efter historien er hentet", async ({ page, isMobile }) => {
  test.skip(isMobile, "på telefon står felterne under hinanden og vokser med indholdet");
  const { main, releaseTimeline } = await open(page, "live", { on: true, lateTimeline: true });
  const lead = main.getByRole("region", { name: "Tour de Zone" });
  await expect(lead.getByText("Etapen er i gang.", { exact: false })).toBeVisible();
  await expect(lead.getByText(/Journal/)).toBeVisible();
  const before = (await lead.boundingBox())?.height ?? 0;
  releaseTimeline();
  await page.clock.fastForward(16_000);
  await expect(lead.locator("[data-km-to-go]")).toBeVisible();
  await expect(lead.getByText("Sidste hændelse")).toBeVisible();
  expect(Math.abs(((await lead.boundingBox())?.height ?? 0) - before)).toBeLessThanOrEqual(30);
});

test("slukket kontakt: dagens side, og den nye sides kode hentes ikke", async ({ page }) => {
  const chunks: string[] = [];
  page.on("request", (r) => { if (/RaceCentreV2/.test(r.url())) chunks.push(r.url()); });
  const { main } = await open(page, "live", { on: false });
  await expect(main.getByRole("heading", { name: "Dine løb i dag" })).toBeVisible();
  await expect(main.locator("[data-race-centre=v2]")).toHaveCount(0);
  expect(chunks).toEqual([]);
});
