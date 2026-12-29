import test from "node:test";
import assert from "node:assert/strict";

import {
  buildBoardRoomPayload,
  buildGoalLabelSource,
  deriveBonusOffer,
  deriveConsequenceLine,
  deriveFoundingSeasonNumber,
  deriveGoalMovements,
  deriveMemberMood,
  deriveMemberMoodReason,
  deriveMemberRole,
  deriveMilestoneStatus,
  formatGoalDisplayValue,
  loadMandateOnboardingSignal,
  mapGoalEvaluationToStatus,
  resolveEventSpeaker,
  sampleVoiceLineOrNull,
} from "./boardRoom.js";
import { buildGoalKey } from "./boardGoals.js";
import { BoardVoiceEmptyBucketError } from "./boardVoice.js";
import { generateBoardMemberNames } from "./boardMandateNames.js";
import { BOARD_ARCHETYPE_KEYS } from "./boardArchetypes.js";

// #3514/#4557 S-M2b · boardRoom.js-kontrakten. Se modul-headeren i boardRoom.js
// for den fulde liste af rapporterede afvigelser fra Boardroom-kontrakten.

// ── Fake-supabase, samme mønster som boardMandateEngine.test.js ───────────────
// En generisk query-builder: .eq()/.order()/.limit() filtrerer/sorterer en kopi
// af tabellens rækker; .maybeSingle() afviser flere matches som PostgREST, ellers
// resolver builderen selv (thenable) til en liste — samme to former routen og
// aggregatoren rent faktisk bruger.
function makeQueryBuilder(rows, { count = false } = {}) {
  let filtered = [...rows];
  const builder = {
    eq(col, value) {
      filtered = filtered.filter((r) => r[col] === value);
      return builder;
    },
    // #4557 · lag 6-laesningen bruger .in("status", [...]).
    in(col, values) {
      filtered = filtered.filter((r) => values.includes(r[col]));
      return builder;
    },
    // #7096 · ungdomsresultat-loaderen bruger .lte("rank", ...) og paginerer
    // med .range() (fetchAllRows).
    lte(col, value) {
      filtered = filtered.filter((r) => r[col] <= value);
      return builder;
    },
    range(from, to) {
      filtered = filtered.slice(from, to + 1);
      return builder;
    },
    or() {
      // Testfixtures opfylder allerede invarianten (mandate_id ELLER
      // milestone_id sat) — .or() er et no-op i mock'en.
      return builder;
    },
    // #5946 · loadMandateOnboardingSignal bruger .not(col, "is", null).
    not(col, op, value) {
      if (op === "is" && value === null) filtered = filtered.filter((r) => r[col] != null);
      return builder;
    },
    order(col, opts = {}) {
      const ascending = opts.ascending !== false;
      filtered = [...filtered].sort((a, b) => {
        const av = a[col];
        const bv = b[col];
        if (av === bv) return 0;
        if (av == null) return 1;
        if (bv == null) return -1;
        return ascending ? (av > bv ? 1 : -1) : (av < bv ? 1 : -1);
      });
      return builder;
    },
    limit(n) {
      filtered = filtered.slice(0, n);
      return builder;
    },
    maybeSingle: async () => filtered.length > 1
      ? { data: null, error: { code: "PGRST116", message: "Multiple rows returned" } }
      : { data: filtered[0] ?? null, error: null },
    single: async () => (filtered[0]
      ? { data: filtered[0], error: null }
      : { data: null, error: { code: "PGRST116" } }),
    then(resolve, reject) {
      const result = count
        ? { data: null, error: null, count: filtered.length }
        : { data: filtered, error: null };
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  return builder;
}

function makeSupabase(tables) {
  return {
    from(table) {
      const rows = tables[table] || [];
      return {
        select: (_cols, opts) => makeQueryBuilder(rows, { count: Boolean(opts?.count) }),
      };
    },
  };
}

const TEAM_ID = "team-1";

function baseTables(overrides = {}) {
  return {
    board_relations: [],
    team_board_members: [],
    board_mandates: [],
    board_vision_milestones: [],
    teams: [{ id: TEAM_ID, team_dna_key: null, created_at: "2026-08-15T00:00:00Z" }],
    seasons: [
      { id: "s1", number: 1, status: "completed", start_date: "2026-05-08T00:00:00Z" },
      { id: "s2", number: 2, status: "completed", start_date: "2026-06-19T00:00:00Z" },
      { id: "s3", number: 3, status: "active", start_date: "2026-07-31T00:00:00Z" },
    ],
    season_standings: [],
    riders: [],
    loans: [],
    board_satisfaction_events: [],
    board_consequences: [],
    // #4579 · det 1yr-board mandatet stammer fra (buildBoardRoomPayload slår
    // det op best-effort via mandateRow.source.from_board_id, fallback
    // team_id+plan_type='1yr'). Tom i de fleste fixtures — testene for de nye
    // mål-typer stubber loadGoalContext direkte i stedet for at gå gennem den
    // rigtige loader, så denne tabel er kun relevant for boardId-argument-testen.
    board_profiles: [],
    ...overrides,
  };
}

const FIVE_MEMBERS = [
  { team_id: TEAM_ID, archetype_key: "sponsoraten", selection_kind: "identity", alignment_score: 3, is_chairman: true },
  { team_id: TEAM_ID, archetype_key: "resultatjaegeren", selection_kind: "identity", alignment_score: 2, is_chairman: false },
  { team_id: TEAM_ID, archetype_key: "talentspejderen", selection_kind: "identity", alignment_score: 2, is_chairman: false },
  { team_id: TEAM_ID, archetype_key: "traditionalisten", selection_kind: "wildcard", alignment_score: 1, is_chairman: false },
  { team_id: TEAM_ID, archetype_key: "pragmatikeren", selection_kind: "wildcard", alignment_score: 1, is_chairman: false },
];

// ── flag off dækkes af route'en (GET /board/room), ikke af dette modul —
// buildBoardRoomPayload antager altid enabled:true (route'en tjekker flaget
// FØR den kalder aggregatoren, se boardRoom.js-headeren + api.js).

test("tomme skygge-tabeller: enabled:true, mandate:null, vision:null, tom minutes (ingen crash)", async () => {
  const supabase = makeSupabase(baseTables());
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });

  assert.equal(payload.enabled, true);
  assert.equal(payload.mandate, null);
  assert.equal(payload.vision, null);
  assert.deepEqual(payload.minutes, []);
  assert.deepEqual(payload.board.members, []);
  assert.equal(payload.board.chairmanQuote, null);
  assert.equal(payload.confidence.value, null);
  assert.deepEqual(payload.confidence.categories, []);
  assert.deepEqual(payload.confidence.consequence, { active: false, lineKey: null, lineParams: {} });
});

// #6876: snapshots around transitionToNextSeason's insert_next_season /
// complete_previous_season awaits on 25/10. No wall-clock dependency.
for (const { phase, s4Status, s5Status, expectedSeason } of [
  { phase: "before transition: S4 active, S5 upcoming", s4Status: "active", s5Status: "upcoming", expectedSeason: 4 },
  { phase: "transition in progress: S4 and S5 active", s4Status: "active", s5Status: "active", expectedSeason: 5 },
  { phase: "after transition: S4 completed, S5 active", s4Status: "completed", s5Status: "active", expectedSeason: 5 },
]) {
  test(`#6876 ${phase}: mandate, goal context, milestones and bonus use the same active season`, async () => {
    const goal = { type: "stage_wins", target: 1, cumulative: false, category: "results" };
    const tables = baseTables({
      seasons: [
        { id: "s4", number: 4, status: s4Status, start_date: "2026-09-27" },
        { id: "s5", number: 5, status: s5Status, start_date: "2026-10-25" },
        { id: "s6", number: 6, status: "upcoming", start_date: "2026-11-22" },
      ],
      season_standings: [{ team_id: TEAM_ID, stage_wins: 0, updated_at: "2026-10-25T00:00:00Z" }],
      // Both mandates stay active deliberately; the season lookup must decide.
      board_mandates: [4, 5].map((number) => ({
        id: `mand-s${number}`, team_id: TEAM_ID, season_id: `s${number}`,
        season_number: number, status: "active", signed_at: "2026-10-25T00:00:00Z",
        goals: [goal],
      })),
      board_vision_milestones: [4, 5, 6].map((number) => ({
        id: `ms-s${number}`, team_id: TEAM_ID, milestone_key: `milestone-${number}`,
        goal, target_season_number: number, status: "pending",
      })),
      // S4 is sorted first, even after cutover. A lost season id would show it.
      board_consequences: [4, 5, 6].map((number) => ({
        id: `offer-s${number}`, team_id: TEAM_ID, layer: 6, status: "active",
        created_at: `2026-10-2${9 - number}T00:00:00Z`,
        expires_at_season_id: `s${number}`, payload: { amount: 1, goal },
      })),
    });
    const contextCalls = [];
    const payload = await buildBoardRoomPayload({
      supabase: makeSupabase(tables), teamId: TEAM_ID,
      loadGoalContext: async ({ currentSeasonId }) => {
        contextCalls.push(currentSeasonId);
        return { seasonOneDayWins: 1 };
      },
    });

    assert.equal(payload.mandate?.seasonNumber, expectedSeason);
    assert.deepEqual(contextCalls, [`s${expectedSeason}`]);
    assert.equal(payload.mandate.goals[0].status, "achieved");
    assert.equal(payload.mandate.goals[0].awaitingData, false);
    assert.deepEqual(
      payload.vision.milestones.filter((milestone) => milestone.isCurrentSeason).map((milestone) => milestone.seasonNumber),
      [expectedSeason],
    );
    assert.equal(payload.bonusOffer?.id, `offer-s${expectedSeason}`);
  });
}
test("#6876 season read error preserves the existing best-effort Boardroom payload", async () => {
  const base = makeSupabase(baseTables({
    board_mandates: [{
      id: "mand-s3", team_id: TEAM_ID, season_number: 3, status: "active",
      signed_at: "2026-08-01T00:00:00Z", goals: [],
    }],
  }));
  const supabase = {
    from(table) {
      const query = base.from(table);
      if (table !== "seasons") return query;
      return {
        select(columns, options) {
          const builder = query.select(columns, options);
          if (columns === "id, number, start_date") {
            builder.maybeSingle = async () => ({
              data: null, error: { code: "57014", message: "query canceled" },
            });
          }
          return builder;
        },
      };
    },
  };
  let contextCalls = 0;
  const payload = await buildBoardRoomPayload({
    supabase, teamId: TEAM_ID,
    loadGoalContext: async () => { contextCalls += 1; return {}; },
  });
  assert.equal(payload.mandate?.seasonNumber, 3);
  assert.equal(contextCalls, 0, "no active season id is available on a failed read");
});
test("#6773 to aktive mandater (S3+S4): Boardroom viser den AKTIVE sæsons mandat, også når S3 er underskrevet senere", async () => {
  const tables = baseTables({
    seasons: [
      { id: "s3", number: 3, status: "completed", start_date: "2026-07-31T00:00:00Z" },
      { id: "s4", number: 4, status: "active", start_date: "2026-09-27T00:00:00Z" },
    ],
    board_mandates: [
      { id: "mand-s3", team_id: TEAM_ID, season_id: "s3", season_number: 3, status: "active", signed_at: "2026-10-03T08:00:00Z", goals: [] },
      { id: "mand-s4", team_id: TEAM_ID, season_id: "s4", season_number: 4, status: "active", signed_at: "2026-09-29T08:00:00Z", goals: [] },
    ],
  });
  const payload = await buildBoardRoomPayload({ supabase: makeSupabase(tables), teamId: TEAM_ID });
  assert.ok(payload.mandate);
  assert.equal(payload.mandate.seasonNumber, 4);
  assert.equal(payload.mandate.signedAt, "2026-09-29T08:00:00Z");
});

test("#6773 kun et gammelt S3-mandat aktivt i S4: Boardroom viser intet aktuelt mandat frem for det forældede", async () => {
  const tables = baseTables({
    seasons: [
      { id: "s3", number: 3, status: "completed", start_date: "2026-07-31T00:00:00Z" },
      { id: "s4", number: 4, status: "active", start_date: "2026-09-27T00:00:00Z" },
    ],
    board_mandates: [
      { id: "mand-s3", team_id: TEAM_ID, season_id: "s3", season_number: 3, status: "active", signed_at: "2026-10-03T08:00:00Z", goals: [] },
    ],
  });
  const payload = await buildBoardRoomPayload({ supabase: makeSupabase(tables), teamId: TEAM_ID });
  assert.equal(payload.mandate, null);
});

