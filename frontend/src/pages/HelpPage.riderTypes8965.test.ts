// #8965: tabellen "De 8 ryttertyper" i Hjælp skal følge det træningskatalog, motoren
// bruger. Rækkerne bygges her af katalogets egne data og spillets egne navne, så en
// ændring i et pas, en types par eller et navn gør prøven rød, indtil Hjælp er rettet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  V3_RIDER_TYPE_HARD_PAIRS, V3_TRAINING_FOCUSES, v3FocusAbilityWeight,
} from "../../../backend/lib/trainingCatalogV3.js";
import { RIDER_TYPE_KEYS } from "../../../backend/lib/riderTypes.js";
import { TRAINING_SESSIONS_BY_LEVEL_V3 } from "../../../backend/lib/trainingDayTypes.js";
import { sessionI18nKey } from "../lib/trainingDayTypes.js";

const here = dirname(fileURLToPath(import.meta.url));
const PAIRS = V3_RIDER_TYPE_HARD_PAIRS as Record<string, readonly string[]>;
const FOCUSES = V3_TRAINING_FOCUSES as Record<string, readonly string[]>;

const readNamespace = (lang: string, ns: string) =>
  JSON.parse(readFileSync(join(here, "..", "..", "public", "locales", lang, `${ns}.json`), "utf8"));

// Evnerne i den rækkefølge, passet vægter dem (stabil ved lige vægt).
const abilitiesByWeight = (session: string): string[] =>
  [...FOCUSES[session]].sort((a, b) => v3FocusAbilityWeight(session, b) - v3FocusAbilityWeight(session, a));

for (const lang of ["en", "da"]) {
  test(`${lang}: hver ryttertype viser sine to hårde pas og de evner, de træner`, () => {
    const training = readNamespace(lang, "training");
    const abilityNames = readNamespace(lang, "rider").racePreview.derived;
    const typeNames = readNamespace(lang, "riderTypes").types;
    const rows: string[][] = readNamespace(lang, "help").sections.riders.typeOverview.rows.slice(1);

    const sessionName = (session: string): string => {
      const name = sessionI18nKey("dayPanel.session", session, true)
        .split(".")
        .reduce((node: Record<string, unknown>, key: string) => node?.[key] as Record<string, unknown>, training);
      assert.equal(typeof name, "string", `${lang}: navnet på ${session} mangler`);
      return name as unknown as string;
    };
    const describe = (session: string): string =>
      `${sessionName(session)}: ${abilitiesByWeight(session).map((a) => abilityNames[a]).join(", ")}.`;

    assert.deepEqual(
      rows.map((row) => [row[0], row[2]]),
      RIDER_TYPE_KEYS.map((type: string) => [typeNames[type], PAIRS[type].map(describe).join(" ")]),
    );
  });
}

test("teksten over tabellen passer: to pas pr. type, og alle er hårde træningspas", () => {
  for (const type of RIDER_TYPE_KEYS) {
    assert.equal(PAIRS[type].length, 2, type);
    for (const session of PAIRS[type]) {
      assert.ok(TRAINING_SESSIONS_BY_LEVEL_V3.hard.includes(session), `${type}: ${session}`);
    }
  }
});
