// #8875: beskeden til et hold, der kommer til at mangle penge til lønnen ved sæsonskiftet.
import assert from "node:assert/strict";
import test from "node:test";
import { DEBT_CEILING_BY_DIVISION } from "./economyConstants.js";
import { translate } from "./i18nServer.js";
import { buildSeasonSwitchSettlement, loadSeasonSwitchState } from "./seasonSwitchState.ts";
import { buildWageWarning, findShortTeams, runSeasonWageWarning, wageShortage, warningRunAt } from "./seasonWageWarning8875.ts";
import { createSeasonStartMemoryDb } from "./testdb/createSeasonStartMemoryDb.ts";
import { buildSeasonStartTables, FLAG_SETS } from "./testdb/seasonStartCashFixture.ts";

const PLANNED = new Date("2026-12-26T16:00:00Z"); // 17:00 dansk tid
const at = (iso) => new Date(iso);

/** Fixturens hold (#8966) og denne opgaves egne tabeller. `receipts` er databasens kvitteringer. */
function world({ on = true, change = () => {} } = {}) {
  const db = buildSeasonStartTables(FLAG_SETS.live);
  db.auctions ??= []; db.race_stage_schedule = [{ scheduled_at: "2026-12-26T14:00:00Z", races: { season_id: "season-6" } }];
  db.app_config = db.app_config.filter((row) => !["auctions_cross_season_8875", "season_transition_planned_at"].includes(row.key));
  db.app_config.push({ key: "season_transition_planned_at", value: PLANNED.toISOString() });
  if (on) db.app_config.push({ key: "auctions_cross_season_8875", value: "on" });
  change(db);
  const client = createSeasonStartMemoryDb(db);
  const receipts = new Set(); const sent = [];
  const supabase = { from: (table) => client.from(table), async rpc(name, p) {
    assert.equal(name, "deliver_season_wage_warning_8875");
    if (receipts.has(p.p_team_id)) return { data: "duplicate", error: null };
    receipts.add(p.p_team_id); sent.push(p);
    return { data: "delivered", error: null };
  } };
  return { db, supabase, sent };
}
const team = (db, key) => db.teams.find((row) => row.id === `team-${key}`);

test("to kørsler om dagen, to dage før og på dagen; aldrig den 25., om natten eller efter skiftet", () => {
  const due = (iso) => warningRunAt({ plannedAt: PLANNED, now: at(iso) });
  assert.deepEqual([due("2026-12-24T09:00:00Z"), due("2026-12-24T13:00:00Z"), due("2026-12-26T09:00:00Z"), due("2026-12-26T15:59:00Z")],
    ["2026-12-24:am", "2026-12-24:pm", "2026-12-26:am", "2026-12-26:pm"]);
  for (const iso of ["2026-12-23T12:00:00Z", "2026-12-24T08:59:00Z", "2026-12-24T19:00:00Z", "2026-12-25T12:00:00Z", "2026-12-26T16:00:00Z"]) assert.equal(due(iso), null, iso);
});

test("manglen er saldo + indtægt - løn - egne førende bud, og visningen har intet nødlån, når kontakten er tændt", async () => {
  const short = world({ change: (db) => { team(db, "plain").balance = -500_000; } });
  const state = await loadSeasonSwitchState({ supabase: short.supabase, teamId: "team-plain" });
  const settlement = buildSeasonSwitchSettlement(state);
  assert.equal(settlement.steps.some((step) => step.key === "emergency_loan"), false);
  const plain = wageShortage(settlement, 0);
  assert.equal(plain.wages, 105_000);
  assert.equal(plain.missing, -(plain.balance + plain.income - plain.wages));
  assert.ok(plain.missing > 0);
  assert.equal(wageShortage(settlement, 7_000).missing, plain.missing + 7_000);

  const off = world({ on: false, change: (db) => { team(db, "plain").balance = -500_000; } });
  const before = buildSeasonSwitchSettlement(await loadSeasonSwitchState({ supabase: off.supabase, teamId: "team-plain" }));
  assert.ok(before.steps.some((step) => step.key === "emergency_loan"), "slukket: nødlånet vises som i dag");
});

test("et hold, der kan betale, får ingen besked; bud alene kan give en mangel", async () => {
  const rich = world({ change: (db) => { team(db, "plain").balance = 1_000_000; } });
  const settlement = buildSeasonSwitchSettlement(await loadSeasonSwitchState({ supabase: rich.supabase, teamId: "team-plain" }));
  assert.equal(wageShortage(settlement, 0), null);
  const left = settlement.steps.find((step) => step.key === "salary").balance_after;
  assert.equal(wageShortage(settlement, left), null, "præcis dækning er nok");
  assert.equal(wageShortage(settlement, left + 1).missing, 1);
});

test("kendes tallene ikke, kastes der; et gæt når aldrig en spiller", () => {
  assert.throws(() => wageShortage({ starting_balance: 5, ending_balance: null, complete: false, steps: [] }, 0), /not known/);
});

