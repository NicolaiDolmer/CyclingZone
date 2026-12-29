import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  computeRaceDayCredits,
  computeResultBonusCredits,
  fetchPaidSponsorLedger,
  payRaceDaySponsorsToDate,
} from "./sponsorRaceDayIncome.js";
import { FINANCE_ACTOR_TYPE, FINANCE_REASON, FINANCE_RELATED_ENTITY } from "./economyConstants.js";
import { clearRaceResultsSnapshots } from "./raceResultsSnapshotCache.js";
import { SENIOR_SQUAD_OR_FILTER } from "./racePoolCatalog.js";

// #4010: snapshot-cachen er modul-global og lever derfor på tvaers af tests i
// samme fil. Fixtures her genbruger bevidst race-id "r1", saa uden en nulstilling
// ville test nr. 2 se test nr. 1's deltagere/podier. I produktion invalideres
// cachen af selve skrivestierne (stageResultRpc.js, raceResultsEngine.js,
// betaResetService.js) — det er samme API der kaldes her.
beforeEach(() => clearRaceResultsSnapshots());

test("kreditér per_race_day_rate × stages for hvert deltagende hold", () => {
  const credits = computeRaceDayCredits({
    race: { id: "r1", stages: 3 },
    participatingTeamIds: ["t1", "t2"],
    contractsByTeam: { t1: { per_race_day_rate: 2000 }, t2: { per_race_day_rate: 0 } },
  });
  assert.deepEqual(credits, [
    { teamId: "t1", amount: 6000, idempotencyKey: "sponsor_race_day:r1:t1" },
  ]);
});

test("endagsløb (stages udefineret) tæller som 1 dag", () => {
  const credits = computeRaceDayCredits({
    race: { id: "r2" },
    participatingTeamIds: ["t1"],
    contractsByTeam: { t1: { per_race_day_rate: 1500 } },
  });
  assert.equal(credits[0].amount, 1500);
});

// ─── #3316: ingen bagudbetaling for løb completet FØR mid-season-aktivering ────

test("computeRaceDayCredits: springer et hold over hvis kontraktens activated_at er EFTER løbets resultat-tidsstempel (ingen bagudbetaling)", () => {
  const credits = computeRaceDayCredits({
    race: { id: "r1", stages: 2 },
    participatingTeamIds: ["t1"],
    contractsByTeam: { t1: { per_race_day_rate: 1000, activated_at: "2026-08-04T12:00:00Z" } },
    resultTimeByTeam: { t1: "2026-08-04T10:00:00Z" }, // løbet blev completet FØR aktiveringen
  });
  assert.deepEqual(credits, []);
});

test("computeRaceDayCredits: krediterer normalt når resultatet er PÅ ELLER EFTER activated_at", () => {
  const credits = computeRaceDayCredits({
    race: { id: "r1", stages: 2 },
    participatingTeamIds: ["t1"],
    contractsByTeam: { t1: { per_race_day_rate: 1000, activated_at: "2026-08-04T12:00:00Z" } },
    resultTimeByTeam: { t1: "2026-08-04T12:00:00Z" }, // præcis aktiveringstidspunktet — tæller med
  });
  assert.equal(credits.length, 1);
  assert.equal(credits[0].amount, 2000);
});

test("computeRaceDayCredits: activated_at=NULL (season-start-aktiveret) filtrerer INTET, uanset resultTimeByTeam", () => {
  const credits = computeRaceDayCredits({
    race: { id: "r1", stages: 1 },
    participatingTeamIds: ["t1"],
    contractsByTeam: { t1: { per_race_day_rate: 1000, activated_at: null } },
    resultTimeByTeam: {}, // ukendt/manglende tidsstempel — ligegyldigt uden activated_at
  });
  assert.equal(credits.length, 1, "uændret adfærd for de ~200 eksisterende season-start-aktiverede kontrakter");
});

test("computeRaceDayCredits: activated_at sat men resultTimeByTeam mangler helt → afvises konservativt", () => {
  const credits = computeRaceDayCredits({
    race: { id: "r1", stages: 1 },
    participatingTeamIds: ["t1"],
    contractsByTeam: { t1: { per_race_day_rate: 1000, activated_at: "2026-08-04T12:00:00Z" } },
    resultTimeByTeam: {}, // intet tidsstempel for t1
  });
  assert.deepEqual(credits, [], "mangler bevis for at løbet er efter aktiveringen → afvis frem for at gætte");
});

test("computeResultBonusCredits: springer bonus over hvis resultatet er FØR kontraktens activated_at", () => {
  const credits = computeResultBonusCredits({
    race: { id: "r1" },
    stageResults: [{ team_id: "t1", rank: 1 }],
    contractsByTeam: {
      t1: { bonus_clauses: [{ type: "stage_win", amount: 6000 }], activated_at: "2026-08-04T12:00:00Z" },
    },
    remainingCapByTeam: {},
    resultTimeByTeam: { t1: "2026-08-04T10:00:00Z" },
  });
  assert.deepEqual(credits, []);
});

// ─── computeResultBonusCredits (#2948, 'results'-arketypen) ───────────────────

test("computeResultBonusCredits: tæller etapesejre (rank=1) og podier (rank 2-3) separat", () => {
  const credits = computeResultBonusCredits({
    race: { id: "r1" },
    stageResults: [
      { team_id: "t1", rank: 1 },
      { team_id: "t1", rank: 2 },
      { team_id: "t1", rank: 3 },
      { team_id: "t2", rank: 1 },
    ],
    contractsByTeam: {
      t1: { bonus_clauses: [{ type: "stage_win", amount: 6000 }, { type: "podium", amount: 2000 }] },
      t2: { bonus_clauses: [{ type: "stage_win", amount: 5000 }, { type: "podium", amount: 1000 }] },
    },
    remainingCapByTeam: {},
  });

  const t1 = credits.find((c) => c.teamId === "t1");
  assert.equal(t1.wins, 1);
  assert.equal(t1.podiums, 2);
  assert.equal(t1.amount, 6000 + 2 * 2000); // 10000
  assert.equal(t1.idempotencyKey, "sponsor_results:r1:t1");

  const t2 = credits.find((c) => c.teamId === "t2");
  assert.equal(t2.wins, 1);
  assert.equal(t2.podiums, 0);
  assert.equal(t2.amount, 5000);
});

test("computeResultBonusCredits: hold uden bonus-klausuler (fx safe/racing-kontrakter) ignoreres helt", () => {
  const credits = computeResultBonusCredits({
    race: { id: "r1" },
    stageResults: [{ team_id: "t1", rank: 1 }],
    contractsByTeam: { t1: { bonus_clauses: [] } }, // ingen stage_win/podium-klausul
    remainingCapByTeam: {},
  });
  assert.deepEqual(credits, []);
});

test("computeResultBonusCredits: hold uden kontrakt overhovedet ignoreres", () => {
  const credits = computeResultBonusCredits({
    race: { id: "r1" },
    stageResults: [{ team_id: "t-unknown", rank: 1 }],
    contractsByTeam: {},
    remainingCapByTeam: {},
  });
  assert.deepEqual(credits, []);
});

test("computeResultBonusCredits: kun rank 1-3 tæller (rank 4+ ignoreres)", () => {
  const credits = computeResultBonusCredits({
    race: { id: "r1" },
    stageResults: [{ team_id: "t1", rank: 4 }, { team_id: "t1", rank: 15 }],
    contractsByTeam: { t1: { bonus_clauses: [{ type: "stage_win", amount: 6000 }, { type: "podium", amount: 2000 }] } },
    remainingCapByTeam: {},
  });
  assert.deepEqual(credits, []);
});

