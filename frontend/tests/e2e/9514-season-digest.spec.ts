// #9514 · Sæsonskiftet i højst tre beskeder bag season_digest_9514.
import { expect, test } from "@playwright/test";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";
import { OTHER_ROWS, SEASON_ROWS, installInbox, row } from "./9514-inbox-data.ts";

async function open(page: import("@playwright/test").Page, flags: Record<string, boolean>, season = SEASON_ROWS) {
  await installNetworkMocks(page);
  const inbox = await installInbox(page, [...season, ...OTHER_ROWS], flags);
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
  await page.getByRole("button", { name: "Se sæsonen" }).click();
  await expect(page).toHaveURL(/\/seasons\/9514bbbb-0000-4000-8000-000000000006$/);
  await page.goBack();
  // Mødesiden venter på sit svar, så adressen kan læses, før den selv afgør, om mødet er åbent.
  await page.route("**/api/board/meeting", () => {});
  await page.getByRole("button", { name: "Åbn årsmødet" }).click();
  await expect(page).toHaveURL(/\/board\/meeting$/);
});

test("en nedrykning nævnes, selv om placeringen mangler, og en udløbet plan uden årsmøde står for sig selv", async ({ page }) => {
  const coded = (code: string, messageParams: Record<string, unknown>) =>
    ({ metadata: { titleCode: `notif.${code}.title`, messageCode: `notif.${code}.message`, titleParams: {}, messageParams } });
  await open(page, { season_digest_9514: true }, [
    ...SEASON_ROWS.filter((item) => item.type === "season_started"),
    row("down", "board_update", 24, coded("divisionRelegated", { division: 4 })),
    row("plan", "board_update", 24, coded("boardPlanExpired", { headline: "Skuffende", summary: "Målene blev ikke nået.", satisfaction: 25 })),
  ]);
  await expect(page.getByText("Dit hold rykker ned til Division 4. Din sponsor har betalt 486.864 CZ$.")).toBeVisible();
  await expect(page.getByText("Bestyrelsesplan udløbet")).toBeVisible();
  await expect(page.getByRole("tab", { name: /Mine/ })).toContainText("3");
});

test("slukket kontakt: skiftets ni beskeder som før", async ({ page }) => {
  await open(page, {});
  await expect(page.getByText("Sæson 7 er begyndt")).toBeVisible();
  await expect(page.getByText("Sæson 6 er afsluttet")).toBeVisible();
  await expect(page.getByText("Sæson 6 er slut, sæson 7 er i gang")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /Mine/ })).toContainText("10");
});

test("kun sæsonkontakten: under Ulæste bliver den udfoldede skiftelinje stående", async ({ page }) => {
  await installNetworkMocks(page);
  await installInbox(page, [...SEASON_ROWS, ...OTHER_ROWS], { season_digest_9514: true });
  await stabilizePage(page);
  await login(page);
  await page.goto("/notifications?mineFilter=unread");
  await page.getByText("Sæson 6 er slut, sæson 7 er i gang").click();
  await expect(page.getByText("Anton Prøve").first()).toBeVisible();
  await expect(page.getByText("Sæson 6 er slut, sæson 7 er i gang")).toBeVisible();
});

test("et klik på oprykningen til holdet markerer kun skiftets egen besked læst", async ({ page }) => {
  const promoted = SEASON_ROWS.map((item) => item.type !== "season_started" ? item : {
    ...item, metadata: { ...(item.metadata as Record<string, unknown>), squadPromotions: [{ squad: "senior", names: ["Ib Opryk"], overLimit: true }] },
  });
  const inbox = await open(page, { season_digest_9514: true }, promoted);
  await page.getByRole("link", { name: "Dit seniorhold er over loftet. Se truppen." }).click();
  await expect.poll(() => inbox.writes.length).toBe(1);
  expect(inbox.writes[0].ids).toEqual(["notif-9514-ss"]);
});
