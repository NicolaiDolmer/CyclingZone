// Går siderne igennem og samler alt, der er galt (#10064). Kender ikke Appium, så de samme
// prøver kan køres i en anden browser, når de skal rettes.
import type { PageSpec } from "./pages.ts";
import { coveredBy, currentUrl, findVisible, forgetLogin, measureLayout, readErrors, scrollToEnd, type Layout, type Target } from "./probes.ts";
import type { Browser } from "./webdriver.ts";

const MARK = "data-cz-safari-tap";

export interface PageResult { name: string; path: string; seconds: number; problems: string[]; retried?: boolean }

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

export async function checkPages({ browser, base, pages, screenshot, timeoutMs = 30_000, log = console.log }: {
  browser: Browser; base: string; pages: readonly PageSpec[]; screenshot: (name: string) => Promise<void>; timeoutMs?: number; log?: (line: string) => void;
}): Promise<PageResult[]> {
  const results: PageResult[] = [];
  let loggedIn = true;
  for (const [index, page] of pages.entries()) {
    const started = Date.now();
    const slug = `${String(index + 1).padStart(2, "0")}-${page.name.toLowerCase().replace(/[^a-zæøå]+/g, "-")}`;
    let problems: string[];
    let retried = false;
    if (page.nav && !loggedIn) problems = ["Ikke prøvet, fordi login ikke virkede"];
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
    } catch (error) {
      problems = [`Prøven kunne ikke gennemføres: ${(error as Error).message.split("\n")[0]}`];
      await screenshot(`${slug}-afbrudt`).catch(() => {});
    }
    if (page.path === "/login") loggedIn = new RegExp("^/dashboard").test(await browser.run(currentUrl).catch(() => ""));
    const seconds = Math.round((Date.now() - started) / 1000);
    results.push({ name: page.name, path: page.path, seconds, problems, retried });
    log(`${problems.length ? "RØD  " : "GRØN "} ${page.name} (${seconds} s)${problems.map((p) => `\n       ${p}`).join("")}`);
  }
  return results;
}

export function report(results: readonly PageResult[], device: string): string {
  const red = results.filter((r) => r.problems.length);
  const clean = (text: string) => text.replace(/[\r\n|`<>@]/g, " ").slice(0, 300);
  return [
    `**Safari på ${device}:** ${red.length ? `${red.length} af ${results.length} sider fejlede` : `alle ${results.length} sider er i orden`}`,
    "", "| Side | Resultat |", "|---|---|",
    ...results.map((r) => `| ${r.name} | ${r.problems.length ? r.problems.map(clean).join("<br>") : r.retried ? "I orden (andet forsøg, fordi maskinen gik i stå)" : "I orden"} |`), "",
  ].join("\n");
}
