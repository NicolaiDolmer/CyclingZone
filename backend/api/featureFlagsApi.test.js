// #4948 · GET /api/feature-flags: allowlist, per-viewer evaluering og
// fail-safe. Routeren koeres som en rigtig express-app paa en tilfaeldig port,
// med en falsk supabase der registrerer hvilke app_config-noegler der laeses.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import express from "express";

import { createFeatureFlagsRouter, readPlayerFeatureFlags } from "./featureFlagsApi.js";
import { PLAYER_DERIVED_FLAG_KEYS, PLAYER_VISIBLE_BINARY_FLAG_KEYS, PLAYER_VISIBLE_FLAG_KEYS, isStageFlagKey } from "../lib/stageFlagCatalog.js";
import { TABLE_FLAG_KEYS } from "../lib/tableRegistry.js";

// #9329: én kontakt pr. tabel; alle er off, når rækken mangler.
const TABLE_FLAGS_OFF = Object.fromEntries(TABLE_FLAG_KEYS.map((key) => [key, false]));

// Fast ur, så prøverne aldrig læser vægur-tiden (AGENTS regel 16).
const CLOCK = { today: () => "2026-12-24", now: () => Date.parse("2026-12-24T12:00:00Z") };

// app_config-raekker. Ogsaa noegler der ALDRIG maa forlade serveren ad denne
// vej: et tal, en anden tre-tilstand og et ops-flag.
const BASE_ROWS = {
  race_engine_v4: "off",
  board_mandate_model_enabled: "beta",
  training_tick_per_race_day: "off",
  training_score_visible: "off",
  market_value_weekly_cap: 123,
  email_loop_enabled: "dry_run",
  stage_scheduler_enabled: "on",
};

test('#7864 team plans are off when absent, respect the viewer stage, and fail closed', async () => {
  assert.equal((await readPlayerFeatureFlags(fakeSupabase({}))).tactics_ready_7864, false);
  for (const [stage, betaTester, expected] of [['off', false, false], ['beta', false, false], ['beta', true, true], ['on', false, true]]) {
    const flags = await readPlayerFeatureFlags(fakeSupabase({ tactics_ready_7864: stage }), { isBetaTester: betaTester });
    assert.equal(flags.tactics_ready_7864, expected);
  }
  const failed = await readPlayerFeatureFlags(fakeSupabase({}, { failKeys: ['tactics_ready_7864'] }));
  assert.equal(failed.tactics_ready_7864, false);
});

test("#9235 the retired R5 flag is neither read nor exposed", async () => {
  const supabase = fakeSupabase({ training_page_r5: "off", training_w1_v2: "on" });
  const flags = await readPlayerFeatureFlags(supabase);
  assert.equal(Object.hasOwn(flags, "training_page_r5"), false);
  assert.equal(isStageFlagKey("training_page_r5"), false);
  assert.equal(supabase.reads.some(({ key, keys }) => key === "training_page_r5" || keys?.includes("training_page_r5")), false);
  assert.equal(flags.training_w1_v2, true);
});

function fakeSupabase(rows, { failKeys = [] } = {}) {
  const reads = [];
  return {
    reads,
    from(table) {
      return {
        select(columns) {
          return {
            async in(column, keys) {
              reads.push({ table, columns, column, keys: [...keys] });
              if (keys.some((key) => failKeys.includes(key))) return { data: null, error: { message: "boom" } };
              return { data: keys.filter((key) => Object.hasOwn(rows, key)).reverse().map((key) => ({ key, value: rows[key] })), error: null };
            },
            eq(_column, key) {
              reads.push({ table, key });
              return {
                async maybeSingle() {
                  if (failKeys.includes(key)) return { data: null, error: { message: "boom" } };
                  return Object.hasOwn(rows, key)
                    ? { data: { value: rows[key] }, error: null }
                    : { data: null, error: null };
                },
              };
            },
          };
        },
      };
    },
  };
}

