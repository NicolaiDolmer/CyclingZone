// Dommer #6110/#8995 for den valgte model E. Prøverne læser samme private
// inputformat som hidtil. Forventningerne kommer fra PROGRESSION_RULES og
// TRAINING_RULES. Fixturernes ryttere, datoer og gemte XP er syntetiske.
// Den offentlige suite springer prøverne over uden den private standardfil.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { VISIBLE_ABILITIES } from "./abilityDerivation.js";
import {
  developmentXpTick, validateDevelopmentXpParams, xpAgeShare, xpPriceForNextPoint,
} from "./developmentXp.ts";
import {
  DEVELOPMENT_XP_FLAG_KEY, DEVELOPMENT_XP_FROM_DATE_KEY, DEVELOPMENT_XP_PARAMS_KEY,
} from "./developmentXpFlag.ts";
import { developRidersForSeason } from "./riderProgressionEngine.js";
import { xpAgingConfig, developRiderSeasonV2 } from "./riderProgression.js";
import { ABILITY_WEAR_PATCH_KEY, AGING_PLATEAU_THROUGH_AGE } from "./riderWear6110.js";
import {
  kohorte, saesonDb, SAESON, SKIFTE_UR, START_S6_DANSK_DATO, xpAlderBrud,
} from "./dommer6110.r5aldersforloeb.mjs";
import { ENGINE_SCENARIOS, engineSeed, runEngine } from "./__fixtures__/developmentXpOffScenarios.js";

const explicitPath = process.env.CZ_XP_PARAMS_FIL;
const defaultPath = fileURLToPath(new URL("../../balance-internals/6110/xp-params.mjs", import.meta.url));
const file = explicitPath ? path.resolve(explicitPath) : defaultPath;
const present = existsSync(file);
if (explicitPath && !present) throw new Error("CZ_XP_PARAMS_FIL peger på en manglende dommerfil");

const input = !present ? null : file.endsWith(".json")
  ? JSON.parse(readFileSync(file, "utf8"))
  : (await import(pathToFileURL(file).href)).XP_PRIVATE;
const raw = input?.xp;
const params = present ? validateDevelopmentXpParams(raw) : null;
const options = { skip: present ? false : "private model E-parametre findes ikke her" };

function variationCriterion() {
  const criteriaFile = process.env.CZ_XP_DOMMER_FIL || path.resolve(
    path.dirname(realpathSync(file)), "../../private-handoffs/2026-12-02-codex-dommer-8995/model-e-dommerkriterier.json",
  );
  let criterion;
  try {
    criterion = JSON.parse(readFileSync(criteriaFile, "utf8")).variation;
  } catch {
    assert.fail("den private model E-dommerpakke skal indeholde læsbare variationskriterier");
  }
  const { target, tolerance } = criterion ?? {};
  assert.ok(Number.isFinite(target) && Number.isFinite(tolerance) && target > tolerance && tolerance >= 0,
    "den private dommerpakke skal afgrænse en positiv variation");
  return { target, tolerance };
}

function modelE() {
  assert.ok(params, "motoren skal acceptere den private XP-konfiguration");
  const aging = xpAgingConfig(params);
  assert.ok(aging?.percent, "model E skal bruge procentaldring");
  return { params, aging };
}

test("model E: den private fil vælger procentaldring uden afstand eller ældre datoloft", options, () => {
  modelE();
  assert.ok(raw.distance === undefined, "model E sænker ikke XP-målet med slid");
  assert.ok(raw.datePlus2 === undefined, "model E bruger ikke en særregel for køb pr. dato");
  assert.ok(raw.price?.floor === undefined, "den valgte priskurve har ingen prisbund");
});

test("model E: samme XP gennem karrieren med det eksisterende sene sikkerhedsnet", options, () => {
  const { params } = modelE();
  // Model E beholder indtjeningen fra E1 i PROGRESSION_RULES.
  const ageContract = input?.dommer?.alder;
  assert.ok(ageContract, "den private fil skal have ejerens alderskriterier");
  const failures = xpAlderBrud(
    (age) => xpAgeShare(age, params),
    (age) => xpAgeShare(age, params, { mental: true }),
    ageContract,
  );
  assert.ok(failures.length === 0, "XP skal følge det eksisterende aldersforløb for begge evnegrupper");
});

test("model E: dagens XP varierer uden sæsonhukommelse", options, () => {
  const { params } = modelE();
  const { target, tolerance } = variationCriterion();
  assert.ok(Math.abs((params.variation?.span ?? 0) - target) <= tolerance,
    "den daglige variation skal ramme det uændrede private dommerkriterium");
  assert.ok(params.variation?.memory === 0, "variationen må ikke arve hukommelse fra andre datoer");
});

test("model E: plateauet er uden fald, og en aktiv sæson bremser senere aldring", options, () => {
  const { aging } = modelE();
  const plateauAge = AGING_PLATEAU_THROUGH_AGE;
  const olderAge = aging.percent.physical.at(-1).at;
  const [fixture] = kohorte({ alder: olderAge, antal: 1, navn: "model-e-bremse" });
  const ageRider = (age, load) => developRiderSeasonV2(
    { ...fixture.rider, age }, fixture.abilities, SAESON.nummer, { cfg: aging, load },
  );

  assert.deepEqual(ageRider(plateauAge).changed, [], "plateauet må ikke tage evner");
  const rested = ageRider(olderAge);
  const loaded = ageRider(olderAge, { raceDays: aging.brakeLoadDays, hardDays: 0 });
  assert.ok(rested.aging.physicalRate > 0, "det ældre scenarie skal ligge på den fysiske nedgang");
  assert.ok(rested.aging.mentalRate <= rested.aging.physicalRate, "teknik og mentale evner falder højst lige så hurtigt");
  assert.ok(rested.aging.rawTotal > loaded.aging.rawTotal, "løbsdage skal bremse faldet");
});

