// #9670 · Hele lønkørslen og sæsonstarten mod en rigtig Postgres (PGlite) med migrationernes
// saldofunktioner: et hold, der ikke kan betale lønnen, går under nul uden et lån, og en kørsel,
// der stopper undervejs og køres igen, ender præcis som en kørsel uden stop.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { openTestDb } from "./testdb/openTestDb.ts";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";

process.env.SUPABASE_URL ??= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_KEY ??= "test-service-key";
const { processSeasonStart, processTeamSeasonPayroll } = await import("./economyEngine.js");
const { expireAndRenewContracts } = await import("./sponsorContractsService.js");
const { releaseExpiredContractRiders } = await import("./contractExpiryRelease.js");
const { releaseExpiredAfterAuctions } = await import("./auctionSeasonChange8875.ts");
const { loadSeasonSwitchState, buildSeasonSwitchSettlement } = await import("./seasonSwitchState.ts");

const PREVIOUS = "00000000-0000-4000-8000-0000000000a5";
const SEASON = "00000000-0000-4000-8000-0000000000a6";
const TEAM = "00000000-0000-4000-8000-0000000000b1";
const SALARY = 200_000;
const sql = (name) => readFile(new URL(`../../database/${name}`, import.meta.url), "utf8");

/**
 * atCeiling: holdets gæld står allerede på divisionens loft (900.000).
 * balance: saldoen før lønkørslen (standard 50.000, under lønnen).
 * staff: løn til staben, der trækkes sidst i kørslen.
 */
