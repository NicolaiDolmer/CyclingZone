// #9447 (ejerens valg 17/12) · Mit hold: antal i fanen, linjen med det, manageren kan
// gøre noget ved, rolle som tekst og sumlinjen. Samme indhold med tabelkontakten
// slukket og tændt. Reglerne bag hver sætning: src/components/team/squadActionModel.test.ts.
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import {
  installNetworkMocks, login, stabilizePage, json, corsHeaders,
  revealMobileTableColumn, RIDERS, TEST_TEAM,
} from "./fixtures.js";
import { wantsObject } from "../../src/preview/mockHandlers.js";

type RiderRow = Record<string, unknown> & { id: string };

const OWN = RIDERS.find((r: { id: string }) => r.id === "rider-1") as RiderRow;
const VALUE = 573_334;
// 25 seniorer. Tre kontrakter udløber i den aktive sæson (mocken: sæson 1), to er til salg.
const SQUAD: RiderRow[] = Array.from({ length: 25 }, (_, i) => ({
  ...OWN,
  id: i === 0 ? OWN.id : `rider-9447-${i}`,
  firstname: i === 0 ? OWN.firstname : "Rytter",
  lastname: i === 0 ? OWN.lastname : `Nummer${i}`,
  is_academy: false,
  market_value: VALUE,
  salary: 10_000,
  contract_end_season: i < 3 ? 1 : 4,
}));
const LISTED = [SQUAD[1].id, SQUAD[9].id];

function preflight(route: Route): boolean {
  if (route.request().method() !== "OPTIONS") return false;
  void route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
  return true;
}

async function openTeam(page: Page, { tanstack, riders = SQUAD, listed = LISTED, extraFlags = {}, incoming = [], leading = [], onSquadRead }: { tanstack: boolean; riders?: RiderRow[]; listed?: string[]; extraFlags?: Record<string, boolean>; incoming?: RiderRow[]; leading?: Record<string, unknown>[] | (() => Record<string, unknown>[]); onSquadRead?: () => void }) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  const flags = { tanstack_table_9074: tanstack, ...extraFlags };
  await page.route("**/api/feature-flags**", (route) => (preflight(route) ? undefined : json(route, { flags, ...flags })));
  await page.route("**/rest/v1/transfer_listings*", (route) => (preflight(route) ? undefined
    : json(route, listed.map((id, i) => ({ id: `listing-${i}`, rider_id: id, asking_price: 250_000, status: "open" })))));
  await page.route("**/rest/v1/riders**", (route) => {
    if (preflight(route)) return undefined;
    const url = route.request().url();
    const squad = !url.includes("pending_team_id=eq.") && url.includes(`team_id=eq.${TEST_TEAM.id}`);
    const rows = url.includes("pending_team_id=eq.") ? incoming : squad ? riders : RIDERS;
    const served = json(route, wantsObject(route.request().headers().accept || "") ? (rows[0] || {}) : rows);
    if (squad) onSquadRead?.();
    return served;
  });
  // #9492: de auktioner, holdet fører (ledige pladser). Andre auktionsopslag går videre til mocken.
  await page.route("**/rest/v1/auctions**", (route) => {
    if (preflight(route)) return undefined;
    if (!route.request().url().includes(`current_bidder_id=eq.${TEST_TEAM.id}`)) return route.fallback();
    return json(route, typeof leading === "function" ? leading() : leading);
  });
  await login(page);
  await page.goto("/team");
  await expect(page.getByRole("tab", { name: /^Trup \d+\/\d+$/ })).toBeVisible({ timeout: 20_000 });
}

const bodyRows = (page: Page) => page.locator("main table tbody tr:visible");
const sumRow = (page: Page) => page.locator("main table tfoot:visible").first();
const digits = (text: string) => text.replace(/[^\d]/g, "");

// Sproget vælges via sessionStorage "e2e_lang", som stabilizePage læser i sit init-script.
// Så skriver kun ét init-script cz_lang, og der kommer ikke et nyt til for hvert sprog.
async function setLanguage(page: Page, lng: string) {
  await page.evaluate((l) => window.sessionStorage.setItem("e2e_lang", l), lng);
}

