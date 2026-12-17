import test from "node:test";
import assert from "node:assert/strict";

import {
  runLeagueSizeAudit, excessScore, REQUIRED_TEAM_COUNT, expectedTeamCount, isMissingRetiredAtError,
} from "./audit-league-size-invariant.js";

// Mock for audit-stien:
//   league_divisions.select().order().range()
//   teams.select().order().range()
//   riders.select().not().order().range()
// Alle tre er paginerede single-page reads i disse tests (data.length < 1000).
function makeMock({ divisions = [], teams = [], riders = [], reason = 'inflight_entries', schedulerValue = 'on', schedulerError = null } = {}) {
  function from(table) {
    const b = {
      select() { return b; },
      eq() { return b; },
      maybeSingle() { return Promise.resolve({ data: schedulerValue === null ? null : { value: schedulerValue }, error: schedulerError }); },
      order() { return b; },
      not() { return b; },
      neq() { return b; },
      gt() { return b; },
      gte() { return b; },
      then(resolve,reject) { return b.range().then(resolve,reject); },
      range() {
        if (table === "league_divisions") return Promise.resolve({ data: divisions, error: null });
        if (table === "teams") return Promise.resolve({ data: teams, error: null });
        if (table === "riders") return Promise.resolve({ data: riders, error: null });
        return Promise.resolve({ data: [], error: null });
      },
    };
    return b;
  }
  return { from, rpc: async () => ({ data: reason, error: null }) };
}

function makeDivision(id, tier, pool_index, label) {
  return { id, tier, pool_index, label };
}

test('a fresh reservation blocked by a stalled race is an audit finding',async()=>{
  const teams=Array.from({length:24},(_,i)=>makeTeam(`m${i}`,{league_division_id:1}));
  teams.push(makeTeam('waiting-ai',{league_division_id:1,is_ai:true,pending_removal_at:'2026-09-09T11:00:00Z'}));
  const summary=await runLeagueSizeAudit({supabase:makeMock({divisions:[makeDivision(1,1,0,'D1')],teams}),
    now:new Date('2026-09-09T12:00:00Z'),getStalledIds:async()=>['race1'],teamBlockingRaceIds:async()=>['race1']});
  assert.equal(summary.total_findings,1);
  assert.equal(summary.waiting.length,0);
});

function makeTeam(id, { league_division_id = null, u23_league_division_id = null, junior_league_division_id = null, retired_at = null, is_ai = false, is_frozen = false, is_bank = false, created_at = "2026-06-01T00:00:00Z", pending_removal_at = null, name } = {}) {
  return { id, name: name || `Team ${id}`, is_ai, is_frozen, is_bank, created_at, pending_removal_at, retired_at, league_division_id, u23_league_division_id, junior_league_division_id };
}

test("no findings when every division has exactly 24 teams", async () => {
  const divisions = [makeDivision(1, 1, 0, "Division 1")];
  const teams = Array.from({ length: 24 }, (_, i) => makeTeam(`t${i}`, { league_division_id: 1 }));
  const supabase = makeMock({ divisions, teams, riders: [] });

  const summary = await runLeagueSizeAudit({ supabase, now: new Date("2026-07-20T22:00:00Z") });
  assert.equal(summary.total_findings, 0);
  assert.equal(summary.required_team_count, REQUIRED_TEAM_COUNT);
});

test("flags a group with 25 teams (excess) with positive delta", async () => {
  const divisions = [makeDivision(1, 1, 0, "Division 1")];
  const teams = Array.from({ length: 25 }, (_, i) => makeTeam(`t${i}`, { league_division_id: 1 }));
  const supabase = makeMock({ divisions, teams, riders: [] });

  const summary = await runLeagueSizeAudit({ supabase, now: new Date("2026-07-20T22:00:00Z") });
  assert.equal(summary.total_findings, 1);
  assert.equal(summary.findings[0].count, 25);
  assert.equal(summary.findings[0].delta, 1);
  assert.equal(summary.findings[0].label, "Division 1");
});

