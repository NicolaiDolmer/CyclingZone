// #3316: hele pengeforløbet mod en rigtig Postgres. Et helt sæsonskifte, eftertjekket og
// løbspengene gennem den rigtige kode, på migrationernes tabeller, unikke nøgler og
// saldofunktion. Navne og beløb er opdigtede. Kører på PGlite, og på PostgreSQL 17 med
// CZ_TEST_PG_BIN. Kun præmier og rejser er skåret fra.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { CHANGE, S6, S7, id, quietly, world } from "./__fixtures__/seasonCutoverWorld.js";
import { clearRaceResultsSnapshots } from "./raceResultsSnapshotCache.js";

const { advanceSeasonCutover } = await import("./seasonTransition.js");
const { runAutoPrizeSweep } = await import("./autoPrizeSweep.js");
const { acceptOfferImmediately, ensureSponsorForReturningTeam, thawTeam } = await import("./sponsorContractsService.js");

beforeEach(() => clearRaceResultsSnapshots());

// Skiftet begynder kl. 16.00 UTC. Alt andet sker på faste tidspunkter efter det.
const CHOSEN = "2099-12-26T16:01:00Z", OPENED = "2099-12-26T16:10:00Z", RACE_1 = "2099-12-28T14:00:00Z";
const THAWED = "2099-12-29T09:00:00Z", RACE_2 = "2099-12-30T14:00:00Z", LATER = "2099-12-30T14:05:00Z";

const WRITES = new Set(["insert", "update", "upsert", "delete"]);
/** Kalder hook(tabel, skrivning) før og efter hver skrivning; en fejl derfra rammer kalderen. */
function watched(supabase, { before = () => {}, after = () => {} }) {
  const wrap = (query, table, write) => new Proxy(query, { get(target, key) {
    if (key === "then") {
      if (!write) return target.then.bind(target);
      return (resolve, reject) => (async () => {
        await before(table, write);
        const result = await target;
        await after(table, write);
        return result;
      })().then(resolve, reject);
    }
    const value = target[key];
    if (typeof value !== "function") return value;
    return (...args) => {
      const next = value.apply(target, args);
      return wrap(next, table, WRITES.has(key) ? { action: key, row: args[0] } : write);
    };
  } });
  return {
    from: (table) => wrap(supabase.from(table), table, null),
    rpc: async (name, args) => {
      await before(name, { action: "rpc", row: args });
      const result = await supabase.rpc(name, args);
      await after(name, { action: "rpc", row: args });
      return result;
    },
  };
}

/** I drift er hvert saldokald sin egen transaktion. Inde i prøvens fælles BEGIN må et afvist
 *  kald (allerede betalt) derfor kun rulle sig selv tilbage. */
const ownCalls = (db, supabase) => ({
  from: (table) => supabase.from(table),
  rpc: async (name, args) => {
    await db.exec("SAVEPOINT own_call");
    const result = await supabase.rpc(name, args);
    await db.exec(result.error ? "ROLLBACK TO SAVEPOINT own_call" : "RELEASE SAVEPOINT own_call");
    return result;
  },
});

