import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// #2908 — sæsonsiden (den side season_ended-notifikationen sender ~150 managere
// til) rendrede kun division 1-3 (SeasonEndPage.jsx: `[1, 2, 3].map(...)`) og
// grupperede slutstillingen på HOLDETS NUVÆRENDE division (s.team?.division) i
// stedet for standings-rækkens EGEN division (s.division). "Afslut sæson"
// flytter teams.division med det samme, så et oprykket/nedrykket hold ville
// vise sig under sin NYE division i en slutstilling der hører til den GAMLE
// sæson. 57 af 153 ægte hold ligger i division 4 og kunne slet ikke finde sig
// selv på siden.
//
// DOM-prøverne i seasonEndStandings9978.vitest.tsx dækker tabelvisningen.

const __dirname = dirname(fileURLToPath(import.meta.url));
const raw = readFileSync(join(__dirname, "SeasonEndPage.jsx"), "utf8");
const code = raw
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|[^:])\/\/.*$/gm, "$1");

test("#2908 slutstillingen rendrer ikke længere et hardcodet [1, 2, 3] divisions-loop", () => {
  assert.doesNotMatch(
    code,
    /\[\s*1\s*,\s*2\s*,\s*3\s*\]\s*\.map/,
    "division 4 (57 af 153 ægte hold) forsvandt fordi loopet var hardcodet til de tre første divisioner",
  );
});

test("#2908 grupperingen bruger IKKE længere holdets nuværende division (s.team?.division)", () => {
  assert.doesNotMatch(
    code,
    /s\.team\?\.division/,
    "s.team?.division er holdets NUVÆRENDE division — 'Afslut sæson' har allerede flyttet den, så gruppering herpå viser holdet under sin nye division i en slutstilling der hører til den gamle sæson",
  );
});

test("#2908 season_standings-queryen henter ikke længere team.division (ubrugt efter grupperings-fixet)", () => {
  assert.doesNotMatch(
    code,
    /team:team_id\([^)]*\bdivision\b/,
    "team.division bruges ikke længere til gruppering — en overlevende select ville være en ubrugt kolonne, der inviterer til at bruggen sniger sig tilbage",
  );
});
