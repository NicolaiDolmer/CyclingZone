// Går siderne igennem og samler alt, der er galt (#10064). Kender ikke Appium, så de samme
// prøver kan køres i en anden browser, når de skal rettes.
import type { PageSpec } from "./pages.ts";
import { coveredBy, currentUrl, findVisible, forgetLogin, measureLayout, readErrors, scrollToEnd, type Layout, type Target } from "./probes.ts";
import type { Browser } from "./webdriver.ts";

const MARK = "data-cz-safari-tap";

export interface PageResult { name: string; path: string; seconds: number; problems: string[]; retried?: boolean; /** Siden blev ikke prøvet færdig, så den er hverken god eller dårlig. */ unchecked?: boolean }

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Spørger, indtil svaret er ja. Prøven venter på en tilstand, aldrig bare på tid. Der spørges
 * altid mindst ti gange: på en travl Mac kan ét langsomt svar ellers bruge hele ventetiden.
 */
export async function until(check: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  for (let asked = 1; ; asked += 1) {
    if (await check()) return true;
    if (Date.now() > end && asked >= 10) return false;
    await sleep(250);
  }
}

/** En nystartet simulator arbejder i baggrunden. Vent, til Safari har svaret hurtigt fem gange i træk. */
export async function waitUntilResponsive(browser: Browser, url: string, timeoutMs = 10 * 60_000): Promise<void> {
  let fast = 0;
  const calm = await until(async () => {
    const started = Date.now();
    await browser.goto(url);
    await browser.run(currentUrl);
    fast = Date.now() - started < 3_000 ? fast + 1 : 0;
    return fast >= 5;
  }, timeoutMs);
  if (!calm) throw new Error("Den simulerede iPhone blev aldrig hurtig nok til at prøve på");
}

const label = (target: Target) => target.text ?? target.css;

export function layoutProblems(layout: Layout, nav: boolean): string[] {
  const problems: string[] = [];
  if (layout.contentWidth > layout.width + 1 || layout.widest) {
    problems.push(`Vandret overløb: siden er ${Math.round(layout.contentWidth)} px bred på en skærm på ${layout.width} px${layout.widest ? `. Stikker længst ud: ${layout.widest}` : ""}`);
  }
  if (nav && !layout.nav) problems.push("Bundlinjen mangler");
  if (layout.nav && layout.nav.bottom > layout.screenBottom + 1) problems.push("Bundlinjen er skubbet ud under skærmens kant");
  if (layout.nav && layout.lowest && layout.lowest.bottom > layout.nav.top + 1) {
    problems.push(`Skjult bag bundlinjen: ${layout.lowest.name} (${Math.round(layout.lowest.bottom - layout.nav.top)} px)`);
  }
  return problems;
}

async function checkPage(browser: Browser, base: string, page: PageSpec, screenshot: (moment: string) => Promise<void>, timeoutMs: number): Promise<string[]> {
  await browser.goto(base + page.path);
  if (!await until(() => browser.run(findVisible, page.ready, null), timeoutMs)) {
    const errors = await browser.run(readErrors);
    await screenshot("ikke-klar");
    return [`Siden blev ikke færdig med at hente ("${label(page.ready)}" kom aldrig frem)`, ...errors];
  }

  // Siden må gerne falde til ro: mål, til to målinger i træk er ens.
  let layout: Layout | null = null;
  await until(async () => {
    await browser.run(scrollToEnd);
    const before = JSON.stringify(layout);
    layout = await browser.run(measureLayout);
    return JSON.stringify(layout) === before;
  }, timeoutMs);
  const problems = layoutProblems(layout as unknown as Layout, page.nav);
  await screenshot("bund");

  for (const field of page.fill ?? []) await browser.type(field.css, field.text);
  problems.push(...await browser.run(readErrors));
  if (!await browser.run(findVisible, page.tap, MARK)) return [...problems, `Knappen "${label(page.tap)}" findes ikke`];
  const cover = await browser.run(coveredBy, MARK);
  if (cover) {
    await screenshot("knap");
    return [...problems, `Knappen "${label(page.tap)}" kan ikke trykkes: ${cover} ligger oven på`];
  }
  await browser.tap(`[${MARK}]`);
  const { then } = page;
  const reacted = await until(async () => ("url" in then
    ? new RegExp(then.url).test(await browser.run(currentUrl))
    : browser.run(findVisible, then, null)), timeoutMs);
  await screenshot("efter-tryk");
  if (!reacted) problems.push(`Der skete ikke det rigtige ved tryk på "${label(page.tap)}"`);
  // Et tryk, der skifter side med fuld genindlæsning, starter en ny liste, så gentagelser fjernes.
  return [...new Set([...problems, ...await browser.run(readErrors)])];
}

