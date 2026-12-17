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
