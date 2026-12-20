// #9409 · Admin-saldojustering mod en RIGTIG Postgres (PGlite).
//
// Rutetesten (transferAmountOverflow9409.routes.test.js) bruger en attrap for databasen. Her koerer den
// RIGTIGE handler for POST /admin/adjust-balance fra api.js mod Postgres gennem en lille
// PostgREST-oversaetter, og saldoen flyttes af migrationens egen increment_balance_with_audit
// (database/2026-05-26-backend-message-codes.sql). Kolonnetyperne er som i prod: teams.balance og
// finance_transactions.amount/before_balance/after_balance er bigint.
// Proeven viser:
//   1. En gyldig positiv og en gyldig negativ justering aendrer saldoen og skriver audit (finance
//      og admin_log) med det samme heltal.
//   2. Et beloeb over graensen, en ny saldo over graensen og et beloeb med decimaler aendrer intet.
// Holdet er et alias, ingen prod-data.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

import { MAX_MONEY_AMOUNT } from "./moneyAmount.js";

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const TEAM = id(1);
const SEASON = id(10);
const ADMIN = { id: id(99) };
const START_BALANCE = 800_000;

let db;

// PostgREST-filtre (?id=eq.x) -> WHERE. Kun eq bruges af ruten.
function where(url) {
  const parts = [];
  const values = [];
  for (const [key, raw] of url.searchParams) {
    if (key === "select" || key === "columns") continue;
    assert.ok(raw.startsWith("eq."), `kun eq-filtre er oversat, fik ${key}=${raw}`);
    values.push(raw.slice(3));
    parts.push(`${key} = $${values.length}`);
  }
  return { sql: parts.length ? ` WHERE ${parts.join(" AND ")}` : "", values };
}

// int8 kan komme tilbage som BigInt; JSON kan ikke baere det.
const plain = (rows) => JSON.parse(JSON.stringify(rows, (_, v) => (typeof v === "bigint" ? Number(v) : v)));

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
  const table = url.pathname.replace("/rest/v1/", "");
  try {
    if (req.method === "GET" && (table === "teams" || table === "seasons")) {
      const filter = where(url);
      const columns = url.searchParams.get("select") || "*";
      const { rows } = await db.query(`SELECT ${columns} FROM ${table}${filter.sql}`, filter.values);
      if (!wantsObject) return send(200, plain(rows));
      if (rows.length !== 1) return send(406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" });
      return send(200, plain(rows)[0]);
    }
    if (req.method === "POST" && table === "rpc/increment_balance_with_audit") {
      const { rows } = await db.query("SELECT increment_balance_with_audit($1, $2, $3) AS result", [
        body.p_team_id, body.p_delta, body.p_finance_payload,
      ]);
      return send(200, plain(rows)[0].result);
    }
    if (req.method === "POST" && table === "admin_log") {
      const row = Array.isArray(body) ? body[0] : body;
      await db.query(
        "INSERT INTO admin_log (admin_user_id, action_type, description, target_team_id, meta) VALUES ($1, $2, $3, $4, $5)",
        [row.admin_user_id, row.action_type, row.description, row.target_team_id, row.meta],
      );
      return send(201);
    }
  } catch (error) {
    return send(400, { code: error.code ?? "XX000", message: error.message });
  }
  return send(404, { message: `uventet ${req.method} ${url.pathname}` });
});

let router;

