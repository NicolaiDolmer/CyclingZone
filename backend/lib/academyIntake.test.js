import test from "node:test";
import assert from "node:assert/strict";
import { isAuctionCommitmentTable, auctionCommitmentTable } from "./availableBalanceMock.js";

import { getTeamAcademyCount, runAcademyIntake, runAcademyIntakeForTeam, signAcademyCandidate, rejectAcademyCandidate, seedAcademyCohortForTeam, referenceYearForSeason } from "./academyIntake.js";
import { makeRng } from "./fictionalRiderGenerator.js";
import { generateAcademyCandidates } from "./academyGenerator.js";
import { ageForSeason, LAUNCH_REFERENCE_YEAR } from "./riderSeasonAge.js";
import { ACADEMY } from "./academyFlag.js";
import { computeFrozenSalary } from "./contractSeed.js";

// ─── Mock-supabase helpers ────────────────────────────────────────────────────

/**
 * Minimalt mock-supabase der understøtter de queries academyIntake bruger.
 *
 * @param {object} opts
 * @param {object|null} opts.activeSeason  - { id, number, start_date } or null
 * @param {string[]}    opts.academyIntakeTeamIds - team_ids allerede i academy_intake for den sæson
 * @param {object[]}    opts.existingRiders       - { firstname, lastname }[]
 * @param {number}      opts.teamAcademyCount     - hvad count-query returnerer
 * @param {object}      opts.academyMarkers       - { [teamId]: timestamptz|null } #1584-markør pr. hold
 */
function makeIntakeSupabase({
  activeSeason = { id: "season-1", number: 1, start_date: "2026-06-20" },
  academyIntakeTeamIds = [],
  existingRiders = [],
  teamAcademyCount = 0,
  academyMarkers = {},
} = {}) {
  const riderInserts = [];
  const academyIntakeInserts = [];
  const markerWrites = []; // { teamId, value } — #1584-markør-sætninger

  const supabase = {
    from(table) {
      if (table === "teams") {
        // #1584-markør: select("academy_intake_seeded_at").eq("id", teamId).single()
        // + update({ academy_intake_seeded_at }).eq("id", teamId).
        let whereId = null;
        const api = {
          select() { return api; },
          eq(col, val) { if (col === "id") whereId = val; return api; },
          single() {
            return Promise.resolve({
              data: { academy_intake_seeded_at: academyMarkers[whereId] ?? null },
              error: null,
            });
          },
          update(patch) {
            const upApi = {
              eq(col, val) { if (col === "id") whereId = val; return upApi; },
              then(resolve) {
                markerWrites.push({ teamId: whereId, value: patch.academy_intake_seeded_at });
                academyMarkers[whereId] = patch.academy_intake_seeded_at;
                return Promise.resolve({ error: null }).then(resolve);
              },
            };
            return upApi;
          },
        };
        return api;
      }

      // app_config: ingen række, så kontakten for den aftalte fordeling (#8521) er slukket her.
      if (table === "seasons" || table === "app_config") {
        const api = {
          select() { return api; },
          eq() { return api; },
          maybeSingle() {
            return Promise.resolve({ data: table === "seasons" ? activeSeason : null, error: null });
          },
        };
        return api;
      }

      if (table === "academy_intake") {
        // Sporing af eq-filtre, så den per-hold idempotens-guard (eq team_id +
        // eq season_id) kun ser rækker for DET hold, mens batch-guarden (kun
        // eq season_id) stadig ser alle seedede team_ids.
        const eqFilters = {};
        const api = {
          select() { return api; },
          eq(col, val) { eqFilters[col] = val; return api; },
          // #3391: fetchAllRows kræver en stabil .order() i kæden.
          order() { return api; },
          // fetchAllRows bruger .range()
          range() {
            let rows = academyIntakeTeamIds.map((team_id) => ({ team_id }));
            if (eqFilters.team_id !== undefined) {
              rows = rows.filter((r) => r.team_id === eqFilters.team_id);
            }
            return Promise.resolve({ data: rows, error: null });
          },
          insert(rows) {
            const inserted = Array.isArray(rows) ? rows : [rows];
            academyIntakeInserts.push(...inserted);
            return Promise.resolve({ error: null });
          },
        };
        return api;
      }

      if (table === "riders") {
        // Understøtter: count/head query (getTeamAcademyCount) + select+order
        // (fetchAllRows) + select+in (deriveForRiderIds) + insert + update.
        return {
          select(_cols, opts) {
            if (opts?.count === "exact" && opts?.head === true) {
              // getTeamAcademyCount
              const countApi = {
                eq() { return countApi; },
                then(res) {
                  return Promise.resolve({ count: teamAcademyCount, error: null }).then(res);
                },
              };
              return countApi;
            }
            // select+in (deriveForRiderIds henter de nyindsatte ryttere): returnér
            // de tidligere insertede payloads tilbage med deres id'er.
            const readApi = {
              _inIds: null,
              in(_col, ids) { readApi._inIds = ids; return readApi; },
              order() { return readApi; },
              gte(_col, id) { readApi.lowerId = id; return readApi; },
              gt(_col, id) { readApi.afterId = id; return readApi; },
              lt(_col, id) { readApi.upperId = id; return readApi; },
              limit(limit) {
                const data = existingRiders
                  .map((rider, i) => ({ id: String(i).padStart(8, "0") + "-0000-0000-0000-000000000000", ...rider }))
                  .filter(({ id }) =>
                    (!readApi.lowerId || id >= readApi.lowerId)
                    && (!readApi.afterId || id > readApi.afterId)
                    && (!readApi.upperId || id < readApi.upperId));
                return Promise.resolve({ data: data.slice(0, limit), error: null });
              },
              range() {
                if (readApi._inIds) {
                  const byId = new Map(riderInserts.map((r) => [r._mockId, r]));
                  const rows = readApi._inIds
                    .map((id) => byId.get(id))
                    .filter(Boolean)
                    .map((r) => ({ ...r, id: r._mockId }));
                  return Promise.resolve({ data: rows, error: null });
                }
                // fetchAllRows (existingNames)
                return Promise.resolve({ data: existingRiders, error: null });
              },
            };
            return readApi;
          },
          insert(rows) {
            const inserted = Array.isArray(rows) ? rows : [rows];
            // Tildel stabile mock-id'er så derive-stien kan slå dem op igen.
            const withIds = inserted.map((r, i) => {
              const _mockId = `new-rider-${riderInserts.length + i}`;
              return { ...r, _mockId };
            });
            riderInserts.push(...withIds);
            // .select('id') returnerer de indsatte rækker med fake id'er
            return {
              select() {
                return Promise.resolve({
                  data: withIds.map((r) => ({ id: r._mockId })),
                  error: null,
                });
              },
            };
          },
          update(_patch) {
            const upApi = {
              eq() { return upApi; },
              then(resolve) { return Promise.resolve({ error: null }).then(resolve); },
            };
            return upApi;
          },
        };
      }

      if (table === "rider_physiology_profiles" || table === "rider_derived_abilities") {
        const api = {
          upsert() { return Promise.resolve({ error: null }); },
          // deriveForRiderIds læser eksisterende caps/progress for at bevare dem ved
          // re-derive (#2001). Nye akademi-ryttere har ingen → tom liste (fresh init).
          select() { return api; },
          in() { return api; },
          order() { return api; },
          range() { return Promise.resolve({ data: [], error: null }); },
        };
        return api;
      }

      return {};
    },
    _riderInserts: riderInserts,
    _academyIntakeInserts: academyIntakeInserts,
    _markerWrites: markerWrites,
  };

  return supabase;
}

// To manager-hold til brug i tests
const TWO_MANAGER_TEAMS = [
  { id: "team-A", season_1_identity_basis: { dominant_nationality: "NOR" } },
  { id: "team-B", season_1_identity_basis: null },
];

// ─── getTeamAcademyCount ──────────────────────────────────────────────────────

test("getTeamAcademyCount returnerer count fra riders-tabel", async () => {
  const supabase = makeIntakeSupabase({ teamAcademyCount: 3 });
  const count = await getTeamAcademyCount(supabase, "team-A");
  assert.equal(count, 3);
});

// ─── runAcademyIntake (dryRun) ────────────────────────────────────────────────

