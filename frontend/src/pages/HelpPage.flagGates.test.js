// #4948 · Hjaelp-sidens flag-gatede dele foelger ÉT svar (GET /api/feature-flags).
// Tester den rene gate-logik direkte, krydstjekker flag-navnene mod backendens
// allowlist, og vogter mod at de gamle hardkodede gates kommer tilbage.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  HELP_BLOCK_FLAGS,
  HELP_SECTION_FLAGS,
  helpGateFlagKeys,
  isHelpBlockFlagVisible,
  isHelpBlockVisible,
  isHelpFaqVisible,
  isHelpSectionVisible,
} from "./helpFlagGates.js";
import { PLAYER_DERIVED_FLAG_KEYS, PLAYER_VISIBLE_FLAG_KEYS } from "../../../backend/lib/stageFlagCatalog.js";
import { betaAccessMockRoute } from "../preview/betaAccessMock.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(__dirname, "HelpPage.jsx"), "utf8");

const ALL_OFF = {
  race_engine_v4: false,
  board_mandate_model_enabled: false,
  training_tick_per_race_day: false,
  training_score_visible: false,
  youth_squad_pages: false,
  youth_join: false,
};

// #5274: enkeltstaaende BLOK-niveau-flag staar direkte i SECTION_DEFS
// (`flag: "<key>"`), ikke i en af tabellerne i helpFlagGates.js. Samme
// kilde-regex-moenster som testen nederst i filen.
function sectionDefsBlockFlags() {
  const match = source.match(/const SECTION_DEFS = \[([\s\S]*?)\n\];/);
  assert.ok(match, "HelpPage.jsx mangler 'const SECTION_DEFS = [...]'");
  return [...match[1].matchAll(/id: "(\w+)",\s*kind: "\w+",\s*flag: "([^"]+)"/g)].map((m) => ({
    id: m[1],
    flag: m[2],
  }));
}

test("raceDay vises naar race_engine_v4 er on, skjult ellers", () => {
  assert.equal(isHelpSectionVisible("raceDay", { ...ALL_OFF, race_engine_v4: true }), true);
  assert.equal(isHelpSectionVisible("raceDay", ALL_OFF), false);
  // Manglende noegle, fejlsvar ({}) og mens svaret hentes (null) er skjult.
  assert.equal(isHelpSectionVisible("raceDay", {}), false);
  assert.equal(isHelpSectionVisible("raceDay", null), false);
  // Kun et strengt true taeller: et raat stadie der sniger sig igennem er ikke "on".
  assert.equal(isHelpSectionVisible("raceDay", { race_engine_v4: "on" }), false);
  assert.equal(isHelpSectionVisible("raceDay", { race_engine_v4: "beta" }), false);
});

test("mandate foelger board_mandate_model_enabled (samme mekanisme som raceDay)", () => {
  assert.equal(isHelpSectionVisible("mandate", { ...ALL_OFF, board_mandate_model_enabled: true }), true);
  assert.equal(isHelpSectionVisible("mandate", ALL_OFF), false);
  assert.equal(isHelpSectionVisible("mandate", null), false);
  // Flagene er uafhaengige: v4 on taender ikke mandatet.
  assert.equal(isHelpSectionVisible("mandate", { ...ALL_OFF, race_engine_v4: true }), false);
});

test("youthSquads foelger youth_squad_pages (samme mekanisme som raceDay/mandate)", () => {
  assert.equal(isHelpSectionVisible("youthSquads", { ...ALL_OFF, youth_squad_pages: true }), true);
  assert.equal(isHelpSectionVisible("youthSquads", ALL_OFF), false);
  assert.equal(isHelpSectionVisible("youthSquads", null), false);
  // Flagene er uafhaengige: v4 on taender ikke youthSquads.
  assert.equal(isHelpSectionVisible("youthSquads", { ...ALL_OFF, race_engine_v4: true }), false);
});

test("sektioner uden gate er altid synlige, ogsaa mens svaret hentes", () => {
  for (const key of ["start", "board", "dailytraining", "raceSelection"]) {
    assert.equal(isHelpSectionVisible(key, null), true, key);
    assert.equal(isHelpSectionVisible(key, {}), true, key);
  }
  // Prototype-navne er ikke gates.
  assert.equal(isHelpSectionVisible("constructor", null), true);
  assert.equal(isHelpSectionVisible("toString", {}), true);
});