test("mandate med mål der IKKE har owner_archetype_key persisteret falder tilbage til kategori-alignment", async () => {
  const tables = baseTables({
    board_relations: [{
      id: "rel-1", team_id: TEAM_ID, confidence: 62,
      category_scores: { results: 70, economy: 55 },
      last_event_at: "2026-08-20T10:00:00Z",
    }],
    team_board_members: FIVE_MEMBERS,
    board_mandates: [{
      id: "mand-1", team_id: TEAM_ID, season_number: 3, status: "active",
      signed_at: "2026-08-01T00:00:00Z",
      // Intet owner_archetype_key — skal afledes læse-tid (aldrig gen-stemplet).
      goals: [{ type: "min_riders", target: 20, category: "economy", importance: "required" }],
    }],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });

  assert.ok(payload.mandate);
  assert.equal(payload.mandate.goals.length, 1);
  const goal = payload.mandate.goals[0];
  // economy-kategorien er stærkest alignet med sponsoraten (som også er chairman
  // her) — den rene resolveGoalOwnerArchetypeKey-regel, ikke re-stemplet på målet.
  assert.equal(goal.owner.archetypeKey, "sponsoraten");
  assert.equal(goal.labelKey, "goalType.min_riders");
  assert.ok(["on_track", "at_risk", "behind", "achieved", "failed"].includes(goal.status));
});

test("mandat-mål med PERSISTERET owner_archetype_key bruges uændret, ingen genudregning", async () => {
  const tables = baseTables({
    board_relations: [{ id: "rel-1", team_id: TEAM_ID, confidence: 50, category_scores: {} }],
    team_board_members: FIVE_MEMBERS,
    board_mandates: [{
      id: "mand-1", team_id: TEAM_ID, season_number: 3, status: "active", signed_at: null,
      goals: [{
        type: "min_riders", target: 20, category: "results",
        // Bevidst "forkert" ift. kategori-alignment (results ville normalt pege
        // på resultatjaegeren) — det persisterede felt vinder ALTID.
        owner_archetype_key: "traditionalisten",
      }],
    }],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });
  assert.equal(payload.mandate.goals[0].owner.archetypeKey, "traditionalisten");
});

test("vision: milepæle uden mandat-row (mandate:null) vises stadig", async () => {
  const tables = baseTables({
    team_board_members: FIVE_MEMBERS,
    board_vision_milestones: [
      { id: "ms-1", team_id: TEAM_ID, milestone_key: "k1", goal: { type: "gc_wins", target: 2 }, target_season_number: 3, status: "pending" },
      { id: "ms-2", team_id: TEAM_ID, milestone_key: "k2", goal: { type: "gc_wins", target: 3 }, target_season_number: 5, status: "achieved" },
    ],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });

  assert.equal(payload.mandate, null);
  assert.ok(payload.vision);
  assert.equal(payload.vision.endSeason, 5);
  const [ms1, ms2] = payload.vision.milestones;
  assert.equal(ms1.status, "current");
  assert.equal(ms1.isCurrentSeason, true);
  assert.equal(ms2.status, "achieved");
});

test("minutes: milepæls-udfald attribueres til FORMANDEN (chairman-beat), ikke målets ejer", async () => {
  const tables = baseTables({
    team_board_members: FIVE_MEMBERS,
    board_vision_milestones: [
      { id: "ms-1", team_id: TEAM_ID, milestone_key: "k1", goal: { type: "gc_wins", target: 2, category: "results" }, target_season_number: 3, status: "achieved" },
    ],
    board_satisfaction_events: [
      {
        id: "evt-1", team_id: TEAM_ID, mandate_id: null, milestone_id: "ms-1",
        satisfaction_delta: 8, reason_category: "mandate.milestone.achieved",
        created_at: "2026-08-25T00:00:00Z", race_name: null,
      },
    ],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });

  assert.equal(payload.minutes.length, 1);
  const row = payload.minutes[0];
  assert.equal(row.delta, 8);
  // Chairman = sponsoraten i FIVE_MEMBERS-fixturen.
  assert.match(row.textKey, /^archetypes\.sponsoraten\.reactions\.milestone_achieved\.\d+$/);
});

test("weekend/season-end-rækker (kun mandate_id) falder tilbage til chairman receipt_positive/negative", async () => {
  const tables = baseTables({
    team_board_members: FIVE_MEMBERS,
    board_mandates: [{ id: "mand-1", team_id: TEAM_ID, season_number: 3, status: "active", goals: [] }],
    board_satisfaction_events: [
      { id: "evt-1", team_id: TEAM_ID, mandate_id: "mand-1", milestone_id: null, satisfaction_delta: 3, reason_category: "weekend_update", created_at: "2026-08-26T00:00:00Z", race_name: "Race A" },
      { id: "evt-2", team_id: TEAM_ID, mandate_id: "mand-1", milestone_id: null, satisfaction_delta: -2, reason_category: "season_end", created_at: "2026-08-25T00:00:00Z", race_name: null },
    ],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });

  assert.equal(payload.minutes.length, 2);
  assert.match(payload.minutes[0].textKey, /reactions\.receipt_positive\./);
  assert.match(payload.minutes[1].textKey, /reactions\.receipt_negative\./);
});

test("stemning pr. medlem afledes KUN af milepæls-linkede kvitteringer på medlemmets ejede mål", async () => {
  const tables = baseTables({
    team_board_members: FIVE_MEMBERS,
    board_vision_milestones: [
      { id: "ms-1", team_id: TEAM_ID, milestone_key: "k1", goal: { type: "min_riders", target: 20, owner_archetype_key: "traditionalisten" }, target_season_number: 3, status: "achieved" },
    ],
    board_satisfaction_events: [
      { id: "evt-1", team_id: TEAM_ID, mandate_id: null, milestone_id: "ms-1", satisfaction_delta: 6, reason_category: "mandate.milestone.achieved", created_at: "2026-08-20T00:00:00Z" },
      // Mandat-niveau (ikke milestone-linket) — tæller IKKE med i mood.
      { id: "evt-2", team_id: TEAM_ID, mandate_id: "mand-1", milestone_id: null, satisfaction_delta: -50, reason_category: "weekend_update", created_at: "2026-08-21T00:00:00Z" },
    ],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });

  const traditionalisten = payload.board.members.find((m) => m.archetypeKey === "traditionalisten");
  const pragmatikeren = payload.board.members.find((m) => m.archetypeKey === "pragmatikeren");
  assert.equal(traditionalisten.mood, "positive");
  // Intet milepæls-event ejet af pragmatikeren → neutral default, uanset det
  // store negative mandat-niveau-event (som ikke er knyttet til ét mål).
  assert.equal(pragmatikeren.mood, "neutral");
});

test("aktiv konsekvens sætter confidence.consequence.active + lineKey fra det VÆRSTE lag", async () => {
  const tables = baseTables({
    board_relations: [{ id: "rel-1", team_id: TEAM_ID, confidence: 12, category_scores: {} }],
    board_consequences: [
      { id: "c1", team_id: TEAM_ID, status: "active", layer: 3 },
      { id: "c2", team_id: TEAM_ID, status: "active", layer: 5 },
    ],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });

  assert.equal(payload.confidence.consequence.active, true);
  assert.equal(payload.confidence.consequence.lineKey, "consequence.layer.sponsorPullout");
});

// ── #4586: navne-konsistens mellem medlemskort og citater ─────────────────────
//
// Brute-forcet kollisions-fixture (samme som boardVoice.test.js): ved
// (teamId: "team-1" = denne fils TEAM_ID, dnaKey: "skandinavisk_udvikling")
// kolliderer "pragmatikeren"s basisnavn med et andet medlems, så
// generateBoardMemberNames giver "pragmatikeren" salt > 0 når HELE
// bestyrelsen navngives samlet (namesByArchetype-kortene). Før #4586 kaldte
// sampleVoiceLine ind med ét medlem ad gangen (salt altid 0), så
// chairmanQuote.memberName/minutes[].memberName kunne hedde noget ANDET end
// board.members[].name for samme person. `resolveEventSpeaker` peger citat-
// og kvitterings-stemmen på formanden, så testen sætter "pragmatikeren" som
// formand for at ramme netop den kolliderede arketype begge steder.

const COLLISION_DNA_KEY = "skandinavisk_udvikling"; // TEAM_ID ("team-1") er allerede kollisions-teamet.
const COLLISION_CHAIRMAN_KEY = "pragmatikeren";
const COLLISION_MEMBERS = [
  { team_id: TEAM_ID, archetype_key: "sponsoraten", selection_kind: "identity", alignment_score: 3, is_chairman: false },
  { team_id: TEAM_ID, archetype_key: "resultatjaegeren", selection_kind: "identity", alignment_score: 2, is_chairman: false },
  { team_id: TEAM_ID, archetype_key: "talentspejderen", selection_kind: "identity", alignment_score: 2, is_chairman: false },
  { team_id: TEAM_ID, archetype_key: "traditionalisten", selection_kind: "wildcard", alignment_score: 1, is_chairman: false },
  { team_id: TEAM_ID, archetype_key: COLLISION_CHAIRMAN_KEY, selection_kind: "wildcard", alignment_score: 1, is_chairman: true },
];

test("#4586: board.members[].name, chairmanQuote.memberName og minutes[].memberName er ÉT og samme navn for den kolliderede arketype", async () => {
  // Egen-verificeret forudsætning (se boardVoice.test.js): den saltede
  // liste-navngivning for pragmatikeren er FAKTISK forskellig fra en
  // enkelt-medlems-navngivning i denne fixture, ellers beviser testen intet.
  const listNamed = generateBoardMemberNames({
    teamId: TEAM_ID,
    members: BOARD_ARCHETYPE_KEYS.slice(0, 5),
    dnaKey: COLLISION_DNA_KEY,
  });
  const [singleNamed] = generateBoardMemberNames({
    teamId: TEAM_ID,
    members: [COLLISION_CHAIRMAN_KEY],
    dnaKey: COLLISION_DNA_KEY,
  });
  const expectedName = listNamed.find((m) => m.archetype_key === COLLISION_CHAIRMAN_KEY).full_name;
  assert.notEqual(expectedName, singleNamed.full_name, "fixturen skal reelt indeholde en salt-kollision");

  const tables = baseTables({
    teams: [{ id: TEAM_ID, team_dna_key: COLLISION_DNA_KEY, created_at: "2026-08-15T00:00:00Z" }],
    team_board_members: COLLISION_MEMBERS,
    board_vision_milestones: [
      { id: "ms-1", team_id: TEAM_ID, milestone_key: "k1", goal: { type: "gc_wins", target: 2, category: "results" }, target_season_number: 3, status: "achieved" },
    ],
    board_satisfaction_events: [
      {
        id: "evt-1", team_id: TEAM_ID, mandate_id: null, milestone_id: "ms-1",
        satisfaction_delta: 8, reason_category: "mandate.milestone.achieved",
        created_at: "2026-08-25T00:00:00Z", race_name: null,
      },
    ],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });

  const memberCard = payload.board.members.find((m) => m.archetypeKey === COLLISION_CHAIRMAN_KEY);
  assert.equal(memberCard.name, expectedName);
  assert.equal(payload.board.chairmanQuote.memberName, expectedName);
  assert.equal(payload.minutes.length, 1);
  assert.equal(payload.minutes[0].memberName, expectedName);

  // Og dermed IKKE den forkerte (usaltede) enkelt-medlems-navngivning nogen
  // af de tre steder — det er selve regressions-beviset for #4586.
  assert.notEqual(payload.board.chairmanQuote.memberName, singleNamed.full_name);
  assert.notEqual(payload.minutes[0].memberName, singleNamed.full_name);
});

// ── 1/9-tillæg (orkestrator-afstemning mod frontend-PR #4569) ─────────────────

