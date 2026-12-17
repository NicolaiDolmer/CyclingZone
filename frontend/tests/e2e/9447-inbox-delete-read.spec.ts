// #9447: "Slet læste" i Indbakke kan ikke fortrydes. Prøverne her holder øje med
// alt, der rammer serveren (DELETE og PATCH på notifications), og med listen:
//   1. Intet slettes uden bekræftelse, og alle veje ud af dialogen sletter intet.
//   2. Bekræftelsen giver præcis ét kald, og det rammer kun læste beskeder.
//   3. Dobbelttryk rammer aldrig beskeden bagved (sletter en ulæst eller åbner den).
//   4. Fejler serveren, kommer beskederne tilbage.
//   5. Et kald, der hænger, låser ikke spilleren inde, og listen viser bagefter det,
//      serveren faktisk har. Det virker også i browsere uden AbortSignal.timeout.
//   6. Dialogen læser konsekvensen op, og fokus ender et fornuftigt sted.
import type { Page, Route } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, login, stabilizePage, TEST_USER } from "./fixtures.js";

// Lidt længere end dialogens værn mod dobbeltklik (DOUBLE_PRESS_MS = 500).
const AFTER_DOUBLE_PRESS = 650;

// Fast ur for både prøvedata og browseren (AGENTS.md hard rule 16).
const NOW = Date.parse("2026-12-17T12:00:00.000Z");

// Nok ulæste til, at der altid ligger en række bag dialogens knapper.
const ROWS = Array.from({ length: 14 }, (_, i) => ({
  id: `notif-9447-${i}`,
  user_id: TEST_USER.id,
  type: "board_update",
  title: i % 7 === 6 ? `Læst besked ${i}` : `Ulæst besked ${i}`,
  message: "Opdigtet prøvebesked.",
  related_id: null,
  is_read: i % 7 === 6,
  created_at: new Date(NOW - (i + 1) * 60 * 60 * 1000).toISOString(),
  metadata: {},
}));
const UNREAD = ROWS.filter((row) => !row.is_read).length;

type Writes = { deletes: URLSearchParams[]; patches: URLSearchParams[]; reads: number; release: () => void };

async function openInbox(page: Page, { hold = false, fail = false, hang = false, withoutAbortTimeout = false } = {}): Promise<Writes> {
  let rows = ROWS.map((row) => ({ ...row }));
  let release = () => {};
  const gate = hold ? new Promise<void>((resolve) => { release = resolve; }) : Promise.resolve();
  const writes: Writes = { deletes: [], patches: [], reads: 0, release: () => release() };
  await page.clock.setFixedTime(NOW);
  // Efter uret: Playwrights falske ur lægger selv AbortSignal.timeout ind igen.
  if (withoutAbortTimeout) await page.addInitScript(() => { Reflect.deleteProperty(AbortSignal, "timeout"); });
  await installNetworkMocks(page);
  await stabilizePage(page);
  await page.route("**/rest/v1/notifications**", async (route: Route) => {
    const request = route.request();
    const headers = { ...corsHeaders(request), "Content-Range": `0-${rows.length}/${rows.length}` };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const params = new URL(request.url()).searchParams;
    if (request.method() === "GET" && params.get("select") === "*") writes.reads += 1;
    if (request.method() === "PATCH") writes.patches.push(params);
    if (request.method() === "DELETE") {
      writes.deletes.push(params);
      await gate;
      if (fail) return route.fulfill({ status: 500, headers, contentType: "application/json", body: '{"message":"prøvefejl"}' });
      // Samme filtre som serveren: uden is_read ryger de ulæste også.
      const id = params.get("id");
      const isRead = params.get("is_read");
      rows = rows.filter((row) => !((!id || id.includes(row.id)) && (!isRead || isRead === `eq.${row.is_read}`)));
      // Slettet på serveren, men svaret når aldrig frem.
      if (hang) return;
    }
    return route.fulfill({
      status: 200, headers, contentType: "application/json",
      body: JSON.stringify(request.method() === "GET" ? rows : []),
    });
  });
  await login(page);
  await page.goto("/notifications");
  await expect(page.getByText("Ulæst besked 0")).toBeVisible();
  return writes;
}