test("runAcademyIntake (dryRun): ingen writes, tæller teams+candidates", async () => {
  const supabase = makeIntakeSupabase({
    activeSeason: { id: "season-1", number: 1, start_date: "2026-06-20" },
    academyIntakeTeamIds: [],
    existingRiders: [{ firstname: "Lars", lastname: "Hansen" }],
  });

  const res = await runAcademyIntake(supabase, {
    dryRun: true,
    seed: 2026,
    getManagerTeams: async () => TWO_MANAGER_TEAMS,
  });

  assert.equal(res.dryRun, true);
  assert.equal(res.teams, 2, "begge hold behandles");
  assert.ok(res.candidates >= 2 * 3, `candidates=${res.candidates} < min 6`);

  // Ingen writes
  assert.equal(supabase._riderInserts.length, 0, "dryRun: ingen rider-inserts");
  assert.equal(supabase._academyIntakeInserts.length, 0, "dryRun: ingen academy_intake-inserts");
});

// ─── runAcademyIntake (apply) ─────────────────────────────────────────────────

test("runAcademyIntake (apply): indsætter ryttere (pcm_id null, is_academy false) + academy_intake-rækker (status offered)", async () => {
  const supabase = makeIntakeSupabase({
    activeSeason: { id: "season-1", number: 1, start_date: "2026-06-20" },
    academyIntakeTeamIds: [],
    existingRiders: [],
  });

  const res = await runAcademyIntake(supabase, {
    dryRun: false,
    seed: 2026,
    getManagerTeams: async () => TWO_MANAGER_TEAMS,
  });

  assert.equal(res.dryRun, false);
  assert.equal(res.teams, 2);
  assert.ok(res.candidates >= 6, `candidates=${res.candidates} < 6`);

  // Rider-inserts: pcm_id null, is_academy false
  assert.ok(supabase._riderInserts.length >= 6, "for få rider-inserts");
  for (const r of supabase._riderInserts) {
    assert.equal(r.pcm_id, null, "pcm_id skal være null");
    assert.equal(r.is_academy, false, "is_academy skal være false ved insert");
    assert.ok(r.firstname, "firstname påkrævet");
    assert.ok(r.lastname, "lastname påkrævet");
  }

  // academy_intake-inserts: status offered, season_id sat
  assert.equal(supabase._academyIntakeInserts.length, res.candidates, "en intake-række pr. kandidat");
  for (const row of supabase._academyIntakeInserts) {
    assert.equal(row.status, "offered");
    assert.equal(row.season_id, "season-1");
    assert.ok(row.team_id === "team-A" || row.team_id === "team-B", `ukendt team_id: ${row.team_id}`);
    assert.ok(row.rider_id, "rider_id påkrævet");
    assert.ok(typeof row.is_serious === "boolean", "is_serious skal være boolean");
  }
});

// ─── Afled-pipeline ved intake (#1478 bug #2/#3/#4) ───────────────────────────

test("runAcademyIntake (apply): kører afled-pipeline for ALLE nyindsatte akademi-ryttere", async () => {
  const supabase = makeIntakeSupabase({
    activeSeason: { id: "season-1", number: 1, start_date: "2026-06-20" },
    academyIntakeTeamIds: [],
    existingRiders: [],
  });

  const deriveCalls = [];
  const res = await runAcademyIntake(supabase, {
    dryRun: false,
    seed: 2026,
    getManagerTeams: async () => TWO_MANAGER_TEAMS,
    deriveRiders: async (_sb, ids, opts) => {
      deriveCalls.push({ ids, opts });
      return { riders: ids.length };
    },
  });

  // Præcis ét derive-kald med alle nyindsatte rider-id'er (physiology + abilities
  // + type + base_value). Uden dette mangler akademiryttere abilities (springes i
  // træning), type og base_value.
  assert.equal(deriveCalls.length, 1, "afled-pipeline skal køres præcis én gang");
  assert.equal(deriveCalls[0].opts.dryRun, false, "afled skal køre i apply-mode");
  assert.equal(
    deriveCalls[0].ids.length,
    res.candidates,
    "afled skal dække alle nyindsatte ryttere",
  );
  // id'erne svarer til de mock-id'er insert returnerer
  for (const id of deriveCalls[0].ids) {
    assert.ok(typeof id === "string" && id.startsWith("new-rider-"), `uventet id: ${id}`);
  }
});

test("runAcademyIntake (dryRun): afled-pipeline kører IKKE (ingen writes i preview)", async () => {
  const supabase = makeIntakeSupabase({
    activeSeason: { id: "season-1", number: 1, start_date: "2026-06-20" },
    academyIntakeTeamIds: [],
    existingRiders: [],
  });

  let derived = false;
  await runAcademyIntake(supabase, {
    dryRun: true,
    seed: 2026,
    getManagerTeams: async () => TWO_MANAGER_TEAMS,
    deriveRiders: async () => { derived = true; },
  });

  assert.equal(derived, false, "dryRun: ingen afled-writes");
});

// ─── Idempotens ───────────────────────────────────────────────────────────────

test("runAcademyIntake (apply): hold allerede i academy_intake springes over (idempotent)", async () => {
  // team-A er allerede seedet — kun team-B behandles
  const supabase = makeIntakeSupabase({
    activeSeason: { id: "season-1", number: 1, start_date: "2026-06-20" },
    academyIntakeTeamIds: ["team-A"],
    existingRiders: [],
  });

  const res = await runAcademyIntake(supabase, {
    dryRun: false,
    seed: 2026,
    getManagerTeams: async () => TWO_MANAGER_TEAMS,
  });

  assert.equal(res.teams, 1, "kun 1 hold (team-B) skal behandles");

  // Ingen inserts for team-A
  const intakeForA = supabase._academyIntakeInserts.filter((r) => r.team_id === "team-A");
  assert.equal(intakeForA.length, 0, "team-A allerede seedet — ingen nye inserts");

  // team-B inserts eksisterer
  const intakeForB = supabase._academyIntakeInserts.filter((r) => r.team_id === "team-B");
  assert.ok(intakeForB.length >= 3, `for få inserts for team-B: ${intakeForB.length}`);
});

// ─── runAcademyIntakeForTeam (#1560-spejling: per-hold ved signup) ─────────────

test("runAcademyIntakeForTeam: seeder ét kuld for et nyt hold + kører afled-pipeline", async () => {
  const supabase = makeIntakeSupabase({
    activeSeason: { id: "season-1", number: 1, start_date: "2026-06-20" },
    academyIntakeTeamIds: [],
    existingRiders: [],
  });

  const deriveCalls = [];
  const res = await runAcademyIntakeForTeam(supabase, "team-NEW", {
    seed: 2026,
    deriveRiders: async (_sb, ids, opts) => { deriveCalls.push({ ids, opts }); return { riders: ids.length }; },
  });

  assert.equal(res.teamId, "team-NEW");
  assert.ok(res.candidates >= 3, `candidates=${res.candidates} < 3`);

  // Rider-inserts: pcm_id null, is_academy false (samme kontrakt som batch).
  assert.ok(supabase._riderInserts.length >= 3, "for få rider-inserts");
  for (const r of supabase._riderInserts) {
    assert.equal(r.pcm_id, null, "pcm_id skal være null");
    assert.equal(r.is_academy, false, "is_academy skal være false ved insert");
  }

  // academy_intake-inserts: status offered, season_id sat, team_id = det nye hold.
  assert.equal(supabase._academyIntakeInserts.length, res.candidates, "en intake-række pr. kandidat");
  for (const row of supabase._academyIntakeInserts) {
    assert.equal(row.status, "offered");
    assert.equal(row.season_id, "season-1");
    assert.equal(row.team_id, "team-NEW");
    assert.ok(typeof row.is_serious === "boolean");
  }

  // Afled-pipeline kører præcis én gang i apply-mode for alle nye id'er (#1478).
  assert.equal(deriveCalls.length, 1, "afled-pipeline skal køres præcis én gang");
  assert.equal(deriveCalls[0].opts.dryRun, false, "afled skal køre i apply-mode");
  assert.equal(deriveCalls[0].ids.length, res.candidates, "afled dækker alle nyindsatte ryttere");

  // #1584: markøren academy_intake_seeded_at sættes EFTER seed+derive → self-heal-
  // sweep'en (og en re-signup) re-seeder aldrig holdet.
  assert.equal(supabase._markerWrites.length, 1, "markøren skal sættes præcis én gang");
  assert.equal(supabase._markerWrites[0].teamId, "team-NEW");
  assert.ok(supabase._markerWrites[0].value, "markør-værdi (timestamp) skal være sat");
});

