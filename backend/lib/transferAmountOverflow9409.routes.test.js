// #9409 (Sentry CYCLINGZONE-BZ) · Adfaerdsproeve: et beloeb over databasens graense giver 400, aldrig 500.
//
// Prod-fejlen: PATCH /api/transfers/offers/:id med counter_amount = 5.000.000.000 blev skrevet raat
// til en integer-kolonne. Postgres svarede 22003 ("out of range for type integer"), og ruten gav en
// uhaandteret 500.
//
// De RIGTIGE handlere fra api.js koeres her mod en lille PostgREST-lignende server paa localhost
// (samme teknik som saleEscrowFlag6181.behavior.test.js). Serveren svarer som prod-databasen gjorde:
// enhver skrivning af et beloeb over int4-maks giver fejl 22003. Hver proeve viser derfor baade, at
// svaret er 400 med errorCode, og at ingen skrivning naaede databasen.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { MAX_MONEY_AMOUNT } from "./moneyAmount.js";

const SENTRY_AMOUNT = 5_000_000_000;
const INT4_MAX = 2_147_483_647;
const TEAM = { id: "00000000-0000-0000-0000-000000000001", name: "Hold A", transfer_frozen: false };
const USER = { id: "00000000-0000-0000-0000-0000000000aa" };

const writes = []; // hver skrivning, der naaede "databasen"
const reads = [];
// Raekker, "databasen" svarer med ved laesning, pr. tabel. Tom = ingen raekker.
const tableRows = new Map();

function hasOverflow(value) {
  if (typeof value === "number") return Math.abs(value) > INT4_MAX;
  if (Array.isArray(value)) return value.some(hasOverflow);
  if (value && typeof value === "object") return Object.values(value).some(hasOverflow);
  return false;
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
  if (req.method === "GET" || req.method === "HEAD") {
    reads.push(url.pathname);
    const wantsObject = String(req.headers.accept ?? "").includes("vnd.pgrst.object");
    const rows = tableRows.get(url.pathname.split("/").pop());
    if (rows) return send(200, wantsObject ? rows[0] : rows);
    return wantsObject
      ? send(406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" })
      : send(200, []);
  }
  writes.push({ method: req.method, path: url.pathname, body });
  if (hasOverflow(body)) {
    // Praecis det prod svarede i CYCLINGZONE-BZ.
    return send(400, { code: "22003", message: `value "${SENTRY_AMOUNT}" is out of range for type integer` });
  }
  return send(200, []);
});

let router;

before(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.SUPABASE_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.SUPABASE_SERVICE_KEY = "test-service-key";
  ({ default: router } = await import("../routes/api.js"));
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  writes.length = 0;
  reads.length = 0;
  tableRows.clear();
});

function routeHandler(method, path) {
  const layer = router.stack.find((l) => l.route?.path === path && l.route.methods[method]);
  assert.ok(layer, `${method} ${path} findes ikke paa routeren`);
  return layer.route.stack.at(-1).handle; // selve handleren; adgang og rate-limit er ikke det, der proeves her
}

async function call(method, path, { body = {}, params = {} } = {}) {
  const res = {
    code: 200, body: null,
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
    set() { return this; },
  };
  await routeHandler(method, path)({ team: { ...TEAM }, user: USER, body, params, headers: {}, query: {} }, res);
  return res;
}

function assertTooLarge(res, label) {
  assert.equal(res.code, 400, `${label}: status skal vaere 400, fik ${res.code} ${JSON.stringify(res.body)}`);
  assert.equal(res.body.errorCode, "amount_too_large", `${label}: errorCode`);
  assert.deepEqual(res.body.errorParams, { max: MAX_MONEY_AMOUNT }, `${label}: errorParams`);
  assert.match(res.body.error, /^The amount is too large\. The maximum is 2,000,000,000 CZ\$$/, `${label}: engelsk besked`);
  assert.deepEqual(writes, [], `${label}: ingen skrivning maa naa databasen`);
}

function assertInvalid(res, errorCode, label) {
  assert.equal(res.code, 400, `${label}: status skal vaere 400, fik ${res.code} ${JSON.stringify(res.body)}`);
  assert.equal(res.body.errorCode, errorCode, `${label}: errorCode`);
  assert.deepEqual(writes, [], `${label}: ingen skrivning maa naa databasen`);
}

const OFFER = "00000000-0000-0000-0000-0000000000f1";
const RIDER = "00000000-0000-0000-0000-0000000000r1";

// ── De fire steder fra Sentry-fejlen ───────────────────────────────────────────

