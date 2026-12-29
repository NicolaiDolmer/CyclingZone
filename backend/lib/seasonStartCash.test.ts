import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createSeasonStartMemoryDb, type Tables } from "./testdb/createSeasonStartMemoryDb.ts";
import {
  buildSeasonStartTables, FLAG_SETS, runEngineSeasonStart, TEAM_SPECS, type TeamLedger,
} from "./testdb/seasonStartCashFixture.ts";
import { buildSeasonSwitchSettlement, loadSeasonSwitchState } from "./seasonSwitchState.ts";

// Motorens bogføring fra FØR regnestykket blev flyttet til seasonStartCash (#8966).
// Filen er skrevet af den gamle motor og må kun ændres ved en bevidst regelændring.
const golden: Record<string, TeamLedger> = JSON.parse(
  readFileSync(new URL("./testdb/seasonStartCashGolden.json", import.meta.url), "utf8"),
);

for (const [name, flags] of Object.entries(FLAG_SETS)) {
  test(`motorens sæsonstart er uændret: ${name}`, async () => {
    assert.deepEqual((await runEngineSeasonStart(flags)).ledger, golden[name]);
  });
}

test("motorens sæsonstart er uændret: uden kontrakter", async () => {
  assert.deepEqual((await runEngineSeasonStart(FLAG_SETS.live, { contracts: false })).ledger, golden.withoutContracts);
});

async function settlementFor(teamKey: string, flags = FLAG_SETS.live, change: (db: Tables) => void = () => {}) {
  const db = buildSeasonStartTables(flags);
  change(db);
  const state = await loadSeasonSwitchState({ supabase: createSeasonStartMemoryDb(db), teamId: `team-${teamKey}` });
  return buildSeasonSwitchSettlement(state!);
}

// Visningens trin og motorens posttyper er de samme penge under to navne.
const ENGINE_TYPE: Record<string, string> = { signing_bonus: "sponsor_signing_bonus", negative_balance_interest: "interest" };

for (const [name, flags] of Object.entries(FLAG_SETS)) {
  test(`visningen giver præcis motorens bogføring og balance for hvert hold: ${name}`, async () => {
    const { ledger } = await runEngineSeasonStart(flags);
    for (const key of Object.keys(TEAM_SPECS)) {
      const settlement = await settlementFor(key, flags);
      const shown = settlement.steps
        .filter((step) => step.amount && step.cash !== false)
        .map((step) => [ENGINE_TYPE[step.key] ?? step.key, step.amount]);
      assert.deepEqual({ balance: settlement.ending_balance, rows: shown }, ledger[key], key);
      assert.equal(settlement.complete, true, key);
    }
  });
}

test("lånerenten vises, men rører ikke balancen (#4023)", async () => {
  const { steps } = await settlementFor("loans");
  const index = steps.findIndex((step) => step.key === "loan_interest");
  assert.equal(steps[index].amount, -(10_000 + 5_000));
  assert.equal(steps[index].balance_after, steps[index - 1].balance_after);
});

test("udløbende kontrakter står for sig med prisen for at forlænge dem alle", async () => {
  const { expiring_contracts: expiring } = await settlementFor("expiring");
  assert.equal(expiring.count, 3);
  assert.equal(expiring.extension_salary, 3 * 35_000);
});

test("kan den sikre aftale ikke hentes, er balancen ukendt og ikke et andet tal", async () => {
  const memory = createSeasonStartMemoryDb(buildSeasonStartTables(FLAG_SETS.live));
  let teamReads = 0;
  const failing = {
    ...memory,
    from(table: string) {
      // Første læsning af holdet er tilstanden, den næste er prisopslaget.
      if (table === "teams" && (teamReads += 1) > 1) throw new Error("lookup down");
      return memory.from(table);
    },
  };
  const state = await loadSeasonSwitchState({ supabase: failing, teamId: "team-plain" });
  assert.deepEqual(state!.defaultContract, { contract: null, unavailable: true });
  const settlement = buildSeasonSwitchSettlement(state!);
  assert.equal(settlement.ending_balance, null);
  assert.equal(settlement.complete, false);
});

