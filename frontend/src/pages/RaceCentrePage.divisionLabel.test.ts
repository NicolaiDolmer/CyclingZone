// #9447 (designgennemgang 17/12): Løbscenter viser divisionens navn uden lang
// tankestreg. league_divisions.label er gemt som "Division 2 — A" (#6514), og
// siden skal køre navnet gennem divisionLabel(), før det når kortet.
// Pinnes på kilden: repoet kører node --test uden jsdom.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(__dirname, "RaceCentrePage.jsx"), "utf8");

test("#9447: puljens navn går gennem divisionLabel() med den oversatte nøgle som fallback", () => {
  assert.match(source, /import \{ divisionLabel \} from "\.\.\/lib\/divisionLabel\.ts"/);
  assert.match(source, /divisionLabel\(division\.label\) \|\| t\("raceCentre\.divisionLabel"/);
  assert.doesNotMatch(source, /\(division\.label \|\|/);
});

// Ejer-valg 4A (17/12): ingen forkortelser i spillet. Reserve-teksten (når en
// pulje mangler navn) skriver "Division" ud i alle sprog.
test("#9447 (4A): reserve-teksten raceCentre.divisionLabel har ingen forkortelse", () => {
  const expected: Record<string, string> = {
    en: "Division {tier} pool {pool}",
    da: "Division {tier} pulje {pool}",
    es: "División {tier} grupo {pool}",
    fr: "Division {tier} groupe {pool}",
    nl: "Divisie {tier} poule {pool}",
  };
  for (const [lang, text] of Object.entries(expected)) {
    const races = JSON.parse(
      readFileSync(join(__dirname, "../../public/locales", lang, "races.json"), "utf8"),
    );
    assert.equal(races.raceCentre.divisionLabel, text, lang);
  }
});