for (const tanstack of [false, true]) {
  test(`#9447 Mit hold, tabelkontakten ${tanstack ? "tændt" : "slukket"}: fane, linje, filter og sum følges ad`, async ({ page }) => {
    await openTeam(page, { tanstack });
    const line = page.getByTestId("squad-action-line");
    const places = line.getByRole("link");
    const buttons = line.getByRole("button");

    await expect(page.getByRole("tab", { name: "Trup 25/30" })).toBeVisible();
    await expect(page.getByText(/^Manager: .+ · Division \d · \d+\/60 i klubben$/)).toBeVisible();
    await expect(places).toContainText("5");
    await expect(buttons).toHaveCount(2);
    await expect(buttons.nth(0)).toContainText("3");
    await expect(buttons.nth(1)).toContainText("2");

    await expect(bodyRows(page)).toHaveCount(25);
    await revealMobileTableColumn(page, /^Værdi$/);
    await expect(sumRow(page)).toContainText("25 ryttere");
    expect(digits(await sumRow(page).innerText())).toContain(String(25 * VALUE));

    // Ejer 17/12: CZ$ står kun i sumlinjen, aldrig i rækkerne.
    await expect(sumRow(page)).toContainText("CZ$");
    await expect(bodyRows(page).first()).toContainText("573.334");
    await expect(bodyRows(page).first()).not.toContainText("CZ$");

    // Et tryk filtrerer tabellen, og summen følger med.
    await buttons.nth(0).click();
    await expect(buttons.nth(0)).toHaveAttribute("aria-pressed", "true");
    await expect(bodyRows(page)).toHaveCount(3);
    await expect(sumRow(page)).toContainText("3 ryttere");
    expect(digits(await sumRow(page).innerText())).toContain(String(3 * VALUE));

    await buttons.nth(1).click();
    await expect(bodyRows(page)).toHaveCount(2);

    // Andet tryk på samme punkt slår filteret fra.
    await buttons.nth(1).click();
    await expect(line.locator('[aria-pressed="true"]')).toHaveCount(0);
    await expect(bodyRows(page)).toHaveCount(25);

    // Prisen i LISTE-mærket bliver inde i tabellens ramme, også på telefonen, hvor summen
    // gør Værdi-kolonnen bredere: den rykker ned under ordet i stedet for at blive klippet.
    const width = page.viewportSize()?.width ?? 1280;
    if (width >= 390 && width <= 640) {
      const badge = page.locator('main table a[href="/transfers?tab=market"]').first();
      await expect(badge).toContainText("250.000");
      expect(await badge.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(width - 16);
    }

    // Siden kan ikke rulle vandret, heller ikke med CZ$ ved summen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

    // Ejer 17/12 (P16): på telefon er hvert punkt mindst 44 x 44 px og overlapper hverken
    // de andre punkter, fanerne over linjen eller knapperne under den.
    if (width <= 640) {
      const { targets, around } = await line.evaluate((el) => {
        const rect = (e: Element) => { const { left, top, right, bottom } = e.getBoundingClientRect(); return { left, top, right, bottom }; };
        const visible = [...document.querySelectorAll("main a, main button")].filter((e) => !el.contains(e) && e.getBoundingClientRect().height > 0);
        return { targets: [...el.querySelectorAll("a, button")].map(rect), around: visible.map(rect) };
      });
      expect(targets).toHaveLength(3);
      targets.forEach((a, i) => {
        expect(a.bottom - a.top).toBeGreaterThanOrEqual(43.9);
        expect(a.right - a.left).toBeGreaterThanOrEqual(44);
        for (const b of [...targets.slice(i + 1), ...around]) {
          const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
          expect(overlap, JSON.stringify({ a, b })).toBe(false);
        }
      });
    }

    // Ejer 17/12: ledige pladser åbner Auktioner i stedet for at filtrere.
    await places.click();
    await expect(page).toHaveURL(/\/auctions$/);
  });
}

// #9492: ledige pladser regner som backendens budtjek: en indgående rytter og et førende
// bud optager hver en plads, så linjen aldrig sender til Auktioner, når et bud ville blive afvist.
test("#9492 ledige pladser tæller indgående ryttere og førende bud med", async ({ page }) => {
  const incoming = [{ ...SQUAD[24], id: "rider-9492-ind", pending_team_id: TEST_TEAM.id }];
  const leading = [{ id: "auction-9492-a", is_youth: false, reservation_squad: null }, { id: "auction-9492-b", is_youth: true, reservation_squad: "u23" }];
  await openTeam(page, { tanstack: false, incoming, leading });
  await expect(page.getByRole("tab", { name: "Trup 25/30" })).toBeVisible();
  // 30 - 25 egne - 1 indgående - 1 førende seniorbud = 3 (buddet reserveret til U23 tæller ikke).
  await expect(page.getByTestId("squad-action-line").getByRole("link")).toContainText("3");
});

test("#9492 ingen ledige pladser, når indgående ryttere og førende bud fylder truppen", async ({ page }) => {
  const incoming = [{ ...SQUAD[24], id: "rider-9492-ind", pending_team_id: TEST_TEAM.id }];
  const fourLeading = Array.from({ length: 4 }, (_, i) => ({ id: `auction-9492-${i}`, is_youth: false, reservation_squad: "senior" }));
  await openTeam(page, { tanstack: false, incoming, leading: fourLeading });
  await expect(page.getByTestId("squad-action-line")).toBeVisible();
  await expect(page.getByTestId("squad-action-line").getByRole("link")).toHaveCount(0);
});

// #9492 (genkontrol): en auktion, holdet fører, lukker lige efter, at truppen er læst.
// Rytteren er så ikke i truppen, og buddet er ikke længere førende. Læses buddene efter
// truppen, mangler rytteren i begge og siden viser en plads for meget. Buddene læses
// derfor først: 30 - 25 egne - 1 førende bud = 4.
test("#9492 en auktion, der lukker mellem opslagene, giver aldrig en plads for meget", async ({ page }) => {
  let finalized = false;
  const leading = () => (finalized ? [] : [{ id: "auction-9492-won", is_youth: false, reservation_squad: null }]);
  await openTeam(page, { tanstack: false, leading, onSquadRead: () => { finalized = true; } });
  await expect(page.getByRole("tab", { name: "Trup 25/30" })).toBeVisible();
  await expect(page.getByTestId("squad-action-line").getByRole("link")).toContainText("4");
});

test("#9447 linjen er væk, når der intet er at gøre noget ved", async ({ page }) => {
  const full = Array.from({ length: 30 }, (_, i) => ({ ...SQUAD[24], id: `rider-9447-fuld-${i}` }));
  await openTeam(page, { tanstack: false, riders: full, listed: [] });
  await expect(page.getByRole("tab", { name: "Trup 30/30" })).toBeVisible();
  await expect(bodyRows(page)).toHaveCount(30);
  await expect(page.getByTestId("squad-action-line")).toHaveCount(0);
});

// Måler sumlinjen på den rigtige side: etiketten og hver sum skal stå inde i deres egen
// celle og inde i tabellens ramme, og et synligt tal må aldrig ligge bag den låste etiket.
async function measureSums(page: Page) {
  return page.locator("main table:visible").first().evaluate((table) => {
    const box = (el: Element) => { const { left, right, top, bottom, width } = el.getBoundingClientRect(); return { left, right, top, bottom, width }; };
    const frame = box(table.parentElement as Element);
    const row = (table as HTMLTableElement).tFoot?.rows[0] as HTMLTableRowElement;
    const texts = [...row.querySelectorAll<HTMLElement>("[data-sum-text]")].map((el) => ({
      ...box(el), text: el.innerText.replace(/\s+/g, " "), cell: box(el.closest("th, td") as Element), label: el.closest("th") != null,
      // Linjer i summen (#9447, ejer 18/12: tal og enhed på samme linje).
      lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)),
      // Linjer i selve tallet: et udsnit af teksten omkring cifrene.
      numberLines: (() => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const m = /\d[\d.,\u202f\u00a0]*\d|\d/.exec(node.textContent ?? "");
          if (!m) continue;
          const range = document.createRange();
          range.setStart(node, m.index);
          range.setEnd(node, m.index + m[0].length);
          return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
        }
        return 1;
      })(),
    }));
    return { frame, table: box(table), height: box(row).bottom - box(row).top, fit: row.dataset.fit ?? "", texts, rows: [...table.querySelectorAll("tbody tr")].slice(0, 1).map((r) => [...r.children].map((c) => Math.round(box(c).width))) };
  });
}

