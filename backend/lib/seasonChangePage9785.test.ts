// #9785: siden "Sæsonskiftet". Hver prøve er en påstand, en spiller læser på siden.
import test from "node:test";
import assert from "node:assert/strict";
import { createFakeSupabase } from "./testUtils/fakeSupabase.js";
import {
  contractsEnding, loadSeasonChangePage, loadSeasonChangeStatus, seasonChangeTimeline, seasonChangeWindow,
  seasonsAround, wageLine, youthTodo,
} from "./seasonChangePage9785.ts";
import { buildSeasonSwitchSettlement } from "./seasonSwitchState.ts";
import type { YouthSeasonState } from "./youthSeasonState8931.ts";

const PLANNED = new Date("2026-12-26T16:00:00.000Z"); // lørdag kl. 17 dansk tid
const at = (iso: string) => new Date(iso);

// ---------------------------------------------------------------- hvornår siden vises

test("siden vises fra seks dage før skiftet, så \"lørdag\" aldrig kan være lørdagen før", () => {
  assert.equal(seasonChangeWindow({ plannedAt: PLANNED, now: at("2026-12-19T22:59:00Z") }).visible, false);
  assert.equal(seasonChangeWindow({ plannedAt: PLANNED, now: at("2026-12-19T23:01:00Z") }).visible, true);
});

test("fristen er åben til kl. 17 og lukket fra kl. 17", () => {
  assert.deepEqual(seasonChangeWindow({ plannedAt: PLANNED, now: at("2026-12-26T15:59:59Z") }), { visible: true, started: false });
  assert.deepEqual(seasonChangeWindow({ plannedAt: PLANNED, now: at("2026-12-26T16:00:00Z") }), { visible: true, started: true });
});

test("siden forsvinder, når skiftet er meldt færdigt", () => {
  const now = at("2026-12-26T16:40:00Z");
  assert.equal(seasonChangeWindow({ plannedAt: PLANNED, now, inProgressSince: "2026-12-26T16:05:00Z" }).visible, true);
  assert.equal(seasonChangeWindow({ plannedAt: PLANNED, now, lastCompletedAt: "2026-12-26T16:30:00Z" }).visible, false);
});

test("det forrige skifte lukker ikke siden for det næste", () => {
  assert.equal(seasonChangeWindow({ plannedAt: PLANNED, now: at("2026-12-23T12:00:00Z"), lastCompletedAt: "2026-11-28T17:00:00Z" }).visible, true);
});

test("uden en dato vises siden ikke, og en gammel dato vises ikke igen", () => {
  assert.equal(seasonChangeWindow({ plannedAt: null, now: at("2026-12-23T12:00:00Z") }).visible, false);
  assert.equal(seasonChangeWindow({ plannedAt: PLANNED, now: at("2026-12-28T12:00:00Z") }).visible, false);
});

// ---------------------------------------------------------------- hvilke sæsoner

test("sæsonen, der slutter, er den nyeste, der er begyndt før skiftets dag", () => {
  const rows = [
    { id: "s5", number: 5, start_date: "2026-10-28" }, { id: "s6", number: 6, start_date: "2026-11-30" },
    { id: "s7", number: 7, start_date: "2026-12-26" },
  ];
  assert.deepEqual(seasonsAround(rows, PLANNED), { from: 6, to: 7, toId: "s7" });
  assert.deepEqual(seasonsAround(rows.slice(0, 2), PLANNED), { from: 6, to: 7, toId: null });
  assert.throws(() => seasonsAround([], PLANNED), /ingen sæson/i);
});

// ---------------------------------------------------------------- "4 kontrakter udløber"

const cashRider = (id: string, over = {}) => ({ id, contract_end_season: 6, pending_team_id: null, is_academy: false, ...over });

test("kontrakter tæller alle trupper, men ikke dem, spilleren ikke kan forlænge", () => {
  const state = {
    currentSeasonNumber: 6,
    riders: [
      cashRider("senior"), cashRider("ungdom", { is_academy: true }), cashRider("stopper"), cashRider("venter"),
      cashRider("solgt", { pending_team_id: "andet" }), cashRider("lang", { contract_end_season: 7 }), cashRider("ingen", { contract_end_season: null }),
    ],
    retiringRiderIds: new Set(["stopper"]), waitingReleaseRiderIds: new Set(["venter"]),
  };
  assert.equal(contractsEnding(state), 2);
});

