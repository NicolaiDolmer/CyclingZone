// #8931 · En besked fra spillet i flere afsnit vises som afsnit i Indbakken.
import { expect, test } from "@playwright/test";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";
import { installInbox, row } from "./9514-inbox-data.ts";

test("afsnittene i en besked fra spillet står hver for sig", async ({ page }) => {
  await installNetworkMocks(page);
  await installInbox(page, [row("notice", "admin_notice", 5, { title: "Besked", message: "Første afsnit.\n\nAndet afsnit." })], {});
  await stabilizePage(page);
  await login(page);
  await page.goto("/notifications");
  const message = page.getByText("Første afsnit.");
  await expect(message).toBeVisible();
  // innerText følger det, spilleren ser: uden linjeskift på skærmen er det ét mellemrum.
  expect(await message.innerText()).toBe("Første afsnit.\n\nAndet afsnit.");
});