async function sponsorWorld(t) {
  const w = await world(t, { sponsors: true });
  const { db, supabase, insert } = w;
  let clock = Date.parse(CHANGE);
  const contract = (teamId, row) => insert("sponsor_contracts", {
    team_id: teamId, sponsor_name: "Gammel sponsor", variant: "racing", length_seasons: 1, start_season: 6,
    expires_after_season: 6, guaranteed_base: 100_000, per_race_day_rate: 777, guaranteed_fraction: 0.5,
    race_day_share: 0.58, bonus_clauses: [], status: "active", ...row });
  let races = 900;
  return {
    ...w, contract,
    advance: (client = supabase) => quietly(() => advanceSeasonCutover({
      supabase: client, fromSeasonId: S6, now: new Date(CHANGE), clock: () => new Date(clock += 1000) })),
    wait: (minutes) => { clock += minutes * 60_000; },
    sweep: (now, client = supabase) => {
      clearRaceResultsSnapshots(); // som en ny proces
      return runAutoPrizeSweep({ supabase: client, now: new Date(now), isEnabled: async () => true,
        payFn: async () => ({}), travelStaffFn: async () => ({}) });
    },
    ride: async (at, teamIds, { stages = 1, raceId = id(races++) } = {}) => {
      await insert("races", { id: raceId, season_id: S7, name: `Løb ${raceId}`, status: "completed", race_type: "single",
        stages, stages_completed: stages, league_division_id: 1, squad: "senior" });
      await insert("race_results", teamIds.map((teamId, i) => ({
        race_id: raceId, team_id: teamId, rank: i + 4, result_type: "stage", imported_at: at })));
      return raceId;
    },
    contracts: async (teamId) => (await db.query(`SELECT id, status, start_season::int, expires_after_season::int, variant,
      per_race_day_rate::float8 AS rate, activated_at FROM sponsor_contracts WHERE team_id=$1 ORDER BY start_season`, [teamId])).rows,
    money: async (teamId) => (await db.query(`SELECT race_id, amount::float8 AS amount FROM finance_transactions
      WHERE team_id=$1 AND type='sponsor_race_day' ORDER BY race_id`, [teamId])).rows,
    balance: async (teamId) => Number((await db.query("SELECT balance FROM teams WHERE id=$1", [teamId])).rows[0].balance),
    // Hver postering skal passe med saldoen: summen og den sidste after_balance.
    audited: async (teamId, from) => {
      const { rows: [row] } = await db.query(`SELECT coalesce(sum(amount),0)::float8 AS total FROM finance_transactions
        WHERE team_id=$1 AND idempotency_key LIKE 'sponsor_race_day:%'`, [teamId]);
      return from + row.total;
    },
  };
}

const activeOf = (rows) => rows.filter((row) => row.status === "active");

test("#3316 helt sæsonskifte: et hold vælger midt i det, og et frosset hold vender tilbage", async (t) => {
  const w = await sponsorWorld(t);
  const { db, supabase, team, contract, contracts, money, balance, audited, advance, sweep, ride } = w;
  const usual = await team("Almindeligt");
  await contract(usual, {});
  const frozen = await team("Frosset", { is_frozen: true });
  await contract(frozen, { start_season: 5, expires_after_season: 5 });
  const frozenEmpty = await team("Frosset uden aftale", { is_frozen: true });

  // Holdet kommer til og vælger, når skiftet har hentet sin holdliste og er ved at forny.
  let late = null;
  const switching = watched(supabase, { before: async (table, write) => {
    if (late || table !== "sponsor_contracts" || write.row?.status !== "expired") return;
    late = await team("Valgte midt i skiftet");
    await acceptOfferImmediately({ supabase, teamId: late, seasonNumber: 6, variant: "racing", now: new Date(CHOSEN) });
  } });
  await advance(switching);
  assert.equal((await w.get("seasons", S7)).status, "active");
  assert.ok(late, "valget faldt midt i fornyelsen");
  assert.deepEqual(activeOf(await contracts(late)).map((c) => c.start_season), [6], "skiftet nåede ikke holdet");
  assert.deepEqual(activeOf(await contracts(usual)).map((c) => [c.start_season, c.activated_at]), [[7, null]]);

  const lateBalance = await balance(late), frozenBalance = await balance(frozen);
  await sweep(OPENED);
  assert.equal(await balance(late), lateBalance, "eftertjekket udbetaler ingen penge i sig selv");
  const [chosen, ...more] = activeOf(await contracts(late));
  assert.equal(more.length, 0);
  assert.deepEqual([chosen.start_season, chosen.expires_after_season, new Date(chosen.activated_at).toISOString()],
    [7, 7, new Date(OPENED).toISOString()]);
  assert.ok(chosen.rate > 0);
  assert.deepEqual(activeOf(await contracts(frozen)).map((c) => c.start_season), [5], "et frosset hold røres ikke");

  const first = await ride(RACE_1, [usual, late, frozen, frozenEmpty], { stages: 3 });
  await sweep(RACE_1);
  assert.deepEqual(await money(late), [{ race_id: first, amount: 3 * chosen.rate }]);
  assert.deepEqual([await money(frozen), await money(frozenEmpty)], [[], []]);

  for (const teamId of [frozen, frozenEmpty]) {
    await db.query("UPDATE teams SET is_frozen=false WHERE id=$1", [teamId]);
    assert.deepEqual(await ensureSponsorForReturningTeam({ supabase, teamId, now: new Date(THAWED) }), { renewed: true });
  }
  const second = await ride(RACE_2, [usual, late, frozen, frozenEmpty]);
  await sweep(LATER);
  await sweep(LATER);
  for (const teamId of [frozen, frozenEmpty]) {
    const [back, ...others] = activeOf(await contracts(teamId));
    assert.equal(others.length, 0);
    assert.equal(back.start_season, 7);
    assert.deepEqual(await money(teamId), [{ race_id: second, amount: back.rate }], "kun løbet efter tilbagekomsten, og kun én gang");
  }
  assert.equal(await balance(frozen), await audited(frozen, frozenBalance));
  assert.equal(await balance(late), await audited(late, lateBalance));
  assert.equal((await money(usual)).length, 2);
});