test("mandate.goals[] og vision.milestones[] bærer rå mål-felter til frontends getBoardGoalLabel", async () => {
  const tables = baseTables({
    team_board_members: FIVE_MEMBERS,
    board_mandates: [{
      id: "mand-1", team_id: TEAM_ID, season_number: 3, status: "active", signed_at: null,
      goals: [{
        type: "monument_podium", target: 2, label: "Top-3 i mindst 2 Monuments-loeb",
        cumulative: false, race_scope: "classics", category: "results",
      }],
    }],
    board_vision_milestones: [
      { id: "ms-1", team_id: TEAM_ID, milestone_key: "k1", target_season_number: 5, status: "pending",
        goal: { type: "min_national_riders", target: 3, label: "Min. 3 ryttere fra DNK", nationality_code: "DNK" } },
    ],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });

  const goal = payload.mandate.goals[0];
  assert.equal(goal.type, "monument_podium");
  assert.equal(goal.target, 2);
  assert.equal(goal.label, "Top-3 i mindst 2 Monuments-loeb");
  assert.equal(goal.cumulative, false);
  assert.equal(goal.race_scope, "classics");
  assert.equal(goal.nationality_code, null);
  // labelKey/labelParams bevares som separat fallback.
  assert.equal(goal.labelKey, "goalType.monument_podium");

  const milestone = payload.vision.milestones[0];
  assert.equal(milestone.type, "min_national_riders");
  assert.equal(milestone.target, 3);
  assert.equal(milestone.nationality_code, "DNK");
  assert.equal(milestone.label, "Min. 3 ryttere fra DNK");
});

test("top-level team.dnaKey + vision.titleKey afledt af holdets DNA", async () => {
  const tables = baseTables({
    teams: [{ id: TEAM_ID, team_dna_key: "sprint_kommerciel", created_at: "2026-08-15T00:00:00Z" }],
    board_vision_milestones: [
      { id: "ms-1", team_id: TEAM_ID, milestone_key: "k1", target_season_number: 5, status: "pending", goal: { type: "gc_wins", target: 2 } },
    ],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });

  assert.deepEqual(payload.team, { dnaKey: "sprint_kommerciel" });
  assert.equal(payload.vision.titleKey, "vision.title.sprint_kommerciel");
});

test("vision.titleKey falder tilbage til .default uden dnaKey", async () => {
  const tables = baseTables({
    board_vision_milestones: [
      { id: "ms-1", team_id: TEAM_ID, milestone_key: "k1", target_season_number: 5, status: "pending", goal: { type: "gc_wins", target: 2 } },
    ],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });
  assert.equal(payload.vision.titleKey, "vision.title.default");
});

test("board.members[].sinceSeason afledes af teams.created_at mod seasons.start_date (samme tal for alle medlemmer)", async () => {
  const tables = baseTables({ team_board_members: FIVE_MEMBERS });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });

  // Fixture: teams.created_at = 2026-08-15, sæson 3 startede 2026-07-31 (seneste
  // sæson hvis start_date <= created_at) -> sinceSeason = 3 for alle 5 medlemmer.
  assert.equal(payload.board.members.length, 5);
  for (const member of payload.board.members) {
    assert.equal(member.sinceSeason, 3);
  }
});

// ── #4579: mandate.goals[].status bruger nu FULD goal-kontekst ────────────────
//
// Før #4579 evaluerede boardRoom.js ALTID med en håndbygget LET kontekst
// (planDuration 1, cumulativeStats 0/0 hardkodet, INGEN divisionManagerCount/
// cumulative*/planStart*-felter). Mål-typer der kræver den fulde kontekst
// evaluerede derfor altid til `evaluateGoalProgress`s awaiting_data (mappet
// til on_track — en falsk "on track", ikke en ærlig datamangel). Hver test
// herunder stubber `loadGoalContext` (den nye injicerbare parameter) med
// netop de felter mål-typen kræver og assert'er den REELLE status — ikke
// on_track-af-datamangel — plus `awaitingData: false`.

function tablesWithSingleGoal(goal, overrides = {}) {
  return baseTables({
    team_board_members: FIVE_MEMBERS,
    board_mandates: [{
      id: "mand-4579", team_id: TEAM_ID, season_number: 3, status: "active",
      signed_at: "2026-08-01T00:00:00Z",
      goals: [goal],
    }],
    ...overrides,
  });
}

async function payloadForGoal(goal, { loadGoalContext = async () => ({}), ...overrides } = {}) {
  const supabase = makeSupabase(tablesWithSingleGoal(goal, overrides));
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID, loadGoalContext });
  return payload.mandate.goals[0];
}

test("#4579 top_n_finish: reel status fra standing.rank_in_division (ikke awaiting_data)", async () => {
  const goal = await payloadForGoal(
    { type: "top_n_finish", target: 3, category: "results" },
    { season_standings: [{ team_id: TEAM_ID, rank_in_division: 2, updated_at: "2026-08-20T00:00:00Z" }] },
  );
  assert.equal(goal.status, "achieved");
  assert.equal(goal.awaitingData, false);
});

test("#4579 stage_wins (ikke-kumulativ): reel status fra standing.stage_wins", async () => {
  const goal = await payloadForGoal(
    { type: "stage_wins", target: 2, cumulative: false, category: "results" },
    { season_standings: [{ team_id: TEAM_ID, stage_wins: 3, updated_at: "2026-08-20T00:00:00Z" }] },
  );
  assert.equal(goal.status, "achieved");
  assert.equal(goal.awaitingData, false);
});

test("#4579 stage_wins (ikke-kumulativ) tæller seasonOneDayWins med (#4034-paritet)", async () => {
  // 1 (etapesejr) + 2 (endagssejre, stubbet) = 3 >= target 3.
  const tables = tablesWithSingleGoal(
    { type: "stage_wins", target: 3, cumulative: false, category: "results" },
    { season_standings: [{ team_id: TEAM_ID, stage_wins: 1, updated_at: "2026-08-20T00:00:00Z" }] },
  );
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({
    supabase, teamId: TEAM_ID,
    loadGoalContext: async () => ({ seasonOneDayWins: 2 }),
  });
  const goal = payload.mandate.goals[0];
  assert.equal(goal.status, "achieved");
  assert.equal(goal.awaitingData, false);
  assert.equal(goal.achievedDisplay, "3");
});

test("#4579 gc_wins (ikke-kumulativ): reel status fra standing.gc_wins", async () => {
  const goal = await payloadForGoal(
    { type: "gc_wins", target: 1, cumulative: false, category: "results" },
    { season_standings: [{ team_id: TEAM_ID, gc_wins: 0, updated_at: "2026-08-20T00:00:00Z" }] },
  );
  assert.equal(goal.status, "behind");
  assert.equal(goal.awaitingData, false);
});

test("#4579 min_u25_riders: reel status fra riders", async () => {
  const goal = await payloadForGoal(
    { type: "min_u25_riders", target: 2, category: "identity" },
    { riders: [{ id: "r1", team_id: TEAM_ID, is_u25: true }, { id: "r2", team_id: TEAM_ID, is_u25: true }, { id: "r3", team_id: TEAM_ID, is_u25: false }] },
  );
  assert.equal(goal.status, "achieved");
  assert.equal(goal.awaitingData, false);
});

test("#4579 min_national_riders: reel status fra riders.nationality_code", async () => {
  const goal = await payloadForGoal(
    { type: "min_national_riders", target: 2, nationality_code: "DNK", category: "identity" },
    { riders: [{ id: "r1", team_id: TEAM_ID, nationality_code: "DNK" }, { id: "r2", team_id: TEAM_ID, nationality_code: "DNK" }, { id: "r3", team_id: TEAM_ID, nationality_code: "FRA" }] },
  );
  assert.equal(goal.status, "achieved");
  assert.equal(goal.awaitingData, false);
});

test("#4579 min_riders: reel status fra riders.length", async () => {
  // 8/20 = 0.4-ratio -> scoreHigherBetter under 0.65-grænsen -> "behind" (ikke "on_track").
  const goal = await payloadForGoal(
    { type: "min_riders", target: 20, category: "economy" },
    { riders: Array.from({ length: 8 }, (_, i) => ({ id: `r${i}`, team_id: TEAM_ID })) },
  );
  assert.equal(goal.status, "behind");
  assert.equal(goal.awaitingData, false);
});

test("#4579 no_outstanding_debt: reel status fra activeLoanCount", async () => {
  const goal = await payloadForGoal(
    { type: "no_outstanding_debt", target: 0, category: "economy" },
    { loans: [] },
  );
  assert.equal(goal.status, "achieved");
  assert.equal(goal.awaitingData, false);
});

// #6903 (spiller 19/10): kortet viste lønsum-bufferen (fx 311.304) som "target",
// mens kravet og forklaringen er nettostilling >= 0.
test("#6903 no_outstanding_debt: targetDisplay er målets 0, ikke score-kurvens lønsum-buffer", async () => {
  const goal = await payloadForGoal(
    { type: "no_outstanding_debt", target: 0, category: "economy" },
    { loans: [], loadGoalContext: async () => ({ wageBillPerSeason: 311304 }) },
  );
  assert.doesNotMatch(String(goal.targetDisplay), /311/, "lønsum-bufferen må ikke vises som mål");
  assert.match(String(goal.targetDisplay), /^0/);
  assert.equal(goal.receipt.countedParams.target, goal.targetDisplay, "kvitteringen viser samme mål");
});

test("#4579 signature_rider: reel status fra riders' star-score", async () => {
  const goal = await payloadForGoal(
    { type: "signature_rider", target: 1, category: "identity" },
    { riders: [{ id: "r1", team_id: TEAM_ID, popularity: 100, uci_points: 900 }] },
  );
  assert.equal(goal.status, "achieved");
  assert.equal(goal.awaitingData, false);
});

test("#4579 relative_rank: BEHIND når beatCount < target (divisionManagerCount stubbet)", async () => {
  // Kun 3 managere i puljen (stubbet) -> beatCount = 3 - 2 = 1 < target 3.
  const tables = tablesWithSingleGoal(
    { type: "relative_rank", target: 3, category: "results" },
    { season_standings: [{ team_id: TEAM_ID, rank_in_division: 2, league_division_id: 11, updated_at: "2026-08-20T00:00:00Z" }] },
  );
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({
    supabase, teamId: TEAM_ID,
    loadGoalContext: async () => ({ divisionManagerCount: 3 }),
  });
  assert.equal(payload.mandate.goals[0].status, "behind");
  assert.equal(payload.mandate.goals[0].awaitingData, false);
});

test("#4579 relative_rank: ACHIEVED når beatCount >= target (divisionManagerCount stubbet)", async () => {
  const tables = tablesWithSingleGoal(
    { type: "relative_rank", target: 3, category: "results" },
    { season_standings: [{ team_id: TEAM_ID, rank_in_division: 2, league_division_id: 11, updated_at: "2026-08-20T00:00:00Z" }] },
  );
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({
    supabase, teamId: TEAM_ID,
    // 6 managere i puljen -> beatCount = 6 - 2 = 4 >= target 3.
    loadGoalContext: async () => ({ divisionManagerCount: 6 }),
  });
  assert.equal(payload.mandate.goals[0].status, "achieved");
  assert.equal(payload.mandate.goals[0].awaitingData, false);
});

// ── #5618 · legacy-forhandling nyere end mandatet synkroniseres ind i payloaden ──
// Rodårsag: POST /board/sign skriver kun til board_profiles.current_goals,
// aldrig til board_mandates.goals. Spillerrapport: forhandlet top_n_finish
// target=7 (7. plads OK), Boardroom viste stadig target=5 (mandatets stale
// værdi) efter beta-skift. Uden reconcileMandateGoalsWithLegacyBoard-kaldet i
// buildBoardRoomPayload er denne test RØD (targetDisplay: "5"); med kaldet er
// den GRØN (targetDisplay: "7").
test("#5618 nyere legacy-forhandling (board_profiles.current_goals) overtager mandatets stale target", async () => {
  const tables = tablesWithSingleGoal(
    { type: "top_n_finish", target: 5, label: "Slut i top 5", category: "results" },
    {
      season_standings: [{ team_id: TEAM_ID, rank_in_division: 7, updated_at: "2026-09-20T00:00:00Z" }],
      board_profiles: [{
        id: "board-1yr-5618", team_id: TEAM_ID, plan_type: "1yr",
        // Forhandlet EFTER mandatets signed_at (2026-08-01) — spillerens "i dag".
        negotiated_at: "2026-09-24T10:11:00Z",
        current_goals: [{ type: "top_n_finish", target: 7, label: "Slut i top 7", category: "results" }],
      }],
    },
  );
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID, loadGoalContext: async () => ({}) });
  const goal = payload.mandate.goals[0];
  assert.equal(goal.target, 7, "mandatets stale target=5 skal overskrives af den nyere legacy-forhandling (target=7)");
  assert.equal(goal.targetDisplay, "7");
  assert.equal(goal.label, "Slut i top 7");
  // 7. plads == target 7 -> opnået, ikke "behind" som med det stale target=5.
  assert.equal(goal.status, "achieved");
});

