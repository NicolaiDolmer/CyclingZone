import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  seasonResetFatigue,
  applySeasonFatigueReset,
  SEASON_FATIGUE_RESET,
  SEASON_FATIGUE_RESET_FLAG_KEY,
} from "./seasonFatigueReset.js";
import { nextFatigue } from "./riderCondition.js";

// ─── Ren kerne ────────────────────────────────────────────────────────────────

test("mode 'off' er identitet (clampet + afrundet)", () => {
  assert.equal(seasonResetFatigue({ fatigue: 87, mode: "off" }), 87);
  assert.equal(seasonResetFatigue({ fatigue: 143, mode: "off" }), 100);
  assert.equal(seasonResetFatigue({ fatigue: -5, mode: "off" }), 0);
  assert.equal(seasonResetFatigue({ fatigue: 42.6, mode: "off" }), 43);
});

const START = SEASON_FATIGUE_RESET.SEASON_START_FATIGUE;

test("mode 'full' sender alle på startniveauet, uanset udgangspunkt (#7282)", () => {
  assert.ok(SEASON_FATIGUE_RESET.SEASON_START_FATIGUE > 0);
  for (const f of [0, 1, START - 1, START, START + 1, 50, 99, 100, null]) {
    assert.equal(seasonResetFatigue({ fatigue: f, mode: "full" }), START);
  }
});

test("mode 'rest_days' matcher den ægte daglige model dag for dag", () => {
  // Ingen egen matematik i modulet — restitution SKAL komme fra riderCondition.
  let expected = 100;
  for (let i = 0; i < 3; i++) {
    expected = nextFatigue({ fatigue: expected, intensity: "rest", recoveryAbility: 50 });
  }
  assert.equal(
    seasonResetFatigue({ fatigue: 100, recoveryAbility: 50, mode: "rest_days", restDays: 3 }),
    expected
  );
});

test("rest_days er monotont: flere dage kan aldrig give mere træthed", () => {
  let prev = 100;
  for (let d = 0; d <= 6; d++) {
    const v = seasonResetFatigue({ fatigue: 100, recoveryAbility: 50, mode: "rest_days", restDays: d });
    assert.ok(v <= prev, `dag ${d}: ${v} > ${prev}`);
    prev = v;
  }
  assert.equal(prev, 0, "6 hviledage skal ende i 0");
});

test("høj recovery-evne restituerer hurtigere end lav", () => {
  const lav = seasonResetFatigue({ fatigue: 100, recoveryAbility: 10, mode: "rest_days", restDays: 3 });
  const høj = seasonResetFatigue({ fatigue: 100, recoveryAbility: 99, mode: "rest_days", restDays: 3 });
  assert.ok(høj < lav, `høj (${høj}) skal være under lav (${lav})`);
});

test("resultatet er altid et heltal i 0-100", () => {
  for (const f of [0, 13, 37, 64, 100]) {
    for (const d of [0, 1, 2, 3, 5]) {
      const v = seasonResetFatigue({ fatigue: f, recoveryAbility: 73, mode: "rest_days", restDays: d });
      assert.ok(Number.isInteger(v) && v >= 0 && v <= 100, `f=${f} d=${d} → ${v}`);
    }
  }
});

test("korrupt/manglende træthed behandles som 0, ikke NaN", () => {
  assert.equal(seasonResetFatigue({ fatigue: null, mode: "rest_days", restDays: 2 }), 0);
  assert.equal(seasonResetFatigue({ fatigue: undefined, mode: "off" }), 0);
  assert.equal(seasonResetFatigue({ fatigue: "ikke-et-tal", mode: "off" }), 0);
});

test("ukendt mode kaster (ingen tavs fallback til en anden balance)", () => {
  assert.throws(() => seasonResetFatigue({ fatigue: 50, mode: "halv" }), /ukendt mode/);
});

test("determinisme: samme input giver samme output", () => {
  const a = seasonResetFatigue({ fatigue: 91, recoveryAbility: 44, mode: "rest_days", restDays: 3 });
  const b = seasonResetFatigue({ fatigue: 91, recoveryAbility: 44, mode: "rest_days", restDays: 3 });
  assert.equal(a, b);
});

// ─── apply-laget ──────────────────────────────────────────────────────────────

