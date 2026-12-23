// #9329 · Den færdige fælles tabel, vist på Rytterdatabasen bag sin egen slukkede kontakt.
import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { openRiders, STANDARD_ON } from "./lib/riders-standard-table.ts";
import { ABILITY_KEYS } from "../../src/lib/abilities.js";

const table = (page: Page) => page.locator("[data-table-engine='standard']");
const keys = (page: Page) =>
  table(page).locator("thead th[data-col-key]").evaluateAll((ths) => ths.map((th) => (th as HTMLElement).dataset.colKey ?? ""));
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) <= 640;
/** Siden uden Reacts løbenumre (id'er), som skifter for hver tegning. */
const pageHtml = async (page: Page) =>
  (await page.locator("[data-tour='riders-list']").innerHTML())
    .replace(/_r_[0-9a-z]+_/g, "_r_")
    // #9447: React Arias id'er har desuden et tilfældigt tal pr. sideindlæsning.
    .replace(/react-aria\d+-/g, "react-aria-");
const box = async (locator: Locator) => (await locator.boundingBox())!;

async function openColumns(page: Page) {
  await page.getByTestId("table-columns-open").click();
  const sheet = page.getByRole("dialog", { name: "Kolonner" });
  await expect(sheet).toBeVisible();
  return sheet;
}

test.describe("slukket kontakt", () => {
  for (const shared of [false, true]) {
    test(`siden tegnes som før (fælles kontakt ${shared ? "tændt" : "slukket"})`, async ({ page }) => {
      const asked: string[] = [];
      page.on("request", (r) => asked.push(r.url()));
      await openRiders(page, { flags: { tanstack_table_9074: shared } });
      await expect(table(page)).toHaveCount(0);
      await expect(page.locator("[data-tour='riders-list'] [data-potential-value]").first()).toHaveText("74");
      const before = await pageHtml(page);
      expect(asked.filter((url) => /StandardDataTable|StandardVirtualRows/.test(url))).toEqual([]);
      expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("cz-table-standard")))).toEqual([]);

      // Kontakten findes ikke i svaret ovenfor; står den der som slukket, er siden den samme.
      await page.unroute("**/api/feature-flags*");
      await page.route("**/api/feature-flags*", (route) =>
        route.fulfill({ json: { flags: { potential_estimate_display: true, tanstack_table_9074: shared, table_rider_database_9329: false } } }));
      await page.reload();
      await page.getByRole("link", { name: /Testesen/ }).filter({ visible: true }).first().waitFor();
      await expect.poll(() => pageHtml(page)).toBe(before);
    });
  }
});

test("potentiale viser ét skøn for egne ryttere og intet tal for uscoutede", async ({ page }) => {
  await openRiders(page, { flags: STANDARD_ON, riders: 2 });
  // På telefon er navn og data i hver sin tabel med samme rækkeindeks.
  const riderRow = async (name: RegExp) => {
    const row = table(page).locator("tr[data-row-index]").filter({ has: page.getByRole("link", { name }) });
    const index = await row.getAttribute("data-row-index");
    return table(page).locator(`tr[data-row-index='${index}']`);
  };
  const estimate = (await riderRow(/Testesen/)).locator("[data-potential-value]");
  await expect(estimate).toBeVisible();
  await expect(estimate).toHaveText("74");
  const unscouted = await riderRow(/Prøvdahl/);
  await expect(unscouted.getByTestId("potential-estimate-unscouted")).toBeVisible();
  await expect(unscouted.locator("[data-potential-value]")).toHaveCount(0);
});