async function fixture(t, { atCeiling = false, balance = 50_000, staff = 0 } = {}) {
  const { db } = await openTestDb(t);
  await db.exec(`
    CREATE ROLE service_role;
    CREATE ROLE authenticated;
    CREATE TABLE seasons (id uuid PRIMARY KEY, number integer);
    CREATE TABLE teams (
      id uuid PRIMARY KEY, user_id uuid, name text, division integer, balance bigint DEFAULT 0,
      transfer_frozen boolean DEFAULT false, debt_breach_streak integer DEFAULT 0
    );
    CREATE TABLE riders (id uuid PRIMARY KEY, team_id uuid, salary bigint, is_academy boolean DEFAULT false);
    CREATE TABLE loans (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid REFERENCES teams, loan_type text,
      principal bigint, origination_fee bigint, interest_rate numeric, seasons_total integer,
      seasons_remaining integer, amount_remaining bigint, status text, accrued_interest bigint DEFAULT 0,
      last_interest_season_id uuid, updated_at timestamptz, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE loan_config (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, division integer, loan_type text,
      origination_fee_pct numeric, interest_rate_pct numeric, debt_ceiling bigint
    );
    CREATE TABLE finance_transactions (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      team_id uuid, type text, amount bigint, description text, season_id uuid, race_id uuid,
      related_loan_id uuid, actor_type text, actor_id uuid, source_path text, reason_code text,
      before_balance bigint, after_balance bigint, related_entity_type text, related_entity_id uuid,
      metadata jsonb, idempotency_key text UNIQUE
    );
    CREATE TABLE notifications (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      user_id uuid, type text, title text, message text, related_id uuid, metadata jsonb,
      created_at timestamptz DEFAULT now(), read boolean DEFAULT false
    );
    INSERT INTO seasons VALUES ('${PREVIOUS}', 5), ('${SEASON}', 6);
    INSERT INTO teams (id, name, division, balance) VALUES ('${TEAM}', 'Fixture', 2, ${balance});
    INSERT INTO riders (id, team_id, salary) VALUES (gen_random_uuid(), '${TEAM}', ${SALARY});
    INSERT INTO loan_config (division, loan_type, origination_fee_pct, interest_rate_pct, debt_ceiling) VALUES
      (2, 'emergency', 0.08, 0.2, 900000);
  `);
  await db.exec(await sql("2026-07-10-emergency-loan-idempotency.sql"));
  await db.exec(await sql("2026-05-26-backend-message-codes.sql"));
  if (atCeiling) {
    // Rentefrit for denne sæson (renten er allerede kørt), så kun loftet virker.
    await db.query(`INSERT INTO loans (team_id, loan_type, principal, origination_fee, interest_rate,
      seasons_total, seasons_remaining, amount_remaining, status, last_interest_season_id)
      VALUES ($1, 'short', 900000, 0, 0, 3, 2, 900000, 'active', $2)`, [TEAM, SEASON]);
  }

  if (staff) {
    await db.exec(`CREATE TABLE team_facilities (team_id uuid, track text, tier integer);
      CREATE TABLE team_staff (team_id uuid, status text, salary integer);
      INSERT INTO team_staff VALUES ('${TEAM}', 'active', ${staff});`);
  }
  const rpcQueries = {
    release_expired_rider_8875: (p) => ["SELECT release_expired_rider_8875($1, $2, $3) AS result",
      [p.p_rider_id, p.p_team_id, p.p_season_number]],
    increment_balance_with_audit: ({ p_team_id, p_delta, p_finance_payload }) => [
      "SELECT increment_balance_with_audit($1, $2, $3) AS result",
      [p_team_id, p_delta, p_finance_payload],
    ],
    repay_loan_atomic: (p) => [
      "SELECT repay_loan_atomic($1, $2, $3, $4) AS result",
      [p.p_loan_id, p.p_team_id, p.p_amount, p.p_finance_payload],
    ],
  };
  const errors = [];
  const client = () => createPgFixtureClient(db, { rpcQueries, errors });
  /** Går ned lige før den angivne postering bogføres. */
  const crashBefore = (type) => {
    const c = client();
    const realRpc = c.rpc.bind(c);
    c.rpc = async (name, payload) => {
      if (name === "increment_balance_with_audit" && payload?.p_finance_payload?.type === type) {
        throw new Error(`simuleret nedbrud før ${type}`);
      }
      return realRpc(name, payload);
    };
    return c;
  };
  const loadTeam = async () => {
    const { rows: [team] } = await db.query("SELECT * FROM teams WHERE id = $1", [TEAM]);
    const { rows: riders } = await db.query("SELECT id, salary FROM riders WHERE team_id = $1", [TEAM]);
    return { ...team, riders: riders.map((r) => ({ id: r.id, salary: Number(r.salary) })) };
  };
  const run = async (c = client()) => processTeamSeasonPayroll(await loadTeam(), SEASON, {
    supabase: c,
    readWageDeductionMode: async () => "season_upfront",
    academyDriftEnabled: false,
    noUpkeep: true,
    facilitiesEnabled: staff > 0,
  });
  const ledger = async () => (await db.query("SELECT type, amount, after_balance FROM finance_transactions ORDER BY id")).rows
    .map((row) => ({ type: row.type, amount: Number(row.amount), after: Number(row.after_balance) }));
  const outcome = async () => {
    const { rows: [team] } = await db.query("SELECT balance, transfer_frozen FROM teams WHERE id = $1", [TEAM]);
    const { rows: [loans] } = await db.query("SELECT count(*)::int AS n FROM loans WHERE loan_type = 'emergency'");
    return { balance: Number(team.balance), frozen: team.transfer_frozen, emergencyLoans: loans.n, ledger: await ledger() };
  };
  return { db, client, run, crashBefore, outcome, errors };
}

// 50.000 - 200.000 = -150.000, 10 % rente af det, der mangler, og til sidst stabens løn.
const STAFF = 30_000;
const SHORT = {
  balance: -195_000, frozen: false, emergencyLoans: 0,
  ledger: [
    { type: "salary", amount: -SALARY, after: -150_000 },
    { type: "interest", amount: -15_000, after: -165_000 },
    { type: "staff_salary", amount: -STAFF, after: -195_000 },
  ],
};

test("#9670 udækket løn: saldoen går under nul med 10 % rente, uden lån og uden spærring", async (t) => {
  const { run, outcome } = await fixture(t, { staff: STAFF });
  await run();
  assert.deepEqual(await outcome(), SHORT);
  await run();
  assert.deepEqual(await outcome(), SHORT, "en genkørsel bogfører intet");
});

for (const type of ["salary", "interest", "staff_salary"]) {
  test(`#9670 stop før ${type}: den genoptagne kørsel ender som en kørsel uden stop`, async (t) => {
    const { run, crashBefore, outcome } = await fixture(t, { staff: STAFF });
    await assert.rejects(run(crashBefore(type)), /simuleret nedbrud/);
    await run();
    assert.deepEqual(await outcome(), SHORT);
  });
}

