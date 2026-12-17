// #9514 · Ens beskeder samles i Indbakken bag calm_inbox_9514.
import { expect, test } from "@playwright/test";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";
import { ACADEMY_ROWS, OTHER_ROWS, installInbox } from "./9514-inbox-data.ts";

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

test("slukket kontakt: otte beskeder som før", async ({ page }) => {
  await open(page, {});
  await expect(page.getByText(TITLE)).toHaveCount(0);
  await expect(page.getByText("Akademi-signing gennemført")).toHaveCount(4);
  await expect(page.getByText("Kontrakt udløber")).toHaveCount(4);
});