test.describe("computer", () => {
  test.beforeEach(({ page }) => test.skip(isPhone(page), "computerens form"));

  test("standardrækkefølge, 33 px rækker, fast flag og navn, én aria-sort", async ({ page }) => {
    await openRiders(page, { flags: STANDARD_ON });
    expect((await keys(page)).slice(0, 13)).toEqual([
      "nation", "name", "watchlist", "compare", "rating", "best_role", "potential", "type", "age", "team", "value", "salary", "badges",
    ]);
    const heights = await table(page).locator("tbody tr[data-row-index]").evaluateAll((trs) => [...new Set(trs.map((tr) => tr.getBoundingClientRect().height))]);
    expect(heights).toEqual([33]);
    await expect(table(page).locator("th[aria-sort='descending'], th[aria-sort='ascending']")).toHaveCount(1);

    const flag = table(page).locator("tbody tr").first().locator("td").first();
    const name = table(page).locator("[data-cell='name']").first();
    const before = { flag: await box(flag), name: await box(name) };
    await table(page).locator("table").first().evaluate((el) => {
      let node: HTMLElement | null = el.parentElement;
      while (node && node.scrollWidth <= node.clientWidth) node = node.parentElement;
      node!.scrollLeft = 300;
    });
    expect((await box(flag)).x).toBeCloseTo(before.flag.x, 0);
    expect((await box(name)).x).toBeCloseTo(before.name.x, 0);
    expect(before.flag.x + before.flag.width).toBeCloseTo(before.name.x, 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test("overskriften bliver stående, når man ruller ned", async ({ page }) => {
    await openRiders(page, { flags: STANDARD_ON });
    await table(page).locator("tbody tr").nth(45).scrollIntoViewIfNeeded();
    const head = await box(table(page).locator("thead th").nth(1));
    expect(head.y).toBeGreaterThanOrEqual(0);
    expect(head.y).toBeLessThan(400);
    // En række, man går til med piletast, gemmer sig ikke under overskriften.
    const name = (i: number) => table(page).locator(`tr[data-row-index='${i}'] [data-cell='name'] a`).first();
    await name(45).focus();
    for (let i = 44; i >= 15; i -= 1) await page.keyboard.press("ArrowUp");
    await expect(name(15)).toBeFocused();
    const fixed = await box(table(page).locator("thead th").nth(1));
    expect((await box(name(15))).y).toBeGreaterThanOrEqual(fixed.y + fixed.height - 1);
  });

  test("træk flytter en kolonne, gemmer den på kontoen og sorterer ikke", async ({ page }) => {
    const account = await openRiders(page, { flags: STANDARD_ON });
    const url = page.url();
    const from = await box(table(page).locator("th[data-col-key='age']"));
    const to = await box(table(page).locator("th[data-col-key='rating']"));
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 60, to.y + 10, { steps: 6 });
    await page.mouse.move(to.x + 4, to.y + 10, { steps: 4 });
    await expect(page.getByTestId("column-drop-line")).toBeVisible();
    await page.mouse.up();
    await expect.poll(() => keys(page).then((k) => k.slice(1, 6))).toEqual(["name", "watchlist", "compare", "age", "rating"]);
    await expect.poll(() => account.prefs.table_column_order_rider_database ?? "").toMatch(/^watchlist,compare,age,rating,best_role,potential/);
    expect(page.url()).toBe(url);
    await expect(table(page).getByRole("status")).toHaveText(/Alder er nu nummer 3 af \d+/);

    await page.reload();
    await expect.poll(() => keys(page).then((k) => k.slice(1, 6))).toEqual(["name", "watchlist", "compare", "age", "rating"]);
  });

  test("Escape fortryder et træk", async ({ page }) => {
    const account = await openRiders(page, { flags: STANDARD_ON });
    const from = await box(table(page).locator("th[data-col-key='age']"));
    const to = await box(table(page).locator("th[data-col-key='rating']"));
    await page.mouse.move(from.x + 10, from.y + 10);
    await page.mouse.down();
    await page.mouse.move(to.x + 4, to.y + 10, { steps: 8 });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect((await keys(page)).slice(4, 6)).toEqual(["rating", "best_role"]);
    expect(account.puts).toEqual([]);
  });

  test("tastatur: Shift og pil flytter kolonnen, og fokus følger med", async ({ page }) => {
    await openRiders(page, { flags: STANDARD_ON });
    const button = table(page).locator("th[data-col-key='age'] button");
    await button.focus();
    await page.keyboard.press("Shift+ArrowLeft");
    await expect.poll(() => keys(page).then((k) => k.slice(7, 9))).toEqual(["age", "type"]);
    await expect(button).toBeFocused();
    await page.keyboard.press("Shift+ArrowRight");
    await expect.poll(() => keys(page).then((k) => k.slice(7, 9))).toEqual(["type", "age"]);
    await expect(button).toBeFocused();
  });

  test("pil ned går til samme kolonne i næste række, ellers navnet, aldrig flaget", async ({ page }) => {
    await openRiders(page, { flags: STANDARD_ON });
    const name = (i: number) => table(page).locator(`tr[data-row-index='${i}'] [data-cell='name'] a`).first();
    await name(0).focus();
    await page.keyboard.press("ArrowDown");
    await expect(name(1)).toBeFocused();
    await page.keyboard.press("End");
    await expect(name(49)).toBeFocused();
    await page.keyboard.press("Home");
    await expect(name(0)).toBeFocused();
  });

  test("kolonnevælgeren: skjul, flyt med piletast og nulstil", async ({ page }) => {
    const logged: { item?: string; shown?: boolean }[] = [];
    page.on("request", (r) => {
      if (r.method() !== "POST" || !r.url().includes("/player_events")) return;
      const body = JSON.stringify(r.postDataJSON());
      if (body.includes("table_control_used") && body.includes('"item":"salary"')) logged.push({ item: "salary", shown: body.includes('"shown":true') });
    });
    const account = await openRiders(page, { flags: STANDARD_ON, analytics: true });
    const sheet = await openColumns(page);
    const [shown, hidden] = [sheet.getByTestId("columns-shown"), sheet.getByTestId("columns-hidden")];
    const shownKeys = () => shown.locator("li[data-panel-key]").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.panelKey!));
    // «Vises» er tabellens egen rækkefølge; navnet står altid først og kan ikke skjules.
    expect(await shownKeys()).toEqual(await keys(page));
    await expect(shown.locator("[data-panel-key='name']")).toContainText("Altid først");
    await expect(sheet.getByRole("button", { name: "Skjul Rytter", exact: true })).toHaveCount(0);
    await expect(hidden.locator("li")).toHaveCount(0);
    const total = (await shownKeys()).length;

    // Tastatur: krydset skjuler, og fokus går til næste kolonnes kryds.
    await sheet.getByRole("button", { name: "Skjul Løn", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => keys(page)).not.toContain("salary");
    await expect(hidden.locator("li")).toHaveText(["Løn"]);
    await expect(sheet.getByRole("button", { name: "Skjul Status", exact: true })).toBeFocused();
    await expect(sheet.getByRole("heading", { name: `Vises ${total - 1}` })).toBeVisible();
    await expect(sheet.getByRole("heading", { name: "Skjult 1" })).toBeVisible();
    await expect.poll(() => account.prefs.table_hidden_columns_rider_database).toBe("salary");

    const grip = sheet.getByRole("button", { name: "Flyt Alder", exact: true });
    await grip.focus();
    await page.keyboard.press("ArrowUp");
    await expect(grip).toBeFocused();
    await expect.poll(() => keys(page).then((k) => k.slice(7, 9))).toEqual(["age", "type"]);

    // Plus viser kolonnen igen på den plads, den havde. En skjult kolonne tæller ikke som et trin.
    const status = sheet.getByRole("button", { name: "Flyt Status", exact: true });
    await status.focus();
    await page.keyboard.press("ArrowUp");
    await expect.poll(() => keys(page).then((k) => k.indexOf("value") - k.indexOf("badges"))).toBe(1);
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => keys(page).then((k) => k.indexOf("badges") - k.indexOf("value"))).toBe(1);
    await sheet.getByRole("button", { name: "Vis Løn", exact: true }).click();
    await expect.poll(() => keys(page)).toContain("salary");
    await expect(hidden.locator("li")).toHaveCount(0);
    // Målingen siger, om kolonnen blev vist eller skjult.
    await expect.poll(() => logged).toEqual([{ item: "salary", shown: false }, { item: "salary", shown: true }]);

    await sheet.getByRole("button", { name: /Skjul alle/ }).click();
    await expect.poll(() => keys(page)).not.toContain("climbing");
    await page.getByTestId("columns-reset").click();
    await expect.poll(() => keys(page).then((k) => k.slice(2, 12))).toEqual(["watchlist", "compare", "rating", "best_role", "potential", "type", "age", "team", "value", "salary"]);
    await expect(page.getByTestId("columns-reset")).toBeDisabled();
    await expect.poll(() => account.prefs).toMatchObject({ table_hidden_columns_rider_database: "", table_column_order_rider_database: "" });
    await sheet.getByRole("button", { name: "Færdig", exact: true }).click();
    await expect(sheet).toHaveCount(0);
  });

  test("kolonnevælgeren: træk håndtaget til en ny plads", async ({ page }) => {
    await openRiders(page, { flags: STANDARD_ON });
    const sheet = await openColumns(page);
    const from = await box(sheet.getByRole("button", { name: "Flyt Alder", exact: true }));
    const to = await box(sheet.locator("[data-panel-key='rating']"));
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2, to.y + 4, { steps: 8 });
    await expect(sheet.getByTestId("column-drop-line")).toBeVisible();
    await page.mouse.up();
    await expect.poll(() => keys(page).then((k) => k.slice(1, 6))).toEqual(["name", "watchlist", "compare", "age", "rating"]);
  });

  test("et gammelt valg med ukendte kolonner ødelægger intet", async ({ page }) => {
    const account = await openRiders(page, {
      flags: STANDARD_ON,
      prefs: { table_column_order_rider_database: "findes_ikke,age,rating", table_hidden_columns_rider_database: "name,findes_ikke,salary" },
    });
    await expect.poll(() => keys(page).then((k) => k.filter((key) => ["nation", "name", "age", "team", "value"].includes(key)))).toEqual(["nation", "name", "age", "team", "value"]);
    // Kolonner, som valget ikke kender, står lige efter deres nabo i standardrækkefølgen.
    const now = await keys(page);
    expect(now.indexOf("rating")).toBeGreaterThan(now.indexOf("age"));
    expect(now).toContain("climbing");
    expect(await keys(page)).not.toContain("salary");
    const sheet = await openColumns(page);
    await sheet.getByRole("button", { name: "Vis Løn", exact: true }).click();
    await expect.poll(() => account.prefs.table_hidden_columns_rider_database).toBe("findes_ikke");
  });

  test("bredden holder, når en søgning giver færre ryttere", async ({ page }) => {
    await openRiders(page, { flags: STANDARD_ON });
    const widths = () => table(page).locator("thead th").evaluateAll((ths) => ths.map((th) => Math.round(th.getBoundingClientRect().width)));
    const before = await widths();
    await page.getByTestId("filter-name").fill("Alfa");
    await expect(table(page).locator("tbody tr[data-row-index]")).toHaveCount(5);
    expect(await widths()).toEqual(before);
  });

  test("1440 px: stjerne, Sammenlign, Hold, Værdi og Løn kan ses uden rul", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openRiders(page, { flags: STANDARD_ON });
    const frame = await box(table(page).locator(":scope > div").first());
    for (const key of ["watchlist", "compare", "team", "value", "salary"]) {
      const head = await box(table(page).locator(`th[data-col-key='${key}']`));
      expect(head.x + head.width, key).toBeLessThanOrEqual(frame.x + frame.width);
    }
  });

  test("820 px: computerens form, når kolonnerne kan være der", async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1180 });
    await openRiders(page, { flags: STANDARD_ON });
    await expect(table(page)).toHaveAttribute("data-table-form", "table");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test("Bedste rolle sorteres efter det viste ord", async ({ page }) => {
    await openRiders(page, { flags: STANDARD_ON });
    const words = () => table(page).locator("tbody tr[data-row-index]").evaluateAll((rows) => {
      const index = [...document.querySelectorAll("[data-table-engine='standard'] thead th")].findIndex((th) => (th as HTMLElement).dataset.colKey === "best_role");
      return rows.map((row) => (row as HTMLTableRowElement).cells[index].textContent!.trim());
    });
    const seen = new Set<string>();
    for (const click of [1, 2]) {
      await table(page).locator("th[data-col-key='best_role'] button").click();
      const sorted = async () => {
        const now = await words();
        const up = [...now].sort((a, b) => a.localeCompare(b, "da"));
        const same = (list: string[]) => JSON.stringify(list) === JSON.stringify(now);
        return now.length === 50 && new Set(now).size > 2 ? (same(up) ? "op" : same(up.reverse()) ? "ned" : "usorteret") : "mangler";
      };
      await expect.poll(async () => { const now = await sorted(); return (now === "op" || now === "ned") && !seen.has(now); }, { message: `klik ${click}` }).toBe(true);
      seen.add(await sorted());
    }
    expect([...seen].sort()).toEqual(["ned", "op"]);
  });

  test("smal ramme på en bred skærm giver telefonens form", async ({ page }) => {
    await openRiders(page, { flags: STANDARD_ON });
    await page.locator("[data-tour='riders-list']").evaluate((el) => ((el as HTMLElement).style.width = "420px"));
    await expect(table(page)).toHaveAttribute("data-table-form", "phone");
    await page.locator("[data-tour='riders-list']").evaluate((el) => ((el as HTMLElement).style.width = ""));
    await expect(table(page)).toHaveAttribute("data-table-form", "table");
  });
});

