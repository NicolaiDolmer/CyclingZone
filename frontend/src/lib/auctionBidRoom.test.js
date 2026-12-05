import { test } from "node:test";
import assert from "node:assert/strict";
import { computeBidRoom, holdsSeniorSeat, SENIOR_CAP } from "./auctionBidRoom.js";
import { SQUAD_CAPS } from "./squadCaps.ts";

// Sæson-referenceår + fødselsdatoer der giver en entydig ungdomstrup.
const SEASON_YEAR = 2027;
const U23_BIRTHDATE = "2006-05-01"; // sæsonalder 21 -> u23
const JUNIOR_BIRTHDATE = "2010-05-01"; // sæsonalder 17 -> junior

const youth = (extra) => computeBidRoom({ isYouth: true, seasonYear: SEASON_YEAR, ...extra });

test("senior-auktion: blokeret når senior fuld", () => {
  const r = computeBidRoom({ isYouth: false, seniorCount: SENIOR_CAP, academySquadCounts: { u23: 0, junior: 0 } });
  assert.equal(r.blocked, true);
  assert.equal(r.reason, "senior_full");
});

test("senior-auktion: tilladt når senior har plads, uanset akademiet", () => {
  const r = computeBidRoom({ isYouth: false, seniorCount: 20, academySquadCounts: { u23: SQUAD_CAPS.u23, junior: SQUAD_CAPS.junior } });
  assert.equal(r.blocked, false);
});

test("#5568: 8 U23-ryttere er IKKE fuldt (det gamle flade loft) — buddet går igennem til U23", () => {
  const r = youth({ seniorCount: SENIOR_CAP, academySquadCounts: { u23: 8, junior: 0 }, birthdate: U23_BIRTHDATE });
  assert.equal(r.blocked, false);
  assert.equal(r.destination, "academy");
  assert.equal(r.academySquad, "u23");
  assert.equal(r.academyMax, SQUAD_CAPS.u23);
});

test("full age-eligible squad and full senior squad block the bid", () => {
  const r = youth({ seniorCount: SENIOR_CAP, academySquadCounts: { u23: SQUAD_CAPS.u23, junior: 0 }, birthdate: U23_BIRTHDATE });
  assert.equal(r.blocked, true);
  assert.equal(r.reason, "both_full");
  assert.equal(r.academySquad, "u23");
  assert.equal(r.academyMax, SQUAD_CAPS.u23);
});

test("junior squad allows its last place and stops at the limit", () => {
  const below = youth({ seniorCount: SENIOR_CAP, academySquadCounts: { u23: 0, junior: SQUAD_CAPS.junior - 1 }, birthdate: JUNIOR_BIRTHDATE });
  assert.equal(below.blocked, false);
  assert.equal(below.academySquad, "junior");
  const full = youth({ seniorCount: SENIOR_CAP, academySquadCounts: { u23: 0, junior: SQUAD_CAPS.junior }, birthdate: JUNIOR_BIRTHDATE });
  assert.equal(full.blocked, true);
  assert.equal(full.academyMax, SQUAD_CAPS.junior);
});

test("#5568: kun MÅL-truppen tæller — fuld junior spærrer ikke en U23-rytter", () => {
  const r = youth({ seniorCount: SENIOR_CAP, academySquadCounts: { u23: 3, junior: SQUAD_CAPS.junior }, birthdate: U23_BIRTHDATE });
  assert.equal(r.blocked, false);
  assert.equal(r.destination, "academy");
});

test("youth: senior plads -> tilladt, destination senior (senior-først)", () => {
  const r = youth({ seniorCount: 20, academySquadCounts: { u23: SQUAD_CAPS.u23, junior: SQUAD_CAPS.junior }, birthdate: U23_BIRTHDATE });
  assert.equal(r.blocked, false);
  assert.equal(r.destination, "senior");
});

test("null counts / ukendt sæson behandles som ikke-fuld -> ikke blokeret", () => {
  assert.equal(computeBidRoom({ isYouth: true, seniorCount: null, academySquadCounts: null }).blocked, false);
  assert.equal(computeBidRoom({ isYouth: false, seniorCount: null, academySquadCounts: null }).blocked, false);
  // Sæsonen er ikke hentet endnu: vi kender ikke truppen og spærrer derfor ikke.
  const noSeason = computeBidRoom({ isYouth: true, seniorCount: SENIOR_CAP, academySquadCounts: { u23: SQUAD_CAPS.u23, junior: SQUAD_CAPS.junior }, birthdate: U23_BIRTHDATE });
  assert.equal(noSeason.blocked, false);
  assert.equal(noSeason.academySquad, null);
});

// #9158: a young rider on the normal market follows the youth-auction rule.
const market = (extra) => computeBidRoom({ isYouth: false, seasonYear: SEASON_YEAR, ...extra });

