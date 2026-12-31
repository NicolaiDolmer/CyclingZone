import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { test } from "node:test";
import { checkPages, layoutProblems, NOT_STARTED, passed, report, status, until, type PageResult } from "./check-pages.ts";
import { blocksStart, FAULT_KINDS, faultFor, type Fault, parseFault, RUN_FAULTS, withStartFault } from "./faults.ts";
import { fixClock, globToRegExp, liveFlags, loadRoutes, NOW } from "./mock-server.ts";
import { PAGES } from "./pages.ts";
import { pickPhone } from "./simulator.ts";
import { attemptLimit, BUILD_MS, PAGES_MS, RUN_MS, START_MS, startSafari } from "./start.ts";
import { AppiumSafari } from "./webdriver.ts";

const workflow = readFileSync(path.resolve(import.meta.dirname, "../../../.github/workflows/ios-safari-nightly.yml"), "utf8").replaceAll("\r\n", "\n");

test("natprøven kører kun om natten og i hånden, aldrig på PR'er eller ved push", () => {
  const on = /^on:\n([\s\S]*?)^\S/m.exec(workflow)?.[1] ?? "";
  const triggers = [...on.matchAll(/^ {2}([\w-]+):/gm)].map((match) => match[1]);
  assert.deepEqual(triggers.sort(), ["schedule", "workflow_dispatch"]);
});

test("natprøven bruger ingen hemmeligheder og kun adresser på maskinen selv", () => {
  assert.doesNotMatch(workflow, /secrets\./);
  for (const [, address] of workflow.matchAll(/VITE_\w*URL: (\S+)/g)) assert.equal(address, "http://127.0.0.1:4173");
});

test("hver slags fejl rammer en side, der bliver prøvet, og kan vælges i workflowet", () => {
  const options = /options: \[(.*)\]/.exec(workflow)?.[1].split(", ");
  assert.deepEqual(options, ["none", "all", ...FAULT_KINDS, ...RUN_FAULTS]);
  for (const kind of FAULT_KINDS) assert.equal(PAGES.filter((page) => faultFor(parseFault(kind), page.path) === kind).length, 1, kind);
  for (const page of PAGES) assert.equal(faultFor("none", page.path), null);
  assert.throws(() => parseFault("ukendt"));
});

const good = { width: 402, contentWidth: 402, widest: null, nav: { top: 600, bottom: 660 }, screenBottom: 660, lowest: { bottom: 560, name: "a" } };

test("målingen melder overløb, manglende bundlinje og skjult indhold, og intet på en god side", () => {
  assert.deepEqual(layoutProblems(good, true), []);
  assert.match(layoutProblems({ ...good, contentWidth: 500 }, true)[0], /Vandret overløb/);
  assert.match(layoutProblems({ ...good, nav: null }, true)[0], /Bundlinjen mangler/);
  assert.match(layoutProblems({ ...good, lowest: { bottom: 620, name: "knap" } }, true)[0], /Skjult bag bundlinjen: knap \(20 px\)/);
  assert.match(layoutProblems({ ...good, screenBottom: 640 }, true)[0], /skærmens kant/);
});

test("den nyeste almindelige iPhone vælges", () => {
  const phone = (name: string) => ({ name, udid: name, deviceTypeIdentifier: `type ${name}` });
  assert.deepEqual(pickPhone({ devices: {
    "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [phone("iPhone 17 Pro"), phone("iPhone 17"), phone("iPad (A16)")],
    "com.apple.CoreSimulator.SimRuntime.iOS-26-10": [phone("iPhone 16"), phone("iPhone 17")],
    "com.apple.CoreSimulator.SimRuntime.tvOS-27-0": [phone("Apple TV")],
  } }), { name: "iPhone 17", udid: "iPhone 17", version: "26.10", type: "type iPhone 17", runtime: "com.apple.CoreSimulator.SimRuntime.iOS-26-10" });
  assert.throws(() => pickPhone({ devices: {} }));
});

test("prøvedataenes mønstre og de tændte kontakter læses rigtigt", () => {
  assert.ok(globToRegExp("**/auth/v1/token?**").test("http://127.0.0.1:4173/auth/v1/token?grant_type=password"));
  assert.ok(globToRegExp("**/api/races/*/team-orders**").test("http://127.0.0.1:4173/api/races/r1/team-orders"));
  assert.ok(!globToRegExp("**/api/races/*/team-orders**").test("http://127.0.0.1:4173/api/races/r1/x/team-orders"));
  const yaml = "features:\n  - id: a\n    state: live\n    flag: on_flag\n  - id: b\n    state: beta\n    flag: beta_flag\n  - id: c\n    state: live\n    flag: null\n";
  assert.deepEqual(liveFlags(yaml), { on_flag: true });
});

test("resultatet kan ikke nævne nogen eller bryde tabellen på GitHub", () => {
  const text = report([{ name: "Forside", path: "/", seconds: 1, problems: ["fejl | <b> @navn\nlinje"] }], "iPhone");
  assert.doesNotMatch(text, /@navn|<b>/);
  assert.match(text, /1 af 1 sider fejlede/);
  assert.ok(existsSync(path.join(import.meta.dirname, "package-lock.json")));
});