test("flags a group with 23 teams (shortage) with negative delta and no candidates", async () => {
  const divisions = [makeDivision(1, 1, 0, "Division 1")];
  const teams = Array.from({ length: 23 }, (_, i) => makeTeam(`t${i}`, { league_division_id: 1 }));
  const supabase = makeMock({ divisions, teams, riders: [] });

  const summary = await runLeagueSizeAudit({ supabase, now: new Date("2026-07-20T22:00:00Z") });
  assert.equal(summary.total_findings, 1);
  assert.equal(summary.findings[0].delta, -1);
  // Shortage har ingen "overskudskandidater" — der er intet at trimme.
  assert.equal(summary.findings[0].top_candidates.length, 0);
});

test("ranks AI + frozen + 0-rider teams highest as excess candidates", async () => {
  const divisions = [makeDivision(1, 1, 0, "Division 1")];
  const normalTeams = Array.from({ length: 24 }, (_, i) => makeTeam(`normal${i}`, { league_division_id: 1 }));
  const aiExcess = makeTeam("ai-excess", {
    league_division_id: 1,
    is_ai: true,
    is_frozen: true,
    created_at: "2026-06-22T00:00:00Z",
    name: "AI Excess Cycling",
  });
  const teams = [...normalTeams, aiExcess];
  // Give normal teams riders so they don't outrank the AI-excess team.
  const riders = normalTeams.map((t, i) => ({ team_id: t.id, i }));
  const supabase = makeMock({ divisions, teams, riders });

  const summary = await runLeagueSizeAudit({ supabase, now: new Date("2026-07-20T22:00:00Z") });
  assert.equal(summary.total_findings, 1);
  assert.equal(summary.findings[0].delta, 1);
  assert.equal(summary.findings[0].top_candidates[0].id, "ai-excess");
  assert.equal(summary.findings[0].top_candidates[0].rider_count, 0);
});

test("excludes bank teams from the invariant count", async () => {
  const divisions = [makeDivision(1, 1, 0, "Division 1")];
  const teams = [
    ...Array.from({ length: 24 }, (_, i) => makeTeam(`t${i}`, { league_division_id: 1 })),
    makeTeam("bank", { league_division_id: 1, is_bank: true }),
  ];
  const supabase = makeMock({ divisions, teams, riders: [] });

  const summary = await runLeagueSizeAudit({ supabase, now: new Date("2026-07-20T22:00:00Z") });
  assert.equal(summary.total_findings, 0, "bank-hold må ikke tælle med i puljens 24-krav");
});

// #2639: aiTeamTrimHealSweep må ikke slette et hold med igangværende løbs-entries
// (guarden fra #2074), så pending_removal_at-markøren kan bestå i dagevis. Uden
// dette filter rapporterede auditen "overtrædelse" for puljer der reelt har 24
// aktive hold — og checket var rødt på ALLE PR'er (målt 23/7: 11 markerede hold
// i 5 puljer, hver med 6-7 igangværende løb).
// #4753: markørens ALDER afgør nu om den giver fritagelse. NOW er fast i disse
// tests, så "frisk" (12t) og "fastlåst" (30 dage) kan udtrykkes eksplicit.
const NOW = new Date("2026-07-20T22:00:00Z");
const FRESH_PENDING = "2026-07-20T10:00:00Z";   // 12t gammel — inden for grace
const STALE_PENDING = "2026-06-20T10:00:00Z";   // 30 dage gammel — langt over grace

test("#4753 youth groups still count a race-bound pending AI while senior reserves its removal", async () => {
  const divisions = [
    makeDivision(10, 4, 2, "Division 4 — C"),
    makeDivision(21, 1, 5, "U23 Group F"),
    makeDivision(33, 1, 7, "Junior Group H"),
  ];
  const senior = Array.from({ length: 24 }, (_, i) => makeTeam(`senior-${i}`, { league_division_id: 10 }));
  const youth = Array.from({ length: 23 }, (_, i) => makeTeam(`youth-${i}`, {
    u23_league_division_id: 21, junior_league_division_id: 33,
  }));
  const pending = makeTeam("still-racing", {
    league_division_id: 10, u23_league_division_id: 21, junior_league_division_id: 33,
    is_ai: true, pending_removal_at: FRESH_PENDING,
  });
  const summary = await runLeagueSizeAudit({
    supabase: makeMock({ divisions, teams: [...senior, ...youth, pending], reason: "inflight_entries" }),
    now: NOW,
  });
  assert.equal(summary.waiting.length, 1);
  assert.equal(summary.total_findings, 0, "senior has 24 effective; both youth groups have 24 active racers");
});