test("#9670 bringer stabens løn først saldoen under nul, giver en genkørsel ingen rente", async (t) => {
  const { run, outcome } = await fixture(t, { staff: STAFF, balance: SALARY + 10_000 });
  const expected = { balance: -20_000, frozen: false, emergencyLoans: 0, ledger: [
    { type: "salary", amount: -SALARY, after: 10_000 }, { type: "staff_salary", amount: -STAFF, after: -20_000 },
  ] };
  await run();
  assert.deepEqual(await outcome(), expected);
  await run();
  assert.deepEqual(await outcome(), expected);
});

test("#9670 gæld præcis på loftet og udækket løn: holdet bliver ikke spærret, heller ikke efter en genkørsel", async (t) => {
  const { run, outcome } = await fixture(t, { atCeiling: true });
  await run();
  await run();
  const { balance, frozen, emergencyLoans } = await outcome();
  assert.deepEqual({ balance, frozen, emergencyLoans }, { balance: -165_000, frozen: false, emergencyLoans: 0 });
});

// Visningens trin og motorens posttyper er de samme penge under to navne.
const BOOKED_AS = { signing_bonus: "sponsor_signing_bonus", negative_balance_interest: "interest" };

/** Resten af skemaet til en hel sæsonstart. `leaving` er en rytter, hvis kontrakt udløber ved skiftet. */
async function addSeasonStartWorld(db, leaving) {
  await db.exec(`
    ALTER TABLE seasons ADD status text, ADD race_days_total integer DEFAULT 60, ADD start_date date;
    UPDATE seasons SET status = CASE WHEN number = 5 THEN 'active' ELSE 'upcoming' END;
    ALTER TABLE teams ADD is_ai boolean DEFAULT false, ADD is_bank boolean DEFAULT false,
      ADD is_frozen boolean DEFAULT false, ADD is_test_account boolean DEFAULT false,
      ADD parked_at timestamptz, ADD next_season_signup_at timestamptz, ADD sponsor_income integer, ADD league_division_id integer DEFAULT 20,
      ADD debt_breach_season_id uuid;
    ALTER TABLE riders ADD firstname text, ADD lastname text, ADD birthdate date DEFAULT '2006-01-01',
      ADD is_retired boolean DEFAULT false, ADD is_u25 boolean DEFAULT true, ADD squad text DEFAULT 'senior',
      ADD pending_team_id uuid, ADD contract_end_season integer DEFAULT 7, ADD acquired_at timestamptz,
      ADD contract_length integer, ADD market_value integer, ADD current_production_value integer,
      ADD prize_earnings_bonus integer, ADD primary_type text, ADD secondary_type text, ADD potentiale integer,
      ADD retirement_notice_season integer, ADD retirement_notice_after_season integer, ADD retirement_notice_given_at timestamptz,
      ADD uci_points integer, ADD nationality_code text, ADD popularity integer, ADD reputation integer,
      ADD stat_fl integer, ADD stat_bj integer, ADD stat_kb integer, ADD stat_bk integer, ADD stat_tt integer,
      ADD stat_bro integer, ADD stat_sp integer, ADD stat_acc integer, ADD stat_udh integer, ADD stat_mod integer,
      ADD stat_res integer, ADD stat_ftr integer;
    INSERT INTO riders (id, team_id, salary, contract_end_season) VALUES ('${leaving}', '${TEAM}', 45000, 5);
    CREATE TABLE rider_derived_abilities (
      rider_id uuid PRIMARY KEY, climbing integer, time_trial integer, flat integer,
      tempo integer, sprint integer, acceleration integer, punch integer, endurance integer,
      recovery integer, durability integer, descending integer, cobblestone integer,
      positioning integer, aggression integer
    );
    INSERT INTO rider_derived_abilities (rider_id, climbing) SELECT id, 50 FROM riders;
    CREATE TABLE pending_rider_releases (id uuid, rider_id uuid, status text);
    CREATE TABLE academy_graduation (team_id uuid, rider_id uuid, status text, resolved_at timestamptz);
    CREATE TABLE transfer_listings (rider_id uuid, status text);
    CREATE TABLE transfer_windows (created_at timestamptz, board_test_mode boolean);
    CREATE TABLE league_divisions (id integer, tier integer, squad text);
    INSERT INTO league_divisions VALUES (20, 2, 'senior');
    CREATE TABLE races (id uuid, status text, season_id uuid, race_type text, stages_completed integer,
      league_division_id integer, stages integer, squad text);
    CREATE TABLE race_entries (race_id uuid, rider_id uuid);
    CREATE TABLE season_standings (id integer PRIMARY KEY, season_id uuid, team_id uuid,
      division integer, league_division_id integer, rank_in_division integer, total_points integer);
    INSERT INTO season_standings VALUES (1, '${PREVIOUS}', '${TEAM}', 2, 20, 3, 100);
    CREATE TABLE team_facilities (team_id uuid, track text, tier integer);
    CREATE TABLE team_staff (team_id uuid, status text, salary integer);
    CREATE TABLE board_consequences (id integer, team_id uuid, layer integer, status text, severity integer);
    -- PostgREST leverer et JSON-tal både direkte og indlejret. PGlite læser ellers NUMERIC som tekst direkte.
    CREATE TABLE board_profiles (team_id uuid, plan_type text, negotiation_status text, budget_modifier double precision,
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY);
    INSERT INTO board_profiles SELECT '${TEAM}', unnest(ARRAY['1yr','3yr','5yr']), 'completed', 1;
    CREATE TABLE app_config (key text PRIMARY KEY, value jsonb);
    INSERT INTO app_config VALUES ('economy_no_upkeep_v1', '"off"'), ('upkeep_per_race_day', '"off"'),
      ('academy_drift_enabled', '"off"'), ('facilities_enabled', '"off"');
    CREATE TABLE sponsor_contracts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid,
      status text, sponsor_name text, start_season integer, expires_after_season integer, signed_division integer,
      guaranteed_base integer, guaranteed_fraction numeric DEFAULT 0.5, race_day_share numeric DEFAULT 0.5,
      per_race_day_rate integer, bonus_clauses jsonb, results_bonus_paid integer DEFAULT 0);
    INSERT INTO sponsor_contracts (team_id, status, sponsor_name, start_season, expires_after_season,
      signed_division, guaranteed_base, bonus_clauses) VALUES
      ('${TEAM}', 'active', 'A', 5, 5, 2, 80000, '[]'),
      ('${TEAM}', 'pending', 'B', 6, 6, 2, 100000, '[{"type":"signing","amount":10000}]');
  `);
}