test("styringen af Safari starter, trykker og melder Appiums fejl videre", async () => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const missing = req.url?.endsWith("/url");
    res.writeHead(missing ? 500 : 200, { "content-type": "application/json" });
    const value = missing ? { error: "timeout", message: "siden svarer ikke" } : req.url === "/session" ? { sessionId: "s1" } : { "element-6066-11e4-a52e-4f735466cecf": "e1" };
    res.end(JSON.stringify({ value }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const safari = await AppiumSafari.start(`http://127.0.0.1:${(server.address() as { port: number }).port}`, {});
    await safari.tap("button");
    assert.deepEqual(seen, ["POST /session", "POST /session/s1/element", "POST /session/s1/element/e1/click"]);
    await assert.rejects(safari.goto("http://127.0.0.1/"), /timeout: siden svarer ikke/);
  } finally { server.closeAllConnections(); server.close(); }
});

test("et langsomt svar bruger ikke hele ventetiden", async () => {
  let asked = 0;
  assert.equal(await until(async () => { asked += 1; return asked === 3; }, 0), true);
  assert.equal(await until(async () => false, 0), false);
});

test("virker login ikke, får de næste sider ikke falske fejl", async () => {
  const visited: string[] = [];
  const browser = { goto: async (url: string) => { visited.push(url); throw new Error("nede"); }, run: async () => "/login" as never, tap: async () => {}, type: async () => {} };
  const results = await checkPages({ browser, base: "", pages: PAGES.slice(1, 4), screenshot: async () => {}, log: () => {} });
  assert.deepEqual(visited, ["/login", "/login"]);
  assert.deepEqual(results.map((r) => r.problems[0]), ["Prøven kunne ikke gennemføres: nede", ...Array(2).fill("Ikke prøvet, fordi login ikke virkede")]);
});

