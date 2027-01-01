import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, previewPeakBoard } from "../../src/preview/planningWorkbenchMock.ts";

// #8419 (ejer 1/1): Form vises rytter for rytter (Trup) eller løb for løb (Løb). Den samme plan i begge.
const isPhone = () => test.info().project.name.startsWith("mobile");
const NAMES = [["Joris S.", "Tielemans"], ["Guillermo", "Fuentes"], ["Jan", "Lewandowski"]];
type Board = ReturnType<typeof previewPeakBoard>;
const addDays = (n: number) => new Date(Date.parse(`${PLANNING_PREVIEW_TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function setup(page: Page, { locking = true, lang = "da", planned = false, overMonth = false } = {}) {
  const calls: Array<{ path: string; body: any }> = [];
  const base = previewPeakBoard();
  const window = (raceId: string) => (base.races.find((r) => r.id === raceId) as any).peakWindow;
  // Et løb, hvis formtop er begyndt, og ét længere ude.
  const ahead = base.races.filter((r) => r.date > addDays(4)).sort((a, b) => a.date.localeCompare(b.date));
  const [near, far, rest] = ahead;
  if (overMonth) {
    // Den længste dato: et løb fra den sidste dag i måneden til et stykke ind i den næste.
    const d = new Date(`${PLANNING_PREVIEW_TODAY}T00:00:00Z`);
    const last = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 2, 0);
    Object.assign(far, { date: new Date(last).toISOString().slice(0, 10), dateEnd: new Date(last + 6 * 86_400_000).toISOString().slice(0, 10) });
  }
  const suggest = (raceId: string, i: number) => ({
    id: `s-${i}-${raceId}`, targetRaceId: raceId, targetRaceName: base.races.find((r) => r.id === raceId)!.name, isSuggestion: true, suggestionReason: "suitability",
    windowStart: window(raceId).window_start, windowEnd: window(raceId).window_end, locked: false, status: "pending", value: null, paybackCollisions: [],
  });
  const state = {
    ...base,
    races: base.races.map((r) => ({ ...r, peakWindow: r.id === near.id && locking ? { ...(r as any).peakWindow, window_start: PLANNING_PREVIEW_TODAY } : { ...(r as any).peakWindow, window_start: r.date } })),
    riders: base.riders.map((r, i) => ({ ...r, firstname: NAMES[i]?.[0] ?? r.firstname, lastname: NAMES[i]?.[1] ?? r.lastname, peaks: i === 0 ? [suggest(near.id, i), suggest(far.id, i)] : i < 4 ? [suggest(near.id, i)] : [] })),
  } as unknown as Board;
  const on = (pattern: string, handle: (route: Route) => unknown) => page.route(pattern, async (route) => {
    if (route.request().method() === "OPTIONS") await route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    else await handle(route);
  });
  await on("**/api/feature-flags**", (route) => json(route, { flags: { planning_workbench: true, planning_v2_default_8419: true } }));
  await on("**/api/races/selection/season**", (route) => json(route, PLANNING_SEASON_SEED));
  const accept = (riderId: string, raceId: string) => {
    const r = state.riders.find((x) => x.id === riderId)!;
    (r as any).peaks = [...r.peaks.filter((p) => p.targetRaceId !== raceId), { ...suggest(raceId, 99), id: `p-${riderId}-${raceId}`, isSuggestion: false, value: { floor: 6, ceiling: 29, current: null, payback: -14 } }];
  };
  if (planned) for (const r of state.riders.slice(0, 4)) { (r as any).peaks = []; accept(r.id, near.id); accept(r.id, far.id); }
  await on("**/api/peak-plans**", (route) => json(route, state));
  await on("**/api/peak-plans/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/peak-plans", "");
    if (path === "/board") return json(route, state);
    calls.push({ path, body: route.request().postDataJSON() });
    if (path === "/bulk") {
      const plans = route.request().postDataJSON().plans;
      for (const p of plans) accept(p.rider_id, p.target_race_id);
      return json(route, { ok: true, created: plans.length, skipped: [] });
    }
    if (path === "/dismiss-suggestions") {
      const r = state.riders.find((x) => x.id === route.request().postDataJSON().rider_id)!;
      (r as any).peaks = r.peaks.filter((p) => !p.isSuggestion);
    }
    return json(route, { ok: true });
  });
  await on("**/api/peak-plans", (route) => {
    const body = route.request().postDataJSON();
    calls.push({ path: "", body });
    accept(body.rider_id, body.target_race_id);
    return json(route, { ok: true });
  });
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await login(page);
  await page.addInitScript((l) => localStorage.setItem("cz_lang", l), lang);
  await page.goto("/planning/workbench?mode=season&lens=form");
  const view = page.getByTestId("season-matrix-view");
  const list = view.getByTestId("season-form-list");
  await expect(list).toBeVisible();
  const pick = (name: string) => view.getByRole("button", { name, exact: true }).click();
  return { calls, near, far, rest, view, list, pick };
}

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

const noSideScroll = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test("Trup er valgt første gang, valget huskes, og sæsonens løb står kun i de tre andre faner", async ({ page }) => {
  const { view, list, pick } = await setup(page);
  await expect(list).toHaveAttribute("data-view", "squad");
  await expect(view.getByTestId("season-timeline")).toHaveCount(0);
  await pick("Løb");
  await expect(list).toHaveAttribute("data-view", "race");
  await expect(view.getByTestId("season-timeline")).toHaveCount(0);
  await noSideScroll(page);
  await page.goto("/planning/workbench?mode=season&lens=form");
  await expect(list).toHaveAttribute("data-view", "race");
  await pick("Udtagelser");
  await expect(view.getByTestId("season-timeline")).toBeVisible();
});

test("de tre valg står på samme plads i alle tre visninger", async ({ page }) => {
  const { view, pick } = await setup(page);
  const at = async () => (await view.getByRole("button", { name: "Trup", exact: true }).boundingBox())!;
  const first = await at();
  for (const name of ["Løb", "Sæson", "Trup"]) {
    await pick(name);
    const now = await at();
    expect([now.x, now.y]).toEqual([first.x, first.y]);
  }
});

test("et forslag accepteres i Løb og står som formtop i Trup, og begge viser det samme", async ({ page }) => {
  const { calls, near, list, pick } = await setup(page);
  const plan = () => list.evaluate((el) => [...el.querySelectorAll<HTMLElement>('[data-testid="form-suggestion"], [data-testid="form-peak"]')].map((row) => {
    const rider = row.dataset.rider ?? row.closest<HTMLElement>("[data-rider]")!.dataset.rider;
    const race = row.dataset.race ? row.textContent!.match(/· ([^·]+?)(Låser|Acceptér|\+|$)/)![1].trim() : row.closest("section")!.querySelector("h3")!.textContent!.split(" · ")[0];
    return `${row.dataset.testid} ${rider} ${race}`;
  }).sort());
  const squad = await plan();
  expect(squad).toHaveLength(5);
  await pick("Løb");
  expect(await plan()).toEqual(squad);
  await list.getByRole("button", { name: `Acceptér forslaget til Jan Lewandowski: ${near.name}` }).click();
  await expect(list.getByTestId("form-peak")).toHaveCount(1);
  expect(calls).toHaveLength(1);
  expect(calls[0].body.target_race_id).toBe(near.id);
  const after = await plan();
  await pick("Trup");
  expect(await plan()).toEqual(after);
  await expect(list.getByTestId("form-peak")).toContainText("+6 til +29 form");
});

test("Nulstil i Løb siger, at begge rytterens forslag er fjernet", async ({ page }) => {
  const { near, list, view, pick } = await setup(page);
  await pick("Løb");
  await list.getByTestId("form-race").filter({ hasText: near.name }).getByRole("button", { name: "Nulstil forslagene til Joris S. Tielemans" }).click();
  await expect(view.getByTestId("season-form-toast")).toContainText("2 forslag til Joris S. Tielemans er fjernet");
  await expect(list.getByTestId("form-suggestion")).toHaveCount(3);
});

test("Acceptér alle siger først, hvor mange der låser, og gør intet ved Fortryd", async ({ page }) => {
  const { calls, near, list, pick } = await setup(page);
  for (const name of ["Trup", "Løb"]) {
    await pick(name);
    await list.getByRole("button", { name: "Acceptér alle" }).click();
    const ask = page.getByRole("dialog");
    await expect(ask).toContainText("Vil du acceptere alle 5 forslag?");
    await expect(ask).toContainText("4 af dem låser med det samme");
    await expect(ask).toContainText(near.name);
    await expect(ask).toContainText("4 ryttere");
    await ask.getByRole("button", { name: "Fortryd" }).click();
    await expect(ask).toHaveCount(0);
  }
  expect(calls).toHaveLength(0);
  await list.getByRole("button", { name: "Acceptér alle" }).click();
  await page.getByTestId("form-accept-all-confirm").click();
  await expect(list.getByTestId("form-peak")).toHaveCount(5);
  expect(calls.map((c) => c.path)).toEqual(["/bulk"]);
  expect(calls[0].body.plans).toHaveLength(5);
});

test("Acceptér alle spørger ikke, når intet låser", async ({ page }) => {
  const { calls, list } = await setup(page, { locking: false });
  await expect(list.getByText("Låser med det samme", { exact: true })).toHaveCount(0);
  await list.getByRole("button", { name: "Acceptér alle" }).click();
  await expect(list.getByTestId("form-peak")).toHaveCount(5);
  expect(calls).toHaveLength(1);
});

test("rytterens rude åbner lige under ham i begge visninger og lukker igen", async ({ page }) => {
  const { near, list, view, pick } = await setup(page);
  for (const name of ["Trup", "Løb"]) {
    await pick(name);
    const scope = name === "Trup" ? list : list.getByTestId("form-race").filter({ hasText: near.name });
    const button = scope.getByRole("button").filter({ hasText: "Guillermo Fuentes" });
    await button.click();
    const drawer = view.getByTestId("season-form-drawer");
    await expect(drawer).toHaveCount(1);
    await expect(drawer).toContainText(/\d+ år/);
    // Løbets navn må ikke skæres af i ruden.
    const cut = await drawer.getByText(`Formtop til ${near.name}`).first().evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(cut).toBeLessThanOrEqual(0);
    const [b, d] = [(await button.boundingBox())!, (await drawer.boundingBox())!];
    expect(d.y).toBeGreaterThan(b.y);
    expect(d.y - b.y).toBeLessThan(200);
    await button.click();
    await expect(drawer).toHaveCount(0);
  }
});

test("Vælg rytter og Vælg løb og rytter giver en formtop til det valgte løb", async ({ page }) => {
  const { calls, far, rest, list, pick } = await setup(page);
  await pick("Løb");
  const block = list.getByTestId("form-race").filter({ hasText: far.name });
  const riders = block.getByRole("combobox", { name: `Vælg rytter til ${far.name}` });
  await riders.selectOption({ index: 1 });
  await expect(block.getByTestId("form-peak")).toHaveCount(1);
  expect(calls[0].body.target_race_id).toBe(far.id);
  const other = list.getByTestId("form-other-races");
  await other.getByRole("combobox", { name: "Vælg løb" }).selectOption(rest.id);
  await other.getByRole("combobox", { name: `Vælg rytter til ${rest.name}` }).selectOption({ index: 1 });
  await expect(list.getByTestId("form-race").filter({ hasText: rest.name }).getByTestId("form-peak")).toHaveCount(1);
  expect(calls[1].body.target_race_id).toBe(rest.id);
});

test("telefon: hele navnet står på én linje i Løb, og intet rører naboen", async ({ page }) => {
  test.skip(!isPhone(), "computeren har plads til navnet");
  const { list, pick } = await setup(page);
  await pick("Løb");
  for (const [first, last] of NAMES) {
    const name = list.getByTestId("form-rider-name").filter({ hasText: `${first} ${last}` }).first();
    const lines = await name.evaluate((el) => { const range = document.createRange(); range.selectNodeContents(el); return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size; });
    expect(lines, `${first} ${last}`).toBe(1);
  }
  const overlaps = await list.evaluate((el) => [...el.querySelectorAll('[data-testid="form-suggestion"]')].filter((row) => {
    const name = row.querySelector('[data-testid="form-rider-name"]')!.getBoundingClientRect();
    return [...row.querySelectorAll("button")].slice(1).some((b) => b.getBoundingClientRect().left < name.right);
  }).length);
  expect(overlaps).toBe(0);
  const small = await list.evaluate((el) => [...el.querySelectorAll("button, select")].filter((b) => b.getBoundingClientRect().height < 44 || b.getBoundingClientRect().width < 40).map((b) => b.textContent));
  expect(small).toEqual([]);
});

for (const width of [360, 390]) {
  for (const lang of ["da", "fr"]) {
    test(`telefon ${width} px på ${lang}: en planlagt formtop rører ikke navn, løb og knapper`, async ({ page }) => {
      test.skip(!isPhone(), "computeren måles for sig");
      await page.setViewportSize({ width, height: 844 });
      const { view, list } = await setup(page, { lang, planned: true });
      for (const name of lang === "fr" ? ["Effectif", "Courses"] : ["Trup", "Løb"]) {
        await view.getByRole("button", { name, exact: true }).click();
        await expect(list.getByTestId("form-worth").locator("visible=true").first()).toContainText("+6");
        await expect(list.getByTestId("form-locks-on").locator("visible=true").first()).toContainText(lang === "fr" ? /verrouill/i : /^Låser \d/);
        await noSideScroll(page);
        const hits = await list.evaluate((el) => [...el.querySelectorAll('[data-testid="form-peak"]')].flatMap((row) => {
          const range = document.createRange(), seen = (e: Element) => e.getBoundingClientRect().width > 0;
          const buttons = [...row.querySelectorAll("button, select")].filter(seen).filter((b) => !b.querySelector('[data-testid="form-rider-name"]'));
          const texts = [...row.querySelectorAll("span")].filter((e) => seen(e) && !e.children.length && e.textContent!.trim() && !e.closest("select"));
          return texts.flatMap((e) => { range.selectNodeContents(e); return [...range.getClientRects()].flatMap((t) => buttons.filter((b) => !b.contains(e)).map((b) => b.getBoundingClientRect()).filter((b) => t.left < b.right - 1 && b.left < t.right - 1 && t.top < b.bottom - 1 && b.top < t.bottom - 1).map(() => e.textContent)); });
        }));
        expect(hits).toEqual([]);
        // Intet ord deles midt over: hvert navn faar plads til sit laengste ord.
        expect(await list.evaluate((el) => [...el.querySelectorAll('[data-testid="form-rider-name"]')].filter((n) => [...n.childNodes].some((c) => { const text = c.textContent!; let at = 0; return text.split(" ").some((w) => { const range = document.createRange(); range.setStart(c, at); range.setEnd(c, at + w.length); at += w.length + 1; return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1; }); })).map((n) => n.textContent))).toEqual([]);
      }
    });
  }
}

for (const [lang, squad, races] of [["nl", "Selectie", "Koersen"], ["fr", "Effectif", "Courses"], ["es", "Plantilla", "Carreras"], ["da", "Trup", "Løb"]]) {
  test(`telefon 360 px på ${lang}: et forslag rører ikke knapperne, og intet ord deles, i Trup og Løb`, async ({ page }) => {
    test.skip(!isPhone(), "computeren måles for sig");
    await page.setViewportSize({ width: 360, height: 844 });
    const { list, pick } = await setup(page, { lang, overMonth: true });
    for (const name of [squad, races]) {
      await pick(name);
      await expect(list.getByTestId("form-suggestion").first()).toBeVisible();
      await noSideScroll(page);
      const found = await list.evaluate((el) => [...el.querySelectorAll('[data-testid="form-suggestion"]')].flatMap((row) => {
        const buttons = [...row.querySelectorAll("button, select")].filter((b) => b.getBoundingClientRect().width > 0);
        const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT), range = document.createRange(), bad: string[] = [];
        for (let node = walk.nextNode(); node; node = walk.nextNode()) {
          if (node.parentElement!.closest("select")) continue;
          const others = buttons.filter((b) => !b.contains(node)).map((b) => b.getBoundingClientRect());
          for (const word of node.textContent!.matchAll(/\S+/g)) {
            range.setStart(node, word.index); range.setEnd(node, word.index + word[0].length);
            const rects = [...range.getClientRects()];
            if (new Set(rects.map((t) => Math.round(t.top))).size > 1) bad.push(`delt: ${word[0]}`);
            if (rects.some((t) => others.some((b) => t.left < b.right - 1 && b.left < t.right - 1 && t.top < b.bottom - 1 && b.top < t.bottom - 1))) bad.push(`rører: ${word[0]}`);
          }
        }
        return bad;
      }));
      expect(found, name).toEqual([]);
    }
  });
}

for (const width of [800, 1024, 1280]) {
  for (const lang of ["fr", "nl"]) {
    test(`ingen vandret rulning ved ${width} px på ${lang} i Trup og Løb`, async ({ page }) => {
      test.skip(test.info().project.name !== "desktop-chromium", "bredden sættes her");
      await page.setViewportSize({ width, height: 900 });
      const { view, list } = await setup(page, { lang });
      for (const name of lang === "fr" ? ["Effectif", "Courses"] : ["Selectie", "Koersen"]) {
        await view.getByRole("button", { name, exact: true }).click();
        await noSideScroll(page);
        const spill = await list.evaluate((el) => [...el.querySelectorAll("button, select")].filter((b) => b.getBoundingClientRect().right > el.getBoundingClientRect().right).length);
        expect(spill).toBe(0);
      }
    });
  }
}

test("en side, der har stået åben over midnat, siger stadig til, før formtoppe låser", async ({ page }) => {
  const { calls, list } = await setup(page, { locking: false });
  await page.clock.setFixedTime(new Date(`${addDays(5)}T11:00:00Z`));
  // Siden kan hente ny dato i samme øjeblik og sluge ét tryk; den må aldrig acceptere uden at spørge.
  const dialog = page.getByRole("dialog");
  await expect(async () => {
    if (!(await dialog.isVisible())) await list.getByRole("button", { name: "Acceptér alle" }).click({ timeout: 2000 });
    await expect(dialog).toContainText("låser med det samme", { timeout: 2000 });
  }).toPass();
  expect(calls).toHaveLength(0);
});

test("eget løb valgt ved et forslag: svaret siger, at forslagene er opdateret", async ({ page }) => {
  const { calls, rest, list, view } = await setup(page);
  const row = list.getByTestId("form-rider-row").filter({ hasText: "Joris S. Tielemans" });
  await row.getByRole("combobox", { name: "Formtop-mål for Joris S. Tielemans" }).first().selectOption(rest.id);
  await expect(view.getByTestId("season-form-toast")).toContainText("Assistenten har opdateret sine forslag");
  expect(calls[0].body.target_race_id).toBe(rest.id);
});

test("ruden lukker, når forslaget nulstilles, og rytteren følger med fra Trup til Sæson", async ({ page }) => {
  const { near, list, view, pick } = await setup(page);
  await list.getByRole("button").filter({ hasText: "Jan Lewandowski" }).click();
  await pick("Sæson");
  await expect(view.getByTestId("season-form-drawer")).toContainText("Jan Lewandowski");
  await pick("Løb");
  await expect(view.getByTestId("season-form-drawer")).toHaveCount(0);
  await list.getByTestId("form-race").filter({ hasText: near.name }).getByRole("button").filter({ hasText: "Jan Lewandowski" }).click();
  await expect(view.getByTestId("season-form-drawer")).toHaveCount(1);
  await list.getByRole("button", { name: "Nulstil forslagene til Jan Lewandowski" }).first().click();
  await expect(view.getByTestId("season-form-drawer")).toHaveCount(0);
});
