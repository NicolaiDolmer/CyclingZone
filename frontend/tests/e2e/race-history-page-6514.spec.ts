// #6514 trin 2 · Løbssiden (/race-archive/:navn) efter ejerens valg 8/12:
// B's rekordlinje + palmarès-matrix (sæson = tidsakse) og A's vindere pr.
// sæson, plus "mest succesfulde" med rettede tal.
//
// Siden henter højst 2 requests: races-metadata og RPC'en
// race_history_summary. Her svares begge med opdigtede data over 7 sæsoner
// (ejerkrav: matrixen vises med mere end 5 sæsoner). Sæson 1-2 har ryttere
// uden rider_id, som i prod: de vises med navn, uden flag og uden link.
//
// Sidste test tager billederne (desktop 1440 + mobil 390). De skrives til
// pr-screens/6514-race-page/ når CZ_WRITE_COMMITTED_SHOTS=1, ellers til
// frontend/test-results/evidence/ (fixtures.evidenceShotPath).
import type { Page, Route } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { readFileSync } from "node:fs";
import { installNetworkMocks, login, stabilizePage, json, evidenceShotPath } from "./fixtures.js";

const RACE = "Giro della Penisola";

interface Who { id: string | null; name: string; nat: string | null; team: string }
const R = {
  ramirez: { id: "r-ramirez", name: "Marcos Ramírez", nat: "CO", team: "Andes Velo" },
  brivio: { id: "r-brivio", name: "Federico Brivio", nat: "IT", team: "Lago Racing" },
  roussel: { id: "r-roussel", name: "Quentin Roussel", nat: "FR", team: "Côte Cycling" },
  whitfield: { id: "r-whitfield", name: "Gus Whitfield", nat: "AU", team: "Southern Cross" },
  kjaer: { id: "r-kjaer", name: "Mads Kjær", nat: "DK", team: "Nordlys" },
  ortega: { id: "r-ortega", name: "Iván Ortega", nat: "CO", team: "Andes Velo" },
  caruso: { id: null, name: "Luca Caruso", nat: null, team: "Lago Racing" },
  vos: { id: null, name: "Pieter Vos", nat: null, team: "Polder Pro" },
  hale: { id: null, name: "Owen Hale", nat: null, team: "Southern Cross" },
} satisfies Record<string, Who>;

// Pr. sæson: [vinder, 2., 3.], point, bjerg, ungdom.
const SEASONS: [number, [Who, Who, Who], Who, Who, Who][] = [
  [7, [R.ramirez, R.brivio, R.kjaer], R.roussel, R.brivio, R.kjaer],
  [6, [R.whitfield, R.ramirez, R.ortega], R.roussel, R.ortega, R.whitfield],
  [5, [R.ramirez, R.roussel, R.brivio], R.kjaer, R.ramirez, R.ortega],
  [4, [R.roussel, R.brivio, R.whitfield], R.roussel, R.brivio, R.roussel],
  [3, [R.brivio, R.ortega, R.roussel], R.whitfield, R.ortega, R.kjaer],
  [2, [R.caruso, R.vos, R.hale], R.vos, R.hale, R.caruso],
  [1, [R.hale, R.caruso, R.vos], R.caruso, R.vos, R.hale],
];

function summaryPayload() {
  const finals = SEASONS.flatMap(([season, podium, pts, kom, yng]) => {
    const f = (type: string, rank: number, w: Who) => ({
      season, raceId: `giro-s${season}`, type, rank, riderId: w.id, name: w.name, nat: w.nat, teamId: null, team: w.team,
    });
    return [f("gc", 1, podium[0]), f("gc", 2, podium[1]), f("gc", 3, podium[2]), f("points", 1, pts), f("mountain", 1, kom), f("young", 1, yng)];
  });
  const key = (w: Who) => w.id ?? `n:${w.name}`;
  const rider = (w: Who, wins: number, podiums: number, jerseys: number, stageWins: number, stageTop3: number, points: number) =>
    ({ key: key(w), name: w.name, nat: w.nat, wins, podiums, jerseys, stageWins, stageTop3, points, seasons: [] });
  return {
    editions: SEASONS.map(([season]) => ({ season, raceId: `giro-s${season}` })),
    finals,
    riders: [
      rider(R.ramirez, 2, 3, 1, 8, 15, 2140),
      rider(R.roussel, 1, 3, 4, 5, 12, 1980),
      rider(R.brivio, 1, 4, 3, 4, 11, 1755),
      rider(R.whitfield, 1, 2, 2, 3, 9, 1320),
      rider(R.hale, 1, 2, 2, 2, 6, 880),
      rider(R.caruso, 1, 2, 2, 2, 5, 860),
      rider(R.ortega, 0, 2, 3, 1, 7, 1010),
      rider(R.kjaer, 0, 2, 3, 1, 6, 930),
      rider(R.vos, 0, 2, 2, 0, 3, 540),
    ],
    stageWinRecord: [rider(R.ramirez, 2, 3, 1, 8, 15, 2140)],
  };
}

