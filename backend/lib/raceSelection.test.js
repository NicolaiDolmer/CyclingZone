// backend/lib/raceSelection.test.js
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { validateSelection, buildRiderRows, getSelectionContext, unlockLeavingRiders, saveSelection, prepareSelectionChange, saveSelectionBulk, classifyBulkSelectionConflicts, seasonAllowsSelectionWrites, loadRaceSeasonStatus } from "./raceSelection.js";
import { copenhagenDateString } from "./copenhagenTime.js";
const TEST_NOW_6959 = new Date("2026-10-23T00:00:00Z"); // #6959: injiceret ur (hard rule 16)

// Ejer 28/6 (afløser #1906): delvis trup tilladt — kun OVER feltstørrelsen afvises.
const base = {
  riderIds: ["r1", "r2", "r3", "r4", "r5", "r6"],
  captainId: "r1",
  sprintCaptainId: null,
  hunterId: null,
  teamRiderIds: new Set(["r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8", "r9"]),
  injuredRiderIds: new Set(),
  sizeRule: { min: 6, max: 6 },
};

test("gyldig (fuld) udtagelse passerer", () => {
  assert.deepEqual(validateSelection(base), { ok: true, errors: [] });
});

test("delvis trup tilladt (ejer 28/6): under-fuld + tom passerer, over-fuld afvises", () => {
  // Delvis (2 af 6) → OK (resten auto-udtages ved race-tid).
  assert.equal(validateSelection({ ...base, riderIds: ["r1", "r2"], captainId: "r1" }).ok, true);
  // Tom trup (ingen manuelle picks) → OK; kaptajn ikke krævet.
  assert.equal(validateSelection({ ...base, riderIds: [], captainId: null }).ok, true);
  // ...men en tom trup med en forældet kaptajn-reference afvises (input-hul, CodeRabbit).
  assert.ok(validateSelection({ ...base, riderIds: [], captainId: "r1" }).errors.includes("selection_captain_not_selected"));
  // For mange (7 af 6) → wrong_size (over feltstørrelsen).
  assert.ok(validateSelection({ ...base, riderIds: ["r1","r2","r3","r4","r5","r6","r7"] }).errors.includes("selection_wrong_size"));
  // Default-klasse {6,8}: 6 af 8 = delvis → OK; 9 → wrong_size.
  assert.equal(validateSelection({ ...base, sizeRule: { min: 6, max: 8 }, riderIds: ["r1","r2","r3","r4","r5","r6"] }).ok, true);
  assert.ok(validateSelection({ ...base, sizeRule: { min: 6, max: 8 }, riderIds: ["r1","r2","r3","r4","r5","r6","r7","r8","r9"] }).errors.includes("selection_wrong_size"));
});

test("få raske ryttere er IKKE længere en fejl (delvis trup, top-fyld ved race-tid)", () => {
  // Kun 5 berettigede ryttere, løbet har 6 pladser → tidligere selection_insufficient_riders.
  // Nu: delvis trup tilladt; motoren top-fylder ved race-tid.
  const small = validateSelection({
    ...base,
    riderIds: ["r1", "r2", "r3", "r4", "r5"], captainId: "r1",
    teamRiderIds: new Set(["r1", "r2", "r3", "r4", "r5"]),
  });
  assert.equal(small.ok, true);
  assert.ok(!small.errors.includes("selection_insufficient_riders"));
  assert.ok(!small.errors.includes("selection_wrong_size"));
});

test("kaptajn kræves, skal være udtaget, roller skal være distinkte", () => {
  assert.ok(validateSelection({ ...base, captainId: null }).errors.includes("selection_captain_required"));
  assert.ok(validateSelection({ ...base, captainId: "r9" }).errors.includes("selection_captain_not_selected"));
  assert.ok(validateSelection({ ...base, sprintCaptainId: "r1" }).errors.includes("selection_role_overlap"));
  assert.ok(validateSelection({ ...base, hunterId: "r1" }).errors.includes("selection_role_overlap"));
  assert.ok(validateSelection({ ...base, sprintCaptainId: "r9" }).errors.includes("selection_role_not_selected"));
  assert.ok(validateSelection({ ...base, hunterId: "r9" }).errors.includes("selection_role_not_selected"));
});

test("fremmede, skadede og duplikerede ryttere afvises", () => {
  assert.ok(validateSelection({ ...base, riderIds: [...base.riderIds.slice(0, 5), "alien"] }).errors.includes("selection_rider_not_on_team"));
  assert.ok(validateSelection({ ...base, injuredRiderIds: new Set(["r2"]) }).errors.includes("selection_rider_injured"));
  assert.ok(validateSelection({ ...base, riderIds: ["r1", "r1", "r2", "r3", "r4", "r5"] }).errors.includes("selection_duplicate_rider"));
});

// #2376: free_role_ids — additiv rolle-udvidelse (flere ryttere kan dele rollen).
test("validateSelection: free_role_ids — gyldig når i trup, afvist når fremmed eller overlappende", () => {
  // Gyldig: to ryttere i truppen (ingen overlap med captain/sprint/hunter).
  assert.equal(validateSelection({ ...base, freeRoleIds: ["r2", "r3"] }).ok, true);
  // Ikke i den valgte trup → selection_role_not_selected (mirrors sprint/hunter-tjekket).
  assert.ok(validateSelection({ ...base, freeRoleIds: ["r9"] }).errors.includes("selection_role_not_selected"));
  // Overlap med kaptajn → selection_role_overlap.
  assert.ok(validateSelection({ ...base, freeRoleIds: ["r1"] }).errors.includes("selection_role_overlap"));
  // Overlap med sprint_captain/hunter → selection_role_overlap.
  assert.ok(validateSelection({ ...base, sprintCaptainId: "r2", freeRoleIds: ["r2"] }).errors.includes("selection_role_overlap"));
  assert.ok(validateSelection({ ...base, hunterId: "r2", freeRoleIds: ["r2"] }).errors.includes("selection_role_overlap"));
  // Dubletter i freeRoleIds selv → deduperet ved indgang, ikke en fejl.
  assert.equal(validateSelection({ ...base, freeRoleIds: ["r2", "r2", "r3"] }).ok, true);
  // Udeladt (default []) → ingen fejl, uændret adfærd.
  assert.equal(validateSelection(base).ok, true);
});

// #2376: saveSelection mapper freeRoleIds til race_role='free_role' i RPC-kaldets p_roles —
// roleFor() er ikke eksporteret, så vi verificerer mappingen via saveSelection's RPC-payload.
test("saveSelection: freeRoleIds mappes til race_role='free_role' i replace_race_selection-kaldet", async () => {
  let rpcArgs = null;
  const supabase = { rpc: (name, args) => { rpcArgs = { name, args }; return Promise.resolve({ error: null }); } };
  const race = { id: "race1", status: "scheduled", stages_completed: 0 };
  await saveSelection({
    supabase, race, teamId: "t1",
    riderIds: ["r1", "r2", "r3", "r4"],
    captainId: "r1", sprintCaptainId: null, hunterId: null,
    freeRoleIds: ["r2", "r3"],
  });
  assert.equal(rpcArgs.name, "replace_race_selection");
  assert.deepEqual(rpcArgs.args.p_rider_ids, ["r1", "r2", "r3", "r4"]);
  assert.deepEqual(rpcArgs.args.p_roles, ["captain", "free_role", "free_role", "helper"]);
});

// #4534 (regression, live-fund 31/8): den tidligere #2637-bypass (removalOnly) er fjernet —
// OGSÅ en ren fjernelse afvises på et igangværende løb. En kalder der stadig sender det
// gamle flag får ingen særbehandling (parametren findes ikke længere).
test("saveSelection: ren fjernelse afvises på et igangværende løb — ingen removalOnly-bypass (#4534)", async () => {
  const supabase = { rpc: () => Promise.resolve({ error: null }) };
  const race = { id: "race1", status: "scheduled", stages_completed: 3 };
  await assert.rejects(
    () => saveSelection({
      supabase, race, teamId: "t1",
      riderIds: ["r1", "r2"], captainId: "r1", sprintCaptainId: null, hunterId: null, freeRoleIds: [],
      removalOnly: true, // ignoreres — bypass'en eksisterer ikke længere
    }),
    (err) => err.code === "race_lineup_frozen"
  );
});

// #4283: RPC-guarden matcher kun dette løbs FAKTISKE etape-dage — en konflikt der alene
// rammer en hvile-/pausedag i #4217-spændet slipper forbi og fanges først af
// no_rider_double_booking_day-constrainten (rå 23505 uden 'selection_rider_bound' i
// beskeden). saveSelection skal klassificere den som selection_rider_bound, så ruten
// svarer den navngivne 409 og ikke en opak 500.
test("saveSelection: rå 23505 fra no_rider_double_booking_day klassificeres som selection_rider_bound (#4283)", async () => {
  const supabase = { rpc: () => Promise.resolve({ error: {
    code: "23505",
    message: 'duplicate key value violates unique constraint "no_rider_double_booking_day"',
  } }) };
  const race = { id: "race1", status: "scheduled", stages_completed: 0 };
  await assert.rejects(
    () => saveSelection({ supabase, race, teamId: "t1", riderIds: ["r1"], captainId: "r1" }),
    (err) => err.code === "selection_rider_bound"
  );
});

test("saveSelection: en URELATERET RPC-fejl får IKKE selection_rider_bound-koden", async () => {
  const supabase = { rpc: () => Promise.resolve({ error: { code: "XX000", message: "connection reset" } }) };
  const race = { id: "race1", status: "scheduled", stages_completed: 0 };
  await assert.rejects(
    () => saveSelection({ supabase, race, teamId: "t1", riderIds: ["r1"], captainId: "r1" }),
    (err) => err.code === undefined && /connection reset/.test(err.message)
  );
});

// #9231 fund 3: startliste-triggeren afviser en afregnet dato (23514) eller svarer
// "optaget", mens datoen afregnes (55P03). Begge får en navngiven kode, så ruten svarer
// den sande tekst (409) eller "prøv igen" (503) i stedet for en opak 500.
for (const [label, save] of [
  ["saveSelection", (supabase) => saveSelection({ supabase, race: { id: "race1", status: "scheduled", stages_completed: 0 }, teamId: "t1", riderIds: ["r1"], captainId: "r1" })],
  ["saveSelectionBulk", (supabase) => saveSelectionBulk({ supabase, teamId: "t1", changes: [{ race_id: "race1", rider_ids: ["r1"], roles: ["captain"] }] })],
]) {
  test(`${label}: startliste-triggerens fejl får navngivne koder (#9231)`, async () => {
    const settled = { rpc: () => Promise.resolve({ error: { code: "23514", message: "selection_rider_date_settled: rider r1 already trained on a stage date of race race1" } }) };
    await assert.rejects(() => save(settled), (err) => err.code === "selection_rider_date_settled");
    const busy = { rpc: () => Promise.resolve({ error: { code: "55P03", message: "selection_save_busy: training date 2026-11-09 is settling" } }) };
    await assert.rejects(() => save(busy), (err) => err.code === "selection_save_busy");
  });
}