// #8966 · Samme database og rigtige saldo- og lånefunktioner som ovenfor, nu
// fra prognosen før skiftet til den sidst bogførte driftsudgift efter genstart.
test("#8966 sæsonstart efter nedbrud stemmer med visningens posteringer og saldo", async (t) => {
  const { db, client, crashBefore, errors } = await fixture(t);
  const now = new Date("2026-12-20T12:00:00Z");
  const leaving = "00000000-0000-4000-8000-0000000000c1";
  await addSeasonStartWorld(db, leaving);
  const preview = buildSeasonSwitchSettlement(await loadSeasonSwitchState({ supabase: client(), teamId: TEAM }));
  assert.equal(preview.complete, true);
  const expected = preview.steps.filter((step) => step.amount && step.cash !== false)
    .map(({ key, amount, balance_after }) => ({ type: BOOKED_AS[key] ?? key, amount, after_balance: balance_after }));
  assert.deepEqual(expected.map((row) => row.type), ["sponsor_signing_bonus", "sponsor", "salary", "interest", "upkeep"]);
  // Kun den tilbageværende rytters løn. Startsaldo, bonus og sponsor dækker resten på nær 40.000.
  assert.deepEqual(expected.slice(0, 4).map((row) => row.amount), [10_000, 100_000, -SALARY, -4_000]);
  const ledger = async () => (await db.query("SELECT type, amount, after_balance FROM finance_transactions ORDER BY id")).rows;
  const start = async (supabase) => {
    await expireAndRenewContracts({ supabase, newSeasonNumber: 6, teamIds: [TEAM] });
    const release = await releaseExpiredContractRiders({ supabase, seasonNumber: 5, now });
    assert.equal(release.failed, 0);
    await processSeasonStart(SEASON, { supabase, now, developRidersForSeason: async () => null });
  };
  await assert.rejects(start(crashBefore("salary")), /simuleret nedbrud før salary/);
  assert.deepEqual(await ledger(), expected.slice(0, 2));
  assert.deepEqual((await db.query("SELECT team_id, salary FROM riders WHERE id = $1", [leaving])).rows,
    [{ team_id: null, salary: null }]);
  assert.deepEqual((await db.query("SELECT sponsor_name, status FROM sponsor_contracts ORDER BY sponsor_name")).rows,
    [{ sponsor_name: "A", status: "expired" }, { sponsor_name: "B", status: "active" }]);
  assert.deepEqual(errors, []);
  await start(client());
  assert.deepEqual(await ledger(), expected);
  assert.equal((await db.query("SELECT balance FROM teams WHERE id = $1", [TEAM])).rows[0].balance, preview.ending_balance);
  assert.deepEqual((await db.query("SELECT principal FROM loans")).rows, [], "intet nødlån");
  // Ved genoptagelse afviser den unikke nøgle et nyt forsøg på samme sponsorbetaling.
  assert.deepEqual(errors.filter(({ table, message }) =>
    table !== "increment_balance_with_audit" || !message.includes("duplicate key")), []);
});