// #5751 · #5618's første udgave krævede negotiated_at NYERE end mandatet. I
// prod er negotiated_at null på næsten alle 1yr-rækker, så spillerens hold
// (forhandlet til top-7, negotiated_at null, mandatet skrevet 11/9 med top-5)
// så stadig "top 5 / bagud" i Boardroom. RØD på main (target 5), GRØN efter.
test("#5751 afsluttet legacy-forhandling UDEN negotiated_at overtager mandatets stale target", async () => {
  const tables = tablesWithSingleGoal(
    { type: "top_n_finish", target: 5, label: "Slut i top 5", category: "results" },
    {
      board_mandates: [{
        id: "mand-5751a", team_id: TEAM_ID, season_number: 3, status: "active",
        signed_at: "2026-08-01T00:00:00Z", updated_at: "2026-09-11T10:26:00Z",
        goals: [{ type: "top_n_finish", target: 5, label: "Slut i top 5", category: "results" }],
      }],
      season_standings: [{ team_id: TEAM_ID, rank_in_division: 7, updated_at: "2026-09-20T00:00:00Z" }],
      board_profiles: [{
        id: "board-1yr-5751a", team_id: TEAM_ID, plan_type: "1yr",
        negotiation_status: "completed", negotiated_at: null,
        current_goals: [{ type: "top_n_finish", target: 7, label: "Slut i top 7", category: "results" }],
      }],
    },
  );
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID, loadGoalContext: async () => ({}) });
  const goal = payload.mandate.goals[0];
  assert.equal(goal.target, 7);
  assert.equal(goal.targetDisplay, "7");
  assert.equal(goal.label, "Slut i top 7");
  assert.equal(goal.status, "achieved", "7. plads mod forhandlet top-7 er opnået, ikke bagud");
});

// #5751 · Tilpasset fra #5618-testen "legacy ÆLDRE end mandatet rører intet":
// den regel er netop fejlen. Årsmødet dual-writer til legacy-rækken, så en
// afsluttet legacy-forhandling er altid den gældende, også når dens
// tidsstempel er ældre end mandatets updated_at.
test("#5751 afsluttet legacy-forhandling vinder også når den er ÆLDRE end mandatets updated_at", async () => {
  const tables = tablesWithSingleGoal(
    { type: "top_n_finish", target: 5, label: "Slut i top 5", category: "results" },
    {
      board_mandates: [{
        id: "mand-5618b", team_id: TEAM_ID, season_number: 3, status: "active",
        signed_at: "2026-08-01T00:00:00Z", updated_at: "2026-09-10T00:00:00Z",
        goals: [{ type: "top_n_finish", target: 5, label: "Slut i top 5", category: "results" }],
      }],
      season_standings: [{ team_id: TEAM_ID, rank_in_division: 7, updated_at: "2026-09-20T00:00:00Z" }],
      board_profiles: [{
        id: "board-1yr-5618b", team_id: TEAM_ID, plan_type: "1yr",
        negotiation_status: "completed", negotiated_at: "2026-08-15T00:00:00Z",
        current_goals: [{ type: "top_n_finish", target: 7, label: "Slut i top 7", category: "results" }],
      }],
    },
  );
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID, loadGoalContext: async () => ({}) });
  assert.equal(payload.mandate.goals[0].target, 7);
});

// #5751 · Tilpasset fra #5618-testen "mandat UDEN updated_at falder tilbage til
// signed_at": tidsstempler indgår ikke længere, så beskyttelsen mod en
// forkert legacy-overtagelse er nu negotiation_status. En forhandling der
// stadig er i gang (pending) må ikke flytte mandatets mål.
test("#5751 legacy-forhandling i gang (pending) rører ikke mandatets mål", async () => {
  const tables = tablesWithSingleGoal(
    { type: "top_n_finish", target: 7, label: "Slut i top 7", category: "results" },
    {
      board_mandates: [{
        id: "mand-5618c", team_id: TEAM_ID, season_number: 3, status: "active",
        signed_at: "2026-09-15T00:00:00Z",
        goals: [{ type: "top_n_finish", target: 7, label: "Slut i top 7", category: "results" }],
      }],
      season_standings: [{ team_id: TEAM_ID, rank_in_division: 7, updated_at: "2026-09-20T00:00:00Z" }],
      board_profiles: [{
        id: "board-1yr-5618c", team_id: TEAM_ID, plan_type: "1yr",
        negotiation_status: "pending", negotiated_at: "2026-09-24T00:00:00Z",
        current_goals: [{ type: "top_n_finish", target: 5, label: "Slut i top 5", category: "results" }],
      }],
    },
  );
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID, loadGoalContext: async () => ({}) });
  assert.equal(payload.mandate.goals[0].target, 7, "et igangværende forhandlingsudkast er ikke aftalt endnu");
});

// ── #5946 · mandat-modellen 'on': et UNDERSKREVET mandat er autoritativt ──
// Spillerrapport: genforhandlet til top 7 på årsmødet, Boardroom viste top 5.
// Den gamle 1yr-række var genskrevet med et standardmål efter underskriften
// (sæsonslut → 'pending' → den gamle auto-accept, negotiation_status=
// 'completed'), og #5751-reconciliationen lod den overskrive mandatet.
// RØD før #5946 (target 5), GRØN efter.
function tables5946({ stage, signedAt = "2026-09-27T19:03:00Z" } = {}) {
  return tablesWithSingleGoal(
    { type: "top_n_finish", target: 7, label: "Slut i top 7", category: "results" },
    {
      board_mandates: [{
        id: "mand-5946", team_id: TEAM_ID, season_number: 3, status: "active",
        signed_at: signedAt, updated_at: "2026-09-27T19:03:00Z",
        goals: [{ type: "top_n_finish", target: 7, label: "Slut i top 7", category: "results" }],
      }],
      season_standings: [{ team_id: TEAM_ID, rank_in_division: 6, updated_at: "2026-09-28T00:00:00Z" }],
      board_profiles: [{
        id: "board-1yr-5946", team_id: TEAM_ID, plan_type: "1yr",
        negotiation_status: "completed", negotiated_at: null,
        current_goals: [{ type: "top_n_finish", target: 5, label: "Slut i top 5", category: "results" }],
      }],
      ...(stage === undefined ? {} : { app_config: [{ key: "board_mandate_model_enabled", value: stage }] }),
    },
  );
}

test("#5946 'on' + underskrevet mandat target 7 mod gammel legacy-række target 5 → viser 7", async () => {
  const payload = await buildBoardRoomPayload({
    supabase: makeSupabase(tables5946({ stage: "on" })), teamId: TEAM_ID, loadGoalContext: async () => ({}),
  });
  const goal = payload.mandate.goals[0];
  assert.equal(goal.target, 7);
  assert.equal(goal.targetDisplay, "7");
  assert.equal(goal.label, "Slut i top 7");
  assert.equal(goal.status, "achieved", "6. plads mod det underskrevne top-7 er opnået");
});

test("#5946 'on' (boolean true, gammelt skema) behandles som 'on'", async () => {
  const payload = await buildBoardRoomPayload({
    supabase: makeSupabase(tables5946({ stage: true })), teamId: TEAM_ID, loadGoalContext: async () => ({}),
  });
  assert.equal(payload.mandate.goals[0].target, 7);
});

test("#5946 'beta' → #5751-reconciliationen gælder uændret (den gamle side er forhandlingsfladen)", async () => {
  const payload = await buildBoardRoomPayload({
    supabase: makeSupabase(tables5946({ stage: "beta" })), teamId: TEAM_ID, loadGoalContext: async () => ({}),
  });
  assert.equal(payload.mandate.goals[0].target, 5);
});

test("#5946 manglende flag-række (fail-safe) → #5751-reconciliationen gælder uændret", async () => {
  const payload = await buildBoardRoomPayload({
    supabase: makeSupabase(tables5946({})), teamId: TEAM_ID, loadGoalContext: async () => ({}),
  });
  assert.equal(payload.mandate.goals[0].target, 5);
});

test("#5946 'on' men mandat UDEN signed_at → reconciliationen gælder (intet underskrevet at stå på)", async () => {
  const payload = await buildBoardRoomPayload({
    supabase: makeSupabase(tables5946({ stage: "on", signedAt: null })), teamId: TEAM_ID, loadGoalContext: async () => ({}),
  });
  assert.equal(payload.mandate.goals[0].target, 5);
});

// ── #5946/#6122 · onboarding-fluebenet (board_plan_set) under 'on' ──

function onboardingTables({ stage = "on", mandates = [], events = [] } = {}) {
  return {
    app_config: stage == null ? [] : [{ key: "board_mandate_model_enabled", value: stage }],
    board_mandates: mandates,
    board_satisfaction_events: events,
  };
}

const SIGNED_MANDATE_ROW = { id: "m-1", team_id: TEAM_ID, status: "active", signed_at: "2026-09-27T19:03:00Z" };

test("#5946 loadMandateOnboardingSignal: 'on' + managerens egen underskrift → signed + signedByManager", async () => {
  const signal = await loadMandateOnboardingSignal({
    supabase: makeSupabase(onboardingTables({
      mandates: [SIGNED_MANDATE_ROW],
      events: [{ id: "e-1", team_id: TEAM_ID, mandate_id: "m-1", reason_category: "mandate.signed" }],
    })),
    teamId: TEAM_ID,
  });
  assert.deepEqual(signal, { signed: true, signedByManager: true });
});

test("#5946 loadMandateOnboardingSignal: auto-underskrevet mandat tæller IKKE som spillerhandling (#5103)", async () => {
  const signal = await loadMandateOnboardingSignal({
    supabase: makeSupabase(onboardingTables({
      mandates: [SIGNED_MANDATE_ROW],
      events: [{ id: "e-1", team_id: TEAM_ID, mandate_id: "m-1", reason_category: "mandate.auto_signed" }],
    })),
    teamId: TEAM_ID,
  });
  assert.deepEqual(signal, { signed: true, signedByManager: false });
});

test("#5946 loadMandateOnboardingSignal: ikke-underskrevet mandat → intet signal", async () => {
  const signal = await loadMandateOnboardingSignal({
    supabase: makeSupabase(onboardingTables({
      mandates: [{ ...SIGNED_MANDATE_ROW, status: "proposed", signed_at: null }],
      events: [{ id: "e-1", team_id: TEAM_ID, reason_category: "mandate.signed" }],
    })),
    teamId: TEAM_ID,
  });
  assert.deepEqual(signal, { signed: false, signedByManager: false });
});

test("#5946 loadMandateOnboardingSignal: 'beta'/'off'/manglende flag → intet signal (gammel regel uændret)", async () => {
  for (const stage of ["beta", "off", null]) {
    const signal = await loadMandateOnboardingSignal({
      supabase: makeSupabase(onboardingTables({
        stage,
        mandates: [SIGNED_MANDATE_ROW],
        events: [{ id: "e-1", team_id: TEAM_ID, reason_category: "mandate.signed" }],
      })),
      teamId: TEAM_ID,
    });
    assert.deepEqual(signal, { signed: false, signedByManager: false }, `stage=${stage}`);
  }
});

test("#5946 loadMandateOnboardingSignal: DB-fejl kaster aldrig (best-effort → intet signal)", async () => {
  const supabase = {
    from(table) {
      if (table === "app_config") return makeSupabase(onboardingTables()).from(table);
      return { select: () => { throw new Error("boom"); } };
    },
  };
  assert.deepEqual(await loadMandateOnboardingSignal({ supabase, teamId: TEAM_ID }), { signed: false, signedByManager: false });
});

