// #9545 · Bestyrelsens holdprofil tæller ryttere uden gamle tal, bag board_profile_abilities_9545.
//
// Dækker: hold uden gamle tal, blandede hold og hold med kun gamle tal (også tæt på et
// profilskift); slukket = uændret returkontrakt; sæsonskiftets læsesti slukket og tændt.
// Alle flagopslag får et fast ur (AGENTS regel 16).

import test from "node:test";
import assert from "node:assert/strict";

import {
  BOARD_ABILITIES_ALIAS,
  BOARD_ABILITY_KEYS,
  BOARD_PROFILE_ABILITIES_FLAG_KEY,
  BOARD_PROFILE_NEAR_TIE_MARGIN,
  LEGACY_STAT_TO_ABILITY,
  abilityToLegacyScale,
  applyNearTieBalanced,
  isNearTie,
  boardIdentityRiderSelectFor,
  evaluateBoardProfileAbilitiesFlag,
  isBoardProfileAbilitiesEnabled,
  legacyStatsFromAbilities,
  resolveBoardIdentityRiderSelect,
  riderUsesFilledStats,
} from "./boardProfileAbilities9545.js";
import { BOARD_IDENTITY_RIDER_SELECT } from "./boardConstants.js";
import {
  deriveTeamIdentityProfile,
  computeSeasonOneIdentity,
  normalizeBoardRider,
  calculateTeamSpecializationScores,
} from "./boardIdentity.js";
import { computeU25StatSum, U25_ABILITY_KEYS } from "./boardGoals.js";
import { CALIBRATION, deriveAbilities } from "./abilityDerivation.js";
import { loadHumanSeasonEndTeams } from "./economyEngine.js";
import { STAGE_FLAGS } from "./stageFlagCatalog.js";

const FIXED_NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const now = () => FIXED_NOW;
const STAT_KEYS = Object.keys(LEGACY_STAT_TO_ABILITY);

const SPRINTER = { stat_fl: 72, stat_bj: 55, stat_kb: 60, stat_bk: 64, stat_tt: 58, stat_bro: 60, stat_sp: 80, stat_acc: 78, stat_udh: 62, stat_mod: 62, stat_res: 68, stat_ftr: 60 };
const CLIMBER = { stat_fl: 62, stat_bj: 80, stat_kb: 76, stat_bk: 68, stat_tt: 70, stat_bro: 55, stat_sp: 55, stat_acc: 58, stat_udh: 72, stat_mod: 70, stat_res: 72, stat_ftr: 64 };
const PUNCHEUR = { stat_fl: 70, stat_bj: 62, stat_kb: 66, stat_bk: 78, stat_tt: 60, stat_bro: 76, stat_sp: 66, stat_acc: 70, stat_udh: 66, stat_mod: 74, stat_res: 64, stat_ftr: 70 };

let seq = 0;
function legacyRider(stats, { u25 = false, nation = "DK", prl = null } = {}) {
  seq += 1;
  return {
    id: `r${seq}`, firstname: "R", lastname: String(seq), is_u25: u25, nationality_code: nation,
    popularity: 30, uci_points: 40, reputation: 0, stat_prl: prl, ...stats,
  };
}
function withoutStats(rider) {
  const out = { ...rider };
  for (const k of STAT_KEYS) out[k] = null;
  out.stat_prl = null;
  return out;
}
/** Evnerne præcis som afledningen giver dem fra de gamle tal (PCM-stien, uden fysiologi). */
function abilitiesFromStats(rider) {
  const derived = deriveAbilities({}, rider);
  return Object.fromEntries(BOARD_ABILITY_KEYS.map((k) => [k, derived[k]]));
}
/** Rækken som den kommer fra en tændt forespørgsel. */
function withAlias(rider, abilities = abilitiesFromStats(rider)) {
  return { ...rider, [BOARD_ABILITIES_ALIAS]: abilities };
}
function team(riders) {
  return { id: "t1", division: 2, riders };
}
function scoresOf(riders) {
  const normalized = riders.map(normalizeBoardRider);
  const u25Share = normalized.filter((r) => r.is_u25).length / Math.max(normalized.length, 1);
  return calculateTeamSpecializationScores(normalized, u25Share);
}

