// #9409 (Sentry CYCLINGZONE-BZ) · Tilbud og modbud mod en RIGTIG Postgres (PGlite).
//
// Daekker modbud, nyt bud og oprettelse af et nyt tilbud (POST /transfers/offer).
// Rutetesten ved siden af (transferAmountOverflow9409.routes.test.js) bruger en attrap, der selv
// afgoer, hvad databasen ville svare. Her er det Postgres, der afgoer det: transfer_offers har de
// samme integer-kolonner som i database/schema.sql, og de RIGTIGE handlere fra api.js skriver til
// den gennem en lille PostgREST-oversaetter. Proeven viser tre ting, attrappen ikke kan:
//   1. Et for stort beloeb aendrer ingen gemte data (hele raekken sammenlignes foer og efter).
//   2. Et beloeb lige paa graensen gaar igennem og staar i databasen bagefter.
//   3. Et nyt forsoeg efter en afvisning virker (afvisningen efterlader intet halvt skrevet).
// Hold og ryttere er aliaser, ingen prod-data.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

import { SCHEMA as marketSchema } from "./__fixtures__/autoAccept2176Schema.js";
import { MAX_MONEY_AMOUNT } from "./moneyAmount.js";

const SENTRY_AMOUNT = 5_000_000_000;
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const TEAM = { id: id(1), name: "Hold A", transfer_frozen: false };
const OTHER_TEAM = id(2);
const USER = { id: id(99) };
const RIDER = { id: id(500), firstname: "Viggo", lastname: "Lindberg", team_id: null, market_value: 400_000 };
const OFFER = id(700);
const RICH_BALANCE = 5_000_000_000; // saldoen maa ikke vaere det, der afviser beloebet paa graensen

let db;
const otherWrites = []; // skrivninger til andre tabeller end transfer_offers (notifikationer m.m.)

// PostgREST-filtre (?id=eq.x&status=eq.y) -> WHERE. Kun eq bruges af de to ruter.
function where(url, firstParam = 1) {
  const parts = [];
  const values = [];
  for (const [key, raw] of url.searchParams) {
    if (key === "select" || key === "order" || key === "limit" || key === "columns") continue;
    assert.ok(raw.startsWith("eq."), `kun eq-filtre er oversat, fik ${key}=${raw}`);
    values.push(raw.slice(3));
    parts.push(`${key} = $${firstParam + values.length - 1}`);
  }
  return { sql: parts.length ? ` WHERE ${parts.join(" AND ")}` : "", values };
}