test("saveSelection: et igangværende løb afvises med race_lineup_frozen", async () => {
  const supabase = { rpc: () => Promise.resolve({ error: null }) };
  const race = { id: "race1", status: "scheduled", stages_completed: 3 };
  await assert.rejects(
    () => saveSelection({
      supabase, race, teamId: "t1",
      riderIds: ["r1", "r2", "r3"], captainId: "r1", sprintCaptainId: null, hunterId: null, freeRoleIds: [],
    }),
    (err) => err.code === "race_lineup_frozen"
  );
});

// #5405: sæson-gaten er fail-closed — hvert prepareSelectionChange-kald der når HELE vejen
// igennem skal derfor pege på en sæson-række med status 'active'. De to konstanter gør det
// eksplicit i hver test, i stedet for at stubben tavst antager en aktiv sæson (så ville
// gaten ikke være dækket af netop de tests der beviser at aktive sæsoner er UÆNDREDE).
const ACTIVE_SEASON_ID = "season-active";
const ACTIVE_SEASONS = [{ id: ACTIVE_SEASON_ID, status: "active" }];

// #1146 — prepareSelectionChange: fælles pr.-løb-validering udtrukket af PUT /:raceId/
// selection, genbrugt af BÅDE single- og bulk-endpointet (PUT /races/selection/bulk).
// Genbruger makeSelectionSupabase (funktionserklæring, hoisted i modulet — defineret
// nedenfor, men tilgængelig her ved kørsel).
test("prepareSelectionChange: gyldig ændring passerer og returnerer riderIds/ctx", async () => {
  const teamId = "t1";
  const ids = ["r1", "r2", "r3", "r4", "r5", "r6"];
  const state = {
    riders: ids.map((id) => ({ id, team_id: teamId, is_academy: false, is_retired: false, firstname: id, lastname: "X" })),
    race_stage_profiles: [], race_entries: [], rider_derived_abilities: [], rider_condition: [],
    seasons: ACTIVE_SEASONS,
  };
  const race = { id: "race1", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: ACTIVE_SEASON_ID };
  const result = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSelectionSupabase(state), race, teamId, teamDivisionId: "d1",
    body: { rider_ids: ids, captain_id: "r1" },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.riderIds, ids);
  assert.equal(result.captainId, "r1");
  assert.ok(result.ctx, "skal returnere getSelectionContext-resultatet (bruges af binding-tjekket i kalderen)");
});

test("prepareSelectionChange: løb der ikke er 'scheduled' afvises med 409 selection_race_not_open", async () => {
  const race = { id: "race1", status: "completed", stages_completed: 8, league_division_id: "d1" };
  const result = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSelectionSupabase({}), race, teamId: "t1", teamDivisionId: "d1", body: {},
  });
  assert.deepEqual(result, { ok: false, status: 409, error: "selection_race_not_open" });
});

test("prepareSelectionChange: forkert pulje afvises med 409 selection_wrong_pool", async () => {
  const race = { id: "race1", status: "scheduled", stages_completed: 0, league_division_id: "pool-A" };
  const result = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSelectionSupabase({}), race, teamId: "t1", teamDivisionId: "pool-B", body: {},
  });
  assert.deepEqual(result, { ok: false, status: 409, error: "selection_wrong_pool" });
});

test("prepareSelectionChange: ugyldigt body (rider_ids ikke et array) afvises med 400 selection_invalid_body", async () => {
  const race = { id: "race1", status: "scheduled", stages_completed: 0, league_division_id: "d1" };
  const result = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSelectionSupabase({}), race, teamId: "t1", teamDivisionId: "d1",
    body: { rider_ids: "r1,r2" },
  });
  assert.deepEqual(result, { ok: false, status: 400, error: "selection_invalid_body" });
});

// "for stor trup": SELECTION_SIZE.Class2 = {min:6,max:6} (raceAutopick.js) — 7 ryttere
// overskrider feltstørrelsen.
test("prepareSelectionChange: for stor trup afvises med 400 selection_wrong_size", async () => {
  const teamId = "t1";
  const ids = ["r1", "r2", "r3", "r4", "r5", "r6", "r7"];
  const state = {
    riders: ids.map((id) => ({ id, team_id: teamId, is_academy: false, is_retired: false, firstname: id, lastname: "X" })),
    race_stage_profiles: [], race_entries: [], rider_derived_abilities: [], rider_condition: [],
    seasons: ACTIVE_SEASONS,
  };
  const race = { id: "race1", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: ACTIVE_SEASON_ID };
  const result = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSelectionSupabase(state), race, teamId, teamDivisionId: "d1",
    body: { rider_ids: ids, captain_id: "r1" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
  assert.equal(result.error, "selection_wrong_size");
});

// #6009: et afsluttet loeb har frigivet bindingen, men rytteren har ALLEREDE koert en
// etape paa loebsdag 12, som dette loeb starter paa. Udtagelsen skal afvises.
test("prepareSelectionChange: a race day the rider already rode blocks with 409 selection_rider_bound (#6009)", async () => {
  const teamId = "t1";
  const ids = ["r1", "r2", "r3", "r4", "r5", "r6"];
  const state = {
    riders: ids.map((id) => ({ id, team_id: teamId, is_academy: false, is_retired: false, firstname: id, lastname: "X" })),
    race_stage_profiles: [], race_entries: [], rider_derived_abilities: [], rider_condition: [],
    seasons: ACTIVE_SEASONS,
    race_stage_schedule: [
      { race_id: "race1", stage_number: 1, game_day: 12 },
      { race_id: "race1", stage_number: 2, game_day: 14 },
      { race_id: "done", stage_number: 5, game_day: 12 },
    ],
    race_results: [{ rider_id: "r2", race_id: "done", stage_number: 5, result_type: "stage", races: { season_id: ACTIVE_SEASON_ID, race_type: "stage_race" } }],
  };
  const race = { id: "race1", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: ACTIVE_SEASON_ID };
  const result = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSelectionSupabase(state), race, teamId, teamDivisionId: "d1",
    body: { rider_ids: ids, captain_id: "r1" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.error, "selection_rider_bound");
  assert.deepEqual(result.bound_rider_ids, ["r2"]);
});

// "ukendt rolle": sprint_captain_id peger på en rytter der ikke er i den valgte trup.
test("prepareSelectionChange: rolle-reference uden for truppen afvises med 400 selection_role_not_selected", async () => {
  const teamId = "t1";
  const ids = ["r1", "r2", "r3", "r4", "r5", "r6"];
  const state = {
    riders: [...ids, "r9"].map((id) => ({ id, team_id: teamId, is_academy: false, is_retired: false, firstname: id, lastname: "X" })),
    race_stage_profiles: [], race_entries: [], rider_derived_abilities: [], rider_condition: [],
    seasons: ACTIVE_SEASONS,
  };
  const race = { id: "race1", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: ACTIVE_SEASON_ID };
  const result = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSelectionSupabase(state), race, teamId, teamDivisionId: "d1",
    body: { rider_ids: ids, captain_id: "r1", sprint_captain_id: "r9" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
  assert.equal(result.error, "selection_role_not_selected");
});

// #4534 (regression, live-fund 31/8 — friisisch fjernede sin kaptajn fra en igangværende
// Giro via matrixen): frys-vagten var asymmetrisk (tilføjelse blokeret, fjernelse tilladt
// via #2637-undtagelsen). Nu afvises BEGGE retninger med samme fejlklasse — frivillig
// udtræden findes ikke som mekanik endnu (ejer-beslutning, Discord 31/8 22:21).
test("prepareSelectionChange: frosset løb afviser BÅDE tilføjelse/uændret trup OG ren fjernelse (#4534)", async () => {
  const teamId = "t1";
  const ids = ["r1", "r2", "r3", "r4", "r5", "r6"];
  const state = {
    riders: ids.map((id) => ({ id, team_id: teamId, is_academy: false, is_retired: false, firstname: id, lastname: "X" })),
    race_stage_profiles: [],
    race_entries: ids.map((id) => ({
      race_id: "race1", team_id: teamId, rider_id: id, race_role: id === "r1" ? "captain" : "helper", is_auto_filled: false,
    })),
    rider_derived_abilities: [], rider_condition: [],
  };
  const race = { id: "race1", status: "scheduled", stages_completed: 2, league_division_id: "d1", race_class: "Class2" };

  const blockedAdd = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSelectionSupabase(state), race, teamId, teamDivisionId: "d1",
    body: { rider_ids: ids, captain_id: "r1" }, // uændret trup / tilføjelses-retningen
  });
  assert.deepEqual(blockedAdd, { ok: false, status: 409, error: "selection_race_started" });

  const blockedRemoval = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSelectionSupabase(state), race, teamId, teamDivisionId: "d1",
    body: { rider_ids: ids.slice(0, 4), captain_id: "r1" }, // ægte delmængde — før #4534 slap den igennem
  });
  assert.deepEqual(blockedRemoval, { ok: false, status: 409, error: "selection_race_started" });

  const blockedClear = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSelectionSupabase(state), race, teamId, teamDivisionId: "d1",
    body: { rider_ids: [], captain_id: null }, // tøm hele truppen — den groveste fjernelse
  });
  assert.deepEqual(blockedClear, { ok: false, status: 409, error: "selection_race_started" });
});