test("teksten nævner kun bud og rente, når de gælder, og er skrevet på alle fem sprog", () => {
  const text = (shortage, language, overDebtLimit = false) => {
    const { metadata } = buildWageWarning(shortage, PLANNED, overDebtLimit);
    return translate(metadata.messageCode, metadata.messageParams, { language });
  };
  const wages = { balance: 100, income: 50, wages: 400, bids: 0, missing: 250 };
  const both = { ...wages, bids: 60, missing: 310 };
  const bidsOnly = { balance: 500, income: 50, wages: 400, bids: 200, missing: 50 };
  for (const language of ["en", "da", "es", "fr", "nl"]) {
    for (const shortage of [wages, both, bidsOnly]) {
      const shown = text(shortage, language);
      assert.doesNotMatch(shown, /[{}]|notif\./, language);
      assert.match(shown, /17:00/);
      assert.ok(shown.includes(String(shortage.missing)), language);
      const indebted = text(shortage, language, true);
      assert.doesNotMatch(indebted, /[{}]|notif\./, language);
      assert.notEqual(indebted, shown, language);
      assert.ok(indebted.includes(String(shortage.missing)), language);
    }
  }
  for (const shortage of [wages, both, bidsOnly]) {
    assert.doesNotMatch(text(shortage, "en"), /limit/);
    assert.match(text(shortage, "en", true), /Your debt is over the limit too\. You cannot buy riders until it is under the limit at a season change and your balance is above zero/);
    assert.doesNotMatch(text(shortage, "en", true), /until it is above zero again/, "only what is true for this team");
  }
  assert.doesNotMatch(text(wages, "en"), /auctions/);
  assert.match(text(both, "en"), /You also lead auctions for 60 CZ\$/);
  assert.match(text(both, "en"), /interest/);
  assert.doesNotMatch(text(bidsOnly, "en"), /interest/);
});

test("hele kørslen: kun hold, der mangler penge; en ny kørsel sender ikke igen, men når det hold, der er kommet til", async () => {
  const w = world({ change: (db) => {
    for (const row of db.teams) row.balance = 5_000_000;
    team(db, "plain").balance = -500_000;
    db.auctions.push({ id: "a1", status: "active", current_bidder_id: "team-locked", current_price: 9_000_000, rider_id: "x" },
      { id: "a2", status: "completed", current_bidder_id: "team-loans", current_price: 9_000_000, rider_id: "y" });
  } });
  const run = (iso) => runSeasonWageWarning({ supabase: w.supabase, now: at(iso) });
  const first = await run("2026-12-24T09:00:00Z");
  assert.deepEqual([first.ran, first.short, first.delivered, first.errors], [true, 2, 2, []]);
  assert.deepEqual(w.sent.map((p) => p.p_team_id).sort(), ["team-locked", "team-plain"]);
  assert.equal(w.sent.find((p) => p.p_team_id === "team-locked").p_metadata.messageCode, "notif.seasonWageWarning.messageBidsOnly");
  assert.equal((await run("2026-12-24T10:00:00Z")).reason, "already_run");
  team(w.db, "loans").balance = -900_000;
  const later = await run("2026-12-24T13:00:00Z");
  assert.deepEqual([later.short, later.delivered], [3, 1]);
  assert.equal((await run("2026-12-25T12:00:00Z")).reason, "not_due");
});

test("kun et hold med lån over loftet får sætningen om loftet; præcis på loftet er ikke over", async () => {
  const codeFor = async (debt, loans = [debt]) => {
    const w = world({ change: (db) => {
      for (const row of db.teams) row.balance = 5_000_000;
      team(db, "plain").balance = -500_000; team(db, "plain").division = 3;
      db.loans = db.loans.filter((row) => row.team_id !== "team-plain")
        .concat(loans.map((amount, n) => ({ id: `debt-${n}`, team_id: "team-plain", status: "active", amount_remaining: amount, interest_rate: 0 })),
          { id: "paid", team_id: "team-plain", status: "paid", amount_remaining: 900_000, interest_rate: 0 });
    } });
    const { short, errors } = await findShortTeams(w.supabase);
    assert.deepEqual([short.map((row) => row.teamId), errors], [["team-plain"], []]);
    return buildWageWarning(short[0].shortage, PLANNED, short[0].overDebtLimit).metadata.messageCode;
  };
  const LIMIT = DEBT_CEILING_BY_DIVISION[3];
  assert.equal(await codeFor(LIMIT), "notif.seasonWageWarning.message");
  assert.equal(await codeFor(LIMIT + 1), "notif.seasonWageWarning.messageDebtLimit");
  assert.equal(await codeFor(0, [LIMIT, 1]), "notif.seasonWageWarning.messageDebtLimit", "alle lån tæller sammen");
});

test("fejler ét holds tal, får de andre beskeden, og kørslen prøves igen", async () => {
  const w = world({ change: (db) => {
    for (const row of db.teams) row.balance = 5_000_000;
    team(db, "plain").balance = -500_000; team(db, "locked").balance = null;
  } });
  const run = (iso) => runSeasonWageWarning({ supabase: w.supabase, now: at(iso) });
  const broken = await run("2026-12-26T09:00:00Z");
  assert.deepEqual([broken.delivered, broken.errors.length], [1, 1]);
  team(w.db, "locked").balance = 5_000_000;
  const again = await run("2026-12-26T10:00:00Z");
  assert.deepEqual([again.ran, again.delivered, again.errors.length], [true, 0, 0]);
});

test("slukket kontakt: intet regnes ud og intet sendes", async () => {
  const w = world({ on: false, change: (db) => { team(db, "plain").balance = -500_000; } });
  assert.deepEqual(await runSeasonWageWarning({ supabase: w.supabase, now: at("2026-12-24T09:00:00Z") }), { ran: false, reason: "switched_off" });
  assert.equal(w.sent.length, 0);
});