test("#3316 skiftet dør mellem udløb og ny aftale, udbetalingen kører imens, og skiftet genoptages", async (t) => {
  const w = await sponsorWorld(t);
  const { supabase, team, contract, contracts, advance, sweep, ride, money } = w;
  const stopped = await team("Afbrudt");
  await contract(stopped, { start_season: 5, expires_after_season: 5, status: "expired" });
  await contract(stopped, {});
  let dead = false;
  const dies = watched(supabase, { before: (table, write) => {
    if (table === "sponsor_contracts" && write.action === "insert") dead = true;
    if (dead) throw new Error("server død");
  } });
  await assert.rejects(advance(dies), /server død/);
  assert.equal(activeOf(await contracts(stopped)).length, 0, "døde efter udløbet");

  await quietly(() => sweep("2099-12-26T16:05:00Z"));
  assert.deepEqual(activeOf(await contracts(stopped)).filter((c) => c.start_season === 6), [], "ingen ny aftale for den gamle sæson");
  w.wait(60); // den døde kørsels lås skal udløbe først
  await advance();
  assert.equal((await w.get("seasons", S7)).status, "active");
  await sweep(OPENED);
  const race = await ride(RACE_1, [stopped]);
  await sweep(RACE_1);
  const [renewed, ...more] = activeOf(await contracts(stopped));
  assert.equal(more.length, 0);
  assert.equal(renewed.start_season, 7);
  assert.deepEqual(await money(stopped), [{ race_id: race, amount: renewed.rate }]);
});

test("#3316 optøningen stoppes ved hvert skrivetrin: holdet bliver frosset, til det har en aftale, og et nyt forsøg virker", async (t) => {
  const w = await sponsorWorld(t);
  const { db, supabase, team, contract, contracts, money, advance, sweep, ride } = w;
  await team("Findes i forvejen");
  await advance();
  const frozenNow = async (teamId) => (await db.query("SELECT is_frozen FROM teams WHERE id=$1", [teamId])).rows[0].is_frozen;
  const now = new Date(THAWED);
  const histories = {
    "ingen aftaler før": async () => {},
    "gammel aktiv aftale": (teamId) => contract(teamId, { start_season: 5, expires_after_season: 5 }),
    "kun eget valg": (teamId) => contract(teamId, { status: "pending", variant: "loyal", length_seasons: 3, start_season: 7,
      expires_after_season: 9, guaranteed_fraction: 0.78, race_day_share: 0.18, bonus_clauses: [{ type: "signing", amount: 8_000 }] }),
  };
  for (const [name, seed] of Object.entries(histories)) {
    let writes = 0;
    const counted = await team(`${name} tæller`, { is_frozen: true });
    await seed(counted);
    await thawTeam({ supabase: watched(supabase, { before: () => { writes += 1; } }), teamId: counted, now });
    assert.ok(writes >= 2, name);
    for (const side of ["before", "after"]) for (let stop = 1; stop <= writes; stop++) {
      const label = `${name}, stoppet ${side} ${stop}`;
      const teamId = await team(label, { is_frozen: true });
      await seed(teamId);
      let seen = 0, dead = false;
      const guard = () => { if (dead) throw new Error("server død"); };
      const count = () => { guard(); seen += 1; if (seen === stop) { dead = true; guard(); } };
      const client = watched(supabase, side === "before" ? { before: count } : { before: guard, after: count });
      const error = await quietly(() => thawTeam({ supabase: client, teamId, now }).then(() => null, (e) => e));
      if (!(await frozenNow(teamId))) assert.equal(activeOf(await contracts(teamId)).length, 1, `${label}: aldrig optøet uden aftale`);
      else { assert.ok(error, label); await thawTeam({ supabase, teamId, now }); }
      assert.equal(await frozenNow(teamId), false, label);
      assert.deepEqual(activeOf(await contracts(teamId)).map((c) => c.start_season), [7], label);
      const { rows } = await db.query("SELECT amount::float8 AS amount FROM finance_transactions WHERE team_id=$1 AND type='sponsor_signing_bonus'", [teamId]);
      assert.deepEqual(rows.map((r) => r.amount), name === "kun eget valg" ? [8_000] : [], label);
    }
    const race = await ride(RACE_2, [counted]);
    await sweep(LATER);
    assert.deepEqual((await money(counted)).map((m) => m.race_id), [race], name);
  }
});