// #6959 (BUG): under en motor-pause var etape 1's planlagte start passeret uden at en etape var
// koert. Taktikken var laast, men truppen aaben. Nu laaser truppen paa samme regel.
test("prepareSelectionChange: etape 1's start passeret (pause, ingen koert etape) afviser udtagelsen (#6959)", async () => {
  const teamId = "t1";
  const ids = ["r1", "r2", "r3", "r4", "r5", "r6"];
  const state = {
    riders: ids.map((id) => ({ id, team_id: teamId, is_academy: false, is_retired: false, firstname: id, lastname: "X" })),
    race_stage_profiles: [], race_entries: [], rider_derived_abilities: [], rider_condition: [],
    seasons: ACTIVE_SEASONS,
    race_stage_schedule: [{ race_id: "race1", stage_number: 1, scheduled_at: "2020-01-01T10:00:00Z" }],
  };
  const race = { id: "race1", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: ACTIVE_SEASON_ID };
  const result = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSelectionSupabase(state), race, teamId, teamDivisionId: "d1",
    body: { rider_ids: ids, captain_id: "r1" },
  });
  assert.deepEqual(result, { ok: false, status: 409, error: "selection_race_started" });

  // Flyttes starten ud i fremtiden (planlagt pause), aabner udtagelsen igen.
  state.race_stage_schedule = [{ race_id: "race1", stage_number: 1, scheduled_at: "2999-01-01T10:00:00Z" }];
  const reopened = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSelectionSupabase(state), race, teamId, teamDivisionId: "d1",
    body: { rider_ids: ids, captain_id: "r1" },
  });
  assert.equal(reopened.ok, true);
});

// ── #5405: udtagelse må kun skrives i den AKTIVE sæsons løb ──────────────────────────
//
// Hullet: en pre-oprettet kommende sæsons løb materialiseres med status 'scheduled' og
// stages_completed = 0, dvs. præcis de værdier de øvrige gates accepterer. Var holdets
// nuværende pulje-id tilfældigvis det samme som løbets, kunne en manager gemme en trup i
// næste sæsons løb, så snart de fandtes. Testene nedenfor dækker begge retninger: en aktiv
// sæson opfører sig UÆNDRET, alt andet (inkl. "sæsonen findes ikke") afvises.
test("seasonAllowsSelectionWrites: KUN 'active' tillader skrivning (fail-closed, #5405)", () => {
  assert.equal(seasonAllowsSelectionWrites("active"), true);
  assert.equal(seasonAllowsSelectionWrites("upcoming"), false);
  assert.equal(seasonAllowsSelectionWrites("completed"), false);
  // Fail-closed er hele forskellen fra plannerBoard's teamDivisionKnownForSeason, som er
  // en LÆSE-diskriminator og bevidst fail-open (`status !== "upcoming"` → null/undefined
  // tæller som afgjort). En SKRIVE-gate må aldrig arve den antagelse.
  assert.equal(seasonAllowsSelectionWrites(null), false);
  assert.equal(seasonAllowsSelectionWrites(undefined), false);
  assert.equal(seasonAllowsSelectionWrites(""), false);
});

test("loadRaceSeasonStatus: manglende season_id slår slet ikke op (null → kalderen afviser)", async () => {
  let queried = false;
  const supabase = { from: () => { queried = true; throw new Error("må ikke slå op uden season_id"); } };
  assert.equal(await loadRaceSeasonStatus({ supabase, seasonId: null }), null);
  assert.equal(queried, false);
});

test("loadRaceSeasonStatus: en DB-fejl kaster (degraderer ALDRIG til 'så skriver vi bare')", async () => {
  const supabase = {
    from: () => ({
      select() { return this; },
      eq() { return this; },
      maybeSingle: () => Promise.resolve({ data: null, error: { message: "connection reset" } }),
    }),
  };
  await assert.rejects(
    () => loadRaceSeasonStatus({ supabase, seasonId: "s1" }),
    (err) => /connection reset/.test(err.message)
  );
});

// Aktiv sæson = ingen adfærdsændring. Samme input som "gyldig ændring passerer" ovenfor,
// men her er pointen eksplicit sæsonen: gaten må ikke koste noget i dagens drift.
test("prepareSelectionChange: AKTIV sæson → uændret, udtagelsen passerer som før (#5405)", async () => {
  const teamId = "t1";
  const ids = ["r1", "r2", "r3", "r4", "r5", "r6"];
  const state = {
    riders: ids.map((id) => ({ id, team_id: teamId, is_academy: false, is_retired: false, firstname: id, lastname: "X" })),
    race_stage_profiles: [], race_entries: [], rider_derived_abilities: [], rider_condition: [],
    seasons: [{ id: "s3", status: "active" }, { id: "s4", status: "upcoming" }],
  };
  const race = { id: "race-s3", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: "s3" };
  const result = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSelectionSupabase(state), race, teamId, teamDivisionId: "d1",
    body: { rider_ids: ids, captain_id: "r1" },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.riderIds, ids);
});

// Selve hullet: SAMME hold, SAMME pulje, et løb der er 'scheduled' med 0 kørte etaper —
// kun sæsonen er en anden. Før #5405 blev denne udtagelse gemt.
test("prepareSelectionChange: løb i en KOMMENDE sæson afvises med 409 selection_season_not_active (#5405)", async () => {
  const teamId = "t1";
  const ids = ["r1", "r2", "r3", "r4", "r5", "r6"];
  const state = {
    riders: ids.map((id) => ({ id, team_id: teamId, is_academy: false, is_retired: false, firstname: id, lastname: "X" })),
    race_stage_profiles: [], race_entries: [], rider_derived_abilities: [], rider_condition: [],
    seasons: [{ id: "s3", status: "active" }, { id: "s4", status: "upcoming" }],
  };
  const race = { id: "race-s4", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: "s4" };
  const result = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSelectionSupabase(state), race, teamId, teamDivisionId: "d1",
    body: { rider_ids: ids, captain_id: "r1" },
  });
  assert.deepEqual(result, { ok: false, status: 409, error: "selection_season_not_active" });
});

test("prepareSelectionChange: sæson-rækken findes ikke → afvist (fail-closed, #5405)", async () => {
  const state = {
    riders: [], race_stage_profiles: [], race_entries: [], rider_derived_abilities: [], rider_condition: [],
    seasons: [{ id: "s3", status: "active" }],
  };
  const race = { id: "race-x", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: "s-ukendt" };
  const result = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSelectionSupabase(state), race, teamId: "t1", teamDivisionId: "d1", body: { rider_ids: [], captain_id: null },
  });
  assert.deepEqual(result, { ok: false, status: 409, error: "selection_season_not_active" });
});

test("prepareSelectionChange: løb uden season_id → afvist (fail-closed, #5405)", async () => {
  const state = {
    riders: [], race_stage_profiles: [], race_entries: [], rider_derived_abilities: [], rider_condition: [],
    seasons: [{ id: "s3", status: "active" }],
  };
  const race = { id: "race-x", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2" };
  const result = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSelectionSupabase(state), race, teamId: "t1", teamDivisionId: "d1", body: { rider_ids: [], captain_id: null },
  });
  assert.deepEqual(result, { ok: false, status: 409, error: "selection_season_not_active" });
});

// Afvisningen skal være BILLIG: den ligger efter de rene tjek, men FØR roster-opslagene,
// så et løb i en kommende sæson aldrig koster getSelectionContext's fem forespørgsler.
test("prepareSelectionChange: en kommende sæson afvises UDEN at hente roster/entries (#5405)", async () => {
  const state = {
    riders: [], race_stage_profiles: [], race_entries: [], rider_derived_abilities: [], rider_condition: [],
    seasons: [{ id: "s4", status: "upcoming" }],
  };
  const inner = makeSelectionSupabase(state);
  const tables = [];
  const supabase = { from: (t) => { tables.push(t); return inner.from(t); } };
  const race = { id: "race-s4", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: "s4" };
  const result = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase, race, teamId: "t1", teamDivisionId: "d1", body: { rider_ids: [], captain_id: null },
  });
  assert.equal(result.error, "selection_season_not_active");
  assert.deepEqual(tables, ["seasons"], "kun sæson-opslaget må være kørt");
});

// Bulk-vejen (PUT /races/selection/bulk) genbruger PRÆCIS denne funktion pr. løb, ét ad
// gangen. Denne test kører løkken som ruten gør: løbet i den aktive sæson er lovligt, det
// i den kommende sæson afvises med sin egen kode og kan navngives med sit race_id —
// samme form som enhver anden pr.-løb-afvisning i bulk-passet.
test("prepareSelectionChange: blandet bulk-input — aktivt løb OK, kommende sæsons løb afvist pr. løb (#5405)", async () => {
  const teamId = "t1";
  const ids = ["r1", "r2", "r3", "r4", "r5", "r6"];
  const state = {
    riders: ids.map((id) => ({ id, team_id: teamId, is_academy: false, is_retired: false, firstname: id, lastname: "X" })),
    race_stage_profiles: [], race_entries: [], rider_derived_abilities: [], rider_condition: [],
    seasons: [{ id: "s3", status: "active" }, { id: "s4", status: "upcoming" }],
  };
  const supabase = makeSelectionSupabase(state);
  const races = [
    { id: "race-s3", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: "s3" },
    { id: "race-s4", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: "s4" },
  ];
  const results = [];
  for (const race of races) {
    const r = await prepareSelectionChange({ now: TEST_NOW_6959,
      supabase, race, teamId, teamDivisionId: "d1", body: { rider_ids: ids, captain_id: "r1" },
    });
    results.push({ raceId: race.id, ok: r.ok, error: r.error ?? null, status: r.status ?? null });
  }
  assert.deepEqual(results[0], { raceId: "race-s3", ok: true, error: null, status: null });
  assert.deepEqual(results[1], { raceId: "race-s4", ok: false, error: "selection_season_not_active", status: 409 });
});

// #1146 — saveSelectionBulk: atomisk RPC-kald for HELE batchen. Den ægte alt-eller-intet-
// garanti (advisory-lås + deferred constraint) ligger i SQL-transaktionen (database/2026-
// 08-27-1146-selection-bulk-rpc.sql) og kan ikke udøves uden en live Postgres — disse tests
// dækker JS-kontrakten: ÉT rpc-kald pr. bulk-request (uanset N ændringer, samme "ÉN
// marketWriteLimiter-hit pr. kald"-pointe som ruten), og at en RPC-fejl kaster for HELE
// kaldet (ingen delvis JS-side håndtering der kunne skjule et delvist resultat).
test("saveSelectionBulk: bygger replace_race_selection_bulk-kaldet med p_team_id/p_changes/p_auto_releases", async () => {
  let rpcArgs = null;
  const supabase = { rpc: (name, args) => { rpcArgs = { name, args }; return Promise.resolve({ error: null }); } };
  const changes = [{ race_id: "race1", rider_ids: ["r1", "r2"], roles: ["captain", "helper"] }];
  const autoReleases = [{ race_id: "race9", rider_id: "r5" }];
  await saveSelectionBulk({ supabase, teamId: "t1", changes, autoReleases });
  assert.equal(rpcArgs.name, "replace_race_selection_bulk");
  assert.equal(rpcArgs.args.p_team_id, "t1");
  assert.deepEqual(rpcArgs.args.p_changes, changes);
  assert.deepEqual(rpcArgs.args.p_auto_releases, autoReleases);
});

