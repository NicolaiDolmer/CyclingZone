// #9723 · Løbscenteret med løbet først, bag race_centre_v2_9723.
import { test, expect } from "./e2e-base.js";
import type { Page } from "@playwright/test";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";
import { FROZEN_NOW, installRaceCentre, type SceneName } from "./9723-race-centre-data.ts";

// Klokkeslættene følger spillerens ur (#9090), og prøverne forventer dansk tid; GitHub kører i UTC.
test.use({ timezoneId: "Europe/Copenhagen" });

async function open(page: Page, scene: SceneName, options: { on: boolean; failSave?: boolean; lateTimeline?: boolean } = { on: true }) {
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

  // Resten af dagen: U23 og junior, én linje og én handling pr. løb, i tidsorden.
  const rest = main.locator("[data-race-row]");
  await expect(rest).toHaveCount(2);
  await expect(rest.nth(0)).toContainText("Grand Prix Juniores");
  await expect(rest.nth(1)).toContainText("Coppa Giovani");
  for (const row of await rest.all()) await expect(row.getByRole("link")).toHaveCount(1);
  // Andres løb vises ikke, før en division er valgt.
  await expect(main.getByText("Vuelta Iberica")).toHaveCount(0);
  await expect(main.getByText("Vælg de divisioner, du vil følge.")).toBeVisible();
});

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
  const small = await main.locator("[data-race-centre=v2]").locator("a, button").evaluateAll((els) =>
    (matchMedia("(pointer: coarse)").matches ? els.filter((el) => el.getBoundingClientRect().height < 44).map((el) => el.textContent) : []));
  expect(small).toEqual([]);
});

test("slukket kontakt: dagens side, og den nye sides kode hentes ikke", async ({ page }) => {
  const chunks: string[] = [];
  page.on("request", (r) => { if (/RaceCentreV2/.test(r.url())) chunks.push(r.url()); });
  const { main } = await open(page, "live", { on: false });
  await expect(main.getByRole("heading", { name: "Dine løb i dag" })).toBeVisible();
  await expect(main.locator("[data-race-centre=v2]")).toHaveCount(0);
  expect(chunks).toEqual([]);
});
