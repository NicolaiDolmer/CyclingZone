import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ridersPageSource = readFileSync(join(__dirname, "RidersPage.jsx"), "utf8");
const abilityValueSource = readFileSync(join(__dirname, "../components/ui/AbilityValue.tsx"), "utf8");

// #1094 + TASTE-tabel (ejer 4/12): Ryttere viser evnerne med den fælles brik
// AbilityValue, som kun er det farvede tal, uden redundant minibjælke.
test("Ryttere bruger den fælles evnebrik i matrix-afstand", () => {
  assert.match(ridersPageSource, /import AbilityValue from "\.\.\/components\/ui\/AbilityValue(\.tsx)?"/);
  assert.doesNotMatch(ridersPageSource, /function StatBar\(/, "ingen lokal evnebrik på siden");
  assert.match(ridersPageSource, /tight: "matrix"/);
});

test("AbilityValue viser kun det farvede stat-tal uden procent-bjælke (#1094)", () => {
  assert.match(abilityValueSource, /style=\{statStyle\(n\)\}/);
  assert.doesNotMatch(
    abilityValueSource,
    /width:\s*`\$\{pct\}%`/,
    "den smalle procent-bjælke fremstår som en uønsket prik ved hvert stat-tal",
  );
});