for (const action of ["counter", "new_offer"]) {
  test(`PATCH /transfers/offers/:id "${action}" med 5000000000 giver 400 amount_too_large`, async () => {
    for (const amount of [SENTRY_AMOUNT, String(SENTRY_AMOUNT), INT4_MAX + 1, MAX_MONEY_AMOUNT + 1]) {
      writes.length = 0;
      const res = await call("patch", "/transfers/offers/:id", { params: { id: OFFER }, body: { action, counter_amount: amount } });
      assertTooLarge(res, `${action} ${amount}`);
    }
  });

  test(`PATCH /transfers/offers/:id "${action}" med ugyldigt beloeb giver 400 invalid_offer_amount`, async () => {
    for (const amount of [undefined, null, 0, -5, 1.5, "1.5", "abc", "", true, [SENTRY_AMOUNT], { n: 1 }]) {
      writes.length = 0;
      const res = await call("patch", "/transfers/offers/:id", { params: { id: OFFER }, body: { action, counter_amount: amount } });
      assertInvalid(res, "invalid_offer_amount", `${action} ${JSON.stringify(amount)}`);
    }
  });

  test(`PATCH /transfers/offers/:id "${action}" med gyldigt beloeb slipper forbi valideringen`, async () => {
    const res = await call("patch", "/transfers/offers/:id", { params: { id: OFFER }, body: { action, counter_amount: 250_000 } });
    // Tilbuddet findes ikke i den tomme database: ruten er altsaa naaet forbi beloebstjekket og ud i opslaget.
    assert.equal(res.code, 404);
    assert.equal(res.body.errorCode, "offer_not_found");
    assert.ok(reads.some((p) => p.endsWith("/transfer_offers")), "tilbuddet skal vaere slaaet op");
  });
}

test("PATCH /transfers/offers/:id: andre handlinger kraever intet beloeb", async () => {
  const res = await call("patch", "/transfers/offers/:id", { params: { id: OFFER }, body: { action: "withdraw" } });
  assert.equal(res.code, 404);
  assert.equal(res.body.errorCode, "offer_not_found");
});

test("POST /transfers/offer (opret tilbud) med 5000000000 giver 400 amount_too_large", async () => {
  for (const amount of [SENTRY_AMOUNT, String(SENTRY_AMOUNT), INT4_MAX + 1]) {
    writes.length = 0;
    const res = await call("post", "/transfers/offer", { body: { rider_id: RIDER, offer_amount: amount } });
    assertTooLarge(res, `opret ${amount}`);
  }
});

test("POST /transfers/offer afviser decimaler og tekst i stedet for at afkorte dem", async () => {
  for (const amount of ["5.7", 5.7, "12abc", 0, -1, undefined]) {
    writes.length = 0;
    const res = await call("post", "/transfers/offer", { body: { rider_id: RIDER, offer_amount: amount } });
    assertInvalid(res, "invalid_offer_amount", `opret ${JSON.stringify(amount)}`);
  }
});

test("POST /transfers/offer med gyldigt beloeb slipper forbi valideringen", async () => {
  const res = await call("post", "/transfers/offer", { body: { rider_id: RIDER, offer_amount: "250000" } });
  assert.equal(res.code, 404);
  assert.equal(res.body.errorCode, "rider_not_found_or_no_team");
});

test("POST /transfers/:id/offer (tilbud paa listing) med 5000000000 giver 400 amount_too_large", async () => {
  const res = await call("post", "/transfers/:id/offer", { params: { id: OFFER }, body: { offer_amount: SENTRY_AMOUNT } });
  assertTooLarge(res, "listing-tilbud");
  writes.length = 0;
  const raw = await call("post", "/transfers/:id/offer", { params: { id: OFFER }, body: { offer_amount: "abc" } });
  assertInvalid(raw, "invalid_offer_amount", "listing-tilbud tekst");
});

// ── Nabo-ruter med samme moenster ──────────────────────────────────────────────

test("listepris: en ny listing med en pris over graensen afvises", async () => {
  assertTooLarge(await call("post", "/transfers", { body: { rider_id: RIDER, asking_price: SENTRY_AMOUNT } }), "opret listing");
});

test("byttehandel: kontantdel over graensen afvises i begge retninger", async () => {
  for (const cash of [SENTRY_AMOUNT, -SENTRY_AMOUNT]) {
    writes.length = 0;
    const res = await call("post", "/transfers/swaps", { body: { offered_rider_id: RIDER, requested_rider_id: OFFER, cash_adjustment: cash } });
    assertTooLarge(res, `byt ${cash}`);
    writes.length = 0;
    const counter = await call("patch", "/transfers/swaps/:id", { params: { id: OFFER }, body: { action: "counter", counter_cash: cash } });
    assertTooLarge(counter, `byt-modbud ${cash}`);
  }
  writes.length = 0;
  assertInvalid(
    await call("post", "/transfers/swaps", { body: { offered_rider_id: RIDER, requested_rider_id: OFFER, cash_adjustment: 1.5 } }),
    "invalid_offer_amount", "byt decimal",
  );
});

