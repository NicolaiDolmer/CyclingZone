// #9369: mange åbne faner må aldrig få en spillers egen handling afvist.
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import express from "express";
import rateLimit from "express-rate-limit";
import * as shares from "./apiQuotaShares.ts";
import * as limiters from "./rateLimiters.js";

const source = readFileSync(new URL("../routes/api.js", import.meta.url), "utf8");
const LIMITERS = limiters as unknown as Record<string, any>;

// De kald, én rytterfane sendte ved målingen 27/12 med 30 faner.
const RIDER_TAB = [
  "GET /inbox/pending", "GET /inbox/pending", "GET /me/selection-reminder", "GET /scouting/me", "GET /feature-flags",
  "GET /feature-flags", "GET /deadline-day/status", "GET /riders/r1/bid-timeline", "GET /riders/r1/retirement-status",
  "GET /training/me", "GET /display-flags", "GET /club/facilities", "GET /academy/visibility", "GET /me/seen-markers",
  "GET /me/locked-sales", "GET /forum/unread-status", "POST /presence", "POST /achievements/check", "POST /riders/r1/view",
  "GET /auctions/window", "POST /scouting/estimates",
];
const EXTEND = "POST /riders/r1/extend-contract";
// Hele forløb: opslaget, der låser bekræft-knappen op, og handlingen bagefter.
const FLOWS = [
  ["GET /riders/r1/extend-quote", EXTEND],
  ["GET /riders/r1/release-quote", "POST /riders/r1/release"],
  ["GET /riders/r1/academy-release-quote", "POST /riders/r1/academy-release"],
  ["GET /riders/r1/academy-demote-quote", "GET /riders/r1/move-race-impact", "POST /riders/r1/squad"],
  ["POST /riders/extend-contracts/quote", "POST /riders/extend-contracts"],
  ["GET /races/distribution/clear-preview", "POST /races/distribution/clear"],
  ["POST /board/request/preview", "POST /board/request"],
  ["PATCH /notifications/n1/read"],
];

const routes = [...source.matchAll(/^router\.(get|post|put|patch|delete)\("([^"]+)",([^\n]*)/gm)].map((m) => ({
  key: `${m[1].toUpperCase()} ${m[2]}`,
  method: m[1].toUpperCase(),
  match: new RegExp(`^${m[2].replace(/:[^/]+/g, "[^/]+")}$`),
  limiter: /\b(\w+Limiter)\b/.exec(m[3])?.[1],
}));

// Træningsprogrammerne har deres egen router. Grænsen læses fra monteringen i api.js og ruterne i routeren.
const programs = readFileSync(new URL("../routes/trainingPrograms.js", import.meta.url), "utf8");
const mount = source.slice(source.indexOf('router.use("/training/programs"')).slice(0, 260);
for (const m of programs.matchAll(/^\s*router\.(get|post|put|patch|delete)\("([^"]+)", requireAuth, (\w+Limiter)/gm)) {
  const key = `${m[1].toUpperCase()} /training/programs${m[2] === "/" ? "" : m[2]}`;
  routes.unshift({ key, method: m[1].toUpperCase(), match: new RegExp(`^${key.split(" ")[1]}$`), limiter: new RegExp(`${m[3]}: (\\w+)`).exec(mount)?.[1] });
}

