// #9545 · Bestyrelsens holdprofil fra evnerne 1-99, bag board_profile_abilities_9545.
//
// Dækker: hold uden gamle tal, blandede hold og hold med kun gamle tal; slukket kontakt =
// uændret adfærd; kalibreringen (hold med gamle tal beholder deres profil).

import test from "node:test";
import assert from "node:assert/strict";

import {
  BOARD_ABILITIES_ALIAS,
  BOARD_ABILITY_KEYS,
  BOARD_PROFILE_ABILITIES_FLAG_KEY,
  LEGACY_STAT_TO_ABILITY,
  abilityToLegacyScale,
  boardIdentityRiderSelectFor,
  evaluateBoardProfileAbilitiesFlag,
  isBoardProfileAbilitiesEnabled,
  legacyStatsFromAbilities,
  resolveBoardIdentityRiderSelect,
} from "./boardProfileAbilities9545.js";
import { BOARD_IDENTITY_RIDER_SELECT } from "./boardConstants.js";
import { deriveTeamIdentityProfile, computeSeasonOneIdentity } from "./boardIdentity.js";
import { computeU25StatSum, U25_ABILITY_KEYS } from "./boardGoals.js";
import { deriveAbilities } from "./abilityDerivation.js";
import { STAGE_FLAGS } from "./stageFlagCatalog.js";

const STAT_KEYS = Object.keys(LEGACY_STAT_TO_ABILITY);

const SPRINTER = { stat_fl: 72, stat_bj: 55, stat_kb: 60, stat_bk: 64, stat_tt: 58, stat_bro: 60, stat_sp: 80, stat_acc: 78, stat_udh: 62, stat_mod: 62, stat_res: 68, stat_ftr: 60 };
const CLIMBER = { stat_fl: 62, stat_bj: 80, stat_kb: 76, stat_bk: 68, stat_tt: 70, stat_bro: 55, stat_sp: 55, stat_acc: 58, stat_udh: 72, stat_mod: 70, stat_res: 72, stat_ftr: 64 };
const PUNCHEUR = { stat_fl: 70, stat_bj: 62, stat_kb: 66, stat_bk: 78, stat_tt: 60, stat_bro: 76, stat_sp: 66, stat_acc: 70, stat_udh: 66, stat_mod: 74, stat_res: 64, stat_ftr: 70 };