test("traenings-blokkene: runDayNow og trainToday staar aldrig side om side", () => {
  const on = { ...ALL_OFF, training_tick_per_race_day: true };
  assert.equal(isHelpBlockVisible("dailytraining", "runDayNow", on), true);
  assert.equal(isHelpBlockVisible("dailytraining", "trainToday", on), false);

  assert.equal(isHelpBlockVisible("dailytraining", "runDayNow", ALL_OFF), false);
  assert.equal(isHelpBlockVisible("dailytraining", "trainToday", ALL_OFF), true);

  // Fejlsvar = off (fail-safe): den nuvaerende model beskrives.
  assert.equal(isHelpBlockVisible("dailytraining", "runDayNow", {}), false);
  assert.equal(isHelpBlockVisible("dailytraining", "trainToday", {}), true);

  // Mens svaret hentes vises ingen af dem, saa siden aldrig viser den forkerte
  // model og derefter skifter.
  assert.equal(isHelpBlockVisible("dailytraining", "runDayNow", null), false);
  assert.equal(isHelpBlockVisible("dailytraining", "trainToday", null), false);
});

test("blokke uden gate er altid synlige", () => {
  assert.equal(isHelpBlockVisible("dailytraining", "someOtherBlock", null), true);
  assert.equal(isHelpBlockVisible("start", "intro", null), true);
  assert.equal(isHelpBlockVisible("dailytraining", "constructor", {}), true);
});

// #5274: den generiske enkelt-flag-mekanisme (ingen off-tvilling, SECTION_DEFS'
// egen `flag`-egenskab), testet direkte paa den rene funktion.
test("isHelpBlockFlagVisible: vist naar flaget er true, skjult ellers — og altid vist uden flag", () => {
  assert.equal(isHelpBlockFlagVisible("training_score_visible", { ...ALL_OFF, training_score_visible: true }), true);
  assert.equal(isHelpBlockFlagVisible("training_score_visible", ALL_OFF), false);
  // Manglende noegle, fejlsvar ({}) og mens svaret hentes (null) er skjult.
  assert.equal(isHelpBlockFlagVisible("training_score_visible", {}), false);
  assert.equal(isHelpBlockFlagVisible("training_score_visible", null), false);
  // Et raat stadie der sniger sig igennem er ikke "on".
  assert.equal(isHelpBlockFlagVisible("training_score_visible", { training_score_visible: "on" }), false);
  assert.equal(isHelpBlockFlagVisible("training_score_visible", { training_score_visible: "beta" }), false);
  // Ingen flag-egenskab (undefined) = altid synlig, ligesom HELP_BLOCK_FLAGS.
  assert.equal(isHelpBlockFlagVisible(undefined, null), true);
  assert.equal(isHelpBlockFlagVisible(undefined, ALL_OFF), true);
});

test("dailytraining.trainingScore er registreret i SECTION_DEFS med flag: training_score_visible", () => {
  const blockFlags = sectionDefsBlockFlags();
  const entry = blockFlags.find((b) => b.id === "trainingScore");
  assert.ok(entry, "trainingScore mangler en `flag`-egenskab i SECTION_DEFS — #5274 er ikke koblet paa");
  assert.equal(entry.flag, "training_score_visible");
});

test("#7536: dailytraining.raceDateTrainingDay vises kun bag condition_v2_race_date_training_day", () => {
  const entry = sectionDefsBlockFlags().find((b) => b.id === "raceDateTrainingDay");
  assert.ok(entry, "raceDateTrainingDay mangler en `flag`-egenskab i SECTION_DEFS");
  assert.equal(entry.flag, "condition_v2_race_date_training_day");
});

test("#7801: fatigueNow vises kun bag fatigue_now_7801, og fatigueLimit har en tvilling der skifter paa samme flag", () => {
  const entry = sectionDefsBlockFlags().find((b) => b.id === "fatigueNow");
  assert.ok(entry, "fatigueNow mangler en `flag`-egenskab i SECTION_DEFS");
  assert.equal(entry.flag, "fatigue_now_7801");
  const on = { training_fatigue_rules: true, fatigue_now_7801: true };
  const off = { training_fatigue_rules: true, fatigue_now_7801: false };
  assert.equal(isHelpBlockVisible("dailytraining", "fatigueLimitNow", on), true);
  assert.equal(isHelpBlockVisible("dailytraining", "fatigueLimit", on), false);
  assert.equal(isHelpBlockVisible("dailytraining", "fatigueLimitNow", off), false);
  assert.equal(isHelpBlockVisible("dailytraining", "fatigueLimit", off), true);
  const twin = sectionDefsBlockFlags().find((b) => b.id === "fatigueLimitNow");
  assert.equal(twin?.flag, "training_fatigue_rules", "tvillingen kraever ogsaa spillerens traethedsgraense");
});

