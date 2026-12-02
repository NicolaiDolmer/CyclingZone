import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";

async function holdRoadmapList(page: Page) {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    (url) => url.pathname.endsWith("/rest/v1/roadmap_items") && url.searchParams.has("status"),
    async (route) => {
      if (route.request().method() === "GET") {
        started.resolve();
        await release.promise;
      }
      await route.fallback();
    },
  );
  return { started: started.promise, release: release.resolve };
}

function top(locator: Locator) {
  return locator.evaluate((element) => element.getBoundingClientRect().top);
}

const languages = [
  { code: "da", hint: "Log ind for at bedømme planerne og melde fejl.", item: "Eksempel på et planlagt punkt." },
  { code: "en", hint: "Log in to rate the plans and report issues.", item: "Example planned item." },
];

for (const { code, hint, item } of languages) {
  test("guest roadmap search and tabs stay in place in " + code, async ({ page }) => {
    await page.addInitScript((language) => window.localStorage.setItem("cz_lang", language), code);
    await installNetworkMocks(page);
    const list = await holdRoadmapList(page);
    await page.goto("/roadmap");
    await list.started;
    const search = page.getByRole("searchbox");
    const tabs = page.getByRole("tablist");
    const guestHint = page.getByText(hint, { exact: false });

    try {
      await expect(search).toBeVisible();
      await expect(tabs).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const [searchBefore, tabsBefore] = await Promise.all([top(search), top(tabs)]);
      const hintWasVisible = await guestHint.isVisible();
      list.release();

      await expect(page.getByText(item, { exact: true })).toBeVisible();
      await expect(guestHint).toBeVisible();
      expect(await top(search), "search top after the list").toBeCloseTo(searchBefore, 1);
      expect(await top(tabs), "tab bar top after the list").toBeCloseTo(tabsBefore, 1);
      expect(hintWasVisible, "guest hint stays hidden while the list loads").toBe(false);
    } finally {
      list.release();
    }
  });
}

test("signed-in roadmap keeps the guest hint hidden while list and vote data load", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await login(page);
  const list = await holdRoadmapList(page);
  await page.goto("/roadmap");
  await list.started;
  const guestHint = page.getByText(languages[0].hint, { exact: false });

  try {
    await expect(page.getByRole("searchbox")).toBeVisible();
    await expect(guestHint).toHaveCount(0);
  } finally {
    list.release();
  }

  await expect(page.getByText(languages[0].item, { exact: true })).toBeVisible();
  await expect(page.getByRole("radiogroup").first()).toBeVisible();
  await expect(guestHint).toHaveCount(0);
});

