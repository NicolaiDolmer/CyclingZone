// scripts/ci/backend-image-probe.mjs
// Køres INDE i det byggede backend-image af .github/workflows/backend-image.yml
// (#9040), mod en server, der er startet uden netadgang og uden hemmeligheder.
// Viser, at en ny Node-version kan starte serveren og svare på flere kald over
// samme forbindelse. Selve nedlukningen (SIGTERM) prøver workflowet bagefter.
//
// Brug: node backend-image-probe.mjs [port]
import assert from "node:assert/strict";
import { Agent, request } from "node:http";

const port = Number(process.argv[2] ?? process.env.PORT ?? 3001);
const BOOT_LIMIT_MS = 60_000; // samme grænse som healthcheckTimeout i railway.json

const agent = new Agent({ keepAlive: true, maxSockets: 1 });

function call(path, { method = "GET", body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = body === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(body) };
    const req = request({ host: "127.0.0.1", port, path, method, headers, agent }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8"), reused: req.reusedSocket }));
    });
    req.setTimeout(10_000, () => req.destroy(new Error(`intet svar på ${method} ${path} inden 10 s`)));
    req.on("error", reject);
    req.end(body);
  });
}

const started = Date.now();
for (;;) {
  try {
    if ((await call("/health")).status === 200) break;
  } catch (error) {
    if (error.code !== "ECONNREFUSED" && error.code !== "ECONNRESET") throw error;
  }
  if (Date.now() - started > BOOT_LIMIT_MS) throw new Error("serveren svarede ikke på /health inden 60 s");
  await new Promise((resolve) => setTimeout(resolve, 250));
}
const bootMs = Date.now() - started;

// Blandede kald på ÉN forbindelse: /health, et stort kald til en side, der ikke
// findes, og defekt JSON. Bliver et svar forskudt, rammer det næste forkert.
const big = JSON.stringify({ text: "æ".repeat(100_000) });
for (let round = 0; round < 25; round += 1) {
  const health = await call("/health");
  assert.equal(health.status, 200);
  assert.equal(JSON.parse(health.text).status, "ok");
  assert.equal(health.reused, true, "forbindelsen til /health blev ikke genbrugt");

  const missing = await call("/findes-ikke", { method: "POST", body: big });
  assert.equal(missing.status, 404);
  assert.equal(missing.reused, true, "forbindelsen blev ikke genbrugt efter et kald med krop");

  const invalid = await call("/findes-ikke", { method: "POST", body: "{" });
  assert.equal(invalid.status, 400, "defekt JSON skal give 400");
}
agent.destroy();

// Serverens egne udgående kald går gennem fetch: samme prøve den vej.
for (let round = 0; round < 25; round += 1) {
  const response = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal((await response.json()).status, "ok");
}

console.log(`Node ${process.versions.node}: /health efter ${bootMs} ms, 75 kald på én forbindelse og 25 med fetch`);