/** Kører den rigtige kode fra api.js for de fælles grænser og de rigtige grænser pr. rute. */
async function withApi(run: (send: (call: string, user?: string, ip?: string, retry?: boolean) => Promise<any>, seen: () => number) => Promise<void>, onlyTotal = false) {
  // Uret styres, så et minutskift midt i en prøve ikke afgør udfaldet.
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 27, 11, 43, 5) });
  const app = express();
  app.set("trust proxy", 1);
  const start = source.indexOf("const quotaRejected");
  const end = source.indexOf("router.use(apiBaselineLimiter);");
  assert.ok(start > 0 && end > start);
  let block = source.slice(start, end) + "router.use(apiBaselineLimiter);";
  if (onlyTotal) block = block.replace("router.use(apiBackgroundLimiter);", "").replace("router.use(apiNonActionLimiter);", "");
  new Function(
    "router", "rateLimit", "userOrIpKey", "logRateLimited", "retryAfterSeconds", "quotaClass", "MinuteStore",
    "API_BACKGROUND_PER_MINUTE", "API_NON_ACTION_PER_MINUTE", "API_TOTAL_PER_MINUTE", block,
  )(app, rateLimit, limiters.userOrIpKey, () => {}, limiters.retryAfterSeconds, shares.quotaClass, shares.MinuteStore,
    shares.API_BACKGROUND_PER_MINUTE, shares.API_NON_ACTION_PER_MINUTE, shares.API_TOTAL_PER_MINUTE);
  let reachedAuth = 0;
  const users = new Set<string>();
  app.use((req: any, res, next) => {
    reachedAuth += 1;
    if (!req.headers["x-user"]) return void res.status(401).json({});
    req.user = { id: req.headers["x-user"] };
    next();
  });
  app.use((req, res, next) => {
    const name = routes.find((r) => r.method === req.method && r.match.test(req.path))?.limiter;
    return name ? LIMITERS[name](req, res, next) : next();
  });
  app.use((_req, res) => void res.json({ ok: true }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const port = (server.address() as { port: number }).port;
  const agent = new http.Agent({ keepAlive: true });
  const send = (call: string, user = "", ip = "198.51.100.1", retry = false) => new Promise<any>((resolve, reject) => {
    const [method, path] = call.split(" ");
    if (user) users.add(user);
    const req = http.request({ host: "127.0.0.1", port, method, path, agent, headers: { "x-forwarded-for": ip, ...(user && { "x-user": user }) } }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode, limiter: JSON.parse(body).limiter, ...(retry && { retry: res.headers["retry-after"] }) }));
    });
    req.on("error", reject);
    req.end();
  });
  try {
    await run(send, () => reachedAuth);
  } finally {
    for (const user of users) for (const limiter of Object.values(LIMITERS)) limiter?.resetKey?.(`u:${user}`);
    agent.destroy();
    server.close();
    mock.timers.reset();
  }
}

test("uden fordelingen afviser 30 rytterfaner spillerens egen handling (fejlen fra 27/12)", async () => {
  await withApi(async (send) => {
    for (let tab = 0; tab < 30; tab += 1) for (const call of RIDER_TAB) await send(call, "a");
    assert.deepEqual(await send(EXTEND, "a"), { status: 429, limiter: "api-baseline" });
  }, true);
});

for (const tabs of [30, 60]) {
  test(`${tabs} rytterfaner på et minut afviser aldrig spillerens egne handlinger`, async () => {
    await withApi(async (send) => {
      for (let tab = 0; tab < tabs; tab += 1) for (const call of RIDER_TAB) await send(call, "a");
      for (let i = 0; i < 20; i += 1) assert.equal((await send(EXTEND, "a")).status, 200);
      assert.equal((await send("POST /auctions/x/bid", "a")).status, 200);
      assert.equal((await send("PUT /teams/my", "a")).status, 200);
    });
  });
}

for (const tabs of [30, 60]) {
  test(`${tabs} rytterfaner: spilleren kan både hente prisen og bekræfte`, async () => {
    await withApi(async (send) => {
      for (let tab = 0; tab < tabs; tab += 1) for (const call of RIDER_TAB) await send(call, "a");
      for (const call of FLOWS.flat()) assert.deepEqual(await send(call, "a"), { status: 200, limiter: undefined }, call);
    });
  });
}

test("faner åbnet hen over et minutskift tager heller ikke opslagene fra spilleren", async () => {
  // Grænsen pr. side følger sit eget minut, så den kan nå at blive fuld, selv om de fælles grænser begynder forfra.
  await withApi(async (send) => {
    mock.timers.tick(45_000);
    for (let tab = 0; tab < 18; tab += 1) for (const call of RIDER_TAB) await send(call, "a");
    mock.timers.tick(15_000);
    for (let tab = 0; tab < 18; tab += 1) for (const call of RIDER_TAB) await send(call, "a");
    assert.equal((await send("GET /me/locked-sales", "a")).limiter, "page");
    for (const call of FLOWS.flat()) assert.deepEqual(await send(call, "a"), { status: 200, limiter: undefined }, call);
  });
});