async function offersRequest(req, url, body) {
  if (req.method === "GET") {
    const filter = where(url);
    const { rows } = await db.query(`SELECT * FROM transfer_offers${filter.sql}`, filter.values);
    return rows.map((row) => ({ ...row, rider: { ...RIDER } })); // select-embed rider:rider_id(...)
  }
  if (req.method === "PATCH") {
    const columns = Object.keys(body);
    const filter = where(url, columns.length + 1);
    const set = columns.map((column, i) => `${column} = $${i + 1}`).join(", ");
    const { rows } = await db.query(`UPDATE transfer_offers SET ${set}${filter.sql} RETURNING *`, [...Object.values(body), ...filter.values]);
    return rows;
  }
  if (req.method === "POST") {
    const row = Array.isArray(body) ? body[0] : body;
    const columns = Object.keys(row);
    const { rows } = await db.query(
      `INSERT INTO transfer_offers (${columns.join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING *`,
      Object.values(row),
    );
    return rows;
  }
  throw new Error(`uventet ${req.method} paa transfer_offers`);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
  const send = (code, payload) => {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(payload === undefined ? "" : JSON.stringify(payload));
  };
  const wantsObject = String(req.headers.accept ?? "").includes("vnd.pgrst.object");
  const noRow = () => send(406, { code: "PGRST116", details: "The result contains 0 rows", message: "JSON object requested, multiple (or no) rows returned" });

  if (url.pathname.endsWith("/transfer_offers")) {
    try {
      const rows = await offersRequest(req, url, body);
      if (!wantsObject) return send(200, rows);
      return rows.length === 1 ? send(200, rows[0]) : noRow();
    } catch (error) {
      // Postgres' egen fejl, i PostgREST's form (22003 ved et tal uden for integer).
      return send(400, { code: error.code ?? "XX000", message: error.message });
    }
  }
  if (url.pathname.endsWith("/auctions") && url.searchParams.has("id")) {
    const auction = url.searchParams.get("id").slice(3);
    if (req.method === "PATCH") {
      await db.query("UPDATE auctions SET current_price=$2,current_bidder_id=$3 WHERE id=$1 AND current_price<$2",
        [auction, body.current_price, body.current_bidder_id]);
      return send(200, []);
    }
    const { rows } = await db.query("SELECT * FROM auctions WHERE id=$1", [auction]);
    if (rows[0]) rows[0].rider = RIDER;
    return send(200, wantsObject ? rows[0] : rows);
  }
  if (url.pathname.endsWith("/rpc/market_leading_auctions_8034")) {
    return send(200, (await db.query("SELECT id, current_price FROM auctions WHERE current_bidder_id=$1 AND status IN ('active','extended')",
      [body.p_team])).rows);
  }
  if (req.method === "POST" && url.pathname.endsWith("/auction_bids")) {
    await db.query("INSERT INTO auction_bids(auction_id,team_id,amount,bid_time) VALUES ($1,$2,$3,$4)",
      [body.auction_id, body.team_id, body.amount, body.bid_time]);
    return send(201, []);
  }
  if (req.method === "POST" && url.pathname.endsWith("/auction_proxy_bids")) {
    await db.query("INSERT INTO auction_proxy_bids(auction_id,team_id,max_amount) VALUES ($1,$2,$3)",
      [body.auction_id, body.team_id, body.max_amount]);
    return send(201, []);
  }
  if (req.method === "POST" && url.pathname.endsWith("/swap_offers")) {
    const { rows } = await db.query(`INSERT INTO swap_offers(offered_rider_id,requested_rider_id,status,cash_adjustment)
      VALUES ($1,$2,$3,$4) RETURNING *`, [body.offered_rider_id, body.requested_rider_id, body.status, body.cash_adjustment]);
    return send(201, rows[0]);
  }
  // Nyt tilbud slaar rytteren op: han ejes af det andet hold.
  if (url.pathname.endsWith("/riders") && req.method === "GET" && wantsObject) {
    if (url.searchParams.get("id") === "eq." + id(501)) return send(200, { ...RIDER, id: id(501), team_id: TEAM.id });
    return send(200, { ...RIDER, team_id: OTHER_TEAM, pending_team_id: null, is_retired: false });
  }
  // Holdopslag: modpartens ejer (notifikation) og koeberens saldo (raad-tjek ved nyt tilbud).
  if (url.pathname.endsWith("/teams") && req.method === "GET") {
    const owner = { id: url.searchParams.get("id")?.slice(3), user_id: id(98), name: "Hold B", balance: RICH_BALANCE, division: 3, is_ai: false, is_bank: false };
    if (buyerBalance !== undefined && owner.id === TEAM.id) owner.balance = buyerBalance;
    return send(200, wantsObject ? owner : [owner]);
  }
  // Alt andet (flag, markedspause, notifikationer): tom database, som i rutetesten.
  if (req.method === "GET" || req.method === "HEAD") return wantsObject ? noRow() : send(200, []);
  otherWrites.push({ method: req.method, path: url.pathname });
  return send(200, []);
});

let router, buyerBalance;