test("computeResultBonusCredits: fælles results_cap klipper det udbetalte beløb (remainingCapByTeam)", () => {
  // 2 sejre × 6000 = 12000 rå, men kun 5000 tilbage af loftet → klippes til 5000.
  const credits = computeResultBonusCredits({
    race: { id: "r1" },
    stageResults: [{ team_id: "t1", rank: 1 }, { team_id: "t1", rank: 1 }],
    contractsByTeam: { t1: { bonus_clauses: [{ type: "stage_win", amount: 6000 }] } },
    remainingCapByTeam: { t1: 5000 },
  });
  assert.equal(credits.length, 1);
  assert.equal(credits[0].amount, 5000);
});

test("computeResultBonusCredits: remainingCapByTeam <= 0 giver ingen kredit (loft opbrugt)", () => {
  const credits = computeResultBonusCredits({
    race: { id: "r1" },
    stageResults: [{ team_id: "t1", rank: 1 }],
    contractsByTeam: { t1: { bonus_clauses: [{ type: "stage_win", amount: 6000 }] } },
    remainingCapByTeam: { t1: 0 },
  });
  assert.deepEqual(credits, []);
});

test("computeResultBonusCredits: remainingCapByTeam muterer IKKE (caller-ansvar)", () => {
  const remainingCapByTeam = { t1: 5000 };
  computeResultBonusCredits({
    race: { id: "r1" },
    stageResults: [{ team_id: "t1", rank: 1 }, { team_id: "t1", rank: 1 }],
    contractsByTeam: { t1: { bonus_clauses: [{ type: "stage_win", amount: 6000 }] } },
    remainingCapByTeam,
  });
  assert.equal(remainingCapByTeam.t1, 5000, "pure funktion — caller decrementer selv");
});

// ─── payRaceDaySponsorsToDate (I/O-sti) ────────────────────────────────────────
// Faithful mock modelleret efter prizePayoutEngine.test.js / sponsorContractsService.test.js.
// Dækker præcis de queries servicen laver:
//   races:            .select(...).or(senior-scope).eq("season_id").eq("status","completed")  (thenable)
//                     #5537: `.or(SENIOR_SQUAD_OR_FILTER)` anvendes som SQL ville gøre det
//                     (squad IS NULL OR squad = 'senior'); racesSquadColumnMissing
//                     simulerer skemaet fra før A2, hvor Postgres svarer 42703.
//   seasons:          .select("number").eq("id", seasonId).maybeSingle()   (#3316: aftalens sæsoner måles mod løbets sæson)
//   sponsor_contracts: læses med status- og sæsonfiltre, som mocken anvender på
//                     rækkerne ligesom databasen. Fixtures uden status/sæsoner er en
//                     aktiv aftale, der dækker sæsonen (kolonnerne er NOT NULL i drift).
//   race_results:     .select("team_id, result_type, rank").eq("race_id", id) (thenable)
//   finance_transactions:.select("idempotency_key").eq("season_id").in("type",[..]).range(from,to) (#3123 pre-filter)
//   sponsor_contracts.update({results_bonus_paid}).eq("id", id)              (registreres i state.updates)
//   rpc:              increment_balance_with_audit (via incrementBalanceWithAudit)
// rpc-mocken kører den ÆGTE incrementBalanceWithAudit-wrapper igennem, så vi tester
// hele I/O-stien — ikke en stubbet kredit-funktion.
function makeSupabase({
  races = [],
  racesSquadColumnMissing = false, // #5537: `races.squad` findes ikke endnu → 42703
  contracts = [],
  resultsByRaceId = {},     // { [raceId]: [{ team_id, result_type, rank }] }
  skipKeys = new Set(),     // idempotency_keys der skal returnere 23505 (skip)
  paidKeys = [],            // #3123: nøgler der allerede står i finance_transactions
  paidBonuses = [],         // #3316: bogførte bonusser i sæsonen — { raceId, teamId, amount }
  seasonNumber = 6,         // #3316: nummeret på den sæson, der udbetales for (null = ukendt)
  teamOwners = {},          // #3315: { [teamId]: userId } — sponsor_paid-notifikation
  failNotificationForUserIds = [], // #3315: simulerer en fejlende notifications-insert
} = {}) {
  const state = {
    rpcCalls: [], updates: [], keyPages: [], notifications: [], notificationInserts: [], raceResultsFetches: [],
    raceQueries: [], // #5537: én post pr. races-læsning — { or, referencedTable }
  };
  const failNotify = new Set(failNotificationForUserIds);
  const ledger = [
    ...paidKeys.map((key) => ({ idempotency_key: key, type: "sponsor_race_day", team_id: null, amount: 0 })),
    ...paidBonuses.map((b) => ({
      idempotency_key: `sponsor_results:${b.raceId}:${b.teamId}`,
      type: "sponsor_result_bonus", team_id: b.teamId, amount: b.amount,
    })),
  ];

  // #3316: sponsor_contracts-læsningen. Filtrene anvendes, som SQL ville gøre det.
  function contractsQuery() {
    const field = (row, col) => row[col]
      ?? { status: "active", start_season: seasonNumber, expires_after_season: seasonNumber }[col];
    const filters = [];
    const add = (fn) => { filters.push(fn); return b; };
    // Kopier, som fra en rigtig database: koden må ikke dele objekt med rækken.
    const rows = () => contracts.filter((row) => filters.every((fn) => fn(row))).map((row, i) => ({ id: `contract-${i}`, ...row }));
    const b = {
      select: () => b,
      order: () => b,
      eq: (col, val) => add((row) => field(row, col) === val),
      in: (col, vals) => add((row) => vals.includes(field(row, col))),
      lte: (col, val) => add((row) => field(row, col) <= val),
      gte: (col, val) => add((row) => field(row, col) >= val),
      gt: (col, val) => add((row) => field(row, col) > val),
      limit: (n) => Promise.resolve({ data: rows().slice(0, n), error: null }),
      then: (resolve) => resolve({ data: rows(), error: null }),
      // Som i databasen: kun rækker, der opfylder ALLE eq-filtre, bliver opdateret.
      update: (payload) => {
        const where = {};
        const u = {
          eq: (col, val) => { where[col] = val; return u; },
          then: (resolve) => {
            const hit = contracts.filter((c) => Object.entries(where)
              .every(([col, val]) => (c[col] ?? (col === "results_bonus_paid" ? 0 : undefined)) === val));
            for (const row of hit) {
              Object.assign(row, payload);
              state.updates.push({ payload, eq: { col: "id", val: where.id } });
            }
            return resolve({ error: null });
          },
        };
        return u;
      },
    };
    return b;
  }

  // #5537: races-læsningen. Senior-scopet anvendes her som SQL'en ville gøre det,
  // skrevet ud bogstaveligt (ikke via squads.js), så testen ikke låner prædikatet
  // den skal bevise.
  function racesQuery() {
    const call = { or: null, referencedTable: null };
    state.raceQueries.push(call);
    const b = {
      select: () => b,
      eq: () => b,
      or(filter, opts = {}) {
        call.or = filter;
        call.referencedTable = opts.referencedTable ?? null;
        return b;
      },
      then: (resolve) => {
        if (call.or !== null) {
          assert.equal(call.or, SENIOR_SQUAD_OR_FILTER, "races må kun scopes med senior-filteret");
          if (racesSquadColumnMissing) {
            return resolve({ data: null, error: { code: "42703", message: "column races.squad does not exist" } });
          }
          return resolve({ data: races.filter((r) => r.squad == null || r.squad === "senior"), error: null });
        }
        return resolve({ data: races, error: null });
      },
    };
    return b;
  }

  return {
    state,
    rpc(name, params) {
      assert.equal(name, "increment_balance_with_audit");
      state.rpcCalls.push({
        teamId: params.p_team_id,
        delta: params.p_delta,
        payload: params.p_finance_payload,
      });
      const key = params?.p_finance_payload?.idempotency_key;
      if (key && skipKeys.has(key)) {
        // Simulér uniq_finance_idempotency_key-konflikt → balanceRpc returnerer skipped.
        return Promise.resolve({ data: null, error: { code: "23505", message: "duplicate key" } });
      }
      return Promise.resolve({ data: 100000, error: null });
    },
    from(table) {
      if (table === "races") return racesQuery();
      if (table === "sponsor_contracts") return contractsQuery();
      if (table === "seasons") {
        const b = {
          select: () => b,
          eq: () => b,
          maybeSingle: () => Promise.resolve({ data: seasonNumber == null ? null : { number: seasonNumber }, error: null }),
        };
        return b;
      }
      if (table === "finance_transactions") {
        // Modellerer PostgREST's range-baserede pagination over de betalte nøgler.
        //
        // Uden .order() returnerer mocken bevidst USTABIL rækkefølge pr. kald
        // (roteret), præcis som Postgres må gøre for en query uden ORDER BY. Det
        // gør pagineringstesten til en ægte guard: fjerner nogen .order(), hopper
        // nøgler mellem sider og testen fejler.
        let ordered = null;
        const b = {
          select: () => b,
          eq: () => b,
          in: () => b,
          order(col, { ascending = true } = {}) {
            ordered = { col, ascending };
            return b;
          },
          range(from, to) {
            let rows;
            if (ordered) {
              rows = [...ledger].sort((x, y) => (x.idempotency_key < y.idempotency_key ? -1 : 1));
              if (!ordered.ascending) rows.reverse();
            } else {
              // Ustabil plan-rækkefølge: roter én position pr. kald.
              const shift = state.keyPages.length % Math.max(ledger.length, 1);
              rows = [...ledger.slice(shift), ...ledger.slice(0, shift)];
            }
            const page = rows.slice(from, to + 1);
            state.keyPages.push({ from, to, returned: page.length, ordered });
            return Promise.resolve({ data: page, error: null });
          },
        };
        return b;
      }
      if (table === "race_results") {
        const b = {
          _raceId: null,
          select: () => b,
          eq(col, val) {
            if (col === "race_id") b._raceId = val;
            return b;
          },
          order: () => b,
          range(from, to) {
            const rows = resultsByRaceId[b._raceId] ?? [];
            // #4010: tael hver hentning, saa snapshot-cachen kan verificeres.
            if (from === 0) state.raceResultsFetches.push(b._raceId);
            return Promise.resolve({ data: rows.slice(from, to + 1), error: null });
          },
          // #3315: uden .range() (dvs. et upagineret kald, som buggen så ud før
          // fixet) simulerer vi PostgREST's stille 1000-rækkers-loft, så en
          // regressionstest der lægger et kvalificerende resultat efter række
          // 1000 rent faktisk fejler mod den upaginerede kode.
          then: (resolve) =>
            resolve({ data: (resultsByRaceId[b._raceId] ?? []).slice(0, 1000), error: null }),
        };
        return b;
      }
      // #3315: notifyTeamOwner's ejer-opslag — .select("user_id").eq("id", teamId).single()
      if (table === "teams") {
        let teamId = null;
        const b = {
          select: () => b,
          eq(_col, val) {
            teamId = val;
            return b;
          },
          single: () =>
            Promise.resolve({ data: { user_id: teamOwners[teamId] ?? null }, error: null }),
        };
        return b;
      }
      // #3315: notifyUser's dedup-opslag + insert.
      if (table === "notifications") {
        const q = {
          eq() { return q; },
          gte() { return q; },
          is() { return q; },
          order() { return q; },
          limit() { return Promise.resolve({ data: [], error: null }); },
        };
        return {
          select() { return q; },
          insert(row) {
            if (failNotify.has(row.user_id)) {
              return Promise.resolve({ data: null, error: { code: "23514", message: "notifications_type_check violation" } });
            }
            state.notificationInserts.push(row);
            state.notifications.push({ id: `notification-${state.notificationInserts.length}`, ...row });
            return Promise.resolve({ data: row, error: null });
          },
        };
      }
      throw new Error(`uventet tabel: ${table}`);
    },
  };
}