const bonuses = async (db, teamId) => (await db.query(`SELECT amount::float8 AS amount, idempotency_key FROM finance_transactions
  WHERE team_id=$1 AND type='sponsor_signing_bonus'`, [teamId])).rows;

test("#10011 stopper serveren mellem aktiv aftale og underskriftsbonus, får holdet bonussen bagefter, og kun én gang", async (t) => {
  const w = await sponsorWorld(t);
  const { db, supabase, team, contract, contracts, balance, advance, sweep } = w;
  await team("Findes i forvejen");
  await advance();
  const stopped = await team("Stoppet"), usual = await team("Almindeligt"), frozen = await team("Frosset"), old = await team("Gammel aftale", { is_frozen: true });
  const dies = watched(supabase, { before: (name) => { if (name === "increment_balance_with_audit") throw new Error("server død"); } });
  const choose = (client, teamId) => acceptOfferImmediately({ supabase: client, teamId, seasonNumber: 7, variant: "loyal", now: new Date(OPENED) });
  for (const teamId of [stopped, frozen]) await assert.rejects(choose(dies, teamId), /server død/);
  await db.query("UPDATE teams SET is_frozen=true WHERE id=$1", [frozen]);
  await choose(supabase, usual);
  await contract(old, { start_season: 4, expires_after_season: 6, variant: "loyal", bonus_clauses: [{ type: "signing", amount: 5_000 }] });
  assert.equal(activeOf(await contracts(stopped)).length, 1, "aftalen er allerede aktiv");
  assert.deepEqual(await bonuses(db, stopped), []);
  const paidBefore = await bonuses(db, usual), before = await balance(stopped), usualBalance = await balance(usual);
  assert.equal(paidBefore.length, 1);

  await sweep(RACE_1);
  await sweep(RACE_2);
  const [own] = activeOf(await contracts(stopped));
  const [bonus, ...more] = await bonuses(db, stopped);
  assert.equal(more.length, 0, "aldrig to gange");
  assert.ok(bonus.amount > 0);
  assert.equal(bonus.idempotency_key, `sponsor_signing:${own.id}`);
  assert.equal(await balance(stopped), before + bonus.amount);
  assert.deepEqual([await bonuses(db, usual), await balance(usual)], [paidBefore, usualBalance], "et hold, der har fået bonussen, røres ikke");
  assert.deepEqual([await bonuses(db, frozen), await bonuses(db, old)], [[], []], "et frosset hold får intet");

  await db.query("UPDATE teams SET is_frozen=false WHERE id = ANY($1::uuid[])", [[frozen, old]]);
  await sweep(LATER);
  await sweep(LATER);
  assert.equal((await bonuses(db, frozen)).length, 1, "bonussen kommer, når holdet er tilbage");
  assert.deepEqual(await bonuses(db, old), [], "en udløbet aftale giver ingen bonus bagud");
});

test("#10011 selve skiftet stopper omkring underskriftsbonussen: genoptaget giver det én bonus og en aktiv aftale", async (t) => {
  for (const side of ["before", "after"]) await t.test(`stop ${side === "before" ? "før" : "efter"} bonussen`, async (t2) => {
    const w = await sponsorWorld(t2);
    const { db, supabase, team, contract, contracts, advance, sweep } = w;
    const chosen = await team("Eget valg");
    await contract(chosen, {});
    await contract(chosen, { status: "pending", variant: "loyal", length_seasons: 3, start_season: 7, expires_after_season: 9,
      guaranteed_fraction: 0.78, race_day_share: 0.18, bonus_clauses: [{ type: "signing", amount: 8_000 }] });
    let dead = false;
    const stop = (_name, write) => {
      if (write.row?.p_finance_payload?.type === "sponsor_signing_bonus") dead = true;
      if (dead) throw new Error("server død");
    };
    const dies = watched(supabase, side === "before" ? { before: stop } : { before: () => { if (dead) throw new Error("server død"); }, after: stop });
    await assert.rejects(advance(dies), /server død/);
    assert.ok(dead);
    w.wait(60);
    await advance();
    await sweep(OPENED);
    assert.deepEqual((await bonuses(db, chosen)).map((row) => row.amount), [8_000]);
    assert.deepEqual(activeOf(await contracts(chosen)).map((c) => [c.variant, c.start_season]), [["loyal", 7]]);
  });
});

