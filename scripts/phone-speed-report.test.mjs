import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { collectPhoneSpeed, renderPhoneSpeed } from "./phone-speed-report.mjs";

const URL_A = "https://example.test/";
const lhr = (lcp, extra = {}) => JSON.stringify({
  requestedUrl: URL_A,
  configSettings: { formFactor: "mobile" },
  audits: {
    "largest-contentful-paint": { numericValue: lcp }, "total-blocking-time": { numericValue: 100 },
    "cumulative-layout-shift": { numericValue: 0.01 }, "total-byte-weight": { numericValue: 204800 },
  },
  ...extra,
});

test("the phone report is the median of the phone runs only", () => {
  const dir = mkdtempSync(join(tmpdir(), "phone-speed-"));
  [3000, 9000, 3200].forEach((lcp, i) => writeFileSync(join(dir, `lhr-${i}.json`), lhr(lcp)));
  writeFileSync(join(dir, "lhr-8.json"), lhr(1, { configSettings: { formFactor: "desktop" } }));
  writeFileSync(join(dir, "lhr-9.json"), "{ afbrudt");
  const now = collectPhoneSpeed(dir);
  assert.deepEqual(now, { [URL_A]: { lcp_ms: 3200, tbt_ms: 100, cls: 0.01, weight_bytes: 204800 } });
  assert.match(renderPhoneSpeed(now, { [URL_A]: { lcp_ms: 4000 } }), /\| 3,2 s \| 4,0 s \| 100 ms \| 0,010 \| 200 KB \|/);
  assert.match(renderPhoneSpeed(now), /\| 3,2 s \| ikke målt \|/);
});

test("no measurement is said plainly", () => {
  assert.deepEqual(collectPhoneSpeed("findes-ikke"), {});
  assert.match(renderPhoneSpeed({}), /kunne ikke gennemføres/);
});

test("the weekly job measures as a phone, apart from the SEO results", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  assert.equal(JSON.parse(read("../lighthouserc.phone.json")).ci.collect.settings.preset, undefined);
  const workflow = read("../.github/workflows/perf-seo-review.yml");
  const phone = workflow.slice(workflow.indexOf("\n  phone:"), workflow.indexOf("\n  review:"));
  assert.match(phone, /lighthouserc\.phone\.json/);
  assert.doesNotMatch(workflow.slice(workflow.indexOf("\n  review:")), /lighthouserc\.phone\.json/);
});
