// Prøver til scripts/check-node-security-release.mjs (#9040). Ingen netadgang:
// listen fra nodejs.org gives altid ind som opdigtede data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkNodeRelease,
  findNewerSecurityReleases,
  PIN_FILES,
  readPins,
  renderIssue,
} from "./check-node-security-release.mjs";

const DIGEST_A = `sha256:${"a".repeat(64)}`;
const DIGEST_B = `sha256:${"b".repeat(64)}`;

const files = ({ engines = "24.1.0", docker = "24.1.0", dockerDigest = DIGEST_A, rehearsal = "24.1.0", rehearsalDigest = DIGEST_A } = {}) => ({
  packageJson: JSON.stringify({ engines: { node: engines } }),
  dockerfile: `# Basen\nFROM node:${docker}-bookworm-slim@${dockerDigest}\n`,
  rehearsal: `env:\n  NODE_IMAGE: node:${rehearsal}-bookworm-slim@${rehearsalDigest}\n`,
});

const INDEX = [
  // Listen har også forhåndsudgaver med et andet versionsformat (set 23/12-2026).
  { version: "v27.0.0-alpha.0.5.0", date: "2026-12-23", security: false },
  { version: "v24.99.0-rc.1", date: "2027-02-02", security: true },
  { version: "v26.3.0", date: "2027-02-01", security: true },
  { version: "v24.10.0", date: "2027-01-20", security: false },
  { version: "v24.9.0", date: "2027-01-10", security: true },
  { version: "v24.2.0", date: "2026-12-20", security: true },
  { version: "v24.1.1", date: "2026-12-10", security: false },
  { version: "v24.1.0", date: "2026-12-01", security: true },
  { version: "v22.30.0", date: "2027-01-10", security: true },
];

const answers = (body, { ok = true, status = 200 } = {}) => async () => ({ ok, status, json: async () => body });

test("de tre låste steder i repoet er enige om version og digest", () => {
  const read = (file) => readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), "utf8");
  const pins = readPins(Object.fromEntries(Object.entries(PIN_FILES).map(([key, file]) => [key, read(file)])));
  assert.deepEqual(pins.problems, []);
  assert.match(pins.version, /^24\.\d+\.\d+$/);
});

test("uenige versioner og digests meldes hver for sig", () => {
  assert.deepEqual(readPins(files()).problems, []);
  assert.equal(readPins(files({ engines: "24.1.1" })).problems.length, 2); // begge de andre er uenige med den
  assert.equal(readPins(files({ rehearsal: "24.1.1" })).problems.length, 1);
  assert.match(readPins(files({ rehearsalDigest: DIGEST_B })).problems.join(), /digest/);
});

test("en version, der ikke er låst helt, er en fejl og ikke en tom måling", () => {
  assert.match(readPins(files({ engines: ">=24 <25" })).problems.join(), /backend\/package\.json/);
  assert.match(readPins({ ...files(), dockerfile: "FROM node:24-slim\n" }).problems.join(), /Dockerfile\.ghcr/);
  assert.match(readPins({ ...files(), rehearsal: "env: {}\n" }).problems.join(), /season-cutover-rehearsal/);
});

test("kun nyere sikkerhedsudgivelser på samme hovedversion tæller, nyeste først", () => {
  assert.deepEqual(findNewerSecurityReleases(INDEX, "24.1.0").map((r) => r.version), ["24.9.0", "24.2.0"]);
  // 24.10.0 er nyere, men ikke en sikkerhedsudgivelse; 24.9.0 sammenlignes som tal, ikke som tekst.
  assert.deepEqual(findNewerSecurityReleases(INDEX, "24.9.0"), []);
  assert.deepEqual(findNewerSecurityReleases(INDEX, "24.10.0"), []);
});

test("en nyere sikkerhedsudgivelse gør tjekket rødt og giver en opgavetekst", async () => {
  const result = await checkNodeRelease({ files: files(), fetchImpl: answers(INDEX) });
  assert.equal(result.status, "outdated");
  assert.equal(result.exitCode, 1);
  const issue = renderIssue(result, "https://example.test/run");
  assert.match(issue.title, /24\.1\.0.*24\.9\.0/);
  assert.match(issue.body, /24\.2\.0/);
  assert.match(issue.body, /2027-01-10/);
  for (const file of Object.values(PIN_FILES)) assert.ok(issue.body.includes(file), file);
});

test("den nyeste sikkerhedsudgivelse er grøn", async () => {
  const pinned = files({ engines: "24.9.0", docker: "24.9.0", rehearsal: "24.9.0" });
  const result = await checkNodeRelease({ files: pinned, fetchImpl: answers(INDEX) });
  assert.deepEqual([result.status, result.exitCode], ["current", 0]);
});

test("en netværksfejl gør ikke tjekket rødt, men siger, at intet er målt", async () => {
  const down = [
    async () => { throw new TypeError("fetch failed"); },
    async () => { throw new DOMException("timeout", "TimeoutError"); },
    answers(null, { ok: false, status: 503 }),
    answers(null, { ok: false, status: 429 }),
    async () => ({ ok: true, status: 200, json: async () => { throw new TypeError("terminated"); } }),
  ];
  for (const fetchImpl of down) {
    const result = await checkNodeRelease({ files: files(), fetchImpl });
    assert.deepEqual([result.status, result.exitCode], ["unmeasured", 0]);
    assert.ok(result.message);
  }
});

test("et svar, der ikke er listen, er rødt: ellers ville tjekket være grønt uden at måle (#4463)", async () => {
  const broken = [
    answers(null, { ok: false, status: 404 }),
    answers({ hello: "world" }),
    answers([]),
    answers([{ version: "v24.9.0", date: "2027-01-10" }]),
    answers(INDEX.filter((r) => !r.version.startsWith("v24."))),
    // En forældet eller afkortet liste kender ikke den låste version og kan derfor ikke svare.
    answers([{ version: "v24.0.0", date: "2026-05-01", security: false }]),
    async () => ({ ok: true, status: 200, json: async () => JSON.parse("<html>") }),
  ];
  for (const fetchImpl of broken) {
    const result = await checkNodeRelease({ files: files(), fetchImpl });
    assert.deepEqual([result.status, result.exitCode], ["broken", 1]);
  }
});

test("uenige låste steder er røde, også uden net", async () => {
  const result = await checkNodeRelease({
    files: files({ rehearsalDigest: DIGEST_B }),
    fetchImpl: async () => { throw new Error("må ikke kaldes"); },
  });
  assert.deepEqual([result.status, result.exitCode], ["broken", 1]);
  assert.match(result.message, /digest/);
});