test("payRaceDaySponsorsToDate krediterer per_race_day_rate × stages til deltagende hold med aktiv kontrakt", async () => {
  const supabase = makeSupabase({
    races: [{ id: "r1", stages: 3, status: "completed" }],
    contracts: [
      { id: "c1", team_id: "t1", per_race_day_rate: 2000 },
      { id: "c2", team_id: "t2", per_race_day_rate: 1000 },
    ],
    resultsByRaceId: {
      r1: [{ team_id: "t1", result_type: "stage" }, { team_id: "t2", result_type: "stage" }, { team_id: "t1", result_type: "stage" }], // t1 duplet → dedupes
    },
  });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  assert.deepEqual(result, { credited: 2, result_bonuses: 0 });
  // Kun race-day-kreditter (ingen bonus_clauses) — 2 rpc-kald.
  assert.equal(supabase.state.rpcCalls.length, 2);

  // t1: 2000 × 3 stages = 6000, korrekt idempotency_key + audit-felter.
  const t1 = supabase.state.rpcCalls.find((c) => c.teamId === "t1");
  assert.ok(t1, "forventede en kredit for t1");
  assert.equal(t1.delta, 6000);
  assert.equal(t1.payload.amount, 6000);
  assert.equal(t1.payload.idempotency_key, "sponsor_race_day:r1:t1");
  assert.equal(t1.payload.type, "sponsor_race_day");
  assert.equal(t1.payload.reason_code, FINANCE_REASON.SPONSOR_RACE_DAY);
  assert.equal(t1.payload.related_entity_type, FINANCE_RELATED_ENTITY.RACE);
  assert.equal(t1.payload.related_entity_id, "r1");
  assert.equal(t1.payload.actor_type, FINANCE_ACTOR_TYPE.SYSTEM); // default
  assert.equal(t1.payload.season_id, "season-1");
  assert.equal(t1.payload.race_id, "r1");

  // t2: 1000 × 3 = 3000.
  const t2 = supabase.state.rpcCalls.find((c) => c.teamId === "t2");
  assert.ok(t2, "forventede en kredit for t2");
  assert.equal(t2.delta, 3000);
  assert.equal(t2.payload.idempotency_key, "sponsor_race_day:r1:t2");
});

test("payRaceDaySponsorsToDate springer hold med per_race_day_rate = 0 over", async () => {
  const supabase = makeSupabase({
    races: [{ id: "r1", stages: 2, status: "completed" }],
    contracts: [
      { id: "c1", team_id: "t1", per_race_day_rate: 0 },     // ingen per-dag → ingen kredit
      { id: "c2", team_id: "t2", per_race_day_rate: 1500 },
    ],
    resultsByRaceId: { r1: [{ team_id: "t1" }, { team_id: "t2" }] },
  });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  assert.deepEqual(result, { credited: 1, result_bonuses: 0 });
  assert.equal(supabase.state.rpcCalls.length, 1);
  assert.equal(supabase.state.rpcCalls[0].teamId, "t2");
  assert.equal(supabase.state.rpcCalls[0].delta, 3000); // 1500 × 2 stages
});

test("payRaceDaySponsorsToDate hold uden aktiv kontrakt får ingen kredit", async () => {
  const supabase = makeSupabase({
    races: [{ id: "r1", stages: 1, status: "completed" }],
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 1000 }],
    resultsByRaceId: { r1: [{ team_id: "t1" }, { team_id: "t-no-contract" }] },
  });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  assert.deepEqual(result, { credited: 1, result_bonuses: 0 });
  assert.equal(supabase.state.rpcCalls.length, 1);
  assert.equal(supabase.state.rpcCalls[0].teamId, "t1");
});