const headerButton = (page: Page) => page.locator("header").getByRole("button", { name: "Slet læste" });
const dialogOf = (page: Page) => page.getByRole("dialog", { name: "Slet læste notifikationer?" });
const confirmButton = (page: Page) => dialogOf(page).getByRole("button", { name: "Slet læste" });

async function openDialog(page: Page) {
  await headerButton(page).click();
  await expect(dialogOf(page)).toBeVisible();
  await page.waitForTimeout(AFTER_DOUBLE_PRESS);
}

async function centerOf(page: Page, locator: ReturnType<typeof confirmButton>) {
  const box = await locator.boundingBox();
  expect(box).toBeTruthy();
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
}

async function expectUntouched(page: Page, writes: Writes) {
  await page.waitForTimeout(300);
  expect(writes.deletes).toHaveLength(0);
  expect(writes.patches).toHaveLength(0);
  await expect(page.getByText(/^Ulæst besked/)).toHaveCount(UNREAD);
  await expect(page.getByText(/^Læst besked/)).toHaveCount(ROWS.length - UNREAD);
  await expect(page).toHaveURL(/\/notifications$/);
}

test("knappen i sidehovedet spørger og sletter intet selv", async ({ page }) => {
  const writes = await openInbox(page);
  await openDialog(page);
  await expectUntouched(page, writes);
});

const WAYS_OUT: Record<string, (page: Page) => Promise<void>> = {
  "Annullér": (page) => dialogOf(page).getByRole("button", { name: "Annullér" }).click(),
  "krydset": (page) => dialogOf(page).getByRole("button", { name: "Luk" }).click(),
  "Escape": (page) => page.keyboard.press("Escape"),
  "klik udenfor": (page) => page.mouse.click(8, 8),
};
for (const [name, leave] of Object.entries(WAYS_OUT)) {
  test(`${name} lukker dialogen, sletter intet og giver fokus tilbage til knappen`, async ({ page }) => {
    const writes = await openInbox(page);
    await openDialog(page);
    await leave(page);
    await expect(dialogOf(page)).toHaveCount(0);
    await expect(headerButton(page)).toBeFocused();
    await expectUntouched(page, writes);
  });
}

test("bekræft giver præcis ét kald, kun for læste, og de ulæste bliver", async ({ page }) => {
  const writes = await openInbox(page);
  await openDialog(page);
  await confirmButton(page).click();
  await expect(dialogOf(page)).toHaveCount(0);
  await expect(page.getByText(/^Læst besked/)).toHaveCount(0);
  await expect(page.getByText(/^Ulæst besked/)).toHaveCount(UNREAD);
  await page.waitForTimeout(300);
  expect(writes.deletes).toHaveLength(1);
  expect(writes.deletes[0]?.get("is_read")).toBe("eq.true");
  expect(writes.deletes[0]?.get("user_id")).toBe(`eq.${TEST_USER.id}`);
  expect(writes.patches).toHaveLength(0);
});

test("dobbelttryk på den røde knap rammer ikke beskeden bagved", async ({ page }) => {
  const writes = await openInbox(page);
  await openDialog(page);
  const { x, y } = await centerOf(page, confirmButton(page));
  await page.mouse.click(x, y);
  await page.mouse.click(x, y);
  await expect(dialogOf(page)).toHaveCount(0);
  // Og et tryk mere, lige efter dialogen er væk.
  await page.mouse.click(x, y);
  await page.waitForTimeout(300);
  expect(writes.deletes).toHaveLength(1);
  expect(writes.deletes[0]?.get("is_read")).toBe("eq.true");
  expect(writes.patches).toHaveLength(0);
  await expect(page.getByText(/^Ulæst besked/)).toHaveCount(UNREAD);
  await expect(page).toHaveURL(/\/notifications$/);
});

test("hele rækkens bredde er dækket lige efter lukning, og listen kan bruges igen bagefter", async ({ page }) => {
  const writes = await openInbox(page);
  await openDialog(page);
  const row = page.getByText("Ulæst besked 1", { exact: true });
  const deleteOne = page.getByRole("button", { name: "Slet", exact: true }).first();
  const target = await centerOf(page, deleteOne);
  await dialogOf(page).getByRole("button", { name: "Annullér" }).click();
  await page.mouse.click(target.x, target.y);
  await expectUntouched(page, writes);
  await page.waitForTimeout(AFTER_DOUBLE_PRESS);
  await expect(row).toBeVisible();
  await page.mouse.click(target.x, target.y);
  await expect.poll(() => writes.deletes.length).toBe(1);
  expect(writes.deletes[0]?.get("id")).toBe("eq.notif-9447-0");
});

