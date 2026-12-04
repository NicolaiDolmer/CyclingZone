import { test } from "node:test";
import assert from "node:assert/strict";
import { buildHistoryRows, historyRowAmount, buildCareerPath } from "./riderHistoryTable.js";

test("buildHistoryRows normaliserer event-typer og sorterer nyeste først", () => {
  const rows = buildHistoryRows({
    events: [
      { type: "transfer", date: "2026-06-01T10:00:00Z", price: 5000 },
      { type: "auction", date: "2026-06-10T10:00:00Z", price: 9000, no_sale: false },
    ],
  });
  assert.deepEqual(rows.map((r) => r.kind), ["auction", "transfer"]);
});

test("no_sale-auktioner filtreres helt fra (#3708 — støj, ingen antydet handel)", () => {
  const rows = buildHistoryRows({
    events: [
      { type: "auction", date: "2026-06-01", no_sale: true, price: null },
      { type: "auction", date: "2026-06-02", no_sale: false, price: 5000 },
    ],
  });
  assert.deepEqual(rows.map((r) => r.kind), ["auction"], "no_sale-rækken må ikke optræde i historikken");
  assert.equal(historyRowAmount(rows[0]), 5000);
});

test("bud fra bid-timelinen flettes ind som bid-rækker", () => {
  const rows = buildHistoryRows({
    events: [{ type: "auction", date: "2026-06-10T12:00:00Z", price: 9000 }],
    bidTimeline: {
      bid_timeline: [
        { bid_time: "2026-06-10T11:00:00Z", amount: 8000, team_id: "t1", team_name: "Helios CC", is_proxy: false },
        { bid_time: "2026-06-10T11:30:00Z", amount: 9000, team_id: "t2", team_name: "Atlas Racing", is_proxy: true },
      ],
    },
  });
  assert.deepEqual(rows.map((r) => r.kind), ["auction", "bid", "bid"]);
  assert.equal(rows[1].team_name, "Atlas Racing");
  assert.equal(rows[1].is_proxy, true);
  assert.equal(historyRowAmount(rows[1]), 9000);
});

test("ukendte event-typer filtreres, rækker uden dato ryger sidst", () => {
  const rows = buildHistoryRows({
    events: [
      { type: "mystery", date: "2026-06-01" },
      { type: "swap", date: null, cash_adjustment: 0 },
      { type: "transfer", date: "2026-06-05", price: 100 },
    ],
  });
  assert.deepEqual(rows.map((r) => r.kind), ["transfer", "swap"]);
  assert.equal(historyRowAmount(rows[1]), null, "cash_adjustment 0 vises som —");
});

test("beløbs-mapping pr. kind", () => {
  assert.equal(historyRowAmount({ kind: "auction", price: 1200 }), 1200);
  assert.equal(historyRowAmount({ kind: "bid", amount: 800 }), 800);
  assert.equal(historyRowAmount({ kind: "transfer", price: 700 }), 700);
  assert.equal(historyRowAmount({ kind: "swap", cash_adjustment: -250 }), -250);
});

test("tom input giver tom liste", () => {
  assert.deepEqual(buildHistoryRows({}), []);
  assert.deepEqual(buildHistoryRows(), []);
});

// #9117: Leonardo Sampaio-forløbet fra prod (read-only, 4/12) som fixture.
const TELEKOM = { id: "t-telekom", name: "Team Telekom" };
const LIQUID = { id: "t-liquid", name: "LiquidGas-AEO" };
const OPWIJK = { id: "t-opwijk", name: "De Opwijkse Pedaalstoempers" };
const SAMPAIO_EVENTS = [
  { type: "auction", date: "2026-11-15T07:00:10Z", price: 158681, seller: null, buyer: OPWIJK, seller_is_free_agent: true, no_sale: false },
  { type: "sanction", date: "2026-11-09T08:30:05Z", team: LIQUID },
  { type: "swap", date: "2026-11-08T19:55:27Z", cash_adjustment: 0, proposing_team: LIQUID, receiving_team: TELEKOM, rider_role: "requested" },
  { type: "promotion", date: "2026-10-27T15:21:17Z", team: TELEKOM, from_squad: "junior", to_squad: "u23" },
  { type: "academy", date: "2026-10-11T03:00:46Z", team: TELEKOM, source: "intake", price: 6898 },
];