before(async () => {
  const schema = await readFile(new URL("../../database/schema.sql", import.meta.url), "utf8");
  // Proeven giver kun mening, saa laenge kolonnerne er integer. Bliver de bredere, skal graensen genbesoeges.
  assert.match(schema, /CREATE TABLE transfer_offers \([^;]*\boffer_amount INTEGER NOT NULL,[^;]*\bcounter_amount INTEGER,/);
  db = new PGlite();
  await db.exec(marketSchema + "ALTER TABLE swap_offers ADD cash_adjustment integer;");
  await db.exec(`
    CREATE TABLE transfer_offers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), listing_id uuid, rider_id uuid, buyer_team_id uuid NOT NULL, seller_team_id uuid,
      offer_amount INTEGER NOT NULL, counter_amount INTEGER, status text DEFAULT 'pending', message text,
      round integer DEFAULT 1, buyer_confirmed boolean NOT NULL DEFAULT false, seller_confirmed boolean NOT NULL DEFAULT false,
      updated_at timestamptz DEFAULT '2026-12-16T10:00:00Z');`);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.SUPABASE_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.SUPABASE_SERVICE_KEY = "test-service-key";
  ({ default: router } = await import("../routes/api.js"));
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

beforeEach(async () => {
  buyerBalance = undefined;
  otherWrites.length = 0;
  await db.exec("DELETE FROM transfer_offers");
});

async function patchOffer(body) {
  const layer = router.stack.find((l) => l.route?.path === "/transfers/offers/:id" && l.route.methods.patch);
  const res = {
    code: 200, body: null,
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
    set() { return this; },
  };
  await layer.route.stack.at(-1).handle({ team: { ...TEAM }, user: USER, body, params: { id: OFFER }, headers: {}, query: {} }, res);
  return res;
}

const stored = async () => (await db.query("SELECT * FROM transfer_offers WHERE id = $1", [OFFER])).rows[0];

// Modbud: holdet er saelger paa et aabent tilbud. Nyt bud: holdet er koeber paa et modbud.
const CASES = [
  {
    action: "counter",
    seed: { buyer: OTHER_TEAM, seller: TEAM.id, offer: 300_000, counter: null, status: "pending" },
    after: (amount) => ({ status: "countered", counter_amount: amount, offer_amount: 300_000, round: 2 }),
  },
  {
    action: "new_offer",
    seed: { buyer: TEAM.id, seller: OTHER_TEAM, offer: 300_000, counter: 350_000, status: "countered" },
    after: (amount) => ({ status: "pending", counter_amount: null, offer_amount: amount, round: 2 }),
  },
];

async function seed({ buyer, seller, offer, counter, status }) {
  await db.query(
    `INSERT INTO transfer_offers (id, rider_id, buyer_team_id, seller_team_id, offer_amount, counter_amount, status, message)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'foerste besked')`,
    [OFFER, RIDER.id, buyer, seller, offer, counter, status],
  );
}

function assertStored(row, expected, label) {
  for (const [column, value] of Object.entries(expected)) assert.equal(row[column], value, `${label}: ${column}`);
}

test("kontrol: databasen afviser selv et tal uden for integer med 22003", async () => {
  await seed(CASES[0].seed);
  await assert.rejects(
    () => db.query("UPDATE transfer_offers SET counter_amount = $1 WHERE id = $2", [SENTRY_AMOUNT, OFFER]),
    (error) => error.code === "22003",
  );
});

for (const { action, seed: seedRow, after: expectedAfter } of CASES) {
  test(`${action}: et for stort beloeb giver 400 og aendrer ingen gemte data`, async () => {
    await seed(seedRow);
    const before = await stored();
    for (const amount of [SENTRY_AMOUNT, String(SENTRY_AMOUNT), 2_147_483_648, MAX_MONEY_AMOUNT + 1]) {
      const res = await patchOffer({ action, counter_amount: amount, message: "ny besked" });
      assert.equal(res.code, 400, `${amount}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.errorCode, "amount_too_large");
      assert.deepEqual(await stored(), before, `${amount}: raekken skal vaere uaendret`);
    }
    assert.deepEqual(otherWrites, [], "ingen notifikation eller anden skrivning");
  });

  test(`${action}: beloebet lige paa graensen gaar igennem og staar i databasen`, async () => {
    await seed(seedRow);
    const res = await patchOffer({ action, counter_amount: MAX_MONEY_AMOUNT });
    assert.equal(res.code, 200, JSON.stringify(res.body));
    assert.equal(res.body.success, true);
    assertStored(await stored(), expectedAfter(MAX_MONEY_AMOUNT), "graensen");
  });

  test(`${action}: et nyt forsoeg efter en afvisning virker`, async () => {
    await seed(seedRow);
    const rejected = await patchOffer({ action, counter_amount: SENTRY_AMOUNT });
    assert.equal(rejected.code, 400);
    const retry = await patchOffer({ action, counter_amount: "320000", message: "rettet" });
    assert.equal(retry.code, 200, JSON.stringify(retry.body));
    const row = await stored();
    assertStored(row, expectedAfter(320_000), "nyt forsoeg");
    assert.equal(row.message, "rettet");
  });
}

// ── Nyt tilbud (POST /transfers/offer) ─────────────────────────────────────────

async function postOffer(body, team = TEAM, path = "/transfers/offer", method = "post", resourceId) {
  buyerBalance = team.balance;
  const layer = router.stack.find((l) => l.route?.path === path && l.route.methods[method]);
  const res = {
    code: 200, body: null,
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
    set() { return this; },
  };
  await layer.route.stack.at(-1).handle({ team: { balance: RICH_BALANCE, ...team }, user: USER, body, params: { id: resourceId }, headers: {}, query: {} }, res);
  return res;
}
const allOffers = async () => (await db.query("SELECT offer_amount, status, round, buyer_team_id, seller_team_id FROM transfer_offers")).rows;

test("#9670: marked buyer can bid, raise a proxy and offer a paid swap up to the available balance", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2031-02-01T10:00:00Z") });
  const marked = { ...TEAM, transfer_frozen: true, balance: 50_000 };
  const auction = id(710);
  await db.query(`INSERT INTO auctions(id,rider_id,seller_team_id,calculated_end,current_price,created_at)
    VALUES ($1,$2,$3,'2031-02-02T10:00:00Z',1000,'2031-02-01T09:00:00Z'),
    ($4,$5,$3,'2031-02-02T10:00:00Z',5000,'2031-02-01T09:00:00Z')`,
  [auction, RIDER.id, OTHER_TEAM, id(711), id(512)]);
  await db.query("UPDATE auctions SET current_bidder_id=$1 WHERE id=$2", [TEAM.id, id(711)]);
  const bid = amount => postOffer({ amount }, marked, "/auctions/:id/bid", "post", auction);
  const proxy = max_amount => postOffer({ max_amount }, marked, "/auctions/:id/proxy", "patch", auction);
  assert.equal((await bid(45_001)).body.errorCode, "insufficient_balance_after_bids");
  assert.equal((await bid(12_000)).body.success, true);
  assert.equal((await proxy(45_001)).body.errorCode, "insufficient_balance_after_proxy");
  assert.equal((await proxy(45_000)).code, 200);
  assert.deepEqual((await db.query("SELECT amount FROM auction_bids")).rows, [{ amount: 12_000 }]);
  assert.deepEqual((await db.query("SELECT max_amount FROM auction_proxy_bids")).rows, [{ max_amount: 45_000 }]);
  await db.exec("TRUNCATE auction_bids, auction_proxy_bids, auctions");

  const swap = cash_adjustment => postOffer({ offered_rider_id: id(501), requested_rider_id: RIDER.id,
    cash_adjustment }, marked, "/transfers/swaps");
  assert.equal((await swap(50_001)).body.errorCode, "cannot_afford_cash_adjustment");
  assert.equal((await swap(50_000)).code, 201);
  assert.deepEqual((await db.query("SELECT cash_adjustment FROM swap_offers")).rows, [{ cash_adjustment: 50_000 }]);
  // Også uden egen betaling, og når holdet selv beder om penge (ejer 23/12).
  for (const cash of [0, -100]) {
    await db.exec("TRUNCATE swap_offers");
    const res = await swap(cash);
    assert.equal(res.code, 201, JSON.stringify(res.body));
    assert.deepEqual((await db.query("SELECT cash_adjustment FROM swap_offers")).rows, [{ cash_adjustment: cash }]);
  }
});

test("#9670: debt markers do not block acquiring or listing a rider, borrowing keeps its own restriction", async () => {
  const marked = { ...TEAM, transfer_frozen: true, debt_breach_streak: 1, emergency_loan_streak: 2 };
  const loan = await postOffer({}, marked, "/finance/loans");
  assert.deepEqual([loan.code, loan.body.errorCode], [403, "team_transfer_frozen"]);
  const listed = await postOffer({ rider_id: id(501), asking_price: 1000 }, marked, "/transfers");
  assert.ok(listed.code < 300, JSON.stringify(listed.body));
  assert.equal(otherWrites.filter(({ method, path }) => method === "POST" && path.endsWith("/transfer_listings")).length, 1);
  const notHis = await postOffer({ rider_id: RIDER.id, asking_price: 1000 }, marked, "/transfers");
  assert.equal(notHis.body.errorCode, "rider_not_owned");
  const denied = await postOffer({ rider_id: RIDER.id, offer_amount: 1200 }, { ...marked, balance: 1199 });
  assert.equal(denied.body.errorCode, "cannot_afford_offer");
  const offered = await postOffer({ rider_id: RIDER.id, offer_amount: 1200 }, { ...marked, balance: 1200 });
  assert.equal(offered.code, 201);
  assert.deepEqual(await allOffers(), [{ offer_amount: 1200, status: "pending", round: 1, buyer_team_id: TEAM.id, seller_team_id: OTHER_TEAM }]);
});

test("#9670: a frozen account with a debt marker still cannot buy or list", async () => {
  const frozen = { ...TEAM, transfer_frozen: true, is_frozen: true, balance: 50_000 };
  const trades = [
    [{ amount: 12_000 }, "/auctions/:id/bid", "post"],
    [{ max_amount: 12_000 }, "/auctions/:id/proxy", "patch"],
    [{ rider_id: RIDER.id, offer_amount: 1200 }, "/transfers/offer", "post"],
    [{ offered_rider_id: id(501), requested_rider_id: RIDER.id, cash_adjustment: 1200 }, "/transfers/swaps", "post"],
    [{ offered_rider_id: id(501), requested_rider_id: RIDER.id }, "/transfers/swaps", "post"],
    [{}, "/transfers/:id/auto-accept", "post"],
    [{ rider_id: id(501), asking_price: 1000 }, "/transfers", "post"],
  ];
  for (const [body, path, method] of trades) {
    const res = await postOffer(body, frozen, path, method, id(710));
    assert.deepEqual([path, res.code, res.body?.errorCode], [path, 403, "team_account_paused"]);
  }
  assert.deepEqual(await allOffers(), []);
  assert.deepEqual(otherWrites, []);
});

test("nyt tilbud: et for stort eller skaevt beloeb giver 400 og opretter ingen raekke", async () => {
  for (const amount of [SENTRY_AMOUNT, 2_147_483_648, MAX_MONEY_AMOUNT + 1, "5.7"]) {
    const res = await postOffer({ rider_id: RIDER.id, offer_amount: amount });
    assert.equal(res.code, 400, `${amount}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.errorCode, amount === "5.7" ? "invalid_offer_amount" : "amount_too_large");
    assert.deepEqual(await allOffers(), [], `${amount}: ingen raekke maa oprettes`);
  }
  assert.deepEqual(otherWrites, [], "ingen notifikation eller anden skrivning");
});

test("nyt tilbud: et nyt forsoeg efter en afvisning opretter praecis een raekke", async () => {
  assert.equal((await postOffer({ rider_id: RIDER.id, offer_amount: SENTRY_AMOUNT })).code, 400);
  const retry = await postOffer({ rider_id: RIDER.id, offer_amount: 320_000 });
  assert.equal(retry.code, 201, JSON.stringify(retry.body));
  assert.deepEqual(await allOffers(), [{ offer_amount: 320_000, status: "pending", round: 1, buyer_team_id: TEAM.id, seller_team_id: OTHER_TEAM }]);
});

test("nyt tilbud: beloebet lige paa graensen bliver gemt", async () => {
  const res = await postOffer({ rider_id: RIDER.id, offer_amount: MAX_MONEY_AMOUNT });
  assert.equal(res.code, 201, JSON.stringify(res.body));
  assert.equal((await allOffers())[0].offer_amount, MAX_MONEY_AMOUNT);
});
