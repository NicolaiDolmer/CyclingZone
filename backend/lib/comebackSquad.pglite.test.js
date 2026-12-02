import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const team = "00000000-0000-0000-0000-000000000001";
const season = "00000000-0000-0000-0000-000000000002";
const parked = "2026-11-25T00:00:00Z";
const returned = "2026-12-01T10:00:00Z";
const migration = new URL("../../database/2026-12-01-8970-comeback-starters.sql", import.meta.url);

const fixture = await readFile(new URL("../../database/schema-snapshot.json", import.meta.url), "utf8");
const { relations } = JSON.parse(fixture);
const table = (name, constraints = "") => {
  const UUID = new Set(["id", "team_id", "rider_id", "comeback_season_id", "pending_team_id", "current_bidder_id"]);
  const INTEGER = new Set(["division", "league_division_id", "number", "comeback_board_season_number", "contract_end_season"]);
  const BOOLEAN = new Set(["is_ai", "is_bank", "is_retired", "is_academy"]);
  const names = name === "teams" ? [...relations[name].columns, "comeback_at", "comeback_board_season_number"] : relations[name].columns;
  const columns = names.map((column) => {
    const sqlType = UUID.has(column) ? "uuid"
      : INTEGER.has(column) ? "integer"
      : BOOLEAN.has(column) ? "boolean"
      : column.endsWith("_at") ? "timestamptz"
      : "text";
    return '"' + column + '" ' + sqlType;
  });
  return "CREATE TABLE public." + name + "(" + columns.join(", ") + constraints + ");";
};