// #8875 · Auktioner hen over skiftet (ejer 22/12): prøve 6, 7 og 8 på hele sæsonstarten.
const ON_AUCTION = "00000000-0000-4000-8000-0000000000c1";
async function auctionWorld(t, { on = true, ...options } = {}) {
  const world = await fixture(t, options);
  const { db, client } = world;
  await addSeasonStartWorld(db, ON_AUCTION);
  await db.exec(`
    CREATE TABLE auctions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rider_id uuid, seller_team_id uuid, status text, created_at timestamptz, calculated_end timestamptz);
    CREATE TABLE season_auction_pauses_8875 (from_season_id uuid PRIMARY KEY, started_at timestamptz);
    INSERT INTO season_auction_pauses_8875 SELECT id, '2099-12-26T16:00:00Z' FROM seasons WHERE number = 5;
    INSERT INTO auctions (rider_id, seller_team_id, status, created_at, calculated_end)
      VALUES ('${ON_AUCTION}', '${TEAM}', 'active', '2099-12-25T12:00:00Z', '2099-12-27T12:00:00Z');
    ALTER TABLE riders ADD COLUMN IF NOT EXISTS pending_academy_signing boolean DEFAULT false;
    ${on ? "INSERT INTO app_config VALUES ('auctions_cross_season_8875', '\"on\"');" : ""}`);
  await db.exec("CREATE ROLE anon");
  await db.exec(await sql("2026-07-11-repay-loan-interest-split-2326.sql"));
  const release = (await sql("2026-12-23-8875-auctions-across-season-change.sql"))
    .match(/CREATE OR REPLACE FUNCTION public\.release_expired_rider_8875\([\s\S]*?\n\$\$;/);
  assert.ok(release, "frigivelsen findes i migrationen");
  await db.exec(release[0]);
  const start = async (supabase = client()) => {
    await expireAndRenewContracts({ supabase, newSeasonNumber: 6, teamIds: [TEAM] });
    assert.equal((await releaseExpiredContractRiders({ supabase, seasonNumber: 5 })).failed, 0);
    return processSeasonStart(SEASON, { supabase, developRidersForSeason: async () => null });
  };
  const ledger = async () => (await db.query("SELECT type, amount, after_balance FROM finance_transactions ORDER BY id")).rows;
  const one = async (query, params = []) => (await db.query(query, params)).rows[0];
  return { ...world, start, ledger, one };
}

test("#8875 (6, 7): rytteren på auktion får ingen ny løn, holdet går i minus uden nødlån, og visningen siger det samme", async (t) => {
  const { db, client, start, ledger, one, crashBefore } = await auctionWorld(t);
  const view = buildSeasonSwitchSettlement(await loadSeasonSwitchState({ supabase: client(), teamId: TEAM }));
  const expected = view.steps.filter((step) => step.amount && step.cash !== false)
    .map(({ key, amount, balance_after }) => ({ type: BOOKED_AS[key] ?? key, amount, after_balance: balance_after }));
  await assert.rejects(start(crashBefore("salary")), /simuleret nedbrud før salary/);
  await start();
  const booked = await ledger();
  // 50.000 + 110.000 - 200.000 = -40.000, og 10 % rente af det.
  assert.deepEqual(booked.filter((row) => ["salary", "interest"].includes(row.type)),
    [{ type: "salary", amount: -SALARY, after_balance: -40_000 }, { type: "interest", amount: -4_000, after_balance: -44_000 }]);
  assert.deepEqual(booked.map((row) => [row.amount, row.after_balance]), expected.map((row) => [row.amount, row.after_balance]), "visningen = motoren");
  assert.equal((await one("SELECT count(*)::int AS n FROM loans")).n, 0, "intet nødlån");
  // Ejer 23/12: ingen spærring for udækket løn.
  assert.deepEqual(await one("SELECT transfer_frozen FROM teams WHERE id = $1", [TEAM]), { transfer_frozen: false });
  assert.equal((await one("SELECT team_id FROM riders WHERE id = $1", [ON_AUCTION])).team_id, TEAM, "han bliver, til auktionen lukker");

  await start();
  assert.deepEqual(await ledger(), booked, "en genkørsel bogfører intet");

  await db.exec("UPDATE seasons SET status = CASE WHEN number = 6 THEN 'active' ELSE 'completed' END; UPDATE auctions SET status = 'completed'");
  const { released, failed } = await releaseExpiredAfterAuctions(client(), { closed: true });
  assert.deepEqual({ released, failed }, { released: 1, failed: 0 });
  assert.deepEqual(await one("SELECT team_id, salary FROM riders WHERE id = $1", [ON_AUCTION]), { team_id: null, salary: null }, "usolgt: fri efter lukning");
  assert.deepEqual(await ledger(), booked, "uden løn for den nye sæson");
});

test("#8875 (19): slukket kontakt giver frigivelse ved skiftet som i dag, og heller ikke dér et nødlån (#9670)", async (t) => {
  const { start, ledger, one } = await auctionWorld(t, { on: false });
  await start();
  const booked = await ledger();
  assert.equal(booked.some((row) => row.type === "emergency_loan"), false);
  assert.deepEqual(booked.find((row) => row.type === "interest"), { type: "interest", amount: -4_000, after_balance: -44_000 });
  assert.equal((await one("SELECT team_id FROM riders WHERE id = $1", [ON_AUCTION])).team_id, null);
});

for (const on of [true, false]) {
  test(`#8875 (8): tvangssalget ${on ? "springer den dyreste over, når han er på auktion" : "tager den dyreste som i dag, når kontakten er slukket"}`, async (t) => {
    const { db, start } = await auctionWorld(t, { on, atCeiling: true, balance: 1_000_000 });
    const next = "00000000-0000-4000-8000-0000000000c2";
    await db.exec(`UPDATE teams SET debt_breach_streak = 1; UPDATE loans SET amount_remaining = 1000000;
      UPDATE riders SET market_value = 100, firstname = 'A', lastname = 'B';
      UPDATE riders SET market_value = 500000, contract_end_season = 7 WHERE id = '${ON_AUCTION}';
      INSERT INTO riders (id, team_id, salary, market_value, firstname, lastname) VALUES ('${next}', '${TEAM}', 1000, 300000, 'C', 'D');
      INSERT INTO rider_derived_abilities (rider_id, climbing) VALUES ('${next}', 50);`);
    await start();
    const { rows } = await db.query("SELECT id FROM riders WHERE team_id IS NULL");
    assert.deepEqual(rows.map((row) => row.id), [on ? next : ON_AUCTION]);
    const { rows: sales } = await db.query("SELECT amount FROM finance_transactions WHERE type = 'forced_debt_sale'");
    assert.deepEqual(sales.map((row) => Number(row.amount)), [on ? 300_000 : 500_000]);
  });
}

test("#8875: kan auktionerne ikke læses, stopper sæsonstarten, før lønnen er trukket", async (t) => {
  const { db, start, ledger } = await auctionWorld(t);
  await db.exec("ALTER TABLE auctions RENAME TO auctions_gone");
  await assert.rejects(start());
  assert.equal((await ledger()).some((row) => row.type === "salary"), false);
});