test("#5946 GET /me/onboarding-progress: board_plan_set kobler mandat-signalet på (done kun ved managerens egen underskrift)", async () => {
  const { readFileSync } = await import("node:fs");
  const apiSource = readFileSync(new URL("../routes/api.js", import.meta.url), "utf8");
  const start = apiSource.indexOf('router.get("/me/onboarding-progress"');
  assert.ok(start !== -1);
  const block = apiSource.slice(start, start + 4500);
  assert.match(block, /loadMandateOnboardingSignal\(\{\s*supabase,\s*teamId\s*\}\)/);
  assert.match(block, /boardPlanNegotiated\s*=\s*\(boardsRes\.count\s*\|\|\s*0\)\s*>\s*0\s*\|\|\s*mandateSign\.signedByManager/);
  assert.match(block, /!boardPlanNegotiated\s*&&\s*mandateSign\.signed/);
});

test("#4579 sponsor_growth: BEHIND når vækst < target (sponsorGrowth*Income stubbet)", async () => {
  const tables = tablesWithSingleGoal({ type: "sponsor_growth", target: 20, category: "economy" });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({
    supabase, teamId: TEAM_ID,
    // (105-100)/100 = 5% < target 20%.
    loadGoalContext: async () => ({ sponsorGrowthBaselineIncome: 100, sponsorGrowthCurrentIncome: 105 }),
  });
  assert.equal(payload.mandate.goals[0].status, "behind");
  assert.equal(payload.mandate.goals[0].awaitingData, false);
});

test("#4579 sponsor_growth: ACHIEVED når vækst >= target (sponsorGrowth*Income stubbet)", async () => {
  const tables = tablesWithSingleGoal({ type: "sponsor_growth", target: 20, category: "economy" });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({
    supabase, teamId: TEAM_ID,
    // (150-100)/100 = 50% >= target 20%.
    loadGoalContext: async () => ({ sponsorGrowthBaselineIncome: 100, sponsorGrowthCurrentIncome: 150 }),
  });
  assert.equal(payload.mandate.goals[0].status, "achieved");
  assert.equal(payload.mandate.goals[0].awaitingData, false);
});

test("#4579 monument_podium: reel status fra cumulativeMonumentPodiums (stubbet)", async () => {
  const tables = tablesWithSingleGoal({ type: "monument_podium", target: 2, category: "results" });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({
    supabase, teamId: TEAM_ID,
    loadGoalContext: async () => ({ cumulativeMonumentPodiums: 3 }),
  });
  assert.equal(payload.mandate.goals[0].status, "achieved");
  assert.equal(payload.mandate.goals[0].awaitingData, false);
});

test("#4579 jersey_wins (kumulativ): reel status fra cumulativeJerseyWins (stubbet)", async () => {
  const tables = tablesWithSingleGoal({ type: "jersey_wins", target: 4, cumulative: true, category: "results" });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({
    supabase, teamId: TEAM_ID,
    loadGoalContext: async () => ({ cumulativeJerseyWins: 5 }),
  });
  assert.equal(payload.mandate.goals[0].status, "achieved");
  assert.equal(payload.mandate.goals[0].awaitingData, false);
});

test("#4579 jersey_wins (ikke-kumulativ): reel status fra seasonJerseyWins (stubbet)", async () => {
  const tables = tablesWithSingleGoal({ type: "jersey_wins", target: 2, cumulative: false, category: "results" });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({
    supabase, teamId: TEAM_ID,
    loadGoalContext: async () => ({ seasonJerseyWins: 3 }),
  });
  assert.equal(payload.mandate.goals[0].status, "achieved");
  assert.equal(payload.mandate.goals[0].awaitingData, false);
});

test("#4579 profitable_transfers: reel status fra cumulativeTransferBalance (stubbet)", async () => {
  const tables = tablesWithSingleGoal({ type: "profitable_transfers", target: 50_000, category: "economy" });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({
    supabase, teamId: TEAM_ID,
    loadGoalContext: async () => ({ cumulativeTransferBalance: 80_000 }),
  });
  assert.equal(payload.mandate.goals[0].status, "achieved");
  assert.equal(payload.mandate.goals[0].awaitingData, false);
});

test("#4579 u25_development_delta: reel status fra planStart*-baseline (stubbet) + rytternes stats", async () => {
  const tables = tablesWithSingleGoal(
    { type: "u25_development_delta", target: 8, category: "identity" },
    // planStartAvg = 100/2 = 50. currentAvg = (58+58)/2 = 58. delta/season(1) = 8 >= target 8.
    { riders: [{ id: "r1", team_id: TEAM_ID, is_u25: true, stat_fl: 58 }, { id: "r2", team_id: TEAM_ID, is_u25: true, stat_fl: 58 }] },
  );
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({
    supabase, teamId: TEAM_ID,
    loadGoalContext: async () => ({ planStartU25StatSum: 100, planStartU25Count: 2 }),
  });
  assert.equal(payload.mandate.goals[0].status, "achieved");
  assert.equal(payload.mandate.goals[0].awaitingData, false);
});

test("#4579 domestic_dominance: FORBLIVER awaiting_data (S-02g-skelet, dokumenteret kendt begrænsning)", async () => {
  const tables = tablesWithSingleGoal({ type: "domestic_dominance", target: 1, category: "identity" });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({
    supabase, teamId: TEAM_ID,
    loadGoalContext: async () => ({}),
  });
  const goal = payload.mandate.goals[0];
  // mapGoalEvaluationToStatus: awaiting_data -> on_track (aldrig en falsk alarm),
  // MEN awaitingData:true afslører nu at det er en datamangel, ikke en reel status.
  assert.equal(goal.status, "on_track");
  assert.equal(goal.awaitingData, true);
});

test("#4579 loadGoalContext kaster: payloaden leveres stadig, målet får awaitingData:true (best-effort-garanti)", async () => {
  const tables = tablesWithSingleGoal({ type: "relative_rank", target: 3, category: "results" });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({
    supabase, teamId: TEAM_ID,
    loadGoalContext: async () => { throw new Error("boom"); },
  });
  assert.ok(payload.mandate);
  const goal = payload.mandate.goals[0];
  assert.equal(goal.status, "on_track");
  assert.equal(goal.awaitingData, true);
});

test("#4579 loadGoalContext kaldes med boardId=source.from_board_id og leagueDivisionId=standing.league_division_id", async () => {
  const tables = tablesWithSingleGoal(
    { type: "relative_rank", target: 3, category: "results" },
    {
      board_mandates: [{
        id: "mand-4579", team_id: TEAM_ID, season_number: 3, status: "active",
        signed_at: "2026-08-01T00:00:00Z",
        source: { from_board_id: "board-xyz" },
        goals: [{ type: "relative_rank", target: 3, category: "results" }],
      }],
      board_profiles: [{ id: "board-xyz", team_id: TEAM_ID, plan_type: "1yr", seasons_completed: 0, plan_start_season_number: 3, plan_start_sponsor_income: 100 }],
      season_standings: [{ team_id: TEAM_ID, rank_in_division: 2, league_division_id: 42, updated_at: "2026-08-20T00:00:00Z" }],
    },
  );
  const supabase = makeSupabase(tables);
  let capturedArgs = null;
  const payload = await buildBoardRoomPayload({
    supabase, teamId: TEAM_ID,
    loadGoalContext: async (args) => { capturedArgs = args; return { divisionManagerCount: 5 }; },
  });
  assert.ok(payload.mandate);
  assert.ok(capturedArgs);
  assert.equal(capturedArgs.boardId, "board-xyz");
  assert.equal(capturedArgs.leagueDivisionId, 42);
});

// ── #4578: kvitterings-events baerer maal-tilstande ────────────────────────────
// Last movement, medlems-stemning og ejer-stemme i referatet — se afvigelse
// 4/5/7 (lukket) i boardRoom.js's modul-header.

test("deriveGoalMovements: foerste forekomst af en goal_key er IKKE en bevaegelse", () => {
  const events = [
    { id: "e1", created_at: "2026-08-20T00:00:00Z", goal_states: [{ goal_key: "k1", status: "behind", met: false }] },
  ];
  assert.deepEqual(deriveGoalMovements(events), []);
});

test("deriveGoalMovements: status-skift behind -> on_track er en IMPROVED bevaegelse", () => {
  const events = [
    // nyeste foerst (samme konvention som den rigtige fetch).
    { id: "e2", created_at: "2026-08-21T00:00:00Z", goal_states: [{ goal_key: "k1", status: "on_track", met: false }] },
    { id: "e1", created_at: "2026-08-20T00:00:00Z", goal_states: [{ goal_key: "k1", status: "behind", met: false }] },
  ];
  const movements = deriveGoalMovements(events);
  assert.equal(movements.length, 1);
  assert.equal(movements[0].eventId, "e2");
  assert.equal(movements[0].goalKey, "k1");
  assert.equal(movements[0].direction, "improved");
  assert.equal(movements[0].fromRank, 0);
  assert.equal(movements[0].toRank, 2);
});

test("deriveGoalMovements: met:true -> false er en WORSENED bevaegelse", () => {
  const events = [
    { id: "e2", created_at: "2026-08-21T00:00:00Z", goal_states: [{ goal_key: "k1", status: "on_track", met: false }] },
    { id: "e1", created_at: "2026-08-20T00:00:00Z", goal_states: [{ goal_key: "k1", status: "ahead", met: true }] },
  ];
  const movements = deriveGoalMovements(events);
  assert.equal(movements.length, 1);
  assert.equal(movements[0].direction, "worsened");
  assert.equal(movements[0].fromRank, 4);
  assert.equal(movements[0].toRank, 2);
});

test("deriveGoalMovements: awaiting_data/neutral ignoreres helt (hverken bevaegelse eller baseline-aendring)", () => {
  const events = [
    { id: "e3", created_at: "2026-08-22T00:00:00Z", goal_states: [{ goal_key: "k1", status: "on_track", met: false }] },
    { id: "e2", created_at: "2026-08-21T00:00:00Z", goal_states: [{ goal_key: "k1", status: "awaiting_data", met: false }] },
    { id: "e1", created_at: "2026-08-20T00:00:00Z", goal_states: [{ goal_key: "k1", status: "behind", met: false }] },
  ];
  const movements = deriveGoalMovements(events);
  // e2 (awaiting_data) ignoreres helt -> baseline er stadig "behind" (fra e1),
  // saa e3's on_track ER en bevaegelse imod DEN baseline, ikke imod e2.
  assert.equal(movements.length, 1);
  assert.equal(movements[0].eventId, "e3");
  assert.equal(movements[0].direction, "improved");
});

test("deriveGoalMovements: legacy-raekker uden goal_states springes over", () => {
  const events = [
    { id: "e2", created_at: "2026-08-21T00:00:00Z", goal_states: null },
    { id: "e1", created_at: "2026-08-20T00:00:00Z", goal_states: [{ goal_key: "k1", status: "behind", met: false }] },
  ];
  assert.deepEqual(deriveGoalMovements(events), []);
});

test("#4578 mandate.goals[].id er buildGoalKey(goal), IKKE type-index-fallback", async () => {
  const goal = { type: "monument_podium", target: 2, race_scope: "classics", category: "results" };
  const tables = baseTables({
    team_board_members: FIVE_MEMBERS,
    board_mandates: [{ id: "mand-1", team_id: TEAM_ID, season_number: 3, status: "active", goals: [goal] }],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });
  assert.equal(payload.mandate.goals[0].id, buildGoalKey(goal));
});