const sprintSquad = () => [
  ...Array.from({ length: 6 }, () => legacyRider(SPRINTER)),
  ...Array.from({ length: 4 }, () => legacyRider(CLIMBER, { u25: true })),
  ...Array.from({ length: 2 }, () => legacyRider(PUNCHEUR)),
];
// Klatrere med tydelig klassementsmargen, så 1A (næsten lige grupper) ikke rammer.
const CLEAR_CLIMBER = { ...CLIMBER, stat_tt: 80, stat_mod: 76, stat_res: 78 };
const climbSquad = () => [
  ...Array.from({ length: 7 }, () => legacyRider(CLEAR_CLIMBER)),
  ...Array.from({ length: 3 }, () => legacyRider(SPRINTER, { u25: true })),
];

function fakeFlagClient(flagValue, { fail = false } = {}) {
  return {
    from(table) {
      assert.equal(table, "app_config");
      const chain = {
        select() { return chain; },
        eq() { return chain; },
        async maybeSingle() {
          if (fail) return { data: null, error: { message: "boom" } };
          return { data: flagValue === undefined ? null : { value: flagValue }, error: null };
        },
      };
      return chain;
    },
  };
}

// ── Kontakten ──────────────────────────────────────────────────────────────

test("kun den eksakte streng 'on' tænder kontakten", () => {
  assert.equal(evaluateBoardProfileAbilitiesFlag("on"), true);
  for (const v of ["off", "beta", true, false, null, undefined, "ON", 1]) {
    assert.equal(evaluateBoardProfileAbilitiesFlag(v), false, String(v));
  }
});

test("kontakten står i stage-kataloget under bestyrelsen", () => {
  const entry = STAGE_FLAGS.find((f) => f.key === BOARD_PROFILE_ABILITIES_FLAG_KEY);
  assert.ok(entry);
  assert.equal(entry.area, "board");
});

test("slukket, manglende række, beta eller opslagsfejl giver præcis den gamle select-streng", async () => {
  for (const client of [fakeFlagClient("off"), fakeFlagClient(undefined), fakeFlagClient("beta"), fakeFlagClient("on", { fail: true })]) {
    assert.equal(await resolveBoardIdentityRiderSelect(client, { now }), BOARD_IDENTITY_RIDER_SELECT);
  }
  assert.equal(
    await resolveBoardIdentityRiderSelect(fakeFlagClient("off"), { prefix: "team_id", now }),
    `team_id, ${BOARD_IDENTITY_RIDER_SELECT}`,
  );
  assert.equal(await isBoardProfileAbilitiesEnabled(null, { now }), false);
});

