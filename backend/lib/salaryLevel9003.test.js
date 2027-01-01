import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createValuePreviewService, parseValuePreviewQuery } from "./adminValuePreview.js";
import { computeFrozenSalary } from "./contractSeed.js";
import { careerTrajectory, currentProductionValue } from "./riderCareerNpv.js";
import { loadProductionValueModelById, loadProductionValueModelStrict, loadValuationModelById } from "./riderValuationModelSelect.js";
import { privateConfigSpec, PRIVATE_CONFIG_CACHE_MS, validatePrivateConfigValue } from "./privateConfig.ts";
import { LEVEL_SALARY_CONFIG_KEY } from "./salaryLevelModel.ts";
import { FIXTURE_LEVEL_SALARY_MODEL as level1 } from "./__fixtures__/salaryLevel9003.js";
import { recomputeRiderValue } from "./riderValueRefresh.js";
import { DISPLAY_RECIPE_ABILITIES, DISPLAY_RECIPE_KEYS } from "./weights/displayRecipes.js";
import { transitionWageProjection } from "../scripts/buildValueTransitionPreview.js";

const read = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
const baseline = read("./riderTypesBaseline.json");
const youthBaseline = read("./riderTypesBaselineYouth.json");
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const v4 = loadValuationModelById("v4");

function configClient({ id = "level1", privateValue = level1 } = {}) {
  const state = { privateValue, reads: [] };
  const supabase = { from(table) {
    return { select: () => ({ eq: (_column, key) => ({ maybeSingle: async () => {
      state.reads.push([table, key]);
      if (table === "app_config" && key === "rider_production_value_model") return { data: { value: id } };
      if (table === "private_config" && key === LEVEL_SALARY_CONFIG_KEY) {
        return { data: state.privateValue == null ? null : { value: state.privateValue } };
      }
      throw new Error("Unexpected config query");
    } }) }) };
  } };
  return { supabase, state };
}

test("#9003: v4 matches the 98-case pre-change snapshot from 5c6c1f90d", () => {
  const roles = ["gc", "climber", "sprinter", "tt", "rouleur", "puncheur", "brostensrytter", "baroudeur"];
  const cases = roles.flatMap((primary, n) => [19, 24, 31, 37].flatMap((age, a) => [2, 4.5, 6].map((potentiale, p) => ({
    rider: { age, potentiale, archetype_draw: { primary, secondary: null }, valuation_type: roles[(n + p) % 8] },
    abilities: Object.fromEntries(DISPLAY_RECIPE_ABILITIES.map((key, i) => [key, 1 + (n * 13 + a * 19 + p * 31 + i * 11) % 90])),
  }))));
  cases.push({ rider: { age: 24, potentiale: 4.5 }, abilities: {} }, { rider: {}, abilities: { sprint: 40 } });
  const results = cases.map(({ rider, abilities }) => {
    const values = recomputeRiderValue(rider, abilities, baseline, loadValuationModelById("v4"), { youthBaseline, productionModel: v4 });
    return [values, computeFrozenSalary(values)];
  });
  assert.equal(results.length, 98);
  assert.equal(hash(results), "d1fffbe83553dde9a7544441426553cbfd50f839666e25ca4f91ccb446dda452");
});

test("#9003: table increases throughout [0, 99] and yields positive, exact integer wages", () => {
  let previous = 0;
  for (let i = 0; i <= 99 * 8; i++) {
    const level = i / 8;
    const basis = currentProductionValue({}, { sprint: level }, level1);
    assert.ok(Number.isInteger(basis) && basis > 0);
    const wage = computeFrozenSalary({ current_production_value: basis });
    const low = level1.salaries[Math.floor(level)];
    const high = level1.salaries[Math.ceil(level)];
    assert.equal(wage, Math.round(low + (high - low) * (level % 1)));
    assert.ok(wage >= previous);
    previous = wage;
  }
});