test("går maskinen i stå, prøves siden én gang til, men en fejl på siden prøves aldrig om", async () => {
  const layout = { ...good, nav: null };
  const browserWith = (stalls: number, errors: string[]) => {
    const visited: string[] = [];
    const browser = {
      goto: async (url: string) => { visited.push(url); if (visited.length <= stalls) throw new Error("Appium svarede ikke"); },
      run: async (fn: { name: string }) => ({ findVisible: true, measureLayout: layout, readErrors: errors, currentUrl: "/login?mode=signup" } as Record<string, unknown>)[fn.name] ?? null as never,
      tap: async () => {}, type: async () => {},
    };
    return { visited, check: () => checkPages({ browser: browser as never, base: "", pages: PAGES.slice(0, 1), screenshot: async () => {}, log: () => {} }) };
  };
  const once = browserWith(1, []);
  const [recovered] = await once.check();
  assert.deepEqual([recovered.problems, once.visited.length], [[], 2]);
  assert.match(report([recovered], "iPhone"), /I orden \(andet forsøg/);
  const twice = browserWith(9, []);
  assert.match((await twice.check())[0].problems[0], /Prøven kunne ikke gennemføres/);
  assert.equal(twice.visited.length, 2);
  const broken = browserWith(0, ["fejl i siden"]);
  assert.deepEqual([(await broken.check())[0].problems, broken.visited.length], [["fejl i siden"], 1]);
});

test("prøvedataene regner frister ud fra samme ur som siden", async () => {
  const page = { Date };
  fixClock(page, NOW);
  assert.ok(Math.abs(page.Date.now() - Date.parse(NOW)) < 60_000);
  assert.equal(new page.Date().toISOString().slice(0, 10), NOW.slice(0, 10));
  assert.equal(new page.Date(0).toISOString(), "1970-01-01T00:00:00.000Z");
  assert.ok(new page.Date() instanceof page.Date);
  await loadRoutes();
  const seed = await import("../../src/preview/seedData.js");
  const deadlines = JSON.stringify(seed).match(/"calculated_end":"[^"]+"/g) ?? [];
  assert.ok(deadlines.length > 0);
  for (const text of deadlines) assert.ok(Math.abs(Date.parse(text.slice(18, -1)) - Date.parse(NOW)) < 5 * 24 * 3_600_000, text);
});

const ok = (name: string): PageResult => ({ name, path: "/", seconds: 1, problems: [] });

test("kommer Safari ikke i gang, prøves der én gang til, og der ryddes op efter hvert forsøg", async () => {
  const run = async (works: number, hang = false) => {
    const seen: string[] = [];
    const result = await startSafari({
      start: async (attempt) => { seen.push(`start ${attempt}`); if (attempt >= works) return "safari"; if (hang) await new Promise(() => {}); throw new Error("gik i stå"); },
      stop: async (attempt) => { seen.push(`stop ${attempt}`); throw new Error("oprydning fejlede"); },
      attemptMs: () => hang ? 20 : 60_000, log: () => {},
    });
    return { result, seen };
  };
  assert.deepEqual(await run(1), { result: { safari: "safari", attempt: 1 }, seen: ["start 1"] });
  const second = { result: { safari: "safari", attempt: 2 }, seen: ["start 1", "stop 1", "start 2"] };
  assert.deepEqual(await run(2), second);
  assert.deepEqual(await run(2, true), second, "et forsøg, der hænger, bliver også stoppet");
  assert.deepEqual(await run(3), { result: null, seen: ["start 1", "stop 1", "start 2", "stop 2"] });
  assert.deepEqual([1, 2].map((n) => blocksStart("no-safari-once", n)), [true, false]);
  assert.deepEqual([1, 2].map((n) => blocksStart("no-safari", n)), [true, true]);
  assert.ok(![1, 2].some((n) => blocksStart("all", n) || blocksStart("none", n)));
});

test("den indlagte startfejl stopper forsøget, selv om Safari når at komme i gang", async () => {
  const run = (fault: Fault) => startSafari({ start: withStartFault(fault, async (attempt) => `safari ${attempt}`), stop: async () => {}, attemptMs: () => 60_000, log: () => {} });
  assert.deepEqual(await run("none"), { safari: "safari 1", attempt: 1 });
  assert.deepEqual(await run("no-safari-once"), { safari: "safari 2", attempt: 2 });
  assert.equal(await run("no-safari"), null);
});

test("to forsøg og siderne kan være der inden for workflowets grænser", () => {
  const [step, job] = [/Check the pages in Safari\r?\n\s+timeout-minutes: (\d+)/, /runs-on: macos-26\r?\n\s+timeout-minutes: (\d+)/].map((limit) => Number(limit.exec(workflow)?.[1]) * 60_000);
  assert.ok(BUILD_MS + 2 * START_MS + PAGES_MS <= RUN_MS && RUN_MS < step && step < job);
  const minutes = (attempt: number, left: number) => attemptLimit(attempt, left * 60_000) / 60_000;
  assert.equal(minutes(1, 36), 11);
  assert.equal(minutes(2, 30), 22, "sidste forsøg bruger tiden, der er tilbage, men ikke sidernes");
  assert.equal(minutes(2, 12), 11, "og har aldrig kortere tid end det første");
});

test("kun en nat, hvor alle sider er tjekket og i orden, er grøn", () => {
  const pages = [{ name: "A" }, { name: "B" }, { name: "C" }];
  const red = { ...ok("B"), problems: ["fejl"] };
  const skipped = { ...ok("C"), problems: ["Ikke prøvet, fordi tiden slap op"], unchecked: true };
  assert.deepEqual([passed([ok("A"), ok("B"), ok("C")], pages), status([ok("A"), ok("B"), ok("C")], pages)], [true, "alle 3 sider er i orden"]);
  assert.deepEqual([passed([ok("A"), red, ok("C")], pages), status([ok("A"), red, ok("C")], pages)], [false, "1 af 3 sider fejlede"]);
  assert.deepEqual([passed([ok("A"), red, skipped], pages), status([ok("A"), red, skipped], pages)], [false, "2 af 3 sider er tjekket, 1 fejlede. Ikke tjekket: C"]);
  assert.deepEqual([passed([ok("A")], pages), status([ok("A")], pages)], [false, "1 af 3 sider er tjekket. Ikke tjekket: B, C"], "stoppet midt i det hele");
  assert.equal(passed([], pages), false);
  assert.equal(passed([], []), false);
  assert.match(report([ok("A")], "iPhone", pages), /\| B \| Ikke tjekket \|/);
  assert.equal(NOT_STARTED, "prøven kom ikke i gang, ingen sider er tjekket");
});

test("slipper tiden op, begyndes ingen ny side, og resultatet er gemt efter hver side", async () => {
  const visited: string[] = [];
  const saved: number[] = [];
  const browser = { goto: async (url: string) => { visited.push(url); }, run: async () => null as never, tap: async () => {}, type: async () => {} };
  const results = await checkPages({ browser, base: "", pages: PAGES.slice(0, 3), endsAt: 0, screenshot: async () => {}, save: (r) => saved.push(r.length), log: () => {} });
  assert.deepEqual([visited, saved], [[], [1, 2, 3]]);
  assert.ok(results.every((r) => r.unchecked && r.problems[0] === "Ikke prøvet, fordi tiden slap op"));
});

test("en rød nat siger på kørslen og på sagen, hvad der skete, og bliver aldrig grøn", () => {
  assert.match(workflow, /name: "Resultat: \$\{\{ needs\.safari\.outputs\.result \|\| /);
  assert.match(workflow, /if: always\(\) && needs\.safari\.result != 'success'\r?\n\s+run: exit 1/);
  assert.match(workflow, /cat ios-safari\/resultat\.md/);
  assert.doesNotMatch(workflow, /Check the pages in Safari\r?\n(?:(?!- name).)*continue-on-error/s);
});