// Trin 3: fanernes egen RPC (race_history_tabs). 5 etaper pr. udgave (sæson 1
// kun 4), vinder roterer. Ingen sæson: den følger af raceId.
function tabsPayload() {
  return {
    stageWinners: SEASONS.flatMap(([season, podium, pts, kom]) => {
      const pool = [podium[0], podium[1], pts, kom, podium[2]];
      const n = season === 1 ? 4 : 5;
      return pool.slice(0, n).map((w, i) => ({
        raceId: `giro-s${season}`, stage: i + 1, riderId: w.id, name: w.name, nat: w.nat, teamId: `t-${w.team}`, team: w.team,
      }));
    }),
    teams: [
      { teamId: "t-Andes Velo", team: "Andes Velo", wins: 2, podiums: 5, stageWins: 9, jerseys: 4, teamWins: 2, editions: 6 },
      { teamId: "t-Lago Racing", team: "Lago Racing", wins: 2, podiums: 6, stageWins: 7, jerseys: 4, teamWins: 1, editions: 7 },
      { teamId: "t-Côte Cycling", team: "Côte Cycling", wins: 1, podiums: 3, stageWins: 6, jerseys: 5, teamWins: 2, editions: 5 },
      { teamId: "t-Southern Cross", team: "Southern Cross", wins: 2, podiums: 4, stageWins: 5, jerseys: 3, teamWins: 1, editions: 5 },
      { teamId: "t-Nordlys", team: "Nordlys", wins: 0, podiums: 2, stageWins: 3, jerseys: 3, teamWins: 1, editions: 4 },
      { teamId: "t-Polder Pro", team: "Polder Pro", wins: 0, podiums: 3, stageWins: 2, jerseys: 2, teamWins: 0, editions: 2 },
    ],
  };
}

async function setup(page: Page): Promise<{ rpcCalls: number; restCalls: number; tabsCalls: number }> {
  const counts = { rpcCalls: 0, restCalls: 0, tabsCalls: 0 };
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/rest/v1/rpc/race_history_summary", (route: Route) => {
    counts.rpcCalls += 1;
    return json(route, summaryPayload());
  });
  await page.route("**/rest/v1/rpc/race_history_tabs", (route: Route) => {
    counts.tabsCalls += 1;
    return json(route, tabsPayload());
  });
  await page.route("**/rest/v1/races?**", (route: Route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.get("select")?.includes("squad")) return route.fallback();
    counts.restCalls += 1;
    // Som i prod: alle udgaver har samme edition_year. Uden created_at som
    // sidste nøgle får siden en vilkårlig (ældre) udgave med 21 etaper.
    const newestFirst = /created_at\.desc/.test(url.searchParams.get("order") ?? "");
    return json(route, [{ race_type: "stage_race", stages: newestFirst ? 17 : 21, squad: "senior" }]);
  });
  await page.route("**/rest/v1/race_results?**", (route: Route) => route.abort());
  await login(page);
  return counts;
}

async function gotoRace(page: Page) {
  await page.goto(`/race-archive/${encodeURIComponent(RACE)}?type=stage_race&pool=1`);
  await expect(page.getByRole("heading", { name: RACE })).toBeVisible();
}