test("#4578 receipt.lastMovementAt/lastMovementKey udfyldes fra seneste bevaegelse i EJERENS stemme", async () => {
  const ownerKey = "resultatjaegeren";
  const goal = { type: "stage_wins", target: 5, category: "results", owner_archetype_key: ownerKey };
  const goalKey = buildGoalKey(goal);
  const tables = baseTables({
    team_board_members: FIVE_MEMBERS,
    board_mandates: [{
      id: "mand-1", team_id: TEAM_ID, season_number: 3, status: "active", signed_at: "2026-08-01T00:00:00Z",
      goals: [goal],
    }],
    board_satisfaction_events: [
      {
        id: "evt-1", team_id: TEAM_ID, mandate_id: "mand-1", milestone_id: null,
        satisfaction_delta: 2, reason_category: "weekend_update", created_at: "2026-08-20T00:00:00Z",
        goal_states: [{ goal_key: goalKey, type: "stage_wins", status: "behind", met: false }],
      },
      {
        id: "evt-2", team_id: TEAM_ID, mandate_id: "mand-1", milestone_id: null,
        satisfaction_delta: 3, reason_category: "weekend_update", created_at: "2026-08-25T00:00:00Z",
        goal_states: [{ goal_key: goalKey, type: "stage_wins", status: "on_track", met: false }],
      },
    ],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });

  const goalOut = payload.mandate.goals[0];
  assert.equal(goalOut.id, goalKey);
  assert.equal(goalOut.receipt.lastMovementAt, "2026-08-25T00:00:00Z");
  assert.ok(goalOut.receipt.lastMovementKey);
  assert.match(goalOut.receipt.lastMovementKey, new RegExp(`^archetypes\\.${ownerKey}\\.reactions\\.receipt_positive\\.`));
});

test("#4578 receipt.lastMovementAt/Key forbliver null naar maalets noegle ikke har nogen bevaegelse endnu", async () => {
  const goal = { type: "stage_wins", target: 5, category: "results", owner_archetype_key: "resultatjaegeren" };
  const tables = baseTables({
    team_board_members: FIVE_MEMBERS,
    board_mandates: [{ id: "mand-1", team_id: TEAM_ID, season_number: 3, status: "active", goals: [goal] }],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });
  const goalOut = payload.mandate.goals[0];
  assert.equal(goalOut.receipt.lastMovementAt, null);
  assert.equal(goalOut.receipt.lastMovementKey, null);
});

test("#4578 mood: to IMPROVED-bevaegelser paa et medlems eget maal giver positive stemning", async () => {
  const ownerKey = "traditionalisten";
  const goal = { type: "stage_wins", target: 5, category: "results", owner_archetype_key: ownerKey };
  const goalKey = buildGoalKey(goal);
  const tables = baseTables({
    team_board_members: FIVE_MEMBERS,
    board_mandates: [{ id: "mand-1", team_id: TEAM_ID, season_number: 3, status: "active", goals: [goal] }],
    board_satisfaction_events: [
      { id: "e1", team_id: TEAM_ID, mandate_id: "mand-1", milestone_id: null, satisfaction_delta: 1, reason_category: "weekend_update", created_at: "2026-08-18T00:00:00Z",
        goal_states: [{ goal_key: goalKey, status: "behind", met: false }] },
      { id: "e2", team_id: TEAM_ID, mandate_id: "mand-1", milestone_id: null, satisfaction_delta: 1, reason_category: "weekend_update", created_at: "2026-08-19T00:00:00Z",
        goal_states: [{ goal_key: goalKey, status: "on_track", met: false }] },
      { id: "e3", team_id: TEAM_ID, mandate_id: "mand-1", milestone_id: null, satisfaction_delta: 1, reason_category: "weekend_update", created_at: "2026-08-20T00:00:00Z",
        goal_states: [{ goal_key: goalKey, status: "ahead", met: true }] },
    ],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });
  const member = payload.board.members.find((m) => m.archetypeKey === ownerKey);
  // e1 saetter kun baseline. e2 (behind->on_track) og e3 (on_track->ahead+met)
  // er begge IMPROVED-bevaegelser paa ownerKey's eget maal.
  assert.equal(member.mood, "positive");
});

test("#4578 mood: blandet IMPROVED-bevaegelse + milepaels-negativt event giver korrekt sum", async () => {
  const ownerKey = "traditionalisten";
  const goal = { type: "stage_wins", target: 5, category: "results", owner_archetype_key: ownerKey };
  const goalKey = buildGoalKey(goal);
  const tables = baseTables({
    team_board_members: FIVE_MEMBERS,
    board_mandates: [{ id: "mand-1", team_id: TEAM_ID, season_number: 3, status: "active", goals: [goal] }],
    board_vision_milestones: [
      { id: "ms-1", team_id: TEAM_ID, milestone_key: "k1", goal: { type: "min_riders", target: 20, owner_archetype_key: ownerKey }, target_season_number: 3, status: "missed" },
    ],
    board_satisfaction_events: [
      { id: "e1", team_id: TEAM_ID, mandate_id: "mand-1", milestone_id: null, satisfaction_delta: 1, reason_category: "weekend_update", created_at: "2026-08-18T00:00:00Z",
        goal_states: [{ goal_key: goalKey, status: "behind", met: false }] },
      { id: "e2", team_id: TEAM_ID, mandate_id: "mand-1", milestone_id: null, satisfaction_delta: 1, reason_category: "weekend_update", created_at: "2026-08-19T00:00:00Z",
        goal_states: [{ goal_key: goalKey, status: "on_track", met: false }] },
      { id: "e3", team_id: TEAM_ID, mandate_id: null, milestone_id: "ms-1", satisfaction_delta: -6, reason_category: "mandate.milestone.missed", created_at: "2026-08-21T00:00:00Z" },
    ],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });
  const member = payload.board.members.find((m) => m.archetypeKey === ownerKey);
  // +1 (IMPROVED-bevaegelse) + (-6) (milepael missed) = -5 -> negative.
  assert.equal(member.mood, "negative");
});

test("#4578 minutes: mandat-niveau raekke MED en tilskrivelig bevaegelse taler i EJERENS stemme (memberName + textKey)", async () => {
  const ownerKey = "traditionalisten";
  const goal = { type: "stage_wins", target: 5, category: "results", owner_archetype_key: ownerKey };
  const goalKey = buildGoalKey(goal);
  const tables = baseTables({
    team_board_members: FIVE_MEMBERS,
    board_mandates: [{ id: "mand-1", team_id: TEAM_ID, season_number: 3, status: "active", goals: [goal] }],
    board_satisfaction_events: [
      { id: "e1", team_id: TEAM_ID, mandate_id: "mand-1", milestone_id: null, satisfaction_delta: 1, reason_category: "weekend_update", created_at: "2026-08-18T00:00:00Z", race_name: null,
        goal_states: [{ goal_key: goalKey, status: "behind", met: false }] },
      { id: "e2", team_id: TEAM_ID, mandate_id: "mand-1", milestone_id: null, satisfaction_delta: 4, reason_category: "weekend_update", created_at: "2026-08-19T00:00:00Z", race_name: null,
        goal_states: [{ goal_key: goalKey, status: "on_track", met: false }] },
    ],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });

  // e1 baerer ingen bevaegelse (den saetter kun baseline) -> falder tilbage til
  // formanden. e2 baerer bevaegelsen (behind->on_track) -> taler i ejerens stemme.
  const rowWithoutMovement = payload.minutes.find((m) => m.id === "e1");
  const rowWithMovement = payload.minutes.find((m) => m.id === "e2");
  const ownerName = payload.board.members.find((m) => m.archetypeKey === ownerKey).name;
  const chairmanName = payload.board.members.find((m) => m.role === "chair").name;

  assert.equal(rowWithMovement.memberName, ownerName);
  assert.match(rowWithMovement.textKey, new RegExp(`^archetypes\\.${ownerKey}\\.reactions\\.receipt_positive\\.`));
  assert.equal(rowWithoutMovement.memberName, chairmanName);
});

// ── Rene hjælpefunktioner ──────────────────────────────────────────────────────

test("deriveMemberRole: chairman -> chair, ellers højeste category_alignment", () => {
  assert.equal(deriveMemberRole({ archetypeKey: "sponsoraten", isChairman: true }), "chair");
  assert.equal(deriveMemberRole({ archetypeKey: "sponsoraten", isChairman: false }), "economy");
  assert.equal(deriveMemberRole({ archetypeKey: "resultatjaegeren", isChairman: false }), "results");
});

test("mapGoalEvaluationToStatus: met -> achieved, uanset mandate-status", () => {
  assert.equal(mapGoalEvaluationToStatus({ evaluation: { met: true, status: "behind" }, mandateStatus: "active" }), "achieved");
});

test("mapGoalEvaluationToStatus: behind + aktivt mandat -> behind; behind + completed -> failed", () => {
  assert.equal(mapGoalEvaluationToStatus({ evaluation: { met: false, status: "behind" }, mandateStatus: "active" }), "behind");
  assert.equal(mapGoalEvaluationToStatus({ evaluation: { met: false, status: "behind" }, mandateStatus: "completed" }), "failed");
});

test("mapGoalEvaluationToStatus: near_miss/watch -> at_risk", () => {
  assert.equal(mapGoalEvaluationToStatus({ evaluation: { met: false, status: "near_miss" }, mandateStatus: "active" }), "at_risk");
  assert.equal(mapGoalEvaluationToStatus({ evaluation: { met: false, status: "watch" }, mandateStatus: "active" }), "at_risk");
});

test("mapGoalEvaluationToStatus: awaiting_data (manglende live-data) mappes til on_track, aldrig en falsk alarm", () => {
  assert.equal(mapGoalEvaluationToStatus({ evaluation: { met: false, status: "awaiting_data" }, mandateStatus: "active" }), "on_track");
});

test("formatGoalDisplayValue: heltal uden decimal, ellers ét decimal, null for manglende data", () => {
  assert.equal(formatGoalDisplayValue(5), "5");
  assert.equal(formatGoalDisplayValue(5.26), "5.3");
  assert.equal(formatGoalDisplayValue(null), null);
  assert.equal(formatGoalDisplayValue(undefined), null);
  assert.equal(formatGoalDisplayValue(NaN), null);
});

test("resolveEventSpeaker: milepæls-reason_category -> chairman + milestone-beat", () => {
  const speaker = resolveEventSpeaker({
    row: { reason_category: "mandate.milestone.missed", satisfaction_delta: -6 },
    chairmanArchetypeKey: "sponsoraten",
  });
  assert.deepEqual(speaker, { archetypeKey: "sponsoraten", beat: "milestone_missed", isChairmanBeat: true });
});

test("resolveEventSpeaker: ukendt reason_category falder tilbage til receipt_positive/negative ud fra fortegn", () => {
  assert.equal(resolveEventSpeaker({ row: { reason_category: "weekend_update", satisfaction_delta: 2 }, chairmanArchetypeKey: "x" }).beat, "receipt_positive");
  assert.equal(resolveEventSpeaker({ row: { reason_category: "weekend_update", satisfaction_delta: -2 }, chairmanArchetypeKey: "x" }).beat, "receipt_negative");
});

test("deriveMemberMood: ingen events -> neutral; positiv sum -> positive; negativ sum -> negative", () => {
  assert.equal(deriveMemberMood({ ownedEvents: [], archetypeKey: "sponsoraten" }), "neutral");
  assert.equal(deriveMemberMood({
    ownedEvents: [{ ownerArchetypeKey: "sponsoraten", satisfaction_delta: 4 }, { ownerArchetypeKey: "sponsoraten", satisfaction_delta: -1 }],
    archetypeKey: "sponsoraten",
  }), "positive");
  assert.equal(deriveMemberMood({
    ownedEvents: [{ ownerArchetypeKey: "sponsoraten", satisfaction_delta: -4 }],
    archetypeKey: "sponsoraten",
  }), "negative");
});

test("deriveMemberMood: kun de seneste 5 (vinduet) tælles med", () => {
  const ownedEvents = [
    { ownerArchetypeKey: "x", satisfaction_delta: -1 },
    { ownerArchetypeKey: "x", satisfaction_delta: -1 },
    { ownerArchetypeKey: "x", satisfaction_delta: -1 },
    { ownerArchetypeKey: "x", satisfaction_delta: -1 },
    { ownerArchetypeKey: "x", satisfaction_delta: -1 },
    // Ligger UDENFOR N=5-vinduet (kaldet forudsætter allerede sorteret nyeste-først).
    { ownerArchetypeKey: "x", satisfaction_delta: 100 },
  ];
  assert.equal(deriveMemberMood({ ownedEvents, archetypeKey: "x" }), "negative");
});

