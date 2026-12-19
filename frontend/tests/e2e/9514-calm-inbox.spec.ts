// #9514 · Ens beskeder samles i Indbakken bag calm_inbox_9514.
import { expect, test } from "@playwright/test";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";
import { ACADEMY_ROWS, OTHER_ROWS, installInbox, row } from "./9514-inbox-data.ts";

const TITLE = "4 ryttere skrev under med akademiet";
const NAMES = "Søren Lindegreen, Émile Vauclarin, Mads Tornager og Rhys Penhallow. Deres kontrakter løber til og med sæson 6.";

async function open(page: import("@playwright/test").Page, flags: Record<string, boolean>) {
  await installNetworkMocks(page);
  const inbox = await installInbox(page, [...ACADEMY_ROWS, ...OTHER_ROWS], flags);
  await stabilizePage(page);
  await login(page);
  await page.goto("/notifications");
  await expect(page.getByText("Nyt transfertilbud")).toBeVisible();
  return inbox;
}

test("fire underskrifter er én besked, og alle otte rækker følger med, når den læses og slettes", async ({ page }) => {
  const inbox = await open(page, { calm_inbox_9514: true });
  await expect(page.getByText(TITLE)).toBeVisible();
  await expect(page.getByText(NAMES)).toBeVisible();
  await expect(page.getByText("Kontrakt udløber")).toHaveCount(0);
  // Fanen tæller beskeder, som spilleren ser dem: den samlede og tilbuddet.
  await expect(page.getByRole("tab", { name: /Mine/ })).toContainText("2");

  const toggle = page.getByRole("button", { name: "Vis detaljer" }).first();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("link", { name: "Rhys Penhallow" })).toBeVisible();
  await expect(page.getByText("Kontrakt til og med sæson 6")).toHaveCount(4);
  await expect(page.getByText("Forlæng kontrakterne på fanen Kontrakter under Mit hold.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Åbn kontrakter" })).toBeVisible();
  await expect(page.getByRole("tab", { name: /Mine/ })).toContainText("1");
  expect(inbox.writes).toHaveLength(1);
  expect(inbox.writes[0].ids).toHaveLength(8);

  await page.getByRole("button", { name: "Slet alle" }).click();
  await expect(page.getByText(TITLE)).toHaveCount(0);
  expect(inbox.rows().filter((item) => item.id.includes("signed") || item.id.includes("contract"))).toHaveLength(0);
});

test("under Ulæste bliver en udfoldet samlet linje stående, til filteret skiftes", async ({ page }) => {
  // Også de gamle samlede linjer, som ikke hører til kontakten: en auktion og et løb.
  const params = { metadata: { messageParams: { race: "Ronde Prøve" } } };
  const older = [
    row("bid-1", "auction_outbid", 30, { related_id: "9514-auktion", title: "Overbudt", message: "Første bud" }),
    row("bid-2", "auction_outbid", 25, { related_id: "9514-auktion", title: "Overbudt", message: "Andet bud" }),
    row("race", "race_result", 40, { related_id: "9514-loeb", title: "Resultat", message: "Dit hold kom i mål", ...params }),
    row("win", "career_milestone", 40, { related_id: "9514-loeb", title: "Første sejr", message: "Emil Eksempel vandt", ...params }),
  ];
  await installNetworkMocks(page);
  await installInbox(page, [...ACADEMY_ROWS, ...older, ...OTHER_ROWS], { calm_inbox_9514: true });
  await stabilizePage(page);
  await login(page);
  await page.goto("/notifications?mineFilter=unread");

  const list = page.locator("main div.divide-y > div");
  await expect(list).toHaveCount(4);
  const lines = [TITLE, "Overbudt", "Ronde Prøve: resultatet er klar"];
  for (const line of lines) await page.getByText(line).first().click();
  // Alle tre er læst nu, men står stadig foldet ud.
  await expect(page.getByRole("tab", { name: /Mine/ })).toContainText("1");
  await expect(page.getByText("Kontrakt til og med sæson 6")).toHaveCount(4);
  await expect(page.getByText("Første bud")).toBeVisible();
  for (const line of lines) await expect(page.getByText(line).first()).toBeVisible();
  // Foldet sammen igen bliver linjen også stående.
  await page.getByText(TITLE).click();
  await expect(page.getByText("Kontrakt til og med sæson 6")).toHaveCount(0);
  await expect(list).toHaveCount(4);

  const filter = page.locator("main select").first();
  await filter.selectOption("all");
  await filter.selectOption("unread");
  await expect(list).toHaveCount(1);
  await expect(page.getByText("Nyt transfertilbud")).toBeVisible();
});

test("slukket kontakt: en læst auktionsgruppe forsvinder fra Ulæste som før", async ({ page }) => {
  const older = [
    row("bid-1", "auction_outbid", 30, { related_id: "9514-auktion", title: "Overbudt", message: "Første bud" }),
    row("bid-2", "auction_outbid", 25, { related_id: "9514-auktion", title: "Overbudt", message: "Andet bud" }),
  ];
  await installNetworkMocks(page);
  await installInbox(page, [...older, ...OTHER_ROWS], {});
  await stabilizePage(page);
  await login(page);
  await page.goto("/notifications?mineFilter=unread");
  const list = page.locator("main div.divide-y > div");
  await expect(list).toHaveCount(2);
  await page.getByText("Overbudt").first().click();
  await expect(list).toHaveCount(1);
  await expect(page.getByText("Nyt transfertilbud")).toBeVisible();
});

test("et gammelt gemt \"tændt\" samler intet, mens serveren svarer \"slukket\"", async ({ page }) => {
  await installNetworkMocks(page);
  const inbox = await installInbox(page, [...ACADEMY_ROWS, ...OTHER_ROWS], {});
  // Serverens svar holdes tilbage, til prøven slipper det (seneste route vinder).
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/feature-flags**", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    await held;
    return route.fallback();
  });
  await page.addInitScript(() => localStorage.setItem("cz_inbox_digests_9514", JSON.stringify({ calm_inbox_9514: true })));
  await stabilizePage(page);
  await login(page);
  await page.goto("/notifications");
  // Mens svaret venter: listen som på main, ingen samlet linje at markere eller slette.
  await expect(page.getByText("Akademi-signing gennemført")).toHaveCount(4);
  await expect(page.getByText(TITLE)).toHaveCount(0);
  release();
  await expect(page.getByText("Akademi-signing gennemført")).toHaveCount(4);
  await expect(page.getByText(TITLE)).toHaveCount(0);
  expect(inbox.writes).toHaveLength(0);
  expect(await page.evaluate(() => localStorage.getItem("cz_inbox_digests_9514"))).toBeNull();
});

test("slukket kontakt: otte beskeder som før", async ({ page }) => {
  await open(page, {});
  await expect(page.getByText(TITLE)).toHaveCount(0);
  await expect(page.getByText("Akademi-signing gennemført")).toHaveCount(4);
  await expect(page.getByText("Kontrakt udløber")).toHaveCount(4);
});
