import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import express from "express";
import cors from "cors";
import { rejectPlayAppPurchase } from "./playAppPurchase.ts";

async function withServer(run: (base: string, calls: () => number) => Promise<void>) {
  const app = express();
  let calls = 0;
  app.use(cors({ origin: ["https://cyclingzone.org"], credentials: true })); // fast liste som i prod (CodeQL #409)
  app.post("/checkout", rejectPlayAppPurchase, (_req, res) => { calls += 1; res.json({ checkout_url: "https://example.test/pay" }); });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => { server.once("listening", () => resolve()); });
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, () => calls);
  } finally {
    await new Promise((resolve) => { server.close(resolve); });
  }
}

test("a purchase from the Play app is refused before checkout runs", async () => {
  await withServer(async (base, calls) => {
    const res = await fetch(`${base}/checkout`, { method: "POST", headers: { "X-CZ-Client": "play-app" } });
    assert.equal(res.status, 403);
    assert.equal(await res.text(), "");
    assert.equal(calls(), 0);
  });
});

test("the web purchase is unchanged, with or without another client name", async () => {
  await withServer(async (base, calls) => {
    for (const headers of [{}, { "X-CZ-Client": "web" }] as Record<string, string>[]) {
      const res = await fetch(`${base}/checkout`, { method: "POST", headers });
      assert.equal(res.status, 200);
    }
    assert.equal(calls(), 2);
  });
});

test("the browser may send the header: the CORS preflight allows it", async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/checkout`, {
      method: "OPTIONS",
      headers: { Origin: "https://cyclingzone.org", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type,x-cz-client" },
    });
    assert.match(res.headers.get("access-control-allow-headers") ?? "", /x-cz-client/i);
  });
});

test("the checkout route has the guard, and the cancellation portal does not", () => {
  const source = readFileSync(new URL("../routes/api.js", import.meta.url), "utf8");
  const line = (path: string) => source.split("\n").find((l) => l.startsWith(`router.post("${path}"`)) ?? "";
  assert.match(line("/billing/checkout"), /requireAuth, billingLimiter, rejectPlayAppPurchase/);
  assert.doesNotMatch(line("/billing/portal"), /rejectPlayAppPurchase/);
});