test("30 faner med egne ryttere: hver fane får sin pris, og spilleren kan bekræfte", async () => {
  await withApi(async (send) => {
    for (let tab = 0; tab < 30; tab += 1) {
      for (const call of RIDER_TAB) await send(call, "a");
      assert.equal((await send("GET /riders/r1/extend-quote", "a")).status, 200, `fane ${tab + 1}`);
    }
    for (let i = 0; i < 10; i += 1) assert.equal((await send(EXTEND, "a")).status, 200);
  });
});

test("pladsen til handlinger holder også, når siden henter på begge sider af et skift", async () => {
  // Fundet i den uafhængige kontrol: startede grænserne hver sit minut, kunne siden hente to kvoter i ét af dem.
  await withApi(async (send) => {
    const reads = async (n: number) => { for (let i = 0; i < n; i += 1) await send("GET /teams/x", "s"); };
    await send("POST /training/r1", "s"); // 0 s: starter kun den samlede grænse
    mock.timers.tick(3_000);
    await reads(1); // 3 s: starter grænsen for hentninger
    mock.timers.tick(58_000);
    await send("POST /training/r1", "s"); // 61 s: nyt minut for den samlede grænse
    await reads(600);
    mock.timers.tick(3_000);
    await reads(600); // 64 s: nyt minut for hentninger
    for (let i = 0; i < 20; i += 1) assert.equal((await send(EXTEND, "s")).status, 200);
  });
});

test("Retry-After er tiden til næste minut", async () => {
  await withApi(async (send) => {
    mock.timers.tick(35_000);
    for (let i = 0; i < 540; i += 1) await send("GET /teams/x", "s");
    assert.deepEqual(await send("GET /teams/x", "s", undefined, true), { status: 429, limiter: "api-read", retry: "20" });
  });
});

test("14 rytterfaner på et minut giver ingen afvisning (før blev fane 14 ramt)", async () => {
  await withApi(async (send) => {
    for (let tab = 0; tab < 14; tab += 1) for (const call of RIDER_TAB) assert.equal((await send(call, "a")).status, 200, `${call}, fane ${tab + 1}`);
  });
});

test("en anden spiller bag samme IP kan stadig handle, og en anden IP mærker intet", async () => {
  await withApi(async (send) => {
    for (let tab = 0; tab < 60; tab += 1) for (const call of RIDER_TAB) await send(call, "a");
    assert.equal((await send(EXTEND, "b")).status, 200);
    assert.equal((await send("PUT /teams/my", "b")).status, 200);
    for (const call of RIDER_TAB) assert.equal((await send(call, "c", "203.0.113.9")).status, 200, call);
  });
});

test("tre spillere bag samme IP med otte faner hver får alt igennem", async () => {
  await withApi(async (send) => {
    for (let tab = 0; tab < 8; tab += 1) for (const user of ["a", "b", "c"]) for (const call of RIDER_TAB) assert.equal((await send(call, user)).status, 200, `${call} ${user} ${tab}`);
  });
});

test("login-laget rammes højst 600 gange i minuttet pr. IP, uanset blandingen af kald", async () => {
  const mixes = [["GET /teams/x"], ["PUT /teams/my"], ["POST /presence", "GET /teams/x", "PUT /teams/my"]];
  for (const mix of mixes) {
    await withApi(async (send, reachedAuth) => {
      for (let i = 0; i < 1000; i += 1) await send(mix[i % mix.length]);
      assert.ok(reachedAuth() <= 600, `${mix}: ${reachedAuth()}`);
    });
  }
});