test("byttehandel uden kontantdel er stadig gyldig (0 som standard)", async () => {
  const res = await call("post", "/transfers/swaps", { body: { offered_rider_id: RIDER, requested_rider_id: OFFER } });
  assert.equal(res.body.errorCode, "offered_rider_not_owned", "skal vaere naaet forbi beloebstjekket");
});

test("auktion: bud og autobud over graensen afvises", async () => {
  assertTooLarge(await call("post", "/auctions/:id/bid", { params: { id: OFFER }, body: { amount: SENTRY_AMOUNT } }), "bud");
  writes.length = 0;
  assertTooLarge(await call("post", "/auctions/:id/bid", { params: { id: OFFER }, body: { amount: 1000, proxy_max: SENTRY_AMOUNT } }), "autobud med bud");
  writes.length = 0;
  assertTooLarge(await call("patch", "/auctions/:id/proxy", { params: { id: OFFER }, body: { max_amount: SENTRY_AMOUNT } }), "autobud");
});

test("finanslaan: optag og afdrag over graensen afvises", async () => {
  assertTooLarge(await call("post", "/finance/loans", { body: { loan_type: "short", amount: SENTRY_AMOUNT } }), "optag laan");
  writes.length = 0;
  assertTooLarge(await call("post", "/finance/loans/:id/repay", { params: { id: OFFER }, body: { amount: SENTRY_AMOUNT } }), "afdrag");
});

// ── Ruter, der foerst naar beloebstjekket, naar raekken findes ─────────────────

const LISTING = "00000000-0000-0000-0000-0000000000a1";

test("PATCH /transfers/:id (ret listepris) med 5000000000 giver 400 amount_too_large", async () => {
  tableRows.set("transfer_listings", [{ id: LISTING, seller_team_id: TEAM.id, status: "open" }]);
  assertTooLarge(await call("patch", "/transfers/:id", { params: { id: LISTING }, body: { asking_price: SENTRY_AMOUNT } }), "ret listepris");
  writes.length = 0;
  assertTooLarge(await call("patch", "/transfers/:id", { params: { id: LISTING }, body: { asking_price: String(SENTRY_AMOUNT) } }), "ret listepris tekst");
});

test("PATCH /transfers/:id med gyldig pris naar frem til skrivningen", async () => {
  tableRows.set("transfer_listings", [{ id: LISTING, seller_team_id: TEAM.id, status: "open" }]);
  await call("patch", "/transfers/:id", { params: { id: LISTING }, body: { asking_price: 250000 } });
  assert.deepEqual(writes.map((w) => w.body), [{ asking_price: 250000 }]);
});

test("PATCH /transfers/bulk-price med 5000000000 afviser kun den raekke og skriver intet for den", async () => {
  const OTHER = "00000000-0000-0000-0000-0000000000a2";
  tableRows.set("transfer_listings", [
    { id: LISTING, seller_team_id: TEAM.id, status: "open" },
    { id: OTHER, seller_team_id: TEAM.id, status: "open" },
  ]);
  const res = await call("patch", "/transfers/bulk-price", {
    body: { updates: [{ id: LISTING, asking_price: SENTRY_AMOUNT }, { id: OTHER, asking_price: 250000 }] },
  });
  assert.equal(res.code, 200);
  assert.deepEqual(res.body.failed, [{ id: LISTING, errorCode: "amount_too_large", errorParams: { max: MAX_MONEY_AMOUNT } }]);
  assert.deepEqual(writes.map((w) => w.body), [{ asking_price: 250000 }], "kun den gyldige pris maa skrives");
});

test("POST /auctions med startpris 5000000000 giver 400 amount_too_large", async () => {
  assertTooLarge(await call("post", "/auctions", { body: { rider_id: RIDER, starting_price: SENTRY_AMOUNT } }), "startpris");
  writes.length = 0;
  assertTooLarge(await call("post", "/auctions", { body: { rider_id: RIDER, starting_price: String(SENTRY_AMOUNT) } }), "startpris tekst");
});

// ── Dom paa 4c759274e: de sidste raa beloeb i auktionsruterne ───────────────────

test("POST /auctions: min_increment over graensen eller ugyldig afvises foer nogen skrivning", async () => {
  for (const value of [SENTRY_AMOUNT, String(SENTRY_AMOUNT), INT4_MAX + 1]) {
    writes.length = 0;
    assertTooLarge(await call("post", "/auctions", { body: { rider_id: RIDER, starting_price: 1000, min_increment: value } }), `min_increment ${value}`);
  }
  for (const value of [0, -1, 1.5, "abc", null]) {
    writes.length = 0;
    const res = await call("post", "/auctions", { body: { rider_id: RIDER, starting_price: 1000, min_increment: value } });
    assert.equal(res.code, 400, `min_increment ${JSON.stringify(value)}`);
    assert.equal(res.body.error, "min_increment must be a whole number above 0");
    assert.deepEqual(writes, [], "ingen skrivning maa naa databasen");
  }
});