test("payRaceDaySponsorsToDate er idempotent: skipped credit (23505) tæller ikke i credited", async () => {
  // Begge hold forsøges kreditteret, men t1's idempotency_key er allerede brugt
  // (replay) → balanceRpc returnerer skipped → credited må IKKE inkrementere for t1.
  const supabase = makeSupabase({
    races: [{ id: "r1", stages: 2, status: "completed" }],
    contracts: [
      { id: "c1", team_id: "t1", per_race_day_rate: 2000 },
      { id: "c2", team_id: "t2", per_race_day_rate: 1000 },
    ],
    resultsByRaceId: { r1: [{ team_id: "t1" }, { team_id: "t2" }] },
    skipKeys: new Set(["sponsor_race_day:r1:t1"]),
  });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  // Begge fik et rpc-forsøg, men kun t2 talte (t1 var en dublet).
  assert.equal(supabase.state.rpcCalls.length, 2);
  assert.deepEqual(result, { credited: 1, result_bonuses: 0 });
});

test("payRaceDaySponsorsToDate: ingen completede løb → { credited: 0, result_bonuses: 0 } uden at kaste", async () => {
  const supabase = makeSupabase({ races: [] });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  assert.deepEqual(result, { credited: 0, result_bonuses: 0 });
  assert.equal(supabase.state.rpcCalls.length, 0);
});

test("payRaceDaySponsorsToDate: opts.actorType overstyrer default SYSTEM", async () => {
  const supabase = makeSupabase({
    races: [{ id: "r1", stages: 1, status: "completed" }],
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 1000 }],
    resultsByRaceId: { r1: [{ team_id: "t1" }] },
  });

  await payRaceDaySponsorsToDate("season-1", supabase, { actorType: FINANCE_ACTOR_TYPE.CRON });

  assert.equal(supabase.state.rpcCalls.length, 1);
  assert.equal(supabase.state.rpcCalls[0].payload.actor_type, FINANCE_ACTOR_TYPE.CRON);
});

// ─── #3316: ingen bagudbetaling for et løb completet FØR mid-season-aktivering (I/O-sti) ─

test("payRaceDaySponsorsToDate: BEVIS — et hold der fik sin sponsor-kontrakt aktiveret MIDT i sæsonen får INGEN kredit for et løb der allerede var completet FØR aktiveringen", async () => {
  const supabase = makeSupabase({
    races: [{ id: "r-old", stages: 2, status: "completed" }],
    // Kontrakten blev aktiveret 4/8 kl. 12:00 (mid-season, #3316) — MEN holdet
    // havde allerede kørt (og fået resultat i) r-old dagen før, uden kontrakt.
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 2000, activated_at: "2026-08-04T12:00:00Z" }],
    resultsByRaceId: {
      "r-old": [{ team_id: "t1", result_type: "stage", imported_at: "2026-08-03T09:00:00Z" }],
    },
  });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  assert.deepEqual(result, { credited: 0, result_bonuses: 0 }, "INGEN bagudbetaling for et løb kørt før aktiveringen");
  assert.equal(supabase.state.rpcCalls.length, 0, "intet rpc-kald overhovedet forsøgt for det gamle løb");
});

test("payRaceDaySponsorsToDate: samme hold krediteres normalt for et løb completet EFTER aktiveringen", async () => {
  const supabase = makeSupabase({
    races: [{ id: "r-new", stages: 2, status: "completed" }],
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 2000, activated_at: "2026-08-04T12:00:00Z" }],
    resultsByRaceId: {
      "r-new": [{ team_id: "t1", result_type: "stage", imported_at: "2026-08-05T09:00:00Z" }],
    },
  });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  assert.deepEqual(result, { credited: 1, result_bonuses: 0 });
  assert.equal(supabase.state.rpcCalls.length, 1);
  assert.equal(supabase.state.rpcCalls[0].delta, 4000); // 2000 × 2 stages
});

test("payRaceDaySponsorsToDate: to løb i samme sæson — kun det EFTER aktiveringen krediteres, det gamle springes stille over", async () => {
  const supabase = makeSupabase({
    races: [
      { id: "r-old", stages: 1, status: "completed" },
      { id: "r-new", stages: 1, status: "completed" },
    ],
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 1000, activated_at: "2026-08-04T12:00:00Z" }],
    resultsByRaceId: {
      "r-old": [{ team_id: "t1", imported_at: "2026-08-01T09:00:00Z" }],
      "r-new": [{ team_id: "t1", imported_at: "2026-08-04T15:00:00Z" }],
    },
  });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  assert.deepEqual(result, { credited: 1, result_bonuses: 0 });
  assert.equal(supabase.state.rpcCalls.length, 1);
  assert.equal(supabase.state.rpcCalls[0].payload.idempotency_key, "sponsor_race_day:r-new:t1");
});

test("payRaceDaySponsorsToDate: season-start-aktiveret kontrakt (activated_at=NULL) krediterer normalt uden filtrering", async () => {
  const supabase = makeSupabase({
    races: [{ id: "r1", stages: 1, status: "completed" }],
    // Ingen activated_at-felt overhovedet på rækken (ligesom alle eksisterende
    // season-start-aktiverede kontrakter FØR #3316-migrationen).
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 1000 }],
    resultsByRaceId: { r1: [{ team_id: "t1" }] }, // ingen imported_at overhovedet — stadig OK uden activated_at
  });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  assert.deepEqual(result, { credited: 1, result_bonuses: 0 });
});

// ─── Resultat-bonus-kreditering (#2948, 'results'-arketypen) — I/O-sti ────────

test("payRaceDaySponsorsToDate krediterer stage_win/podium-bonusser for etape-resultater og opdaterer results_bonus_paid", async () => {
  const supabase = makeSupabase({
    races: [{ id: "r1", stages: 1, status: "completed" }],
    contracts: [
      {
        id: "c1",
        team_id: "t1",
        per_race_day_rate: 500,
        bonus_clauses: [
          { type: "stage_win", amount: 6120 },
          { type: "podium", amount: 2380 },
          { type: "results_cap", amount: 170000 },
        ],
        results_bonus_paid: 0,
      },
    ],
    resultsByRaceId: {
      r1: [
        { team_id: "t1", result_type: "stage", rank: 1 },
        { team_id: "t1", result_type: "stage", rank: 3 },
        { team_id: "t1", result_type: "gc", rank: 1 }, // ikke 'stage' → ignoreres
      ],
    },
  });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  // 1 race-day-kredit + 1 resultat-bonus-kredit.
  assert.deepEqual(result, { credited: 1, result_bonuses: 1 });

  const bonusCall = supabase.state.rpcCalls.find((c) => c.payload.type === "sponsor_result_bonus");
  assert.ok(bonusCall, "forventede en resultat-bonus-kreditering");
  assert.equal(bonusCall.teamId, "t1");
  assert.equal(bonusCall.delta, 6120 + 2380); // 1 sejr + 1 podie
  assert.equal(bonusCall.payload.idempotency_key, "sponsor_results:r1:t1");
  assert.equal(bonusCall.payload.reason_code, FINANCE_REASON.SPONSOR_RESULT_BONUS);
  assert.equal(bonusCall.payload.related_entity_type, FINANCE_RELATED_ENTITY.RACE);
  // #3198-fund-7b: metadata.code skal findes så FinancePage kan vise oversat
  // tekst i stedet for den rå engelske description.
  assert.equal(bonusCall.payload.metadata?.code, "tx.sponsor.resultBonus");
  assert.equal(bonusCall.payload.metadata?.params?.wins, 1);
  assert.equal(bonusCall.payload.metadata?.params?.podiums, 1);

  // results_bonus_paid opdateret på kontrakten (persisteret loft-forbrug).
  assert.equal(supabase.state.updates.length, 1);
  assert.equal(supabase.state.updates[0].payload.results_bonus_paid, 6120 + 2380);
});