// ---------------------------------------------------------------- "3 af 6 juniorer til løbene"

// I sæson 7 er en rytter født 2015 junior (17 år), og en født 2013 er U23 (19 år): riderSeasonAge.js.
const JUNIOR = "2015-05-05", U23 = "2013-05-05";
const youthRider = (id: string, over = {}) => ({
  id, team_id: "t", squad: "junior", birthdate: JUNIOR, is_retired: false, pending_team_id: null, contract_end_season: 7, ...over,
});
function youthState(over: Partial<YouthSeasonState> = {}): YouthSeasonState {
  return {
    today: "2026-12-23", activeSeason: 6, targetSeason: 7, seasonNumberById: new Map(), standings: [],
    pools: [{ id: 1, index: 0, squad: "junior" }, { id: 2, index: 0, squad: "u23" }],
    teams: [{ id: "t", is_ai: false, junior_league_division_id: 1, u23_league_division_id: null }],
    riders: [], injuredIds: new Set(), leavingIds: new Set(), trainOnly: new Set(), ...over,
  } as YouthSeasonState;
}
const juniors = (n: number, over = {}) => Array.from({ length: n }, (_, i) => youthRider(`j${i}`, over));

test("et hold med plads og for få ryttere får tallet, og kun for den trup, det har plads i", () => {
  assert.deepEqual(youthTodo(youthState({ riders: juniors(3) }), "t"), [{ key: "youth_riders", squad: "junior", riders: 3, needed: 6 }]);
});

test("seks ryttere er nok, og uden plads er der ingen linje", () => {
  assert.deepEqual(youthTodo(youthState({ riders: juniors(6) }), "t"), []);
  const noSeat = [{ id: "t", is_ai: false, junior_league_division_id: null, u23_league_division_id: null }] as never;
  assert.deepEqual(youthTodo(youthState({ riders: juniors(3), teams: noSeat }), "t"), []);
});

test("en udløbende kontrakt tæller ikke med, og en rytter, der bliver for gammel, tæller på U23", () => {
  const riders = [...juniors(4), youthRider("udløber", { contract_end_season: 6 }), youthRider("ældre", { birthdate: U23 })];
  const teams = [{ id: "t", is_ai: false, junior_league_division_id: 1, u23_league_division_id: 2 }] as never;
  assert.deepEqual(youthTodo(youthState({ riders, teams }), "t"), [
    { key: "youth_riders", squad: "junior", riders: 4, needed: 6 },
    { key: "youth_riders", squad: "u23", riders: 1, needed: 6 },
  ]);
});

test("en købt junior, der venter på levering, tæller hos køberen, når kontrakten når ind i den nye sæson", () => {
  const bought = ["købt 1", "købt 2"].map((id) => youthRider(id, { team_id: "sælger", pending_team_id: "t" }));
  const tooShort = youthRider("kort", { team_id: "sælger", pending_team_id: "t", contract_end_season: 6 });
  const noEnd = youthRider("uden slutår", { team_id: "sælger", pending_team_id: "t", contract_end_season: null });
  const sold = youthRider("solgt", { pending_team_id: "andet" });
  assert.deepEqual(youthTodo(youthState({ riders: [...juniors(3), ...bought, tooShort, noEnd, sold] }), "t"), [
    { key: "youth_riders", squad: "junior", riders: 5, needed: 6 },
  ]);
});

test("Kun træning koster pladsen i omlægningen til sæson 7 og har sin egen linje", () => {
  const trainOnly = new Set(["t|junior"]);
  assert.deepEqual(youthTodo(youthState({ riders: juniors(6), trainOnly }), "t"), [{ key: "youth_train_only", squad: "junior" }]);
  assert.deepEqual(youthTodo(youthState({ riders: juniors(3), trainOnly }), "t").map((row) => row.key), ["youth_riders", "youth_train_only"]);
  const next = { activeSeason: 7, targetSeason: 8, trainOnly, riders: juniors(6, { contract_end_season: 8, birthdate: "2016-05-05" }) };
  assert.deepEqual(youthTodo(youthState(next), "t"), []);
});

