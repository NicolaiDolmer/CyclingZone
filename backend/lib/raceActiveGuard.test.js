// Tests for race-active forward-guard (#2074: tabt startfelt i igangværende løb).
import test from "node:test";
import assert from "node:assert/strict";
import {
  isRaceLineupFrozen,
  assertLineupMutationAllowed,
  detectInFlightRacesWithoutEntries,
} from "./raceActiveGuard.js";

// ── isRaceLineupFrozen (ren predikat) ──────────────────────────────────────────
test("isRaceLineupFrozen: stages_completed>0 = frosset (afvikling i gang)", () => {
  assert.equal(isRaceLineupFrozen({ status: "scheduled", stages_completed: 1 }), true);
  assert.equal(isRaceLineupFrozen({ status: "scheduled", stages_completed: 6 }), true);
});

test("isRaceLineupFrozen: stages_completed=0 og scheduled = ikke frosset (åben trup)", () => {
  assert.equal(isRaceLineupFrozen({ status: "scheduled", stages_completed: 0 }), false);
  assert.equal(isRaceLineupFrozen({ status: "scheduled", stages_completed: null }), false);
  assert.equal(isRaceLineupFrozen({ status: "scheduled" }), false);
});

test("isRaceLineupFrozen: completed = frosset (historik)", () => {
  assert.equal(isRaceLineupFrozen({ status: "completed", stages_completed: 0 }), true);
});

test("isRaceLineupFrozen: null/undefined = ikke frosset (defensivt)", () => {
  assert.equal(isRaceLineupFrozen(null), false);
  assert.equal(isRaceLineupFrozen(undefined), false);
});

// ── assertLineupMutationAllowed (prævention) ───────────────────────────────────
test("assertLineupMutationAllowed: kaster for igangværende løb (medsendt race)", async () => {
  await assert.rejects(
    () => assertLineupMutationAllowed({ raceId: "r1", race: { status: "scheduled", stages_completed: 2 }, label: "test" }),
    (err) => {
      assert.equal(err.code, "race_lineup_frozen");
      assert.match(err.message, /in-flight race r1/);
      return true;
    }
  );
});

test("assertLineupMutationAllowed: tillader ikke-startet løb (medsendt race)", async () => {
  await assert.doesNotReject(
    () => assertLineupMutationAllowed({ raceId: "r1", race: { status: "scheduled", stages_completed: 0 }, label: "test" })
  );
});

test("assertLineupMutationAllowed: slår løb op når race ikke medsendes, og kaster hvis frosset", async () => {
  const supabase = {
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        maybeSingle() { return Promise.resolve({ data: { status: "scheduled", stages_completed: 3 }, error: null }); },
      };
    },
  };
  await assert.rejects(
    () => assertLineupMutationAllowed({ supabase, raceId: "r9", label: "lookup" }),
    (err) => err.code === "race_lineup_frozen"
  );
});

test("assertLineupMutationAllowed: fail-open uden supabase og uden race (kalder-ansvar)", async () => {
  await assert.doesNotReject(() => assertLineupMutationAllowed({ raceId: "r1" }));
});

// #4534 (regression, live-fund 31/8): den tidligere #2637-bypass (allowRemovalOnly) er
// FJERNET — en igangværende lineup er låst i begge retninger, og et forældet flag fra en
// gammel kalder må ikke genåbne hullet.
test("assertLineupMutationAllowed: et forældet allowRemovalOnly-flag omgår IKKE frysningen (#4534)", async () => {
  await assert.rejects(
    () => assertLineupMutationAllowed({
      raceId: "r1", race: { status: "scheduled", stages_completed: 3 }, label: "test", allowRemovalOnly: true,
    }),
    (err) => err.code === "race_lineup_frozen"
  );
});

test("assertLineupMutationAllowed: FÆRDIGGJORT løb (status=completed) er låst", async () => {
  await assert.rejects(
    () => assertLineupMutationAllowed({
      raceId: "r1", race: { status: "completed", stages_completed: 8 }, label: "test",
    }),
    (err) => err.code === "race_lineup_frozen"
  );
});

test("assertLineupMutationAllowed: igangværende løb (stages_completed>0) er låst", async () => {
  await assert.rejects(
    () => assertLineupMutationAllowed({ raceId: "r1", race: { status: "scheduled", stages_completed: 3 }, label: "test" }),
    (err) => err.code === "race_lineup_frozen"
  );
});

// ── detectInFlightRacesWithoutEntries (detektion/alarm) ────────────────────────
// Fake-supabase: races-tabellen returnerer canned in-flight-løb; race_entries returnerer
// et count pr. race_id (head:true → { count }). eqs registreres så vi kan slå op.
function makeDetectSupabase({ inFlight = [], entryCountByRace = {} }) {
  return {
    from(table) {
      const state = { table, eqs: [] };
      const b = {
        select(_cols, opts) { state.opts = opts; return b; },
        eq(c, v) { state.eqs.push([c, v]); return b; },
        neq() { return b; },
        gt() { return b; },
        then(res, rej) {
          // races-listen (ingen count/head)
          return Promise.resolve({ data: inFlight, error: null }).then(res, rej);
        },
      };
      if (table === "race_entries") {
        // head-count-query: returnér { count } for det efterspurgte race_id.
        b.then = (res, rej) => {
          const raceId = state.eqs.find(([c]) => c === "race_id")?.[1];
          const count = entryCountByRace[raceId] ?? 0;
          return Promise.resolve({ count, data: null, error: null }).then(res, rej);
        };
      }
      return b;
    },
  };
}