test("saveSelectionBulk: autoReleases er valgfri (default tomt array)", async () => {
  let rpcArgs = null;
  const supabase = { rpc: (name, args) => { rpcArgs = { name, args }; return Promise.resolve({ error: null }); } };
  await saveSelectionBulk({ supabase, teamId: "t1", changes: [] });
  assert.deepEqual(rpcArgs.args.p_auto_releases, []);
});

test("saveSelectionBulk: ÉT RPC-kald for HELE batchen uanset antal ændringer (atomicitet + cap-pointe, #1146)", async () => {
  let callCount = 0;
  const supabase = { rpc: () => { callCount += 1; return Promise.resolve({ error: null }); } };
  const changes = [
    { race_id: "race1", rider_ids: ["r1"], roles: ["captain"] },
    { race_id: "race2", rider_ids: ["r2"], roles: ["captain"] },
    { race_id: "race3", rider_ids: ["r3"], roles: ["captain"] },
  ];
  await saveSelectionBulk({ supabase, teamId: "t1", changes });
  assert.equal(callCount, 1, "N ændringer skal blive til ÉT RPC-kald, ikke N separate skrivninger");
});

test("saveSelectionBulk: en fejl midt i batchen kaster for HELE kaldet (ingen delvis JS-håndtering)", async () => {
  const supabase = { rpc: () => Promise.resolve({ error: { code: "XX000", message: "constraint violation mid-batch" } }) };
  const changes = [
    { race_id: "race1", rider_ids: ["r1"], roles: ["captain"] },
    { race_id: "race2", rider_ids: ["r2"], roles: ["captain"] },
  ];
  await assert.rejects(() => saveSelectionBulk({ supabase, teamId: "t1", changes }));
});

test("saveSelectionBulk: rå 23505 fra no_rider_double_booking_day klassificeres som selection_rider_bound", async () => {
  const supabase = { rpc: () => Promise.resolve({ error: {
    code: "23505",
    message: 'duplicate key value violates unique constraint "no_rider_double_booking_day"',
  } }) };
  await assert.rejects(
    () => saveSelectionBulk({ supabase, teamId: "t1", changes: [{ race_id: "race1", rider_ids: [], roles: [] }] }),
    (err) => err.code === "selection_rider_bound"
  );
});

test("saveSelectionBulk: en URELATERET RPC-fejl får IKKE selection_rider_bound-koden", async () => {
  const supabase = { rpc: () => Promise.resolve({ error: { code: "XX000", message: "connection reset" } }) };
  await assert.rejects(
    () => saveSelectionBulk({ supabase, teamId: "t1", changes: [{ race_id: "race1", rider_ids: [], roles: [] }] }),
    (err) => err.code === undefined && /connection reset/.test(err.message)
  );
});

// #4310-refutation FUND 1 (SQL-niveau forward-guard i replace_race_selection_bulk):
// RPC'ens egen 'selection_race_started'-fejl (TOCTOU-backstop mod et løb der blev
// frosset/afsluttet MELLEM app-lagets prepareSelectionChange og transaktionens commit)
// skal klassificeres med samme fejlkode som prepareSelectionChange bruger for den
// almindelige sti, så api.js kan svare 409 ens uanset hvilket lag der fangede det.
test("saveSelectionBulk: rå 'selection_race_started' fra RPC'ens forward-guard klassificeres korrekt (#4310 FUND 1)", async () => {
  const supabase = { rpc: () => Promise.resolve({ error: {
    code: "check_violation",
    message: "selection_race_started",
  } }) };
  await assert.rejects(
    () => saveSelectionBulk({ supabase, teamId: "t1", changes: [{ race_id: "race1", rider_ids: ["r1"], roles: ["captain"] }] }),
    (err) => err.code === "selection_race_started"
  );
});

// CodeRabbit-review af PR #4316: forward-guarden har TO regler, men kun den ene fejlkode var
// mappet. Et løb der blev FINALISERET (status <> 'scheduled') i TOCTOU-vinduet gav
// err.code = undefined, så api.js's catch faldt igennem til 500 + Sentry-alarm i stedet for
// den 409 de tre øvrige call-sites allerede svarer for præcis den tilstand.
test("saveSelectionBulk: rå 'selection_race_not_open' fra RPC'ens forward-guard klassificeres korrekt", async () => {
  const supabase = { rpc: () => Promise.resolve({ error: {
    code: "check_violation",
    message: "selection_race_not_open",
  } }) };
  await assert.rejects(
    () => saveSelectionBulk({ supabase, teamId: "t1", changes: [{ race_id: "race1", rider_ids: ["r1"], roles: ["captain"] }] }),
    (err) => err.code === "selection_race_not_open"
  );
});

// #4310-refutation FUND 3: classifyBulkSelectionConflicts er den rene funktion der GØR en
// swap mellem to (eller flere) celler i SAMME bulk-kald rækkefølge-uafhængig — udtrukket af
// PUT /races/selection/bulk (api.js), hvor den tidligere lå inline og kun var dækket af
// kildetekst-regex (0% reel adfærdsdækning, jf. #4310's verdict). Testene nedenfor beviser
// selve egenskaben: resultatet for et givet race afhænger KUN af mængden af ændringer i
// batchen, ikke af deres rækkefølge i `changes`-arrayet.
const win = (start, end) => ({ start, end, days: Array.from({ length: end - start + 1 }, (_, i) => start + i) });

test("classifyBulkSelectionConflicts: 2-vejs swap (rytter flyttes fra race A til race B) er rækkefølge-uafhængig — begge 'clear'", () => {
  const a = { raceId: "A", riderIds: [], window: win(1, 3) };
  const b = { raceId: "B", riderIds: ["r1"], window: win(2, 4) }; // overlapper A, men A har IKKE r1 længere
  for (const changes of [[a, b], [b, a]]) {
    const results = classifyBulkSelectionConflicts({ changes, otherRacesByRace: new Map() });
    const byRace = new Map(results.map((r) => [r.race_id, r]));
    assert.equal(byRace.get("A").kind, "clear", `A skal være clear (rækkefølge: ${changes.map((c) => c.raceId)})`);
    assert.equal(byRace.get("B").kind, "clear", `B skal være clear (rækkefølge: ${changes.map((c) => c.raceId)})`);
  }
});

test("classifyBulkSelectionConflicts: 3-vejs rotation (r1: A→B, r2: B→C, r3: C→A, alle vinduer overlapper) er rækkefølge-uafhængig — alle 'clear'", () => {
  const a = { raceId: "A", riderIds: ["r3"], window: win(1, 5) }; // A afgiver r1, modtager r3 (fra C)
  const b = { raceId: "B", riderIds: ["r1"], window: win(1, 5) }; // B afgiver r2, modtager r1 (fra A)
  const c = { raceId: "C", riderIds: ["r2"], window: win(1, 5) }; // C afgiver r3, modtager r2 (fra B)
  const permutations = [[a, b, c], [c, b, a], [b, a, c], [c, a, b]];
  for (const changes of permutations) {
    const results = classifyBulkSelectionConflicts({ changes, otherRacesByRace: new Map() });
    for (const r of results) {
      assert.equal(r.kind, "clear", `${r.race_id} skal være clear (rækkefølge: ${changes.map((c) => c.raceId)})`);
    }
  }
});

test("classifyBulkSelectionConflicts: ÆGTE peer-konflikt (samme rytter ønsket i to overlappende races i SAMME batch) blokerer altid, uanset rækkefølge", () => {
  const a = { raceId: "A", riderIds: ["r1"], window: win(1, 3) };
  const b = { raceId: "B", riderIds: ["r1"], window: win(2, 4) }; // overlapper A, BEGGE vil have r1 → ægte kollision
  for (const changes of [[a, b], [b, a]]) {
    const results = classifyBulkSelectionConflicts({ changes, otherRacesByRace: new Map() });
    const byRace = new Map(results.map((r) => [r.race_id, r]));
    assert.equal(byRace.get("A").kind, "peer_conflict");
    assert.equal(byRace.get("B").kind, "peer_conflict");
    assert.deepEqual(byRace.get("A").conflicts, [{ rider_id: "r1", race_id: "A", conflict_race_id: "B" }]);
    assert.deepEqual(byRace.get("B").conflicts, [{ rider_id: "r1", race_id: "B", conflict_race_id: "A" }]);
  }
});

test("classifyBulkSelectionConflicts: IKKE-overlappende vinduer med samme rytter i to races er IKKE en konflikt", () => {
  const a = { raceId: "A", riderIds: ["r1"], window: win(1, 3) };
  const b = { raceId: "B", riderIds: ["r1"], window: win(10, 12) }; // samme rytter, men ingen dag-overlap
  const results = classifyBulkSelectionConflicts({ changes: [a, b], otherRacesByRace: new Map() });
  for (const r of results) assert.equal(r.kind, "clear");
});

test("classifyBulkSelectionConflicts: DB-konflikt (mod et løb UDENFOR batchen) klassificeres som db_conflict, ikke peer_conflict", () => {
  const a = { raceId: "A", riderIds: ["r1", "r2"], window: win(1, 3) };
  const otherRacesByRace = new Map([
    ["A", [{ raceId: "Z", window: win(2, 5), riderIds: ["r1"] }]], // Z er UDENFOR batchen
  ]);
  const [result] = classifyBulkSelectionConflicts({ changes: [a], otherRacesByRace });
  assert.equal(result.kind, "db_conflict");
  assert.deepEqual(result.boundRiderIds, ["r1"]);
});

test("classifyBulkSelectionConflicts: peer-konflikt tjekkes FØR DB-konflikt (samme rytter rammer begge slags samtidig)", () => {
  const a = { raceId: "A", riderIds: ["r1"], window: win(1, 3) };
  const b = { raceId: "B", riderIds: ["r1"], window: win(1, 3) }; // peer-kollision på r1
  const otherRacesByRace = new Map([
    ["A", [{ raceId: "Z", window: win(1, 3), riderIds: ["r1"] }]], // ville OGSÅ være en db-konflikt
  ]);
  const [resultA] = classifyBulkSelectionConflicts({ changes: [a, b], otherRacesByRace });
  assert.equal(resultA.kind, "peer_conflict", "peer-konflikten skal vinde (blokerende under alle omstændigheder)");
});