// ---------------------------------------------------------------- "Du mangler cirka X CZ$ til løn"

const step = (key: string, amount: number | null, balance_after: number) => ({ key, amount, balance_after });
const lineOf = (starting_balance: number | null, steps: ReturnType<typeof step>[], bids = 0) => wageLine({ starting_balance, steps } as never, bids);

test("de gamle regler: nødlånet er det, der mangler til lønnen", () => {
  const steps = [step("books_close", null, 100), step("sponsor", 400, 500), step("emergency_loan", 300, 800), step("salary", -800, 0)];
  assert.deepEqual(lineOf(100, steps), { key: "wages", missing: 300, emergency_loan: true, with_bids: false });
  assert.deepEqual(lineOf(100, steps, 50), { key: "wages", missing: 300, emergency_loan: true, with_bids: true }, "buddene er allerede trukket fra saldoen");
});

test("rækker nødlånet ikke, tæller resten også med", () => {
  const part = [step("emergency_loan", 200, 700), step("salary", -800, -100)];
  assert.deepEqual(lineOf(100, part), { key: "wages", missing: 300, emergency_loan: true, with_bids: false });
  assert.deepEqual(lineOf(100, [step("salary", -800, -300)]), { key: "wages", missing: 300, emergency_loan: false, with_bids: false });
});

test("et hold, der kan betale, har ingen linje, og ukendte tal bliver aldrig til et gæt", () => {
  assert.equal(lineOf(100, [step("salary", -80, 20)]), null);
  assert.equal(lineOf(-50, [step("salary", 0, -50)]), null, "uden løn mangler der intet til løn");
  assert.throws(() => lineOf(null, []), /not known/);
  assert.throws(() => lineOf(100, []), /not known/);
});

// ---------------------------------------------------------------- "Sådan foregår det"

const facts = {
  changeAt: PLANNED, toSeason: 7, trainNow: true, divisionsMove: true, form: { mode: "decay", decayTarget: 50, baselineValue: 40 },
  fatigueReset: true, injuryMode: "clear", dailyWages: false, auctionsContinue: true, midnightFrom: "2026-12-23",
  firstStages: { senior: "2026-12-28T10:00:00+00:00", u23: "2026-12-28T14:10:00+00:00", junior: "2026-12-28T14:20:00+00:00" },
};

test("rækkefølgen siger det, reglerne siger", () => {
  assert.deepEqual(seasonChangeTimeline(facts), {
    train_now: true, divisions: true, form_target: 50, fatigue_reset: true, injuries_cleared: true, wages_paid: true,
    auctions_continue: true, midnight_training: true, race_free_day: "2026-12-27", youth_groups_ready: true,
    first_race_at: "2026-12-28T10:00:00+00:00", first_junior_race_at: "2026-12-28T14:20:00+00:00",
  });
});

test("er en regel slået fra, siger siden det ikke", () => {
  const off = seasonChangeTimeline({
    ...facts, trainNow: false, divisionsMove: false, form: { mode: "off", decayTarget: 50, baselineValue: 40 },
    fatigueReset: false, injuryMode: "off", dailyWages: true, auctionsContinue: false, midnightFrom: null,
  });
  assert.deepEqual(
    [off.train_now, off.divisions, off.form_target, off.fatigue_reset, off.injuries_cleared, off.wages_paid, off.auctions_continue, off.midnight_training],
    [false, false, null, false, false, false, false, false],
  );
  assert.equal(seasonChangeTimeline({ ...facts, form: { mode: "baseline", decayTarget: 50, baselineValue: 40 } }).form_target, 40);
  assert.equal(seasonChangeTimeline({ ...facts, midnightFrom: "2026-12-27" }).midnight_training, false);
});

