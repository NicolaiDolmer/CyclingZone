#!/usr/bin/env node
// Weekly report. Inspect the anonymous production response, not the SPA shell.
// Usage: node scripts/audit-perf-seo.mjs [Lighthouse directory or JSON report]
import { inspectSite, reportLab } from "./seo/public-audit.mjs";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const lhPath = process.argv[2];

const findings = [];
const add = (sev, area, msg) => findings.push({ sev, area, msg });

await inspectSite(add);

// --- 2. robots + sitemap ---
const robotsPath = join(root, "frontend", "public", "robots.txt");
const sitemapPath = join(root, "frontend", "public", "sitemap.xml");
if (existsSync(robotsPath)) {
  const robots = readFileSync(robotsPath, "utf8");
  add("green", "Crawl", "robots.txt findes");
  if (!/sitemap:/i.test(robots)) add("yellow", "Crawl", "robots.txt refererer ikke `Sitemap:` — tilføj for hurtigere indeksering");
} else add("red", "Crawl", "robots.txt mangler i frontend/public/");
if (existsSync(sitemapPath)) {
  const locs = (readFileSync(sitemapPath, "utf8").match(/<loc>/g) || []).length;
  add(locs > 0 ? "green" : "yellow", "Crawl", `Sitemap i repo: ${locs} <loc>-entries`);
} else add("red", "Crawl", "sitemap.xml mangler i frontend/public/");

// --- 3. bundle-trend (ingen gate, kun signal) ---
let bundleLine = "Build-output mangler (kør `npm run build`) — bundle-trend ikke målt.";
try {
  const assetsDir = join(root, "frontend", "dist", "assets");
  const sizes = readdirSync(assetsDir)
    .filter((f) => f.endsWith(".js"))
    .map((f) => ({ file: f, kb: gzipSync(readFileSync(join(assetsDir, f)), { level: 9 }).length / 1024 }))
    .sort((a, b) => b.kb - a.kb);
  const total = sizes.reduce((s, x) => s + x.kb, 0);
  const budget = JSON.parse(readFileSync(join(root, "frontend", "bundle-budget.json"), "utf8"));
  const pct = (total / budget.total_gzip_kb) * 100;
  const top = sizes.slice(0, 3).map((s) => `${s.file.split("-")[0]} ${s.kb.toFixed(0)}KB`).join(", ");
  bundleLine = `Hele frontend-buildets JS (gzip, alle ruter og sprog, ikke første sidevisning) **${total.toFixed(1)} KB** (${pct.toFixed(0)}% af budget). Tungeste: ${top}.`;
  // Gul først når vægten spiser ind i marginen over baseline-budgettet (ikke ved
  // selve baseline, hvor pct~100% er normalen).
  add(total > budget.total_gzip_kb ? "yellow" : "green", "Bundle", bundleLine);
} catch {
  add("info", "Bundle", bundleLine);
}

reportLab(lhPath, add, (process.env.SEO_LAB_URLS || "").split(/\s+/).filter(Boolean));

// --- render markdown ---
const icon = { red: "🔴", yellow: "🟡", green: "🟢", info: "ℹ️" };
const order = { red: 0, yellow: 1, info: 2, green: 3 };
findings.sort((a, b) => order[a.sev] - order[b.sev]);
const red = findings.filter((f) => f.sev === "red").length;
const yellow = findings.filter((f) => f.sev === "yellow").length;

const out = [];
out.push("# Perf & SEO audit\n");

out.push(`**Bundle:** ${bundleLine}\n`);
out.push(`**Findings:** ${red} 🔴, ${yellow} 🟡 (grønne = OK, vist nederst)\n`);
out.push("| | Område | Note |");
out.push("|---|---|---|");
// Escape BÅDE backslash og pipe i ét pass (rækkefølge-sikkert) så backslashes i
// fx Windows-stier ikke mangler-rendrer tabellen — \\→\\\\, |→\| (js/incomplete-sanitization #164).
for (const f of findings) out.push(`| ${icon[f.sev]} | ${f.area} | ${f.msg.replace(/[\\|]/g, "\\$&")} |`);
console.log(out.join("\n"));