// TABLE_STANDARD §6: kan tabellen rulle vandret, fylder summen aldrig mere end sin kolonne.
// På telefon må den bruge luft til venstre for kolonnen, men aldrig nærmere naboen end 8 px.
function expectSumsInPlace({ texts, table }: Awaited<ReturnType<typeof measureSums>>, note: string, phone: boolean) {
  texts.forEach(({ text, left, right, top, bottom, cell }, i) => {
    expect(right, `${note}: ${text}`).toBeLessThanOrEqual(cell.right + 0.5);
    expect(left, `${note}: ${text}`).toBeGreaterThanOrEqual((phone ? table.left : cell.left) - 0.5);
    const before = texts[i - 1];
    if (phone && before && top < before.bottom && before.top < bottom) expect(left - before.right, `${note}: ${text}`).toBeGreaterThanOrEqual(7.5);
  });
}

// Beløb i samme størrelse som et rigtigt hold (syvcifret sum), og én rytter uden løn.
const BIG = SQUAD.map((r, i) => ({ ...r, market_value: 432_000, salary: i === 0 ? null : 41_000 }));
const LABELS = { en: "Total · 25 riders", da: "I alt · 25 ryttere", es: "Total · 25 ciclistas", fr: "Total · 25 coureurs", nl: "Totaal · 25 renners" };

