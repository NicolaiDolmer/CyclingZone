// #9245 · Stigningskortet i planlaegningen viste etapens terraen og afslutning under stigningens navn,
// saa en 12,9 km kat. 1-stigning laestes som "Kuperet". Ejer 7/12: terraen og afslutning staar i
// etape-linjen ved km og hoejdemeter; under stigningens navn kun stigningens egne tal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const here = (p: string) => new URL(p, import.meta.url);
const src = readFileSync(here("./RouteProfile.tsx"), "utf8");

const block = (start: string, end: string) => {
  const a = src.indexOf(start);
  const b = src.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, `${start} findes`);
  return src.slice(a, b);
};

test("#9245 stigningskortet viser kun stigningens egne tal", () => {
  const climbFacts = block("function ClimbFacts", "\n}\n");
  assert.doesNotMatch(climbFacts, /profile_type|finale_type|TerrainTypeGlyph|axes\.terrain|axes\.finish/);
  for (const key of ["climbs.length", "climbs.average", "climbs.toFinish"]) assert.match(climbFacts, new RegExp(key.replace(".", "\\.")));
  assert.doesNotMatch(src, /FinaleFacts/, "ingen gammel boks-komponent tilbage");
  // Begge grene (stor profil og kompakt kort) bruger samme stigningskort.
  assert.equal((src.match(/<ClimbFacts /g) ?? []).length, 2);
});

test("#9245 etape-linjen viser km, hoejdemeter, terraen med navn og afslutning", () => {
  const meta = block("function StageMeta", "\n}\n");
  assert.match(meta, /profile\.km/);
  assert.match(meta, /profile\.gain/);
  assert.match(meta, /<TerrainTypeGlyph [^>]*showLabel/);
  assert.match(meta, /finaleLabelKey\(profile\.finale_type/);
  assert.match(meta, /tabular-nums/);
});

test("#9245 telefon: etapens tal paa egen linje, pile og prikker bliver samlet", () => {
  assert.match(src, /<StageMeta profile=\{profile\} className="hidden @2xl:inline-flex" \/>/);
  assert.match(src, /<StageMeta profile=\{profile\} className="flex w-full @2xl:hidden" \/>/);
  assert.match(src, /data-testid="planning-stage-line"/);
  assert.match(src, /@2xl:flex-nowrap" data-testid="planning-stage-line"/);
});