test("detect: rapporterer igangværende løb med 0 entries", async () => {
  const supabase = makeDetectSupabase({
    inFlight: [
      { id: "lost", name: "La Corsa", stages: 7, stages_completed: 2, status: "scheduled" },
      { id: "ok", name: "Volta", stages: 5, stages_completed: 3, status: "scheduled" },
    ],
    entryCountByRace: { lost: 0, ok: 138 },
  });
  const { affected } = await detectInFlightRacesWithoutEntries({ supabase });
  assert.equal(affected.length, 1);
  assert.equal(affected[0].id, "lost");
  assert.equal(affected[0].stages_completed, 2);
});

test("detect: ingen affected når alle igangværende løb har entries", async () => {
  const supabase = makeDetectSupabase({
    inFlight: [{ id: "ok", name: "Volta", stages: 5, stages_completed: 3, status: "scheduled" }],
    entryCountByRace: { ok: 138 },
  });
  const { affected } = await detectInFlightRacesWithoutEntries({ supabase });
  assert.deepEqual(affected, []);
});

test("detect: tom in-flight-liste → tomt resultat uden entry-opslag", async () => {
  const supabase = makeDetectSupabase({ inFlight: [] });
  const { affected } = await detectInFlightRacesWithoutEntries({ supabase });
  assert.deepEqual(affected, []);
});

// ── Genforsøg + læselig fejl (Sentry CYCLINGZONE-C0, 16/12) ────────────────────
// race_entries svarer med en kø af svar pr. kald, så et tabt kald kan efterfølges af et godt.
// Fast ur (AGENTS regel 16): testene må ikke læse væguret gennem funktionens standard-now.
const FIXED_NOW = new Date("2026-12-16T12:05:00.000Z");
function makeFlakySupabase({ inFlight, responses }) {
  const calls = { entries: 0 };
  return {
    calls,
    from(table) {
      const b = {
        select() { return b; }, eq() { return b; }, neq() { return b; }, gt() { return b; },
        then(res, rej) { return Promise.resolve({ data: inFlight, error: null }).then(res, rej); },
      };
      if (table === "race_entries") {
        b.then = (res, rej) => {
          const next = responses[Math.min(calls.entries, responses.length - 1)];
          calls.entries += 1;
          return Promise.resolve(next).then(res, rej);
        };
      }
      return b;
    },
  };
}
const ONE_RACE = [{ id: "r1", name: "Volta", stages: 5, stages_completed: 3, status: "scheduled" }];
// Et HEAD-svar uden krop: postgrest-js giver en tom besked.
const EMPTY_HEAD_ERROR = { count: null, data: null, error: { message: "" }, status: 503, statusText: "Service Unavailable" };

test("detect: ét tabt kald prøves igen og giver ingen fejl", async () => {
  const supabase = makeFlakySupabase({
    inFlight: ONE_RACE,
    responses: [EMPTY_HEAD_ERROR, { count: 138, data: null, error: null, status: 200 }],
  });
  const { affected } = await detectInFlightRacesWithoutEntries({ supabase, retryDelayMs: 0, now: FIXED_NOW });
  assert.deepEqual(affected, []);
  assert.equal(supabase.calls.entries, 2);
});

test("detect: to fejl i træk kaster med HTTP-status i beskeden, også når beskeden er tom", async () => {
  const supabase = makeFlakySupabase({ inFlight: ONE_RACE, responses: [EMPTY_HEAD_ERROR] });
  await assert.rejects(
    () => detectInFlightRacesWithoutEntries({ supabase, retryDelayMs: 0, now: FIXED_NOW }),
    (err) => {
      assert.match(err.message, /race_entries count \(r1\) failed after 2 attempts/);
      assert.match(err.message, /status=503 Service Unavailable/);
      assert.match(err.message, /\(tom fejlbesked\)/);
      return true;
    }
  );
  assert.equal(supabase.calls.entries, 2);
});

test("detect: netværksfejl (status 0) står i beskeden", async () => {
  const supabase = makeFlakySupabase({
    inFlight: ONE_RACE,
    responses: [{ count: null, data: null, error: { message: "TypeError: fetch failed", code: "" }, status: 0, statusText: "" }],
  });
  await assert.rejects(
    () => detectInFlightRacesWithoutEntries({ supabase, retryDelayMs: 0, now: FIXED_NOW }),
    /status=0 TypeError: fetch failed/
  );
});

test("detect: et svar uden antal er en fejl, aldrig en alarm om tabt startfelt", async () => {
  const supabase = makeFlakySupabase({
    inFlight: ONE_RACE,
    responses: [{ count: null, data: null, error: null, status: 200, statusText: "OK" }],
  });
  await assert.rejects(
    () => detectInFlightRacesWithoutEntries({ supabase, retryDelayMs: 0, now: FIXED_NOW }),
    /status=200 OK intet antal i svaret/
  );
});