export async function checkPages({ browser, base, pages, screenshot, timeoutMs = 30_000, endsAt = Infinity, save = () => {}, log = console.log }: {
  browser: Browser; base: string; pages: readonly PageSpec[]; screenshot: (name: string) => Promise<void>; timeoutMs?: number;
  /** Efter dette tidspunkt begyndes ingen ny side. */ endsAt?: number;
  /** Kaldes efter hver side, så resultatet også findes, hvis kørslen bliver stoppet. */ save?: (results: readonly PageResult[]) => void; log?: (line: string) => void;
}): Promise<PageResult[]> {
  const results: PageResult[] = [];
  let loggedIn = true;
  for (const [index, page] of pages.entries()) {
    const started = Date.now();
    const slug = `${String(index + 1).padStart(2, "0")}-${page.name.toLowerCase().replace(/[^a-zæøå]+/g, "-")}`;
    let problems: string[];
    let retried = false;
    let unchecked = true;
    if (Date.now() > endsAt) problems = ["Ikke prøvet, fordi tiden slap op"];
    else if (page.nav && !loggedIn) problems = ["Ikke prøvet, fordi login ikke virkede"];
    else try {
      const check = () => checkPage(browser, base, page, (moment) => screenshot(`${slug}-${moment}`), timeoutMs);
      // En afbrudt prøve siger intet om siden: Mac'en kan gå i stå i flere minutter. Den får ét nyt
      // forsøg, og det står i resultatet. En fejl fundet på siden kommer som svar og prøves aldrig om.
      problems = await check().catch(async (error: Error) => {
        log(`       ${page.name} blev afbrudt og prøves igen: ${error.message.split("\n")[0]}`);
        retried = true;
        if (!page.nav) await browser.run(forgetLogin);
        return check();
      });
      unchecked = false;
    } catch (error) {
      problems = [`Prøven kunne ikke gennemføres: ${(error as Error).message.split("\n")[0]}`];
      await screenshot(`${slug}-afbrudt`).catch(() => {});
    }
    if (page.path === "/login") loggedIn = new RegExp("^/dashboard").test(await browser.run(currentUrl).catch(() => ""));
    const seconds = Math.round((Date.now() - started) / 1000);
    results.push({ name: page.name, path: page.path, seconds, problems, retried, unchecked });
    save(results);
    log(`${unchecked ? "MANGLER" : problems.length ? "RØD  " : "GRØN "} ${page.name} (${seconds} s)${problems.map((p) => `\n       ${p}`).join("")}`);
  }
  return results;
}

/** Står på kørslen og i kommentaren, når Safari aldrig kom i gang. */
export const NOT_STARTED = "prøven kom ikke i gang, ingen sider er tjekket";

type Named = { name: string };
const missing = (results: readonly PageResult[], pages: readonly Named[]) => pages.map((page) => page.name).filter((name) => !results.some((r) => r.name === name && !r.unchecked));

/** Grøn kræver, at hver eneste side er prøvet færdig og er i orden. */
export const passed = (results: readonly PageResult[], pages: readonly Named[]) => pages.length > 0 && !missing(results, pages).length && results.every((r) => !r.problems.length);

/** Resultatet på én linje. Kun tal og sidernes navne, så den kan stå i jobbets navn. */
export function status(results: readonly PageResult[], pages: readonly Named[]): string {
  const left = missing(results, pages);
  const red = results.filter((r) => !r.unchecked && r.problems.length).length;
  if (!left.length) return red ? `${red} af ${pages.length} sider fejlede` : `alle ${pages.length} sider er i orden`;
  return `${pages.length - left.length} af ${pages.length} sider er tjekket${red ? `, ${red} fejlede` : ""}. Ikke tjekket: ${left.join(", ")}`;
}

export function report(results: readonly PageResult[], device: string, pages: readonly Named[] = results, note = ""): string {
  const clean = (text: string) => text.replace(/[\r\n|`<>@]/g, " ").slice(0, 300);
  return [
    `**Safari på ${device}:** ${status(results, pages)}`, ...(note ? ["", note] : []),
    "", "| Side | Resultat |", "|---|---|",
    ...pages.map(({ name }) => {
      const r = results.find((result) => result.name === name);
      if (!r) return `| ${name} | Ikke tjekket |`;
      if (r.problems.length) return `| ${name} | ${r.unchecked ? "Ikke tjekket: " : ""}${r.problems.map(clean).join("<br>")} |`;
      return `| ${name} | ${r.retried ? "I orden (andet forsøg, fordi maskinen gik i stå)" : "I orden"} |`;
    }), "",
  ].join("\n");
}