test("payRaceDaySponsorsToDate: results_cap begrænser den samlede resultat-bonus på tværs af løb", async () => {
  const contract = {
    id: "c1",
    team_id: "t1",
    per_race_day_rate: 0,
    bonus_clauses: [
      { type: "stage_win", amount: 6000 },
      { type: "results_cap", amount: 8000 },
    ],
    results_bonus_paid: 0,
  };
  const supabase = makeSupabase({
    races: [
      { id: "r1", stages: 1, status: "completed" },
      { id: "r2", stages: 1, status: "completed" },
    ],
    contracts: [contract],
    resultsByRaceId: {
      // 2 sejre i r1 (12000 rå) — klippes til loftet 8000.
      r1: [{ team_id: "t1", result_type: "stage", rank: 1 }, { team_id: "t1", result_type: "stage", rank: 1 }],
      // Endnu en sejr i r2 — loftet er allerede opbrugt (0 tilbage) → ingen kredit.
      r2: [{ team_id: "t1", result_type: "stage", rank: 1 }],
    },
  });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  assert.equal(result.result_bonuses, 1, "kun r1's (klippede) bonus krediteres — r2 rammer et opbrugt loft");
  const bonusCalls = supabase.state.rpcCalls.filter((c) => c.payload.type === "sponsor_result_bonus");
  assert.equal(bonusCalls.length, 1);
  assert.equal(bonusCalls[0].delta, 8000, "klippet til results_cap");
});

test("payRaceDaySponsorsToDate: hold uden klausuler (safe/racing) ignoreres i resultat-bonus, men får stadig race-day-indkomst", async () => {
  const supabase = makeSupabase({
    races: [{ id: "r1", stages: 1, status: "completed" }],
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 1000, bonus_clauses: [] }],
    resultsByRaceId: { r1: [{ team_id: "t1", result_type: "stage", rank: 1 }] },
  });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  assert.deepEqual(result, { credited: 1, result_bonuses: 0 });
  assert.equal(supabase.state.updates.length, 0, "ingen results_bonus_paid-opdatering uden klausuler");
});

// ─── #3315: race_results-pagination ────────────────────────────────────────────
// Rod-årsag: linje 163-167 hentede race_results UDEN paginering/.order() —
// PostgREST capper stille ved 1000 rækker, så etapeløb med 5000+ rækker droppede
// vinder-/podie-rækker vilkårligt og undertalte stage_win/podium-bonusser massivt
// (94% manko for ét ramt hold i prod, verificeret 4/8).

test("#3315: race_results paginerer forbi PostgREST's 1000-rækkers loft — kvalificerende resultat på side 2 tæller stadig", async () => {
  // 1005 ikke-kvalificerende fyldrækker (rank 50, intet hold med kontrakt) efterfulgt
  // af t1's etapesejr som række nr. 1006 — lander på side 2 (range(1000,1999)).
  // Uden paginering ville .slice(0,1000) afkorte sejrs-rækken væk.
  const filler = Array.from({ length: 1005 }, () => ({
    team_id: "t-filler",
    result_type: "stage",
    rank: 50,
  }));
  const winningRow = { team_id: "t1", result_type: "stage", rank: 1 };
  const supabase = makeSupabase({
    races: [{ id: "r1", stages: 1, status: "completed" }],
    contracts: [
      {
        id: "c1",
        team_id: "t1",
        per_race_day_rate: 0,
        bonus_clauses: [{ type: "stage_win", amount: 6000 }],
      },
    ],
    resultsByRaceId: { r1: [...filler, winningRow] },
  });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  assert.equal(
    result.result_bonuses, 1,
    "vinder-rækken efter række 1000 skal tælle med i resultat-bonussen"
  );
  const bonusCall = supabase.state.rpcCalls.find((c) => c.payload.type === "sponsor_result_bonus");
  assert.ok(bonusCall, "forventede en resultat-bonus-kreditering for t1's etapesejr på side 2");
  assert.equal(bonusCall.delta, 6000);
  assert.equal(bonusCall.payload.metadata?.params?.wins, 1);
});

// ─── #3315 (DEL 2b): sponsor_paid-notifikation pr. hold pr. løb ────────────────

test("payRaceDaySponsorsToDate: sender ÉN sponsor_paid-notifikation der dækker race-day + resultat-bonus samlet", async () => {
  const supabase = makeSupabase({
    races: [{ id: "r1", name: "Vuelta a Castilla", stages: 1, status: "completed" }],
    contracts: [
      {
        id: "c1",
        team_id: "t1",
        sponsor_name: "Vesna Robotics",
        per_race_day_rate: 1000,
        bonus_clauses: [{ type: "stage_win", amount: 6000 }],
        results_bonus_paid: 0,
      },
    ],
    resultsByRaceId: {
      r1: [{ team_id: "t1", result_type: "stage", rank: 1 }],
    },
    teamOwners: { t1: "user-1" },
  });

  await payRaceDaySponsorsToDate("season-1", supabase);

  assert.equal(
    supabase.state.notificationInserts.length, 1,
    "kun ÉN notifikation pr. hold pr. løb — race-day + bonus samlet, ikke to"
  );
  const notif = supabase.state.notificationInserts[0];
  assert.equal(notif.user_id, "user-1");
  assert.equal(notif.type, "sponsor_paid");
  assert.equal(notif.related_id, "r1");
  assert.match(notif.message, /Vesna Robotics/);
  assert.match(notif.message, /Vuelta a Castilla/);
  assert.match(notif.message, /7000/, "race-day (1000) + bonus (6000) = 7000 CZ$ samlet");
  assert.equal(notif.metadata.titleCode, "notif.sponsorPaid.raceDay.title");
  assert.equal(notif.metadata.messageCode, "notif.sponsorPaid.raceDay.message");
  assert.deepEqual(notif.metadata.messageParams, {
    sponsor: "Vesna Robotics",
    amount: 7000,
    race: "Vuelta a Castilla",
  });
});

test("payRaceDaySponsorsToDate: notifikations-beløbet er kun det FAKTISK krediterede (skipped credits tæller ikke med)", async () => {
  // t1's race-day-kredit er allerede bogført (idempotent replay) — kun bonussen
  // krediteres reelt denne gang. Notifikationsbeløbet skal afspejle det.
  const supabase = makeSupabase({
    races: [{ id: "r1", name: "Race", stages: 1, status: "completed" }],
    contracts: [
      {
        id: "c1",
        team_id: "t1",
        sponsor_name: "Vesna Robotics",
        per_race_day_rate: 1000,
        bonus_clauses: [{ type: "stage_win", amount: 6000 }],
        results_bonus_paid: 0,
      },
    ],
    resultsByRaceId: { r1: [{ team_id: "t1", result_type: "stage", rank: 1 }] },
    skipKeys: new Set(["sponsor_race_day:r1:t1"]),
    teamOwners: { t1: "user-1" },
  });

  await payRaceDaySponsorsToDate("season-1", supabase);

  assert.equal(supabase.state.notificationInserts.length, 1);
  assert.equal(supabase.state.notificationInserts[0].metadata.messageParams.amount, 6000);
});

test("payRaceDaySponsorsToDate: ingen kreditering for holdet → ingen notifikation", async () => {
  const supabase = makeSupabase({
    races: [{ id: "r1", name: "Race", stages: 1, status: "completed" }],
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 0, bonus_clauses: [] }],
    resultsByRaceId: { r1: [{ team_id: "t1", result_type: "stage", rank: 1 }] },
    teamOwners: { t1: "user-1" },
  });

  await payRaceDaySponsorsToDate("season-1", supabase);

  assert.equal(supabase.state.notificationInserts.length, 0);
});