for (const tanstack of [false, true]) {
  test(`#9447 sumlinjen på siden, tabelkontakten ${tanstack ? "tændt" : "slukket"}: hel etiket og summer i egen kolonne`, async ({ page }) => {
    test.setTimeout(120_000);
    const phone = (page.viewportSize()?.width ?? 1280) <= 640;
    if (phone) await page.setViewportSize({ width: 360, height: 740 });
    // Som hos spillerne i dag: små bogstaver i overskrifterne.
    await openTeam(page, { tanstack, riders: BIG, extraFlags: { sentence_case_8725: true } });
    await expect(bodyRows(page)).toHaveCount(25);

    if (!phone) {
      for (const width of [1000, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const frame = page.locator("main table:visible").first().locator("xpath=..");
        for (const end of [false, true]) {
          await frame.evaluate((el, toEnd) => { el.scrollLeft = toEnd ? el.scrollWidth : 0; }, end);
          const sums = await measureSums(page);
          expect(sums.texts.map((s) => s.text).join(" ")).toMatch(/10\.800\.000 CZ\$.*984\.000 CZ\$/);
          expectSumsInPlace(sums, `${width} px`, false);
        }
      }
      return;
    }

    await revealMobileTableColumn(page, /^Værdi$/);
    await revealMobileTableColumn(page, /^Løn$/);
    for (const [lang, label] of Object.entries(LABELS)) {
      await setLanguage(page, lang);
      await page.goto("/team");
      await expect(sumRow(page)).toContainText(label, { timeout: 20_000 });
      const sums = await measureSums(page);
      expect(sums.texts.map((s) => s.text).join(" ")).not.toContain("NaN");
      expect(digits(sums.texts.map((s) => s.text).join(" "))).toContain("10800000");
      expectSumsInPlace(sums, lang, true);
      expect(sums.table.right, lang).toBeLessThanOrEqual(sums.frame.right + 0.5);
      // Tal og enhed står på én linje (ejer 18/12). Er der ikke plads ved siden af hinanden,
      // står summerne i hver sin række.
      for (const sum of sums.texts.filter((x) => !x.label)) expect(sum.lines, `${lang} telefon: "${sum.text}" på én linje`).toBe(1);
    }
  });
}

// Ejer 17/12: Kontrakt og «Sælg / Auktion» skal kunne ses på 1440 px uden vandret rul. Målt med
// de kolonner og overskrifter, spillerne har i dag (potentiale som tal, prognose, små bogstaver),
// og med de længste roller på alle fem sprog. Mangler pladsen, bryder roller og kontrakt mellem ordene.
for (const tanstack of [false, true]) {
  test(`#9447 computer 1440 px, tabelkontakten ${tanstack ? "tændt" : "slukket"}: kontrakt og handling ses uden vandret rul`, async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? 1280) <= 640, "telefonens tabel ruller ikke");
    const riders = BIG.map((r, i) => ({ ...r, nationality_code: "DK", popularity: 24, primary_type: i % 2 ? "gc" : "cobbles", secondary_type: i % 2 ? "cobbles" : "gc", rider_derived_abilities: null, best_role: ROLE_KEYS[i % 4], best_role_rating: 51 }));
    const estimates = Object.fromEntries(riders.map((r) => [r.id, {
      level: 3,
      potentialView: { hidden: false, value: 72, certainty: "sure", previousValue: null, previousCertainty: null, changedAt: null },
      prognosisView: { hidden: false, value: 74 },
    }]));
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTeam(page, { tanstack, riders, extraFlags: { sentence_case_8725: true } });
    await page.route("**/api/display-flags", (route) => (preflight(route) ? undefined : json(route, { rider_best_role_display: true, youth_squad_pages: true, rider_reputation_enabled: true })));
    await page.route("**/api/scouting/estimates**", (route) => (preflight(route) ? undefined : json(route, { teamId: TEST_TEAM.id, maxLevel: 3, estimates })));
    for (const [lang, contract, action, prognosis] of [
      ["da", "Kontrakt", "Sælg / Auktion", "Prognose"], ["en", "Contract", "Sell / Auction", "Prognosis"],
      ["es", "Contrato", "Vender / Subastar", "Pronóstico"], ["fr", "Contrat", "Vendre / Enchère", "Pronostic"], ["nl", "Contract", "Verkopen / Veilen", "Prognose"],
    ] as const) {
      await setLanguage(page, lang);
      await page.goto("/team");
      await expect(sumRow(page)).toContainText(LABELS[lang], { timeout: 20_000 });
      await expect(page.getByRole("columnheader", { name: new RegExp(`^${prognosis}`) })).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const sums = await measureSums(page);
      expect(sums.table.right, `${lang}: tabellen ruller ikke`).toBeLessThanOrEqual(sums.frame.right + 0.5);
      // Tal og enhed på én linje. Kun hvis tabellen ellers ville rulle (data-sums="split"),
      // må enheden falde ned under tallet; selve tallet står altid i ét stykke (ejer 18/12).
      const split = await page.locator('[data-sums="split"]').count();
      for (const sum of sums.texts.filter((x) => !x.label)) {
        expect(sum.numberLines, `${lang} 1440: tallet i "${sum.text}" i ét stykke`).toBe(1);
        if (!split || lang === "da" || lang === "en") expect(sum.lines, `${lang} 1440: "${sum.text}" på én linje`).toBe(1);
      }
      if (lang === "da" || lang === "en") expect(split, `${lang}: sumlinjen brydes ikke`).toBe(0);
      for (const cell of [page.getByRole("columnheader", { name: contract }), page.getByRole("button", { name: action }).first()]) {
        const box = await cell.boundingBox();
        expect(box!.x + box!.width, `${lang}: inde i rammen`).toBeLessThanOrEqual(sums.frame.right);
      }
      expectSumsInPlace(sums, lang, true);
      // Ejer 17/12: flaget står ved navnet med landets navn, og omdømme er kun ordet.
      if (lang !== "da" && lang !== "en") continue;
      // Ejer 18/12: tal og enhed i sumlinjen står på én linje, også når det koster, at kontrakt
      // og knap brydes over to linjer på dansk og engelsk. Intet ruller vandret (tjekket ovenfor).
      const row = bodyRows(page).first();
      await expect(row.getByRole("img", { name: lang === "da" ? "Danmark" : "Denmark" })).toBeVisible();
      await expect(page.getByRole("columnheader", { name: "Nation" })).toHaveCount(0);
      await expect(row.getByRole("cell", { name: lang === "da" ? "Kendt" : "Known", exact: true })).toBeVisible();
    }

    // De to naturlige roller står under hinanden, når pladsen er knap, ellers på én linje.
    const stacked = page.locator('[data-roles="stacked"]');
    await page.setViewportSize({ width: 1100, height: 900 });
    await expect(stacked).toHaveCount(1);
    await page.setViewportSize({ width: 1800, height: 900 });
    await expect(stacked).toHaveCount(0);
    const wide = await measureSums(page);
    expect(wide.table.right, "bred skærm: én linje uden vandret rul").toBeLessThanOrEqual(wide.frame.right + 0.5);

    // Bedste rolle nu sorteres efter det viste ord: første tryk A til Å, næste vender.
    await setLanguage(page, "en");
    await page.goto("/team");
    await expect(sumRow(page)).toContainText(LABELS.en, { timeout: 20_000 });
    const roleWords = () => page.locator("[data-best-role]").allInnerTexts();
    const roleHeader = page.getByRole("columnheader", { name: /^Best role now/ });
    await roleHeader.getByRole("button").click();
    await expect(roleHeader).toHaveAttribute("aria-sort", "ascending");
    const words = await roleWords();
    expect(words).toEqual([...words].sort((a, b) => a.localeCompare(b, "en")));
    await roleHeader.getByRole("button").click();
    await expect(roleHeader).toHaveAttribute("aria-sort", "descending");
    await expect.poll(roleWords).toEqual([...words].reverse());

    // Sortering efter nation findes i Evner, og den bliver stående tilbage i Overblik.
    await page.getByRole("button", { name: "Abilities" }).click();
    await page.getByRole("columnheader", { name: /^Nation/ }).getByRole("button").click();
    await expect(page).toHaveURL(/sort=nationality_code/);
  });
}