test("#9003: 10,000 seeded v4 cases preserve the pre-level1 NPV basis", () => {
  let seed = 9003;
  const sample = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  for (let i = 0; i < 10_000; i++) {
    const rider = { age: 16 + Math.floor(sample() * 26), potentiale: 1 + 5 * sample(),
      primary_type: DISPLAY_RECIPE_KEYS[Math.floor(sample() * DISPLAY_RECIPE_KEYS.length)] };
    const abilities = Object.fromEntries(DISPLAY_RECIPE_ABILITIES.map((key) => [key, 99 * sample()]));
    const [opening] = careerTrajectory(rider, abilities, v4);
    const basis = opening ? Math.round(Number(v4.scale) * opening.prod) : null;
    assert.equal(currentProductionValue(rider, abilities, v4), basis > 0 ? basis : null);
  }
});

test("#9003: both the registry and strict runtime read reject unsafe private parameters", async () => {
  const spec = privateConfigSpec(LEVEL_SALARY_CONFIG_KEY);
  assert.equal(spec.private, true);
  const table = level1.salaries;
  const withEntry = (index, value) => ({ salaries: table.with(index, value) });
  const badConfigs = [
    withEntry(7, NaN), withEntry(7, Infinity), withEntry(7, "900"), withEntry(7, null),
    withEntry(0, 0), withEntry(0, -5),
    withEntry(50, table[49]), withEntry(50, table[49] + 0.2), withEntry(50, table[51] + 1),
    withEntry(99, 1e12),
    { salaries: table.slice(1) }, { salaries: [...table, table[99] + 1] }, { salaries: null }, { extra: 7 },
  ];
  assert.deepEqual(validatePrivateConfigValue(spec.parse, level1), { ok: true, value: level1 });
  for (const patch of badConfigs) {
    const config = { ...level1, ...patch };
    assert.equal(validatePrivateConfigValue(spec.parse, config).ok, false);
    await assert.rejects(loadProductionValueModelStrict(configClient({ privateValue: config }).supabase), /level1 salary model.*invalid/);
  }
  await assert.rejects(loadProductionValueModelStrict(configClient({ privateValue: null }).supabase), /level1 salary model.*missing/);
});

test("#9003: private reads use a short per-client cache and strict writers reload", async () => {
  const { supabase, state } = configClient();
  let clock = 0;
  const now = () => clock;
  const cached = () => loadProductionValueModelById(supabase, "level1", { now });
  const original = await cached();
  state.privateValue = { ...level1, salaries: level1.salaries.map((salary) => salary * 2) };
  assert.equal(await cached(), original);
  assert.equal(state.reads.length, 1);
  clock += PRIVATE_CONFIG_CACHE_MS;
  assert.deepEqual(await cached(), state.privateValue);
  state.privateValue = level1;
  assert.deepEqual(await loadProductionValueModelStrict(supabase), level1);
  assert.deepEqual(state.reads, [
    ["private_config", LEVEL_SALARY_CONFIG_KEY], ["private_config", LEVEL_SALARY_CONFIG_KEY],
    ["app_config", "rider_production_value_model"], ["private_config", LEVEL_SALARY_CONFIG_KEY],
  ]);
});

test("#9003: the best raw recipe wins even with a different natural or frozen type", () => {
  const abilities = Object.fromEntries(DISPLAY_RECIPE_ABILITIES.map((key) => [key, 48]));
  Object.assign(abilities, { sprint: 51, acceleration: 49, positioning: 48.5, flat: 48, durability: 48 });
  // The sprinter recipe has the highest raw output on this fixture: 49⅓.
  const expected = currentProductionValue(null, { sprint: 49 + 1 / 3 }, level1);
  assert.notEqual(expected, currentProductionValue(null, { sprint: 49 }, level1));
  for (const type of DISPLAY_RECIPE_KEYS) {
    assert.equal(currentProductionValue({
      primary_type: type, valuation_type: "climber", age: 37, potentiale: 2,
    }, abilities, level1), expected);
    assert.equal(currentProductionValue({
      primary_type: "gc", valuation_type: type, age: 18, potentiale: 6,
    }, abilities, level1), expected);
  }
  for (const absent of [undefined, null, {}, { sprint: null, climbing: "" }]) {
    assert.equal(currentProductionValue({}, absent, level1), null);
    assert.equal(computeFrozenSalary({ current_production_value: null }), computeFrozenSalary());
  }
});