test("comeback fill is atomic, only counts seniors and never replenishes a sale", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec([
    "CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;",
    table("teams", ", PRIMARY KEY (id)"),
    table("auctions", ", PRIMARY KEY (id)"),
    table("seasons", ", PRIMARY KEY (id)"),
    table("riders", ", PRIMARY KEY (id)"),
    table("rider_derived_abilities", ", PRIMARY KEY (rider_id)"),
    table("rider_physiology_profiles", ", PRIMARY KEY (rider_id)"),
  ].join("\n"));
  const rosterMigration = await readFile(new URL("../../database/2026-11-24-8034-club-roster-cap.sql", import.meta.url), "utf8");
  const capTrigger = rosterMigration.slice(
    rosterMigration.indexOf("CREATE OR REPLACE FUNCTION public.enforce_club_roster_cap_8034()"),
    rosterMigration.indexOf("-- Admission and ownership changes"),
  );
  await db.exec(`
    CREATE FUNCTION public.auction_reserved_places_8034(uuid,text,uuid) RETURNS integer LANGUAGE sql
      AS $$ SELECT count(*)::integer FROM public.auctions WHERE current_bidder_id = $1 AND status = 'active' $$;
    CREATE FUNCTION public.auction_promotion_allowance_7323(uuid,uuid,text) RETURNS integer LANGUAGE sql AS $$ SELECT 0 $$;
    CREATE FUNCTION public.team_seat_commitment(uuid) RETURNS integer LANGUAGE sql AS $$ SELECT 0 $$;
  `);
  await db.exec(capTrigger);
  const sql = await readFile(migration, "utf8");
  await db.exec(sql);
  await db.exec(sql);
  await db.query("INSERT INTO teams (id, parked_at) VALUES ($1, $2)", [team, parked]);
  await db.query("INSERT INTO seasons (id, number, status) VALUES ($1, 6, 'active')", [season]);
  const ownRider = "00000000-0000-0000-0000-000000000003";
  const youth = "00000000-0000-0000-0000-000000000004";
  await db.query("INSERT INTO riders (id, team_id, squad) VALUES ($1, $3, 'senior'), ($2, $3, 'u23')", [ownRider, youth, team]);
  const births = Array.from({ length: 8 }, (_, index) => {
    const id = "00000000-0000-0000-0000-00000000001" + index;
    return { rider: { id }, profile: { rider_id: id }, abilities: { rider_id: id } };
  });
  const apply = async (rows, parkToken = null, teamId = team) => (await db.query(
    "SELECT public.fill_comeback_senior_squad($1,$2,$3,$4,$5,$6,$7::jsonb) AS result",
    [teamId, season, returned, parkToken, 4, 1, JSON.stringify(rows)],
  )).rows[0].result;

  await assert.rejects(apply(births.slice(0, 2), parked));
  assert.equal((await db.query("SELECT parked_at IS NOT NULL AS parked FROM teams")).rows[0].parked, true);
  assert.deepEqual(await apply(births, parked), { added: 7, seniorCount: 8 });
  assert.equal((await db.query("SELECT count(*)::int AS n FROM rider_derived_abilities")).rows[0].n, 7);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM rider_physiology_profiles")).rows[0].n, 7);
  await db.query("DELETE FROM riders WHERE id = $1", [births[0].rider.id]);
  assert.deepEqual(await apply(births), { added: 7, seniorCount: 8 });
  const riders = (await db.query("SELECT id, squad FROM riders ORDER BY id")).rows;
  assert.equal(riders.length, 8);
  assert.deepEqual(riders.slice(0, 2), [{ id: ownRider, squad: "senior" }, { id: youth, squad: "u23" }]);

  const fullClub = "00000000-0000-0000-0000-000000000005";
  await db.query("INSERT INTO teams (id, parked_at) VALUES ($1, $2)", [fullClub, parked]);
  await db.query(`
    INSERT INTO riders (id, team_id, squad)
    SELECT md5('full-club-rider-' || n)::uuid, $1,
      CASE WHEN n <= 6 THEN 'senior' WHEN n <= 33 THEN 'u23' ELSE 'junior' END
    FROM generate_series(1,60) AS n
  `, [fullClub]);
  assert.deepEqual(await apply(births.slice(7).concat(births.slice(0, 7)), parked, fullClub), { added: 0, seniorCount: 6 });
  assert.equal((await db.query("SELECT parked_at FROM teams WHERE id = $1", [fullClub])).rows[0].parked_at, null);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM riders WHERE team_id = $1", [fullClub])).rows[0].n, 60);

  const rollover = "00000000-0000-0000-0000-000000000006";
  const signup = "2026-11-30T10:00:00Z";
  await db.query("INSERT INTO teams (id, parked_at, next_season_signup_at) VALUES ($1, $2, $3)", [rollover, parked, signup]);
  await db.query(`
    INSERT INTO riders (id, team_id, squad, contract_end_season)
    SELECT md5('rollover-rider-' || n)::uuid, $1, CASE WHEN n = 9 THEN 'u23' ELSE 'senior' END,
      CASE WHEN n = 1 OR n = 9 THEN 7 WHEN n = 8 THEN NULL ELSE 6 END
    FROM generate_series(1,9) AS n
  `, [rollover]);
  const rolloverBirths = births.map((_, i) => {
    const id = "00000000-0000-0000-0000-00000000002" + i;
    return { rider: { id, contract_end_season: 7 }, profile: { rider_id: id }, abilities: { rider_id: id } };
  });
  const result = await db.query(
    "SELECT public.fill_comeback_senior_squad($1,NULL,$2,$3,4,1,$4::jsonb,7,false) AS result",
    [rollover, returned, parked, JSON.stringify(rolloverBirths)],
  );
  assert.deepEqual(result.rows[0].result, { added: 7, seniorCount: 8 });
  const { rows: [placed] } = await db.query(
    "SELECT parked_at, comeback_season_id, comeback_board_season_number, next_season_signup_at FROM teams WHERE id=$1", [rollover],
  );
  assert.equal(placed.parked_at, null);
  assert.equal(placed.comeback_season_id, null);
  assert.equal(placed.comeback_board_season_number, 7);
  assert.equal(placed.next_season_signup_at.toISOString(), new Date(signup).toISOString());
  const { rows: [remaining] } = await db.query(
    "SELECT count(*)::int AS n FROM riders WHERE team_id=$1 AND squad='senior' AND contract_end_season>=7", [rollover],
  );
  assert.equal(remaining.n, 8);

  const preDeploy = "00000000-0000-0000-0000-000000000007";
  await db.query("INSERT INTO teams (id, comeback_at, comeback_season_id) VALUES ($1,$2,$3)", [preDeploy, returned, season]);
  assert.equal(await apply(births, null, preDeploy), null);
  const { rows: [legacy] } = await db.query(
    "SELECT count(*)::int AS n FROM comeback_squad_fills WHERE team_id=$1", [preDeploy],
  );
  assert.equal(legacy.n, 0);

});