test("POST /auctions: startpris med decimaler afvises; uden min_increment gaelder standarden", async () => {
  for (const value of [1000.5, "1000.5"]) {
    writes.length = 0;
    assertInvalid(await call("post", "/auctions", { body: { rider_id: RIDER, starting_price: value } }), "invalid_start_price", `startpris ${value}`);
  }
  // Et helt tal uden min_increment slipper forbi beloebstjekkene (og stopper foerst ved rytteropslaget).
  const ok = await call("post", "/auctions", { body: { rider_id: RIDER, starting_price: 1000 } });
  assert.notEqual(ok.body?.error, "min_increment must be a whole number above 0");
  assert.notEqual(ok.body?.errorCode, "invalid_start_price");
  assert.notEqual(ok.body?.errorCode, "amount_too_large");
});

test("autobud-loft med decimaler afvises i begge ruter", async () => {
  assertInvalid(await call("patch", "/auctions/:id/proxy", { params: { id: OFFER }, body: { max_amount: 1000.5 } }), "invalid_proxy_max", "autobud decimal");
  writes.length = 0;
  assertInvalid(await call("patch", "/auctions/:id/proxy", { params: { id: OFFER }, body: { max_amount: "1000.5" } }), "invalid_proxy_max", "autobud decimal tekst");
  writes.length = 0;
  assertInvalid(await call("post", "/auctions/:id/bid", { params: { id: OFFER }, body: { amount: 1000, proxy_max: 1500.5 } }), "invalid_proxy_max", "autobud med bud, decimal");
});

// ── Admin-saldojustering (restfund 3 fra gennemgangen af #9410) ────────────────
const TARGET_TEAM = "00000000-0000-0000-0000-0000000000t2";

test("admin-saldojustering: beloeb over graensen afvises i begge retninger", async () => {
  tableRows.set("teams", [{ balance: 1000 }]);
  for (const amount of [SENTRY_AMOUNT, -SENTRY_AMOUNT, String(SENTRY_AMOUNT)]) {
    writes.length = 0;
    assertTooLarge(await call("post", "/admin/adjust-balance", { body: { team_id: TARGET_TEAM, amount } }), `saldojustering ${amount}`);
  }
});

test("admin-saldojustering: decimaler og tekst afvises i stedet for at blive afkortet", async () => {
  tableRows.set("teams", [{ balance: 1000 }]);
  for (const amount of [1.5, "1.5", "100abc", "", null, true]) {
    writes.length = 0;
    const res = await call("post", "/admin/adjust-balance", { body: { team_id: TARGET_TEAM, amount } });
    assert.equal(res.code, 400, `saldojustering ${JSON.stringify(amount)}: fik ${res.code} ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "amount skal være et helt tal", `saldojustering ${JSON.stringify(amount)}`);
    assert.deepEqual(writes, [], `saldojustering ${JSON.stringify(amount)}: ingen skrivning`);
  }
});

test("admin-saldojustering: en ny saldo uden for graensen afvises", async () => {
  tableRows.set("teams", [{ balance: 1_500_000_000 }]);
  assertTooLarge(await call("post", "/admin/adjust-balance", { body: { team_id: TARGET_TEAM, amount: 1_000_000_000 } }), "saldo over loftet");
  tableRows.set("teams", [{ balance: -1_500_000_000 }]);
  assertTooLarge(await call("post", "/admin/adjust-balance", { body: { team_id: TARGET_TEAM, amount: -1_000_000_000 } }), "saldo under gulvet");
});

test("admin-saldojustering: gyldigt beloeb (ogsaa negativt) naar frem til skrivningen som heltal", async () => {
  tableRows.set("teams", [{ balance: 1000 }]);
  for (const [amount, expected] of [[500, 500], ["-250", -250]]) {
    writes.length = 0;
    const res = await call("post", "/admin/adjust-balance", { body: { team_id: TARGET_TEAM, amount, reason: "test" } });
    assert.equal(res.code, 200, `saldojustering ${amount}: ${JSON.stringify(res.body)}`);
    assert.deepEqual(res.body, { success: true });
    const rpc = writes.find((w) => w.path.endsWith("/rpc/increment_balance_with_audit"));
    assert.ok(rpc, `saldojustering ${amount}: RPC'en blev kaldt`);
    assert.equal(rpc.body.p_delta, expected);
    assert.equal(rpc.body.p_finance_payload.amount, expected);
  }
});