// Overskriften viser den nyeste udgaves etapetal, ikke en tilfældig udgaves.
test("overskriften viser den nyeste udgaves etaper", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setup(page);
  await gotoRace(page);
  await expect(page.getByText(/17 etaper/)).toBeVisible();
  await expect(page.getByText(/21 etaper/)).toHaveCount(0);
});

test.describe("løbssiden #6514", () => {
  test("rekordlinje, palmarès over 7 sæsoner og rettede tal, med højst 2 requests", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const counts = await setup(page);
    await gotoRace(page);

    // Rekordlinjen (B).
    const records = page.getByTestId("race-history-records");
    await expect(records.getByText("Flest samlede sejre")).toBeVisible();
    await expect(records.getByText("Marcos Ramírez").first()).toBeVisible();
    await expect(records.getByText("Flest etapesejre")).toBeVisible();
    await expect(records.getByText("8", { exact: true })).toBeVisible();
    await expect(records.getByText("Vandt samlet og ungdom")).toBeVisible();
    await expect(records.getByText("Stærkeste nation")).toBeVisible();

    // Palmarès-matrixen: 7 sæsoner som kolonner, nyeste først, hver linker til udgaven.
    const matrix = page.getByTestId("race-history-matrix");
    await expect(matrix).toBeVisible();
    const heads = matrix.locator("thead th a");
    await expect(heads).toHaveCount(7);
    await expect(heads.first()).toHaveText(/Sæson 7/);
    await expect(heads.first()).toHaveAttribute("href", "/races/giro-s7");
    await expect(heads.last()).toHaveText(/Sæson 1/);
    for (const row of ["Vinder", "Nr. 2", "Nr. 3", "Point", "Bjerg", "Ungdom"]) {
      await expect(matrix.getByRole("rowheader", { name: row })).toBeVisible();
    }

    // Sæson 1-2: rytter uden id = navn uden link (ingen profil at åbne).
    const hale = matrix.locator('[data-rider-key="n:Owen Hale"]').first();
    await expect(hale).toBeVisible();
    await expect(hale.getByRole("link")).toHaveCount(0);
    await expect(matrix.locator('[data-rider-key="r-ramirez"]').first().getByRole("link")).toBeVisible();

    // Hover fremhæver alle rytterens celler.
    await matrix.locator('[data-rider-key="r-brivio"]').first().hover();
    await expect(matrix.locator('[data-rider-key="r-brivio"].bg-cz-accent\\/10')).toHaveCount(6);
    // Samme fremhævning med tastaturet, og den slukker, når fokus forlader navnet.
    await page.mouse.move(0, 0);
    await expect(matrix.locator(".bg-cz-accent\\/10")).toHaveCount(0);
    const brivioLink = matrix.locator('[data-rider-key="r-brivio"]').first().getByRole("link");
    await brivioLink.focus();
    await expect(matrix.locator('[data-rider-key="r-brivio"].bg-cz-accent\\/10')).toHaveCount(6);
    await brivioLink.blur();
    await expect(matrix.locator(".bg-cz-accent\\/10")).toHaveCount(0);
    // Hjørnecellen er tom og må ikke være en kolonneoverskrift uden tekst.
    await expect(matrix.locator("thead th:empty")).toHaveCount(0);

    // Vindere pr. sæson (A) bag den segmenterede kontrol.
    await page.getByRole("button", { name: "Vindere pr. sæson" }).click();
    const winners = page.getByTestId("race-history-winners");
    await expect(winners.getByRole("row")).toHaveCount(8);

    // Mest succesfulde: rettede kolonner, ingen "top-3" over alle resultattyper.
    const best = page.getByTestId("race-history-best");
    await expect(best.getByRole("columnheader", { name: "Samlede sejre" })).toBeVisible();
    await expect(best.getByRole("columnheader", { name: "Etape-top-3" })).toBeVisible();
    await expect(best.getByText("På tværs af 7 udgaver")).toBeVisible();

    // Budget: én RPC + ét races-kald, aldrig race_results. Fanernes RPC
    // hentes først, når en fane åbnes.
    expect(counts.rpcCalls).toBe(1);
    expect(counts.restCalls).toBe(1);
    expect(counts.tabsCalls).toBe(0);
  });

  test("mobil: vindere pr. sæson i stedet for matrixen", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setup(page);
    await gotoRace(page);
    await expect(page.getByTestId("race-history-matrix")).toBeHidden();
    // Mobil: kontrollen har ingen palmarès (ingen matrix på telefon).
    await expect(page.getByTestId("race-history-view-desktop")).toBeHidden();
    await expect(page.getByTestId("race-history-view-mobile").getByRole("button", { name: "Palmarès" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Vindere pr. sæson" })).toBeVisible();
    await expect(page.getByTestId("race-history-winners")).toBeVisible();
    await expect(page.getByTestId("race-history-winners").getByRole("row")).toHaveCount(8);

    // Mest succesfulde: tabellen kan scrolles vandret, og navnekolonnen bliver stående.
    const scroller = page.getByTestId("race-history-best").locator("[data-scroll-x]");
    const widths = await scroller.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(widths.scroll).toBeGreaterThan(widths.client);
    // En linje under tabellen viser flere kolonner, indtil man har scrollet til enden.
    const hint = page.getByTestId("race-history-best").locator("[data-scroll-hint]");
    await expect(hint).toBeVisible();
    const nameCell = page.getByTestId("race-history-best").locator("tbody tr").first().locator("td").first();
    const before = await nameCell.boundingBox();
    await scroller.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
    const after = await nameCell.boundingBox();
    expect(Math.round(after!.x)).toBe(Math.round(before!.x));
    await expect(hint).toHaveCount(0);
  });

  test("trin 3: fanerne Hold og Etapevindere på desktop", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const counts = await setup(page);
    await gotoRace(page);
    const view = page.getByTestId("race-history-view-desktop");

    await view.getByRole("button", { name: "Hold" }).click();
    const teams = page.getByTestId("race-history-teams");
    await expect(teams.locator("tbody tr")).toHaveCount(6);
    await expect(teams.getByRole("columnheader", { name: "Holdkonkurrence" })).toBeVisible();
    await expect(teams.getByRole("link", { name: "Andes Velo" })).toBeVisible();

    await view.getByRole("button", { name: "Etapevindere" }).click();
    const matrix = page.getByTestId("race-history-stage-matrix");
    await expect(matrix.locator("thead th a")).toHaveCount(7);
    await expect(matrix.getByRole("rowheader")).toHaveCount(5);
    await expect(matrix.getByRole("rowheader", { name: "Etape 5" })).toBeVisible();
    // Sæson 1 havde kun 4 etaper: cellen for etape 5 er en streg.
    await expect(matrix.locator("tbody tr").last().locator("td").last()).toHaveText("–");

    // Fanernes RPC hentes én gang og caches: tilbage til Hold henter ikke igen.
    await view.getByRole("button", { name: "Palmarès" }).click();
    await view.getByRole("button", { name: "Hold" }).click();
    await expect(teams.locator("tbody tr")).toHaveCount(6);
    expect(counts.rpcCalls).toBe(1);
    expect(counts.restCalls).toBe(1);
    expect(counts.tabsCalls).toBe(1);
  });

  test("trin 3: fanen viser skeleton, derefter fejl med Prøv igen", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await setup(page);
    let fail = true;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    await page.route("**/rest/v1/rpc/race_history_tabs", async (route: Route) => {
      await gate;
      if (fail) return route.fulfill({ status: 500, contentType: "application/json", body: '{"message":"boom"}' });
      return json(route, tabsPayload());
    });
    await gotoRace(page);
    await page.getByTestId("race-history-view-desktop").getByRole("button", { name: "Hold" }).click();
    const state = page.getByTestId("race-history-tab-state");
    await expect(state).toBeVisible();
    await expect(state.getByRole("alert")).toHaveCount(0);
    release();
    await expect(state.getByText("Kunne ikke hente fanen. Intet er gået tabt.")).toBeVisible();
    fail = false;
    await state.getByRole("button", { name: "Prøv igen" }).click();
    await expect(page.getByTestId("race-history-teams").locator("tbody tr")).toHaveCount(6);
  });

  test("trin 3: mobil skifter mellem vindere, hold og etapevindere", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setup(page);
    await gotoRace(page);
    const view = page.getByTestId("race-history-view-mobile");
    await expect(view.getByRole("button")).toHaveCount(3);
    await view.getByRole("button", { name: "Etapevindere" }).click();
    const list = page.getByTestId("race-history-stage-list");
    await expect(list.getByRole("link", { name: /Sæson 7/ })).toBeVisible();
    await expect(list.locator("tbody tr")).toHaveCount(5);
    await list.getByRole("button", { name: "Forrige sæson" }).click();
    await expect(list.getByRole("link", { name: /Sæson 6/ })).toBeVisible();
    // Sæson 1 havde kun 4 etaper: listen viser ikke en etape 5, der aldrig blev kørt.
    for (let i = 0; i < 5; i += 1) await list.getByRole("button", { name: "Forrige sæson" }).click();
    await expect(list.getByRole("link", { name: /Sæson 1/ })).toBeVisible();
    await expect(list.locator("tbody tr")).toHaveCount(4);
    await expect(page.getByTestId("race-history-winners")).toBeHidden();
    await view.getByRole("button", { name: "Hold" }).click();
    await expect(page.getByTestId("race-history-teams").locator("tbody tr")).toHaveCount(6);
  });

  // Dirigent 16/12: lange holdnavne brydes over højst to linjer på telefon, aldrig "…".
  test("trin 3: lange holdnavne kan læses helt på mobil i begge faner", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setup(page);
    const long = "AI Pinnacle Cycling Collective";
    const payload = tabsPayload();
    payload.teams[0].team = long;
    payload.stageWinners.forEach((w) => { w.team = long; w.name = "Maximiliano Fernández de la Torre"; });
    await page.route("**/rest/v1/rpc/race_history_tabs", (route: Route) => json(route, payload));
    await gotoRace(page);
    const view = page.getByTestId("race-history-view-mobile");
    for (const [tab, testId] of [["Hold", "race-history-teams"], ["Etapevindere", "race-history-stage-list"]] as const) {
      await view.getByRole("button", { name: tab }).click();
      const name = page.getByTestId(testId).getByText(long).first();
      await expect(name).toBeVisible();
      expect(await name.evaluate((el) => {
        const cell = el.closest("td") as HTMLElement;
        return {
          clipped: cell.scrollWidth > cell.clientWidth,
          lines: new Set([...el.getClientRects()].map((r) => Math.round(r.top))).size,
          pageScrolls: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        };
      })).toEqual({ clipped: false, lines: 2, pageScrolls: false });
    }
    // Et langt rytternavn i etapelisten brydes også i stedet for at blive klippet.
    const rider = page.getByTestId("race-history-stage-list").getByText("Maximiliano Fernández de la Torre").first();
    await page.getByTestId("race-history-view-mobile").getByRole("button", { name: "Etapevindere" }).click();
    await expect(rider).toBeVisible();
    expect(await rider.evaluate((el) => el.scrollWidth <= el.clientWidth && getComputedStyle(el).whiteSpace !== "nowrap")).toBe(true);
  });

  // Dirigent 16/12: uden ?pool= (fx linket fra sæsonafslutningen) har samme sæson
  // flere udgaver. De skal kunne skelnes på divisionen i alle visninger.
  const POOLS = [
    { pool: 8, label: "Division 4 — A", tier: 4, pool_index: 0 },
    { pool: 9, label: "Division 4 — B", tier: 4, pool_index: 1 },
  ];
  const SEASONS_ALL = [7, 6];
  const setupAllPools = async (page: Page) => {
    const counts = await setup(page);
    const w = (who: Who) => ({ riderId: who.id, name: who.name, nat: who.nat, teamId: null, team: who.team });
    // B før A i svaret: siden skal selv sætte divisionerne i rækkefølge.
    const eds = SEASONS_ALL.flatMap((season) => [...POOLS].reverse().map((p) => ({ season, raceId: `v-${p.pool}-s${season}` })));
    await page.route("**/rest/v1/rpc/race_history_summary", (route: Route) => json(route, {
      ...summaryPayload(), editions: eds,
      finals: eds.map((e, i) => ({ raceId: e.raceId, type: "gc", rank: 1, ...w([R.ramirez, R.brivio, R.kjaer, R.ortega][i]) })),
    }));
    await page.route("**/rest/v1/rpc/race_history_tabs", (route: Route) => json(route, {
      ...tabsPayload(), stageWinners: eds.map((e) => ({ raceId: e.raceId, stage: 1, ...w(R.roussel) })),
    }));
    await page.route("**/rest/v1/races?**", (route: Route) => {
      const url = new URL(route.request().url());
      if (!url.searchParams.get("select")?.includes("squad")) return route.fallback();
      counts.restCalls += 1;
      const limit = Number(url.searchParams.get("limit") ?? 1000);
      return json(route, eds.map((e) => {
        const p = POOLS.find((x) => e.raceId.startsWith(`v-${x.pool}-`))!;
        return { id: e.raceId, race_type: "stage_race", stages: 1, squad: "senior", division: { tier: p.tier, pool_index: p.pool_index, label: p.label } };
      }).slice(0, limit));
    });
    return counts;
  };
  const ALL_LABELS = SEASONS_ALL.flatMap((season) => POOLS.map((p) => `Sæson ${season} ${p.label.replace(" — ", " ")}`));
  // Ejer 16/12: navnet i databasen har en lang tankestreg, siden viser det uden.
  const clean = (texts: string[]) => texts.map((x) => x.replace(/\s+/g, " ").trim());

  test("uden valgt division: sæsonen viser sin division i alle visninger", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const counts = await setupAllPools(page);
    await page.goto(`/race-archive/${encodeURIComponent(RACE)}`);
    const view = page.getByTestId("race-history-view-desktop");
    const matrix = page.getByTestId("race-history-matrix");
    await expect(matrix.locator("thead th a")).toHaveCount(4);
    expect(clean(await matrix.locator("thead th a").allInnerTexts()).map((x) => x.toLowerCase())).toEqual(ALL_LABELS.map((x) => x.toLowerCase()));
    await view.getByRole("button", { name: "Vindere pr. sæson" }).click();
    expect(clean(await page.getByTestId("race-history-winners").locator("tbody tr td:first-child").allInnerTexts())).toEqual(ALL_LABELS);
    await view.getByRole("button", { name: "Etapevindere" }).click();
    const stages = page.getByTestId("race-history-stage-matrix");
    await expect(stages.locator("thead th a")).toHaveCount(4);
    expect(clean(await stages.locator("thead th a").allInnerTexts()).map((x) => x.toLowerCase())).toEqual(ALL_LABELS.map((x) => x.toLowerCase()));
    // Stadig ét races-kald.
    expect(counts.restCalls).toBe(1);

    // Telefon: bladringen går aldrig fra "Sæson 7" til "Sæson 7".
    await page.setViewportSize({ width: 390, height: 844 });
    const list = page.getByTestId("race-history-stage-list");
    const seen: string[] = [];
    for (let i = 0; i < ALL_LABELS.length; i += 1) {
      if (i > 0) await list.getByRole("button", { name: "Forrige udgave" }).click();
      await expect(list.locator('a[href^="/races/"]').first()).toHaveAttribute("href", `/races/v-${POOLS[i % 2].pool}-s${SEASONS_ALL[Math.floor(i / 2)]}`);
      seen.push(...clean([await list.locator('a[href^="/races/"]').first().innerText()]));
    }
    expect(seen).toEqual(ALL_LABELS);
    await expect(list.getByRole("button", { name: "Forrige udgave" })).toBeDisabled();
  });

  test("med valgt division står divisionen ikke ved sæsonen", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await setup(page);
    await gotoRace(page);
    await expect(page.getByTestId("race-history-matrix")).toBeVisible();
    await expect(page.locator("[data-edition-division]")).toHaveCount(0);
  });

  // Skift inde i appen (tilbage/frem): komponenten genbruges, kun adressen ændres.
  const switchTo = (page: Page, url: string) => page.evaluate((u) => {
    window.history.pushState({}, "", u);
    window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
  }, url);

  test("skift af division: etapelisten starter forfra på den nyeste sæson", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setup(page);
    await gotoRace(page);
    await page.getByTestId("race-history-view-mobile").getByRole("button", { name: "Etapevindere" }).click();
    const list = page.getByTestId("race-history-stage-list");
    await list.getByRole("button", { name: "Forrige sæson" }).click();
    await list.getByRole("button", { name: "Forrige sæson" }).click();
    await expect(list.getByRole("link", { name: /Sæson 5/ })).toBeVisible();
    const reloaded = page.waitForResponse(/rpc\/race_history_tabs/);
    await switchTo(page, `/race-archive/${encodeURIComponent(RACE)}?type=stage_race&pool=2`);
    await reloaded;
    await expect(list.getByRole("link", { name: /Sæson 7/ })).toBeVisible();
  });

  test("skift af løb: et sent svar for det forrige løb vises ikke", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await setup(page);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    let slowDone: () => void = () => {};
    const slow = new Promise<void>((r) => { slowDone = r; });
    await page.route("**/rest/v1/rpc/race_history_summary", async (route: Route) => {
      if (route.request().postDataJSON().p_name !== RACE) {
        return json(route, { editions: [{ season: 3, raceId: "ny-s3" }], finals: [], riders: [], stageWinRecord: [] });
      }
      await gate;
      await json(route, summaryPayload());
      slowDone();
    });
    await gotoRace(page);
    await switchTo(page, "/race-archive/Nyt%20L%C3%B8b?type=stage_race&pool=1");
    const heads = page.getByTestId("race-history-matrix").locator("thead th a");
    await expect(heads).toHaveCount(1);
    const late = page.waitForResponse((r) => r.url().includes("race_history_summary"));
    release();
    await Promise.all([slow, late]);
    await page.evaluate(() => new Promise((r) => { setTimeout(r, 300); }));
    await expect(heads).toHaveCount(1);
    await expect(heads.first()).toHaveAttribute("href", "/races/ny-s3");
  });

  test("Hold: hjælpeteksten over tabellen forklarer udgaver med top-3", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await setup(page);
    await gotoRace(page);
    await page.getByTestId("race-history-view-desktop").getByRole("button", { name: "Hold" }).click();
    const teams = page.getByTestId("race-history-teams");
    const hint = teams.getByText(/tæller også en top-3 på en etape, i en trøjekonkurrence eller i holdkonkurrencen/);
    await expect(hint).toBeVisible();
    expect((await hint.boundingBox())!.y).toBeLessThan((await teams.locator("table").boundingBox())!.y);
  });

  // Gennemgang 15/12: boksen må ikke klippe navn nummer to, og nationen siger, hvad den bygger på.
  test("rekordlinjen: alle navne kan læses, og nationen viser sit grundlag", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setup(page);
    const payload = summaryPayload();
    // To ryttere har vundet samlet og ungdom: Roussel (sæson 4) og Hale (sæson 1).
    payload.finals = payload.finals.filter((f) => !(f.season === 2 && f.type === "young"));
    await page.route("**/rest/v1/rpc/race_history_summary", (route: Route) => json(route, payload));
    await gotoRace(page);
    const records = page.getByTestId("race-history-records");
    for (const name of ["Quentin Roussel", "Owen Hale"]) {
      const holder = records.getByText(name).last();
      await expect(holder).toBeVisible();
      expect(await holder.evaluate((el) => {
        const box = (el.parentElement as HTMLElement);
        return box.scrollWidth <= box.clientWidth && getComputedStyle(box).textOverflow !== "ellipsis";
      })).toBe(true);
    }
    // Sæson 1-2 har ryttere uden nationalitet: 15 af 21 podiepladser er kendt.
    await expect(records.getByText("Bygger på 15 af 21 podiepladser")).toBeVisible();
  });

  test("løb uden resultatrækker: Ingen resultater og ingen tom rekordboks", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await setup(page);
    await page.route("**/rest/v1/rpc/race_history_summary", (route: Route) =>
      json(route, { editions: [{ season: 6, raceId: "tom-s6" }], finals: [], riders: [], stageWinRecord: [] }));
    await gotoRace(page);
    await expect(page.getByTestId("race-history-matrix").getByText("Ingen resultater", { exact: true })).toBeVisible();
    await expect(page.getByTestId("race-history-records")).toHaveCount(0);
    await expect(page.getByTestId("race-history-best").getByText("Ingen resultater endnu")).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("race-history-winners").getByText("Ingen resultater", { exact: true })).toBeVisible();
  });

  test("billeder: løbssiden desktop + mobil", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await setup(page);
    await gotoRace(page);
    await expect(page.getByTestId("race-history-matrix")).toBeVisible();
    await page.screenshot({ path: evidenceShotPath("pr-screens/6514-race-page/desktop-after.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("race-history-winners")).toBeVisible();
    // Bundnavigationen er fixed: med fullPage lander den midt i billedet.
    // Viewporten sættes til sidens højde, så den står nederst under indholdet.
    const fullHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: 390, height: fullHeight });
    await page.screenshot({ path: evidenceShotPath("pr-screens/6514-race-page/mobile-after.png") });
  });

  // Review 9/12: før/efter på rigtige data. Svaret er hentet read-only fra prod
  // (RPC-kroppen, Giro della Penisola, Division 1) og ligger kun lokalt, aldrig i
  // repoet. Uden RACE_6514_REAL springes testen over.
  const realPath = process.env.RACE_6514_REAL;
  const realSetup = async (page: Page, lang: "en" | "da") => {
    await setup(page);
    const payload = JSON.parse(readFileSync(realPath as string, "utf8"));
    await page.route("**/rest/v1/rpc/race_history_summary", (route: Route) => json(route, payload));
    // Fanerne er ikke en del af før/efter-billederne; tomt svar, så intet opdigtes.
    await page.route("**/rest/v1/rpc/race_history_tabs", (route: Route) => json(route, { stageWinners: [], teams: [] }));
    await page.addInitScript((l) => window.localStorage.setItem("cz_lang", l), lang);
  };

  test("billeder med prod-data: desktop 1440 på engelsk", async ({ page }) => {
    test.skip(!realPath, "RACE_6514_REAL er ikke sat");
    await page.setViewportSize({ width: 1440, height: 1000 });
    await realSetup(page, "en");
    await gotoRace(page);
    await page.screenshot({ path: evidenceShotPath("pr-screens/6514-race-page/real-desktop-en.png"), fullPage: true });
  });

  test("billeder med prod-data: mobil 390 på dansk", async ({ page }) => {
    test.skip(!realPath, "RACE_6514_REAL er ikke sat");
    await page.setViewportSize({ width: 390, height: 844 });
    await realSetup(page, "da");
    await gotoRace(page);
    const fullHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: 390, height: fullHeight });
    await page.screenshot({ path: evidenceShotPath("pr-screens/6514-race-page/real-mobile-da.png") });
  });

  test("billeder trin 3: Hold og Etapevindere, desktop + mobil", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await setup(page);
    await gotoRace(page);
    const section = page.getByTestId("race-history-views");
    await page.getByTestId("race-history-view-desktop").getByRole("button", { name: "Hold" }).click();
    await expect(page.getByTestId("race-history-teams")).toBeVisible();
    await section.screenshot({ path: evidenceShotPath("pr-screens/6514-race-tabs/desktop-teams.png") });
    await page.getByTestId("race-history-view-desktop").getByRole("button", { name: "Etapevindere" }).click();
    await expect(page.getByTestId("race-history-stage-matrix")).toBeVisible();
    await section.screenshot({ path: evidenceShotPath("pr-screens/6514-race-tabs/desktop-stages.png") });
    // Høj viewport, så den faste bundnavigation ikke dækker sektionen.
    await page.setViewportSize({ width: 390, height: 2400 });
    await page.getByTestId("race-history-view-mobile").getByRole("button", { name: "Etapevindere" }).click();
    await expect(page.getByTestId("race-history-stage-list")).toBeVisible();
    await section.screenshot({ path: evidenceShotPath("pr-screens/6514-race-tabs/mobile-stages.png") });
    await page.getByTestId("race-history-view-mobile").getByRole("button", { name: "Hold" }).click();
    await section.screenshot({ path: evidenceShotPath("pr-screens/6514-race-tabs/mobile-teams.png") });
  });
});