test("tændt: select-strengen joiner evnerne under aliaset og dækker U25-nøglerne", async () => {
  const select = await resolveBoardIdentityRiderSelect(fakeFlagClient("on"), { prefix: "team_id", now });
  assert.ok(select.startsWith(`team_id, ${BOARD_IDENTITY_RIDER_SELECT}, `));
  assert.match(select, /board_abilities:rider_derived_abilities\(/);
  for (const k of U25_ABILITY_KEYS) assert.ok(BOARD_ABILITY_KEYS.includes(k), k);
  for (const k of Object.values(LEGACY_STAT_TO_ABILITY)) assert.ok(BOARD_ABILITY_KEYS.includes(k), k);
  assert.equal(boardIdentityRiderSelectFor(false), BOARD_IDENTITY_RIDER_SELECT);
});

// ── Slukket = uændret kontrakt ─────────────────────────────────────────────

test("slukket: normalizeBoardRider returnerer præcis den gamle kontrakt", () => {
  const rider = legacyRider(SPRINTER);
  assert.deepEqual(normalizeBoardRider(rider), {
    id: rider.id,
    firstname: "R",
    lastname: rider.lastname,
    name: `R ${rider.lastname}`,
    is_u25: false,
    nationality_code: "DK",
    uci_points: 40,
    popularity: 30,
    reputation: 0,
    ...SPRINTER,
  });
  // En rytter uden gamle tal og uden alias får 0 som før.
  const bare = normalizeBoardRider(withoutStats(rider));
  for (const k of STAT_KEYS) assert.equal(bare[k], 0, k);
  assert.deepEqual(Object.keys(bare).sort(), Object.keys(normalizeBoardRider(rider)).sort());
});

test("tændt: returformen er den samme som slukket, kun tallene udfyldes", () => {
  const rider = legacyRider(CLIMBER);
  const off = normalizeBoardRider(withoutStats(rider));
  const on = normalizeBoardRider(withAlias(withoutStats(rider), abilitiesFromStats(rider)));
  assert.deepEqual(Object.keys(on).sort(), Object.keys(off).sort());
});

// ── Baglæns gennem afledningen ─────────────────────────────────────────────

test("hvert felt regnes tilbage gennem afledningen, også de tre blandede", () => {
  for (let i = 0; i < 400; i += 1) {
    const stats = { id: `rt${i}` };
    for (const k of STAT_KEYS) stats[k] = 50 + ((i * 7 + k.length * 13 + k.charCodeAt(5) * 3) % 36);
    const back = legacyStatsFromAbilities({ id: stats.id, [BOARD_ABILITIES_ALIAS]: abilitiesFromStats(stats) });
    for (const k of STAT_KEYS) {
      // Aggression mister information, hvor afledningen clamper støjen; højst ét trin.
      const tolerance = k === "stat_ftr" ? 1 : 0.25;
      assert.ok(Math.abs(back[k] - stats[k]) <= tolerance, `${k}: ${stats[k]} → ${back[k]}`);
    }
  }
  assert.equal(abilityToLegacyScale(null), null);
  assert.equal(abilityToLegacyScale("x"), null);
});

test("enkeltstart: en prolog-styrke på en gammel rytter flytter ikke hans enkeltstartstal", () => {
  const rider = legacyRider({ ...SPRINTER, stat_tt: 58 }, { prl: 80 });
  const onRow = withAlias(rider); // evnen time_trial bærer prologen
  assert.equal(normalizeBoardRider(onRow).stat_tt, 58);
});

test("brosten og aggression: rytter uden gamle tal løses med egen holdbarhed og eget id", () => {
  const source = legacyRider(PUNCHEUR);
  const back = legacyStatsFromAbilities(withAlias(withoutStats(source), abilitiesFromStats(source)));
  assert.ok(Math.abs(back.stat_bro - PUNCHEUR.stat_bro) <= 0.25, `bro ${back.stat_bro}`);
  assert.ok(Math.abs(back.stat_ftr - PUNCHEUR.stat_ftr) <= 1, `ftr ${back.stat_ftr}`);
});

test("delvise gamle tal: et gammelt stat_mod skævvrider ikke udfyldningen af manglende brosten", () => {
  const source = legacyRider(PUNCHEUR);
  const abilities = abilitiesFromStats(source);
  const noStats = withoutStats(source);
  const reference = legacyStatsFromAbilities(withAlias(noStats, abilities)).stat_bro;
  // Samme evner, men rytteren har et gammelt stat_mod langt fra holdbarhedsevnen og intet stat_bro.
  for (const oldMod of [50, 60, 85]) {
    const partial = withAlias({ ...noStats, stat_mod: oldMod }, abilities);
    const back = legacyStatsFromAbilities(partial);
    assert.equal(back.stat_mod, oldMod, "det gamle felt beholdes");
    assert.equal(back.stat_bro, reference, `stat_mod ${oldMod} flyttede brostenen`);
  }
  assert.ok(Math.abs(reference - PUNCHEUR.stat_bro) <= 0.25, `bro ${reference}`);
});

// ── Kun gamle tal: ingen ændring, heller ikke tæt på et profilskift ────────

test("kun gamle tal: tændt giver præcis samme scorer og profil, også når evnerne afviger", () => {
  for (const squad of [sprintSquad(), climbSquad()]) {
    // Evner der IKKE svarer til de gamle tal (fx fysiologi-afledte eller udviklede).
    const drifted = squad.map((r) => {
      const ab = abilitiesFromStats(r);
      return withAlias(r, { ...ab, climbing: Math.min(99, ab.climbing + 20), tempo: Math.min(99, ab.tempo + 20), endurance: Math.min(99, ab.endurance + 20) });
    });
    assert.deepEqual(scoresOf(drifted), scoresOf(squad));
    assert.deepEqual(deriveTeamIdentityProfile({ team: team(drifted) }), deriveTeamIdentityProfile({ team: team(squad) }));
    assert.deepEqual(
      computeSeasonOneIdentity({ team: team(squad), riders: drifted }),
      computeSeasonOneIdentity({ team: team(squad), riders: squad }),
    );
  }
});

test("trup tæt på et profilskift (sprint lige over klassement) skifter ikke ved tænding", () => {
  // Sprintere og klatrere afstemt, så sprint og gc ligger tæt på hinanden.
  const nearTie = [
    ...Array.from({ length: 5 }, () => legacyRider({ ...SPRINTER, stat_sp: 79, stat_acc: 77 })),
    ...Array.from({ length: 5 }, () => legacyRider({ ...CLIMBER, stat_bj: 78, stat_kb: 73, stat_tt: 76 })),
  ];
  const off = scoresOf(nearTie);
  assert.ok(Math.abs(off.sprint - off.gc) <= 1.5, `ikke tæt nok: sprint ${off.sprint}, gc ${off.gc}`);
  // Evnerne med prolog og udvikling, der på en ren omregning ville vippe profilen.
  const onRows = nearTie.map((r) => {
    const ab = abilitiesFromStats({ ...r, stat_prl: 85 });
    return withAlias(r, { ...ab, climbing: Math.min(99, ab.climbing + 6) });
  });
  const before = deriveTeamIdentityProfile({ team: team(nearTie) });
  const after = deriveTeamIdentityProfile({ team: team(onRows) });
  assert.equal(after.primary_specialization, before.primary_specialization);
  assert.equal(after.secondary_specialization, before.secondary_specialization);
  assert.deepEqual(scoresOf(onRows), off);
});

test("1A: næsten lige grupper på et hold med udfyldte tal kaldes balanceret", () => {
  const nearTie = [
    ...Array.from({ length: 5 }, () => legacyRider({ ...SPRINTER, stat_sp: 79, stat_acc: 77 })),
    ...Array.from({ length: 5 }, () => legacyRider({ ...CLIMBER, stat_bj: 78, stat_kb: 73, stat_tt: 76 })),
  ];
  const legacyProfile = deriveTeamIdentityProfile({ team: team(nearTie) });
  const ranked = Object.entries(scoresOf(nearTie)).sort((a, b) => b[1] - a[1]);
  assert.ok(ranked[0][1] - ranked[1][1] <= BOARD_PROFILE_NEAR_TIE_MARGIN, "prøven skal være inden for margenen");
  // Samme ryttere, men uden gamle tal: profilen bygger på udfyldte tal.
  const filled = nearTie.map((r) => withAlias(withoutStats(r), abilitiesFromStats(r)));
  const on = deriveTeamIdentityProfile({ team: team(filled) });
  assert.equal(on.primary_specialization, "balanced");
  assert.equal(on.secondary_specialization, legacyProfile.primary_specialization);
  // Kun gamle tal (også med evne-rækken på): uændret, ingen balanceret.
  const legacyOn = deriveTeamIdentityProfile({ team: team(nearTie.map((r) => withAlias(r))) });
  assert.equal(legacyOn.primary_specialization, legacyProfile.primary_specialization);
  assert.notEqual(legacyOn.primary_specialization, "balanced");
});

test("1A: tydelig margen eller slukket kontakt ændrer intet", () => {
  assert.deepEqual(applyNearTieBalanced([["gc", 70], ["sprint", 68]], [withAlias(withoutStats(legacyRider(CLIMBER)))]), { primary: "gc", secondary: "sprint" });
  assert.deepEqual(applyNearTieBalanced([["gc", 70], ["sprint", 69.5]], [withoutStats(legacyRider(CLIMBER))]), { primary: "gc", secondary: "sprint" });
  assert.deepEqual(applyNearTieBalanced([["gc", 70], ["sprint", 69.5]], [withAlias(withoutStats(legacyRider(CLIMBER)))]), { primary: "balanced", secondary: "gc" });
  assert.deepEqual(applyNearTieBalanced([["balanced", 70], ["gc", 69.5]], [withAlias(withoutStats(legacyRider(CLIMBER)))]), { primary: "balanced", secondary: "gc" });
  assert.equal(riderUsesFilledStats(withAlias(legacyRider(CLIMBER))), false);
});

test("1A: en forskel på præcis grænsen tæller som inden for, trods flydende komma", () => {
  const filled = [withAlias(withoutStats(legacyRider(CLIMBER)))];
  const next = 63.4;
  const top = Math.round((next + BOARD_PROFILE_NEAR_TIE_MARGIN) * 10) / 10; // differencen ligger lidt over grænsen i flydende komma
  assert.ok(top - next > BOARD_PROFILE_NEAR_TIE_MARGIN, "prøven skal ramme flydende komma-fejlen");
  assert.equal(isNearTie(top, next), true);
  assert.deepEqual(applyNearTieBalanced([["sprint", top], ["gc", next]], filled), { primary: "balanced", secondary: "sprint" });
  // Lige over grænsen: uændret.
  const over = Math.round((top + 0.1) * 10) / 10;
  assert.equal(isNearTie(over, next), false);
  assert.deepEqual(applyNearTieBalanced([["sprint", over], ["gc", next]], filled), { primary: "sprint", secondary: "gc" });
  // Grænsen bor i CALIBRATION.
  assert.equal(BOARD_PROFILE_NEAR_TIE_MARGIN, CALIBRATION.boardProfileNearTieMargin);
});

// ── Hold uden gamle tal og blandede hold ───────────────────────────────────

test("hold uden gamle tal: slukket ser nuller, tændt ser holdets rigtige profil", () => {
  const legacy = climbSquad();
  const offRows = legacy.map(withoutStats);
  const onRows = legacy.map((r) => withAlias(withoutStats(r), abilitiesFromStats(r)));

  const off = deriveTeamIdentityProfile({ team: team(offRows) });
  const on = deriveTeamIdentityProfile({ team: team(onRows) });
  const truth = deriveTeamIdentityProfile({ team: team(legacy) });

  assert.equal(off.primary_specialization, "youth");
  assert.equal(on.primary_specialization, truth.primary_specialization);
  assert.equal(on.primary_specialization, "gc");
  assert.equal(on.secondary_specialization, truth.secondary_specialization);
});

test("blandet hold: ryttere med og uden gamle tal tæller på samme skala", () => {
  const legacy = sprintSquad();
  const mixed = legacy.map((r, i) => (i % 2 === 0 ? withAlias(withoutStats(r), abilitiesFromStats(r)) : withAlias(r)));
  const truth = deriveTeamIdentityProfile({ team: team(legacy) });
  const on = deriveTeamIdentityProfile({ team: team(mixed) });
  assert.equal(on.primary_specialization, truth.primary_specialization);
  assert.equal(on.secondary_specialization, truth.secondary_specialization);
});

// ── Sæsonskiftets læsesti (economyEngine.loadHumanSeasonEndTeams) ─────────

function seasonEndClient({ flagValue, riders }) {
  const seen = { riderSelect: null };
  const ranged = (rows) => ({
    eq() { return this; },
    in() { return this; },
    order() { return this; },
    limit(count) { return Promise.resolve({ data: rows.slice(0, count), error: null }); },
    range(from, to) { return Promise.resolve({ data: rows.slice(from, to + 1), error: null }); },
  });
  const embed = (select, rider) => {
    const out = { ...rider.row };
    const aliased = select.includes(`${BOARD_ABILITIES_ALIAS}:rider_derived_abilities(`);
    const plain = /(^|[ ,])rider_derived_abilities\(/.test(select);
    if (aliased) out[BOARD_ABILITIES_ALIAS] = { ...rider.abilities };
    if (plain) out.rider_derived_abilities = { ...rider.abilities };
    return out;
  };
  const client = {
    from(table) {
      if (table === "app_config") return fakeFlagClient(flagValue).from(table);
      if (table === "teams") return { select() { return ranged([{ id: "t1", division: 2, is_ai: false }]); } };
      if (table === "board_profiles") return { select() { return ranged([]); } };
      if (table === "riders") {
        return {
          select(select) {
            if (select !== "id, team_id") seen.riderSelect = select; // kontrollæsningen af hold tæller ikke
            return ranged(riders.map((r) => embed(select, r)));
          },
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  };
  return { client, seen };
}

test("sæsonskiftet: slukket bruger den gamle select og U25-join; tændt aliaset; U25 ens", async () => {
  const source = climbSquad();
  const riders = source.map((r) => ({ row: { team_id: "t1", ...withoutStats(r) }, abilities: abilitiesFromStats(r) }));

  const off = seasonEndClient({ flagValue: "off", riders });
  const [offTeam] = await loadHumanSeasonEndTeams(off.client, { now });
  assert.equal(
    off.seen.riderSelect,
    `team_id, ${BOARD_IDENTITY_RIDER_SELECT}, rider_derived_abilities(${U25_ABILITY_KEYS.join(", ")})`,
  );
  assert.ok(offTeam.riders.every((r) => !(BOARD_ABILITIES_ALIAS in r)));

  const on = seasonEndClient({ flagValue: "on", riders });
  const [onTeam] = await loadHumanSeasonEndTeams(on.client, { now });
  assert.equal(on.seen.riderSelect, boardIdentityRiderSelectFor(true, { prefix: "team_id" }));
  assert.ok(onTeam.riders.every((r) => BOARD_ABILITIES_ALIAS in r && !("rider_derived_abilities" in r)));

  // U25-målet: samme evner før og efter, nu via aliaset.
  assert.ok(computeU25StatSum(offTeam.riders) > 0);
  assert.equal(computeU25StatSum(onTeam.riders), computeU25StatSum(offTeam.riders));

  // Profilen: slukket ser nuller, tændt holdets rigtige profil.
  assert.equal(deriveTeamIdentityProfile({ team: offTeam }).primary_specialization, "youth");
  assert.equal(
    deriveTeamIdentityProfile({ team: onTeam }).primary_specialization,
    deriveTeamIdentityProfile({ team: team(source) }).primary_specialization,
  );
});