test("payRaceDaySponsorsToDate: en fejlende sponsor_paid-notifikation vælter ikke payout-sweepen", async () => {
  const supabase = makeSupabase({
    races: [{ id: "r1", name: "Race", stages: 1, status: "completed" }],
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 1000 }],
    resultsByRaceId: { r1: [{ team_id: "t1" }] },
    teamOwners: { t1: "user-1" },
    failNotificationForUserIds: ["user-1"],
  });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  assert.deepEqual(result, { credited: 1, result_bonuses: 0 }, "kreditering skal stå ved magt selvom notifikationen fejler");
  assert.equal(supabase.state.notificationInserts.length, 0, "den fejlede insert blev ikke registreret");
});

// ─── #3123: pre-filter på allerede-bogførte nøgler ─────────────────────────────

test("#3123: andet tick rammer IKKE DB'en — allerede bogførte krediteringer genforsøges ikke", async () => {
  const opts = {
    races: [{ id: "r1", stages: 2, status: "completed" }],
    contracts: [
      { id: "c1", team_id: "t1", per_race_day_rate: 2000 },
      { id: "c2", team_id: "t2", per_race_day_rate: 1000 },
    ],
    resultsByRaceId: { r1: [{ team_id: "t1" }, { team_id: "t2" }] },
  };

  // Første tick: begge hold krediteres.
  const first = makeSupabase(opts);
  assert.deepEqual(await payRaceDaySponsorsToDate("season-1", first), {
    credited: 2,
    result_bonuses: 0,
  });
  const written = first.state.rpcCalls.map((c) => c.payload.idempotency_key);

  // Andet tick over samme data, med første ticks nøgler nu i finance_transactions.
  const second = makeSupabase({ ...opts, paidKeys: written });
  const result = await payRaceDaySponsorsToDate("season-1", second);

  assert.deepEqual(result, { credited: 0, result_bonuses: 0 });
  assert.equal(
    second.state.rpcCalls.length,
    0,
    "ingen RPC-kald overhovedet — 23505-stien må ikke rammes"
  );
});

test("#3123: resultat-bonus genforsøges ikke, og results_bonus_paid opdateres ikke igen", async () => {
  const opts = {
    races: [{ id: "r1", stages: 1, status: "completed" }],
    contracts: [
      {
        id: "c1",
        team_id: "t1",
        per_race_day_rate: 1000,
        bonus_clauses: [
          { type: "stage_win", amount: 5000 },
          { type: "results_cap", amount: 20000 },
        ],
        results_bonus_paid: 5000, // bonussen er allerede bogført
      },
    ],
    resultsByRaceId: { r1: [{ team_id: "t1", result_type: "stage", rank: 1 }] },
  };

  const supabase = makeSupabase({
    ...opts,
    paidKeys: ["sponsor_race_day:r1:t1", "sponsor_results:r1:t1"],
  });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  assert.deepEqual(result, { credited: 0, result_bonuses: 0 });
  assert.equal(supabase.state.rpcCalls.length, 0);
  assert.equal(
    supabase.state.updates.length,
    0,
    "loftet må ikke decrementeres igen — forbruget ligger allerede i results_bonus_paid"
  );
});

test("#3123: nye løb krediteres stadig når sæsonen har bogførte nøgler i forvejen", async () => {
  const supabase = makeSupabase({
    races: [
      { id: "r1", stages: 1, status: "completed" }, // allerede betalt
      { id: "r2", stages: 1, status: "completed" }, // nyt
    ],
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 1000 }],
    resultsByRaceId: { r1: [{ team_id: "t1" }], r2: [{ team_id: "t1" }] },
    paidKeys: ["sponsor_race_day:r1:t1"],
  });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  assert.deepEqual(result, { credited: 1, result_bonuses: 0 });
  assert.equal(supabase.state.rpcCalls.length, 1);
  assert.equal(supabase.state.rpcCalls[0].payload.idempotency_key, "sponsor_race_day:r2:t1");
});

test("#3123: nøgle-hentningen paginerer forbi PostgREST's 1000-rækkers loft", async () => {
  // 1001 bogførte nøgler + 1 upaid. Uden pagination ville nøgle nr. 1001 blive
  // afkortet væk og falde tilbage på 23505-stien.
  const paidKeys = Array.from({ length: 1001 }, (_, i) => `sponsor_race_day:r${i}:t1`);
  const races = Array.from({ length: 1002 }, (_, i) => ({
    id: `r${i}`,
    stages: 1,
    status: "completed",
  }));

  const supabase = makeSupabase({
    races,
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 1000 }],
    resultsByRaceId: Object.fromEntries(races.map((r) => [r.id, [{ team_id: "t1" }]])),
    paidKeys,
  });

  const result = await payRaceDaySponsorsToDate("season-1", supabase);

  assert.equal(supabase.state.keyPages.length, 2, "to sider hentet (1000 + 1)");
  assert.ok(
    supabase.state.keyPages.every((p) => p.ordered?.col === "idempotency_key"),
    "hver side SKAL være ordnet — offset-pagination uden ORDER BY kan springe nøgler over"
  );
  assert.deepEqual(result, { credited: 1, result_bonuses: 0 });
  assert.equal(supabase.state.rpcCalls.length, 1, "kun det ene ubetalte løb forsøges");
  assert.equal(supabase.state.rpcCalls[0].payload.idempotency_key, "sponsor_race_day:r1001:t1");
});

// ─── #4010: snapshot-cache for completede løb ────────────────────────────────
// Rod-årsag: sweepen kører hvert 5. minut og hentede ALLE race_results for ALLE
// completede løb ved hver tick — 203.849 kald, 1.038 s DB-tid og 1,9 TB
// buffer-trafik i døgnet (målt 20/8), næsten udelukkende for løb der for længst
// var betalt. Et completet løbs resultater er uforanderlige, så de afledte
// værdier caches. Testene her holder både genbrug OG invalidering fast.

test("#4010 completet løb hentes kun én gang på tværs af ticks", async () => {
  const supabase = makeSupabase({
    races: [{ id: "r1", stages: 2, status: "completed" }],
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 1000 }],
    resultsByRaceId: { r1: [{ team_id: "t1", result_type: "stage", rank: 1 }] },
  });

  await payRaceDaySponsorsToDate("s1", supabase);
  await payRaceDaySponsorsToDate("s1", supabase);
  await payRaceDaySponsorsToDate("s1", supabase);

  assert.deepEqual(supabase.state.raceResultsFetches, ["r1"],
    "tick 2 og 3 skal genbruge snapshottet i stedet for at hente race_results igen");
});

test("#4010 clearRaceResultsSnapshots tvinger en ny hentning", async () => {
  const supabase = makeSupabase({
    races: [{ id: "r1", stages: 2, status: "completed" }],
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 1000 }],
    resultsByRaceId: { r1: [{ team_id: "t1", result_type: "stage", rank: 1 }] },
  });

  await payRaceDaySponsorsToDate("s1", supabase);
  // Svarer til en resultat-skrivning i prod (stageResultRpc/raceResultsEngine/betaReset).
  clearRaceResultsSnapshots();
  await payRaceDaySponsorsToDate("s1", supabase);

  assert.deepEqual(supabase.state.raceResultsFetches, ["r1", "r1"]);
});

test("#4010 et løb der IKKE er completet caches aldrig", async () => {
  // Kun completede løb har uforanderlige resultater. Et igangværende etapeløb
  // får nye rækker mellem ticks, så det skal hentes forfra hver gang.
  const supabase = makeSupabase({
    races: [{ id: "r1", stages: 2, status: "in_progress" }],
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 1000 }],
    resultsByRaceId: { r1: [{ team_id: "t1", result_type: "stage", rank: 1 }] },
  });

  await payRaceDaySponsorsToDate("s1", supabase);
  await payRaceDaySponsorsToDate("s1", supabase);

  assert.deepEqual(supabase.state.raceResultsFetches, ["r1", "r1"]);
});