test("#9158: normal-market junior is not blocked by a full senior squad when his junior team has room", () => {
  const r = market({ seniorCount: SENIOR_CAP, academySquadCounts: { u23: 0, junior: 7 }, birthdate: JUNIOR_BIRTHDATE });
  assert.equal(r.blocked, false);
  assert.equal(r.destination, "academy");
  assert.equal(r.academySquad, "junior");
});

test("#9158: normal-market U23 rider is blocked only when U23 and senior are both full", () => {
  const r = market({ seniorCount: SENIOR_CAP, academySquadCounts: { u23: SQUAD_CAPS.u23, junior: 0 }, birthdate: U23_BIRTHDATE });
  assert.equal(r.blocked, true);
  assert.equal(r.reason, "both_full");
  assert.equal(r.academySquad, "u23");
});

test("#9158: normal-market young rider with senior room lands on senior", () => {
  const r = market({ seniorCount: 20, academySquadCounts: { u23: 0, junior: 0 }, birthdate: JUNIOR_BIRTHDATE });
  assert.equal(r.blocked, false);
  assert.equal(r.destination, "senior");
});

test("#9158: normal-market rider aged 23+ still needs a senior place", () => {
  const r = market({ seniorCount: SENIOR_CAP, academySquadCounts: { u23: 0, junior: 0 }, birthdate: "2004-05-01" });
  assert.equal(r.blocked, true);
  assert.equal(r.reason, "senior_full");
});

test("#9158: normal-market rider with unknown age gets no youth guess", () => {
  const r = market({ seniorCount: SENIOR_CAP, academySquadCounts: { u23: 0, junior: 0 }, birthdate: null });
  assert.equal(r.blocked, true);
  assert.equal(r.reason, "senior_full");
});

test("#9158: leads count toward the senior squad, so 23 owned + 7 leads sends a young rider to his youth squad", () => {
  const room = computeBidRoom({ isYouth: false, seniorCount: 23, seniorLeads: 7, academySquadCounts: { u23: 17, junior: 7 }, birthdate: "2009-05-01", seasonYear: 2026 });
  assert.equal(room.blocked, false);
  assert.equal(room.destination, "academy");
  assert.equal(room.academySquad, "junior");
});

test("#9158: a defending bid does not count its own lead twice", () => {
  const room = computeBidRoom({ isYouth: false, seniorCount: 23, seniorLeads: 7, leadsThis: true, academySquadCounts: { u23: 0, junior: 0 }, birthdate: "2009-05-01", seasonYear: 2026 });
  assert.equal(room.destination, "senior");
});

test("#9158: a rider aged 23+ is blocked when owned + leads fill senior", () => {
  const room = computeBidRoom({ isYouth: false, seniorCount: 23, seniorLeads: 7, birthdate: "2000-05-01", seasonYear: 2026 });
  assert.deepEqual(room, { blocked: true, reason: "senior_full" });
});

test("#9158: only leads holding a senior seat count toward senior", () => {
  assert.equal(holdsSeniorSeat({ is_youth: false, reservation_squad: "senior" }), true);
  assert.equal(holdsSeniorSeat({ is_youth: false, reservation_squad: "junior" }), false);
  assert.equal(holdsSeniorSeat({ is_youth: true, reservation_squad: "u23" }), false);
  assert.equal(holdsSeniorSeat({ is_youth: false, reservation_squad: null }), true);
  assert.equal(holdsSeniorSeat({ is_youth: true, reservation_squad: null }), false);
  const leads = [
    ...Array(6).fill({ is_youth: false, reservation_squad: "senior" }),
    ...Array(3).fill({ is_youth: false, reservation_squad: "junior" }),
  ];
  // 23 owned + 6 senior leads = 29: a rider aged 23+ still fits.
  const room = computeBidRoom({ isYouth: false, seniorCount: 23, seniorLeads: leads.filter(holdsSeniorSeat).length, birthdate: "2000-05-01", seasonYear: 2026 });
  assert.deepEqual(room, { blocked: false });
});

test("#9158: a defending bid keeps the stored reservation as destination", () => {
  // Lead holds a junior seat; a senior left (29 senior) but the rider still lands in junior.
  const kept = computeBidRoom({ isYouth: false, seniorCount: 29, leadsThis: false, birthdate: "2010-05-01", seasonYear: 2026, heldSquad: "junior" });
  assert.deepEqual(kept, { blocked: false, destination: "academy", academySquad: "junior", academyMax: SQUAD_CAPS.junior });
  const senior = computeBidRoom({ isYouth: false, seniorCount: 29, seniorLeads: 1, leadsThis: true, birthdate: "2010-05-01", seasonYear: 2026, heldSquad: "senior" });
  assert.equal(senior.destination, "senior");
  assert.equal(senior.blocked, false);
});