test("#9003: admin can preview level1 for wages with the stored key still at v4", async () => {
  const args = parseValuePreviewQuery({ to: "v4", wage: "LEVEL1" });
  assert.deepEqual(args, { ok: true, to: "v4", step: 0, wage: "level1" });
  assert.equal(parseValuePreviewQuery({ to: "level1" }).ok, false);
  assert.equal(parseValuePreviewQuery({ wage: "v6" }).ok, false);
  const rider = { id: "fixture", age: 24, potentiale: 4.5, primary_type: "gc" };
  const abilities = { rider_id: rider.id, ...Object.fromEntries(DISPLAY_RECIPE_ABILITIES.map((key) => [key, 51])) };
  const priceIds = [];
  const previewService = createValuePreviewService({
    now: () => 0,
    loadDataset: async () => ({ riders: [rider], abilityRows: [abilities], teams: [], baseline, youthBaseline, loadedAt: "fixture" }),
    readLiveModelId: async () => "v4",
    readWageModelId: async () => "v4",
    loadModel: (_db, id) => {
      priceIds.push(id);
      return loadValuationModelById(id);
    },
  });
  const { supabase, state } = configClient({ id: "v4" });
  const previous = await previewService.getPreview(supabase, { to: "v4" });
  const preview = await previewService.getPreview(supabase, args);
  const [row] = preview.riders;
  assert.equal(preview.wageModel, "level1");
  assert.deepEqual(priceIds, ["v4", "v4", "v4", "v4"]);
  assert.equal(row.before, previous.riders[0].before);
  assert.notEqual(row.cpvBefore, previous.riders[0].cpvBefore);
  assert.equal(row.cpvBefore, currentProductionValue(rider, abilities, level1));
  assert.equal(row.cpvAfter, row.cpvBefore);
  // A reload of private_config must also invalidate the computed preview.
  state.privateValue = { ...level1, salaries: level1.salaries.map((salary) => salary * 2) };
  const reloading = createValuePreviewService({
    now: () => 0,
    loadDataset: async () => ({ riders: [rider], abilityRows: [abilities], teams: [], baseline, youthBaseline, loadedAt: "fixture" }),
    readLiveModelId: async () => "v4",
    loadWageModel: (db, id) => loadProductionValueModelById(db, id, { cacheMs: 0 }),
  });
  const changed = await reloading.getPreview(supabase, args);
  state.privateValue = level1;
  const reloaded = await reloading.getPreview(supabase, args);
  assert.notEqual(changed.riders[0].cpvAfter, reloaded.riders[0].cpvAfter);
});

test("#9003: the v4 transition report keeps its original projections with old or missing data", () => {
  const abilities = Object.fromEntries(DISPLAY_RECIPE_ABILITIES.map((key) => [key, 49]));
  const rider = { age: 24, potentiale: 4.5, primary_type: "gc" };
  const cpv = currentProductionValue(rider, abilities, v4);
  const stale = cpv + 137;
  assert.ok(cpv > 0);
  assert.deepEqual(transitionWageProjection({ ...rider, current_production_value: stale }, abilities, v4), {
    cpv_now: stale, cpv_damped: cpv,
    salary_expected: computeFrozenSalary({ current_production_value: cpv }),
    salary_expected_no_damp: computeFrozenSalary({ current_production_value: stale }),
  });
  assert.equal(transitionWageProjection(rider, abilities, v4).cpv_damped, cpv);
  assert.equal(transitionWageProjection({ ...rider, current_production_value: stale }, null, v4).cpv_now, stale);
});