async function fixture(t, { rows = BASE_ROWS, betaTester = false, betaThrows = false, admin = false, failKeys = [] } = {}) {
  const supabase = fakeSupabase(rows, { failKeys });
  const reported = [];
  let betaLookups = 0;
  let adminLookups = 0;
  const app = express();
  app.use("/api/feature-flags", createFeatureFlagsRouter({
    supabase,
    requireAuth: async (req, res, next) => {
      if (req.headers.authorization !== "Bearer valid") {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }
      req.user = { id: "viewer" };
      next();
    },
    isViewerBetaTester: async (req) => {
      betaLookups += 1;
      assert.equal(req.user?.id, "viewer", "beta-opslaget maa kun ske efter requireAuth");
      if (betaThrows) throw new Error("users lookup failed");
      return betaTester;
    },
    isViewerAdmin: async (req) => { adminLookups += 1; assert.equal(req.user?.id, "viewer"); return admin; },
    reportError: (error) => reported.push(error),
    ...CLOCK,
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address();
  const call = (token) => fetch(`http://127.0.0.1:${port}/api/feature-flags`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  return { call, supabase, reported, betaLookups: () => betaLookups, adminLookups: () => adminLookups };
}

test("#9465 trinnet admin: ejeren ser den nye menu, beta-spilleren ser den gamle, og ukendte værdier er slukket", async () => {
  const read = async (rows, viewer) => {
    const reported = [];
    const flags = await readPlayerFeatureFlags(fakeSupabase(rows), {
      isBetaTester: viewer.beta === true,
      isAdmin: async () => { if (viewer.fails) throw new Error("users lookup failed"); return viewer.admin === true; },
      reportError: (error) => reported.push(error),
      ...CLOCK,
    });
    return { flags, reported };
  };
  const owner = { admin: true, beta: true };
  const at = async (stage, viewer) => (await read({ phone_nav_9465: stage }, viewer)).flags.phone_nav_9465;
  assert.equal(await at("admin", owner), true);
  assert.equal(await at("admin", { beta: true }), false, "beta-spilleren ser den gamle");
  assert.equal(await at("admin", {}), false);
  for (const unknown of ["ADMIN", "owner", "", null, 1, {}]) assert.equal(await at(unknown, owner), false, String(unknown));
  assert.equal(await at("off", owner), false, "vejen tilbage");
  assert.equal(await at("beta", { beta: true }), true);
  assert.equal(await at("on", {}), true);
  // Andre kontakter forstår ikke trinnet, heller ikke for admin.
  assert.equal((await read({ stage_page_v2: "admin" }, owner)).flags.stage_page_v2, false);
  // Uden rolleopslag (fejl) er den slukket, og fejlen meldes.
  const failed = await read({ phone_nav_9465: "admin" }, { ...owner, fails: true });
  assert.equal(failed.flags.phone_nav_9465, false);
  assert.equal(failed.reported.length, 1);
});

test("#9465 en fejlet læsning af admin-rollen er slukket og meldes, også når klienten svarer { error }", async () => {
  // Den rigtige funktion fra api.js: Supabase-klienten kaster ikke, den svarer { data, error }.
  const api = readFileSync(new URL("../routes/api.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const start = api.indexOf("async function isViewerAdmin(");
  const source = api.slice(start, api.indexOf("\n}\n", start) + 3);
  const answer = (result) => new Function("supabase", `${source}; return isViewerAdmin;`)({
    from: () => ({ select: () => ({ eq: () => ({ single: async () => result }) }) }),
  });
  const req = { user: { id: "viewer" } };
  const failing = answer({ data: null, error: new Error("timeout") });
  assert.equal(await failing(req), false, "andre kald er som før");
  const reported = [];
  const flags = await readPlayerFeatureFlags(fakeSupabase({ phone_nav_9465: "admin" }), {
    isAdmin: () => failing(req, { requireRead: true }), reportError: (error) => reported.push(error.message), ...CLOCK,
  });
  assert.equal(flags.phone_nav_9465, false);
  assert.deepEqual(reported, ["timeout"]);
  assert.equal(await answer({ data: { role: "admin" }, error: null })(req, { requireRead: true }), true);
  assert.match(api, /createFeatureFlagsRouter\(\{[^}]*isViewerAdmin\(req, \{ requireRead: true/);
});

test("#9465 ruten spørger kun om admin-rollen for en indlogget viewer, når kontakten står på admin", async (t) => {
  const admin = await fixture(t, { rows: { phone_nav_9465: "admin" }, admin: true });
  assert.equal((await (await admin.call("valid")).json()).flags.phone_nav_9465, true);
  assert.equal(admin.adminLookups(), 1);
  assert.equal((await (await admin.call()).json()).flags.phone_nav_9465, false, "uden login");
  assert.equal(admin.adminLookups(), 1);
  const off = await fixture(t, { rows: { phone_nav_9465: "off" }, admin: true });
  assert.equal((await (await off.call("valid")).json()).flags.phone_nav_9465, false);
  assert.equal(off.adminLookups(), 0);
});

test("allowlisten er ikke tom, har unikke noegler, og hver noegle er et stadie-flag", () => {
  assert.ok(PLAYER_VISIBLE_FLAG_KEYS.length > 0);
  assert.equal(new Set(PLAYER_VISIBLE_FLAG_KEYS).size, PLAYER_VISIBLE_FLAG_KEYS.length);
  for (const key of PLAYER_VISIBLE_FLAG_KEYS) {
    assert.ok(isStageFlagKey(key), `${key} staar ikke i STAGE_FLAGS, men endpointet evaluerer den som et stadie-flag`);
  }
  // De seks Hjaelp-siden gater paa (#4948, #5274, #5519, #4854).
  for (const key of [
    "race_engine_v4",
    "board_mandate_model_enabled",
    "training_tick_per_race_day",
    "training_score_visible",
    "youth_squad_pages",
    "training_fatigue_rules",
  ]) {
    assert.ok(PLAYER_VISIBLE_FLAG_KEYS.includes(key), `${key} mangler i allowlisten`);
  }
});

test("anonym: svarer 200 med praecis allowlistens noegler som booleans; beta er skjult", async (t) => {
  const f = await fixture(t);
  const res = await f.call(null);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.json();
  assert.deepEqual(Object.keys(body).sort(), ["flags"]);
  assert.deepEqual(Object.keys(body.flags).sort(), [...PLAYER_VISIBLE_FLAG_KEYS, ...PLAYER_DERIVED_FLAG_KEYS].sort());
  assert.deepEqual(body.flags, {
    auto_accept_enabled: false,
    training_week_forecast: false,
    training_midnight_settlement: false, // #9435 afledt
    race_engine_v4: false,
    board_mandate_model_enabled: false,
    training_tick_per_race_day: false,
    training_score_visible: false,
    youth_squad_pages: false,
    youth_join: false,
    training_fatigue_rules: false,
    season_matrix_mobile: false,
    training_groups: false,
    training_history_from_ticks_6490: false,
    rider_best_role_display: false,
    training_programs: false,
    development_curve_b: false,
    stage_page_v2: false,
    training_bulk_day: false,
    academy_intake_pull_enabled: false,
    jersey_hunt_7855: false, // #7855

    development_v2_aging_enabled: false,

    potential_single_number: false,
    phone_nav_9465: false, // #9465
    potential_estimate_display: false,
    champion_jerseys_7824: false,

    ability_cap_per_date_enabled: false,

    training_decision_card: false,

    training_catalog_v3: false,

    race_library_v2: false,
    condition_v2_race_date_training_day: false,
    stage_plan_dropped_front_7635: false,
    tactics_ready_7864: false,
    rider_why_button: false,
    race_page_v6: false,
    spoiler_shield_7859: false,
    talent_marks_7879: false,
    rider_hover_card: false,
    scouting_v2_9119: false,
    patch_notes_v2_8049: false, // #8049
    attack_story_8045: false, // #8045
    film_own_time_6350: false, // #6350
    choose_when_7417: false, // #7417
    helper_if_captain_dropped_5574: false, // #5574
    captain_bunch_sprint_9895: false, // #9895
    day_words_7725: false,
    fatigue_now_7801: false,
    training_rotation: false,
    training_week_priority: false,
    training_day_override_8592: false,
    planning_workbench: false,
    planning_v2_default_8419: false, // #8419
    training_train_now_instant: false,
    training_train_now_bonus: false, // #7741
    sale_escrow_enabled: false, // #6181
    development_xp_model: false, // #6110 Hjaelp (binaert)
    training_effort_levels: false, // #8570 Hjaelp (binaert)
    sentence_case_8725: false, // #8725
    training_w1_v2: false, // #7947 W1 v2 (beta kun for beta-testere)
    player_ideas_6923: false, // #6923 spillernes roadmap-idéer
    tanstack_table_9074: false, // #9074
    calm_inbox_9514: false, // #9514
    season_digest_9514: false, // #9514
    race_centre_v2_9723: false, // #9723
    season_change_page_9785: false, // #9785
    ...TABLE_FLAGS_OFF, // #9329
    keyboard_shortcuts_6915: false, // #6915
    titles_tabcounts_9447: false, // #9447
    empty_states_9447: false, // #9447
    scout_per_staff_3854: false, // #3854 binaert: "beta" = slukket
    team_class_per_stage_9357: false, // #9357 binaert: "beta" = slukket
    season_transition_reminder_enabled: false, // #7250 binaert: "beta" = slukket
    training_race_slot_guard_9248: false, // #9248 binaert: "beta" = slukket
    auctions_cross_season_8875: false, // #8875 binaert: "beta" = slukket
    gradual_aging_8531: false, // #8531 binaert: "beta" = slukket
    breakaway_hold_6912: false, // #6912 binaert
    long_attack_7884: false, // #7884 binaert
  });
  assert.equal(f.betaLookups(), 0, "en anonym forespoergsel maa ikke slaa en bruger op");
});

test("laeser KUN allowlistens noegler i app_config, aldrig resten af tabellen", async (t) => {
  const f = await fixture(t);
  const body = await (await f.call(null)).json();
  assert.deepEqual(f.supabase.reads, [{ table: "app_config", columns: "key,value", column: "key", keys: [...PLAYER_VISIBLE_FLAG_KEYS, "training_midnight_from"] }]);
  for (const secret of ["market_value_weekly_cap", "email_loop_enabled", "stage_scheduler_enabled"]) {
    assert.equal(Object.hasOwn(body.flags, secret), false, `${secret} laekkede ud af endpointet`);
  }
});

test("race_engine_v4 on: true for alle, ogsaa anonyme (Hjaelp-sektionen raceDay vises)", async (t) => {
  const f = await fixture(t, { rows: { ...BASE_ROWS, race_engine_v4: "on" } });
  const body = await (await f.call(null)).json();
  assert.equal(body.flags.race_engine_v4, true);
});

test("gammelt boolean-skema honoreres: true er on, false er off", async (t) => {
  const f = await fixture(t, { rows: { ...BASE_ROWS, race_engine_v4: true, training_tick_per_race_day: false } });
  const body = await (await f.call(null)).json();
  assert.equal(body.flags.race_engine_v4, true);
  assert.equal(body.flags.training_tick_per_race_day, false);
});

test("manglende raekke og ukendt vaerdi er off i en vellykket batch", async (t) => {
  const rows = { board_mandate_model_enabled: "shadow" };
  const f = await fixture(t, { rows });
  const res = await f.call(null);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.flags, {
    auto_accept_enabled: false,
    training_week_forecast: false,
    training_midnight_settlement: false, // #9435 afledt
    race_engine_v4: false,
    board_mandate_model_enabled: false,
    training_tick_per_race_day: false,
    training_score_visible: false,
    youth_squad_pages: false,
    youth_join: false,
    training_fatigue_rules: false,
    season_matrix_mobile: false,
    training_groups: false,
    training_history_from_ticks_6490: false,
    rider_best_role_display: false,
    training_programs: false,
    development_curve_b: false,
    stage_page_v2: false,
    training_bulk_day: false,
    academy_intake_pull_enabled: false,
    jersey_hunt_7855: false, // #7855

    development_v2_aging_enabled: false,

    potential_single_number: false,
    phone_nav_9465: false, // #9465
    potential_estimate_display: false,
    champion_jerseys_7824: false,

    ability_cap_per_date_enabled: false,

    training_decision_card: false,

    training_catalog_v3: false,

    race_library_v2: false,
    condition_v2_race_date_training_day: false,
    stage_plan_dropped_front_7635: false,
    tactics_ready_7864: false,
    rider_why_button: false,
    race_page_v6: false,
    spoiler_shield_7859: false,
    talent_marks_7879: false,
    rider_hover_card: false,
    scouting_v2_9119: false,
    patch_notes_v2_8049: false, // #8049
    attack_story_8045: false, // #8045
    film_own_time_6350: false, // #6350
    choose_when_7417: false, // #7417
    helper_if_captain_dropped_5574: false, // #5574
    captain_bunch_sprint_9895: false, // #9895
    day_words_7725: false,
    fatigue_now_7801: false,
    training_rotation: false,
    training_week_priority: false,
    training_day_override_8592: false,
    planning_workbench: false,
    planning_v2_default_8419: false, // #8419
    training_train_now_instant: false,
    training_train_now_bonus: false, // #7741
    sale_escrow_enabled: false, // #6181
    development_xp_model: false, // #6110 Hjaelp (binaert)
    training_effort_levels: false, // #8570 Hjaelp (binaert)
    sentence_case_8725: false, // #8725
    training_w1_v2: false, // #7947 W1 v2 (beta kun for beta-testere)
    player_ideas_6923: false, // #6923 spillernes roadmap-idéer
    tanstack_table_9074: false, // #9074
    calm_inbox_9514: false, // #9514
    season_digest_9514: false, // #9514
    race_centre_v2_9723: false, // #9723
    season_change_page_9785: false, // #9785
    ...TABLE_FLAGS_OFF, // #9329
    keyboard_shortcuts_6915: false, // #6915
    titles_tabcounts_9447: false, // #9447
    empty_states_9447: false, // #9447
    scout_per_staff_3854: false, // #3854 binaert: "beta" = slukket
    team_class_per_stage_9357: false, // #9357 binaert: "beta" = slukket
    season_transition_reminder_enabled: false, // #7250 binaert: "beta" = slukket
    training_race_slot_guard_9248: false, // #9248 binaert: "beta" = slukket
    auctions_cross_season_8875: false, // #8875 binaert: "beta" = slukket
    gradual_aging_8531: false, // #8531 binaert: "beta" = slukket
    breakaway_hold_6912: false, // #6912 binaert
    long_attack_7884: false, // #7884 binaert
  });
});

test("logget ind som beta-tester: beta-stadiet er synligt", async (t) => {
  const f = await fixture(t, { betaTester: true });
  const res = await f.call("valid");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.flags.board_mandate_model_enabled, true);
  assert.equal(body.flags.race_engine_v4, false, "off forbliver off, ogsaa for en beta-tester");
  assert.equal(f.betaLookups(), 1);
});

test("logget ind uden beta: beta-stadiet er skjult, on er synligt", async (t) => {
  const f = await fixture(t, { rows: { ...BASE_ROWS, race_engine_v4: "on" } });
  const body = await (await f.call("valid")).json();
  assert.equal(body.flags.board_mandate_model_enabled, false);
  assert.equal(body.flags.race_engine_v4, true);
});

test("ugyldigt token: requireAuth afviser med 401 foer noget laeses", async (t) => {
  const f = await fixture(t);
  const res = await f.call("stale");
  assert.equal(res.status, 401);
  assert.equal(f.supabase.reads.length, 0);
  assert.equal(f.betaLookups(), 0);
});

test("fejl i beta-opslaget: 500 uden flag-vaerdier, og fejlen rapporteres", async (t) => {
  const f = await fixture(t, { betaThrows: true });
  const res = await f.call("valid");
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.equal(Object.hasOwn(body, "flags"), false);
  assert.equal(f.reported.length, 1);
  assert.match(String(f.reported[0]?.message), /users lookup failed/);
});

test("readPlayerFeatureFlags: samme evaluering uden HTTP-laget", async () => {
  const supabase = fakeSupabase({ race_engine_v4: "beta", training_tick_per_race_day: "on" });
  assert.deepEqual(await readPlayerFeatureFlags(supabase), {
    auto_accept_enabled: false,
    training_week_forecast: false,
    training_midnight_settlement: false, // #9435 afledt
    race_engine_v4: false,
    board_mandate_model_enabled: false,
    training_tick_per_race_day: true,
    training_score_visible: false,
    youth_squad_pages: false,
    youth_join: false,
    training_fatigue_rules: false,
    season_matrix_mobile: false,
    training_groups: false,
    training_history_from_ticks_6490: false,
    rider_best_role_display: false,
    training_programs: false,
    development_curve_b: false,
    stage_page_v2: false,
    training_bulk_day: false,
    academy_intake_pull_enabled: false,
    jersey_hunt_7855: false, // #7855

    development_v2_aging_enabled: false,

    potential_single_number: false,
    phone_nav_9465: false, // #9465
    potential_estimate_display: false,
    champion_jerseys_7824: false,

    ability_cap_per_date_enabled: false,

    training_decision_card: false,

    training_catalog_v3: false,

    race_library_v2: false,
    condition_v2_race_date_training_day: false,
    stage_plan_dropped_front_7635: false,
    tactics_ready_7864: false,
    rider_why_button: false,
    race_page_v6: false,
    spoiler_shield_7859: false,
    talent_marks_7879: false,
    rider_hover_card: false,
    scouting_v2_9119: false,
    patch_notes_v2_8049: false, // #8049
    attack_story_8045: false, // #8045
    film_own_time_6350: false, // #6350
    choose_when_7417: false, // #7417
    helper_if_captain_dropped_5574: false, // #5574
    captain_bunch_sprint_9895: false, // #9895
    day_words_7725: false,
    fatigue_now_7801: false,
    training_rotation: false,
    training_week_priority: false,
    training_day_override_8592: false,
    planning_workbench: false,
    planning_v2_default_8419: false, // #8419
    training_train_now_instant: false,
    training_train_now_bonus: false, // #7741
    sale_escrow_enabled: false, // #6181
    development_xp_model: false, // #6110 Hjaelp (binaert)
    training_effort_levels: false, // #8570 Hjaelp (binaert)
    sentence_case_8725: false, // #8725
    training_w1_v2: false, // #7947 W1 v2 (beta kun for beta-testere)
    player_ideas_6923: false, // #6923 spillernes roadmap-idéer
    tanstack_table_9074: false, // #9074
    calm_inbox_9514: false, // #9514
    season_digest_9514: false, // #9514
    race_centre_v2_9723: false, // #9723
    season_change_page_9785: false, // #9785
    ...TABLE_FLAGS_OFF, // #9329
    keyboard_shortcuts_6915: false, // #6915
    titles_tabcounts_9447: false, // #9447
    empty_states_9447: false, // #9447
    scout_per_staff_3854: false, // #3854 binaert: "beta" = slukket
    team_class_per_stage_9357: false, // #9357 binaert: "beta" = slukket
    season_transition_reminder_enabled: false, // #7250 binaert: "beta" = slukket
    training_race_slot_guard_9248: false, // #9248 binaert: "beta" = slukket
    auctions_cross_season_8875: false, // #8875 binaert: "beta" = slukket
    gradual_aging_8531: false, // #8531 binaert: "beta" = slukket
    breakaway_hold_6912: false, // #6912 binaert
    long_attack_7884: false, // #7884 binaert
  });
  assert.deepEqual(await readPlayerFeatureFlags(supabase, { isBetaTester: true }), {
    auto_accept_enabled: false,
    training_week_forecast: false,
    training_midnight_settlement: false, // #9435 afledt
    race_engine_v4: true,
    board_mandate_model_enabled: false,
    training_tick_per_race_day: true,
    training_score_visible: false,
    youth_squad_pages: false,
    youth_join: false,
    training_fatigue_rules: false,
    season_matrix_mobile: false,
    training_groups: false,
    training_history_from_ticks_6490: false,
    rider_best_role_display: false,
    training_programs: false,
    development_curve_b: false,
    stage_page_v2: false,
    training_bulk_day: false,
    academy_intake_pull_enabled: false,
    jersey_hunt_7855: false, // #7855

    development_v2_aging_enabled: false,

    potential_single_number: false,
    phone_nav_9465: false, // #9465
    potential_estimate_display: false,
    champion_jerseys_7824: false,

    ability_cap_per_date_enabled: false,

    training_decision_card: false,

    training_catalog_v3: false,

    race_library_v2: false,
    condition_v2_race_date_training_day: false,
    stage_plan_dropped_front_7635: false,
    tactics_ready_7864: false,
    rider_why_button: false,
    race_page_v6: false,
    spoiler_shield_7859: false,
    talent_marks_7879: false,
    rider_hover_card: false,
    scouting_v2_9119: false,
    patch_notes_v2_8049: false, // #8049
    attack_story_8045: false, // #8045
    film_own_time_6350: false, // #6350
    choose_when_7417: false, // #7417
    helper_if_captain_dropped_5574: false, // #5574
    captain_bunch_sprint_9895: false, // #9895
    day_words_7725: false,
    fatigue_now_7801: false,
    training_rotation: false,
    training_week_priority: false,
    training_day_override_8592: false,
    planning_workbench: false,
    planning_v2_default_8419: false, // #8419
    training_train_now_instant: false,
    training_train_now_bonus: false, // #7741
    sale_escrow_enabled: false, // #6181
    development_xp_model: false, // #6110 Hjaelp (binaert)
    training_effort_levels: false, // #8570 Hjaelp (binaert)
    sentence_case_8725: false, // #8725
    training_w1_v2: false, // #7947 W1 v2 (beta kun for beta-testere)
    player_ideas_6923: false, // #6923 spillernes roadmap-idéer
    tanstack_table_9074: false, // #9074
    calm_inbox_9514: false, // #9514
    season_digest_9514: false, // #9514
    race_centre_v2_9723: false, // #9723
    season_change_page_9785: false, // #9785
    ...TABLE_FLAGS_OFF, // #9329
    keyboard_shortcuts_6915: false, // #6915
    titles_tabcounts_9447: false, // #9447
    empty_states_9447: false, // #9447
    scout_per_staff_3854: false, // #3854 binaert: "beta" = slukket
    team_class_per_stage_9357: false, // #9357 binaert: "beta" = slukket
    season_transition_reminder_enabled: false, // #7250 binaert: "beta" = slukket
    training_race_slot_guard_9248: false, // #9248 binaert: "beta" = slukket
    auctions_cross_season_8875: false, // #8875 binaert: "beta" = slukket
    gradual_aging_8531: false, // #8531 binaert: "beta" = slukket
    breakaway_hold_6912: false, // #6912 binaert
    long_attack_7884: false, // #7884 binaert
  });
});

test("batch-laesning: DB-fejl er synlig for drift og giver aldrig adgang", async (t) => {
  const f = await fixture(t, { rows: { race_engine_v4: "on" }, failKeys: ["race_engine_v4"] });
  const res = await f.call(null);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Object.values(body.flags).every((value) => value === false));
  // #5319: svaret markeres som ukendt, saa klienten ikke tager det for et off.
  assert.equal(body.degraded, true);
  assert.equal(f.reported.length, 1);
  assert.match(f.reported[0].message, /boom/);
});

test("vellykket batch er ikke degraded (#5319)", async (t) => {
  const f = await fixture(t, { rows: { race_engine_v4: "on" } });
  const body = await (await f.call(null)).json();
  assert.equal("degraded" in body, false);
});

test("batch-laesning: flag-flips ses paa naeste kald uden delt cache", async () => {
  const rows = { race_engine_v4: "on", board_mandate_model_enabled: "beta" };
  const client = fakeSupabase(rows);
  assert.equal((await readPlayerFeatureFlags(client, { isBetaTester: true })).race_engine_v4, true);
  rows.race_engine_v4 = "off";
  const next = await readPlayerFeatureFlags(client);
  assert.equal(next.race_engine_v4, false);
  assert.equal(next.board_mandate_model_enabled, false);
  assert.equal(client.reads.length, 2);
});

test("batch-laesning: kastet transportfejl lukker alle flag og rapporteres", async () => {
  const failures = [];
  const client = { from() { throw new Error("transport unavailable"); } };
  const flags = await readPlayerFeatureFlags(client, { isBetaTester: true, reportError: (error) => failures.push(error) });
  assert.ok(Object.values(flags).every((value) => value === false));
  assert.equal(failures.length, 1);
});

test("batch-laesning: malformet DB-svar giver aldrig adgang", async () => {
  const failures = [];
  const client = { from: () => ({ select: () => ({ in: async () => ({ data: { race_engine_v4: "on" }, error: null }) }) }) };
  const flags = await readPlayerFeatureFlags(client, { isBetaTester: true, reportError: (error) => failures.push(error) });
  assert.ok(Object.values(flags).every((value) => value === false));
  assert.equal(failures.length, 1);
  assert.match(failures[0].message, /invalid app_config response/);
});

test("#3564: development_curve_b er binaert, beta er off ogsaa for beta-gruppen", async () => {
  assert.ok(PLAYER_VISIBLE_BINARY_FLAG_KEYS.includes("development_curve_b"));
  for (const key of PLAYER_VISIBLE_BINARY_FLAG_KEYS) assert.ok(PLAYER_VISIBLE_FLAG_KEYS.includes(key), key);
  const beta = fakeSupabase({ development_curve_b: "beta", race_engine_v4: "beta" });
  const asTester = await readPlayerFeatureFlags(beta, { isBetaTester: true });
  assert.equal(asTester.development_curve_b, false, "motoren laeser beta som off, saa Hjaelp skal ogsaa");
  assert.equal(asTester.race_engine_v4, true, "andre flag beholder beta-evalueringen");
  const on = await readPlayerFeatureFlags(fakeSupabase({ development_curve_b: "on", development_curve_b_params: CURVE_B_TEST_PARAMS }));
  assert.equal(on.development_curve_b, true);
});

test("#7536: condition_v2_race_date_training_day er binaert som motoren (kun on taender Hjaelp)", async () => {
  assert.ok(PLAYER_VISIBLE_BINARY_FLAG_KEYS.includes("condition_v2_race_date_training_day"));
  const beta = await readPlayerFeatureFlags(fakeSupabase({ condition_v2_race_date_training_day: "beta" }), { isBetaTester: true });
  assert.equal(beta.condition_v2_race_date_training_day, false);
  const chain = { training_tick_per_race_day: "on", training_condition_per_date: "on", condition_model_v2: "on" };
  const on = await readPlayerFeatureFlags(fakeSupabase({ ...chain, condition_v2_race_date_training_day: "on" }));
  assert.equal(on.condition_v2_race_date_training_day, true);
});

test("#7725: day_words_7725 er binaert og strengt som motoren (kun strengen on taender Hjaelp)", async () => {
  assert.ok(PLAYER_VISIBLE_BINARY_FLAG_KEYS.includes("day_words_7725"));
  for (const value of ["beta", "off", true, false, undefined]) {
    const rows = value === undefined ? {} : { day_words_7725: value };
    const flags = await readPlayerFeatureFlags(fakeSupabase(rows), { isBetaTester: true });
    assert.equal(flags.day_words_7725, false, `vaerdi ${String(value)}`);
  }
  const on = await readPlayerFeatureFlags(fakeSupabase({ day_words_7725: "on" }));
  assert.equal(on.day_words_7725, true);
});

test("#7741: training_train_now_bonus foelger motoren: beta taender kun for beta-testere", async () => {
  assert.ok(!PLAYER_VISIBLE_BINARY_FLAG_KEYS.includes("training_train_now_bonus"), "motoren laeser beta for beta-testere (isTrainNowBonusEnabled)");
  assert.ok(PLAYER_VISIBLE_FLAG_KEYS.includes("training_train_now_bonus"));
  const beta = fakeSupabase({ training_train_now_bonus: "beta" });
  assert.equal((await readPlayerFeatureFlags(beta, { isBetaTester: true })).training_train_now_bonus, true);
  assert.equal((await readPlayerFeatureFlags(beta, { isBetaTester: false })).training_train_now_bonus, false);
  assert.equal((await readPlayerFeatureFlags(fakeSupabase({ training_train_now_bonus: "on" }))).training_train_now_bonus, true);
  assert.equal((await readPlayerFeatureFlags(fakeSupabase({ training_train_now_bonus: "off" }), { isBetaTester: true })).training_train_now_bonus, false);
});

test("#7536: Hjaelp-flaget er off naar condition_model_v2 eller dens forudsaetning er off", async () => {
  const parentOff = await readPlayerFeatureFlags(fakeSupabase({ condition_v2_race_date_training_day: "on", condition_model_v2: "off" }));
  assert.equal(parentOff.condition_v2_race_date_training_day, false, "motoren bruger ikke reglen uden v2");
  const reported = [];
  const brokenChain = await readPlayerFeatureFlags(
    fakeSupabase({ condition_v2_race_date_training_day: "on", condition_model_v2: "on", training_condition_per_date: "off" }),
    { reportError: (error) => reported.push(error) },
  );
  assert.equal(brokenChain.condition_v2_race_date_training_day, false, "en ugyldig kaede er off");
  assert.equal(reported.length, 1);
  const readFails = await readPlayerFeatureFlags(
    fakeSupabase({ condition_v2_race_date_training_day: "on" }, { failKeys: ["condition_model_v2"] }),
  );
  assert.equal(readFails.condition_v2_race_date_training_day, false, "en DB-fejl giver aldrig adgang");
});

test("#7801: fatigue_now_7801 er binaert, strengt og foelger condition_model_v2 (Hjaelp beskriver kun et tal, der vises)", async () => {
  assert.ok(PLAYER_VISIBLE_BINARY_FLAG_KEYS.includes("fatigue_now_7801"));
  for (const value of ["beta", "off", true, false, undefined]) {
    const rows = value === undefined ? {} : { fatigue_now_7801: value };
    const flags = await readPlayerFeatureFlags(fakeSupabase(rows), { isBetaTester: true });
    assert.equal(flags.fatigue_now_7801, false, `vaerdi ${String(value)}`);
  }
  const chain = { training_tick_per_race_day: "on", training_condition_per_date: "on", condition_model_v2: "on" };
  const on = await readPlayerFeatureFlags(fakeSupabase({ ...chain, fatigue_now_7801: "on" }));
  assert.equal(on.fatigue_now_7801, true);
  const parentOff = await readPlayerFeatureFlags(fakeSupabase({ fatigue_now_7801: "on", condition_model_v2: "off" }));
  assert.equal(parentOff.fatigue_now_7801, false, "uden condition_model_v2 er live-tallet aabningen");
  const reported = [];
  const brokenChain = await readPlayerFeatureFlags(
    fakeSupabase({ fatigue_now_7801: "on", condition_model_v2: "on", training_condition_per_date: "off" }),
    { reportError: (error) => reported.push(error) },
  );
  assert.equal(brokenChain.fatigue_now_7801, false, "en ugyldig kaede er off");
  assert.equal(reported.length, 1);
  const readFails = await readPlayerFeatureFlags(
    fakeSupabase({ fatigue_now_7801: "on" }, { failKeys: ["condition_model_v2"] }),
  );
  assert.equal(readFails.fatigue_now_7801, false, "en DB-fejl giver aldrig adgang");
});

// Syntetiske testparams (ikke kalibreringen, hard rule 17).
const CURVE_B_TEST_PARAMS = Object.freeze({
  rate: 10, levelExponent: 2, capExponent: 0.5,
  load: { fromAge: 16, fullAge: 24, floor: 0.5 },
  potentialCeiling: [0.5, 0.6, 0.7, 0.8, 0.9, 1],
});

// #7390: den tidligere Railway-reserve. Miljoeet maa aldrig laeses laengere.
async function withRetiredCurveBReserve(fn) {
  const prev = process.env.DEVELOPMENT_CURVE_B_PARAMS;
  process.env.DEVELOPMENT_CURVE_B_PARAMS = JSON.stringify(CURVE_B_TEST_PARAMS);
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.DEVELOPMENT_CURVE_B_PARAMS;
    else process.env.DEVELOPMENT_CURVE_B_PARAMS = prev;
  }
}

test("Codex #7192: development_curve_b on uden gyldige params er false, som motorens fail-safe", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const missing = fakeSupabase({ development_curve_b: "on" });
    assert.equal((await readPlayerFeatureFlags(missing)).development_curve_b, false, "params mangler");
    const invalid = fakeSupabase({ development_curve_b: "on", development_curve_b_params: {} });
    assert.equal((await readPlayerFeatureFlags(invalid)).development_curve_b, false, "ugyldige params");
    const failing = fakeSupabase({ development_curve_b: "on", development_curve_b_params: CURVE_B_TEST_PARAMS }, { failKeys: ["development_curve_b_params"] });
    assert.equal((await readPlayerFeatureFlags(failing)).development_curve_b, false, "ulaeselig raekke");
  } finally {
    console.warn = warn;
  }
});

test("#7390: kurve B's params kun fra private_config; Railway-variablen ignoreres", async () => {
  const fromTable = fakeSupabase({ development_curve_b: "on", development_curve_b_params: CURVE_B_TEST_PARAMS });
  assert.equal((await readPlayerFeatureFlags(fromTable)).development_curve_b, true, "tabellen alene er nok");
  assert.ok(fromTable.reads.some((r) => r.table === "private_config" && r.key === "development_curve_b_params"));
  const missing = fakeSupabase({ development_curve_b: "on" });
  assert.equal((await withRetiredCurveBReserve(() => readPlayerFeatureFlags(missing))).development_curve_b, false, "den gamle variabel taender aldrig kurven");
  const invalid = fakeSupabase({ development_curve_b: "on", development_curve_b_params: { ...CURVE_B_TEST_PARAMS, rate: -1 } });
  assert.equal((await withRetiredCurveBReserve(() => readPlayerFeatureFlags(invalid))).development_curve_b, false);
  const off = fakeSupabase({ development_curve_b: "off", development_curve_b_params: CURVE_B_TEST_PARAMS });
  assert.equal((await readPlayerFeatureFlags(off)).development_curve_b, false);
  assert.ok(!off.reads.some((r) => r.table === "private_config"), "flag off = intet opslag");
});

test("batch-laesning: null er en ugyldig besvarelse, ikke en vellykket tom liste", async () => {
  const failures = [];
  const client = { from: () => ({ select: () => ({ in: async () => ({ data: null, error: null }) }) }) };
  const flags = await readPlayerFeatureFlags(client, { reportError: (error) => failures.push(error) });
  assert.ok(Object.values(flags).every((value) => value === false));
  assert.equal(failures.length, 1);
  assert.match(failures[0].message, /invalid app_config response/);
});


test("#2176: staged auto-accept requires eligible viewer and money transport", async () => {
  for (const stage of ["off",null]) {
    const flags = await readPlayerFeatureFlags(fakeSupabase({ auto_accept_enabled: stage, market_commitment_6181: "on" }), { isBetaTester: true });
    assert.equal(flags.auto_accept_enabled,false);
  }
  for (const prerequisite of ["off",null]) {
    const flags = await readPlayerFeatureFlags(fakeSupabase({ auto_accept_enabled: "on", market_commitment_6181: prerequisite }));
    assert.equal(flags.auto_accept_enabled,false);
  }
  assert.equal((await readPlayerFeatureFlags(fakeSupabase({auto_accept_enabled:"on",market_commitment_6181:"on"}))).auto_accept_enabled,true);
  for (const isBetaTester of [false,true]) {
    const flags = await readPlayerFeatureFlags(fakeSupabase({auto_accept_enabled:"beta",market_commitment_6181:"beta"}),{isBetaTester});
    assert.equal(flags.auto_accept_enabled,isBetaTester);
  }
});

test("Codex P2 #8376: development_xp_model er kun true, naar motoren faar en XP-model i dag", async () => {
  const { XP_TEST_PARAMS } = await import("../lib/__fixtures__/developmentXpOffScenarios.js");
  const START = "2026-12-01";
  const flag = (rows, today, opts) => readPlayerFeatureFlags(fakeSupabase(rows, opts), { today: () => today }).then((f) => f.development_xp_model);
  const full = { development_xp_model: "on", development_xp_from_date: START, development_xp_params: XP_TEST_PARAMS };
  assert.equal(await flag({ development_xp_model: "on" }, START), false, "ingen startdato");
  assert.equal(await flag(full, "2026-11-30"), false, "dagen foer startdatoen");
  assert.equal(await flag(full, START), true, "paa startdatoen");
  assert.equal(await flag(full, "2026-12-02"), true, "efter startdatoen");
  assert.equal(await flag({ ...full, development_xp_params: undefined }, START), false, "params mangler");
  assert.equal(await flag({ ...full, development_xp_params: {} }, START), false, "ugyldige params");
  assert.equal(await flag(full, START, { failKeys: ["development_xp_params"] }), false, "ulaeselig raekke");
  assert.equal(await flag({ ...full, development_xp_model: "beta" }, START), false, "binaer: beta er off");
});

test("#7947: training_w1_v2 er kun skaermen, saa beta taender for beta-testere (ejer 30/11)", async () => {
  assert.ok(!PLAYER_VISIBLE_BINARY_FLAG_KEYS.includes("training_w1_v2"));
  const beta = fakeSupabase({ training_w1_v2: "beta" });
  assert.equal((await readPlayerFeatureFlags(beta, { isBetaTester: true })).training_w1_v2, true);
  assert.equal((await readPlayerFeatureFlags(beta, { isBetaTester: false })).training_w1_v2, false);
  assert.equal((await readPlayerFeatureFlags(fakeSupabase({ training_w1_v2: "on" }))).training_w1_v2, true);
  assert.equal((await readPlayerFeatureFlags(fakeSupabase({ training_w1_v2: "off" }), { isBetaTester: true })).training_w1_v2, false);
});

test("#8959: Train now flags accept only trigger stages and respect beta access", async (t) => {
  const cases = [
    ["on", true, true],
    ["beta", false, true],
    ["off", false, false],
    [true, false, false],
    [false, false, false],
    [null, false, false],
    [undefined, false, false],
    ["true", false, false],
    ["ON", false, false],
    [" beta ", false, false],
    [1, false, false],
  ];

  for (const [stage, forPublic, forBeta] of cases) {
    await t.test(String(JSON.stringify(stage)), async () => {
      const flags = {
        training_train_now_bonus: stage,
        training_train_now_instant: stage,
      };
      const rows = stage === undefined ? {} : flags;
      const client = fakeSupabase({ ...rows, training_w1_v2: true });
      for (const [isBetaTester, expected] of [[false, forPublic], [true, forBeta]]) {
        const response = await readPlayerFeatureFlags(client, { isBetaTester });
        for (const key of Object.keys(flags)) {
          assert.equal(response[key], expected, key);
        }
        assert.equal(response.training_w1_v2, true);
      }
    });
  }
});

// #9435 pakke 0: det afledte flag foelger afregningens egen regel, og datoen forlader aldrig serveren.
test("#9435 training_midnight_settlement: on fra og med tændingsdatoen, off før, ugyldig og slukket", async () => {
  const flagFor = async (value, day) => {
    const errors = [];
    const flags = await readPlayerFeatureFlags(fakeSupabase(value === undefined ? {} : { training_midnight_from: value }), {
      today: () => day, reportError: (error) => errors.push(error),
    });
    assert.equal(Object.hasOwn(flags, "training_midnight_from"), false, "datoen må ikke sendes");
    return { on: flags.training_midnight_settlement, errors: errors.length };
  };
  assert.deepEqual(await flagFor("2026-12-22", "2026-12-22"), { on: true, errors: 0 });
  assert.deepEqual(await flagFor("2026-12-22", "2026-12-23"), { on: true, errors: 0 });
  assert.deepEqual(await flagFor("2026-12-22", "2026-12-21"), { on: false, errors: 0 });
  assert.deepEqual(await flagFor("off", "2026-12-23"), { on: false, errors: 0 });
  assert.deepEqual(await flagFor(undefined, "2026-12-23"), { on: false, errors: 0 });
  assert.deepEqual(await flagFor("on", "2026-12-23"), { on: false, errors: 1 });
});