test("den løbsfri dag læses af kalenderen og ikke af en regel", () => {
  const day = (senior: string | null, u23: string | null = null, junior: string | null = null) =>
    seasonChangeTimeline({ ...facts, firstStages: { senior, u23, junior } }).race_free_day;
  assert.equal(day("2026-12-27T10:00:00Z"), null, "der er løb dagen efter");
  assert.equal(day("2026-12-28T10:00:00Z", "2026-12-27T14:00:00Z"), null, "ungdomsløb er også løb");
  assert.equal(day("2026-12-26T23:30:00Z"), null, "00.30 dansk tid er dagen efter");
  assert.equal(day("2026-12-28T10:00:00Z"), "2026-12-27");
  assert.equal(day(null), null, "uden en kalender loves ingen løbsfri dag");
});

test("ungdomsgrupperne nævnes kun, når begge ungdomskalendere er lagt ind, der er en løbsfri dag, og skiftet er til sæson 7", () => {
  const ready = (over: object) => seasonChangeTimeline({ ...facts, ...over }).youth_groups_ready;
  const { senior, u23, junior } = facts.firstStages;
  assert.equal(ready({}), true);
  assert.equal(ready({ firstStages: { senior, u23: null, junior: null } }), false, "seniorernes kalender siger intet om ungdommen");
  assert.equal(ready({ firstStages: { senior, u23, junior: null } }), false);
  assert.equal(ready({ firstStages: { senior, u23: null, junior } }), false);
  assert.equal(ready({ firstStages: { senior: "2026-12-27T10:00:00Z", u23, junior } }), false, "uden en løbsfri dag er der ingen linje at stå på");
  assert.equal(ready({ toSeason: 8 }), false);
});

// ---------------------------------------------------------------- læsningen

const stage = (squad: string, scheduled_at: string, season = "s7") => ({ scheduled_at, "races.season_id": season, "races.squad": squad });
function world(over: Record<string, unknown[]> = {}) {
  return {
    app_config: [
      { key: "season_transition_planned_at", value: PLANNED.toISOString() },
      { key: "season_form_reset_mode", value: "decay" }, { key: "season_injury_reset_mode", value: "clear" },
      { key: "season_fatigue_reset_enabled", value: "on" }, { key: "wage_deduction_mode", value: "season_upfront" },
      { key: "training_midnight_from", value: "2026-12-23" }, { key: "training_train_now", value: "on" },
    ],
    seasons: [{ id: "s6", number: 6, start_date: "2026-11-30", status: "active" }, { id: "s7", number: 7, start_date: "2026-12-27", status: "upcoming" }],
    admin_log: [],
    race_stage_schedule: [
      stage("senior", "2026-12-26T14:00:00Z", "s6"), stage("senior", "2026-12-26T15:00:00Z"),
      stage("senior", "2026-12-28T11:00:00Z"), stage("senior", "2026-12-28T10:00:00Z"),
      stage("u23", "2026-12-28T14:10:00Z"), stage("junior", "2026-12-28T14:20:00Z"),
    ],
    teams: [{ id: "t", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, parked_at: null, retired_at: null, pending_removal_at: null, junior_league_division_id: 1, u23_league_division_id: null }],
    riders: [...juniors(3), ...["a", "b"].map((id) => youthRider(id, { squad: "senior", birthdate: "1998-05-05", contract_end_season: 6 }))],
    league_divisions: [{ id: 1, squad: "junior", pool_index: 0, retired_at: null }],
    team_youth_race_opt_outs: [],
    auctions: [],
    ...over,
  };
}
const switchState = {
  team: { id: "t", balance: 100 }, currentSeasonNumber: 6, riders: [cashRider("a"), cashRider("b")], retiringRiderIds: new Set(), waitingReleaseRiderIds: new Set(),
};
const settlement = { starting_balance: 100, steps: [step("emergency_loan", 300, 800), step("salary", -800, 0)] };
// En fejl i holdets tal giver "todo: null" til spilleren. Her vælter den prøven, medmindre prøven selv vil se den.
const load = (db: unknown, over = {}) => loadSeasonChangePage({
  supabase: db as never, teamId: "t", isBetaTester: false, now: at("2026-12-23T12:00:00Z"), reportError: (error) => { throw error; },
  loadSwitchState: async () => switchState as never, settle: () => settlement as never, ...over,
});