test("#4753 an already retired AI with stale youth pointers cannot fill a youth group", async () => {
  const divisions = [makeDivision(21, 1, 5, "U23 Group F"), makeDivision(33, 1, 7, "Junior Group H")];
  const active = Array.from({ length: 23 }, (_, i) => makeTeam(`active-${i}`, {
    u23_league_division_id: 21, junior_league_division_id: 33,
  }));
  const ghost = makeTeam("retired-ghost", {
    u23_league_division_id: 21, junior_league_division_id: 33,
    is_ai: true, retired_at: "2026-07-20T09:00:00Z",
  });
  const summary = await runLeagueSizeAudit({ supabase: makeMock({ divisions, teams: [...active, ghost] }), now: NOW });
  // #7039: a youth group one short is a warning (vacated place), not a finding.
  assert.equal(summary.total_findings, 0);
  assert.deepEqual(summary.youth_short.map((short) => short.count), [23, 23]);
});

test("#7039 a youth group over 24 is still a finding; a short senior pool is still a finding", async () => {
  const divisions = [makeDivision(10, 4, 2, "Division 4 — C"), makeDivision(21, 1, 5, "U23 Group F")];
  const senior = Array.from({ length: 23 }, (_, i) => makeTeam(`senior-${i}`, { league_division_id: 10 }));
  const youth = Array.from({ length: 25 }, (_, i) => makeTeam(`youth-${i}`, { u23_league_division_id: 21 }));
  const summary = await runLeagueSizeAudit({ supabase: makeMock({ divisions, teams: [...senior, ...youth] }), now: NOW });
  assert.deepEqual(summary.findings.map((f) => [f.label, f.delta]).sort(), [["Division 4 — C", -1], ["U23 Group F", 1]]);
  assert.equal(summary.youth_short.length, 0);
});

test("hold markeret til fjernelse tæller ikke med i invarianten (#2639)", async () => {
  const divisions = [makeDivision(1, 4, 0, "Division 4 — C")];
  const teams = [
    ...Array.from({ length: 24 }, (_, i) => makeTeam(`t${i}`, { league_division_id: 1 })),
    ...Array.from({ length: 3 }, (_, i) => makeTeam(`pending${i}`, {
      league_division_id: 1, is_ai: true, pending_removal_at: FRESH_PENDING,
    })),
  ];
  const supabase = makeMock({ divisions, teams, riders: [] });

  const summary = await runLeagueSizeAudit({ supabase, now: NOW });
  assert.equal(summary.total_findings, 0, "27 hold hvoraf 3 er markeret til fjernelse = 24 aktive → ingen finding");
});

test("en pulje der er under 24 EFTER pending-filtrering flagges stadig (#2639)", async () => {
  const divisions = [makeDivision(1, 4, 0, "Division 4 — C")];
  const teams = [
    ...Array.from({ length: 23 }, (_, i) => makeTeam(`t${i}`, { league_division_id: 1 })),
    makeTeam("pending0", { league_division_id: 1, is_ai: true, pending_removal_at: FRESH_PENDING }),
  ];
  const supabase = makeMock({ divisions, teams, riders: [] });

  const summary = await runLeagueSizeAudit({ supabase, now: NOW });
  assert.equal(summary.total_findings, 1, "filteret må ikke skjule en ægte underbemanding");
  assert.equal(summary.findings[0].delta, -1);
});

// #4753 — den bug denne ændring lukker. Prod 4/9: 4 af 15 puljer stod på 25 hold,
// hver med præcis ét hold markeret 28/8. #2639's UBETINGEDE eksklusion talte dem
// som 24, så auditen var GRØN på præcis den overtrædelse den blev bygget til at
// fange. Markørerne kunne aldrig forsvinde — holdene var blokeret af DØDE
// transfer_offers, og døde rækker går ikke væk af sig selv (#4233).
test("en markør ældre end grace-vinduet giver IKKE længere fritagelse (#4753)", async () => {
  const divisions = [makeDivision(1, 4, 0, "Division 4 — A")];
  const teams = [
    ...Array.from({ length: 24 }, (_, i) => makeTeam(`t${i}`, { league_division_id: 1 })),
    makeTeam("stuck", { league_division_id: 1, is_ai: true, pending_removal_at: STALE_PENDING }),
  ];
  const supabase = makeMock({ divisions, teams, riders: [] });

  const summary = await runLeagueSizeAudit({ supabase, now: NOW });
  assert.equal(summary.total_findings, 1, "en fastlåst markør må ikke kunne skjule et 25. hold");
  assert.equal(summary.findings[0].count, 25);
  assert.equal(summary.findings[0].delta, 1);
});