test("#7947: gruppeteksten foelger traeningssiden: trainingGroups uden training_w1_v2, trainingGroupsV2 med", () => {
  const on = { training_groups: true, training_w1_v2: true };
  const off = { training_groups: true, training_w1_v2: false };
  assert.equal(isHelpBlockVisible("dailytraining", "trainingGroupsV2", on), true);
  assert.equal(isHelpBlockVisible("dailytraining", "trainingGroups", on), false);
  assert.equal(isHelpBlockVisible("dailytraining", "trainingGroupsV2", off), false);
  assert.equal(isHelpBlockVisible("dailytraining", "trainingGroups", off), true);
  assert.equal(isHelpBlockVisible("dailytraining", "trainingGroups", null), false, "skjult mens svaret hentes");
  const twin = sectionDefsBlockFlags().find((b) => b.id === "trainingGroupsV2");
  assert.equal(twin?.flag, "training_groups", "tvillingen kraever ogsaa grupperne");
});

test("hvert flag Hjaelp-siden gater paa staar i backendens allowlist", () => {
  const extraKeys = sectionDefsBlockFlags().map((b) => b.flag);
  // #9435: afledte flag (fx training_midnight_settlement) svarer endpointet ogsaa paa.
  const known = [...PLAYER_VISIBLE_FLAG_KEYS, ...PLAYER_DERIVED_FLAG_KEYS];
  const missing = helpGateFlagKeys(extraKeys).filter((key) => !known.includes(key));
  assert.deepEqual(
    missing,
    [],
    "GET /api/feature-flags svarer kun paa PLAYER_VISIBLE_FLAG_KEYS (backend/lib/stageFlagCatalog.js); " +
      `et flag udenfor listen ville holde delen skjult for evigt: ${missing.join(", ")}`,
  );
});

test("preview-mocken svarer med praecis backendens allowlist (ingen drift i kopien)", async () => {
  const res = betaAccessMockRoute("https://preview.example/api/feature-flags", "GET");
  assert.ok(res, "preview-mocken svarer ikke paa GET /api/feature-flags");
  const body = await res.json();
  assert.deepEqual(Object.keys(body.flags).sort(), [...PLAYER_VISIBLE_FLAG_KEYS, ...PLAYER_DERIVED_FLAG_KEYS].sort());
  assert.equal(body.flags.auto_accept_enabled, false, "auto-accept stays off in the default preview");
  for (const value of Object.values(body.flags)) assert.equal(typeof value, "boolean");
  // Admin-ruten maa ikke fanges af spiller-ruten.
  const admin = await betaAccessMockRoute("https://preview.example/api/admin/feature-flags", "GET").json();
  assert.ok(Array.isArray(admin.flags), "admin-tavlens svar blev overskygget af spiller-svaret");
});

test("hver gated sektion og blok findes i SECTION_DEFS i HelpPage.jsx", () => {
  const match = source.match(/const SECTION_DEFS = \[([\s\S]*?)\n\];/);
  assert.ok(match, "HelpPage.jsx mangler 'const SECTION_DEFS = [...]'");
  const defs = new Map(
    [...match[1].matchAll(/key: "(\w+)",[\s\S]*?blocks: \[([\s\S]*?)\]/g)].map((m) => [
      m[1],
      [...m[2].matchAll(/id: "(\w+)"/g)].map((b) => b[1]),
    ]),
  );
  for (const key of Object.keys(HELP_SECTION_FLAGS)) {
    assert.ok(defs.has(key), `HELP_SECTION_FLAGS.${key} peger paa en sektion der ikke findes`);
  }
  for (const [key, blocks] of Object.entries(HELP_BLOCK_FLAGS)) {
    assert.ok(defs.has(key), `HELP_BLOCK_FLAGS.${key} peger paa en sektion der ikke findes`);
    for (const id of Object.keys(blocks)) {
      assert.ok(defs.get(key).includes(id), `HELP_BLOCK_FLAGS.${key}.${id} peger paa en blok der ikke findes`);
    }
  }
  // #5274: samme kontrakt for de enkeltstaaende `flag`-blokke — regexet ovenfor
  // fanger kun id'et, saa dette er blot en dobbelt-sikring mod at
  // sectionDefsBlockFlags()' egen regex er ude af trit.
  for (const { id } of sectionDefsBlockFlags()) {
    const allBlockIds = [...defs.values()].flat();
    assert.ok(allBlockIds.includes(id), `SECTION_DEFS' \`flag\`-egenskab peger paa en blok der ikke findes: ${id}`);
  }
});

