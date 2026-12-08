// #9158: a normal-market lead on a young rider reserves a seat in his youth
// squad when the senior squad is full, instead of refusing the bid. Runs the
// real migration SQL against PGlite.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { marketYouthLandingSquad } from "./auctionFinalization.js";
import { youthSquadPatch } from "./squads.js";

const id = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const team = id(1);
// Fixed test timeline (AGENTS rule 16): no wall-clock reads.
const T0 = "2031-03-01T12:00:00Z";
const at = (n) => new Date(Date.parse(T0) + n * 60_000).toISOString();
const sql = (name) => readFile(new URL("../../database/" + name, import.meta.url), "utf8");

function definition(source, name) {
  const start = source.indexOf("CREATE OR REPLACE FUNCTION public." + name + "(");
  assert.ok(start >= 0, name);
  const end = source.indexOf("$$;", source.indexOf("$$", source.indexOf("AS $$", start) + 5));
  return source.slice(start, end + 3);
}

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.teams(id uuid PRIMARY KEY, is_ai boolean DEFAULT false, is_bank boolean DEFAULT false, balance bigint DEFAULT 1000000);
    CREATE TABLE public.seasons(id uuid PRIMARY KEY, status text, number integer);
    CREATE TABLE public.riders(id uuid PRIMARY KEY, team_id uuid, pending_team_id uuid, squad text,
      is_academy boolean DEFAULT false, is_retired boolean DEFAULT false, birthdate date);
    CREATE TABLE public.auctions(id uuid PRIMARY KEY, rider_id uuid, current_bidder_id uuid, status text,
      is_youth boolean DEFAULT false, reservation_squad text, created_at timestamptz DEFAULT '2031-03-01T12:00:00Z',
      current_price bigint DEFAULT 0, origin text);
  `);
  const base = await sql("2026-11-24-8034-club-roster-cap.sql");
  for (const name of ["auction_youth_squad_8034", "auction_effective_reservation_squad_8034", "auction_reserved_places_8034"]) {
    await db.exec(definition(base, name));
  }
  const migration = await sql("2026-12-04-9158-market-youth-reservation.sql");
  await db.exec(migration);
  await db.exec(migration); // idempotent
  await db.exec(`
    CREATE TRIGGER enforce_club_opening_bid_cap_8034
    BEFORE INSERT OR UPDATE OF current_bidder_id, status, reservation_squad ON public.auctions
    FOR EACH ROW WHEN (NEW.current_bidder_id IS NOT NULL AND NEW.status IN ('active', 'extended'))
    EXECUTE FUNCTION public.enforce_club_opening_bid_cap_8034();
  `);
  // Season 6 = reference year 2031: born 2014 -> season age 17 (junior),
  // 2010 -> 21 (U23), 2005 -> 26 (no youth squad).
  await db.query("INSERT INTO public.seasons VALUES ($1, 'active', 6)", [id(900)]);
  await db.query("INSERT INTO public.teams(id) VALUES ($1)", [team]);
  return db;
}

async function seed(db, { senior, junior = 0, u23 = 0 }) {
  await db.query(`INSERT INTO public.riders(id, team_id, squad) SELECT gen_random_uuid(), $1, 'senior' FROM generate_series(1, $2::int)`, [team, senior]);
  await db.query(`INSERT INTO public.riders(id, team_id, squad, is_academy) SELECT gen_random_uuid(), $1, 'junior', true FROM generate_series(1, $2::int)`, [team, junior]);
  await db.query(`INSERT INTO public.riders(id, team_id, squad, is_academy) SELECT gen_random_uuid(), $1, 'u23', true FROM generate_series(1, $2::int)`, [team, u23]);
}

async function lead(db, n, birthdate) {
  await db.query("INSERT INTO public.riders(id, squad, birthdate) VALUES ($1, 'junior', $2)", [id(100 + n), birthdate]);
  await db.query("INSERT INTO public.auctions(id, rider_id, current_bidder_id, status, created_at) VALUES ($1, $2, $3, 'active', $4)",
    [id(200 + n), id(100 + n), team, at(n)]);
  const { rows } = await db.query("SELECT reservation_squad, public.auction_effective_reservation_squad_8034(id) AS effective FROM public.auctions WHERE id = $1", [id(200 + n)]);
  return rows[0];
}

test("#9158: the 8th lead on a free junior uses the junior squad when 23 seniors + 7 leads fill senior", async (t) => {
  const db = await setup(t);
  await seed(db, { senior: 23, junior: 7, u23: 17 });
  for (let n = 1; n <= 7; n += 1) {
    assert.deepEqual(await lead(db, n, "2014-06-15"), { reservation_squad: "senior", effective: "senior" });
  }
  assert.deepEqual(await lead(db, 8, "2014-06-15"), { reservation_squad: "junior", effective: "junior" });
  const { rows } = await db.query("SELECT public.auction_reserved_places_8034($1, 'junior', NULL) AS n", [team]);
  assert.equal(rows[0].n, 1);
});

test("#9158: a U23-aged market rider falls back to U23", async (t) => {
  const db = await setup(t);
  await seed(db, { senior: 30 });
  assert.deepEqual(await lead(db, 1, "2010-06-15"), { reservation_squad: "u23", effective: "u23" });
});

test("#9158: a rider aged 23+ still needs a senior seat", async (t) => {
  const db = await setup(t);
  await seed(db, { senior: 30 });
  await assert.rejects(lead(db, 1, "2005-06-15"), /market_gate_6181:squad_full/);
});

test("#9158: an unknown birthdate gets no youth guess", async (t) => {
  const db = await setup(t);
  await seed(db, { senior: 30 });
  await assert.rejects(lead(db, 1, null), /market_gate_6181:squad_full/);
});

// The real money-and-seat gate (#6181/#2176) runs on INSERT INTO auction_bids
// before the reservation trigger. Prod has market_commitment_6181 = on.
async function installMarketGate(db) {
  const gate = await sql("2026-11-10-2176-transfer-payment-beta-scope.sql");
  await db.exec(`
    CREATE TABLE public.auction_bids(id uuid DEFAULT gen_random_uuid(), auction_id uuid, team_id uuid, amount bigint, bid_time timestamptz);
    CREATE TABLE public.auction_proxy_bids(auction_id uuid, team_id uuid, max_amount bigint);
    CREATE FUNCTION public.market_transport_2176() RETURNS boolean LANGUAGE sql AS 'SELECT true';
    CREATE FUNCTION public.market_beta_mode_2176() RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION public.market_scope_2176(uuid, uuid, text) RETURNS boolean LANGUAGE sql AS 'SELECT true';
    CREATE FUNCTION public.team_market_commitment(uuid, uuid) RETURNS bigint LANGUAGE sql AS 'SELECT 0::bigint';
    CREATE FUNCTION public.market_squad_max() RETURNS integer LANGUAGE sql AS 'SELECT 30';
    CREATE FUNCTION public.team_seat_commitment(p_team_id uuid, p_exclude_auction_id uuid DEFAULT NULL) RETURNS integer
      LANGUAGE sql STABLE SET search_path TO '' AS $$
      SELECT (SELECT count(*)::integer FROM public.riders r
              WHERE (r.team_id = p_team_id OR r.pending_team_id = p_team_id)
                AND coalesce(r.squad, 'senior') = 'senior' AND r.is_retired IS NOT TRUE)
        + public.auction_reserved_places_8034(p_team_id, 'senior', p_exclude_auction_id);
      $$;
  `);
  await db.exec(definition(gate, "market_commitment_6181_bid_gate"));
  await db.exec(await sql("2026-12-04-9158-market-youth-reservation.sql"));
  await db.exec("CREATE TRIGGER trg_market_commitment_6181_bid BEFORE INSERT ON public.auction_bids FOR EACH ROW EXECUTE FUNCTION public.market_commitment_6181_bid_gate();");
}

async function openAuction(db, n, birthdate) {
  await db.query("INSERT INTO public.riders(id, squad, birthdate) VALUES ($1, 'junior', $2)", [id(100 + n), birthdate]);
  await db.query("INSERT INTO public.auctions(id, rider_id, status, created_at) VALUES ($1, $2, 'active', $3)", [id(200 + n), id(100 + n), at(n)]);
}

const placeBid = (db, n) => db.query(
  "INSERT INTO public.auction_bids(auction_id, team_id, amount, bid_time) VALUES ($1, $2, 100, $3)", [id(200 + n), team, at(100 + n)]);

test("#9158: the 8th real bid passes the #6181 market gate and reserves a junior seat", async (t) => {
  const db = await setup(t);
  await installMarketGate(db);
  await seed(db, { senior: 23, junior: 7, u23: 17 });
  for (let n = 1; n <= 8; n += 1) await openAuction(db, n, "2014-06-15");
  for (let n = 1; n <= 8; n += 1) await placeBid(db, n);
  const { rows } = await db.query("SELECT reservation_squad AS r, count(*)::int AS n FROM public.auctions WHERE current_bidder_id = $1 GROUP BY 1 ORDER BY 1", [team]);
  assert.deepEqual(rows, [{ r: "junior", n: 1 }, { r: "senior", n: 7 }]);
});

test("#9158: the #6181 market gate still refuses a full senior squad for a rider aged 23+", async (t) => {
  const db = await setup(t);
  await installMarketGate(db);
  await seed(db, { senior: 30 });
  await openAuction(db, 1, "2005-06-15");
  await assert.rejects(placeBid(db, 1), /market_gate_6181:squad_full/);
});

test("#9158: the #6181 market gate keeps the senior rule for AI teams", async (t) => {
  const db = await setup(t);
  await installMarketGate(db);
  await db.query("UPDATE public.teams SET is_ai = true WHERE id = $1", [team]);
  await seed(db, { senior: 30 });
  await openAuction(db, 1, "2014-06-15");
  await assert.rejects(placeBid(db, 1), /market_gate_6181:squad_full/);
});

// A stand-in with the exact anchors of the installed auto-accept start
// (seat check, rider record, auction insert). The migration patches it.
async function installAutoAcceptStub(db) {
  await db.exec(`
    CREATE FUNCTION public.start_auto_accept_auction_bid(p_buyer_team_id uuid, p_rider uuid, p_max_riders integer)
    RETURNS text LANGUAGE plpgsql SET search_path TO 'public', 'pg_catalog' AS $function$
    DECLARE
      r public.riders;
      v_buyer_count integer;
    BEGIN
      SELECT * INTO r FROM public.riders WHERE id = p_rider;
      v_buyer_count := public.team_seat_commitment(p_buyer_team_id, NULL);
      IF v_buyer_count + 1 > p_max_riders THEN
        RETURN 'squad_full';
      END IF;
      INSERT INTO public.auctions (id, rider_id, current_bidder_id, status, origin, created_at)
      VALUES (gen_random_uuid(), r.id, p_buyer_team_id, 'active', 'auto_accept', '2031-03-01T13:00:00Z');
      RETURN 'started';
    END;
    $function$;
  `);
  const migration = await sql("2026-12-04-9158-market-youth-reservation.sql");
  await db.exec(migration);
  await db.exec(migration); // idempotent: patched once
}

const autoAccept = async (db, n, birthdate) => {
  await db.query("INSERT INTO public.riders(id, squad, birthdate) VALUES ($1, 'junior', $2)", [id(300 + n), birthdate]);
  const { rows } = await db.query("SELECT public.start_auto_accept_auction_bid($1, $2, 30) AS status", [team, id(300 + n)]);
  return rows[0].status;
};

test("#9158: an auto-accept start on a young rider uses his youth squad when senior is full", async (t) => {
  const db = await setup(t);
  await installMarketGate(db);
  await installAutoAcceptStub(db);
  await seed(db, { senior: 30 });
  assert.equal(await autoAccept(db, 1, "2014-06-15"), "started");
  const { rows } = await db.query("SELECT reservation_squad FROM public.auctions WHERE rider_id = $1", [id(301)]);
  assert.equal(rows[0].reservation_squad, "junior");
  const { rows: defs } = await db.query("SELECT pg_get_functiondef('public.start_auto_accept_auction_bid(uuid,uuid,integer)'::regprocedure) AS d");
  assert.equal(defs[0].d.split("market_youth_seat_available_9158").length - 1, 1);
});

test("#9158: an auto-accept start still needs a senior seat for a rider aged 23+", async (t) => {
  const db = await setup(t);
  await installMarketGate(db);
  await installAutoAcceptStub(db);
  await seed(db, { senior: 30 });
  assert.equal(await autoAccept(db, 1, "2005-06-15"), "squad_full");
});

test("#9158: an AI or bank lead drops a youth reservation it would inherit", async (t) => {
  const db = await setup(t);
  await seed(db, { senior: 30 });
  await lead(db, 1, "2014-06-15");
  const ai = id(2);
  await db.query("INSERT INTO public.teams(id, is_ai) VALUES ($1, true)", [ai]);
  await db.query("UPDATE public.auctions SET current_bidder_id = $1 WHERE id = $2", [ai, id(201)]);
  const { rows } = await db.query("SELECT reservation_squad FROM public.auctions WHERE id = $1", [id(201)]);
  assert.equal(rows[0].reservation_squad, null);
});

// With 30 per squad and 60 per club, a full senior squad plus a full youth
// squad is already a full club, so the club test below covers that case.

test("#9158: the club cap of 60 still applies", async (t) => {
  const db = await setup(t);
  await seed(db, { senior: 30, junior: 10, u23: 20 });
  await assert.rejects(lead(db, 1, "2014-06-15"), /club_roster_full/);
});

test("#9158: a youth auction keeps its own fallback unchanged", async (t) => {
  const db = await setup(t);
  await seed(db, { senior: 30 });
  await db.query("INSERT INTO public.riders(id, squad, birthdate) VALUES ($1, 'junior', '2005-06-15')", [id(150)]);
  await db.query("INSERT INTO public.auctions(id, rider_id, current_bidder_id, status, is_youth) VALUES ($1, $2, $3, 'active', true)", [id(250), id(150), team]);
  const { rows } = await db.query("SELECT reservation_squad FROM public.auctions WHERE id = $1", [id(250)]);
  assert.equal(rows[0].reservation_squad, "u23");
});

test("#9158: only the winner's own youth reservation sends the rider to a youth squad", () => {
  assert.equal(marketYouthLandingSquad({ is_youth: false, current_bidder_id: team, reservation_squad: "junior" }, team), "junior");
  assert.equal(marketYouthLandingSquad({ is_youth: false, current_bidder_id: team, reservation_squad: "u23" }, team), "u23");
  assert.equal(marketYouthLandingSquad({ is_youth: false, current_bidder_id: team, reservation_squad: "senior" }, team), null);
  assert.equal(marketYouthLandingSquad({ is_youth: false, current_bidder_id: team, reservation_squad: null }, team), null);
  assert.equal(marketYouthLandingSquad({ is_youth: false, current_bidder_id: id(2), reservation_squad: "junior" }, team), null);
  assert.equal(marketYouthLandingSquad({ is_youth: true, current_bidder_id: team, reservation_squad: "junior" }, team), null);
});

test("#9158: a youth landing writes both squad fields", () => {
  assert.deepEqual(youthSquadPatch("junior"), { squad: "junior", is_academy: true });
  assert.deepEqual(youthSquadPatch("u23"), { squad: "u23", is_academy: true });
  assert.throws(() => youthSquadPatch("senior"));
});