test("en uparsbar pending_removal_at fritager ikke (fail-loud, #4753)", async () => {
  const divisions = [makeDivision(1, 4, 0, "Division 4 — A")];
  const teams = [
    ...Array.from({ length: 24 }, (_, i) => makeTeam(`t${i}`, { league_division_id: 1 })),
    makeTeam("garbage", { league_division_id: 1, is_ai: true, pending_removal_at: "ikke-en-dato" }),
  ];
  const supabase = makeMock({ divisions, teams, riders: [] });

  const summary = await runLeagueSizeAudit({ supabase, now: NOW });
  assert.equal(summary.total_findings, 1, "en ulæselig dato må ikke give tidsubegrænset fritagelse");
});

test('a fresh marker without a live blocking obligation does not hide excess',async () => {
  const divisions=[makeDivision(13,4,5,'Division 4 F')];
  const teams=[...Array.from({length:24},(_,i)=>makeTeam(`t${i}`,{league_division_id:13})),
    makeTeam('excess',{league_division_id:13,is_ai:true,pending_removal_at:FRESH_PENDING})];
  const result=await runLeagueSizeAudit({supabase:makeMock({divisions,teams,reason:null}),now:NOW});
  assert.equal(result.total_findings,1);
  assert.equal(result.findings[0].count,25);
});

// #4753: et nedlagt hold har league_division_id = NULL og er derfor allerede uden
// for enhver pulje — auditen ser puljen som 24 UDEN at kende til retired_at.
test("et nedlagt AI-hold tæller ikke i sin gamle pulje (#4753)", async () => {
  const divisions = [makeDivision(1, 4, 0, "Division 4 — A")];
  const teams = [
    ...Array.from({ length: 24 }, (_, i) => makeTeam(`t${i}`, { league_division_id: 1 })),
    { ...makeTeam("retired", { league_division_id: null, is_ai: true }), retired_at: "2026-07-20T09:00:00Z" },
  ];
  const supabase = makeMock({ divisions, teams, riders: [] });

  const summary = await runLeagueSizeAudit({ supabase, now: NOW });
  assert.equal(summary.total_findings, 0);
});

test("teams with no league_division_id are outside the invariant (not flagged)", async () => {
  const divisions = [makeDivision(1, 1, 0, "Division 1")];
  const teams = [
    ...Array.from({ length: 24 }, (_, i) => makeTeam(`t${i}`, { league_division_id: 1 })),
    makeTeam("unallocated", { league_division_id: null }),
  ];
  const supabase = makeMock({ divisions, teams, riders: [] });

  const summary = await runLeagueSizeAudit({ supabase, now: new Date("2026-07-20T22:00:00Z") });
  assert.equal(summary.total_findings, 0, "et ikke-allokeret hold må ikke tælle med i nogen puljes 24-krav");
});

test("excessScore ranks AI+frozen+0-rider highest, plain team lowest", () => {
  const plain = { is_ai: false, is_frozen: false, rider_count: 5 };
  const aiFrozenEmpty = { is_ai: true, is_frozen: true, rider_count: 0 };
  assert.ok(excessScore(aiFrozenEmpty) > excessScore(plain));
});

test("multiple divisions: only the ones deviating from 24 are reported", async () => {
  const divisions = [makeDivision(1, 1, 0, "Division 1"), makeDivision(2, 2, 0, "Division 2 — A")];
  const teams = [
    ...Array.from({ length: 24 }, (_, i) => makeTeam(`d1-${i}`, { league_division_id: 1 })),
    ...Array.from({ length: 26 }, (_, i) => makeTeam(`d2-${i}`, { league_division_id: 2 })),
  ];
  const supabase = makeMock({ divisions, teams, riders: [] });

  const summary = await runLeagueSizeAudit({ supabase, now: new Date("2026-07-20T22:00:00Z") });
  assert.equal(summary.total_findings, 1);
  assert.equal(summary.findings[0].label, "Division 2 — A");
  assert.equal(summary.findings[0].delta, 2);
});

// ── Dormant-undtagelsen (#2851/#1688, S1→S2-cutover 26/7) ─────────────────────