test("runAcademyIntakeForTeam: markør sat → rent no-op (ingen gratis-kuld-exploit, #1584)", async () => {
  // team-SEEDED har markøren sat (fik allerede sit første kuld) → no-op selv hvis
  // holdet har underskrevet/afvist alle sine kandidater (ingen intake-rækker tilbage).
  const supabase = makeIntakeSupabase({
    activeSeason: { id: "season-1", number: 1, start_date: "2026-06-20" },
    academyIntakeTeamIds: [],
    existingRiders: [],
    academyMarkers: { "team-SEEDED": "2026-06-19T00:00:00Z" },
  });

  let derived = false;
  const res = await runAcademyIntakeForTeam(supabase, "team-SEEDED", {
    seed: 2026,
    deriveRiders: async () => { derived = true; },
  });

  assert.equal(res.skipped, "already-seeded", "markør-gate skal returnere already-seeded");
  assert.equal(res.candidates, 0);
  assert.equal(supabase._riderInserts.length, 0, "ingen rider-inserts ved markør-skip");
  assert.equal(supabase._academyIntakeInserts.length, 0, "ingen academy_intake-inserts ved markør-skip");
  assert.equal(supabase._markerWrites.length, 0, "ingen markør-write ved markør-skip (allerede sat)");
  assert.equal(derived, false, "ingen afled-writes ved markør-skip");
});

test("runAcademyIntakeForTeam: bælte-og-seler — markør NULL men kuld eksisterer → markér, seed ikke", async () => {
  // Pre-#1584 hold: fik sit kuld før markøren fandtes (markør NULL via backfill-race
  // / samtidigt kald). academy_intake har rækker → seed aldrig, sæt blot markøren.
  const supabase = makeIntakeSupabase({
    activeSeason: { id: "season-1", number: 1, start_date: "2026-06-20" },
    academyIntakeTeamIds: ["team-PRE"],
    existingRiders: [],
    academyMarkers: { "team-PRE": null },
  });

  let derived = false;
  const res = await runAcademyIntakeForTeam(supabase, "team-PRE", {
    seed: 2026,
    deriveRiders: async () => { derived = true; },
  });

  assert.equal(res.skipped, "already-has-cohort", "eksisterende kuld → already-has-cohort");
  assert.equal(supabase._riderInserts.length, 0, "ingen rider-inserts (dobbelt-seed undgået)");
  assert.equal(supabase._academyIntakeInserts.length, 0, "ingen academy_intake-inserts");
  assert.equal(derived, false, "ingen afled-writes");
  // Markøren sættes nu så holdet ikke evigt re-tjekkes af sweep'en.
  assert.equal(supabase._markerWrites.length, 1, "markøren skal sættes på bælte-og-seler-stien");
  assert.equal(supabase._markerWrites[0].teamId, "team-PRE");
});

test("runAcademyIntakeForTeam: null identity-basis genererer stadig et kuld (post-relaunch nyt hold)", async () => {
  // Et splinternyt post-relaunch hold har null season_1_identity_basis →
  // generateAcademyCandidates skal falde tilbage til default-nation-vægte.
  const supabase = makeIntakeSupabase({
    activeSeason: { id: "season-1", number: 1, start_date: "2026-06-20" },
    academyIntakeTeamIds: [],
    existingRiders: [],
  });

  const res = await runAcademyIntakeForTeam(supabase, "team-NULLBASIS", {
    seed: 2026,
    identityBasis: null,
    deriveRiders: async () => {},
  });

  assert.ok(res.candidates >= 3, `null identity-basis skal stadig give et kuld: ${res.candidates}`);
  assert.equal(supabase._academyIntakeInserts.length, res.candidates);
});

test("#8521: et nyt holds første kuld er sit eget, og et frø giver det samme kuld igen", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-06-21T10:00:00Z") });
  const cohort = async (opts = {}) => {
    const supabase = makeIntakeSupabase({
      activeSeason: { id: "season-1", number: 1, start_date: "2026-06-20" }, academyIntakeTeamIds: [], existingRiders: [],
    });
    await runAcademyIntakeForTeam(supabase, "team-NEW", { deriveRiders: async () => {}, ...opts });
    return supabase._riderInserts;
  };
  assert.notDeepEqual(await cohort(), await cohort());
  assert.deepEqual(await cohort({ seed: 2026 }), await cohort({ seed: 2026 }));
});

// ─── seedAcademyCohortForTeam (#2064 S0: overrides + generation_tag) ──────────

test("seedAcademyCohortForTeam: countOverride respekteres + generation_tag stemplet 's<sæsonnummer>'", async () => {
  const supabase = makeIntakeSupabase({
    activeSeason: { id: "s-id", number: 2, start_date: "2026-07-27" },
    academyIntakeTeamIds: [],
    existingRiders: [],
  });

  const newIds = await seedAcademyCohortForTeam(supabase, {
    teamId: "team-1",
    season: { id: "s-id", number: 2, start_date: "2026-07-27" },
    referenceYear: 2026,
    existingNames: new Set(),
    rng: makeRng(7),
    countOverride: 2,
  });

  assert.equal(newIds.length, 2, "returnerer 2 nyindsatte rider-id'er");
  assert.equal(supabase._riderInserts.length, 2, "præcis 2 rider-inserts");
  for (const row of supabase._riderInserts) {
    assert.equal(row.generation_tag, "s2", "generation_tag = s<sæsonnummer>");
  }
});

// #3570 fase 2: archetype_draw skrives ved rytter-insert (kandidaterne bærer
// allerede archetypeDraw fra academyGenerator.js — se dens kommentar for hvorfor
// feltet historisk ALDRIG blev spredt ind i rider-insert-payloaden).
test("#3570/#3632: seedAcademyCohortForTeam skriver et to-delt archetype_draw ({primary, secondary}) på hver ny rytter", async () => {
  const supabase = makeIntakeSupabase({
    activeSeason: { id: "s-id", number: 2, start_date: "2026-07-27" },
    academyIntakeTeamIds: [],
    existingRiders: [],
  });

  await seedAcademyCohortForTeam(supabase, {
    teamId: "team-1",
    season: { id: "s-id", number: 2, start_date: "2026-07-27" },
    referenceYear: 2026,
    existingNames: new Set(),
    rng: makeRng(7),
    countOverride: 2,
  });

  assert.equal(supabase._riderInserts.length, 2);
  for (const row of supabase._riderInserts) {
    assert.ok(row.archetype_draw && typeof row.archetype_draw === "object", "archetype_draw sat (ikke null/undefined)");
    assert.ok(typeof row.archetype_draw.primary === "string", "archetype_draw.primary er en type-nøgle");
    // #3632: sekundæren er ankeret der holder rytterens secondary_type fast mod
    // den natlige genberegning — den må aldrig være null eller lig primæren.
    assert.ok(typeof row.archetype_draw.secondary === "string", "archetype_draw.secondary er en type-nøgle");
    assert.notEqual(row.archetype_draw.secondary, row.archetype_draw.primary);
  }
});

// ─── Ingen aktiv sæson ────────────────────────────────────────────────────────

test("runAcademyIntake (dryRun): ingen aktiv sæson returnerer note uden kast", async () => {
  const supabase = makeIntakeSupabase({ activeSeason: null });

  const res = await runAcademyIntake(supabase, {
    dryRun: true,
    seed: 2026,
    getManagerTeams: async () => TWO_MANAGER_TEAMS,
  });

  assert.equal(res.dryRun, true);
  assert.ok(res.note, "note-felt skal eksistere");
  assert.ok(res.note.includes("no active season"), `uventet note: ${res.note}`);
});

test("runAcademyIntake (apply): ingen aktiv sæson kaster fejl", async () => {
  const supabase = makeIntakeSupabase({ activeSeason: null });

  await assert.rejects(
    () => runAcademyIntake(supabase, {
      dryRun: false,
      seed: 2026,
      getManagerTeams: async () => TWO_MANAGER_TEAMS,
    }),
    /no active season/i,
  );
});

// ─── signAcademyCandidate ─────────────────────────────────────────────────────

/**
 * Mock-supabase til sign/reject-tests.
 * Understøtter: academy_intake (select+update), riders (select+update), rpc (balance), notifications, teams.
 */
