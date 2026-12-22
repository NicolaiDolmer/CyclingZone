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

const LANGS = ["en", "da", "es", "fr", "nl"];

for (const lang of LANGS) {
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

// De andre afsnit i Hjælp om de samme sessioner. Uden dem kunne tabellen være rigtig,
// mens teksten lige ved siden af stadig beskrev den gamle træning.
const HARD: readonly string[] = TRAINING_SESSIONS_BY_LEVEL_V3.hard;

for (const lang of LANGS) {
  const help = readNamespace(lang, "help");
  const panel = readNamespace(lang, "training").dayPanel;
  const names: Record<string, string> = readNamespace(lang, "rider").racePreview.derived;
  const sessionName = (s: string): string => panel[`sessionV3_${s}`] ?? panel[`session_${s}`];
  const has = (text: string, part: string) => text.toLowerCase().includes(part.toLowerCase());

  test(`${lang}: listen over sessioner nævner alle hårde sessioner`, () => {
    const step: string = help.sections.dailytraining.programs.steps[2];
    for (const s of HARD) assert.ok(has(step, sessionName(s)), s);
  });

  test(`${lang}: "Hvad hver session træner" giver hver hård session dens egne evner`, () => {
    for (const block of ["focusAbilities", "focusAbilitiesXp"]) {
      const sentences: string[] = help.sections.dailytraining[block].text.split(". ");
      for (const s of HARD) {
        // Første sætning, der begynder med navnet (evt. efter en artikel).
        const name = sessionName(s).toLowerCase();
        const sentence = sentences.find((x) => {
          const at = x.toLowerCase().indexOf(name);
          return at >= 0 && at <= 4;
        });
        assert.ok(sentence, `${block}: ${s} mangler`);
        const rest = sentence.toLowerCase().replace(name, "");
        for (const a of FOCUSES[s]) assert.ok(has(rest, names[a]), `${block}: ${s} mangler ${a}`);
        if (s.startsWith("vo2max")) continue; // de sætninger nævner også evnen, der IKKE trænes
        for (const a of Object.keys(names)) {
          if (!FOCUSES[s].includes(a)) assert.ok(!has(rest, names[a]), `${block}: ${s} nævner ${a}`);
        }
      }
    }
  });

  test(`${lang}: svaret om Fladt og Brosten nævner præcis de hårde sessioner, der træner dem`, () => {
    const answer: string = help.faq.flatCobblesHardTrainingFaq.a;
    for (const s of HARD) {
      const trains = FOCUSES[s].includes("flat") || FOCUSES[s].includes("cobblestone");
      const list = `${sessionName(s)} (${abilitiesByWeight(s).map((a) => names[a]).join(", ")})`;
      assert.equal(answer.includes(list), trains, s);
    }
  });

  test(`${lang}: Hjælp bruger ikke sessionernes gamle navne`, () => {
    const all = JSON.stringify(help);
    for (const s of ["vo2max_climb", "vo2max_punch"]) assert.ok(!has(all, panel[`session_${s}`]), panel[`session_${s}`]);
  });
}
