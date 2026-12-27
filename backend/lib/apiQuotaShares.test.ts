// #9369: mange åbne faner må aldrig få en spillers egen handling afvist.
import { test } from "node:test";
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

const routes = [...source.matchAll(/^router\.(get|post|put|patch|delete)\("([^"]+)",([^\n]*)/gm)].map((m) => ({
  key: `${m[1].toUpperCase()} ${m[2]}`,
  method: m[1].toUpperCase(),
  match: new RegExp(`^${m[2].replace(/:[^/]+/g, "[^/]+")}$`),
  limiter: /\b(\w+Limiter)\b/.exec(m[3])?.[1],
}));

/** Kører den rigtige kode fra api.js for de fælles grænser og de rigtige grænser pr. rute. */
async function withApi(run: (send: (call: string, user?: string, ip?: string) => Promise<any>, seen: () => number) => Promise<void>, onlyTotal = false) {
  const app = express();
  app.set("trust proxy", 1);
  const start = source.indexOf("const quotaRejected");
  const end = source.indexOf("router.use(apiBaselineLimiter);");
  assert.ok(start > 0 && end > start);
  let block = source.slice(start, end) + "router.use(apiBaselineLimiter);";
  if (onlyTotal) block = block.replace("router.use(apiBackgroundLimiter);", "").replace("router.use(apiNonActionLimiter);", "");
  new Function(
    "router", "rateLimit", "userOrIpKey", "logRateLimited", "retryAfterSeconds", "quotaClass",
    "API_BACKGROUND_PER_MINUTE", "API_NON_ACTION_PER_MINUTE", "API_TOTAL_PER_MINUTE", block,
  )(app, rateLimit, limiters.userOrIpKey, () => {}, limiters.retryAfterSeconds, shares.quotaClass,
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
  const send = (call: string, user = "", ip = "198.51.100.1") => new Promise<any>((resolve, reject) => {
    const [method, path] = call.split(" ");
    if (user) users.add(user);
    const req = http.request({ host: "127.0.0.1", port, method, path, agent, headers: { "x-forwarded-for": ip, ...(user && { "x-user": user }) } }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode, limiter: JSON.parse(body).limiter }));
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

test("#9936: 15 forumkontakter går igennem og bruger ikke af pladsen til indlæg", async () => {
  await withApi(async (send) => {
    for (let i = 0; i < 15; i += 1) assert.equal((await send("PUT /forum/category-mutes", "f")).status, 200);
    assert.equal((await send("PATCH /forum/threads/read-all", "f")).status, 200);
    const post = routes.find((r) => r.limiter === "forumWriteLimiter" && r.method === "POST")!.key.replace(/:\w+/g, "x");
    for (let i = 0; i < 10; i += 1) assert.equal((await send(post, "f")).status, 200);
    assert.equal((await send(post, "f")).limiter, "forum-write");
  });
});

test("alle ruter på listerne findes i api.js", () => {
  const known = new Set(routes.map((r) => r.key));
  assert.deepEqual(shares.CLASSIFIED_ROUTES.filter((key) => !known.has(key)), []);
});

test("quotaClass: store bogstaver og skråstreg til sidst ændrer intet, og en ukendt skrivning er en handling", () => {
  assert.equal(shares.quotaClass("POST", "/Presence/"), "background");
  assert.equal(shares.quotaClass("POST", "/riders/abc/view"), "background");
  assert.equal(shares.quotaClass("HEAD", "/teams/x"), "read");
  assert.equal(shares.quotaClass("GET", "/feature-flags"), "read");
  assert.equal(shares.quotaClass("POST", "/noget-nyt"), "action");
});

test("træningsrouterne får træningsgrænsen", () => {
  for (const mount of ["programs", "groups", "fatigue-rules"]) {
    const start = source.indexOf(`router.use("/training/${mount}"`);
    assert.match(source.slice(start, start + 260), /writeLimiter: trainingWriteLimiter, readLimiter: pageLimiter/, mount);
  }
});