function makeSignRejectSupabase({
  intakeStatus = "offered",
  intakeExists = true,
  teamAcademyCount = 0,
  riderBaseValue = 100000,
  notifyError = null,
  currentProductionValue, // #3550: undefined bevarer eksisterende adfærd (feltet udelades)
  division = 1,
  riderTeamId = null, // #4213: rytterens nuværende ejer (null = fri)
  rpcCode = null, // #4213: tving RPC'en til at returnere { ok:false, code }
  deferred = false, // #4423: tving RPC'en til at returnere { ok:true, deferred:true, ... }
  intakeSource, // #5844: undefined = rækken har ingen source (før migrationen)
  sourceColumnMissing = false, // #5844: select af `source` giver 42703
  teamBalance, // #6261-#6264: holdets rå saldo (undefined = ikke sat; så er fee > saldo)
  leadingAuctions = [], // #6261-#6264: førende bud der låser penge
  riderBirthdate, // #6155: undefined = ingen fødselsdato (ukendt alder)
  fullSquads = [], // #6155: trupper hvor RPC'en svarer academy_full
  legacySenior = false, // #8605: RPC uden migrationen svarer invalid_squad paa senior
  blockedByReservation = [],
  rejectLostRace = false,
} = {}) {
  const riderUpdates = [];
  const intakeUpdates = [];
  const rpcCalls = [];
  const notificationInserts = [];

  const supabase = {
    from(table) {
      if (isAuctionCommitmentTable(table)) return auctionCommitmentTable(table, { leading: leadingAuctions });
      if (table === "academy_intake") {
        let whereEqs = {};
        let selectedCols = "";
        const api = {
          select(cols) { selectedCols = String(cols ?? ""); return api; },
          eq(col, val) { whereEqs[col] = val; return api; },
          update(data) {
            intakeUpdates.push(data);
            const upApi = {
              eq() { return upApi; },
              select() { return upApi; },
              maybeSingle() { return Promise.resolve({ data: rejectLostRace ? null : { id: "intake-row-1" }, error: null }); },
              then(resolve) { return Promise.resolve({ error: null }).then(resolve); },
            };
            return upApi;
          },
          maybeSingle() {
            if (sourceColumnMissing && /\bsource\b/.test(selectedCols)) {
              return Promise.resolve({ data: null, error: { code: "42703", message: "column academy_intake.source does not exist" } });
            }
            if (!intakeExists) return Promise.resolve({ data: null, error: null });
            return Promise.resolve({
              data: {
                id: "intake-row-1",
                status: intakeStatus,
                ...(intakeSource !== undefined && /\bsource\b/.test(selectedCols) ? { source: intakeSource } : {}),
              },
              error: null,
            });
          },
        };
        return api;
      }

      if (table === "riders") {
        return {
          // #1558: getTeamAcademyCount-stien bruges ikke længere af
          // signAcademyCandidate (cap-check er flyttet ind i RPC'en); kun
          // rider-lookup (market_value etc.) tilbage.
          select() {
            const readApi = {
              eq() { return readApi; },
              maybeSingle() {
                return Promise.resolve({
                  data: {
                    id: "rider-X", firstname: "Sander", lastname: "Akademi",
                    team_id: riderTeamId, // #4213: ejerskabs-precheck læser feltet
                    ...(riderBirthdate !== undefined ? { birthdate: riderBirthdate } : {}),
                    market_value: riderBaseValue, base_value: riderBaseValue, prize_earnings_bonus: 0,
                    ...(currentProductionValue !== undefined ? { current_production_value: currentProductionValue } : {}),
                  },
                  error: null,
                });
              },
            };
            return readApi;
          },
        };
      }

      if (table === "notifications") {
        const insertApi = {
          select() { return insertApi; },
          eq() { return insertApi; },
          gte() { return insertApi; },
          order() { return insertApi; },
          is() { return insertApi; },
          limit() {
            return Promise.resolve({ data: [], error: null });
          },
          insert(row) {
            notificationInserts.push(row);
            return Promise.resolve({ error: notifyError });
          },
        };
        return insertApi;
      }

      if (table === "teams") {
        const teamsApi = {
          select() { return teamsApi; },
          eq() { return teamsApi; },
          single() {
            return Promise.resolve({
              data: { user_id: "user-1", ...(teamBalance !== undefined ? { balance: teamBalance } : {}) },
              error: null,
            });
          },
          // #2594: signAcademyCandidate slår holdets division op for at prissætte
          // lønnen (per-division sats).
          maybeSingle() {
            return Promise.resolve({ data: { id: "team-A", division }, error: null });
          },
        };
        return teamsApi;
      }

      return {};
    },
    // #1558: cap-check + rider-update + signing-fee-debit sker nu atomisk i
    // finalize_academy_acquisition. Mocken replikerer plpgsql-semantikken og
    // syntetiserer en rider-update i _riderUpdates så de eksisterende
    // placerings-assertions stadig holder.
    rpc(_name, _args) {
      rpcCalls.push({ _name, _args });
      assert.equal(_name, "finalize_academy_acquisition");
      // #4213: lad tests simulere RPC-guardens afvisningskoder (fx rider_owned).
      if (rpcCode) {
        return Promise.resolve({ data: { ok: false, code: rpcCode }, error: null });
      }
      if (legacySenior && _args.p_squad === "senior") {
        return Promise.resolve({ data: { ok: false, code: "invalid_squad" }, error: null });
      }
      const price = Number(_args.p_price);
      if (blockedByReservation.includes(_args.p_squad)) {
        return Promise.resolve({ data: null, error: { code: "23514", message: "academy_full" } });
      }
      if (teamAcademyCount >= 8 || fullSquads.includes(_args.p_squad)) {
        return Promise.resolve({ data: { ok: false, code: "academy_full" }, error: null });
      }
      if (price > 0 && 500000 < price) {
        return Promise.resolve({ data: { ok: false, code: "insufficient_balance" }, error: null });
      }
      riderUpdates.push({
        team_id: _args.p_team_id,
        // #4423: udskudt optagelse rører IKKE is_academy (RPC'en lader den
        // stå på false og sætter pending_academy_signing=true i stedet).
        is_academy: deferred ? false : true,
        salary: Number(_args.p_salary),
        contract_length: _args.p_contract_length,
        contract_end_season: _args.p_contract_end_season,
        acquired_at: _args.p_acquired_at,
        pending_team_id: null,
      });
      return Promise.resolve({
        data: {
          ok: true,
          balance: 500000 - price,
          academy_count: teamAcademyCount + (deferred ? 0 : 1),
          deferred,
        },
        error: null,
      });
    },
    _riderUpdates: riderUpdates,
    _intakeUpdates: intakeUpdates,
    _rpcCalls: rpcCalls,
    _notificationInserts: notificationInserts,
  };

  return supabase;
}

// #4213: stale tilbud — rytteren er i mellemtiden ejet af et ANDET hold.
// Precheck'en afviser FØR RPC-kaldet, og TILBUDDET BEVARES (ejer-beslutning
// 29/8: rytteren frigives, så kortet skal virke om få dage — ikke forsvinde).
test("signAcademyCandidate (#4213): rytter ejet af andet hold → rider_owned, ingen RPC, tilbuddet bevares", async () => {
  const supabase = makeSignRejectSupabase({ riderTeamId: "team-B" });

  await assert.rejects(
    () => signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 1 }),
    /rider_owned/,
  );

  assert.equal(supabase._rpcCalls.length, 0, "ingen RPC — precheck'en afviser først");
  assert.equal(supabase._riderUpdates.length, 0, "ingen rider-update");
  assert.equal(supabase._intakeUpdates.length, 0,
    "tilbuddet må IKKE afvises — manageren skal kunne tage rytteren når han er frigivet");
});

// Forward-guard mod at self-healet sniger sig ind igen: også når RPC'en er den
// der afviser (racen precheck→RPC), skal intake-rækken stå urørt.
test("signAcademyCandidate (#4213): RPC svarer rider_owned → tilbuddet bevares", async () => {
  const supabase = makeSignRejectSupabase({ rpcCode: "rider_owned" });

  await assert.rejects(
    () => signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 1 }),
    /rider_owned/,
  );

  assert.equal(supabase._rpcCalls.length, 1, "RPC'en blev kaldt");
  assert.equal(supabase._intakeUpdates.length, 0, "tilbuddet står urørt");
});

