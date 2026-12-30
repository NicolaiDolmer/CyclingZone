#!/usr/bin/env node
// Ugentlig telefonmåling af de offentlige sider (#9021), kaldt fra
// .github/workflows/perf-seo-review.yml. Lighthouse måler som mobil (standard,
// når lighthouserc.phone.json ikke vælger desktop). Medianen pr. side holdes op
// mod sidste uges måling. Tallene er til læsning og stopper intet.
//
// Brug: node scripts/phone-speed-report.mjs <lhciDir> <forrige.json|-> <ud.json> <ud.md>
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { median } from "./perf-budget.mjs";

const AUDITS = {
  lcp_ms: "largest-contentful-paint",
  tbt_ms: "total-blocking-time",
  cls: "cumulative-layout-shift",
  weight_bytes: "total-byte-weight",
};

export function collectPhoneSpeed(dir) {
  const runs = {};
  for (const file of existsSync(dir) ? readdirSync(dir) : []) {
    if (!/^lhr-.*\.json$/.test(file)) continue;
    let lhr;
    try {
      lhr = JSON.parse(readFileSync(join(dir, file), "utf8"));
    } catch {
      continue; // en afbrudt fil må ikke koste de andre målinger
    }
    // En desktop-måling eller en side der ikke svarede, må ikke tælle som telefon.
    if (lhr.configSettings?.formFactor !== "mobile" || lhr.runtimeError) continue;
    (runs[lhr.requestedUrl] ??= []).push(lhr.audits);
  }
  return Object.fromEntries(
    Object.entries(runs).map(([url, audits]) => [
      url,
      Object.fromEntries(Object.entries(AUDITS).map(([key, id]) => [key, median(audits.map((a) => a?.[id]?.numericValue))])),
    ])
  );
}

const da = (value, digits) => value.toLocaleString("da-DK", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const seconds = (ms) => (Number.isFinite(ms) ? `${da(ms / 1000, 1)} s` : "ikke målt");

export function renderPhoneSpeed(now, before = {}) {
  const urls = Object.keys(now);
  if (!urls.length) return "## Fart på telefon\n\nMålingen kunne ikke gennemføres i denne uge.\n";
  const rows = urls.map((url) => {
    const m = now[url];
    return `| ${url} | ${seconds(m.lcp_ms)} | ${seconds(before[url]?.lcp_ms)} | ${Number.isFinite(m.tbt_ms) ? `${da(m.tbt_ms, 0)} ms` : "ikke målt"} | ` +
      `${Number.isFinite(m.cls) ? da(m.cls, 3) : "ikke målt"} | ${Number.isFinite(m.weight_bytes) ? `${da(m.weight_bytes / 1024, 0)} KB` : "ikke målt"} |`;
  });
  return [
    "## Fart på telefon", "",
    "Lighthouse' mobilprofil mod den rigtige side, median af tre målinger. Mål for LCP: 2,5 s.", "",
    "| Side | LCP | LCP sidst | Låst tid (TBT) | CLS | Vægt |", "|---|---:|---:|---:|---:|---:|",
    ...rows, "",
  ].join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, previous, jsonOut, mdOut] = process.argv.slice(2);
  const now = collectPhoneSpeed(dir);
  const before = existsSync(previous) ? JSON.parse(readFileSync(previous, "utf8")) : {};
  const report = renderPhoneSpeed(now, before);
  // Ingen tal, ingen fil: ellers ville næste uge sammenligne med en tom måling.
  if (Object.keys(now).length) writeFileSync(jsonOut, JSON.stringify(now, null, 2) + "\n");
  writeFileSync(mdOut, report);
  console.log(report);
}