test("#4010 snapshottet bevarer sejre og podier på tværs af ticks", async () => {
  // Semantik-guard: snapshottet gemmer kun rank 1-3, fordi det er alt
  // computeResultBonusCredits læser. Bonusserne skal derfor være identiske i
  // tick 2 (fra cache) og tick 1 (fra DB) — her testet ved at nulstille de
  // betalte nøgler, så tick 2 forsøger den samme kreditering igen.
  const supabase = makeSupabase({
    races: [{ id: "r1", stages: 3, status: "completed" }],
    contracts: [{
      id: "c1", team_id: "t1", sponsor_name: "Vesna", per_race_day_rate: 0,
      bonus_clauses: [{ type: "stage_win", amount: 5000 }, { type: "podium", amount: 1000 }],
      results_bonus_paid: 0,
    }],
    resultsByRaceId: {
      r1: [
        { team_id: "t1", result_type: "stage", rank: 1 },
        { team_id: "t1", result_type: "stage", rank: 3 },
        { team_id: "t1", result_type: "stage", rank: 9 },   // uden for podiet
        { team_id: "t1", result_type: "gc", rank: 1 },      // ikke 'stage'
      ],
    },
  });

  await payRaceDaySponsorsToDate("s1", supabase);
  const firstTick = supabase.state.rpcCalls.map((c) => c.delta);
  supabase.state.rpcCalls.length = 0;
  await payRaceDaySponsorsToDate("s1", supabase);

  assert.deepEqual(firstTick, [6000], "1 sejr (5000) + 1 podie (1000)");
  assert.deepEqual(supabase.state.rpcCalls.map((c) => c.delta), firstTick,
    "cachet tick skal give præcis samme bonus som den DB-hentede");
  assert.deepEqual(supabase.state.raceResultsFetches, ["r1"]);
});

// ─── #5537 (S9, C3): kun seniorløb udbetaler ──────────────────────────────────
// Efter A2 bor U23-/juniorløb i samme races-tabel. Et ungdomsløb må hverken give
// løbsdags-indtægt, resultat-bonus, loft-forbrug eller en sponsor_paid-besked —
// ellers bliver ungdomstruppen en ny guldkilde for seniorkontrakten.

function youthAndSeniorFixture(extra = {}) {
  const contract = () => ({
    id: "c1", team_id: "t1", sponsor_name: "Sponsor A", per_race_day_rate: 1000,
    bonus_clauses: [
      { type: "stage_win", amount: 500 },
      { type: "podium", amount: 100 },
      { type: "results_cap", amount: 100000 },
    ],
    results_bonus_paid: 0,
  });
  const podium = () => [
    { team_id: "t1", result_type: "stage", rank: 1 },
    { team_id: "t1", result_type: "stage", rank: 2 },
  ];
  return makeSupabase({
    races: [
      { id: "r-senior", name: "Senior Race", stages: 2, status: "completed", squad: "senior" },
      { id: "r-u23", name: "U23 Race", stages: 3, status: "completed", squad: "u23" },
      { id: "r-junior", name: "Junior Race", stages: 1, status: "completed", squad: "junior" },
    ],
    contracts: [contract()],
    resultsByRaceId: { "r-senior": podium(), "r-u23": podium(), "r-junior": podium() },
    teamOwners: { t1: "user-a" },
    ...extra,
  });
}

test("#5537 ungdomsløb giver 0 kr.: ingen løbsdag, ingen bonus, intet loft-forbrug, ingen besked", async () => {
  const supabase = youthAndSeniorFixture();

  const result = await payRaceDaySponsorsToDate("s1", supabase);

  // Kontrol: seniorløbet udbetaler som altid (løbsdag + bonus).
  assert.deepEqual(result, { credited: 1, result_bonuses: 1 });
  assert.deepEqual(
    supabase.state.rpcCalls.map((c) => [c.payload.race_id, c.payload.type, c.delta]),
    [["r-senior", "sponsor_race_day", 2000], ["r-senior", "sponsor_result_bonus", 600]],
  );
  // Ungdomsløbenes resultater hentes slet ikke — de er aldrig kandidater.
  assert.deepEqual(supabase.state.raceResultsFetches, ["r-senior"]);
  // Loftet forbruges kun af seniorbonussen.
  assert.deepEqual(supabase.state.updates.map((u) => u.payload.results_bonus_paid), [600]);
  // Én sponsor_paid-besked, og den handler om seniorløbet.
  assert.equal(supabase.state.notificationInserts.length, 1);
  assert.equal(supabase.state.notificationInserts[0].related_id, "r-senior");
});

test("#5537 scopet ligger på races-læsningen selv (ikke et indlejret filter)", async () => {
  const supabase = youthAndSeniorFixture();

  await payRaceDaySponsorsToDate("s1", supabase);

  assert.deepEqual(supabase.state.raceQueries, [{ or: SENIOR_SQUAD_OR_FILTER, referencedTable: null }]);
});

test("#5537 skema fra før A2 (42703 på squad): ét fallback-kald uden scope, udbetaling som i dag", async () => {
  // Uden kolonnen kan intet ungdomsløb findes, så den uscopede læsning er ren senior.
  const supabase = makeSupabase({
    racesSquadColumnMissing: true,
    races: [{ id: "r1", stages: 2, status: "completed" }],
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 1000 }],
    resultsByRaceId: { r1: [{ team_id: "t1", result_type: "stage", rank: 5 }] },
  });

  const result = await payRaceDaySponsorsToDate("s1", supabase);

  assert.deepEqual(result, { credited: 1, result_bonuses: 0 });
  assert.deepEqual(supabase.state.rpcCalls.map((c) => c.delta), [2000]);
  assert.deepEqual(
    supabase.state.raceQueries.map((q) => q.or),
    [SENIOR_SQUAD_OR_FILTER, null],
    "første forsøg scoped, fallback uden scope",
  );
});

test("#5537 bit-identisk i dag: løb uden squad-felt (DEFAULT 'senior') udbetaler uændret", async () => {
  const supabase = makeSupabase({
    races: [{ id: "r1", stages: 3, status: "completed" }, { id: "r2", stages: 1, status: "completed", squad: null }],
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 1000 }],
    resultsByRaceId: { r1: [{ team_id: "t1", result_type: "stage", rank: 5 }], r2: [{ team_id: "t1", result_type: "gc", rank: 7 }] },
  });

  const result = await payRaceDaySponsorsToDate("s1", supabase);

  assert.deepEqual(result, { credited: 2, result_bonuses: 0 });
  assert.deepEqual(supabase.state.rpcCalls.map((c) => [c.payload.race_id, c.delta]), [["r1", 3000], ["r2", 1000]]);
});

// ─── #3316: en aftale udbetaler kun for løb i sine egne sæsoner ───────────────
// Skiftet fra sæson 6 til 7: aftalerne fornyes, mens sæson 6 stadig er den aktive,
// så sweepet når at køre med den NYE aftale som 'active'. Et sæson 6-løb skal
// stadig gøres op efter den aftale, der gjaldt i sæson 6.

const clauses = (cap = 100000) => [
  { type: "stage_win", amount: 5000 }, { type: "podium", amount: 1000 }, { type: "results_cap", amount: cap },
];
const s6Win = [{ team_id: "t1", result_type: "stage", rank: 1 }];
const oldSafe = (extra = {}) => ({
  id: "c-old", team_id: "t1", sponsor_name: "Old", status: "expired", variant: "safe",
  start_season: 6, expires_after_season: 6, per_race_day_rate: 0, bonus_clauses: [], results_bonus_paid: 0, ...extra,
});
const newResults = (extra = {}) => ({
  id: "c-new", team_id: "t1", sponsor_name: "New", status: "active", variant: "results",
  start_season: 7, expires_after_season: 7, per_race_day_rate: 3000, bonus_clauses: clauses(), results_bonus_paid: 0, ...extra,
});