function buildMockSupabase({ conditions = [], abilities = [] } = {}) {
  const capture = { upserts: [], flagReads: [] };
  const supabase = {
    from(table) {
      if (table === "rider_condition") {
        const api = {
          select() { return api; },
          order() { return api; },
          range(from, to) {
            return Promise.resolve({ data: conditions.slice(from, to + 1), error: null });
          },
          upsert(rows) {
            capture.upserts.push(...rows);
            return Promise.resolve({ error: null });
          },
        };
        return api;
      }
      if (table === "rider_derived_abilities") {
        const api = {
          select() { return api; },
          in(_col, ids) {
            return Promise.resolve({
              data: abilities.filter((a) => ids.includes(a.rider_id)),
              error: null,
            });
          },
        };
        return api;
      }
      throw new Error(`uventet tabel: ${table}`);
    },
  };
  return { supabase, capture };
}

test("flag off → ingen læsning, ingen skrivning, nuværende adfærd", async () => {
  const { supabase, capture } = buildMockSupabase({ conditions: [{ rider_id: "r1", fatigue: 100 }] });
  const res = await applySeasonFatigueReset({ supabase, isEnabled: async () => false });
  assert.deepEqual(res, { ran: false, reason: "flag_off" });
  assert.equal(capture.upserts.length, 0);
});

test("apply skriver KUN de ryttere hvis træthed faktisk ændrer sig", async () => {
  const { supabase, capture } = buildMockSupabase({
    conditions: [
      { rider_id: "r1", fatigue: 100 },
      { rider_id: "r2", fatigue: START },  // allerede på startniveauet → ingen skrivning
      { rider_id: "r3", fatigue: 40 },
    ],
  });
  const res = await applySeasonFatigueReset({
    supabase, isEnabled: async () => true, mode: "full", now: new Date("2026-07-26T19:30:00Z"),
  });
  assert.equal(res.ran, true);
  assert.equal(res.riders, 3);
  assert.equal(res.changed, 2);
  assert.deepEqual(capture.upserts.map((r) => r.rider_id).sort(), ["r1", "r3"]);
  assert.ok(capture.upserts.every((r) => r.fatigue === START));
  // form/injured_until må ALDRIG være med i payloaden.
  assert.ok(capture.upserts.every((r) => !("form" in r) && !("injured_until" in r)));
});

test("apply rapporterer gennemsnittet før og efter", async () => {
  const { supabase } = buildMockSupabase({
    conditions: [
      { rider_id: "r1", fatigue: 100 },
      { rider_id: "r2", fatigue: 50 },
    ],
  });
  const res = await applySeasonFatigueReset({ supabase, isEnabled: async () => true, mode: "full" });
  assert.equal(res.avgBefore, 75);
  assert.equal(res.avgAfter, START);
});

test("dryRun beregner alt, men skriver intet", async () => {
  const { supabase, capture } = buildMockSupabase({
    conditions: [{ rider_id: "r1", fatigue: 100 }],
    abilities: [{ rider_id: "r1", recovery: 50 }],
  });
  const res = await applySeasonFatigueReset({ supabase, isEnabled: async () => true, dryRun: true });
  assert.equal(res.dryRun, true);
  assert.equal(res.changed, 1);
  assert.equal(capture.upserts.length, 0);
});

test("rest_days bruger rytterens EGEN recovery-evne fra abilities-tabellen", async () => {
  const { supabase, capture } = buildMockSupabase({
    conditions: [
      { rider_id: "sløv", fatigue: 100 },
      { rider_id: "hurtig", fatigue: 100 },
    ],
    abilities: [
      { rider_id: "sløv", recovery: 10 },
      { rider_id: "hurtig", recovery: 99 },
    ],
  });
  await applySeasonFatigueReset({
    supabase, isEnabled: async () => true, mode: "rest_days", restDays: 3,
  });
  const by = new Map(capture.upserts.map((r) => [r.rider_id, r.fatigue]));
  assert.ok(by.get("hurtig") < by.get("sløv"),
    `hurtig (${by.get("hurtig")}) skal restituere mere end sløv (${by.get("sløv")})`);
});

test("defaults er de owner-gatede værdier", () => {
  assert.equal(SEASON_FATIGUE_RESET_FLAG_KEY, "season_fatigue_reset_enabled");
  // Ejer-beslutning 2026-07-26: fuld nulstilling, IKKE 3 hviledage.
  assert.equal(SEASON_FATIGUE_RESET.MODE, "full");
});

// ─── Idempotens ───────────────────────────────────────────────────────────────
// Cutoveren køres af et menneske under tidspres. "Kør den lige igen for en
// sikkerheds skyld" er en realistisk handling, og trætheds-siden har bevidst
// INGEN claim-tabel (modsat akademi-optagelsen). Sikkerheden hviler derfor helt
// på at afbildningen er idempotent — det bevises her, ikke antages.