test("siden samler holdets linjer og rækkefølgen i ét svar", async () => {
  const page = await load(createFakeSupabase(world()));
  assert.equal(page.visible, true);
  if (!page.visible) return;
  assert.deepEqual([page.change_at, page.from_season, page.to_season, page.started], [PLANNED.toISOString(), 6, 7, false]);
  assert.deepEqual(page.todo, [
    { key: "contracts", count: 2 },
    { key: "youth_riders", squad: "junior", riders: 3, needed: 6 },
    { key: "wages", missing: 300, emergency_loan: true, with_bids: false },
  ]);
  assert.equal(page.todo_complete, true);
  assert.equal(page.timeline.first_race_at, "2026-12-28T10:00:00Z", "den nye sæsons første løb efter skiftet");
  assert.equal(page.timeline.first_junior_race_at, "2026-12-28T14:20:00Z", "juniorernes eget løb og ikke seniorernes");
  assert.equal(page.timeline.auctions_continue, false, "uden kontakten gælder de gamle regler");
});

test("kontakterne læses, som skiftet læser dem", async () => {
  const withConfig = (key: string, value: string) => createFakeSupabase(world({
    app_config: [...world().app_config.filter((row) => (row as { key: string }).key !== key), { key, value }],
  }));
  const timeline = async (db: unknown, over = {}) => {
    const page = await load(db, over);
    assert.ok(page.visible);
    return page.timeline;
  };
  assert.equal((await timeline(createFakeSupabase(world()))).divisions, true);
  assert.equal((await timeline(withConfig("season_end_skip_division_movement", "on"))).divisions, false, "springes op og ned over, loves det ikke");
  assert.equal((await timeline(withConfig("auctions_cross_season_8875", "on"))).auctions_continue, true);
  const beta = () => withConfig("training_train_now", "beta");
  assert.equal((await timeline(beta(), { isBetaTester: true })).train_now, true);
  assert.equal((await timeline(beta())).train_now, false, "uden knappen Træn nu er der ingen linje om den");
});

test("kan en kontakt, der ændrer rækkefølgen, ikke læses, fejler siden i stedet for at gætte", async () => {
  type Query = { eq: (column: string, value: unknown) => unknown };
  const db = createFakeSupabase(world()) as unknown as { from: (table: string) => { select: (columns: string) => Query } };
  const failing = { maybeSingle: async () => ({ data: null, error: { message: "nede" } }) };
  for (const key of ["auctions_cross_season_8875", "season_end_skip_division_movement", "season_fatigue_reset_enabled"]) {
    const from = (table: string) => ({
      select: (columns: string) => {
        const query = db.from(table).select(columns), eq = query.eq.bind(query);
        query.eq = (column, value) => (value === key ? failing : eq(column, value));
        return query;
      },
    });
    await assert.rejects(load({ from }), new RegExp(key));
  }
});

test("en plads i en nedlagt gruppe er ingen plads", async () => {
  const page = await load(createFakeSupabase(world({ league_divisions: [{ id: 1, squad: "junior", pool_index: 0, retired_at: "2026-12-01T10:00:00Z" }] })));
  assert.deepEqual(page.visible && page.todo?.map((row) => row.key), ["contracts", "wages"]);
});

const cash = (id: string, salary: number, over = {}) => cashRider(id, { salary, contract_end_season: 7, ...over });
/** Lønlinjen for et hold med 500 på kontoen, regnet ud af sæsonskiftets egen funktion. */
async function wages(own: object[], incoming: object[] = [], sales: object[] = [], { auctions = [], ...rules }: { auctions?: object[]; noEmergencyLoan?: boolean } = {}) {
  const team = { id: "t", division: 2, balance: 500, parked_at: "2026-12-01T10:00:00Z", debt_breach_streak: 0 };
  const loanConfigs = [{ loan_type: "emergency", origination_fee_pct: 0.1, debt_ceiling: 900_000 }];
  const parked = { ...switchState, team, loans: [], loanConfigs, boards: [], facilities: [], staff: [], stillRacingRiderIds: new Set(),
    activeContract: null, pendingContract: null, defaultContract: { contract: null }, standing: null, ...rules };
  const inDatabase = [youthRider("egen", { squad: "senior", salary: 400 }), ...incoming];
  const page = await load(createFakeSupabase(world({ riders: inDatabase, sale_escrows: sales, auctions })), {
    loadSwitchState: async () => ({ ...parked, riders: own }), settle: buildSeasonSwitchSettlement,
  });
  return page.visible && page.todo?.find((row) => row.key === "wages");
}
const loanLine = (missing: number, over = {}) => ({ key: "wages", missing, emergency_loan: true, with_bids: false, ...over });

