// #9447 · Kontakten titles_tabcounts_9447: menuens ord som sidetitel. Seedet off.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TITLES_TABCOUNTS_FLAG_KEY, menuEntryFor } from "./titlesTabCounts.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..");
const read = (...p: string[]) => readFileSync(join(repo, ...p), "utf8");

test("kontakten er registreret i backend, seedet off og står i FEATURE_REGISTRY", () => {
  assert.equal(TITLES_TABCOUNTS_FLAG_KEY, "titles_tabcounts_9447");
  const catalog = read("backend", "lib", "stageFlagCatalog.js");
  assert.equal(catalog.split(`"${TITLES_TABCOUNTS_FLAG_KEY}"`).length - 1, 2, "både i tavlen og i spillerens liste");
  const sql = read("database", "2026-12-22-9447-titles-tabcounts-flag.sql");
  assert.match(sql, /'titles_tabcounts_9447',\s*'"off"'::jsonb/);
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(read("docs", "FEATURE_REGISTRY.yml"), /flag: titles_tabcounts_9447/);
});

test("hver menurute har et menuord på dansk og engelsk", () => {
  const routes = [
    "/notifications", "/forum", "/training",
    "/academy", "/sponsors", "/klub", "/planning", "/planning/workbench", "/riders", "/auctions",
    "/transfers", "/watchlist", "/scouting", "/resultater", "/standings", "/seasons", "/profile",
    "/pro", "/help", "/rules", "/patch-notes", "/roadmap",
  ];
  for (const lang of ["en", "da"]) {
    const items = JSON.parse(read("frontend", "public", "locales", lang, "common.json")).nav.item;
    for (const route of routes) {
      const entry = menuEntryFor(route);
      assert.ok(entry, route);
      assert.ok(items[entry.key], `${lang}: ${entry.key}`);
    }
    assert.ok(items.transferList);
  }
});

test("transferlisten har sit eget menuord, og gamle titler med oplysning gemmes", () => {
  assert.equal(menuEntryFor("/transfers", "?tab=market")?.key, "transferList");
  assert.equal(menuEntryFor("/transfers", "?tab=sent")?.key, "transfers");
  assert.equal(menuEntryFor("/seasons/abc")?.key, "seasons");
  assert.equal(menuEntryFor("/seasons")?.keepTitle, true);
  assert.equal(menuEntryFor("/riders/")?.keepTitle, false);
});

test("sider for én rytter, ét hold eller ét løb og de udeladte sider beholder deres navn", () => {
  for (const route of [
    "/riders/abc", "/teams/abc", "/managers/abc", "/races/abc", "/forum/abc", "/compare",
    "/dashboard", "/team", "/squads/u23", "/squads/junior", "/board", "/finance", "/race-centre",
  ]) {
    assert.equal(menuEntryFor(route), null, route);
  }
});

test("Hjælp bruger menuens navne, ikke de gamle sidetitler", () => {
  const old: Record<string, RegExp> = {
    // "talentspejder" med lille er personalerollen, "Talentspejderen" en bestyrelsestype.
    da: /Talentspejder(?!en)|[Rr]ytterdatabase|Min Profil|Profil, (?:Discord|Beta)/,
    en: /rider database|My Profile|Profile, (?:Discord|Beta)/i,
    es: /base de datos de ciclistas|Mi perfil|Perfil, (?:Integración|Grupo)/i,
    fr: /base des coureurs|Mon profil|Profil, (?:Intégration|Groupe)/i,
    nl: /rennersdatabase|Mijn profiel|Profiel, (?:Discord|Beta)/i,
  };
  for (const [lang, pattern] of Object.entries(old)) {
    assert.equal(read("frontend", "public", "locales", lang, "help.json").match(pattern)?.[0] ?? null, null, lang);
  }
});

test("faste tekster på faner og nøgletal begynder med stort på alle fem sprog", () => {
  const pagesDir = join(here, "..", "pages");
  const lower: string[] = [];
  for (const file of readdirSync(pagesDir).filter((f) => /\.(jsx|tsx)$/.test(f))) {
    const source = readFileSync(join(pagesDir, file), "utf8");
    const namespaces: Record<string, string> = {};
    for (const m of source.matchAll(/const \{\s*t(?::\s*(\w+))?[^}]*\}\s*=\s*useTranslation\(\s*\[?\s*"([\w-]+)"/g)) {
      namespaces[m[1] || "t"] = m[2];
    }
    for (const line of source.split("\n").filter((l) => /\blabel\s*:/.test(l))) {
      for (const m of line.matchAll(/\b(t\w*)\("([\w.-]+)"/g)) {
        const ns = namespaces[m[1]];
        if (!ns) continue;
        for (const lang of ["en", "da", "es", "fr", "nl"]) {
          const tree = JSON.parse(read("frontend", "public", "locales", lang, `${ns}.json`));
          const value = m[2].split(".").reduce((node, part) => node?.[part], tree);
          if (typeof value === "string" && /^\p{Ll}/u.test(value)) lower.push(`${lang} ${file} ${ns}:${m[2]}`);
        }
      }
    }
  }
  assert.deepEqual(lower, []);
});