// #4213: samme rytter ejet af HOLDET SELV (fx allerede optaget) må ikke ramme
// precheck'en — den sti afgøres af RPC'ens egen guard (already_assigned).
test("signAcademyCandidate (#4213): rytter ejet af holdet selv → precheck'en griber ikke ind (RPC afgør)", async () => {
  const supabase = makeSignRejectSupabase({ riderTeamId: "team-A" });
  const result = await signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 1 });
  assert.equal(result.riderId, "rider-X");
  assert.equal(supabase._rpcCalls.length, 1, "RPC'en kaldes som normalt");
});

test("signAcademyCandidate: opdaterer rytter med is_academy=true, team_id, salary, contract_length=1 (#3550 punkt 3), contract_end_season=seasonNumber", async () => {
  const supabase = makeSignRejectSupabase({ riderBaseValue: 100000, teamAcademyCount: 0 });
  const result = await signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 1 });

  assert.equal(result.riderId, "rider-X");
  assert.ok(result.salary > 0, "salary > 0");
  assert.ok(result.fee > 0, "fee > 0");
  // #3550 punkt 3: intake-signeringer bruger INTAKE_CONTRACT_LENGTH (1), IKKE den
  // delte CONTRACT_LENGTH (3) - contractEndSeason = 1 + 1 - 1 = 1 (seasonNumber selv).
  assert.equal(result.contractEndSeason, 1, "contractEndSeason = 1 + 1 - 1 = 1 (1-sæsons intro-kontrakt)");

  // Rider update: is_academy=true, team_id, salary, contract_length=1, contract_end_season
  assert.equal(supabase._riderUpdates.length, 1, "præcis én rider-update");
  const upd = supabase._riderUpdates[0];
  assert.equal(upd.is_academy, true, "is_academy=true");
  assert.equal(upd.team_id, "team-A");
  assert.equal(upd.contract_length, 1, "#3550 punkt 3: 1-sæsons intro-kontrakt for intake-signeringer");
  assert.equal(upd.contract_end_season, 1);
  assert.ok(typeof upd.salary === "number" && upd.salary >= 1, "salary er tal >= 1");

  // #1558: cap + rider-update + finance-debit via den atomære RPC.
  assert.equal(supabase._rpcCalls.length, 1, "præcis ét RPC-kald");
  const rpcCall = supabase._rpcCalls[0];
  assert.equal(rpcCall._name, "finalize_academy_acquisition");
  assert.equal(rpcCall._args.p_team_id, "team-A");
  assert.equal(rpcCall._args.p_rider_id, "rider-X");
  assert.ok(rpcCall._args.p_price > 0, "p_price er signing-fee > 0 (debit)");
  assert.ok(rpcCall._args.p_finance_payload.amount < 0, "payload.amount er negativ (debit)");
  assert.equal(rpcCall._args.p_finance_payload.type, "academy_signing");
  // #1558: stabil idempotency_key pr. rytter lukker racen mod youth_auction_winner.
  assert.equal(rpcCall._args.p_finance_payload.idempotency_key, "academy_signing:rider-X");
  // #1483: struktureret metadata med rytternavn så Historik-fanen viser navnet
  // i stedet for den rå UUID.
  assert.deepEqual(rpcCall._args.p_finance_payload.metadata, {
    code: "tx.academySigning",
    params: { riderName: "Sander Akademi" },
  });
  assert.equal(
    rpcCall._args.p_finance_payload.description,
    "Akademi-signing af Sander Akademi",
  );

  // Intake opdateret → signed
  assert.equal(supabase._intakeUpdates.length, 1, "præcis én intake-update");
  assert.equal(supabase._intakeUpdates[0].status, "signed");
  assert.ok(supabase._intakeUpdates[0].resolved_at, "resolved_at sat");
  // #2793: signing_fee persisteres som rytterens kostbasis ved signing.
  assert.equal(supabase._intakeUpdates[0].signing_fee, result.fee, "signing_fee = den beregnede fee");
});

// #4423: RPC'en kan svare deferred=true (rytteren har en levende race_entries-
// binding i et aktivt fleretape-løb hos DETTE hold — se database/2026-08-31-
// 4423-academy-signing-defer.sql). Kontrakt/betaling sker som normalt; kun
// notifikationens ordlyd og resultatets `deferred`-felt skal afspejle det.
test("signAcademyCandidate (#4423): RPC svarer deferred=true → 'confirmed'-notifikation + deferred:true på resultatet", async () => {
  const supabase = makeSignRejectSupabase({ riderBaseValue: 100000, teamAcademyCount: 0, deferred: true });
  const result = await signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 1, now: new Date("2026-10-26T12:00:00Z") });

  assert.equal(result.riderId, "rider-X");
  assert.equal(result.deferred, true, "signAcademyCandidate propagerer RPC'ens deferred-flag");

  // Kontrakt + betaling er STADIG sket — kun berettigelses-flippet er udskudt.
  assert.equal(supabase._rpcCalls.length, 1);
  assert.ok(supabase._rpcCalls[0]._args.p_price > 0, "signing-fee'en betales med det samme, uanset defer");
  assert.equal(supabase._intakeUpdates.length, 1, "academy_intake flipper til 'signed' med det samme");
  assert.equal(supabase._intakeUpdates[0].status, "signed");

  // Notifikationen skal bruge den UDSKUDT-ordlyd, ikke "har sluttet sig til dit akademi".
  assert.equal(supabase._notificationInserts.length, 2, "signing confirmation and current-season contract warning");
  const warning = supabase._notificationInserts.find((n) => n.type === "contract_expiring");
  assert.equal(warning.metadata.messageCode, "notif.contractExpiring.squadMessage");
  assert.equal(warning.metadata.messageParams.season, 1);
  const notif = supabase._notificationInserts.find((n) => n.type === "academy_signed");
  assert.equal(notif.metadata.messageCode, "notif.academySigningDeferred.message");
  assert.equal(notif.metadata.titleCode, "notif.academySigningDeferred.title");
  assert.match(notif.message, /once his current stage race is finished/);
});

test("signAcademyCandidate (#4423): RPC svarer deferred=false (normal, upåvirket sti) → uændret 'complete'-notifikation", async () => {
  const supabase = makeSignRejectSupabase({ riderBaseValue: 100000, teamAcademyCount: 0, deferred: false });
  const result = await signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 1, now: new Date("2026-10-26T12:00:00Z") });

  assert.equal(result.deferred, false, "ikke-udskudt signering rapporterer deferred:false");
  assert.equal(supabase._notificationInserts.find((n) => n.type === "academy_signed").metadata.messageCode, "notif.academySigned.message");
  // #9514: indbakken samler underskrifter ud fra navn og kontraktlængde på rækken.
  const signedMeta = supabase._notificationInserts.find((n) => n.type === "academy_signed").metadata;
  const contractMeta = supabase._notificationInserts.find((n) => n.type === "contract_expiring").metadata;
  assert.equal(signedMeta.riderName, contractMeta.messageParams.rider, "samme navn som kontraktvarslet");
  assert.equal(signedMeta.contractEndSeason, contractMeta.messageParams.season, "samme sæson som kontraktvarslet");
  assert.equal(supabase._notificationInserts.filter((n) => n.type === "contract_expiring").length, 1);
});

// #3550 punkt 3 (ejer-beslutning 19/8): intake-signeringer er ISOLERET fra den
// delte akademi-kontrakt-længde. demote-stien (academyTransfer.js) og youth-
// auktionsvinderen (auctionFinalization.js) deler fortsat ACADEMY.CONTRACT_LENGTH
// (3, uændret) - kun signAcademyCandidate bruger den nye INTAKE_CONTRACT_LENGTH (1).
test("#3550 punkt 3: ACADEMY.INTAKE_CONTRACT_LENGTH (1) er ISOLERET fra ACADEMY.CONTRACT_LENGTH (3, uændret, delt af demote + youth-auktionsvinder)", () => {
  assert.equal(ACADEMY.INTAKE_CONTRACT_LENGTH, 1, "intake-signering: 1-sæsons intro-kontrakt");
  assert.equal(ACADEMY.CONTRACT_LENGTH, 3, "den DELTE konstant er uændret - demote/auktionsvinder-stierne må ikke korte utilsigtet");
});

