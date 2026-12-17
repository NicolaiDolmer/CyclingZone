// #9514 · Sæsonskiftet i højst tre beskeder bag season_digest_9514.
import { expect, test } from "@playwright/test";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";
import { OTHER_ROWS, SEASON_ROWS, installInbox } from "./9514-inbox-data.ts";

async function open(page: import("@playwright/test").Page, flags: Record<string, boolean>) {
  await installNetworkMocks(page);
  const inbox = await installInbox(page, [...SEASON_ROWS, ...OTHER_ROWS], flags);
  await stabilizePage(page);
  await login(page);
  await page.goto("/notifications");
  await expect(page.getByText("Nyt transfertilbud")).toBeVisible();
  return inbox;
}

test("ni beskeder fra skiftet bliver til tre, og alt kan stadig læses i detaljerne", async ({ page }) => {
  const inbox = await open(page, { season_digest_9514: true });
  await expect(page.getByText("Sæson 6 er slut, sæson 7 er i gang")).toBeVisible();
  await expect(page.getByText("Du blev nummer 1 af 24 og rykker op i Division 3. Din sponsor har betalt 486.864 CZ$. 5 ryttere forlod holdet, og 6 kontrakter udløber efter sæson 7.")).toBeVisible();
  await expect(page.getByText("Bestyrelsen venter på dit svar")).toBeVisible();
  await expect(page.getByText("Årsmødet er indkaldt. Du har 5 dage til at godkende målene.")).toBeVisible();
  await expect(page.getByText("Juniorholdet mangler 2 ryttere")).toBeVisible();
  await expect(page.getByText("4 ryttere. Der skal 6 til for at stille til start.")).toBeVisible();
  // Tre fra skiftet og tilbuddet.
  await expect(page.getByRole("tab", { name: /Mine/ })).toContainText("4");

  await page.getByText("Sæson 6 er slut, sæson 7 er i gang").click();
  for (const detail of ["402 point", "212.500", "Anton Prøve", "David Fiktiv", "Erik Påfund har indstillet karrieren", "Karl Attrap", "Forlæng dem på fanen Kontrakter", "Division 3, pulje B"]) {
    await expect(page.getByText(detail).first()).toBeVisible();
  }
  await expect(page.getByRole("tab", { name: /Mine/ })).toContainText("3");
  expect(inbox.writes[0].ids).toHaveLength(7);

  await page.getByText("Bestyrelsen venter på dit svar").click();
  await expect(page.getByText("Vagn Formand har foreslået")).toBeVisible();
  await page.getByRole("button", { name: "Åbn årsmødet" }).click();
  await expect(page).toHaveURL(/\/board/);
});

test("slukket kontakt: skiftets ni beskeder som før", async ({ page }) => {
  await open(page, {});
  await expect(page.getByText("Sæson 7 er begyndt")).toBeVisible();
  await expect(page.getByText("Sæson 6 er afsluttet")).toBeVisible();
  await expect(page.getByText("Sæson 6 er slut, sæson 7 er i gang")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /Mine/ })).toContainText("10");
});