// Ejer 17/12, "Under navnet": på telefon står flag, alder og Bedste rolle nu med hele ordet
// under navnet. Prøvet med de længste roller og et af de længste navne på fem sprog.
const ROLE_KEYS = ["gc", "brostensrytter", "tt", "climber"] as const;
const LONG_NAMES = [["Guillermo", "Fuentes"], ["Bonaventure", "Zeremariam"], ["Frederik", "Pedersen"], ["Quinn", "McKenzie"]];
const PHONE_LINE = {
  en: ["years", "GC contender", "Cobbles specialist", "Time-trialist", "Climber"],
  da: ["år", "Etapeløbsrytter", "Brostensrytter", "Tidskører", "Bjergrytter"],
  es: ["años", "Aspirante a la general", "Especialista en adoquines", "Contrarrelojista", "Escalador"],
  fr: ["ans", "Homme de classement", "Spécialiste des pavés", "Spécialiste du contre-la-montre", "Grimpeur"],
  nl: ["jaar", "Klassementsrenner", "Kasseienspecialist", "Tijdrijder", "Klimmer"],
};

for (const tanstack of [false, true]) {
  test(`#9447 telefon, tabelkontakten ${tanstack ? "tændt" : "slukket"}: flag, alder og hele rollen under navnet`, async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? 1280) > 640, "kun telefonens tabel");
    test.setTimeout(120_000);
    const riders = SQUAD.map((r, i) => ({
      ...r, nationality_code: "FR", firstname: LONG_NAMES[i % 4][0], lastname: LONG_NAMES[i % 4][1],
      rider_derived_abilities: null, best_role: ROLE_KEYS[i % 4], best_role_rating: 51,
    }));
    await openTeam(page, { tanstack, riders, extraFlags: { sentence_case_8725: true } });

    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 800 });
      for (const [lang, [years, ...roles]] of Object.entries(PHONE_LINE)) {
        await setLanguage(page, lang);
        await page.goto("/team");
        await expect(bodyRows(page).first()).toContainText(years, { timeout: 20_000 });
        await page.evaluate(() => document.fonts.ready);
        for (const [i, role] of roles.entries()) {
          const cell = bodyRows(page).nth(i).getByRole("cell").first();
          await expect(cell, `${lang} ${width}`).toContainText(new RegExp(`\\d+ ${years} · ${role}$`));
          await expect(cell).not.toContainText("FRA");
          const m = await cell.evaluate((td) => {
            const range = document.createRange();
            range.selectNodeContents(td);
            const edge = td.getBoundingClientRect();
            const inside = [...range.getClientRects()].filter((r) => r.width > 1).every((r) => r.left >= edge.left - 0.5 && r.right <= edge.right + 0.5);
            return { inside, name: td.querySelector("a")!.getBoundingClientRect().height };
          });
          expect(m.inside, `${lang} ${width} ${role}: inden for cellen`).toBe(true);
          // Et navn på 17 tegn står på én linje. Spansk har en bredere overskrift over ratingen.
          if (i !== 1 && !(lang === "es" && width === 360)) expect(m.name, `${lang} ${width}: navnet på én linje`).toBeLessThan(30);
        }
        const sums = await measureSums(page);
        expect(sums.table.right, `${lang} ${width}`).toBeLessThanOrEqual(sums.frame.right + 0.5);
      }
    }

    // Ved præcis 640 px vises telefonens tabel, og linjen under navnet skal stå med.
    await setLanguage(page, "da");
    await page.setViewportSize({ width: 640, height: 800 });
    await page.goto("/team");
    // toContainText læser også skjult tekst, så hver del af linjen skal være synlig.
    const nameCell640 = bodyRows(page).first().getByRole("cell").first();
    await expect(nameCell640.getByText(/^\d+ år$/)).toBeVisible({ timeout: 20_000 });
    await expect(nameCell640.getByText("Etapeløbsrytter", { exact: true })).toBeVisible();
    await expect(nameCell640.getByRole("button", { name: "Frankrig" })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 800 });

    // Et tryk på flaget viser landets navn og åbner ikke rytteren.
    await page.goto("/team");
    const line = bodyRows(page).first().getByText("Etapeløbsrytter");
    await expect(line).toBeVisible({ timeout: 20_000 });
    const flag = bodyRows(page).first().getByRole("button", { name: "Frankrig" });
    const hit = await flag.boundingBox();
    // Mindst 24 x 24 px uden at ligge over navnets link eller naboraekken. 44 px er der ikke plads til i rækken.
    const name = await bodyRows(page).first().getByRole("link").first().evaluate((el) => Math.max(...[...el.getClientRects()].map((r) => r.bottom)));
    const row = await bodyRows(page).first().boundingBox();
    expect(Math.min(hit!.width, hit!.height)).toBeGreaterThanOrEqual(24);
    expect(hit!.y).toBeGreaterThanOrEqual(name - 0.5);
    expect(hit!.y + hit!.height).toBeLessThanOrEqual(row!.y + row!.height + 0.5);
    await flag.click();
    await expect(page.getByRole("tooltip", { includeHidden: true })).toHaveText("Frankrig");
    await expect(page).toHaveURL(/\/team/);

    // Vælges kolonnen til, står rollen kun dér.
    await revealMobileTableColumn(page, /^Bedste rolle nu$/);
    await expect(bodyRows(page).first().getByText("Etapeløbsrytter").filter({ visible: true })).toHaveCount(1);
    await expect(bodyRows(page).first().getByRole("cell").first()).toHaveText(/\d+ år$/, { useInnerText: true });

    // Og så kan der sorteres efter den.
    const roleHeader = page.getByRole("columnheader", { name: /^Bedste rolle nu/ });
    await roleHeader.getByRole("button").click();
    await expect(roleHeader).toHaveAttribute("aria-sort", "ascending");
    await expect(bodyRows(page).first()).toContainText("Bjergrytter");

    // Alderen kan også vælges til og står så kun i kolonnen. Gennemsnitsalderen står i sumlinjen.
    await revealMobileTableColumn(page, /^Alder$/);
    const first = bodyRows(page).first().getByRole("cell").first();
    await expect(first).not.toContainText(/år|·/, { useInnerText: true });
    await expect(sumRow(page)).toContainText(/\d+,\d\s*år/);

    // Fuld tabel har alle kolonner, også alderen, og sumlinjen har gennemsnitsalderen.
    await page.getByRole("button", { name: "Fuld tabel" }).click();
    await expect(page.getByRole("columnheader", { name: /^Alder/ })).toBeVisible();
    // Fuld tabel er to tabeller: navnene med etiketten, og kolonnerne med deres summer.
    await expect(page.locator("main table tfoot:visible").filter({ hasText: /\d+,\d\s*år/ })).toHaveCount(1);
  });
}