test("mens der slettes, står dialogen fast med optaget knap og fokus indenfor", async ({ page }) => {
  const writes = await openInbox(page, { hold: true });
  await openDialog(page);
  await confirmButton(page).click();
  await expect(confirmButton(page)).toBeDisabled();
  await expect(confirmButton(page)).toHaveAttribute("aria-busy", "true");
  await expect(dialogOf(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await page.mouse.click(8, 8);
  await dialogOf(page).getByRole("button", { name: "Luk" }).click();
  await expect(dialogOf(page)).toBeVisible();
  writes.release();
  await expect(dialogOf(page)).toHaveCount(0);
  expect(writes.deletes).toHaveLength(1);
});

test("serverfejl: dialogen lukker, fejlen vises, og beskederne er der igen", async ({ page }) => {
  const writes = await openInbox(page, { fail: true });
  await openDialog(page);
  const readsBefore = writes.reads;
  await confirmButton(page).click();
  await expect(dialogOf(page)).toHaveCount(0);
  await expect(page.getByText("Kunne ikke opdatere dine notifikationer. Prøv igen.")).toBeVisible();
  await expect(page.getByText(/^Læst besked/)).toHaveCount(ROWS.length - UNREAD);
  await expect(page.getByText(/^Ulæst besked/)).toHaveCount(UNREAD);
  await expect(headerButton(page)).toBeFocused();
  expect(writes.deletes).toHaveLength(1);
  // Listen hentes stille igen, så den viser det, serveren har.
  await expect.poll(() => writes.reads).toBeGreaterThan(readsBefore);
  await expect(page.getByText(/^Læst besked/)).toHaveCount(ROWS.length - UNREAD);
});

test("hængende kald: dialogen slipper efter 15 sekunder, og listen viser, at serveren nåede at slette", async ({ page }) => {
  test.setTimeout(60_000);
  const writes = await openInbox(page, { hang: true });
  await openDialog(page);
  await confirmButton(page).click();
  await expect.poll(() => writes.deletes.length).toBe(1);
  await expect(confirmButton(page)).toBeDisabled();
  await expect(dialogOf(page)).toHaveCount(0, { timeout: 25_000 });
  await expect(page.getByText("Kunne ikke opdatere dine notifikationer. Prøv igen.")).toBeVisible();
  await expect(page.getByText(/^Læst besked/)).toHaveCount(0);
  await expect(page.getByText(/^Ulæst besked/)).toHaveCount(UNREAD);
  expect(writes.deletes).toHaveLength(1);
});

test("uden AbortSignal.timeout (Chrome 90, iOS 15) slettes de læste stadig med ét kald", async ({ page }) => {
  const writes = await openInbox(page, { withoutAbortTimeout: true });
  expect(await page.evaluate(() => "timeout" in AbortSignal)).toBe(false);
  await openDialog(page);
  await confirmButton(page).click();
  await expect(dialogOf(page)).toHaveCount(0);
  await expect(page.getByText(/^Læst besked/)).toHaveCount(0);
  await expect(page.getByText(/^Ulæst besked/)).toHaveCount(UNREAD);
  expect(writes.deletes).toHaveLength(1);
  expect(writes.deletes[0]?.get("is_read")).toBe("eq.true");
});

test("dobbeltklik på knappen i sidehovedet lukker ikke dialogen igen", async ({ page }) => {
  const writes = await openInbox(page);
  const { x, y } = await centerOf(page, headerButton(page));
  await page.mouse.dblclick(x, y);
  await page.waitForTimeout(300);
  await expect(dialogOf(page)).toBeVisible();
  expect(writes.deletes).toHaveLength(0);
});

test("konsekvensen er knyttet til dialogen, og fokus går til fanen Mine efter sletning", async ({ page }) => {
  await openInbox(page);
  await openDialog(page);
  await expect(dialogOf(page)).toHaveAccessibleDescription(
    "Jeg sletter alle dine læste notifikationer. Du kan ikke få dem tilbage.",
  );
  await confirmButton(page).click();
  await expect(headerButton(page)).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /^Mine/ })).toBeFocused();
});