// ── #3550 punkt 2+4 (ejer-beslutning 19/8, ungdomspakken) ─────────────────────
// Punkt 2: "symbolsk start" — market_value trukket 1.000-5.000 ved intake-pull
// (backend/lib/academyIntakePull.js). signAcademyCandidate rører intet nyt her:
// den bruger allerede rider.market_value/base_value som de står i DB, så en
// provisorisk lav værdi gør fee'en symbolsk AF SIG SELV via den UÆNDREDE 25 %-
// formel. Testen nedenfor beviser rækkefølgen (værdi før fee) ved at signere en
// kandidat med en provisorisk værdi og verificere fee = 25 % af NETOP den værdi.
test("#3550 punkt 2: signeringsprisen er 25 % af den PROVISORISKE (symbolske) markedsværdi — uændret formel, symbolsk af sig selv", async () => {
  const provisionalValue = 3200; // repræsentativ trukket værdi i [1.000, 5.000]
  const supabase = makeSignRejectSupabase({ riderBaseValue: provisionalValue });
  const result = await signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 1 });

  assert.equal(result.fee, Math.round(provisionalValue * ACADEMY.SIGNING_FEE_RATE));
  assert.ok(result.fee < 1000, "en provisorisk 1.000-5.000-værdi giver en TYVens fee, ikke de 190-1.000k som eksploderende akademiværdier gav (#3550-issuet)");
});

// Punkt 4: "symbolsk løn" — DENNE test dokumenterer et FUND til ejer-review, ikke
// bygget adfærd (opgaven forbød at røre lønformlen). computeFrozenSalary prissætter
// UDELUKKENDE fra current_production_value (#2594-decouplingen) — ALDRIG fra
// market_value/base_value. Intake-pull-punkt 2 overskriver kun base_value, ikke
// current_production_value, så en symbolsk markedsværdi giver IKKE automatisk en
// symbolsk løn: en kandidat med en almindelig (ikke-provisorisk) current_production_
// value får en almindelig løn, uanset hvor lav den provisoriske markedsværdi er.
test("#3550 punkt 4 (FUND — kræver ejer-review): lønnen er UPÅVIRKET af den symbolske markedsværdi (current_production_value er IKKE overskrevet af intake-pull)", async () => {
  const provisionalValue = 2000; // symbolsk markedsværdi (punkt 2)
  const normalProduction = 45000; // en almindelig, evne-afledt current_production_value — IKKE provisorisk
  const supabase = makeSignRejectSupabase({
    riderBaseValue: provisionalValue,
    currentProductionValue: normalProduction,
    division: 1,
  });
  const result = await signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 1 });

  // Lønnen matcher den NORMALE produktionsværdi × divisionens sats — ikke noget
  // afledt af den lave provisoriske markedsværdi.
  assert.equal(result.salary, computeFrozenSalary({ current_production_value: normalProduction, division: 1 }));
  assert.ok(result.salary > 10_000, "lønnen er IKKE 'nær gulvet' her — den følger produktionsværdien, ikke den symbolske markedsværdi");
});

// Fallback-stien (current_production_value mangler/0) lander til gengæld faktisk
// lavt — det er formentlig DEN sti ejerens "nær gulvet 250"-forventning beskriver,
// men den rammer kun kandidater UDEN en current_production_value, ikke enhver
// intake-pull-kandidat i almindelighed.
//
// #3989: satsen er global, så fallback-lønnen er ÉT tal — ikke fire. Testen
// dækker stadig alle fire divisioner, netop for at bevise at de giver det samme.
test("#3550 punkt 4: fallback-stien (current_production_value mangler) giver en LAV løn — og den er division-blind (#3989)", async () => {
  const expected = computeFrozenSalary({ current_production_value: null });
  for (const division of [1, 2, 3, 4]) {
    const supabase = makeSignRejectSupabase({ riderBaseValue: 3000, division }); // currentProductionValue udeladt → fallback
    const result = await signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 1 });
    assert.equal(result.salary, expected, `division ${division}: fallback-gulvet (1000) × satsen, uafhængigt af division`);
    assert.ok(result.salary < 1000, `division ${division}: lønnen er lav (${result.salary}) i forhold til en rigtig kontrakt`);
  }
});

test("signAcademyCandidate: kaster 'academy_full' når cap er opfyldt (8 ryttere), ingen rider-update, ingen RPC-debit", async () => {
  const supabase = makeSignRejectSupabase({ teamAcademyCount: 8 });

  await assert.rejects(
    () => signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 1 }),
    /academy_full/,
    "skal kaste academy_full",
  );

  // #1558: cap håndhæves nu inde i RPC'en — den kaldes, men returnerer
  // academy_full uden at optage rytteren eller debitere.
  assert.equal(supabase._riderUpdates.length, 0, "ingen rider-update (optagelse) ved cap-fejl");
  assert.equal(supabase._rpcCalls.length, 1, "RPC kaldes som gate, men afviser med academy_full");
  assert.equal(supabase._rpcCalls[0]._args.p_finance_payload.idempotency_key, "academy_signing:rider-X");
  assert.equal(supabase._intakeUpdates.length, 0, "ingen intake-update ved cap-fejl");
});

test("signAcademyCandidate: kaster 'not_offered' når ingen offered-række eksisterer", async () => {
  const supabase = makeSignRejectSupabase({ intakeExists: false });

  await assert.rejects(
    () => signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 1 }),
    /not_offered/,
  );

  assert.equal(supabase._riderUpdates.length, 0, "ingen rider-update");
  assert.equal(supabase._rpcCalls.length, 0, "ingen RPC-kald");
});

test("signAcademyCandidate: kaster 'not_offered' når intake-status er 'signed' (ikke offered)", async () => {
  const supabase = makeSignRejectSupabase({ intakeStatus: "signed", intakeExists: true });

  await assert.rejects(
    () => signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 1 }),
    /not_offered/,
  );
});

// ─── rejectAcademyCandidate ───────────────────────────────────────────────────

test("rejectAcademyCandidate: opdaterer intake → rejected + lister ungdomsauktion, ingen rytter-ejerskabsændring", async () => {
  const supabase = makeSignRejectSupabase({ intakeExists: true, intakeStatus: "offered" });
  const listed = [];
  const result = await rejectAcademyCandidate(supabase, {
    teamId: "team-A",
    riderId: "rider-X",
    listYouthAuction: async (_sb, riderId) => { listed.push(riderId); return { id: "youth-auction-9" }; },
  });

  assert.equal(result.riderId, "rider-X");
  assert.equal(result.status, "rejected");
  assert.equal(result.auctionId, "youth-auction-9", "ungdomsauktionens id returneres");

  // Intake opdateret → rejected
  assert.equal(supabase._intakeUpdates.length, 1, "præcis én intake-update");
  assert.equal(supabase._intakeUpdates[0].status, "rejected");
  assert.ok(supabase._intakeUpdates[0].resolved_at, "resolved_at sat");

  // Fase B: ungdomsauktion oprettet for den afviste rytter
  assert.deepEqual(listed, ["rider-X"], "listYouthAuction kaldt med riderId");

  // Ingen rider-ejerskabsændring (auktionen ændrer ikke team_id endnu)
  assert.equal(supabase._riderUpdates.length, 0, "ingen rider-update ved reject");
  assert.equal(supabase._rpcCalls.length, 0, "ingen finance-kald ved reject");
});

// Default-wiring (uden DI): bekræfter at den faktiske dynamiske import-bro til
// youthMarket.listRejectedAsYouthAuction kører end-to-end og opretter en auktion.
function makeDefaultRejectSupabase() {
  const auctionInserts = [];
  const intakeUpdates = [];
  const supabase = {
    from(table) {
      if (table === "academy_intake") {
        const api = {
          select() { return api; },
          eq() { return api; },
          maybeSingle() { return Promise.resolve({ data: { id: "intake-1", status: "offered" }, error: null }); },
          update(data) { intakeUpdates.push(data); return api; },
        };
        return api;
      }
      if (table === "riders") {
        const api = {
          select() { return api; },
          eq() { return api; },
          maybeSingle() {
            return Promise.resolve({
              data: { id: "rider-X", firstname: "A", lastname: "B", base_value: 100000, market_value: 100000, prize_earnings_bonus: 0, team_id: null },
              error: null,
            });
          },
        };
        return api;
      }
      if (table === "auction_timing_config") {
        // null → resolveAuctionConfig falder tilbage til DEFAULT_AUCTION_CONFIG
        return { select() { return { eq() { return { single() { return Promise.resolve({ data: null, error: null }); } }; } }; } };
      }
      if (table === "auctions") {
        return {
          // Pre-check (findActiveAuctionForRider, CYCLINGZONE-14): ingen eksisterende
          // aktiv auktion → afvisningen opretter en ny via insert nedenfor.
          select() {
            const api = { eq() { return api; }, in() { return api; }, maybeSingle() { return Promise.resolve({ data: null, error: null }); } };
            return api;
          },
          insert(row) {
            auctionInserts.push(row);
            return { select() { return { single() { return Promise.resolve({ data: { id: "youth-auction-default", ...row }, error: null }); } }; } };
          },
        };
      }
      return {};
    },
    _auctionInserts: auctionInserts,
    _intakeUpdates: intakeUpdates,
  };
  return supabase;
}