test("model E: sæsonskiftets tab skrives som slid sammen med den ændrede evne", options, async () => {
  const { aging } = modelE();
  const elders = kohorte({
    alder: aging.percent.physical.at(-1).at, antal: 8, navn: "model-e-slid",
  });
  const plateau = kohorte({ alder: AGING_PLATEAU_THROUGH_AGE, antal: 1, navn: "model-e-plateau" });
  const riders = [...elders, ...plateau];
  const db = saesonDb({
    ryttere: riders,
    app: {
      [DEVELOPMENT_XP_FLAG_KEY]: "on",
      [DEVELOPMENT_XP_FROM_DATE_KEY]: START_S6_DANSK_DATO,
    },
    privat: { [DEVELOPMENT_XP_PARAMS_KEY]: raw },
  });
  await developRidersForSeason({
    supabase: db, seasonId: SAESON.id, seasonNumber: SAESON.nummer,
    notify: false, now: new Date(SKIFTE_UR), seasonLoadByRider: new Map(),
  });

  const writes = new Map(db.skrevet
    .filter(({ navn }) => navn === "apply_rider_development")
    .map(({ args }) => [args.p_rider_id, args]));
  let wearObserved = false;
  for (const rider of riders) {
    const write = writes.get(rider.id);
    assert.ok(write, "hver scenarierytter skal gennem det rigtige sæsonskifte");
    const wear = write.p_ability_patch[ABILITY_WEAR_PATCH_KEY] ?? {};
    for (const ability of VISIBLE_ABILITIES) {
      const lost = rider.abilities[ability] - write.p_log.abilities[ability];
      assert.ok(lost >= 0, "sæsonskiftet må ikke træne en evne");
      assert.ok((wear[ability] ?? 0) === lost, "den gemte slidaddering skal svare til tabet");
    }
    if (rider === plateau[0]) assert.ok(Object.keys(wear).length === 0, "plateau bliver ikke til slid");
    if (Object.keys(wear).length > 0) wearObserved = true;
  }
  assert.ok(wearObserved, "ældre-fixturen skal faktisk skrive slid");
});

test("model E: slid sænker ikke XP-udbyttet fra samme tick", options, () => {
  const { params } = modelE();
  const fresh = { ceiling: 75, age: 30, fatigue: 0 };
  const worn = { ...fresh, wear: 8 };
  const tick = (rider) => developmentXpTick({
    abilities: { climbing: 50 }, progress: { climbing: 0 }, rider, xpFor: () => 1,
  }, params);
  const withoutWear = tick(fresh);
  assert.ok(withoutWear.progress.climbing > 0 || withoutWear.gains.climbing > 0, "fixturen skal faktisk tjene XP");
  assert.deepEqual(tick(worn), withoutWear, "samme XP og køb med og uden slid");
});

const ability = "climbing";
const purchases = 4;
const xpBeforeFixtureDates = "2026-01-01";

for (const [label, profile] of [
  ["træningsdag", null], ["løbsdag med bjergetape", "mountain"], ["enkeltstart", "itt"],
]) {
  test(`model E: den gemte bjælke kan bruges på samme ${label}`, options, async () => {
    const { params } = modelE();
    const flags = ENGINE_SCENARIOS.cap.flags;
    const state = engineSeed({
      flags, raced: profile !== null, plan: "vo2max",
      overlay: {
        app: [[DEVELOPMENT_XP_FLAG_KEY, "on"], [DEVELOPMENT_XP_FROM_DATE_KEY, xpBeforeFixtureDates]],
        params: raw,
      },
    });
    if (profile !== null) state.race_stage_profiles[0].profile_type = profile;
    const rider = state.rider_derived_abilities.find((row) => row.rider_id === "r1");
    assert.ok(rider, "motorfixturen skal inkludere den syntetiske rytter");
    const before = rider[ability];
    const budget = Array.from({ length: purchases }, (_, i) => xpPriceForNextPoint(before + i, params))
      .reduce((sum, cost) => sum + cost, 0);
    assert.ok(Number.isFinite(budget) && budget > 0, "prisen for scenariet skal være gyldig");
    rider.ability_progress[ability] = Math.ceil(budget);
    const result = await runEngine(state);
    const report = result.report.riders.find((row) => row.rider_id === rider.rider_id);
    assert.ok(report?.gains[ability] >= purchases, "et vilkårligt datoloft må ikke holde køb tilbage");
    assert.ok(report.gains_deferred_by_date_cap === undefined, "XP skal ikke afgive en datoloftskvittering");
    const after = state.rider_derived_abilities.find((row) => row.rider_id === rider.rider_id)[ability];
    assert.ok(after - before === report.gains[ability], "skrevet gevinst skal svare til rapporten");
  });
}