test("#3316 skiftet: en ny resultataftale betaler ikke for gamle løb, når den gamle aftale var uden bonus", async () => {
  // Præcis forløbet 26/12: valgt på sæsonens sidste dag, aktiveret midt i skiftet,
  // sæson 6-løbet gjort op bagefter. activated_at er NULL efter et sæsonskifte.
  const contracts = [oldSafe(), newResults({ activated_at: null })];
  const supabase = makeSupabase({
    seasonNumber: 6,
    races: [{ id: "r6", name: "Race", stages: 2, status: "completed" }],
    contracts,
    resultsByRaceId: { r6: s6Win },
    teamOwners: { t1: "user-a" },
  });

  const result = await payRaceDaySponsorsToDate("season-6", supabase);

  assert.deepEqual(supabase.state.rpcCalls.map((c) => [c.payload.type, c.delta]), []);
  assert.deepEqual(result, { credited: 0, result_bonuses: 0 });
  assert.equal(contracts[1].results_bonus_paid, 0, "den nye aftales loft er urørt");
  assert.equal(supabase.state.notificationInserts.length, 0);
});

test("#3316 skiftet: et gammelt løb følger den udløbne aftale, både løbspenge, bonus og sponsornavn", async () => {
  const contracts = [
    oldSafe({ per_race_day_rate: 700, bonus_clauses: [{ type: "stage_win", amount: 200 }] }),
    newResults(),
  ];
  const supabase = makeSupabase({
    seasonNumber: 6,
    races: [{ id: "r6", name: "Race", stages: 2, status: "completed" }],
    contracts,
    resultsByRaceId: { r6: s6Win },
    teamOwners: { t1: "user-a" },
  });

  await payRaceDaySponsorsToDate("season-6", supabase);

  assert.deepEqual(
    supabase.state.rpcCalls.map((c) => [c.payload.type, c.delta]),
    [["sponsor_race_day", 1400], ["sponsor_result_bonus", 200]],
  );
  assert.equal(supabase.state.notificationInserts[0].metadata.messageParams.sponsor, "Old");
  assert.equal(contracts[1].results_bonus_paid, 0);
});

test("#3316 den nye aftale udbetaler som normalt for løb i sin egen sæson, og kun den", async () => {
  const contracts = [oldSafe({ per_race_day_rate: 700 }), newResults()];
  const supabase = makeSupabase({
    seasonNumber: 7,
    races: [{ id: "r7", stages: 1, status: "completed" }],
    contracts,
    resultsByRaceId: { r7: s6Win },
  });

  await payRaceDaySponsorsToDate("season-7", supabase);

  assert.deepEqual(
    supabase.state.rpcCalls.map((c) => [c.payload.type, c.delta]),
    [["sponsor_race_day", 3000], ["sponsor_result_bonus", 5000]],
  );
  assert.equal(contracts[1].results_bonus_paid, 5000);
});

test("#3316 afventende og erstattede aftaler udbetaler aldrig, heller ikke når sæsonen passer", async () => {
  const supabase = makeSupabase({
    seasonNumber: 7,
    races: [{ id: "r7", stages: 1, status: "completed" }],
    contracts: [newResults({ status: "pending" }), newResults({ id: "c-rep", status: "replaced" })],
    resultsByRaceId: { r7: s6Win },
  });

  await payRaceDaySponsorsToDate("season-7", supabase);

  assert.deepEqual(supabase.state.rpcCalls, []);
});

test("#3316 flerårig aftale midt i skiftet: gamle løb holder sig under den gamle sæsons loft og bruger ikke af det nye", async () => {
  // Aftalen dækker sæson 6-7. Skiftet har nulstillet tælleren (#4515), men i sæson 6
  // er 9.000 af loftet på 10.000 brugt. Et andet hold har allerede en sæson 7-aftale.
  const locked = {
    id: "c-lock", team_id: "t1", sponsor_name: "Lock", status: "active", variant: "results",
    start_season: 6, expires_after_season: 7, per_race_day_rate: 0, bonus_clauses: clauses(10000), results_bonus_paid: 0,
  };
  const supabase = makeSupabase({
    seasonNumber: 6,
    races: [{ id: "r6a", stages: 1, status: "completed" }, { id: "r6b", stages: 1, status: "completed" }],
    contracts: [locked, newResults({ id: "c-other", team_id: "t2" })],
    resultsByRaceId: { r6a: s6Win, r6b: s6Win },
    paidBonuses: [{ raceId: "r-early", teamId: "t1", amount: 9000 }],
  });

  await payRaceDaySponsorsToDate("season-6", supabase);

  assert.deepEqual(supabase.state.rpcCalls.map((c) => c.delta), [1000], "kun resten af sæson 6-loftet");
  assert.equal(locked.results_bonus_paid, 0, "sæson 7-loftet er urørt");
  assert.deepEqual(supabase.state.updates, []);
});

test("#3316 loftet i en almindelig sæson læses stadig af aftalens tæller, også når den er højere end posteringerne", async () => {
  const supabase = makeSupabase({
    seasonNumber: 7,
    races: [{ id: "r7", stages: 1, status: "completed" }],
    contracts: [newResults({ per_race_day_rate: 0, bonus_clauses: clauses(10000), results_bonus_paid: 8000 })],
    resultsByRaceId: { r7: s6Win },
  });

  await payRaceDaySponsorsToDate("season-7", supabase);

  assert.deepEqual(supabase.state.rpcCalls.map((c) => c.delta), [2000]);
});

test("#3316 nulstiller skiftet loftet, mens en udbetaling kører, skrives det gamle forbrug ikke på det nye loft", async () => {
  const locked = newResults({
    start_season: 6, expires_after_season: 7, per_race_day_rate: 0, bonus_clauses: clauses(10000), results_bonus_paid: 9000,
  });
  const supabase = makeSupabase({
    seasonNumber: 6,
    races: [{ id: "r6", stages: 1, status: "completed" }],
    contracts: [locked],
    resultsByRaceId: { r6: s6Win },
    paidBonuses: [{ raceId: "r-early", teamId: "t1", amount: 9000 }],
  });
  const rpc = supabase.rpc;
  supabase.rpc = (...args) => { locked.results_bonus_paid = 0; return rpc(...args); };

  await payRaceDaySponsorsToDate("season-6", supabase);

  assert.deepEqual(supabase.state.rpcCalls.map((c) => c.delta), [1000]);
  assert.equal(locked.results_bonus_paid, 0);
});

test("#3316 en postering, der kommer på to sider, tælles kun én gang i loftet", async () => {
  // Offset-sider: en ny postering mellem to kald skubber sidste række over på næste side.
  const key = (n) => `sponsor_race_day:${String(n).padStart(4, "0")}`;
  const bonus = { idempotency_key: "sponsor_results:r1:t1", type: "sponsor_result_bonus", team_id: "t1", amount: 4000 };
  const first = [...Array.from({ length: 999 }, (_, i) => ({ idempotency_key: key(i), type: "sponsor_race_day" })), bonus];
  const query = {
    select: () => query, eq: () => query, in: () => query, order: () => query,
    range: (from) => Promise.resolve({ data: from === 0 ? first : [bonus], error: null }),
  };

  const { paidKeys, bonusPaidByTeam } = await fetchPaidSponsorLedger("s6", { from: () => query });

  assert.equal(paidKeys.size, 1000);
  assert.deepEqual(bonusPaidByTeam, { t1: 4000 });
});

test("#3316 ukendt sæson udbetaler intet, men fejler tydeligt", async () => {
  const supabase = makeSupabase({
    seasonNumber: null,
    races: [{ id: "r1", stages: 1, status: "completed" }],
    contracts: [{ id: "c1", team_id: "t1", per_race_day_rate: 1000 }],
    resultsByRaceId: { r1: s6Win },
  });

  await assert.rejects(payRaceDaySponsorsToDate("season-x", supabase), /season-x/);
  assert.deepEqual(supabase.state.rpcCalls, []);
});