// Rod B (#1800/#1742): getSelectionContext må kun vise/tælle løbs-berettigede ryttere.
// Mock-supabase: thenable builder pr. tabel; eq/in/or/is registreres så riders-queriet
// kan respektere is_academy-/pending_team_id-filtrene (akademi/under-handel ekskluderes
// fra rosteren).
function makeSelectionSupabase(state) {
  function from(table) {
    const f = { eqs: {}, ins: {}, is: {} };
    const b = {
      select() { return b; },
      eq(col, val) { f.eqs[col] = val; return b; },
      in(col, vals) { f.ins[col] = vals; return b; },
      or() { f.orRetired = true; return b; },
      // #6009: koert-loebsdag-opslaget; spaend-filtret sker i den rene funktion.
      neq() { return b; },
      gte() { return b; },
      lte() { return b; },
      is(col, val) { f.is[col] = val; return b; },
      order() { return b; },
      // #6959: race_stage_schedule-opslaget (loadFirstStageStarts) pagineres via fetchAllRows.
      range() { return b; },
      // #5405: sæson-opslaget (loadRaceSeasonStatus) er det eneste .maybeSingle() i
      // raceSelection.js. Stubben spejler PostgREST: ingen række → { data: null }, ikke
      // en fejl — så testen for "sæsonen findes ikke" rammer den ægte fail-closed-sti.
      maybeSingle() {
        return b.then((res) => ({ data: res.data?.[0] ?? null, error: res.error }));
      },
      then(resolve, reject) {
        let rows = state[table] || [];
        if (table === "seasons") {
          rows = rows.filter((s) => f.eqs.id === undefined || s.id === f.eqs.id);
        } else if (table === "riders") {
          rows = rows.filter((r) =>
            (f.eqs.team_id === undefined || r.team_id === f.eqs.team_id) &&
            (f.eqs.is_academy === undefined || r.is_academy === f.eqs.is_academy) &&
            (!f.orRetired || r.is_retired == null || r.is_retired === false) &&
            (f.is.pending_team_id === undefined || (r.pending_team_id ?? null) === f.is.pending_team_id)
          );
        } else if (f.eqs.race_id !== undefined) {
          rows = rows.filter((r) => r.race_id === f.eqs.race_id && (f.eqs.team_id === undefined || r.team_id === f.eqs.team_id));
        } else if (f.ins.rider_id) {
          rows = rows.filter((r) => f.ins.rider_id.includes(r.rider_id));
        }
        return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      },
    };
    return b;
  }
  return { from };
}

test("getSelectionContext: ghost-entries (akademi/off-roster) udelades fra selection + counts", async () => {
  const teamId = "t1";
  const state = {
    riders: [
      ...["r1", "r2", "r3", "r4", "r5"].map((id) => ({ id, team_id: teamId, is_academy: false, is_retired: false, firstname: id, lastname: "X" })),
      { id: "academy", team_id: teamId, is_academy: true, is_retired: false, firstname: "A", lastname: "Cad" },
    ],
    race_stage_profiles: [{ race_id: "race1", stage_number: 1, profile_type: "flat", demand_vector: { sprint: 0.8 } }],
    race_entries: [
      ...["r1", "r2", "r3", "r4", "r5"].map((id) => ({ race_id: "race1", team_id: teamId, rider_id: id, race_role: id === "r1" ? "captain" : "helper", is_auto_filled: false })),
      { race_id: "race1", team_id: teamId, rider_id: "academy", race_role: "helper", is_auto_filled: false }, // ghost: udtaget før akademi-status
    ],
    rider_derived_abilities: ["r1", "r2", "r3", "r4", "r5"].map((id) => ({ rider_id: id, climbing: 50, sprint: 50, aggression: 40 })),
    rider_condition: [],
  };
  const supabase = makeSelectionSupabase(state);
  const ctx = await getSelectionContext({ supabase, race: { id: "race1", race_class: "Class2" }, teamId });
  assert.ok(!ctx.selection.rider_ids.includes("academy"), "akademi-ghost udeladt af selection");
  assert.equal(ctx.selection.rider_ids.length, 5, "kun de 5 gyldige tæller (ærlig count)");
  assert.ok(!ctx.riders.some((r) => r.id === "academy"), "akademirytter ikke i rosteren");
});

// #2579: en rytter der er SOLGT, men hvis holdskifte er parkeret (pending_team_id)
// pga. et aktivt etapeløb hos sælger (#1995), må ikke kunne tilføjes en NY udtagelse
// hos sælgeren — team_id peger stadig på sælger i den periode, så uden dette filter
// ville han fremstå som en helt almindelig rosterrytter for et andet, ikke-låst løb.
// #4119 aendrer kontrakten her: den solgte rytter er MED i ctx.riders (han koerer
// stadig for saelgeren og skal staa i truppen), men baerer outgoing=true, saa
// prepareSelectionChange/UI'et naegter at udtage ham til et NYT loeb. Foer forsvandt
// han helt — to spillere troede de havde mistet en rytter midt i et loeb.
test("getSelectionContext: rytter med pending_team_id (solgt, afventer flush) staar i truppen som outgoing, men er ikke valgbar til en NY udtagelse", async () => {
  const teamId = "seller";
  const state = {
    riders: [
      ...["r1", "r2", "r3", "r4", "r5"].map((id) => ({ id, team_id: teamId, is_academy: false, is_retired: false, firstname: id, lastname: "X" })),
      // Solgt til "buyer" — team_id er stadig sælger (aktivt etapeløb parkerer flytningen).
      { id: "sold-pending", team_id: teamId, pending_team_id: "buyer", is_academy: false, is_retired: false, firstname: "Sold", lastname: "Pending" },
    ],
    race_stage_profiles: [{ race_id: "race2", stage_number: 1, profile_type: "flat", demand_vector: { sprint: 0.8 } }],
    // Ingen committede entries for "race2" endnu — vi tester at han ikke KAN vælges,
    // ikke at en eksisterende entry fjernes (det dækkes af clearFutureRaceEntriesSafe
    // ved transfer-bekræftelse).
    race_entries: [],
    rider_derived_abilities: ["r1", "r2", "r3", "r4", "r5"].map((id) => ({ rider_id: id, climbing: 50, sprint: 50, aggression: 40 })),
    rider_condition: [],
  };
  const supabase = makeSelectionSupabase(state);
  const ctx = await getSelectionContext({ supabase, race: { id: "race2", race_class: "Class2" }, teamId });
  const sold = ctx.riders.find((r) => r.id === "sold-pending");
  assert.ok(sold, "#4119: solgt-men-parkeret rytter SKAL stå i truppen — han kører stadig for dette hold");
  assert.equal(sold.outgoing, true, "han skal være markeret udgående, så UI'et kan sige hvorfor");
  assert.equal(ctx.riders.length, 6, "alle 6 vises");
  // Men han er ikke ledig: availableCount er den samme som før fixet.
  assert.equal(ctx.availableCount, 5, "en udgående rytter tæller ikke som ledig til nye løb");
  for (const r of ctx.riders) {
    if (r.id !== "sold-pending") assert.equal(r.outgoing, false, `${r.id} er ikke udgående`);
  }
});

// #4119/#2579: gaten mod at UDTAGE ham er flyttet fra synlighed til outgoing-flaget.
// Denne test vogter at flytningen ikke gjorde ham valgbar.
test("prepareSelectionChange: en udgående rytter kan ikke udtages til et nyt løb (#4119, bevarer #2579)", async () => {
  const teamId = "seller";
  const state = {
    riders: [
      ...["r1", "r2", "r3", "r4", "r5"].map((id) => ({ id, team_id: teamId, is_academy: false, is_retired: false, firstname: id, lastname: "X" })),
      { id: "sold-pending", team_id: teamId, pending_team_id: "buyer", is_academy: false, is_retired: false, firstname: "Sold", lastname: "Pending" },
    ],
    race_stage_profiles: [{ race_id: "race2", stage_number: 1, profile_type: "flat", demand_vector: { sprint: 0.8 } }],
    race_entries: [],
    rider_derived_abilities: ["r1", "r2", "r3", "r4", "r5"].map((id) => ({ rider_id: id, climbing: 50, sprint: 50, aggression: 40 })),
    rider_condition: [],
    seasons: ACTIVE_SEASONS,
  };
  const supabase = makeSelectionSupabase(state);
  const race = { id: "race2", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: ACTIVE_SEASON_ID };
  const out = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase, race, teamId, teamDivisionId: "d1",
    body: { rider_ids: ["r1", "sold-pending"], captain_id: "r1" },
  });
  assert.equal(out.ok, false, "udtagelsen skal afvises");
  assert.equal(out.error, "selection_rider_not_on_team");
});

// #2376: getSelectionContext skal surface free_role_ids (array — flere ryttere kan dele rollen).
test("getSelectionContext: selection.free_role_ids samler ALLE free_role-entries", async () => {
  const teamId = "t1";
  const state = {
    riders: ["r1", "r2", "r3", "r4"].map((id) => ({ id, team_id: teamId, is_academy: false, is_retired: false, firstname: id, lastname: "X" })),
    race_stage_profiles: [{ race_id: "race1", stage_number: 1, profile_type: "flat", demand_vector: { sprint: 0.8 } }],
    race_entries: [
      { race_id: "race1", team_id: teamId, rider_id: "r1", race_role: "captain", is_auto_filled: false },
      { race_id: "race1", team_id: teamId, rider_id: "r2", race_role: "free_role", is_auto_filled: false },
      { race_id: "race1", team_id: teamId, rider_id: "r3", race_role: "free_role", is_auto_filled: false },
      { race_id: "race1", team_id: teamId, rider_id: "r4", race_role: "helper", is_auto_filled: false },
    ],
    rider_derived_abilities: [],
    rider_condition: [],
  };
  const supabase = makeSelectionSupabase(state);
  const ctx = await getSelectionContext({ supabase, race: { id: "race1", race_class: "Class2" }, teamId });
  assert.deepEqual(ctx.selection.free_role_ids, ["r2", "r3"]);
  assert.equal(ctx.selection.captain_id, "r1");
});

