// #9987: hele hævningen mod en rigtig Postgres (regel 43): de ægte tabeller fra schema.sql, og
// klienten kører hvert kald som SQL. Samme rækkefølge som i koer-haevningen: tørkørsel, godkendt
// liste, hævning, afbrydelse, genoptagelse og tilbagerulning.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

import { closePgliteAfterTest } from "../lib/testdb/closePgliteAfterTest.ts";
import { pgSupabase } from "../lib/testdb/pgSupabase.ts";
import { generateOffers } from "../lib/sponsorOffers.js";
import { renownTarget } from "../lib/renownEngine.js";
import { applyRaises, loadInputs, onlyApproved, planRaises, restoreRaises } from "./raise-9987-picked-sponsor-deals.js";

const SEASON = 8;
const DAYS = 26;
const UNTIL = "2026-12-28T14:30:00Z";
const uuid = (kind, n) => `${kind}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const team = (n) => uuid("a", n);
const contract = (n) => uuid("c", n);
const FLAT = renownTarget({ division: 2, lastSeasonStanding: null, divisionStandings: [] });
// Hold 1-4 valgte til grundprisen. Hold 5 valgte efter rettelsen. Hold 6 har ingen sidste sæson.
const VARIANTS = ["safe", "ambition", "results", "loyal", "safe", "safe"];

const schema = readFileSync(new URL("../../database/schema.sql", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const statement = (start) => {
  const from = schema.indexOf(start);
  assert.notEqual(from, -1, `mangler i schema.sql: ${start}`);
  return schema.slice(from, schema.indexOf(";\n", from) + 2);
};

async function setup() {
  const db = closePgliteAfterTest(new PGlite());
  await db.exec(`
    CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE sql AS 'SELECT gen_random_uuid()';
    CREATE TABLE teams (id uuid PRIMARY KEY);
    CREATE TABLE league_divisions (id integer PRIMARY KEY);
    ${statement("CREATE TABLE seasons (")}
    ${statement("CREATE TABLE season_standings (")}
    ${statement("CREATE TABLE sponsor_contracts (").replace(/--[^\n]*/g, "")}
    ${statement("CREATE UNIQUE INDEX IF NOT EXISTS idx_sponsor_contracts_team_active")}
    ${statement("CREATE UNIQUE INDEX IF NOT EXISTS idx_sponsor_contracts_team_pending")}
  `);
  const supabase = pgSupabase(db);
  const insert = async (table, rows) => assert.equal((await supabase.from(table).insert(rows)).error, null, table);
  await insert("teams", VARIANTS.map((_, i) => ({ id: team(i + 1) })));
  await insert("seasons", [
    { id: uuid("5", 6), number: 6, status: "completed", race_days_total: 31 },
    { id: uuid("5", 7), number: 7, status: "active", race_days_total: DAYS },
  ]);
  // Sæson 7's tomme rækker er dem, fejlen læste. Scriptet må kun bruge sæson 6.
  await insert("season_standings", [1, 2, 3, 4, 5].flatMap((n) => [
    { season_id: uuid("5", 6), team_id: team(n), division: 2, rank_in_division: n, total_points: 1000 - n * 100 },
    { season_id: uuid("5", 7), team_id: team(n), division: 2, rank_in_division: null, total_points: 0 },
  ]));
  await insert("sponsor_contracts", VARIANTS.map((variant, i) => pending(i + 1, variant, {
    created_at: i === 4 ? "2026-12-28T15:00:00Z" : "2026-12-27T10:00:00Z",
  })));
  return { db, supabase };
}

function pending(n, variant, over = {}) {
  const offer = generateOffers({ teamId: team(n), seasonNumber: SEASON, renownTargetValue: FLAT, calendarDays: DAYS })
    .find((o) => o.variant === variant);
  return {
    id: contract(n), team_id: team(n), status: "pending", variant, sponsor_name: offer.sponsorName,
    guaranteed_base: offer.guaranteedBase, per_race_day_rate: offer.perRaceDayRate, bonus_clauses: offer.clauses,
    guaranteed_fraction: offer.guaranteedFraction, race_day_share: offer.raceDayShare, length_seasons: offer.lengthSeasons,
    start_season: SEASON, expires_after_season: SEASON + offer.lengthSeasons - 1, signed_division: 2, ...over,
  };
}

const plan = async (supabase) => planRaises({ ...(await loadInputs(supabase, SEASON)), seasonNumber: SEASON, until: UNTIL });
const rows = async (db) => (await db.query("SELECT * FROM sponsor_contracts ORDER BY id")).rows;
const byId = (all, n) => all.find((row) => row.id === contract(n));
const pricesOf = (row) => ({
  guaranteed_base: Number(row.guaranteed_base), per_race_day_rate: Number(row.per_race_day_rate), bonus_clauses: row.bonus_clauses,
});
// Alt andet på aftalen end de tre prisfelter.
const rest = (all) => all.map(({ guaranteed_base: _base, per_race_day_rate: _rate, bonus_clauses: _bonus, ...other }) => other);

async function inFolder(fn) {
  const dir = mkdtempSync(join(tmpdir(), "cz-9987-"));
  try {
    await fn((name) => join(dir, name));
  } finally {
    for (const name of readdirSync(dir)) unlinkSync(join(dir, name));
    rmdirSync(dir);
  }
}
/** Tørkørsel, som ejeren ser den: listen gemmes og læses igen fra en fil. */
async function approve(supabase, file) {
  const { raises, untouched } = await plan(supabase);
  writeFileSync(file, JSON.stringify({ raises }));
  return { approvedList: JSON.parse(readFileSync(file, "utf8")).raises, untouched };
}
const failOn = (db, n) => db.exec(`
  CREATE FUNCTION fail_9987() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.id = '${contract(n)}' THEN RAISE EXCEPTION 'afbrudt'; END IF; RETURN NEW; END $$;
  CREATE TRIGGER fail_9987 BEFORE UPDATE ON sponsor_contracts FOR EACH ROW EXECUTE FUNCTION fail_9987();`);
const clearFailure = (db) => db.exec("DROP TRIGGER fail_9987 ON sponsor_contracts; DROP FUNCTION fail_9987();");

test("tørkørslen læser sidste afsluttede sæson og skriver intet", async () => {
  const { db, supabase } = await setup();
  const before = await rows(db);
  const { raises, untouched } = await plan(supabase);
  assert.deepEqual(raises.map((r) => r.contract_id), [1, 2, 3, 4].map(contract));
  assert.deepEqual(Object.fromEntries(untouched.map((u) => [u.contract_id, u.reason])), {
    [contract(5)]: "picked-after-fix", [contract(6)]: "no-last-season",
  });
  assert.deepEqual(await rows(db), before);
  assert.deepEqual([...new Set(supabase.calls.filter((c) => c.action !== "select").map((c) => c.action))], ["insert"]);
});

test("hævning med godkendt liste og backup rammer præcis de godkendte tal og kun prisfelterne", () => inFolder(async (file) => {
  const { db, supabase } = await setup();
  const before = await rows(db);
  const { approvedList } = await approve(supabase, file("approved.json"));
  // Ejeren har ikke godkendt hold 4.
  const { approved, notApproved } = onlyApproved((await plan(supabase)).raises, approvedList.slice(0, 3));
  assert.deepEqual(notApproved.map((r) => r.contract_id), [contract(4)]);
  const result = await applyRaises({ supabase, raises: approved, backupFile: file("backup-1.json") });
  assert.deepEqual(result, { raised: [1, 2, 3].map(contract), changedMeanwhile: [] });

  const after = await rows(db);
  for (const raise of approvedList.slice(0, 3)) {
    const row = after.find((r) => r.id === raise.contract_id);
    assert.deepEqual(pricesOf(row), raise.after);
    assert.ok(Number(row.guaranteed_base) > raise.before.guaranteed_base);
  }
  for (const n of [4, 5, 6]) assert.deepEqual(byId(after, n), byId(before, n));
  assert.deepEqual(rest(after), rest(before));
  assert.deepEqual(JSON.parse(readFileSync(file("backup-1.json"), "utf8")).raises, approved);
}));

for (const order of [["backup-1.json", "backup-2.json"], ["backup-2.json", "backup-1.json"]]) {
  test(`afbrudt midtvejs, genoptaget med ny backup og rullet helt tilbage (${order.join(", så ")})`, () => inFolder(async (file) => {
    const { db, supabase } = await setup();
    const original = await rows(db);
    const { approvedList } = await approve(supabase, file("approved.json"));

    await failOn(db, 3);
    const first = onlyApproved((await plan(supabase)).raises, approvedList).approved;
    await assert.rejects(applyRaises({ supabase, raises: first, backupFile: file("backup-1.json") }), { message: "afbrudt" });
    const halfway = await rows(db);
    assert.deepEqual([1, 2, 3, 4].map((n) => Number(byId(halfway, n).guaranteed_base) > Number(byId(original, n).guaranteed_base)),
      [true, true, false, false]);
    await clearFailure(db);

    // Samme backupfil afvises, før noget ændres.
    const resumed = await plan(supabase);
    const { approved, notApproved } = onlyApproved(resumed.raises, approvedList);
    assert.deepEqual(approved.map((r) => r.contract_id), [3, 4].map(contract));
    assert.equal(notApproved.length, 0);
    assert.deepEqual(resumed.untouched.filter((u) => u.reason === "already-right").map((u) => u.contract_id), [1, 2].map(contract));
    await assert.rejects(applyRaises({ supabase, raises: approved, backupFile: file("backup-1.json") }), /EEXIST/);
    assert.deepEqual(await rows(db), halfway);

    const second = await applyRaises({ supabase, raises: approved, backupFile: file("backup-2.json") });
    assert.deepEqual(second, { raised: [3, 4].map(contract), changedMeanwhile: [] });
    const done = await rows(db);
    for (const raise of approvedList) assert.deepEqual(pricesOf(done.find((r) => r.id === raise.contract_id)), raise.after);
    assert.equal((await plan(supabase)).raises.length, 0, "en tredje kørsel har intet at gøre");

    const restored = [];
    for (const name of order) restored.push(...(await restoreRaises({ supabase, backupFile: file(name) })).restored);
    assert.deepEqual(restored.toSorted(), [1, 2, 3, 4].map(contract));
    assert.deepEqual(await rows(db), original);
  }));
}

test("en aftale, der er ændret imens, røres hverken af hævning eller tilbagerulning", () => inFolder(async (file) => {
  const { db, supabase } = await setup();
  const { approvedList } = await approve(supabase, file("approved.json"));
  const { approved } = onlyApproved((await plan(supabase)).raises, approvedList);

  // Hold 1 vælger om, som spillet gør det: den gamle aftale erstattes, og en ny kommer til.
  await db.query("UPDATE sponsor_contracts SET status = 'replaced' WHERE id = $1", [contract(1)]);
  assert.equal((await supabase.from("sponsor_contracts").insert(pending(1, "racing", { id: contract(11), created_at: "2026-12-28T15:00:00Z" }))).error, null);
  // Hold 2's pris er rettet et andet sted.
  await db.query("UPDATE sponsor_contracts SET guaranteed_base = guaranteed_base + 1 WHERE id = $1", [contract(2)]);
  const changed = await rows(db);

  const result = await applyRaises({ supabase, raises: approved, backupFile: file("backup-1.json") });
  assert.deepEqual(result, { raised: [3, 4].map(contract), changedMeanwhile: [1, 2].map(contract) });
  const raised = await rows(db);
  for (const n of [1, 2, 11]) assert.deepEqual(byId(raised, n), byId(changed, n));

  // Hold 3's aftale bliver aktiv, før der rulles tilbage: den er i brug og skal stå.
  await db.query("UPDATE sponsor_contracts SET status = 'active' WHERE id = $1", [contract(3)]);
  const active = byId(await rows(db), 3);
  const back = await restoreRaises({ supabase, backupFile: file("backup-1.json") });
  assert.deepEqual(back, { restored: [contract(4)], changedMeanwhile: [1, 2, 3].map(contract) });
  const final = await rows(db);
  assert.deepEqual(byId(final, 3), active);
  for (const n of [1, 2, 4, 11]) assert.deepEqual(byId(final, n), byId(changed, n));
}));

test("under eller efter et sæsonskifte stopper scriptet, før det læser en aftale", async () => {
  const { db, supabase } = await setup();
  await db.exec("UPDATE seasons SET status = 'completed' WHERE number = 7");
  await assert.rejects(plan(supabase), /mens sæsonen før den nye aftale er i gang/);
});