test("rejectAcademyCandidate: default-wiring opretter reelt en ungdomsauktion (dynamisk import-bro)", async () => {
  const supabase = makeDefaultRejectSupabase();
  const result = await rejectAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X" });

  assert.equal(result.status, "rejected");
  assert.equal(result.auctionId, "youth-auction-default");
  assert.equal(supabase._auctionInserts.length, 1, "ungdomsauktion oprettet via default-stien");
  assert.equal(supabase._auctionInserts[0].is_youth, true);
  assert.equal(supabase._auctionInserts[0].seller_team_id, null);
});

test("rejectAcademyCandidate: lister IKKE ungdomsauktion når kandidaten ikke er offered", async () => {
  const supabase = makeSignRejectSupabase({ intakeExists: true, intakeStatus: "signed" });
  let called = false;
  await assert.rejects(
    () => rejectAcademyCandidate(supabase, {
      teamId: "team-A",
      riderId: "rider-X",
      listYouthAuction: async () => { called = true; return { id: "x" }; },
    }),
    /not_offered/,
  );
  assert.equal(called, false, "ingen auktion oprettet ved ugyldig reject");
});

test("rejectAcademyCandidate: kaster 'not_offered' når ingen offered-række eksisterer", async () => {
  const supabase = makeSignRejectSupabase({ intakeExists: false });

  await assert.rejects(
    () => rejectAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X" }),
    /not_offered/,
  );

  assert.equal(supabase._intakeUpdates.length, 0, "ingen intake-update ved fejl");
});

// ─── #3611: kandidaternes alder måles i SÆSON-alder, ikke kalenderår ──────────
// Generatoren clampede fødselsåret mod season.start_date's kalenderår, mens hele
// resten af spillet (klassifikation, værdi, isAcademyAge) læser ageForSeason =
// LAUNCH_REFERENCE_YEAR + (N−1) − fødselsår. Alle sæsoner kører i kalenderåret
// 2026, så start_date-året stod stille mens sæson-referenceåret voksede: hvert
// kuld blev født ét år ældre end det forrige uden at nogen besluttede det.

test("#3611: referenceYearForSeason følger sæsonnummeret, ikke start_date's kalenderår", () => {
  // Alle tre sæsoner starter i kalenderåret 2026 — præcis prod-situationen.
  assert.equal(referenceYearForSeason({ number: 1, start_date: "2026-06-22" }), 2026);
  assert.equal(referenceYearForSeason({ number: 2, start_date: "2026-07-27" }), 2027);
  assert.equal(referenceYearForSeason({ number: 3, start_date: "2026-08-24" }), 2028);
});

test("#3611: referenceYearForSeason falder tilbage til start_date-året uden sæsonnummer", () => {
  assert.equal(referenceYearForSeason({ start_date: "2026-07-27" }), 2026);
  assert.equal(referenceYearForSeason({}), 2026);
});

test("#3611-invariant: HVER kandidat fødes inden for akademi-alderen i sæson-alder", () => {
  // Den test der ville have fanget driften. Den gamle formel (start_date-året)
  // gav sæson-alder 17-22 i S2 og 18-23 i S3 — målt i prod: 29 af 397
  // s2-kandidater var 22 og faldt dermed uden for akademiets egen aldersgrænse.
  for (const number of [1, 2, 3, 4, 8]) {
    const season = { id: `s-${number}`, number, start_date: "2026-07-27" };
    const referenceYear = referenceYearForSeason(season);
    const candidates = generateAcademyCandidates({
      rng: makeRng(3611 + number),
      referenceYear,
      existingNames: new Set(),
      countOverride: 400,
    });
    for (const c of candidates) {
      const age = ageForSeason(c.rider.birthdate, number);
      assert.ok(
        age >= ACADEMY.MIN_AGE && age <= ACADEMY.MAX_AGE,
        `S${number}: kandidat født ${c.rider.birthdate} har sæson-alder ${age}, uden for ${ACADEMY.MIN_AGE}-${ACADEMY.MAX_AGE}`
      );
    }
  }
});


// ─── #5844: bestyrelsens gave-kuld signes gratis ─────────────────────────────
test("signAcademyCandidate (#5844): board_gift-tilbud → fee 0, ingen debitering, normal løn", async () => {
  const supabase = makeSignRejectSupabase({ intakeSource: "board_gift", riderBaseValue: 200_000, currentProductionValue: 40_000 });
  const r = await signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 4 });
  assert.equal(r.fee, 0);
  assert.equal(supabase._rpcCalls[0]._args.p_price, 0, "RPC'en får pris 0 → ingen finance-transaktion");
  assert.equal(supabase._intakeUpdates.at(-1).signing_fee, 0);
  assert.equal(r.salary, computeFrozenSalary({ current_production_value: 40_000 }), "lønnen er uændret");
});

test("signAcademyCandidate (#5844): normalt tilbud (source 'intake') betaler stadig fee", async () => {
  const supabase = makeSignRejectSupabase({ intakeSource: "intake", riderBaseValue: 200_000 });
  const r = await signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 4 });
  assert.equal(r.fee, Math.round(200_000 * ACADEMY.SIGNING_FEE_RATE));
  assert.ok(r.fee > 0);
});

test("signAcademyCandidate (#5844): før migrationen (source-kolonnen mangler) → normal fee, ingen fejl", async () => {
  const supabase = makeSignRejectSupabase({ sourceColumnMissing: true, riderBaseValue: 200_000 });
  const r = await signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 4 });
  assert.equal(r.fee, Math.round(200_000 * ACADEMY.SIGNING_FEE_RATE));
});

test("signAcademyCandidate (#5844): trupgrænsen håndhæves stadig ved signing af gave-tilbud", async () => {
  const supabase = makeSignRejectSupabase({ intakeSource: "board_gift", rpcCode: "academy_full" });
  await assert.rejects(
    () => signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 4 }),
    /academy_full/,
  );
  assert.equal(supabase._intakeUpdates.length, 0, "tilbuddet står urørt, så manageren kan frigøre en plads");
});

test("seedAcademyCohortForTeam (#5844): source sendes kun når den er sat", async () => {
  const inserts = [];
  const mk = () => ({
    from(table) {
      return {
        insert(rows) {
          inserts.push({ table, rows });
          if (table === "riders") {
            return { select: () => Promise.resolve({ data: rows.map((_, i) => ({ id: `r${inserts.length}-${i}` })), error: null }) };
          }
          return Promise.resolve({ error: null });
        },
      };
    },
  });
  const season = { id: "s4", number: 4 };
  await seedAcademyCohortForTeam(mk(), { loadPotentialP: async () => null, teamId: "t", season, referenceYear: 2029, existingNames: new Set(), rng: makeRng(1), countOverride: 2 });
  const plain = inserts.find((x) => x.table === "academy_intake").rows;
  assert.ok(plain.every((r) => !("source" in r)), "eksisterende stier skriver præcis samme payload som før");
  inserts.length = 0;
  await seedAcademyCohortForTeam(mk(), { loadPotentialP: async () => null, teamId: "t", season, referenceYear: 2029, existingNames: new Set(), rng: makeRng(1), countOverride: 2, source: "board_gift", generatorOptions: { ageBand: { min: 19, max: 21 } } });
  const gift = inserts.find((x) => x.table === "academy_intake").rows;
  assert.ok(gift.every((r) => r.source === "board_gift" && r.status === "offered"));
  const riders = inserts.find((x) => x.table === "riders").rows;
  assert.ok(riders.every((r) => { const a = ageForSeason(r.birthdate, 4); return a >= 19 && a <= 21; }));
});

