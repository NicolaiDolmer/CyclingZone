// #8797 — browser-klienten melder læsninger der rammer 1.000-rækkeloftet.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createBrowserRowCapObserver, type RowCapFinding } from "./supabaseRowCapAlarm.ts";
import { ALARM_LOAD_ATTEMPTS, ALARM_RETRY_PAUSE_MS, createLazyRowCapAlarmFetch } from "./supabaseRowCapAlarmLazy.ts";

function pgResponse(rows: number): Response {
  return new Response("[]", { status: 200, headers: { "content-range": `0-${rows - 1}/*` } });
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("naiv læsning med præcis 1.000 rækker rapporteres, .range() gør ikke", async () => {
  const reports: RowCapFinding[] = [];
  const f = createLazyRowCapAlarmFetch(
    async () => pgResponse(1000),
    async () => createBrowserRowCapObserver((x) => reports.push(x), () => 0),
  );
  await f("https://x.supabase.co/rest/v1/riders?select=nationality_code", { method: "GET" });
  await f("https://x.supabase.co/rest/v1/riders?select=id&offset=0&limit=1000", { method: "GET" });
  await settle();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].table, "riders");
});

test("alarm-modulet hentes én gang, og svaret returneres uændret", async () => {
  let loads = 0;
  const original = pgResponse(1000);
  const f = createLazyRowCapAlarmFetch(async () => original, async () => {
    loads += 1;
    return createBrowserRowCapObserver(() => {}, () => 0);
  });
  assert.equal(await f("https://x.supabase.co/rest/v1/teams?select=id", { method: "GET" }), original);
  await f("https://x.supabase.co/rest/v1/teams?select=id", { method: "GET" });
  await settle();
  assert.equal(loads, 1);
});

test("et alarm-modul der ikke kan hentes vælter aldrig kaldet", async () => {
  const f = createLazyRowCapAlarmFetch(async () => pgResponse(1000), () => Promise.reject(new Error("chunk mangler")));
  const res = await f("https://x.supabase.co/rest/v1/teams?select=id", { method: "GET" });
  await settle();
  assert.equal(res.status, 200);
});

const READ = "https://x.supabase.co/rest/v1/riders?select=id";

test("fejler hentningen først og lykkes så, slår alarmen til ved næste svar efter pausen", async () => {
  const reports: RowCapFinding[] = [];
  let loads = 0;
  let clock = 0;
  const f = createLazyRowCapAlarmFetch(async () => pgResponse(1000), async () => {
    loads += 1;
    if (loads === 1) throw new Error("chunk mangler");
    return createBrowserRowCapObserver((x) => reports.push(x), () => 0);
  }, () => clock);
  await f(READ);
  await settle();
  await f(READ);
  await settle();
  assert.equal(loads, 1, "der spørges ikke igen, før pausen er gået");
  assert.equal(reports.length, 0);
  clock = ALARM_RETRY_PAUSE_MS;
  await f(READ);
  await settle();
  assert.equal(loads, 2);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].table, "riders");
});

test("mangler filen helt, stopper forsøgene ved loftet", async () => {
  let loads = 0;
  let clock = 0;
  const f = createLazyRowCapAlarmFetch(async () => pgResponse(1000), async () => { loads += 1; throw new Error("404"); }, () => clock);
  for (let i = 0; i < 50; i += 1) {
    const response = await f(READ);
    assert.equal(response.status, 200);
    await settle();
    clock += ALARM_RETRY_PAUSE_MS;
  }
  assert.equal(loads, ALARM_LOAD_ATTEMPTS);
});

test("mange svar på én gang giver ét forsøg, og er nettet væk, bruges der ingen", async () => {
  let loads = 0;
  let online = false;
  const f = createLazyRowCapAlarmFetch(
    async () => { if (!online) throw new TypeError("Load failed"); return pgResponse(1); },
    async () => { loads += 1; throw new Error("chunk mangler"); },
    () => 0,
  );
  await assert.rejects(f(READ), /Load failed/);
  assert.equal(loads, 0);
  online = true;
  await Promise.all(Array.from({ length: 20 }, () => f(READ)));
  await settle();
  assert.equal(loads, 1);
});

test("svaret venter aldrig på alarmen, og en alarm der kaster med det samme, vælter det ikke", async () => {
  const hanging = createLazyRowCapAlarmFetch(async () => pgResponse(1000), () => new Promise(() => {}));
  assert.equal((await hanging(READ)).status, 200);
  const throwing = createLazyRowCapAlarmFetch(async () => pgResponse(1000), () => { throw new Error("med det samme"); });
  assert.equal((await throwing(READ)).status, 200);
  await settle();
});

test("kaster observatøren selv, slipper fejlen ikke ud", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  const f = createLazyRowCapAlarmFetch(async () => pgResponse(1000), async () => () => { throw new Error("alarmen gik i stykker"); });
  assert.equal((await f(READ)).status, 200);
  await new Promise((resolve) => setTimeout(resolve, 20));
  process.off("unhandledRejection", onUnhandled);
  assert.deepEqual(unhandled, []);
});

test("alarmens import melder selv, at den ikke kræver en genindlæsning", () => {
  const src = readFileSync(new URL("./supabaseRowCapAlarmLazy.ts", import.meta.url), "utf8");
  assert.match(src, /importWithoutReload\(\(\) => import\("\.\/supabaseRowCapAlarm\.ts"\)\)/);
});

test("supabase.ts sætter den dovne alarm-fetch på browser-klienten og importerer ikke alarmen statisk", () => {
  const src = readFileSync(new URL("./supabase.ts", import.meta.url), "utf8");
  assert.match(src, /global:\s*\{\s*fetch:\s*createLazyRowCapAlarmFetch\(\)\s*\}/);
  assert.doesNotMatch(src, /from\s+["']\.\/supabaseRowCapAlarm\.ts["']/);
  const lazySrc = readFileSync(new URL("./supabaseRowCapAlarmLazy.ts", import.meta.url), "utf8");
  assert.doesNotMatch(lazySrc, /^import\s+(?!type\b)[^;]*["']\.\/supabaseRowCapAlarm\.ts["']/m);
});