before(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE service_role;
    CREATE ROLE authenticated;
    CREATE TABLE seasons (id uuid PRIMARY KEY, status text);
    CREATE TABLE teams (id uuid PRIMARY KEY, name text, balance bigint DEFAULT 500000);
    CREATE TABLE finance_transactions (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      team_id uuid, type text, amount bigint NOT NULL, description text, season_id uuid, race_id uuid,
      related_loan_id uuid, actor_type text, actor_id uuid, source_path text, reason_code text,
      before_balance bigint, after_balance bigint, related_entity_type text, related_entity_id uuid,
      idempotency_key text UNIQUE, metadata jsonb, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE admin_log (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      admin_user_id uuid, action_type text, description text, target_team_id uuid, target_rider_id uuid,
      meta jsonb, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE notifications (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY); -- migrationen tilfoejer en kolonne her
    INSERT INTO seasons VALUES ('${SEASON}', 'active');
  `);
  await db.exec(await readFile(new URL("../../database/2026-05-26-backend-message-codes.sql", import.meta.url), "utf8"));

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
  await db.exec("DELETE FROM finance_transactions; DELETE FROM admin_log; DELETE FROM teams;");
  await db.query("INSERT INTO teams (id, name, balance) VALUES ($1, 'Hold A', $2)", [TEAM, START_BALANCE]);
});

async function adjust(body) {
  const layer = router.stack.find((l) => l.route?.path === "/admin/adjust-balance" && l.route.methods.post);
  assert.ok(layer, "POST /admin/adjust-balance findes ikke paa routeren");
  const res = {
    code: 200, body: null,
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
    set() { return this; },
  };
  // Selve handleren; adgang (requireAdmin) og rate-limit er ikke det, der proeves her.
  await layer.route.stack.at(-1).handle({ user: ADMIN, body: { team_id: TEAM, ...body }, params: {}, headers: {}, query: {} }, res);
  return res;
}

async function snapshot() {
  const { rows: [team] } = await db.query("SELECT balance FROM teams WHERE id = $1", [TEAM]);
  const { rows: finance } = await db.query(
    "SELECT type, amount, before_balance, after_balance, actor_type, actor_id, season_id, source_path FROM finance_transactions ORDER BY id",
  );
  const { rows: log } = await db.query("SELECT admin_user_id, target_team_id, description, meta FROM admin_log ORDER BY id");
  return plain({ balance: team.balance, finance, log });
}

test("gyldig positiv justering: 200, saldoen stiger og audit skrives med heltallet", async () => {
  const res = await adjust({ amount: 250_000, reason: "Kompensation" });
  assert.equal(res.code, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body, { success: true });

  const after = await snapshot();
  assert.equal(after.balance, START_BALANCE + 250_000);
  assert.deepEqual(after.finance, [{
    type: "admin_adjustment", amount: 250_000,
    before_balance: START_BALANCE, after_balance: START_BALANCE + 250_000,
    actor_type: "admin", actor_id: ADMIN.id, season_id: SEASON, source_path: "api.admin.adjustBalance",
  }]);
  assert.equal(after.log.length, 1);
  assert.equal(after.log[0].target_team_id, TEAM);
  assert.equal(after.log[0].description, "Balance justeret med 250000 CZ$: Kompensation");
  assert.deepEqual(after.log[0].meta, { amount: 250_000, reason: "Kompensation" });
});

test("gyldig negativ justering som tekst: 200, saldoen falder og audit skrives med heltallet", async () => {
  const res = await adjust({ amount: "-300000", reason: "Fejlbetaling" });
  assert.equal(res.code, 200, JSON.stringify(res.body));

  const after = await snapshot();
  assert.equal(after.balance, START_BALANCE - 300_000);
  assert.equal(after.finance.length, 1);
  assert.equal(after.finance[0].amount, -300_000);
  assert.equal(after.finance[0].before_balance, START_BALANCE);
  assert.equal(after.finance[0].after_balance, START_BALANCE - 300_000);
  assert.deepEqual(after.log[0].meta, { amount: -300_000, reason: "Fejlbetaling" });
});

test("beloeb over graensen, ny saldo over graensen og decimaler aendrer intet i databasen", async () => {
  const before = await snapshot();
  const cases = [
    [{ amount: 5_000_000_000 }, "amount_too_large"],
    [{ amount: -5_000_000_000 }, "amount_too_large"],
    [{ amount: 1e20 }, "amount_too_large"], // ville ogsaa sprenge bigint i databasen
    [{ amount: MAX_MONEY_AMOUNT }, "amount_too_large"], // beloebet er gyldigt, men den nye saldo er over graensen
    [{ amount: 1.5 }, null],
    [{ amount: "1e5" }, null], // parseInt gjorde det tidligere til 1
  ];
  for (const [body, errorCode] of cases) {
    const res = await adjust(body);
    assert.equal(res.code, 400, `${JSON.stringify(body)}: fik ${res.code} ${JSON.stringify(res.body)}`);
    if (errorCode) assert.equal(res.body.errorCode, errorCode, JSON.stringify(body));
    else assert.equal(res.body.error, "amount skal være et helt tal", JSON.stringify(body));
    assert.deepEqual(await snapshot(), before, `${JSON.stringify(body)}: databasen maa ikke aendres`);
  }

  // Et beloeb lige under graensen for den nye saldo gaar igennem bagefter.
  const ok = await adjust({ amount: MAX_MONEY_AMOUNT - START_BALANCE });
  assert.equal(ok.code, 200, JSON.stringify(ok.body));
  assert.equal((await snapshot()).balance, MAX_MONEY_AMOUNT);
});