test("deriveConsequenceLine: ingen aktive -> active:false", () => {
  assert.deepEqual(deriveConsequenceLine([]), { active: false, lineKey: null, lineParams: {} });
});

test("deriveMilestoneStatus: pending i indeværende sæson -> current + isCurrentSeason", () => {
  const result = deriveMilestoneStatus({ milestone: { status: "pending", target_season_number: 4 }, currentSeasonNumber: 4 });
  assert.deepEqual(result, { status: "current", isCurrentSeason: true });
});

test("deriveMilestoneStatus: pending i fremtidig sæson -> upcoming", () => {
  const result = deriveMilestoneStatus({ milestone: { status: "pending", target_season_number: 6 }, currentSeasonNumber: 4 });
  assert.deepEqual(result, { status: "upcoming", isCurrentSeason: false });
});

test("deriveMilestoneStatus: forfalden-men-ikke-evalueret (target < indeværende) -> current, ikke gættet missed", () => {
  const result = deriveMilestoneStatus({ milestone: { status: "pending", target_season_number: 2 }, currentSeasonNumber: 4 });
  assert.equal(result.status, "current");
  assert.equal(result.isCurrentSeason, false);
});

test("deriveMilestoneStatus: achieved/missed går igennem uændret uanset sæson-tal", () => {
  assert.deepEqual(deriveMilestoneStatus({ milestone: { status: "achieved", target_season_number: 99 }, currentSeasonNumber: 1 }), { status: "achieved", isCurrentSeason: false });
  assert.deepEqual(deriveMilestoneStatus({ milestone: { status: "missed", target_season_number: 1 }, currentSeasonNumber: 1 }), { status: "missed", isCurrentSeason: false });
});

test("buildGoalLabelSource: eksponerer rå snake_case-felter til frontends getBoardGoalLabel, defaults til null/false", () => {
  assert.deepEqual(
    buildGoalLabelSource({ type: "jersey_wins", target: 4, label: "Mindst 4 etapeloeb-troejer", cumulative: true, race_scope: null, nationality_code: null }),
    { type: "jersey_wins", target: 4, label: "Mindst 4 etapeloeb-troejer", cumulative: true, race_scope: null, nationality_code: null }
  );
  assert.deepEqual(
    buildGoalLabelSource({}),
    { type: null, target: null, label: null, cumulative: false, race_scope: null, nationality_code: null }
  );
  assert.deepEqual(
    buildGoalLabelSource(undefined),
    { type: null, target: null, label: null, cumulative: false, race_scope: null, nationality_code: null }
  );
});

test("deriveFoundingSeasonNumber: vælger seneste sæson hvis start_date <= teamCreatedAt", () => {
  const seasons = [
    { number: 1, start_date: "2026-05-08T00:00:00Z" },
    { number: 2, start_date: "2026-06-19T00:00:00Z" },
    { number: 3, start_date: "2026-07-31T00:00:00Z" },
  ];
  assert.equal(deriveFoundingSeasonNumber({ teamCreatedAt: "2026-08-15T00:00:00Z", seasons }), 3);
  assert.equal(deriveFoundingSeasonNumber({ teamCreatedAt: "2026-06-01T00:00:00Z", seasons }), 1);
});

test("deriveFoundingSeasonNumber: hold oprettet FØR nogen sæson startede falder tilbage til tidligste sæson", () => {
  const seasons = [
    { number: 2, start_date: "2026-06-19T00:00:00Z" },
    { number: 3, start_date: "2026-07-31T00:00:00Z" },
  ];
  assert.equal(deriveFoundingSeasonNumber({ teamCreatedAt: "2026-01-01T00:00:00Z", seasons }), 2);
});

test("deriveFoundingSeasonNumber: ingen sæsoner eller manglende teamCreatedAt-match uden sæsoner -> null", () => {
  assert.equal(deriveFoundingSeasonNumber({ teamCreatedAt: "2026-08-15T00:00:00Z", seasons: [] }), null);
  assert.equal(deriveFoundingSeasonNumber({ teamCreatedAt: null, seasons: [] }), null);
});

test("deriveFoundingSeasonNumber: manglende teamCreatedAt men sæsoner findes -> tidligste sæson (defensivt, aldrig crash)", () => {
  const seasons = [{ number: 1, start_date: "2026-05-08T00:00:00Z" }, { number: 2, start_date: "2026-06-19T00:00:00Z" }];
  assert.equal(deriveFoundingSeasonNumber({ teamCreatedAt: null, seasons }), 1);
});

// ── Tom voice-bucket → null-citat, ikke crash (design punkt 5) ────────────────
// `sampleFn` er kun injicerbar til DENNE test — alle 9 arketyper har i dag
// fuldt indhold i alle buckets (se boardVoice.test.js), så der er ingen ægte
// tom-bucket-case at ramme med rigtige data.

test("sampleVoiceLineOrNull: BoardVoiceEmptyBucketError degraderer til null, IKKE en crash", () => {
  const throwingFn = () => { throw new BoardVoiceEmptyBucketError("nationalist_purist", "receipt_positive"); };
  const result = sampleVoiceLineOrNull({ sampleFn: throwingFn, beat: "receipt_positive", archetypeKey: "nationalist_purist", seed: "x" });
  assert.equal(result, null);
});

test("sampleVoiceLineOrNull: andre fejl (ukendt beat/archetype = programmørfejl) kastes videre, IKKE svalgt", () => {
  const throwingFn = () => { throw new Error("ukendt beat"); };
  assert.throws(
    () => sampleVoiceLineOrNull({ sampleFn: throwingFn, beat: "not_a_beat", archetypeKey: "x", seed: "x" }),
    /ukendt beat/
  );
});

// ── #4557 (overblik + faner) · bonustilbuddet, lag 6 ────────────────────────

const BONUS_ROW = {
  id: "bo-1",
  team_id: TEAM_ID,
  layer: 6,
  status: "active",
  severity: 200000,
  payload: { extra_goal_type: "monument_podium", extra_goal_target: 1, extra_goal_label: "Top 3 i mindst 1 monument" },
  resolved_at: null,
  expires_at_season_id: "s3",
  created_at: "2026-08-30T10:00:00Z",
};

test("deriveBonusOffer: aktivt tilbud i den aktive saeson -> raa maal-felter + beloeb fra raekken", () => {
  const offer = deriveBonusOffer({ rows: [BONUS_ROW], currentSeasonId: "s3" });
  assert.equal(offer.id, "bo-1");
  assert.equal(offer.status, "active");
  assert.equal(offer.amount, 200000);
  assert.equal(offer.acceptedAt, null);
  assert.deepEqual(offer.extraGoal, { type: "monument_podium", target: 1, label: "Top 3 i mindst 1 monument" });
});

test("deriveBonusOffer: et tilbud fra en ANDEN saeson bliver ikke staaende paa siden", () => {
  const offer = deriveBonusOffer({ rows: [{ ...BONUS_ROW, expires_at_season_id: "s2" }], currentSeasonId: "s3" });
  assert.equal(offer, null);
});

test("deriveBonusOffer: AKTIVT tilbud med expires_at_season_id=null (indloeseligt naeste saeson) taeller altid med", () => {
  const offer = deriveBonusOffer({ rows: [{ ...BONUS_ROW, expires_at_season_id: null }], currentSeasonId: "s3" });
  assert.equal(offer.id, "bo-1");
});

// #9047 · Et tilbud accepteret mellem saesonslut og stampUnscopedBonusOffers
// beholder expires_at_season_id = null. Det maa kun vises i den saeson, det blev
// accepteret i (dansk dato), ikke i alle de foelgende.
const ACCEPTED_UNSCOPED = { ...BONUS_ROW, status: "accepted", expires_at_season_id: null };
const S3 = { currentSeasonId: "s3", currentSeasonStartDate: "2026-07-31" };

test("#9047 deriveBonusOffer: accepteret uden saeson-id foer den aktive saesons start -> skjult", () => {
  // 21:59Z er 23:59 dansk sommertid dagen foer starten.
  const row = { ...ACCEPTED_UNSCOPED, resolved_at: "2026-07-30T21:59:00Z" };
  assert.equal(deriveBonusOffer({ rows: [row], ...S3 }), null);
});

test("#9047 deriveBonusOffer: accepteret uden saeson-id paa startdagen (dansk tid) eller senere -> vist", () => {
  // 22:00Z den 30. er midnat den 31. i Danmark, altsaa startdagen.
  for (const resolved_at of ["2026-07-30T22:00:00Z", "2026-07-31T12:00:00Z", "2026-08-20T12:00:00Z"]) {
    const offer = deriveBonusOffer({ rows: [{ ...ACCEPTED_UNSCOPED, resolved_at }], ...S3 });
    assert.equal(offer?.id, "bo-1", resolved_at);
    assert.equal(offer.acceptedAt, resolved_at);
  }
});

test("#9047 deriveBonusOffer: accepteret uden saeson-id og uden brugbar resolved_at -> skjult", () => {
  for (const resolved_at of [null, "ikke-en-dato"]) {
    assert.equal(deriveBonusOffer({ rows: [{ ...ACCEPTED_UNSCOPED, resolved_at }], ...S3 }), null);
  }
});

test("#9047 deriveBonusOffer: AKTIVT tilbud uden saeson-id vises stadig, ogsaa bag en gammel accept", () => {
  const old = { ...ACCEPTED_UNSCOPED, id: "bo-0", resolved_at: "2026-07-20T12:00:00Z" };
  const active = { ...BONUS_ROW, expires_at_season_id: null };
  assert.equal(deriveBonusOffer({ rows: [old, active], ...S3 })?.id, "bo-1");
});

test("#9047 deriveBonusOffer: raekker MED saeson-id afgoeres kun af id'et, ikke af datoen", () => {
  const early = { ...BONUS_ROW, status: "accepted", resolved_at: "2026-07-20T12:00:00Z" };
  assert.equal(deriveBonusOffer({ rows: [early], ...S3 })?.id, "bo-1");
  const other = { ...early, expires_at_season_id: "s2", resolved_at: "2026-08-20T12:00:00Z" };
  assert.equal(deriveBonusOffer({ rows: [other], ...S3 }), null);
});

test("#9047 deriveBonusOffer: ukendt saesonstart -> som foer (raekken vises)", () => {
  const row = { ...ACCEPTED_UNSCOPED, resolved_at: "2026-07-20T12:00:00Z" };
  for (const currentSeasonStartDate of [undefined, null, "", "ikke-en-dato"]) {
    assert.equal(deriveBonusOffer({ rows: [row], currentSeasonId: "s3", currentSeasonStartDate })?.id, "bo-1");
  }
});

test("#9047 buildBoardRoomPayload: sidste saesons accept forsvinder ved to aktive saesoner og efter skiftet", async () => {
  const row = { ...ACCEPTED_UNSCOPED, resolved_at: "2026-10-24T18:00:00Z" };
  for (const [s4, s5, expected] of [
    ["active", "upcoming", "bo-1"],
    ["active", "active", null],
    ["completed", "active", null],
    ["completed", "upcoming", "bo-1"], // ingen aktiv saeson: som foer
  ]) {
    const supabase = makeSupabase(baseTables({
      seasons: [
        { id: "s4", number: 4, status: s4, start_date: "2026-09-27" },
        { id: "s5", number: 5, status: s5, start_date: "2026-10-25" },
      ],
      board_consequences: [row],
    }));
    const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });
    assert.equal(payload.bonusOffer?.id ?? null, expected, `s4=${s4}, s5=${s5}`);
  }
});

test("#9047 buildBoardRoomPayload: mange gamle accepter skubber ikke et nyt tilbud ud af opslaget", async () => {
  const old = Array.from({ length: 8 }, (_, i) => ({
    ...ACCEPTED_UNSCOPED, id: `old-${i}`,
    created_at: `2026-07-1${i}T10:00:00Z`, resolved_at: `2026-07-1${i}T12:00:00Z`,
  }));
  const fresh = { ...BONUS_ROW, expires_at_season_id: null };
  const withFresh = makeSupabase(baseTables({ board_consequences: [...old, fresh] }));
  assert.equal((await buildBoardRoomPayload({ supabase: withFresh, teamId: TEAM_ID })).bonusOffer?.id, "bo-1");
  const onlyOld = makeSupabase(baseTables({ board_consequences: old }));
  assert.equal((await buildBoardRoomPayload({ supabase: onlyOld, teamId: TEAM_ID })).bonusOffer, null);
});