// #5642: dormant-reglen gælder kun tier 3 nu; tier 4 er altid fyldt (se S4-testene).
test("dormant tier 3-pulje (0 ægte managere, 0 hold) giver ingen findings (#2851)", async () => {
  const divisions = [makeDivision(9, 3, 2, "Division 3 — C")];
  const supabase = makeMock({ divisions, teams: [], riders: [] });

  const summary = await runLeagueSizeAudit({ supabase, now: new Date("2026-07-20T22:00:00Z") });
  assert.equal(summary.total_findings, 0, "tom tier 3-pulje uden ægte managere er forventet tilstand");
});

test("dormant tier 3-pulje med AI-rest flagges (forventet 0)", async () => {
  const divisions = [makeDivision(9, 3, 2, "Division 3 — C")];
  const teams = Array.from({ length: 16 }, (_, i) => makeTeam(`ai${i}`, { league_division_id: 9, is_ai: true }));
  const supabase = makeMock({ divisions, teams, riders: [] });

  const summary = await runLeagueSizeAudit({ supabase, now: new Date("2026-07-20T22:00:00Z") });
  assert.equal(summary.total_findings, 1, "AI-rest i en dormant pulje er et fund (heal-sweep skal trimme)");
  assert.equal(summary.findings[0].required, 0);
  assert.equal(summary.findings[0].delta, 16);
});

test("tier 4-pulje MED ægte manager kræver stadig præcis 24", async () => {
  const divisions = [makeDivision(8, 4, 1, "Division 4 — B")];
  const teams = [
    makeTeam("human", { league_division_id: 8 }),
    ...Array.from({ length: 18 }, (_, i) => makeTeam(`ai${i}`, { league_division_id: 8, is_ai: true })),
  ];
  const supabase = makeMock({ divisions, teams, riders: [] });

  const summary = await runLeagueSizeAudit({ supabase, now: new Date("2026-07-20T22:00:00Z") });
  assert.equal(summary.total_findings, 1, "19 hold i en aktiv tier 4-pulje = shortage");
  assert.equal(summary.findings[0].required, 24);
  assert.equal(summary.findings[0].delta, -5);
});

// ── S4-formen (#5642, pyramide 1/2/4/4): D4 A-D aktive, E-H pensioneret ──────────

test("#5642 aktiv tier 4-pulje UDEN ægte managere kræver 24 (D4 fyldes med AI fra dag ét)", async () => {
  const divisions = [{ ...makeDivision(9, 4, 2, "Division 4 — C"), retired_at: null }];
  const teams = Array.from({ length: 20 }, (_, i) => makeTeam(`ai${i}`, { league_division_id: 9, is_ai: true }));
  const supabase = makeMock({ divisions, teams, riders: [] });

  const summary = await runLeagueSizeAudit({ supabase, now: new Date("2026-09-28T12:00:00Z") });
  assert.equal(summary.total_findings, 1);
  assert.equal(summary.findings[0].required, 24);
  assert.equal(summary.findings[0].delta, -4);
});

test("#5642 pensioneret pulje forventes TOM: 0 hold = ingen fund, AI-rest = fund", async () => {
  const retired = { ...makeDivision(13, 4, 5, "Division 4 — F"), retired_at: "2026-09-27T20:00:00Z" };
  const empty = await runLeagueSizeAudit({
    supabase: makeMock({ divisions: [retired], teams: [], riders: [] }), now: new Date("2026-09-28T12:00:00Z"),
  });
  assert.equal(empty.total_findings, 0);

  const teams = [makeTeam("human", { league_division_id: 13 }), makeTeam("ai", { league_division_id: 13, is_ai: true })];
  const leftover = await runLeagueSizeAudit({
    supabase: makeMock({ divisions: [retired], teams, riders: [] }), now: new Date("2026-09-28T12:00:00Z"),
  });
  assert.equal(leftover.total_findings, 1, "et hold i en pensioneret pulje er et fund, også et ægte hold");
  assert.equal(leftover.findings[0].required, 0);
  assert.equal(leftover.findings[0].delta, 2);
});