// #3041: selection.manual_rider_ids skal kun indeholde de MANUELT udtagne (ikke
// auto-filled) — bruges af distribution-endpointet til at bygge binding-map'et, så et
// auto-pick ikke gråner rytteren for et andet overlappende løb (viger ved gem, #2637).
test("getSelectionContext: selection.manual_rider_ids indeholder kun ikke-auto-filled entries", async () => {
  const teamId = "t1";
  const state = {
    riders: ["r1", "r2", "r3"].map((id) => ({ id, team_id: teamId, is_academy: false, is_retired: false, firstname: id, lastname: "X" })),
    race_stage_profiles: [{ race_id: "race1", stage_number: 1, profile_type: "flat", demand_vector: { sprint: 0.8 } }],
    race_entries: [
      { race_id: "race1", team_id: teamId, rider_id: "r1", race_role: "captain", is_auto_filled: false }, // manuel
      { race_id: "race1", team_id: teamId, rider_id: "r2", race_role: "helper", is_auto_filled: true }, // auto
      { race_id: "race1", team_id: teamId, rider_id: "r3", race_role: "helper", is_auto_filled: true }, // auto
    ],
    rider_derived_abilities: [],
    rider_condition: [],
  };
  const supabase = makeSelectionSupabase(state);
  const ctx = await getSelectionContext({ supabase, race: { id: "race1", race_class: "Class2" }, teamId });
  assert.deepEqual(ctx.selection.rider_ids.sort(), ["r1", "r2", "r3"], "rider_ids forbliver ALT (auto+manuelt)");
  assert.deepEqual(ctx.selection.manual_rider_ids, ["r1"], "manual_rider_ids kun den manuelle");
});

// #4701 (ejer-bekræftet 2/9, Discord @jaxx_38086_92839): en skadet rytter skal kunne
// udtages til et løb der STARTER EFTER skaden er udløbet — gaten spurgte fejlagtigt
// på skadesstatus "nu" i stedet for på løbets egen scheduled_for. Dato-aritmetik sker
// relativt til den ægte "i dag" (copenhagenDateString), så testen aldrig bliver
// tidsafhængig/flaky, uanset hvornår suiten kører.
test("getSelectionContext: skadet rytter (til i dag+1) ER valgbar til et løb der starter i dag+2 (efter skaden er udløbet)", async () => {
  const teamId = "t1";
  const today = copenhagenDateString();
  const todayNoonUtc = new Date(`${today}T12:00:00Z`).getTime();
  const plusDays = (n) => copenhagenDateString(new Date(todayNoonUtc + n * 86400000));
  const injuredUntilStr = plusDays(1); // stadig skadet "i dag"
  const raceScheduledFor = new Date(todayNoonUtc + 2 * 86400000).toISOString(); // i dag+2

  const state = {
    riders: [{ id: "r1", team_id: teamId, is_academy: false, is_retired: false, firstname: "R", lastname: "One" }],
    race_stage_profiles: [{ race_id: "race1", stage_number: 1, profile_type: "flat", demand_vector: { sprint: 0.8 } }],
    race_entries: [],
    rider_derived_abilities: [{ rider_id: "r1", climbing: 50, sprint: 50, aggression: 40 }],
    rider_condition: [{ rider_id: "r1", form: 60, fatigue: 10, injured_until: injuredUntilStr }],
  };
  const supabase = makeSelectionSupabase(state);
  const ctx = await getSelectionContext({
    supabase, race: { id: "race1", race_class: "Class2", scheduled_for: raceScheduledFor }, teamId,
  });
  const r1 = ctx.riders.find((r) => r.id === "r1");
  assert.equal(r1.injured, false, "løbet starter EFTER skaden er udløbet → ikke skadet for DETTE løb");
  assert.equal(ctx.availableCount, 1, "tæller med i den ledige trup");

  const validated = validateSelection({
    riderIds: ["r1"], captainId: "r1", sprintCaptainId: null, hunterId: null, freeRoleIds: [],
    teamRiderIds: new Set(ctx.riders.map((r) => r.id)),
    injuredRiderIds: new Set(ctx.riders.filter((r) => r.injured).map((r) => r.id)),
    sizeRule: ctx.size,
  });
  assert.ok(validated.ok, "udtagelsen skal kunne gemmes — ingen selection_rider_injured");
});

test("getSelectionContext: samme skadede rytter ER STADIG afvist for et løb der starter i dag+1 (inden for skadesperioden)", async () => {
  const teamId = "t1";
  const today = copenhagenDateString();
  const todayNoonUtc = new Date(`${today}T12:00:00Z`).getTime();
  const injuredUntilStr = copenhagenDateString(new Date(todayNoonUtc + 3 * 86400000)); // skadet 3 dage ude
  const raceScheduledFor = new Date(todayNoonUtc + 1 * 86400000).toISOString(); // i dag+1, stadig inden for skaden

  const state = {
    riders: [{ id: "r1", team_id: teamId, is_academy: false, is_retired: false, firstname: "R", lastname: "One" }],
    race_stage_profiles: [{ race_id: "race1", stage_number: 1, profile_type: "flat", demand_vector: { sprint: 0.8 } }],
    race_entries: [],
    rider_derived_abilities: [{ rider_id: "r1", climbing: 50, sprint: 50, aggression: 40 }],
    rider_condition: [{ rider_id: "r1", form: 60, fatigue: 10, injured_until: injuredUntilStr }],
  };
  const supabase = makeSelectionSupabase(state);
  const ctx = await getSelectionContext({
    supabase, race: { id: "race1", race_class: "Class2", scheduled_for: raceScheduledFor }, teamId,
  });
  const r1 = ctx.riders.find((r) => r.id === "r1");
  assert.equal(r1.injured, true, "løbet starter INDEN skaden er udløbet → stadig skadet for DETTE løb");

  const validated = validateSelection({
    riderIds: ["r1"], captainId: "r1", sprintCaptainId: null, hunterId: null, freeRoleIds: [],
    teamRiderIds: new Set(ctx.riders.map((r) => r.id)),
    injuredRiderIds: new Set(ctx.riders.filter((r) => r.injured).map((r) => r.id)),
    sizeRule: ctx.size,
  });
  assert.ok(!validated.ok && validated.errors.includes("selection_rider_injured"));
});

// S4: per-etape rute-match — buildRiderRows mapper evner+profiler til riderRows.
test("buildRiderRows: hver rytter får stageSuitability-array (længde = antal etaper)", () => {
  const stages = [
    { stage_number: 1, profile_type: "flat", demand_vector: { sprint: 0.8, randomness: 0.5 } },
    { stage_number: 2, profile_type: "mountain", demand_vector: { climbing: 0.9, randomness: 0.4 } },
  ];
  const riders = [{ id: "r1", firstname: "A", lastname: "B", primary_type: "climber", secondary_type: null }];
  const abilityByRider = new Map([["r1", { climbing: 90, sprint: 20, aggression: 73, tactics: 55 }]]);
  const conditionByRider = new Map([["r1", { form: 60, fatigue: 10, injured_until: null }]]);
  const rows = buildRiderRows({ riders, stages, abilityByRider, conditionByRider, todayStr: "2026-06-25" });
  assert.equal(rows[0].stageSuitability.length, 2);
  assert.ok(rows[0].stageSuitability[1] > rows[0].stageSuitability[0]); // klatrer: bjerg > flad
  assert.equal(typeof rows[0].suitability, "number"); // løb-snit bevaret
  assert.equal(rows[0].aggression, 73); // S5: aggression surfaced til jæger-rangering
  assert.equal(rows[0].tactics, 55); // #3115: tactics surfaced til selectionDrivers-bånd
  // #3809: abilities-objektet indeholder ALLE 15 evne-nøgler, ikke kun de fire
  // testede — manglende kolonner (fx climbing er sat, sprint er sat, resten
  // mangler i mock'en) skal falde tilbage til null pr. nøgle, ikke undefined/kastet.
  assert.equal(rows[0].abilities.climbing, 90);
  assert.equal(rows[0].abilities.sprint, 20);
  assert.equal(rows[0].abilities.tactics, 55);
  assert.equal(rows[0].abilities.punch, null); // ikke sat i mock'en → null, ikke undefined
});

test("buildRiderRows: ingen evner → suitability null + stageSuitability null", () => {
  const stages = [{ stage_number: 1, profile_type: "flat", demand_vector: { sprint: 0.8 } }];
  const rows = buildRiderRows({
    riders: [{ id: "r1", firstname: "A", lastname: "B" }],
    stages, abilityByRider: new Map(), conditionByRider: new Map(), todayStr: "2026-06-25",
  });
  assert.equal(rows[0].suitability, null);
  assert.equal(rows[0].stageSuitability, null);
  assert.equal(rows[0].aggression, null); // ingen evner → aggression null
  assert.equal(rows[0].tactics, null); // ingen evner → tactics null
  assert.equal(rows[0].abilities, null); // #3809: ingen evner → hele abilities-objektet null
});

// ── #5645 (Y4): trup-bevidst udtagelses-kontekst ──────────────────────────────
// Egen stub: filtrerer riders på ALLE .eq-kolonner (også squad), så trup-leddet testes.
function makeSquadSelectionSupabase(state) {
  function from(table) {
    const f = { eqs: {}, is: {} };
    const b = {
      select() { return b; },
      eq(col, val) { f.eqs[col] = val; return b; },
      in() { return b; },
      or() { return b; },
      is(col, val) { f.is[col] = val; return b; },
      order() { return b; },
      range() { return b; }, // #6959: schedule-opslaget pagineres
      maybeSingle() { return b.then((res) => ({ data: res.data?.[0] ?? null, error: res.error })); },
      then(resolve, reject) {
        let rows = state[table] || [];
        if (table === "riders" || table === "seasons") {
          rows = rows.filter((r) => Object.entries(f.eqs).every(([col, val]) => (r[col] ?? "senior") === val || r[col] === val));
        } else {
          rows = [];
        }
        return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      },
    };
    return b;
  }
  return { from };
}

function squadSelectionState() {
  const rider = (id, squad, birthdate = null) => ({
    id, team_id: "t1", squad, is_academy: squad !== "senior", is_retired: false, firstname: id, lastname: "X", birthdate,
  });
  return {
    seasons: [{ id: ACTIVE_SEASON_ID, status: "active", number: 4 }], // referenceår 2029
    riders: [
      rider("s1", "senior"), rider("s2", "senior"),
      rider("u1", "u23", "2008-04-01"), rider("u2", "u23", "2008-04-01"), // #6964: sæsonalder 21
      rider("j16", "junior", "2013-04-01"), rider("j17", "junior", "2012-04-01"),
    ],
  };
}