test("deriveBonusOffer: et AKTIVT tilbud vinder over et accepteret (der er kun ét at handle paa)", () => {
  const accepted = { ...BONUS_ROW, id: "bo-0", status: "accepted", resolved_at: "2026-08-29T10:00:00Z" };
  const offer = deriveBonusOffer({ rows: [accepted, BONUS_ROW], currentSeasonId: "s3" });
  assert.equal(offer.id, "bo-1");
  assert.equal(offer.status, "active");
});

test("deriveBonusOffer: accepteret tilbud baerer resolved_at som acceptedAt (kvitterings-linjen)", () => {
  const accepted = { ...BONUS_ROW, status: "accepted", resolved_at: "2026-08-30T12:00:00Z" };
  const offer = deriveBonusOffer({ rows: [accepted], currentSeasonId: "s3" });
  assert.equal(offer.status, "accepted");
  assert.equal(offer.acceptedAt, "2026-08-30T12:00:00Z");
});

test("deriveBonusOffer: ingen raekker -> null (ingen stribe paa siden)", () => {
  assert.equal(deriveBonusOffer({ rows: [], currentSeasonId: "s3" }), null);
});

test("deriveConsequenceLine: lag 6 er en beloenning, ikke holdets vaerste konsekvens", () => {
  // Foer #4557 vandt lag 6 "hoejeste lag vinder"-reduktionen og stod som
  // konsekvens-linjen paa tillidskortet, samtidig med at det nu vises som et
  // tilbud i mandat-resuméet. Samme raekke, to modsatte betydninger.
  assert.deepEqual(
    deriveConsequenceLine([{ layer: 6 }]),
    { active: false, lineKey: null, lineParams: {} },
  );
  const withPenalty = deriveConsequenceLine([{ layer: 2 }, { layer: 6 }]);
  assert.equal(withPenalty.active, true);
  assert.equal(withPenalty.lineKey, "consequence.layer.salaryCap", "lag 2 skal vinde over lag 6");
});

test("buildBoardRoomPayload: lag 6-raekken bliver til payloadens bonusOffer", async () => {
  const supabase = makeSupabase(baseTables({ board_consequences: [BONUS_ROW] }));
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });
  assert.equal(payload.bonusOffer.id, "bo-1");
  assert.equal(payload.bonusOffer.amount, 200000);
  // ... og den staar IKKE ogsaa som en konsekvens paa tillidskortet.
  assert.equal(payload.confidence.consequence.active, false);
});

test("buildBoardRoomPayload: uden lag 6-raekker er bonusOffer null", async () => {
  const supabase = makeSupabase(baseTables());
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });
  assert.equal(payload.bonusOffer, null);
});

test("buildBoardRoomPayload: et accepteret bonus-maal markeres isBonus (ikke isStretch)", async () => {
  const goal = { type: "stage_wins", target: 2, label: "2 etapesejre", source: "bonus_offer", season_number: 3 };
  const supabase = makeSupabase(tablesWithSingleGoal(goal));
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });
  assert.equal(payload.mandate.goals[0].isBonus, true);
  assert.equal(payload.mandate.goals[0].isStretch, false);
});

test("#10017 buildBoardRoomPayload: gamle bonusmål uden sæson eller fra en tidligere sæson vises og tælles ikke", async () => {
  const goal = { type: "stage_wins", target: 2, label: "2 etapesejre", source: "bonus_offer" };
  const current = { ...goal, bonus_offer_id: "offer-3", season_number: 3 };
  const goalsFor = async (goals) => {
    const tables = tablesWithSingleGoal(current);
    tables.board_mandates[0].goals = goals;
    return (await buildBoardRoomPayload({ supabase: makeSupabase(tables), teamId: TEAM_ID })).mandate;
  };
  const planGoal = { type: "min_riders", target: 9 };
  const dirty = await goalsFor([planGoal, goal, { ...goal, bonus_offer_id: "offer-old" }, { ...current, season_number: 2, bonus_offer_id: "offer-2" }, current]);
  assert.equal(dirty.goals.length, 2);
  assert.deepEqual(dirty, await goalsFor([planGoal, current]));
});

// ── #5632 · afstand til bonustilbud + sponsoreffekt (genbrugt fra /board/status) ──
// Spillerrapport: begge var synlige i det gamle rum (PassiveModifierLine +
// BonusOfferProgressLine, BoardPage.jsx) men manglede helt i det nye
// Boardroom. Samme rene funktioner (boardTransparency.js), samme tal.

test("#5632 bonusOfferProgress: under taerskel viser en reel afstand (ikke bare eligible:false)", async () => {
  const goal = { type: "stage_wins", target: 4, category: "results" };
  const tables = tablesWithSingleGoal(goal, {
    // confidence 50 < SATISFACTION_THRESHOLDS.BONUS_OFFER (75).
    board_relations: [{ id: "rel-5632", team_id: TEAM_ID, confidence: 50, category_scores: {} }],
    season_standings: [{ team_id: TEAM_ID, stage_wins: 0, updated_at: "2026-08-20T00:00:00Z" }],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID, loadGoalContext: async () => ({}) });
  assert.equal(payload.bonusOfferProgress.eligible, false);
  assert.equal(payload.bonusOfferProgress.satisfaction_ok, false);
  // 75 - 50 + 1 = 26.
  assert.equal(payload.bonusOfferProgress.satisfaction_gap, 26);
  assert.equal(payload.bonusOfferProgress.goals_met, 0);
  assert.equal(payload.bonusOfferProgress.goals_total, 1);
});

test("#5632 bonusOfferProgress taeller EFTER #5618-reconciliation (aldrig et andet tal end goal-kortene selv)", async () => {
  // Mandatets EGET mål er target=5 (ikke opnået ved rank 7), men en nyere
  // legacy-forhandling overtager target=7 (opnået) — bonusOfferProgress'
  // goals_met skal følge DEN reconcilerede status, ikke mandatets rå værdi.
  const tables = tablesWithSingleGoal(
    { type: "top_n_finish", target: 5, category: "results" },
    {
      board_relations: [{ id: "rel-5632b", team_id: TEAM_ID, confidence: 90, category_scores: {} }],
      season_standings: [{ team_id: TEAM_ID, rank_in_division: 7, updated_at: "2026-09-20T00:00:00Z" }],
      board_profiles: [{
        id: "board-5632b", team_id: TEAM_ID, plan_type: "1yr",
        negotiated_at: "2026-09-24T10:11:00Z",
        current_goals: [{ type: "top_n_finish", target: 7, category: "results" }],
      }],
    },
  );
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID, loadGoalContext: async () => ({}) });
  assert.equal(payload.mandate.goals[0].status, "achieved");
  assert.equal(payload.bonusOfferProgress.goals_met, 1);
  assert.equal(payload.bonusOfferProgress.goals_total, 1);
});

test("#5632 passiveModifier: sponsoreffekten (lag 1) afledes af confidence.value, samme bånd som det gamle rum", async () => {
  const goal = { type: "min_riders", target: 5, category: "economy" };
  const tables = tablesWithSingleGoal(goal, {
    board_relations: [{ id: "rel-5632c", team_id: TEAM_ID, confidence: 85, category_scores: {} }],
    riders: Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, team_id: TEAM_ID })),
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID, loadGoalContext: async () => ({}) });
  assert.equal(payload.passiveModifier.satisfaction, 85);
  assert.equal(payload.passiveModifier.band, "strong_boost");
  assert.ok(payload.passiveModifier.modifier > 1, "confidence 85 skal give en POSITIV sponsor-effekt");
});

test("#5632 passiveModifier bruger board_profiles.budget_modifier (den PERSISTEREDE modifier sponsorEngine/economyEngine anvender), ikke kun et confidence-afledt fallback (reviewer-fund)", async () => {
  // confidence 85 ville via satisfactionToModifier ALENE give modifier 1.20
  // (strong_boost) — men holdets 1yr-board har en PERSISTERET budget_modifier
  // på 0.65 (fx en ældre straf der endnu ikke er udlignet af den nyere
  // confidence-stigning). Det gamle rum viste 0.65 (samme tal sponsorEngine/
  // economyEngine faktisk anvender på sponsorindtægten); uden fixet ville
  // Boardroom i stedet vise 1.20 — et helt andet bånd og fortegn.
  const goal = { type: "min_riders", target: 5, category: "economy" };
  const tables = tablesWithSingleGoal(goal, {
    board_relations: [{ id: "rel-5632d", team_id: TEAM_ID, confidence: 85, category_scores: {} }],
    riders: Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, team_id: TEAM_ID })),
    board_profiles: [{
      id: "board-5632d", team_id: TEAM_ID, plan_type: "1yr",
      budget_modifier: 0.65,
    }],
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID, loadGoalContext: async () => ({}) });
  assert.equal(payload.passiveModifier.modifier, 0.65, "skal bruge board_profiles.budget_modifier, ikke satisfactionToModifier(confidence)");
  assert.equal(payload.passiveModifier.pct, -35);
});

test("#5632 bonusOfferProgress/passiveModifier er null uden et mandat (samme null-disciplin som mandate/vision)", async () => {
  const supabase = makeSupabase(baseTables());
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID });
  assert.equal(payload.mandate, null);
  assert.equal(payload.bonusOfferProgress, null);
  assert.equal(payload.passiveModifier, null);
});

test("#5632 bonusOfferProgress/passiveModifier er null naar mandatet findes MEN confidence er ukendt (CodeRabbit-fund: ingen falsk straf fra et umaalt 0-tal)", async () => {
  // Mandat findes (goals[0] er stadig sat), men INGEN board_relations-raekke
  // -> confidence.value er null. Uden guarden ville begge transparency-
  // funktioner laese null som 0 internt og vise en falsk "staerk straf"-
  // sponsoreffekt + en beregnet bonus-afstand ud fra et tal der aldrig er maalt.
  const goal = { type: "min_riders", target: 5, category: "economy" };
  const tables = tablesWithSingleGoal(goal, {
    board_relations: [],
    riders: Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, team_id: TEAM_ID })),
  });
  const supabase = makeSupabase(tables);
  const payload = await buildBoardRoomPayload({ supabase, teamId: TEAM_ID, loadGoalContext: async () => ({}) });
  assert.equal(payload.confidence.value, null);
  assert.ok(payload.mandate, "mandatet skal stadig findes/vises");
  assert.equal(payload.bonusOfferProgress, null);
  assert.equal(payload.passiveModifier, null);
});

test("#7928 F4 deriveMemberMoodReason: nyeste haendelse med stemningens fortegn forklarer prikken", () => {
  const goal = { type: "division_finish", target: 6 };
  const events = [
    { ownerArchetypeKey: "rangliste", satisfaction_delta: -1, moodKind: "milestoneMissed", moodGoal: goal },
    { ownerArchetypeKey: "rangliste", satisfaction_delta: 1, moodKind: "goalAhead", moodGoal: { type: "min_wins", target: 1 } },
    { ownerArchetypeKey: "andet", satisfaction_delta: -3, moodKind: "goalBehind", moodGoal: null },
  ];
  const reason = deriveMemberMoodReason({ ownedEvents: events, archetypeKey: "rangliste", mood: "negative" });
  assert.equal(reason.kind, "milestoneMissed");
  assert.equal(reason.goal.type, "division_finish");
  assert.equal(reason.goal.target, 6);
  assert.equal(reason.goal.labelKey, "goalType.division_finish");
  assert.equal(deriveMemberMoodReason({ ownedEvents: events, archetypeKey: "rangliste", mood: "positive" }).kind, "goalAhead");
  assert.equal(deriveMemberMoodReason({ ownedEvents: events, archetypeKey: "rangliste", mood: "neutral" }), null);
  // Ungdomsresultater uden maal: kind uden goal.
  const youth = deriveMemberMoodReason({
    ownedEvents: [{ ownerArchetypeKey: "talent", satisfaction_delta: -1, moodKind: "youthResults", moodGoal: null }],
    archetypeKey: "talent",
    mood: "negative",
  });
  assert.deepEqual(youth, { kind: "youthResults", goal: null });
});