test("bud, holdet fører med, skal betales af de samme penge som lønnen", async () => {
  const own = [cash("egen", 400)];
  const bid = (over = {}) => ({ id: "a", status: "active", current_bidder_id: "t", current_price: 250, ...over });
  const withBids = (auctions: object[], rules = {}) => wages(own, [], [], { auctions, ...rules });
  assert.equal(await withBids([]), undefined, "uden bud rækker de 500 til lønnen");
  assert.deepEqual(await withBids([bid()]), loanLine(150, { with_bids: true }), "nødlånet er regnet med buddet");
  assert.deepEqual(await withBids([bid(), bid({ id: "b", status: "extended", current_price: 50 })]), loanLine(200, { with_bids: true }));
  assert.deepEqual(await withBids([bid()], { noEmergencyLoan: true }), loanLine(150, { emergency_loan: false, with_bids: true }), "med auktioner hen over skiftet er der intet nødlån");
  assert.equal(await withBids([bid({ current_bidder_id: "andet" }), bid({ id: "b", status: "completed" })]), undefined, "andres bud og afsluttede auktioner tæller ikke");
});

test("skiftet begynder først, når alle handler er leveret: køberen betaler lønnen, og sælgeren har fået sine penge", async () => {
  const sold = cash("solgt", 300, { pending_team_id: "andet" });
  const bought = youthRider("købt", { squad: "senior", team_id: "sælger", pending_team_id: "t", salary: 200 });
  assert.equal(await wages([cash("egen", 400), sold]), undefined, "den solgte rytters løn er ikke sælgerens");
  assert.deepEqual(await wages([cash("egen", 400)], [bought]), loanLine(100));
  assert.equal(await wages([cash("egen", 400)], [{ ...bought, contract_end_season: 6 }]), undefined, "udløber hans kontrakt, får han ingen løn");

  const locked = { id: "e", payee_team_id: "t", payer_team_id: "andet", status: "held", amount: 60, rider_ids: ["solgt"], target_team_ids: ["andet"],
    delivered_rider_ids: [], created_at: "2026-12-22T10:00:00Z" };
  const missing = async (sales: object[]) => await wages([cash("egen", 600), sold], [], sales);
  assert.deepEqual(await missing([locked]), loanLine(40), "de låste penge er på saldoen, når lønnen trækkes");
  assert.equal(await missing([{ ...locked, amount: 100 }]), undefined);
  for (const other of [{ status: "released" }, { payee_team_id: "andet", payer_team_id: "t" }]) {
    assert.deepEqual(await missing([{ ...locked, ...other }]), loanLine(100), JSON.stringify(other));
  }
});

test("et hold, skiftet springer over, har ingen linjer", async () => {
  const todoFor = async (over: object) => {
    const page = await load(createFakeSupabase(world({ teams: [{ ...(world().teams[0] as object), ...over }] })));
    return page.visible && page.todo?.map((row) => row.key);
  };
  assert.deepEqual(await todoFor({}), ["contracts", "youth_riders", "wages"]);
  assert.deepEqual(await todoFor({ is_frozen: true }), []);
  assert.deepEqual(await todoFor({ is_test_account: true }), []);
});

/** Svaret, når noget ikke kan hentes, og hvor mange fejl der er meldt. */
async function broken(db: unknown, over = {}) {
  const errors: unknown[] = [];
  const page = await load(db, { reportError: (error: unknown) => errors.push(error), ...over });
  assert.ok(page.visible);
  return { page, errors, keys: page.todo?.map((row) => row.key) ?? null };
}