test("#5645 prepareSelectionChange: U23-løb uden holdets U23-pulje afvises med selection_wrong_pool", async () => {
  const race = { id: "raceU", status: "scheduled", stages_completed: 0, league_division_id: "u23-pool", squad: "u23", season_id: ACTIVE_SEASON_ID };
  // Kun seniorpuljen kendt (sådan kalder api.js i dag) → fejl lukket.
  const withoutTeam = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSquadSelectionSupabase(squadSelectionState()), race, teamId: "t1", teamDivisionId: "u23-pool", body: {},
  });
  assert.deepEqual(withoutTeam, { ok: false, status: 409, error: "selection_wrong_pool" });
  const otherPool = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSquadSelectionSupabase(squadSelectionState()), race, teamId: "t1", teamDivisionId: "d1",
    team: { league_division_id: "d1", u23_league_division_id: "u23-other" }, body: {},
  });
  assert.deepEqual(otherPool, { ok: false, status: 409, error: "selection_wrong_pool" });
});

test("#5645 prepareSelectionChange: U23-løb i holdets U23-pulje ser kun U23-ryttere", async () => {
  const race = { id: "raceU", status: "scheduled", stages_completed: 0, league_division_id: "u23-pool", squad: "u23", race_class: "Class2", season_id: ACTIVE_SEASON_ID };
  const team = { league_division_id: "d1", u23_league_division_id: "u23-pool" };
  const ok = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSquadSelectionSupabase(squadSelectionState()), race, teamId: "t1", teamDivisionId: "d1", team,
    body: { rider_ids: ["u1", "u2"], captain_id: "u1" },
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.ctx.riders.map((r) => r.id).sort(), ["u1", "u2"]);
  const senior = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSquadSelectionSupabase(squadSelectionState()), race, teamId: "t1", teamDivisionId: "d1", team,
    body: { rider_ids: ["s1"], captain_id: "s1" },
  });
  assert.equal(senior.ok, false, "en senior kan ikke udtages til et U23-løb");
  assert.equal(senior.error, "selection_rider_not_on_team");
});

test("#5645 prepareSelectionChange: seniorløb bruger teamDivisionId præcis som før, også med team", async () => {
  const race = { id: "raceS", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: ACTIVE_SEASON_ID };
  const res = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase: makeSquadSelectionSupabase(squadSelectionState()), race, teamId: "t1", teamDivisionId: "d1",
    team: { league_division_id: "d1", u23_league_division_id: "u23-pool" }, body: { rider_ids: ["s1"], captain_id: "s1" },
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.ctx.riders.map((r) => r.id).sort(), ["s1", "s2"]);
});

test("#5645 (ejer 24/9): getSelectionContext: juniorløb viser alle juniorer, også 16-årige", async () => {
  const race = { id: "raceJ", status: "scheduled", league_division_id: "j-pool", squad: "junior", race_class: "Class2", season_id: ACTIVE_SEASON_ID };
  const ctx = await getSelectionContext({ supabase: makeSquadSelectionSupabase(squadSelectionState()), race, teamId: "t1" });
  assert.deepEqual(ctx.riders.map((r) => r.id).sort(), ["j16", "j17"]);
});

// #5843 (ejer-regel 28/9, bindende): senior-, U23- og juniorløb bruger KUN ryttere
// fra løbets egen trup. prepareSelectionChange bærer GET/PUT/bulk (api.js), så
// matrixen dækker alle gem-veje.
test("#5843 prepareSelectionChange: 3×3-matrix — kun løbets egen trup kan udtages", async () => {
  const team = { league_division_id: "d1", u23_league_division_id: "u23-pool", junior_league_division_id: "j-pool" };
  const races = {
    senior: { id: "raceS", league_division_id: "d1" },
    u23: { id: "raceU", league_division_id: "u23-pool", squad: "u23" },
    junior: { id: "raceJ", league_division_id: "j-pool", squad: "junior" },
  };
  const riderOf = { senior: "s1", u23: "u1", junior: "j17" };
  for (const [raceSquad, r] of Object.entries(races)) {
    const race = { ...r, status: "scheduled", stages_completed: 0, race_class: "Class2", season_id: ACTIVE_SEASON_ID };
    for (const [riderSquad, riderId] of Object.entries(riderOf)) {
      const res = await prepareSelectionChange({ now: TEST_NOW_6959,
        supabase: makeSquadSelectionSupabase(squadSelectionState()), race, teamId: "t1", teamDivisionId: "d1", team,
        body: { rider_ids: [riderId], captain_id: riderId },
      });
      if (raceSquad === riderSquad) {
        assert.equal(res.ok, true, `${riderSquad}-rytter i ${raceSquad}-løb skal kunne gemmes`);
      } else {
        assert.equal(res.ok, false, `${riderSquad}-rytter må ikke i et ${raceSquad}-løb`);
        assert.equal(res.error, "selection_rider_not_on_team");
      }
    }
  }
});

// #6964 (ejer 20/10): alder afgør ungdomsløb. Sæson 4 = referenceår 2029:
// junior ≤ 18 (født ≥ 2011), U23 ≤ 22 (født ≥ 2007).
function ageGateState() {
  const state = squadSelectionState();
  const rider = (id, squad, birthdate) => ({
    id, team_id: "t1", squad, is_academy: true, is_retired: false, firstname: id, lastname: "X", birthdate,
  });
  state.riders.push(
    rider("j19", "junior", "2010-06-01"),   // 19 på juniorholdet ("afventer oprykning")
    rider("j18", "junior", "2011-12-31"),   // 18 = grænsen
    rider("u23old", "u23", "2006-06-01"),   // 23 på U23-holdet
    rider("u23jun", "u23", "2012-06-01"),   // 17, flyttet op på U23-holdet
  );
  return state;
}
const ageTeam = { league_division_id: "d1", u23_league_division_id: "u23-pool", junior_league_division_id: "j-pool" };
const ageRace = (squad) => ({
  id: `race-${squad}`, status: "scheduled", stages_completed: 0, race_class: "Class2", season_id: ACTIVE_SEASON_ID,
  squad, league_division_id: squad === "junior" ? "j-pool" : "u23-pool",
});

test("#6964 getSelectionContext: for gammel rytter vises som overAge og tæller ikke som ledig", async () => {
  const ctx = await getSelectionContext({ supabase: makeSquadSelectionSupabase(ageGateState()), race: ageRace("junior"), teamId: "t1" });
  const byId = new Map(ctx.riders.map((r) => [r.id, r]));
  assert.equal(byId.get("j19").overAge, true);
  assert.equal(byId.get("j18").overAge, false, "18 = grænsen");
  assert.equal(byId.get("j16").overAge, false);
  assert.equal(ctx.availableCount, ctx.riders.filter((r) => !r.overAge).length);
  assert.ok(!("birthdate" in byId.get("j19")), "fødselsdatoen sendes ikke til klienten");
});

test("#6964 getSelectionContext: seniorløb får intet overAge-felt (ingen aldersgrænse)", async () => {
  const race = { id: "raceS", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: ACTIVE_SEASON_ID };
  const ctx = await getSelectionContext({ supabase: makeSquadSelectionSupabase(ageGateState()), race, teamId: "t1" });
  assert.ok(ctx.riders.every((r) => !("overAge" in r)));
});

test("#6964 prepareSelectionChange: for gammel junior afvises med selection_rider_over_age; 18-årig gemmes", async () => {
  const supabase = makeSquadSelectionSupabase(ageGateState());
  const rejected = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase, race: ageRace("junior"), teamId: "t1", teamDivisionId: "d1", team: ageTeam,
    body: { rider_ids: ["j19", "j18"], captain_id: "j18" },
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.status, 400);
  assert.equal(rejected.error, "selection_rider_over_age");
  assert.deepEqual(rejected.over_age_rider_ids, ["j19"]);
  const ok = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase, race: ageRace("junior"), teamId: "t1", teamDivisionId: "d1", team: ageTeam,
    body: { rider_ids: ["j18", "j16"], captain_id: "j18" },
  });
  assert.equal(ok.ok, true);
});

test("#6964 prepareSelectionChange: U23-løb — 23-årig afvises, junior på U23-holdet gemmes", async () => {
  const supabase = makeSquadSelectionSupabase(ageGateState());
  const old = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase, race: ageRace("u23"), teamId: "t1", teamDivisionId: "d1", team: ageTeam,
    body: { rider_ids: ["u23old"], captain_id: "u23old" },
  });
  assert.equal(old.error, "selection_rider_over_age");
  const junior = await prepareSelectionChange({ now: TEST_NOW_6959,
    supabase, race: ageRace("u23"), teamId: "t1", teamDivisionId: "d1", team: ageTeam,
    body: { rider_ids: ["u23jun", "u1"], captain_id: "u23jun" },
  });
  assert.equal(junior.ok, true, "juniorer må køre U23 (YOUTH_RULES §2.2)");
});

test('#7153: manager bulk opts into rejoin RPC and injects request time',async()=>{
 let called;
 await saveSelectionBulk({supabase:{rpc:async(name,args)=>{called={name,args};return {error:null};}},teamId:'t',changes:[{race_id:'r',rider_ids:[],roles:[]}],managerSave:true,now:new Date('2026-10-28T10:00:00Z')});
 assert.equal(called.name,'replace_manager_race_selections');assert.equal(called.args.p_now,'2026-10-28T10:00:00.000Z');
});
for(const code of ['selection_withdrawn','selection_withdrawn_locked'])test('#7153 manager RPC error classification: '+code,async()=>{
 await assert.rejects(saveSelectionBulk({supabase:{rpc:async()=>({error:{message:code}})},teamId:'t',changes:[],managerSave:true,now:new Date('2026-10-28T10:00:00Z')}),err=>err.code===code);
});

for (const [known, presser, ok] of [[["race1"], "t1", true], [["race2"], "t1", false], [["race1"], "t2", false]]) {
  test(`#9499 prepareSelectionChange: låst rytter uden plads, trykket kendte ${known}, trykket af ${presser}: ${ok ? "kan sættes ind" : "afvises"}`, async () => {
    const state = { seasons: ACTIVE_SEASONS, riders: ["lost", "stays"].map((id) => ({ id, team_id: "t1", is_academy: false, is_retired: false, firstname: id, lastname: "X" })),
      race_stage_profiles: [], rider_derived_abilities: [], rider_condition: [],
      race_entries: [{ race_id: "race1", team_id: "t1", rider_id: "stays", race_role: "captain", is_auto_filled: false }],
      race_stage_schedule: [{ race_id: "race1", stage_number: 1, game_day: 3, scheduled_at: "2026-10-29T13:00:00Z" }],
      training_train_now_locks: [
        { rider_id: "lost", team_id: presser, tick_date: "2026-10-29", pressed_at: "2026-10-29T10:00:00Z", instant_entry_snapshot: { raceIds: known } },
        { rider_id: "stays", team_id: "t1", tick_date: "2026-10-29", pressed_at: "2026-10-29T10:00:00Z", instant_entry_snapshot: { raceIds: ["race1"] } }] };
    const race = { id: "race1", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: ACTIVE_SEASON_ID };
    const save = (rider_ids) => prepareSelectionChange({ supabase: makeSelectionSupabase(state), race, teamId: "t1", teamDivisionId: "d1", body: { rider_ids, captain_id: rider_ids[0] }, now: TEST_NOW_6959 });
    const result = await save(["stays", "lost"]);
    assert.equal(result.ok, ok, JSON.stringify(result));
    if (!ok) assert.deepEqual([result.error, result.locked_rider_ids], ["selection_train_now_locked", ["lost"]]);
    assert.equal((await save(["lost"])).error, "selection_train_now_locked", "den, der stadig står i løbet, kan ikke byttes ud");
  });
}