test("#9117: karriererækker normaliseres, akademiets gebyr er beløbet", () => {
  const rows = buildHistoryRows({ events: SAMPAIO_EVENTS });
  assert.deepEqual(rows.map((r) => r.kind), ["auction", "sanction", "swap", "promotion", "academy"]);
  assert.equal(historyRowAmount(rows[rows.length - 1]), 6898);
  assert.equal(historyRowAmount(rows[1]), null);
});

test("#9117: karrierevejen starter på det første hold (akademiet) og ender nu", () => {
  const path = buildCareerPath(buildHistoryRows({ events: SAMPAIO_EVENTS }));
  assert.deepEqual(path.map((s) => [s.state, s.team?.name ?? null, s.via]), [
    ["team", "Team Telekom", "academy"],
    ["team", "LiquidGas-AEO", "swap"],
    ["free", null, "sanction"],
    ["team", "De Opwijkse Pedaalstoempers", "auction"],
  ]);
  assert.equal(path[0].start, "2026-10-11T03:00:46Z");
  assert.equal(path[0].end, "2026-11-08T19:55:27Z");
  assert.equal(path[path.length - 1]?.end, null);
});

test("#9117: første handel uden kendt start giver et oprindelses-ophold hos sælgeren", () => {
  const path = buildCareerPath(buildHistoryRows({ events: [
    { type: "transfer", date: "2026-09-01T00:00:00Z", price: 1000, seller: TELEKOM, buyer: LIQUID },
    { type: "retirement", date: "2026-11-01T00:00:00Z", team: LIQUID },
  ] }));
  assert.deepEqual(path.map((s) => [s.state, s.via, s.start]), [
    ["team", "origin", null],
    ["team", "transfer", "2026-09-01T00:00:00Z"],
    ["retired", "retirement", "2026-11-01T00:00:00Z"],
  ]);
});

test("#9117: ingen handler og intet akademi = ingen karrierevej", () => {
  assert.deepEqual(buildCareerPath(buildHistoryRows({ events: [] })), []);
});

test("#9117: garanteret banksalg uden bud flytter rytteren væk fra sælgeren", () => {
  const path = buildCareerPath(buildHistoryRows({ events: [
    { type: "academy", date: "2026-10-01T00:00:00Z", team: TELEKOM, source: "intake", price: 5000 },
    { type: "auction", date: "2026-11-20T00:00:00Z", price: 40000, seller: TELEKOM, buyer: null,
      is_guaranteed_sale: true, no_sale: false, seller_is_free_agent: false },
  ] }));
  assert.deepEqual(path.map((s) => [s.state, s.team?.name ?? null, s.via, Boolean(s.ai)]), [
    ["team", "Team Telekom", "academy", false],
    ["team", null, "auction", true],
  ]);
  assert.equal(path[0].end, "2026-11-20T00:00:00Z");
  assert.equal(path[1].end, null);
});

test("#9117: handel og bytte der venter på vinduet flytter ikke rytteren endnu", () => {
  const path = buildCareerPath(buildHistoryRows({ events: [
    { type: "academy", date: "2026-10-01T00:00:00Z", team: TELEKOM, source: "intake", price: 5000 },
    { type: "transfer", date: "2026-11-20T00:00:00Z", price: 1000, seller: TELEKOM, buyer: LIQUID, status: "window_pending" },
    { type: "swap", date: "2026-11-21T00:00:00Z", proposing_team: LIQUID, receiving_team: TELEKOM, rider_role: "requested", status: "window_pending" },
  ] }));
  assert.deepEqual(path.map((s) => [s.team?.name, s.via, s.end]), [["Team Telekom", "academy", null]]);
  // Tabellen viser stadig begge rækker.
  assert.equal(buildHistoryRows({ events: [
    { type: "transfer", date: "2026-11-20T00:00:00Z", price: 1000, seller: TELEKOM, buyer: LIQUID, status: "window_pending" },
  ] }).length, 1);
});

test("#9117: en accepteret handel flytter stadig rytteren", () => {
  const path = buildCareerPath(buildHistoryRows({ events: [
    { type: "transfer", date: "2026-11-20T00:00:00Z", price: 1000, seller: TELEKOM, buyer: LIQUID, status: "accepted" },
  ] }));
  assert.deepEqual(path.map((s) => [s.team?.name, s.via]), [["Team Telekom", "origin"], ["LiquidGas-AEO", "transfer"]]);
});