// #6261-#6264: signing-fee må ikke betales med penge låst i auktionsbud.
test("signAcademyCandidate (#6261-#6264): fee ville bruge penge låst i bud → insufficient_available_balance, ingen RPC", async () => {
  const probe = makeSignRejectSupabase({ teamBalance: 1_000_000_000 });
  await signAcademyCandidate(probe, { teamId: "team-A", riderId: "rider-X", seasonNumber: 1 });
  const fee = Number(probe._rpcCalls[0]._args.p_price);
  assert.ok(fee > 0, "testen kræver en betalt signing");

  const supabase = makeSignRejectSupabase({
    teamBalance: fee + 10,
    leadingAuctions: [{ id: "a1", current_price: 11 }],
  });
  await assert.rejects(
    () => signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 1 }),
    (err) => err.message === "insufficient_available_balance" && err.locked === 11 && err.available === fee - 1,
  );
  assert.equal(supabase._rpcCalls.length, 0, "ingen RPC — gaten afviser først");
  assert.equal(supabase._intakeUpdates.length, 0, "tilbuddet bevares");
});

test("signAcademyCandidate (#6261-#6264): præcis nok disponibelt efter bud → signeringen går igennem", async () => {
  const probe = makeSignRejectSupabase({ teamBalance: 1_000_000_000 });
  await signAcademyCandidate(probe, { teamId: "team-A", riderId: "rider-X", seasonNumber: 1 });
  const fee = Number(probe._rpcCalls[0]._args.p_price);

  const supabase = makeSignRejectSupabase({
    teamBalance: fee + 10,
    leadingAuctions: [{ id: "a1", current_price: 10 }],
  });
  await signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: 1 });
  assert.equal(supabase._rpcCalls.length, 1);
});

// ─── #6155: et hentet talent lander på U23, når juniortruppen er fuld ─────────
const SIGN_SEASON = 4;
// AGENTS regel 16: fast klokke, saa de nye tests ikke laeser vaeguret (natlige koersler med forskudt ur).
const SIGN_NOW = new Date("2026-11-12T12:00:00Z");
const birthdateForSeasonAge = (age) => `${LAUNCH_REFERENCE_YEAR + (SIGN_SEASON - 1) - age}-06-01`;

test("signAcademyCandidate (#6155): junior-alder + plads i junior → junior, ét RPC-kald", async () => {
  const supabase = makeSignRejectSupabase({ riderBirthdate: birthdateForSeasonAge(17) });
  const r = await signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: SIGN_SEASON, now: SIGN_NOW });
  assert.equal(r.squad, "junior");
  assert.deepEqual(supabase._rpcCalls.map((c) => c._args.p_squad), ["junior"]);
});

test("signAcademyCandidate (#6155): juniortruppen fuld → talentet lander på U23 (samme pris, én debitering)", async () => {
  const supabase = makeSignRejectSupabase({ riderBirthdate: birthdateForSeasonAge(17), fullSquads: ["junior"], riderBaseValue: 200_000 });
  const r = await signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: SIGN_SEASON, now: SIGN_NOW });
  assert.equal(r.squad, "u23");
  assert.deepEqual(supabase._rpcCalls.map((c) => c._args.p_squad), ["junior", "u23"]);
  const [first, second] = supabase._rpcCalls;
  assert.equal(second._args.p_squad_cap, 30, "U23-forsøget tælles mod U23-loftet");
  assert.deepEqual({ ...second._args, p_squad: first._args.p_squad, p_squad_cap: first._args.p_squad_cap }, first._args,
    "andet forsøg er samme køb (pris, løn, idempotency_key); kun truppen skifter");
  assert.equal(supabase._riderUpdates.length, 1, "rytteren optages én gang");
  assert.equal(supabase._intakeUpdates.at(-1).status, "signed");
});

test("signAcademyCandidate: a reserved junior place still permits the U23 fallback", async () => {
  const supabase = makeSignRejectSupabase({ riderBirthdate: birthdateForSeasonAge(17), blockedByReservation: ["junior"] });
  const result = await signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: SIGN_SEASON, now: SIGN_NOW });
  assert.equal(result.squad, "u23");
  assert.deepEqual(supabase._rpcCalls.map(call => call._args.p_squad), ["junior", "u23"]);
  assert.equal(supabase._riderUpdates.length, 1);
});

test("signAcademyCandidate (#6155): bestyrelsens gave-kuld følger samme regel (fuld junior → U23, stadig gratis)", async () => {
  const supabase = makeSignRejectSupabase({ intakeSource: "board_gift", riderBirthdate: birthdateForSeasonAge(16), fullSquads: ["junior"] });
  const r = await signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: SIGN_SEASON, now: SIGN_NOW });
  assert.equal(r.squad, "u23");
  assert.equal(r.fee, 0);
  assert.ok(supabase._rpcCalls.every((c) => c._args.p_price === 0));
});

test("signAcademyCandidate (#6155): ingen af de mulige trupper har plads → academy_full, tilbuddet står urørt", async () => {
  const supabase = makeSignRejectSupabase({ riderBirthdate: birthdateForSeasonAge(17), fullSquads: ["junior", "u23", "senior"] });
  await assert.rejects(
    () => signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: SIGN_SEASON, now: SIGN_NOW }),
    /academy_full/,
  );
  assert.deepEqual(supabase._rpcCalls.map((c) => c._args.p_squad), ["junior", "u23", "senior"]);
  assert.equal(supabase._intakeUpdates.length, 0);
});

test("#8605: a rejection that lost the offer cannot list the rider", async () => {
  const supabase = makeSignRejectSupabase({ rejectLostRace: true });
  await assert.rejects(() => rejectAcademyCandidate(supabase, {
    teamId: "team-A", riderId: "rider-X",
    listYouthAuction: async () => assert.fail("a signed rider cannot be listed"),
  }), /not_offered/);
});

test("#8605: a full U23 squad falls back to senior for the same intake", async () => {
  const supabase = makeSignRejectSupabase({ riderBirthdate: birthdateForSeasonAge(20), fullSquads: ["u23"] });
  const result = await signAcademyCandidate(supabase, {
    teamId: "team-A", riderId: "rider-X", seasonNumber: SIGN_SEASON, now: SIGN_NOW,
  });
  assert.equal(result.squad, "senior");
  assert.deepEqual(supabase._rpcCalls.map(call => call._args.p_squad), ["u23", "senior"]);
  const [u23, senior] = supabase._rpcCalls.map(call => call._args);
  assert.deepEqual(senior.p_finance_payload, u23.p_finance_payload);
  assert.equal(senior.p_finance_payload.academy_intake_id, "intake-row-1");
  assert.equal(supabase._riderUpdates.length, 1);
});

test("#8605: before the migration, a senior invalid_squad answers academy_full (409, not 500)", async () => {
  const supabase = makeSignRejectSupabase({ riderBirthdate: birthdateForSeasonAge(20), fullSquads: ["u23"], legacySenior: true });
  await assert.rejects(
    () => signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: SIGN_SEASON, now: SIGN_NOW }),
    /academy_full/,
  );
  assert.equal(supabase._intakeUpdates.length, 0);
});

test("#8605: a senior placement tells the owner he joined the senior squad", async () => {
  const supabase = makeSignRejectSupabase({ riderBirthdate: birthdateForSeasonAge(20), fullSquads: ["u23"] });
  await signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: SIGN_SEASON, now: SIGN_NOW });
  const notif = supabase._notificationInserts.find((n) => n.type === "academy_signed");
  assert.equal(notif.metadata.messageCode, "notif.academySignedSenior.message");
  assert.ok(notif.metadata.messageParams.riderName);
  assert.match(notif.message, /senior squad/);
});

test("signAcademyCandidate (#6155): ukendt alder + fuld junior → academy_full uden gæt op på U23", async () => {
  const supabase = makeSignRejectSupabase({ fullSquads: ["junior"] });
  await assert.rejects(
    () => signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: SIGN_SEASON, now: SIGN_NOW }),
    /academy_full/,
  );
  assert.deepEqual(supabase._rpcCalls.map((c) => c._args.p_squad), ["junior"]);
});

test("signAcademyCandidate (#6155): andre afvisninger end academy_full prøver ikke en ny trup", async () => {
  const supabase = makeSignRejectSupabase({ riderBirthdate: birthdateForSeasonAge(17), rpcCode: "insufficient_balance" });
  await assert.rejects(
    () => signAcademyCandidate(supabase, { teamId: "team-A", riderId: "rider-X", seasonNumber: SIGN_SEASON, now: SIGN_NOW }),
    /insufficient_balance/,
  );
  assert.equal(supabase._rpcCalls.length, 1);
});
