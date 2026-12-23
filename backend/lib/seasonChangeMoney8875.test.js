// #8875: holdets penge ved sæsonskiftet. Kun læsning; spillet sender ingen besked om dem (ejer 23/12).
import assert from "node:assert/strict";
import test from "node:test";
import { DEBT_CEILING_BY_DIVISION } from "./economyConstants.js";
import { readSeasonChangeMoney, seasonChangeMoney } from "./seasonChangeMoney8875.ts";
import { createSeasonStartMemoryDb } from "./testdb/createSeasonStartMemoryDb.ts";
import { buildSeasonStartTables, FLAG_SETS } from "./testdb/seasonStartCashFixture.ts";

/** Fixturens hold (#8966). Klienten kan kun læse: en skrivning eller et kald af en funktion fejler prøven. */
function read({ on = true, change = () => {}, teamId = "team-plain" } = {}) {
  const db = buildSeasonStartTables(FLAG_SETS.live);
  db.auctions ??= [];
  db.app_config = db.app_config.filter((row) => row.key !== "auctions_cross_season_8875");
  if (on) db.app_config.push({ key: "auctions_cross_season_8875", value: "on" });
  change(db, db.teams.find((row) => row.id === teamId));
  const client = createSeasonStartMemoryDb(db);
  const no = (what) => () => assert.fail(`${what} må aldrig kaldes`);
  const from = (table) => new Proxy(client.from(table), { get(target, key) {
    if (["insert", "update", "upsert", "delete"].includes(key)) return no(`${table}.${key}`);
    const value = target[key];
    return typeof value === "function" ? value.bind(target) : value;
  } });
  return readSeasonChangeMoney({ from, rpc: no("rpc") }, teamId);
}

test("saldo, sponsor, anden indtægt, løn og det, der mangler, går op", async () => {
  const money = await read({ change: (_, team) => { team.balance = -500_000; } });
  assert.deepEqual([money.balance, money.wages, money.bids], [-500_000, 105_000, 0]);
  assert.ok(money.sponsor > 0);
  assert.ok(money.missing > 0);
  assert.equal(money.balance + money.sponsor + money.otherIncome - money.wages, -money.missing);
});

test("slukket kontakt: nødlånet tæller ikke som indtægt, så tallene er de samme", async () => {
  const change = (_, team) => { team.balance = -500_000; };
  assert.deepEqual(await read({ on: false, change }), await read({ change }));
});

test("holdets egne førende bud tæller med; andres og lukkede auktioner gør ikke", async () => {
  const change = (more) => (db, team) => {
    team.balance = -500_000;
    db.auctions.push({ id: "a1", status: "active", current_bidder_id: "team-plain", current_price: 7_000 },
      { id: "a2", status: "extended", current_bidder_id: "team-plain", current_price: 3_000 }, ...more);
  };
  const money = await read({ change: change([{ id: "a3", status: "completed", current_bidder_id: "team-plain", current_price: 9_000 },
    { id: "a4", status: "active", current_bidder_id: "team-loans", current_price: 9_000 }]) });
  const without = await read({ change: (_, team) => { team.balance = -500_000; } });
  assert.deepEqual([money.bids, money.missing], [10_000, without.missing + 10_000]);
});

test("præcis dækning er nok; én krone mere mangler", async () => {
  const { missing } = await read({ change: (_, team) => { team.balance = -500_000; } });
  assert.equal((await read({ change: (_, team) => { team.balance = -500_000 + missing; } })).missing, 0);
  assert.equal((await read({ change: (_, team) => { team.balance = -500_000 + missing - 1; } })).missing, 1);
});

test("over gældsloftet er over og ikke på; alle aktive lån tæller, betalte gør ikke", async () => {
  const over = async (...amounts) => (await read({ change: (db, team) => {
    team.division = 3;
    db.loans = db.loans.filter((row) => row.team_id !== team.id)
      .concat(amounts.map((amount, n) => ({ id: `debt-${n}`, team_id: team.id, status: "active", amount_remaining: amount, interest_rate: 0 })),
        { id: "paid", team_id: team.id, status: "paid", amount_remaining: 900_000, interest_rate: 0 });
  } })).overDebtLimit;
  const LIMIT = DEBT_CEILING_BY_DIVISION[3];
  assert.deepEqual([await over(LIMIT), await over(LIMIT + 1), await over(LIMIT, 1)], [false, true, true]);
});

test("kendes tallene ikke, kastes der; et ukendt hold giver null", async () => {
  assert.throws(() => seasonChangeMoney({ starting_balance: 5, ending_balance: null, complete: false, steps: [] }, 0), /not known/);
  await assert.rejects(read({ change: (_, team) => { team.balance = null; } }), /not known/);
  assert.equal(await read({ teamId: "team-nobody" }), null);
});