test("#3316 eftertjek og løbspenge stoppes ved hvert skrivetrin og ender som en kørsel uden stop", async (t) => {
  const w = await sponsorWorld(t);
  const { db, supabase, team, contract, advance, sweep, ride } = w;
  await team("Findes i forvejen"); // skiftet kræver en slutstilling
  await advance();
  const ordinary = await team("Almindeligt"), chosen = await team("Eget valg"), standard = await team("Standard");
  await contract(ordinary, { start_season: 7, expires_after_season: 7 });
  await contract(chosen, {});
  await contract(chosen, { status: "pending", variant: "loyal", length_seasons: 3, start_season: 7, expires_after_season: 9, guaranteed_fraction: 0.78, race_day_share: 0.18,
    bonus_clauses: [{ type: "signing", amount: 8_000 }] });
  await contract(standard, {});
  await ride(RACE_1, [ordinary]);
  const teams = [ordinary, chosen, standard];
  const calls = ownCalls(db, supabase);

  const outcome = async () => ({
    contracts: (await db.query(`SELECT team_id, status, variant, start_season::int, expires_after_season::int, per_race_day_rate::float8 AS rate
      FROM sponsor_contracts WHERE team_id = ANY($1::uuid[]) ORDER BY team_id, start_season, status`, [teams])).rows,
    balances: (await db.query("SELECT id, balance::float8 AS balance FROM teams WHERE id = ANY($1::uuid[]) ORDER BY id", [teams])).rows,
    ledger: (await db.query(`SELECT team_id, type, amount::float8 AS amount, idempotency_key FROM finance_transactions
      WHERE team_id = ANY($1::uuid[]) ORDER BY idempotency_key`, [teams])).rows,
  });
  // Én sweep, der måske dør; så en, der får lov at blive færdig; så et løb og to sweeps til.
  const play = async (client) => {
    await db.exec("BEGIN");
    try {
      if (client) await quietly(() => sweep(LATER, client).catch(() => {}));
      await sweep(LATER, calls);
      await ride("2099-12-31T14:00:00Z", teams, { raceId: id(990) });
      await sweep("2099-12-31T14:05:00Z", calls);
      await sweep("2099-12-31T14:10:00Z", calls);
      return await outcome();
    } finally { await db.exec("ROLLBACK"); }
  };

  let writes = 0;
  const whole = await play(watched(calls, { before: () => { writes += 1; } }));
  assert.ok(writes >= 5, `kun ${writes} skrivninger`);
  assert.deepEqual(whole.contracts.filter((c) => c.status === "active").map((c) => c.start_season), [7, 7, 7]);
  assert.equal(whole.contracts.find((c) => c.team_id === chosen && c.status === "active").variant, "loyal");
  assert.deepEqual(whole.ledger.filter((row) => row.type === "sponsor_signing_bonus").map((row) => [row.team_id, row.amount]),
    [[chosen, 8_000]], "underskriftsbonussen udbetales præcis én gang");
  assert.equal(whole.ledger.length, 5, "to løb til det almindelige hold, ét til hver af de to andre, og bonussen");

  const { error } = console; console.error = () => {};
  t.after(() => { console.error = error; });
  for (const side of ["before", "after"]) {
    for (let stop = 1; stop <= writes; stop++) {
      let seen = 0, dead = false;
      const count = () => {
        if (dead) throw new Error("server død");
        seen += 1;
        if (seen === stop) { dead = true; throw new Error("server død"); }
      };
      const guard = () => { if (dead) throw new Error("server død"); };
      const client = watched(calls, side === "before" ? { before: count } : { before: guard, after: count });
      assert.deepEqual(await play(client), whole, `stoppet ${side === "before" ? "før" : "efter"} skrivning ${stop}`);
      assert.ok(dead, `skrivning ${stop} blev nået`);
    }
  }
});