test("shipped mode er en idempotent afbildning over hele 0-100", () => {
  // Forward-guard: skifter nogen MODE tilbage til rest_days (som konvergerer mod
  // 0 dag for dag i stedet for at ramme et fikspunkt), fejler denne test.
  for (let f = 0; f <= 100; f++) {
    const once = seasonResetFatigue({ fatigue: f, mode: SEASON_FATIGUE_RESET.MODE });
    const twice = seasonResetFatigue({ fatigue: once, mode: SEASON_FATIGUE_RESET.MODE });
    assert.equal(twice, once, `f=${f}: anden kørsel flyttede ${once} → ${twice}`);
  }
});

test("rest_days er til sammenligning IKKE idempotent (derfor er 'full' valgt)", () => {
  const once = seasonResetFatigue({ fatigue: 100, recoveryAbility: 50, mode: "rest_days", restDays: 3 });
  const twice = seasonResetFatigue({ fatigue: once, recoveryAbility: 50, mode: "rest_days", restDays: 3 });
  assert.ok(twice < once, "rest_days skal trække yderligere hviledage fra ved re-run");
});

// Mock hvor upserts faktisk lander i state'en, så anden kørsel læser resultatet
// af den første — dvs. den ægte gen-kørsels-situation.
function buildStatefulSupabase(initialConditions) {
  const state = new Map(initialConditions.map((c) => [c.rider_id, { ...c }]));
  const capture = { runs: [] };
  let current = null;
  const supabase = {
    from(table) {
      if (table !== "rider_condition") throw new Error(`uventet tabel: ${table}`);
      const api = {
        select() { return api; },
        order() { return api; },
        range(from, to) {
          const rows = [...state.values()]
            .sort((a, b) => String(a.rider_id).localeCompare(String(b.rider_id)))
            .slice(from, to + 1)
            .map((r) => ({ rider_id: r.rider_id, fatigue: r.fatigue }));
          return Promise.resolve({ data: rows, error: null });
        },
        upsert(rows) {
          for (const r of rows) {
            const prev = state.get(r.rider_id) || {};
            state.set(r.rider_id, { ...prev, ...r });
            current.push(r.rider_id);
          }
          return Promise.resolve({ error: null });
        },
      };
      return api;
    },
  };
  const run = async () => {
    current = [];
    const res = await applySeasonFatigueReset({ supabase, isEnabled: async () => true });
    capture.runs.push({ res, written: current });
    return res;
  };
  return { run, capture, state };
}

test("gen-kørsel af hele apply-laget er et no-op: nul skrivninger, changed 0", async () => {
  const { run } = buildStatefulSupabase([
    { rider_id: "r1", fatigue: 100 },
    { rider_id: "r2", fatigue: 63 },
    { rider_id: "r3", fatigue: START },
  ]);

  const first = await run();
  assert.equal(first.ran, true);
  assert.equal(first.riders, 3);
  assert.equal(first.changed, 2, "r1+r2 ændres, r3 var allerede på startniveauet");
  assert.equal(first.avgAfter, START);

  const second = await run();
  assert.equal(second.ran, true);
  assert.equal(second.riders, 3);
  assert.equal(second.changed, 0, "anden kørsel må ikke ændre noget");
  assert.equal(second.avgBefore, START);
  assert.equal(second.avgAfter, START);
});

test("gen-kørsel skriver bogstaveligt talt nul rækker til databasen", async () => {
  const { run, capture } = buildStatefulSupabase([
    { rider_id: "a", fatigue: 91 },
    { rider_id: "b", fatigue: 12 },
  ]);
  await run();
  await run();
  await run(); // tredje gang for en sikkerheds skyld — præcis operatørens instinkt
  assert.deepEqual(capture.runs.map((r) => r.written.length), [2, 0, 0]);
});

test("gen-kørsel rører ikke form/injured_until — heller ikke i første kørsel", async () => {
  const { run, capture, state } = buildStatefulSupabase([
    { rider_id: "r1", fatigue: 100, form: 72, injured_until: "2026-08-01" },
  ]);
  await run();
  await run();
  assert.ok(capture.runs[0].written.length === 1 && capture.runs[1].written.length === 0);
  assert.equal(state.get("r1").form, 72, "form må ikke være rørt");
  assert.equal(state.get("r1").injured_until, "2026-08-01", "injured_until må ikke være rørt");
  assert.equal(state.get("r1").fatigue, START);
});

test("boksen om sæsonskiftet viser den starttræthed, spillet bruger, på alle sprog (#4124)", () => {
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const races = JSON.parse(readFileSync(new URL(`../../frontend/public/locales/${lang}/races.json`, import.meta.url), "utf8"));
    const numbers = races.seasonView.changeover.items.fatigue.match(/\d+/g);
    assert.deepEqual(numbers, [String(SEASON_FATIGUE_RESET.SEASON_START_FATIGUE)], lang);
  }
});