for(const chooseOld of [false,true])test('#7153 withdrawn history is inactive for Train now: choose old='+chooseOld,async()=>{
 const state={seasons:ACTIVE_SEASONS,riders:['old','fresh'].map(id=>({id,team_id:'t1',is_academy:false,is_retired:false,firstname:id,lastname:'X'})),race_stage_profiles:[],rider_derived_abilities:[],rider_condition:[],
 race_entries:[{race_id:'race1',team_id:'t1',rider_id:'old',race_role:'captain',is_auto_filled:false}],
 race_stage_schedule:[{race_id:'race1',stage_number:1,game_day:3,scheduled_at:'2026-10-29T13:00:00Z'}],
 training_train_now_locks:[{rider_id:'old',team_id:'t1',tick_date:'2026-10-29',pressed_at:'2026-10-29T10:00:00Z'}]};
 const race={id:'race1',status:'scheduled',stages_completed:0,league_division_id:'d1',race_class:'Class2',season_id:ACTIVE_SEASON_ID};
 const id=chooseOld?'old':'fresh';const result=await prepareSelectionChange({supabase:makeSelectionSupabase(state),race,teamId:'t1',teamDivisionId:'d1',body:{rider_ids:[id],captain_id:id},now:TEST_NOW_6959,rejoining:true});
 assert.equal(result.ok,!chooseOld);if(chooseOld)assert.equal(result.error,'selection_train_now_locked');
});

test("#9231 prepareSelectionChange: en tilføjet rytter med afregnet dato afvises med navngiven fejl; en der allerede står i truppen, må blive", async () => {
  const state = { seasons: ACTIVE_SEASONS, riders: ["kept", "fresh", "closed"].map((id) => ({ id, team_id: "t1", is_academy: false, is_retired: false, firstname: id, lastname: "X" })),
    race_stage_profiles: [], rider_derived_abilities: [], rider_condition: [],
    race_entries: [{ race_id: "race1", team_id: "t1", rider_id: "kept", race_role: "captain", is_auto_filled: false }],
    race_stage_schedule: [{ race_id: "race1", stage_number: 1, game_day: 3, scheduled_at: "2026-10-29T13:00:00Z" }] };
  const race = { id: "race1", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: ACTIVE_SEASON_ID };
  const asked = [];
  const loadSettledRiderIds = async ({ raceId, riderIds, finalOnly }) => { asked.push({ raceId, riderIds, finalOnly }); return new Set(riderIds.filter((id) => id === "closed" || id === "kept")); };
  const base = { supabase: makeSelectionSupabase(state), race, teamId: "t1", teamDivisionId: "d1", now: TEST_NOW_6959, loadSettledRiderIds };
  const rejected = await prepareSelectionChange({ ...base, body: { rider_ids: ["kept", "closed"], captain_id: "kept" } });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.status, 409);
  assert.equal(rejected.error, "selection_rider_date_settled");
  assert.deepEqual(rejected.settled_rider_ids, ["closed"]);
  assert.deepEqual(asked[0], { raceId: "race1", riderIds: ["closed"], finalOnly: true }, "kun de nye ryttere tjekkes, og kun færdige afregninger afviser");
  const kept = await prepareSelectionChange({ ...base, body: { rider_ids: ["kept", "fresh"], captain_id: "kept" } });
  assert.notEqual(kept.error, "selection_rider_date_settled");
});

// ── #9499 (ejer 22/12): en låst rytter på vej væk fra holdet må blive på udtagelsen ──────────
// "locked" er låst af "Træn nu" og står i dagens løb race1; "mate" er en almindelig holdkammerat.
function leavingState({ sold = false, released = null, entered = true, locked = true, injured = false, knownRaces = ["race1"] } = {}) {
  const rider = (id, extra = {}) => ({ id, team_id: "t1", is_academy: false, is_retired: false, pending_team_id: null, firstname: id, lastname: "X", ...extra });
  const entry = (rider_id, race_role) => ({ race_id: "race1", team_id: "t1", rider_id, race_role, is_auto_filled: false });
  return {
    seasons: ACTIVE_SEASONS, race_stage_profiles: [], rider_derived_abilities: [],
    riders: [rider("locked", sold ? { pending_team_id: "buyer" } : {}), rider("mate"), rider("fresh")],
    // prepareSelectionChange giver ikke sit `now` videre til skadestjekket, som derfor bruger dagens dato.
    // En skade uden udløb gør prøven uafhængig af uret (hard rule 16, #8891).
    rider_condition: injured ? [{ rider_id: "locked", form: 50, fatigue: 0, injured_until: "9999-12-31" }] : [],
    race_entries: [...(entered ? [entry("locked", "helper")] : []), entry("mate", "captain")],
    race_stage_schedule: [{ race_id: "race1", stage_number: 1, game_day: 3, scheduled_at: "2026-10-29T13:00:00Z" }],
    training_train_now_locks: locked ? [{ rider_id: "locked", team_id: "t1", tick_date: "2026-10-29", pressed_at: "2026-10-29T10:00:00Z", instant_entry_snapshot: { raceIds: knownRaces } }] : [],
    pending_rider_releases: released ? [{ rider_id: "locked", race_id: released, status: "pending" }] : [],
  };
}
const LEAVING_RACE = { id: "race1", status: "scheduled", stages_completed: 0, league_division_id: "d1", race_class: "Class2", season_id: ACTIVE_SEASON_ID };
const saveLeaving = (state, riderIds, extra = {}) => prepareSelectionChange({
  supabase: makeSelectionSupabase(state), race: LEAVING_RACE, teamId: "t1", teamDivisionId: "d1",
  body: { rider_ids: riderIds, captain_id: riderIds[0] ?? null }, now: TEST_NOW_6959, ...extra,
});

for (const [name, leaving] of [["solgt", { sold: true }], ["med bestilt frigivelse", { released: "tour" }]]) {
  test(`#9499 udtagelse: en låst rytter, ${name}, kan både blive stående og tages ud`, async () => {
    const stays = await saveLeaving(leavingState(leaving), ["mate", "locked", "fresh"]);
    assert.deepEqual([stays.ok, stays.riderIds], [true, ["mate", "locked", "fresh"]], JSON.stringify(stays));
    const without = await saveLeaving(leavingState(leaving), ["mate", "fresh"]);
    assert.deepEqual([without.ok, without.riderIds], [true, ["mate", "fresh"]], JSON.stringify(without));
    assert.equal((await saveLeaving(leavingState(leaving), [])).ok, true, "hele udtagelsen kan ryddes");
  });

  test(`#9499 udtagelse: en låst rytter, ${name}, kan ikke sættes ind i et løb, han ikke stod i`, async () => {
    for (const knownRaces of [["race1"], ["race2"]]) {
      const added = await saveLeaving(leavingState({ ...leaving, entered: false, knownRaces }), ["mate", "locked"]);
      assert.equal(added.ok, false, `trykket kendte ${knownRaces}`);
    }
    const rejoined = await saveLeaving(leavingState(leaving), ["mate", "locked"], { rejoining: true });
    assert.equal(rejoined.ok, false, "et hold, der melder sig til igen, får ham ikke med");
  });

  test(`#9499 udtagelse: uden lås gælder reglen fra før for en rytter, ${name}`, async () => {
    const kept = await saveLeaving(leavingState({ ...leaving, locked: false }), ["mate", "locked"]);
    assert.equal(kept.error, leaving.sold ? "selection_rider_not_on_team" : "selection_rider_leaving");
  });
}

test("#9499 udtagelse: en låst rytter, der bliver på holdet, kan stadig ikke tages ud", async () => {
  const result = await saveLeaving(leavingState(), ["mate"]);
  assert.deepEqual([result.error, result.locked_rider_ids], ["selection_train_now_locked", ["locked"]]);
});

test("#9499 udtagelse: er den solgte, låste rytter skadet, kan han tages ud, men ikke gemmes", async () => {
  assert.equal((await saveLeaving(leavingState({ sold: true, injured: true }), ["mate", "locked"])).error, "selection_rider_injured");
  assert.equal((await saveLeaving(leavingState({ sold: true, injured: true }), ["mate"])).ok, true);
});

test("#9499 udtagelse: skærmen låser ikke den rytter, der må tages ud, og svaret får ingen nye felter", async () => {
  const load = async (state) => {
    const supabase = makeSelectionSupabase(state);
    const ctx = await getSelectionContext({ supabase, race: LEAVING_RACE, teamId: "t1", now: TEST_NOW_6959 });
    await unlockLeavingRiders({ supabase, race: LEAVING_RACE, ctx });
    return ctx;
  };
  const sold = await load(leavingState({ sold: true }));
  assert.deepEqual(sold.trainNowLock.riderIds, []);
  assert.deepEqual(sold.riders.filter((r) => r.trainNowLocked || r.outgoing).map((r) => [r.id, r.trainNowLocked, r.outgoing]), [["locked", false, true]]);
  const released = await load(leavingState({ released: "tour" }));
  assert.deepEqual([released.trainNowLock.riderIds, released.riders.some((r) => r.trainNowLocked)], [[], false]);
  const normal = await load(leavingState());
  assert.deepEqual(normal.trainNowLock.riderIds, ["locked"]);
  assert.deepEqual(Object.keys(sold), Object.keys(normal));
});

test("#9499 udtagelse: begge skærme, der viser udtagelsen, løfter låsen for en rytter på vej væk", () => {
  const source = readFileSync(new URL("../routes/api.js", import.meta.url), "utf8");
  for (const reader of ["getSelectionContext", "getSelectionContextsForRaces"]) {
    const calls = [...source.matchAll(new RegExp(`await ${reader}\\(.*\\n(.*)`, "g"))];
    assert.ok(calls.length > 0, reader);
    for (const [, next] of calls) assert.match(next, /unlockLeavingRiders\(/, reader);
  }
});