test("et parkeret hold har en kendt balance, også når opslaget af den sikre aftale fejler", async () => {
  // Parkeret: ingen sponsor, så aftalen er ligegyldig for balancen (seasonStartCash).
  const memory = createSeasonStartMemoryDb(buildSeasonStartTables(FLAG_SETS.live));
  let teamReads = 0;
  const failing = {
    ...memory,
    from(table: string) {
      if (table === "teams" && (teamReads += 1) > 1) throw new Error("lookup down");
      return memory.from(table);
    },
  };
  const state = await loadSeasonSwitchState({ supabase: failing, teamId: "team-parked" });
  assert.equal(state!.defaultContract.contract, null);
  const settlement = buildSeasonSwitchSettlement(state!);
  const working = await settlementFor("parked");
  assert.notEqual(settlement.ending_balance, null);
  assert.equal(settlement.ending_balance, working.ending_balance);
  assert.equal(settlement.complete, working.complete);
});

test("#7136 et udtaget holds ansatte er opsagt, før lønnen trækkes; er holdet tilmeldt igen, trækkes den", async () => {
  const staffSalary = async (fields: Record<string, unknown>, signup = "on") => (await settlementFor("staffed", { ...FLAG_SETS.live, season_signup_enabled: signup }, (db) => {
    Object.assign(db.teams.find((team) => team.name === "staffed")!, fields);
  })).steps.find((step) => step.key === "staff_salary")?.amount;
  const parked_at = "2026-12-01T00:00:00Z";
  assert.equal(await staffSalary({ parked_at }), undefined);
  // Er kontakten slukket (eller kun i beta), tager skiftet ingen hold ud, og ingen opsiges: lønnen trækkes.
  assert.equal(await staffSalary({ parked_at }, "off"), -45_500);
  assert.equal(await staffSalary({ parked_at }, "beta"), -45_500);
  assert.equal(await staffSalary({ parked_at, next_season_signup_at: "2026-12-20T00:00:00Z" }), -45_500);
  assert.equal(await staffSalary({}), -45_500);
});

test("et hold, der står til tvangssalg, får ikke en færdig balance", async () => {
  const settlement = await settlementFor("loans", FLAG_SETS.live, (db) => {
    db.teams.find((team) => team.name === "loans")!.debt_breach_streak = 1;
    db.loans.find((loan) => loan.id === "loan-loans-0")!.amount_remaining = 900_000;
  });
  assert.equal(settlement.complete, false);
});

test("en akademirytter med udløbet kontrakt, der kører et etapeløb færdigt, betaler drift som i motoren", async () => {
  const change = (db: Tables) => {
    const rider = db.riders.find((r) => r.id === "rider-expiring-2")!;
    db.race_entries.push({ race_id: "stage-race", rider_id: rider.id, team_id: rider.team_id });
  };
  const { ledger } = await runEngineSeasonStart(FLAG_SETS.upkeepAtStart, { change });
  const settlement = await settlementFor("expiring", FLAG_SETS.upkeepAtStart, change);
  const shown = settlement.steps
    .filter((step) => step.amount && step.cash !== false)
    .map((step) => [ENGINE_TYPE[step.key] ?? step.key, step.amount]);
  assert.deepEqual({ balance: settlement.ending_balance, rows: shown }, ledger.expiring);
});

test("forlængelsesprisen tæller ikke en rytter, hvis frigivelse allerede venter", async () => {
  const { expiring_contracts: expiring } = await settlementFor("waitingRelease", FLAG_SETS.live, (db) => {
    db.riders.find((r) => r.id === "rider-waitingRelease-1")!.contract_end_season = 6;
  });
  assert.equal(expiring.count, 0);
});

test("ved to aktive sæsoner regner visningen med den nyeste", async () => {
  const db = buildSeasonStartTables(FLAG_SETS.live);
  db.seasons.find((s) => s.number === 5)!.status = "active";
  const state = await loadSeasonSwitchState({ supabase: createSeasonStartMemoryDb(db), teamId: "team-plain" });
  assert.equal(state!.currentSeasonNumber, 6);
});

test("en ukendt startbalance giver ingen balance efter skiftet", async () => {
  const settlement = await settlementFor("plain", FLAG_SETS.live, (db) => {
    db.teams.find((team) => team.name === "plain")!.balance = null;
  });
  assert.equal(settlement.starting_balance, null);
  assert.equal(settlement.ending_balance, null);
  assert.equal(settlement.complete, false);
});