let seq = 0;
function legacyRider(stats, { u25 = false, nation = "DK" } = {}) {
  seq += 1;
  return { id: `r${seq}`, firstname: "R", lastname: String(seq), is_u25: u25, nationality_code: nation, popularity: 30, uci_points: 40, ...stats };
}
function withoutStats(rider) {
  const out = { ...rider };
  for (const k of STAT_KEYS) out[k] = null;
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

const sprintSquad = () => [
  ...Array.from({ length: 6 }, () => legacyRider(SPRINTER)),
  ...Array.from({ length: 4 }, () => legacyRider(CLIMBER, { u25: true })),
  ...Array.from({ length: 2 }, () => legacyRider(PUNCHEUR)),
];
const climbSquad = () => [
  ...Array.from({ length: 7 }, () => legacyRider(CLIMBER)),
  ...Array.from({ length: 3 }, () => legacyRider(SPRINTER, { u25: true })),
];

function fakeSupabase(flagValue, { fail = false } = {}) {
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

test("slukket, manglende række eller opslagsfejl giver præcis den gamle select-streng", async () => {
  assert.equal(await resolveBoardIdentityRiderSelect(fakeSupabase("off")), BOARD_IDENTITY_RIDER_SELECT);
  assert.equal(await resolveBoardIdentityRiderSelect(fakeSupabase(undefined)), BOARD_IDENTITY_RIDER_SELECT);
  assert.equal(await resolveBoardIdentityRiderSelect(fakeSupabase("on", { fail: true })), BOARD_IDENTITY_RIDER_SELECT);
  assert.equal(await resolveBoardIdentityRiderSelect(fakeSupabase("beta")), BOARD_IDENTITY_RIDER_SELECT);
  assert.equal(
    await resolveBoardIdentityRiderSelect(fakeSupabase("off"), { prefix: "team_id" }),
    `team_id, ${BOARD_IDENTITY_RIDER_SELECT}`,
  );
  assert.equal(await isBoardProfileAbilitiesEnabled(null), false);
});

test("tændt: select-strengen joiner evnerne under aliaset og dækker U25-nøglerne", async () => {
  const select = await resolveBoardIdentityRiderSelect(fakeSupabase("on"), { prefix: "team_id" });
  assert.ok(select.startsWith(`team_id, ${BOARD_IDENTITY_RIDER_SELECT}, `));
  assert.match(select, /board_abilities:rider_derived_abilities\(/);
  for (const k of U25_ABILITY_KEYS) assert.ok(BOARD_ABILITY_KEYS.includes(k), k);
  for (const k of Object.values(LEGACY_STAT_TO_ABILITY)) assert.ok(BOARD_ABILITY_KEYS.includes(k), k);
  assert.equal(boardIdentityRiderSelectFor(false), BOARD_IDENTITY_RIDER_SELECT);
});

// ── Kalibreringen ─────────────────────────────────────────────────────────

test("omregningen er den omvendte af afledningen (50→1, 85→99)", () => {
  assert.equal(abilityToLegacyScale(1), 50);
  assert.equal(abilityToLegacyScale(99), 85);
  assert.equal(abilityToLegacyScale(50), 67.5);
  assert.equal(abilityToLegacyScale(null), null);
  assert.equal(abilityToLegacyScale("x"), null);
  assert.equal(abilityToLegacyScale(140), 85);
  // Gamle tal inden for 50-85 kommer tilbage inden for afrundingen (35/98 ≈ 0,36 pr. evne-point).
  for (const stat of [50, 55, 61, 68, 74, 80, 85]) {
    const ability = deriveAbilities({}, { stat_fl: stat }).flat;
    assert.ok(Math.abs(abilityToLegacyScale(ability) - stat) <= 0.2, `${stat} → ${ability}`);
  }
});

test("rytter uden evne-række (eller slukket) læses fra stat_* som før", () => {
  assert.equal(legacyStatsFromAbilities(legacyRider(SPRINTER)), null);
  assert.equal(legacyStatsFromAbilities({ [BOARD_ABILITIES_ALIAS]: [] }), null);
  const partial = legacyStatsFromAbilities({ ...legacyRider(SPRINTER), [BOARD_ABILITIES_ALIAS]: { sprint: 99 } });
  assert.equal(partial.stat_sp, 85);
  assert.equal(partial.stat_fl, SPRINTER.stat_fl, "manglende evne falder tilbage til det gamle tal");
});

// ── Slukket = uændret ──────────────────────────────────────────────────────

test("slukket: rækker uden alias giver samme profil, også med sæsonskiftets egen evne-join", () => {
  const riders = sprintSquad();
  const before = deriveTeamIdentityProfile({ team: team(riders) });
  // economyEngine/weekendFinalization joiner rider_derived_abilities (U25-målet) uden alias.
  const withSeasonEndJoin = riders.map((r) => ({ ...r, rider_derived_abilities: abilitiesFromStats(withoutStats(r)) }));
  const after = deriveTeamIdentityProfile({ team: team(withSeasonEndJoin) });
  assert.deepEqual(after, before);
  assert.equal(before.primary_specialization, "sprint");
  // U25-summen er uændret for rækker uden alias.
  const noJoin = riders.map((r) => ({ ...r }));
  assert.equal(computeU25StatSum(noJoin), computeU25StatSum(riders));
});

// ── Hold uden gamle tal ────────────────────────────────────────────────────

test("hold uden gamle tal: slukket ser nuller, tændt ser den rigtige profil", () => {
  const legacy = climbSquad();
  const offRows = legacy.map(withoutStats);
  const onRows = legacy.map((r) => withAlias(withoutStats(r), abilitiesFromStats(r)));

  const off = deriveTeamIdentityProfile({ team: team(offRows) });
  const on = deriveTeamIdentityProfile({ team: team(onRows) });
  const truth = deriveTeamIdentityProfile({ team: team(legacy) });

  // Fejlen (slukket): alle evne-scorer er 0, så kun U25-andelen tæller.
  assert.equal(off.primary_specialization, "youth");
  // Rettelsen (tændt): samme profil som holdets rigtige evner giver.
  assert.equal(on.primary_specialization, truth.primary_specialization);
  assert.equal(on.primary_specialization, "gc");
  assert.equal(on.secondary_specialization, truth.secondary_specialization);
});

test("hold uden gamle tal: U25-målet tæller evnerne via aliaset", () => {
  const riders = climbSquad().map((r) => withAlias(withoutStats(r), Object.fromEntries(BOARD_ABILITY_KEYS.map((k) => [k, 40]))));
  const u25 = riders.filter((r) => r.is_u25).length;
  assert.equal(computeU25StatSum(riders), u25 * U25_ABILITY_KEYS.length * 40);
  assert.equal(computeU25StatSum(riders.map(({ [BOARD_ABILITIES_ALIAS]: _drop, ...r }) => r)), 0);
});

// ── Blandet hold ───────────────────────────────────────────────────────────

test("blandet hold: ryttere med og uden gamle tal tæller på samme skala", () => {
  const legacy = sprintSquad();
  // Halvdelen født med de nye evner (ingen stat_*), resten gamle ryttere uden evne-række.
  const mixed = legacy.map((r, i) => (i % 2 === 0 ? withAlias(withoutStats(r), abilitiesFromStats(r)) : r));

  const truth = deriveTeamIdentityProfile({ team: team(legacy) });
  const on = deriveTeamIdentityProfile({ team: team(mixed) });
  assert.equal(on.primary_specialization, truth.primary_specialization);
  assert.equal(on.secondary_specialization, truth.secondary_specialization);
});

// ── Kun gamle tal (kalibreringen) ──────────────────────────────────────────

test("kun gamle tal: tændt giver samme profil og næsten samme scorer som slukket", () => {
  for (const squad of [sprintSquad(), climbSquad()]) {
    const off = deriveTeamIdentityProfile({ team: team(squad) });
    const on = deriveTeamIdentityProfile({ team: team(squad.map((r) => withAlias(r))) });
    assert.equal(on.primary_specialization, off.primary_specialization);
    assert.equal(on.secondary_specialization, off.secondary_specialization);
    assert.equal(on.youth_level, off.youth_level);
    const s1Off = computeSeasonOneIdentity({ team: team(squad), riders: squad });
    const s1On = computeSeasonOneIdentity({ team: team(squad), riders: squad.map((r) => withAlias(r)) });
    assert.deepEqual(s1On, s1Off);
  }
});