test.describe("telefon", () => {
  test.beforeEach(({ page }) => test.skip(!isPhone(page), "telefonens form"));

  test("navn og tre kolonner uden vandret rul, og knapper overlapper ikke", async ({ page }) => {
    await openRiders(page, { flags: STANDARD_ON });
    await expect(table(page)).toHaveAttribute("data-table-form", "phone");
    expect(await keys(page)).toEqual(["nation", "name", "rating", "potential", "age"]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // Helt ud til skærmens kanter, uden ramme i siderne og uden runde hjørner.
    const frame = table(page).locator(":scope > div").first();
    expect(await box(frame)).toMatchObject({ x: 0, width: page.viewportSize()!.width });
    await expect(frame).toHaveCSS("border-left-width", "0px");
    await expect(frame).toHaveCSS("border-top-left-radius", "0px");
    const rows = await table(page).locator("tbody tr[data-row-index]").evaluateAll((trs) => trs.map((tr) => tr.getBoundingClientRect().height));
    // Ejer 20/12: rollemærket står under ratingen, som i den gamle tabel. Rækken er mindst
    // en knap høj og højst plade, mærke og et navn på to linjer.
    expect(rows.filter((height) => height < 44 || height > 60)).toEqual([]);
    // Kun navnet i feltet, med efternavnet fremhævet, og på én linje, når der er plads.
    const cell = table(page).locator("[data-cell='name']").first();
    await expect(cell).toHaveText("Echo Demo");
    await expect(cell.getByText("Demo", { exact: true })).toHaveCSS("font-weight", "600");
    expect(await cell.getByRole("link").evaluate((a) => a.getBoundingClientRect().height)).toBeLessThan(26);
    // Kolonneknappen har sit navn og står yderst til højre.
    const button = page.getByTestId("table-columns-open");
    await expect(button.getByText("Kolonner", { exact: true })).toBeVisible();
    const spot = await box(button);
    expect(spot.x + spot.width).toBeCloseTo(page.viewportSize()!.width - 16, 0);
    const overlap = await table(page).locator("tbody").evaluate((body) => {
      const rows = [...body.querySelectorAll("tr[data-row-index]")];
      return rows.filter((row) => [...row.querySelectorAll("button, a")].some((el) => {
        const a = el.getBoundingClientRect();
        const b = row.getBoundingClientRect();
        return a.height > 0 && (a.top < b.top - 1 || a.bottom > b.bottom + 1);
      })).length;
    });
    expect(overlap).toBe(0);
  });

  test("ejer 20/12: rollemærket under rating, Nation kan sorteres, land og rolle står i linjen", async ({ page }) => {
    await openRiders(page, { flags: STANDARD_ON });
    await expect(table(page)).toHaveAttribute("data-table-form", "phone");
    // 1) Rollemærket står under ratingens plade, som før kontakten.
    const first = table(page).locator("tbody tr[data-row-index='0']");
    const plate = await box(first.getByText("65", { exact: true }));
    const chip = await box(first.getByText("Klatrer", { exact: true }));
    expect(chip.y).toBeGreaterThanOrEqual(plate.y + plate.height - 1);
    // 2) Nation sorteres fra overskriften over flagene, og «Rytter» dækker ikke trykfladen.
    const nation = page.getByTestId("nation-sort");
    await expect(nation).toHaveAccessibleName("Nation");
    const [flagHead, nameHead] = await Promise.all([box(nation), box(table(page).locator("th[data-col-key='name'] button"))]);
    expect(nameHead.x).toBeGreaterThanOrEqual(flagHead.x + flagHead.width - 1);
    await nation.click();
    await expect(table(page).locator("th[data-col-key='nation']")).toHaveAttribute("aria-sort", /ascending|descending/);
    // 3) Land og Naturlig rolle står i linjen med hele ordene, på egen linje under skifteren.
    const choices = page.getByTestId("table-choices");
    for (const name of ["Land", "Naturlig rolle"]) await expect(choices.getByLabel(name, { exact: true })).toBeVisible();
    const [view, row] = await Promise.all([box(page.getByTestId("table-view")), box(choices)]);
    expect(row.y).toBeGreaterThanOrEqual(view.y + view.height - 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test("pile i kolonnearket flytter, fokus bliver, og valget gemmes", async ({ page }) => {
    const account = await openRiders(page, { flags: STANDARD_ON });
    const sheet = await openColumns(page);
    const up = sheet.getByRole("button", { name: "Flyt Værdi op", exact: true });
    await expect(up).toBeVisible();
    for (let i = 0; i < 12 && (await keys(page))[2] !== "value"; i += 1) await up.click();
    expect((await keys(page))[2]).toBe("value");
    // Øverst er pil op slukket, så fokus flyttes til pil ned.
    await expect(up).toBeDisabled();
    await expect(sheet.getByRole("button", { name: "Flyt Værdi ned", exact: true })).toBeFocused();
    await expect.poll(() => account.prefs.table_phone_column_order_rider_database ?? "").toMatch(/^value,rating,potential/);
    // Computerens rækkefølge er et andet valg og røres ikke.
    expect(account.prefs.table_column_order_rider_database).toBeUndefined();
    for (const button of await sheet.getByTestId("column-panel").getByRole("button").all()) {
      expect((await box(button)).height).toBeGreaterThanOrEqual(44);
    }
    // Skjul en af de tre: den næste rykker ind ved siden af navnet.
    await sheet.getByRole("button", { name: "Skjul Rating", exact: true }).click();
    await expect.poll(() => keys(page)).toEqual(["nation", "name", "value", "potential", "age"]);
    await expect(sheet.getByTestId("columns-hidden").locator("li")).toHaveText(["Rating"]);
  });

  test("Overblik | Evner skifter kolonner, og sorteringen har alle viste kolonner med hele ord", async ({ page }) => {
    await openRiders(page, { flags: STANDARD_ON });
    const view = page.getByTestId("table-view");
    await view.getByRole("button", { name: "Evner", exact: true }).click();
    await expect.poll(() => keys(page)).toEqual(["nation", "name", "climbing", "tempo", "punch"]);
    const heads = await table(page).locator("thead th").evaluateAll((ths) => ths.slice(2).map((th) => (th as HTMLElement).innerText.trim().toLowerCase()));
    expect(heads).toEqual(["klatring", "tempo", "punch"]);
    await view.getByRole("button", { name: "Overblik", exact: true }).click();
    await expect.poll(() => keys(page)).toEqual(["nation", "name", "rating", "potential", "age"]);
  });

  test("#9516 sorteringen har alle sorterbare kolonner, også dem spilleren har skjult", async ({ page }) => {
    await openRiders(page, { flags: STANDARD_ON, prefs: { table_phone_hidden_columns_rider_database: "climbing" } });
    await expect.poll(() => keys(page)).not.toContain("climbing");
    await page.getByTestId("table-filters-open").click();
    const options = await page.getByRole("dialog").getByLabel("Sortér efter").locator("option").allInnerTexts();
    expect(options).toEqual(expect.arrayContaining(["Rating", "Klatring", "Sprint", "Tempo"]));
    expect(options.at(-1)).toBe("Klatring");
  });

  test("hele navnet kan læses ved 360 og 390 px, også i Fuld tabel og efter en drejning", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await openRiders(page, { flags: STANDARD_ON });
    const clipped = () => table(page).locator("[data-name-stack]").evaluateAll((names) =>
      names.filter((el) => {
        const cell = el.closest("td")!.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(el);
        return [...range.getClientRects()].some((r) => r.right > cell.right + 1 || r.bottom > cell.bottom + 1 || r.top < cell.top - 1);
      }).map((el) => el.textContent));
    await expect(table(page).getByText("India Van der Testenberghe").first()).toBeVisible();
    for (const width of [360, 390, 600, 360]) {
      await page.setViewportSize({ width, height: 780 });
      await expect.poll(clipped).toEqual([]);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    const sheet = await openColumns(page);
    await sheet.getByRole("button", { name: "Fuld tabel" }).click();
    await page.keyboard.press("Escape");
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 780 });
      await expect.poll(clipped).toEqual([]);
    }
  });

  test("talentmærket forsvinder ikke: det står i Status, ikke i navnet", async ({ page }) => {
    await openRiders(page, { flags: { ...STANDARD_ON, talent_marks_7879: true } });
    const sheet = await openColumns(page);
    await sheet.getByRole("button", { name: "Fuld tabel" }).click();
    await page.keyboard.press("Escape");
    const [names, data] = [table(page).locator("table").nth(0), table(page).locator("table").nth(1)];
    await expect(data.getByTestId("talent-mark-top_talent")).toBeVisible();
    await expect(names.getByTestId("talent-mark-top_talent")).toHaveCount(0);
  });

  test("bredden måles igen, når rammen bliver bredere", async ({ page }) => {
    await page.setViewportSize({ width: 280, height: 780 });
    await openRiders(page, { flags: STANDARD_ON, lang: "nl" });
    expect((await keys(page)).length).toBeLessThan(5);
    await page.setViewportSize({ width: 412, height: 780 });
    await expect.poll(() => keys(page)).toHaveLength(5);
  });

  test("Fuld tabel: navnet fylder højst halvdelen, og rækkerne flugter", async ({ page }) => {
    await openRiders(page, { flags: STANDARD_ON });
    const sheet = await openColumns(page);
    await sheet.getByRole("button", { name: "Fuld tabel" }).click();
    await page.keyboard.press("Escape");
    await expect(table(page)).toHaveAttribute("data-table-form", "full");
    const [names, data] = [table(page).locator("table").nth(0), table(page).locator("table").nth(1)];
    expect((await box(names)).width).toBeLessThanOrEqual((page.viewportSize()!.width) * 0.6);
    for (const i of [0, 3, 20, 49]) {
      const a = await box(names.locator(`tr[data-row-index='${i}']`));
      const b = await box(data.locator(`tr[data-row-index='${i}']`));
      expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(a.height - b.height)).toBeLessThanOrEqual(1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});

// Ejer 19/12 (#9516): evnerne står i spillets faste rækkefølge (evne-registret), overalt i tabellen.
test("#9516 evnerne følger spillets faste rækkefølge i kolonner, kolonnevælger, Evner og sortering", async ({ page }) => {
  const abilities = (list: (string | undefined)[]) => list.filter((key): key is string => ABILITY_KEYS.includes(key as string));
  await openRiders(page, { flags: STANDARD_ON });
  if (!isPhone(page)) expect(abilities(await keys(page))).toEqual([...ABILITY_KEYS]);
  const sheet = await openColumns(page);
  const panel = await sheet.locator("li[data-panel-key]").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.panelKey));
  expect(abilities(panel)).toEqual([...ABILITY_KEYS]);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  if (!isPhone(page)) return;
  await page.getByTestId("table-view").getByRole("button", { name: "Evner", exact: true }).click();
  await expect.poll(async () => abilities(await keys(page))).toEqual(ABILITY_KEYS.slice(0, 3));
  await page.getByTestId("table-filters-open").click();
  const sort = await page.getByRole("dialog").getByLabel("Sortér efter").locator("option").evaluateAll((els) => els.map((el) => (el as HTMLOptionElement).value));
  expect(abilities(sort)).toEqual([...ABILITY_KEYS]);
});

test.describe("valget gemmes på kontoen eller siger fra", () => {
  const hiddenKey = (page: Page) => (isPhone(page) ? "table_phone_hidden_columns_rider_database" : "table_hidden_columns_rider_database");

  test("kan kontoens valg ikke læses, skrives der intet; bagefter flettes klikket ind", async ({ page }) => {
    const key = hiddenKey(page);
    const account = await openRiders(page, { flags: STANDARD_ON, prefs: { [key]: "salary,team" }, down: { get: true } });
    const sheet = await openColumns(page);
    await sheet.getByRole("button", { name: "Skjul Alder", exact: true }).click();
    const problem = page.getByTestId("columns-not-saved");
    await expect(problem).toContainText("Dit kolonnevalg blev ikke gemt.", { timeout: 15_000 });
    expect(account.puts).toEqual([]);
    expect(account.prefs[key]).toBe("salary,team");
    await expect(page.getByText("Alder er skjult", { exact: false })).toHaveCount(0);

    account.down = {};
    await problem.getByRole("button", { name: "Prøv igen" }).click();
    await expect(problem).toHaveCount(0);
    await expect.poll(() => account.prefs[key].split(",").sort()).toEqual(["age", "salary", "team"]);
    await expect.poll(() => keys(page)).not.toContain("age");
  });

  test("en mislykket gemning siges højt, også når arket er lukket", async ({ page }) => {
    const account = await openRiders(page, { flags: STANDARD_ON, down: { put: true } });
    const sheet = await openColumns(page);
    await sheet.getByRole("button", { name: "Skjul Alder", exact: true }).click();
    await expect(page.getByTestId("columns-not-saved")).toBeVisible({ timeout: 15_000 });
    await sheet.getByRole("button", { name: "Færdig", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("columns-not-saved")).toBeVisible();
    account.down = {};
    await page.getByTestId("columns-not-saved").getByRole("button", { name: "Prøv igen" }).click();
    await expect.poll(() => account.prefs[hiddenKey(page)]).toBe("age");
    await expect(page.getByTestId("columns-not-saved")).toHaveCount(0);
  });

  test("telefonens og computerens valg er hver sit", async ({ page }) => {
    const other = isPhone(page) ? "table_column_order_rider_database" : "table_phone_column_order_rider_database";
    await openRiders(page, { flags: STANDARD_ON, prefs: { [other]: "salary,value,age,rating" } });
    expect((await keys(page)).filter((k) => k !== "watchlist" && k !== "compare")[2]).toBe("rating");
  });
});

test("et aktivt filter fjernes med ét klik", async ({ page }) => {
  await openRiders(page, { flags: STANDARD_ON }, "/riders?min_age=20");
  const chips = page.getByTestId("table-active-filters");
  await expect(chips).toBeVisible();
  await chips.getByRole("button").first().click();
  await expect(chips).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).searchParams.has("min_age")).toBe(false);
});

for (const lang of ["en", "da", "es", "fr", "nl"]) {
  test(`overskrifterne flyder ikke ud over deres kolonne (${lang})`, async ({ page }) => {
    await openRiders(page, { flags: STANDARD_ON, lang });
    const bad = await table(page).locator("thead th").evaluateAll((ths) =>
      ths.filter((th) => th.scrollWidth > th.clientWidth + 1).map((th) => (th as HTMLElement).dataset.colKey));
    expect(bad).toEqual([]);
    // Ingen overskrift brydes inde i et ord: højst én linje pr. ord og én til pilen.
    const broken = await table(page).locator("thead th button > span").evaluateAll((spans) =>
      spans.filter((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.bottom / 6)));
        return lines.size > (el.textContent ?? "").trim().split(/[\s-]+/).length + 1;
      }).map((el) => el.textContent));
    expect(broken).toEqual([]);
    if (isPhone(page)) expect(await keys(page)).toHaveLength(5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test("skærmlæser: tabel og kolonneark uden axe-fejl", async ({ page }) => {
  await openRiders(page, { flags: STANDARD_ON });
  const tableScan = await new AxeBuilder({ page }).include("[data-table-engine='standard']").analyze();
  expect(tableScan.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  await openColumns(page);
  const sheetScan = await new AxeBuilder({ page }).include("[role='dialog']").analyze();
  expect(sheetScan.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
});