test("kan lønnen ikke regnes, vises kontrakter og juniorer stadig, og siden siger, at noget mangler", async () => {
  const cases = {
    "en del af økonomien": await broken(createFakeSupabase(world()), { loadSwitchState: async () => { throw new Error("nede"); } }),
    "holdets bud": await broken(createFakeSupabase(world(), { errors: { auctions: { select: "nede" } } })),
    "ukendt saldo": await broken(createFakeSupabase(world()), {
      loadSwitchState: async () => ({ ...switchState, team: { id: "t", balance: null } }),
      settle: ({ team }: { team: { balance: number | null } }) => ({ ...settlement, starting_balance: team.balance }) as never,
    }),
    "økonomien fra en anden sæson": await broken(createFakeSupabase(world()), { loadSwitchState: async () => ({ ...switchState, currentSeasonNumber: 7 }) }),
  };
  for (const [what, { page, errors, keys }] of Object.entries(cases)) {
    assert.deepEqual(keys, ["contracts", "youth_riders"], what);
    assert.equal(page.todo_complete, false, what);
    assert.equal(errors.length, 1, what);
  }
});

test("mangler noget, og er resten tomt, siger siden, at tallene mangler, og aldrig at holdet har styr på det hele", async () => {
  const { page, keys } = await broken(createFakeSupabase(world({ riders: juniors(6) })), { loadSwitchState: async () => { throw new Error("nede"); } });
  assert.deepEqual([keys, page.todo_complete], [null, false]);
});

test("kan holdets ryttere ikke hentes, står rækkefølgen der stadig, og fejlen meldes", async () => {
  const { page, errors, keys } = await broken(createFakeSupabase(world(), { errors: { riders: { select: "nede" } } }));
  assert.equal(keys, null);
  assert.equal(page.timeline.midnight_training, true);
  assert.match(String(errors[0]), /nede/);
});

test("er skiftet allerede sket, gættes der ikke på holdets linjer", async () => {
  const seasons = [{ id: "s6", number: 6, start_date: "2026-11-30", status: "completed" }, { id: "s7", number: 7, start_date: "2026-12-27", status: "active" }];
  const { errors, keys } = await broken(createFakeSupabase(world({ seasons })));
  assert.equal(keys, null);
  assert.ok(errors.length > 0);
});

test("en rytter, der stopper eller allerede forlader holdet, er ikke en kontrakt at nå", async () => {
  const leaving = await load(createFakeSupabase(world({ pending_rider_releases: [{ id: 1, rider_id: "a", status: "pending" }] })));
  assert.deepEqual(leaving.visible && leaving.todo?.[0], { key: "contracts", count: 1 });
});

test("fra kl. 17 er der intet at nå, og en spiller uden hold har ingen linjer", async () => {
  const running = await load(createFakeSupabase(world()), { now: at("2026-12-26T16:10:00Z") });
  assert.deepEqual(running.visible && [running.started, running.todo], [true, []]);
  const noTeam = await load(createFakeSupabase(world()), { teamId: null });
  assert.deepEqual(noTeam.visible && noTeam.todo, []);
});

test("forsidens linje læser kun datoen og sæsonerne, og en læsefejl er en fejl", async () => {
  const now = at("2026-12-23T12:00:00Z");
  assert.deepEqual(await loadSeasonChangeStatus(createFakeSupabase(world()) as never, { now }), {
    visible: true, started: false, change_at: PLANNED.toISOString(), from_season: 6, to_season: 7,
  });
  assert.deepEqual(await loadSeasonChangeStatus(createFakeSupabase(world({ app_config: [] })) as never, { now }), { visible: false });
  const done = world({ admin_log: [{ action_type: "manual_override", "meta->>source": "season_transition_phase", created_at: "2026-12-26T16:30:00Z", meta: { status: "completed" } }] });
  assert.deepEqual(await loadSeasonChangeStatus(createFakeSupabase(done) as never, { now: at("2026-12-26T16:40:00Z") }), { visible: false });
  const broken = createFakeSupabase(world(), { errors: { seasons: { select: "nede" } } });
  await assert.rejects(loadSeasonChangeStatus(broken as never, { now }), /nede/);
});