test("#5642 expectedTeamCount: pensioneret 0; tier 1/2/4 altid 24; tier 3 kun med managere", () => {
  assert.equal(expectedTeamCount({ tier: 1, retired_at: "x" }, 5), 0);
  assert.equal(expectedTeamCount({ tier: 4 }, 0), REQUIRED_TEAM_COUNT);
  assert.equal(expectedTeamCount({ tier: 2 }, 0), REQUIRED_TEAM_COUNT);
  assert.equal(expectedTeamCount({ tier: 3 }, 0), 0);
  assert.equal(expectedTeamCount({ tier: 3 }, 1), REQUIRED_TEAM_COUNT);
});

test("#5642 auto-migrate-vinduet: 42703 på league_divisions.retired_at → én læsning til uden kolonnen", async () => {
  const selects = [];
  const base = makeMock({ divisions: [makeDivision(1, 1, 0, "Division 1")], teams: [], riders: [] });
  const supabase = {
    rpc: base.rpc,
    from(table) {
      if (table !== "league_divisions") return base.from(table);
      let cols = "";
      const b = {
        select(c) { cols = c; selects.push(c); return b; },
        order() { return b; },
        range() {
          return Promise.resolve(cols.includes("retired_at")
            ? { data: null, error: { code: "42703", message: "column league_divisions.retired_at does not exist" } }
            : { data: [makeDivision(1, 1, 0, "Division 1")], error: null });
        },
      };
      return b;
    },
  };
  const summary = await runLeagueSizeAudit({ supabase, now: new Date("2026-09-25T12:00:00Z") });
  assert.equal(selects.length, 2);
  assert.equal(summary.findings[0].required, 24, "puljen blev læst og tjekket");
  assert.equal(isMissingRetiredAtError({ code: "PGRST204", message: "retired_at not in schema cache" }), false,
    "stale schema-cache fejler lukket");
});

test("tier 1/2-puljer kræver 24 selv uden ægte managere (alwaysFill-politikken)", async () => {
  const divisions = [makeDivision(1, 1, 0, "Division 1")];
  const supabase = makeMock({ divisions, teams: [], riders: [] });

  const summary = await runLeagueSizeAudit({ supabase, now: new Date("2026-07-20T22:00:00Z") });
  assert.equal(summary.total_findings, 1, "tom D1 er ALDRIG ok — toppen skal altid være fyldt");
  assert.equal(summary.findings[0].required, 24);
});

// #6098: fixed now covers the same overdue race across pause and resume.
const PAUSE_NOW = new Date('2026-10-03T07:00:00Z');
function pauseFixture(options = {}) {
  const teams = Array.from({ length: 24 }, (_, i) => makeTeam(`pause-${i}`, { league_division_id: 1 }));
  teams.push(makeTeam('pending-paused-ai', { league_division_id: 1, is_ai: true, pending_removal_at: '2026-10-02T07:00:00Z' }));
  return { supabase: makeMock({ divisions: [makeDivision(1, 4, 0, 'D4 A')], teams, ...options }),
    now: PAUSE_NOW, getStalledIds: async () => ['paused-race'], teamBlockingRaceIds: async () => ['paused-race'] };
}
for (const schedulerValue of ['off', false, 'beta']) {
  test(`#6098 explicit scheduler ${schedulerValue} preserves a fresh live race reservation`, async () => {
    const args = pauseFixture({ schedulerValue });
    args.getStalledIds = async () => { assert.fail('planned pause must not measure overdue races'); };
    const result = await runLeagueSizeAudit(args);
    assert.equal(result.total_findings, 0);
    assert.equal(result.waiting.length, 1);
  });
}
for (const schedulerValue of ['on', true]) {
  test(`#6098 resumed scheduler ${schedulerValue} still flags a stalled blocking race`, async () => {
    const result = await runLeagueSizeAudit(pauseFixture({ schedulerValue }));
    assert.equal(result.total_findings, 1);
    assert.equal(result.findings[0].count, 25);
    assert.equal(result.waiting.length, 0);
  });
}
for (const schedulerValue of [null, 'unexpected']) {
  test(`#6098 scheduler ${schedulerValue} is unknown, never proof of planned pause`, async () => {
    await assert.rejects(runLeagueSizeAudit(pauseFixture({ schedulerValue })), /scheduler/i);
  });
}
test('#6098 scheduler lookup error is not a successful paused audit', async () => {
  await assert.rejects(runLeagueSizeAudit(pauseFixture({ schedulerValue: 'off', schedulerError: { message: 'unavailable' } })), /scheduler/i);
});
test('#6098 pause never hides an expired marker', async () => {
  const args = pauseFixture({ schedulerValue: 'off' });
  args.now = new Date('2026-10-09T07:00:00Z');
  const result = await runLeagueSizeAudit(args);
  assert.equal(result.total_findings, 1);
  assert.equal(result.waiting.length, 0);
});
test('#6098 pause never hides excess without a live obligation', async () => {
  const result = await runLeagueSizeAudit(pauseFixture({ schedulerValue: 'off', reason: null }));
  assert.equal(result.total_findings, 1);
});

