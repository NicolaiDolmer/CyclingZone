import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import express from "express";
import { MOUNT_WORDS, flushRateLimitLog, learnRouteWords, logRateLimited, routePattern } from "./rateLimitLog.ts";
import { aggregate, computeFindings } from "../../scripts/ops/railway-log-watch.mjs";

const UUID = "0b0e7a52-1111-4222-8333-944455556666";
const flush = () => {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (line: string) => void lines.push(line);
  try {
    flushRateLimitLog();
  } finally {
    console.warn = original;
  }
  return lines;
};
const router = express.Router();
router.post("/riders/:id/extend-contract", () => {});
learnRouteWords(router as any);

test("afvisninger samles til én linje pr. grænse, metode og rutemønster", () => {
  flush();
  for (let i = 0; i < 7; i += 1) logRateLimited("api-baseline", { method: "POST", originalUrl: `/api/riders/${UUID}/extend-contract?token=hemmelig` });
  logRateLimited("market-write", { method: "POST", originalUrl: "/api/x", baseUrl: "/api", route: { path: "/riders/:id/extend-contract" } });
  assert.deepEqual(flush(), [
    "[rate-limit] 429 api-baseline POST /api/riders/:id/extend-contract count='7'",
    "[rate-limit] 429 market-write POST /api/riders/:id/extend-contract count='1'",
  ]);
  assert.deepEqual(flush(), []);
});

test("id'er, navne, e-mail og token fra stien kommer aldrig i loggen", () => {
  for (const secret of [UUID, "12345", "spillernavn", "a@b.dk", "eyJhbGciOi.abc.def"]) {
    assert.equal(routePattern({ method: "GET", originalUrl: `/api/riders/${secret}` }), "/api/riders/:id");
    assert.equal(routePattern({ method: "GET", originalUrl: `/api/${secret}/riders` }), "unmatched");
  }
});

test("et angreb med mange stier giver højst 51 linjer", () => {
  flush();
  for (let i = 0; i < 500; i += 1) logRateLimited(`limiter-${i}`, { method: "GET", originalUrl: "/api/riders/x" });
  const lines = flush();
  assert.equal(lines.length, 51);
  assert.equal(lines.at(-1), "[rate-limit] 429 other other other count='450'");
});

test("logvagten slår alarm ved et kort udfald: den tæller afviste kald, ikke linjer", () => {
  flush();
  for (let i = 0; i < 30; i += 1) logRateLimited("api-baseline", { method: "GET", originalUrl: "/api/riders/x" });
  const first = flush();
  logRateLimited("api-baseline", { method: "GET", originalUrl: "/api/riders/y" });
  const rows = aggregate([...first, ...flush()].map((message) => ({ message, level: "info" })));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].cnt, 31);
  const config = JSON.parse(readFileSync(new URL("../../scripts/ops/railway-log-thresholds.json", import.meta.url), "utf8"));
  assert.equal(computeFindings(rows, rows, config).spikes.length, 1);
});

test("alle faste ord i router.use-stier er kendt af loggen", () => {
  const files = [
    new URL("../server.js", import.meta.url),
    ...readdirSync(new URL("../routes/", import.meta.url)).filter((f) => /\.(js|ts)$/.test(f) && !f.includes(".test.")).map((f) => new URL(`../routes/${f}`, import.meta.url)),
  ];
  const missing = new Set<string>();
  for (const file of files) {
    for (const match of readFileSync(file, "utf8").matchAll(/^\s*(?:router|app)\.use\(\s*"(\/[^"]*)"/gm)) {
      for (const word of match[1].split("/").filter(Boolean)) if (!MOUNT_WORDS.includes(word)) missing.add(word);
    }
  }
  assert.deepEqual([...missing], []);
});

test("alle grænser i koden logger deres afvisninger", () => {
  // Alle kodefiler gennemsøges, så en ny fil med sin egen grænse også fanges.
  const files = ["../routes/", "../api/", "./"].flatMap((dir) => readdirSync(new URL(dir, import.meta.url))
    .filter((f) => /\.(js|ts)$/.test(f) && !f.includes(".test.")).map((f) => dir + f));
  const found = new Set<string>();
  for (const path of files) {
    const code = readFileSync(new URL(path, import.meta.url), "utf8");
    if (/\brateLimit\(\{/.test(code)) found.add(path);
    for (const part of code.split(/= rateLimit\(\{|return rateLimit\(\{/).slice(1)) {
      assert.match(part.slice(0, 1500), /handler: quotaRejected\(|handler: \([^)]*\) => \{\s*logRateLimited\(/, path);
    }
  }
  assert.ok(found.size >= 6, [...found].join(", "));
});