// Ejer 18/12 ("Mit hold tabellen hopper helt vildt"): Mit holds tilpasning (roller, ombrydning,
// delte summer) og sumlinjens (wide/rows) målte hver for sig og satte hver deres svar. Den ene
// nulstillede, den anden så en ny bredde, og så skiftede tabellen mellem klemt og fuld bredde
// mange gange i sekundet, når rammen var tæt på tabellens naturlige bredde. Prøven går hele
// grænsen igennem pixel for pixel, begge veje, og kræver ro og samme svar uanset retning.
for (const [tanstack, box] of [[false, false], [true, false], [true, true]] as const) {
  test(`#9447 Mit hold ved grænsebredden, tabelkontakten ${tanstack ? "tændt" : "slukket"}${box ? ", tabellen i egen boks" : ""}: tabellen står stille`, async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? 1280) <= 640, "telefonens tabel ruller ikke");
    test.setTimeout(150_000);
    // Browsere uden enkelt-akse-rul (fx ældre Chrome og Firefox) viser tabellen i en boks med egen rullebjælke.
    if (box) await page.addInitScript(() => {
      const supports = CSS.supports.bind(CSS);
      CSS.supports = ((...args: [string, string?]) => (String(args[0]).includes("single-axis") ? false : supports(...(args as [string])))) as typeof CSS.supports;
    });
    const riders = BIG.map((r, i) => ({ ...r, nationality_code: "DK", popularity: 24, primary_type: i % 2 ? "gc" : "brostensrytter", secondary_type: i % 2 ? "climber" : "gc", rider_derived_abilities: null, best_role: ROLE_KEYS[i % 4], best_role_rating: 51 }));
    await page.setViewportSize({ width: 1440, height: 900 });
    const estimates = Object.fromEntries(riders.map((r) => [r.id, {
      level: 3,
      potentialView: { hidden: false, value: 72, certainty: "sure", previousValue: null, previousCertainty: null, changedAt: null },
      prognosisView: { hidden: false, value: 74 },
    }]));
    await openTeam(page, { tanstack, riders, extraFlags: { sentence_case_8725: true } });
    await page.route("**/api/display-flags", (route) => (preflight(route) ? undefined : json(route, { rider_best_role_display: true, youth_squad_pages: true, rider_reputation_enabled: true })));
    await page.route("**/api/scouting/estimates**", (route) => (preflight(route) ? undefined : json(route, { teamId: TEST_TEAM.id, maxLevel: 3, estimates })));
    await page.goto("/team");
    await expect(sumRow(page)).toContainText(LABELS.da, { timeout: 20_000 });
    await expect(page.getByRole("columnheader", { name: /^Prognose/ })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const report = await page.evaluate(async () => {
      const table = document.querySelector("main table") as HTMLTableElement;
      const box = table.closest(".group\\/squad") as HTMLElement;
      const frame = table.parentElement as HTMLElement;
      const frames = (n: number) => new Promise<void>((done) => {
        const step = (left: number) => (left <= 0 ? done() : requestAnimationFrame(() => step(left - 1)));
        step(n);
      });
      const state = () => {
        const row = table.tFoot?.rows[0] as HTMLElement | undefined;
        const heads = Array.from(table.tHead?.rows[0]?.cells ?? [], (c) => Math.round(c.getBoundingClientRect().width));
        return [box.dataset.roles ?? "", box.dataset.wrap ?? "", box.dataset.sums ?? "", row?.dataset.fit ?? "", Math.round(table.getBoundingClientRect().width), heads.join(",")].join("|");
      };
      // Den naturlige bredde: tabellens egen bredde ved fuld plads (den fylder ellers altid rammen),
      // målt og nulstillet i samme opgave, før nogen måling når at reagere.
      box.style.width = "4000px";
      await frames(4);
      table.style.width = "max-content";
      const natural = Math.round(table.getBoundingClientRect().width + (box.getBoundingClientRect().width - frame.clientWidth));
      table.style.width = "";
      const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
      const settled = async (from: number, w: number) => {
        box.style.width = `${from}px`;
        await sleep(80);
        box.style.width = `${w}px`;
        await sleep(80);
        // En travl maskine kan være bagud med billederne: aflæs først, når målingen er tegnet.
        await frames(2);
        const seen = new Set<string>();
        for (let i = 0; i < 8; i += 1) {
          seen.add(state());
          await sleep(20);
        }
        return [...seen];
      };
      const answer = (s: string) => s.split("|").slice(0, 4).join("|");
      // Groft gennemløb: hvor skifter svaret? Svingningen sidder ved de grænser.
      const coarse: number[] = [];
      for (let w = natural + 30; w >= natural - 330; w -= 10) coarse.push(w);
      const answers = new Map<number, string>();
      for (const w of coarse) answers.set(w, answer((await settled(natural + 200, w)).at(-1)!));
      const widths = new Set<number>();
      for (let i = 1; i < coarse.length; i += 1) {
        if (answers.get(coarse[i]) === answers.get(coarse[i - 1])) continue;
        for (let w = coarse[i - 1] + 2; w >= coarse[i] - 2; w -= 1) widths.add(w);
      }
      const shaking: string[] = [];
      const differs: string[] = [];
      for (const w of widths) {
        const fromWide = await settled(natural + 200, w);
        const fromNarrow = await settled(natural - 400, w);
        if (fromWide.length > 1) shaking.push(`${w} fra bred: ${fromWide.join(" / ")}`);
        if (fromNarrow.length > 1) shaking.push(`${w} fra smal: ${fromNarrow.join(" / ")}`);
        if (fromWide.at(-1) !== fromNarrow.at(-1)) differs.push(`${w}: fra bred ${fromWide.at(-1)} · fra smal ${fromNarrow.at(-1)}`);
      }
      box.style.width = "";
      return { borders: widths.size, shaking: shaking.slice(0, 6), differs: differs.slice(0, 6), shakingCount: shaking.length, differsCount: differs.length };
    });
    expect(report.borders, "prøven når grænserne, hvor tabellen skifter form").toBeGreaterThan(0);
    expect(report.shaking, `tabellen skifter frem og tilbage (${report.shakingCount} bredder)`).toEqual([]);
    expect(report.differs, `samme bredde giver forskelligt udseende alt efter retning (${report.differsCount} bredder)`).toEqual([]);
  });
}