test("40 træningsvalg på et minut går igennem og bruger ikke af pladsen til køb og salg", async () => {
  await withApi(async (send) => {
    for (let i = 0; i < 40; i += 1) assert.equal((await send("POST /training/r1", "t")).status, 200);
    for (let i = 0; i < 30; i += 1) assert.equal((await send("POST /transfers", "t")).status, 200);
    assert.deepEqual(await send("POST /transfers", "t"), { status: 429, limiter: "market-write" });
  });
});

test("træningsvalg går igennem, når 60 faner og spillerens køb og salg har brugt deres plads", async () => {
  // 28/12 blev PUT /training/programs/cell afvist i drift. 41 på et minut er det hurtigste målte tempo.
  const CELL = "PUT /training/programs/cell";
  assert.equal(routes.find((r) => r.key === CELL)?.limiter, "trainingWriteLimiter");
  assert.equal(shares.quotaClass("PUT", "/training/programs/cell"), "action");
  await withApi(async (send) => {
    for (let i = 0; i < 15; i += 1) await send("POST /transfers", "a");
    for (let tab = 0; tab < 60; tab += 1) for (const call of RIDER_TAB) await send(call, "a");
    assert.equal((await send("GET /teams/x", "a")).status, 429); // siden selv er stoppet
    for (let i = 0; i < 41; i += 1) assert.deepEqual(await send(CELL, "a"), { status: 200, limiter: undefined }, `valg ${i + 1}`);
  });
  await withApi(async (send) => {
    for (let i = 0; i < 31; i += 1) await send("POST /transfers", "b");
    assert.equal((await send("POST /transfers", "b")).limiter, "market-write");
    assert.equal((await send(CELL, "b")).status, 200);
  });
});

test("#9936: 15 forumkontakter går igennem og bruger ikke af pladsen til indlæg", async () => {
  await withApi(async (send) => {
    for (let i = 0; i < 15; i += 1) assert.equal((await send("PUT /forum/category-mutes", "f")).status, 200);
    assert.equal((await send("PATCH /forum/threads/read-all", "f")).status, 200);
    const post = routes.find((r) => r.limiter === "forumWriteLimiter" && r.method === "POST")!.key.replace(/:\w+/g, "x");
    for (let i = 0; i < 10; i += 1) assert.equal((await send(post, "f")).status, 200);
    assert.equal((await send(post, "f")).limiter, "forum-write");
  });
});

test("forløbene i prøven bruger ruter, der findes", () => {
  const missing = FLOWS.flat().filter((call) => !routes.some((r) => call.startsWith(`${r.method} `) && r.match.test(call.split(" ")[1])));
  assert.deepEqual(missing, []);
});

test("alle ruter på listerne findes i api.js", () => {
  const known = new Set(routes.map((r) => r.key));
  assert.deepEqual(shares.CLASSIFIED_ROUTES.filter((key) => !known.has(key)), []);
});

test("quotaClass: store bogstaver og skråstreg til sidst ændrer intet, og en ukendt skrivning er en handling", () => {
  assert.equal(shares.quotaClass("POST", "/Presence/"), "background");
  assert.equal(shares.quotaClass("POST", "/riders/abc/view"), "background");
  assert.equal(shares.quotaClass("HEAD", "/teams/x"), "read");
  assert.equal(shares.quotaClass("GET", "/riders/abc/extend-quote"), "action");
  assert.equal(shares.quotaClass("GET", "/riders/abc/bid-timeline"), "read");
  assert.equal(shares.quotaClass("GET", "/feature-flags"), "read");
  assert.equal(shares.quotaClass("POST", "/collect"), "read"); // anonym måling må ikke bruge pladsen til handlinger
  assert.equal(shares.quotaClass("POST", "/noget-nyt"), "action");
});

test("træningsrouterne får træningsgrænsen", () => {
  for (const mount of ["programs", "groups", "fatigue-rules"]) {
    const start = source.indexOf(`router.use("/training/${mount}"`);
    assert.match(source.slice(start, start + 260), /writeLimiter: trainingWriteLimiter, readLimiter: pageLimiter/, mount);
  }
});