// #9307: et markeret hold, hvis sidste loeb lige er slut, venter kun paa den timelige
// oprydning. Fristen maales fra frigivelsen, ikke fra markoeren.
const FREED_NOW = new Date('2026-12-17T15:00:00Z');
const minutesAgo = (minutes) => new Date(FREED_NOW.getTime() - minutes * 60_000).toISOString();
// Fake i stedet for racesFinishedSince: loebet er sluttet `endedMinutesAgo` minutter foer nu.
const raceEnded = (endedMinutesAgo) => async (_supabase, since) =>
  (new Date(minutesAgo(endedMinutesAgo)) >= since ? ['ended-race'] : []);
function freedFixture({ endedMinutesAgo = 65, activeTeams = 24, marked = {}, freed = 1, divisions, ...rest } = {}) {
  const teams = Array.from({ length: activeTeams }, (_, i) => makeTeam(`active-${i}`, { league_division_id: 1 }));
  for (let i = 0; i < freed; i += 1) {
    teams.push({ ...makeTeam(`freed-${i}`, { league_division_id: 1, is_ai: true, pending_removal_at: minutesAgo(48 * 60) }),
      pending_removal_blocked_reason: 'inflight_entries', pending_removal_blocked_since: minutesAgo(48 * 60), ...marked });
  }
  return { supabase: makeMock({ divisions: divisions ?? [makeDivision(1, 3, 0, 'D3 A')], teams, reason: null }),
    now: FREED_NOW, getFinishedIds: raceEnded(endedMinutesAgo), teamBlockingRaceIds: async (_s, _team, ids) => ids, ...rest };
}