test("HelpPage bruger ÉN mekanisme: ingen hardkodede gates eller saerkald tilbage", () => {
  assert.doesNotMatch(source, /raceDayEnabled\s*=/, "hardkodet raceDay-gate er tilbage");
  assert.doesNotMatch(source, /TRAINING_TICK_PER_RACE_DAY_HELP_ENABLED/, "hardkodet traenings-gate er tilbage");
  assert.doesNotMatch(source, /fetchBoardRoom/, "mandat-sektionens saerkald til /board/room er tilbage");
  assert.match(source, /fetchPlayerFeatureFlags\(\)/, "HelpPage henter ikke flag-svaret");
  assert.match(source, /isHelpSectionVisible\(/, "sektionerne filtreres ikke gennem helpFlagGates");
  assert.match(source, /isHelpBlockVisible\(/, "blokkene filtreres ikke gennem helpFlagGates");
  assert.match(source, /isHelpBlockFlagVisible\(/, "#5274: blok-flaget filtreres ikke gennem helpFlagGates");
});

// #6746/#6641: indsatstrin-afsnittet (fem trin) og "alt ud"-holdspillet er altid
// synlige; kontakten race_day_intention_enabled er fjernet (krav 5), og tre-trins-
// teksten er taget af siden.
test("#6641: fem indsatstrin og alt ud-holdspil er altid synlige, tre-trins-teksten er vaek", () => {
  for (const flags of [null, {}, { race_day_intention_enabled: false }]) {
    assert.equal(isHelpBlockVisible("raceSelection", "effortSteps", flags), true);
    assert.equal(isHelpBlockVisible("raceDay", "teamwork", flags), true);
    assert.equal(isHelpBlockVisible("raceDay", "teamworkAllOut", flags), true);
  }
  assert.doesNotMatch(source, /id: "effortStepsThree"/, "tre-trins-teksten er tilbage paa siden");
  assert.ok(!helpGateFlagKeys().map(String).includes("race_day_intention_enabled"));
});

// #8419: Hjaelp beskriver den planlaegningsside, spilleren faar, og aldrig begge paa samme tid.
test("#8419: Hjaelp foelger kontakten til den nye planlaegningsside", () => {
  const on = { ...ALL_OFF, planning_workbench: true, planning_v2_default_8419: true };
  assert.equal(isHelpBlockVisible("raceSelection", "seasonOverview", ALL_OFF), true);
  assert.equal(isHelpBlockVisible("raceSelection", "seasonOverview", on), false);
  assert.equal(isHelpBlockVisible("raceSelection", "scouting", ALL_OFF), true);
  assert.equal(isHelpBlockVisible("raceSelection", "scoutingNewPlanning", ALL_OFF), false);
  assert.equal(isHelpBlockVisible("raceSelection", "scouting", on), false);
  assert.equal(isHelpBlockVisible("raceSelection", "scoutingNewPlanning", on), true);
  assert.equal(sectionDefsBlockFlags().find((b) => b.id === "planningPage")?.flag, "planning_workbench");
  for (const id of ["seasonPlanner", "peakPayback", "raceSignupFaq", "overlappingRaces"]) {
    assert.equal(isHelpFaqVisible(id, ALL_OFF), true, id);
    assert.equal(isHelpFaqVisible(`${id}NewPlanning`, ALL_OFF), false, id);
    assert.equal(isHelpFaqVisible(id, on), false, id);
    assert.equal(isHelpFaqVisible(`${id}NewPlanning`, on), true, id);
  }
});

test("#8419: ingen hjaelpetekst, der vises paa den nye side, henviser til den gamle fane", () => {
  const on = { ...ALL_OFF, planning_workbench: true, planning_v2_default_8419: true };
  for (const [lng, tab] of [["en", "Team selection"], ["da", "Holdudtagelse"], ["fr", "Sélection de l'équipe"], ["es", "Selección del equipo"], ["nl", "Teamselectie"]]) {
    const help = JSON.parse(readFileSync(join(__dirname, "..", "..", "public", "locales", lng, "help.json"), "utf8"));
    const wrong = Object.keys(help.faq).filter((id) => isHelpFaqVisible(id, on) && help.faq[id].a?.includes(tab));
    assert.deepEqual(wrong, [], lng);
  }
});