test('#9307 a marked AI freed by a race that just ended is reported as awaiting cleanup, not excess', async () => {
  const result = await runLeagueSizeAudit(freedFixture({ freed: 2 }));
  assert.equal(result.total_findings, 0);
  assert.deepEqual(result.waiting.map((w) => w.reason), ['cleanup_pending', 'cleanup_pending']);
  assert.equal(result.cleanup_overdue.length, 0);
});
test('#9307 a marked AI freed longer ago than the cleanup grace is excess again', async () => {
  assert.equal((await runLeagueSizeAudit(freedFixture({ endedMinutesAgo: 89 }))).total_findings, 0);
  const result = await runLeagueSizeAudit(freedFixture({ endedMinutesAgo: 91 }));
  assert.equal(result.total_findings, 1);
  assert.equal(result.findings[0].delta, 1);
  assert.equal(result.waiting.length, 0);
  assert.equal(result.cleanup_overdue.length, 1);
});
test('#9307 another team\'s race ending never renews the grace', async () => {
  const result = await runLeagueSizeAudit(freedFixture({ teamBlockingRaceIds: async () => [] }));
  assert.equal(result.total_findings, 1);
});
test('#9307 a stuck marker past the 120 hour backstop gets no cleanup grace', async () => {
  const result = await runLeagueSizeAudit(freedFixture({ marked: { pending_removal_at: minutesAgo(121 * 60) } }));
  assert.equal(result.total_findings, 1);
  assert.equal(result.waiting.length, 0);
});
test('#9307 an unmarked surplus AI is excess even when its race just ended', async () => {
  const result = await runLeagueSizeAudit(freedFixture({ marked: { pending_removal_at: null } }));
  assert.equal(result.total_findings, 1);
});
test('#9307 a non-race blocker has no release time: only a recent observation of the block gives grace', async () => {
  const blocked = (minutes) => freedFixture({ getFinishedIds: async () => [],
    marked: { pending_removal_blocked_reason: 'live_transfer_offers', pending_removal_blocked_since: minutesAgo(minutes) } });
  assert.equal((await runLeagueSizeAudit(blocked(30))).total_findings, 0);
  assert.equal((await runLeagueSizeAudit(blocked(200))).total_findings, 1);
});
test('#9307 a sweep that already saw the team free does not restart the clock', async () => {
  const result = await runLeagueSizeAudit(freedFixture({ getFinishedIds: async () => [],
    marked: { pending_removal_blocked_reason: null, pending_removal_blocked_since: minutesAgo(10) } }));
  assert.equal(result.total_findings, 1);
});
test('#9307 an unreadable or future release time gives no grace', async () => {
  for (const since of ['not-a-date', minutesAgo(-30)]) {
    const result = await runLeagueSizeAudit(freedFixture({ getFinishedIds: async () => [], marked: { pending_removal_blocked_since: since } }));
    assert.equal(result.total_findings, 1, since);
  }
});
test('#9307 cleanup grace only absorbs surplus: it never hides extra excess or invents a shortage', async () => {
  const over = await runLeagueSizeAudit(freedFixture({ activeTeams: 25 }));
  assert.deepEqual(over.findings.map((f) => [f.count, f.delta]), [[25, 1]]);
  assert.ok(!over.findings[0].top_candidates.some((c) => c.id.startsWith('freed-')));
  assert.equal((await runLeagueSizeAudit(freedFixture({ activeTeams: 23 }))).total_findings, 0, '23 + the freed team = 24');
  assert.equal((await runLeagueSizeAudit(freedFixture({ activeTeams: 22 }))).findings[0].delta, -1);
});
test('#9307 a freed team still fills its youth groups until it is retired', async () => {
  const args = freedFixture({ marked: { u23_league_division_id: 21 },
    divisions: [makeDivision(1, 3, 0, 'D3 A'), makeDivision(21, 1, 5, 'U23 Group F')] });
  const base = args.supabase.from;
  const youth = Array.from({ length: 23 }, (_, i) => makeTeam(`youth-${i}`, { u23_league_division_id: 21 }));
  args.supabase.from = (table) => {
    const query = base(table);
    if (table !== 'teams') return query;
    const range = query.range;
    query.range = async () => { const page = await range(); return { ...page, data: [...page.data, ...youth] }; };
    return query;
  };
  const result = await runLeagueSizeAudit(args);
  assert.equal(result.total_findings, 0);
  assert.equal(result.youth_short.length, 0);
});
test('#9307 a failed read of race ends or team entries fails the audit', async () => {
  const boom = async () => { throw new Error('db down'); };
  await assert.rejects(runLeagueSizeAudit(freedFixture({ getFinishedIds: boom })), /db down/);
  await assert.rejects(runLeagueSizeAudit(freedFixture({ teamBlockingRaceIds: boom })), /db down/);
});
test('#9307 a brand new marker on an already free team gives grace from the marking, then runs out', async () => {
  const marked = (minutes) => freedFixture({ getFinishedIds: async () => [],
    marked: { pending_removal_at: minutesAgo(minutes), pending_removal_blocked_reason: null, pending_removal_blocked_since: null } });
  const fresh = await runLeagueSizeAudit(marked(30));
  assert.equal(fresh.total_findings, 0);
  assert.equal(fresh.waiting[0].reason, 'cleanup_pending');
  assert.equal((await runLeagueSizeAudit(marked(91))).total_findings, 1);
});
test('#9307 cleanup grace never hides a youth group that is over 24', async () => {
  const args = freedFixture({ marked: { u23_league_division_id: 21 },
    divisions: [makeDivision(1, 3, 0, 'D3 A'), makeDivision(21, 1, 5, 'U23 Group F')] });
  const base = args.supabase.from;
  const youth = Array.from({ length: 24 }, (_, i) => makeTeam(`youth-${i}`, { u23_league_division_id: 21 }));
  args.supabase.from = (table) => {
    const query = base(table);
    if (table !== 'teams') return query;
    const range = query.range;
    query.range = async () => { const page = await range(); return { ...page, data: [...page.data, ...youth] }; };
    return query;
  };
  const result = await runLeagueSizeAudit(args);
  assert.deepEqual(result.findings.map((f) => [f.label, f.count, f.delta]), [['U23 Group F', 25, 1]]);
});
test('#9307 only as many freed teams are set aside as the pool has surplus', async () => {
  const result = await runLeagueSizeAudit(freedFixture({ activeTeams: 23, freed: 2 }));
  assert.equal(result.waiting.length, 2);
  assert.deepEqual(result.findings, [], '23 active + 2 freed = one surplus, so exactly one is set aside');
});
