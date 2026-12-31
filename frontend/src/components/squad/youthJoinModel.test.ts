// #8931 "Deltag": hvornår fanen vises, og hvad den siger i hver tilstand.
import test from "node:test";
import assert from "node:assert/strict";
import { canChooseRaces, hasNoPlace, joinView, listedRaces, parseYouthSeat, riderShortage, tookEffect, waysToFind, type YouthSeat } from "./youthJoinModel.ts";

const RACES = [
  { id: "r1", name: "De Vlaamse Ronde", stages: 1, startsAt: "2026-12-31T18:20:00Z" },
  { id: "r2", name: "Giro della Penisola", stages: 4, startsAt: "2027-01-02T14:20:00Z" },
];
const seat = (over: Partial<YouthSeat> = {}): YouthSeat => ({
  squad: "junior", status: "ready", required: 6, startable: 7, trainOnly: false, startsNow: true, find: null, waitingFor: null,
  group: { id: 12, name: "Junior Group B", letter: "B" },
  nextRaces: RACES, wait: null, unavailable: [], joinedThisSeason: false, hasRaced: false, ...over,
});
const day = (iso: string) => iso.slice(0, 10);
const view = (over: Partial<YouthSeat> = {}, withdrawn = false, open = false) => joinView(seat(over), { withdrawn, open, day });
const keys = (v: ReturnType<typeof view>) => v?.text.map((line) => line.map((s) => s.key));

test("svaret læses kun, når serveren siger, at Deltag er åben, og tilstanden er kendt", () => {
  assert.equal(parseYouthSeat({ available: false }), null);
  assert.equal(parseYouthSeat(null), null);
  assert.equal(parseYouthSeat({ ...seat(), status: "ready" }), null, "available skal være true");
  assert.equal(parseYouthSeat({ available: true, ...seat(), status: "noget nyt" }), null);
  assert.equal(parseYouthSeat({ available: true, ...seat() })?.status, "ready");
});

test("klar: plads, antal ryttere og næste løb, og knappen er Deltag", () => {
  const v = view();
  assert.deepEqual([v?.kind, v?.action, v?.title], ["ready", "join", { key: "join.title.ready", params: { group: "B" } }]);
  assert.deepEqual(keys(v), [["join.have.junior", "join.nextRace"]]);
  assert.deepEqual(v?.text[0].map((s) => s.params), [{ count: 7 }, { race: "De Vlaamse Ronde", date: "2026-12-31" }]);
});

test("ingen plads kan gives nu, eller andre er foran: køen, og intet løfte om en gruppe eller et løb", () => {
  for (const trainOnly of [false, true]) {
    const v = view({ startsNow: false, trainOnly });
    assert.deepEqual([v?.kind, v?.title, v?.action], ["full", { key: "join.title.full" }, "join"]);
    assert.deepEqual(keys(v), [["join.have.junior", "join.signUp.full"], ...(trainOnly ? [["join.alsoTraining"]] : [])]);
  }
  assert.deepEqual(listedRaces(seat({ startsNow: false })), []);
});

test("Kun træning: samme tryk skifter holdet til Kør løb", () => {
  const v = view({ trainOnly: true });
  assert.deepEqual([v?.kind, v?.title.key, v?.action], ["training", "join.title.training.junior", "join"]);
  assert.deepEqual(keys(v), [["join.trainingPlace"], ["join.switch", "join.nextRace"]]);
});

test("mangler ryttere: man kan tilmelde sig nu, og Kun træning nævnes, når det også gælder", () => {
  const v = view({ status: "short", startable: 4, group: null, nextRaces: [] });
  assert.deepEqual([v?.kind, v?.action, v?.title], ["short", "join", { key: "join.title.short", params: { count: 2 } }]);
  assert.deepEqual(keys(v), [["join.needs.junior"], ["join.signUp.short"]]);
  assert.deepEqual(v?.text[1][0].params, { required: 6 });
  assert.deepEqual(keys(view({ status: "short", startable: 4, trainOnly: true })), [["join.needs.junior"], ["join.signUp.short"], ["join.alsoTraining"]]);
});

test("venter: hvad der ventes på, og det kan fortrydes", () => {
  const wait = { ahead: 0, raceId: "r2", raceName: "Giro della Penisola", until: "2027-01-05T14:20:00Z" };
  const v = view({ status: "waiting", wait });
  assert.deepEqual([v?.kind, v?.action, v?.title], ["waiting", "withdraw", { key: "join.title.signedUp" }]);
  assert.deepEqual(v?.text, [[{ key: "join.waiting.race", params: { race: "Giro della Penisola", group: "B", date: "2027-01-05" } }]]);
  assert.deepEqual(keys(view({ status: "waiting", wait, group: null })), [["join.waiting.notFree"]], "uden en gruppe nævnes ingen gruppe");
  assert.deepEqual(keys(view({ status: "waiting", wait: { ...wait, until: null } })), [["join.waiting.notFree"]]);
  assert.deepEqual(listedRaces(seat({ status: "waiting", wait })), [], "holdet kan stadig få plads i en anden gruppe");
});

test("venter uden en gruppe: teksten siger, hvad der mangler, og nævner aldrig en gruppe", () => {
  const queued = { status: "waiting" as const, group: null, nextRaces: [], wait: { ahead: 2, raceId: null, raceName: null, until: null } };
  const places = view({ ...queued, waitingFor: "places" });
  assert.deepEqual([places?.kind, places?.action, places?.title], ["waiting", "withdraw", { key: "join.title.signedUp" }]);
  assert.deepEqual(places?.text, [[{ key: "join.waiting.places", params: { count: 2 } }]]);
  const riders = view({ ...queued, waitingFor: "riders", startable: 4 });
  assert.deepEqual([riders?.title, riders?.action], [{ key: "join.title.signedUpShort", params: { count: 2 } }, "withdraw"]);
  assert.deepEqual(riders?.text, [[{ key: "join.needs.junior", params: { count: 4, required: 6 } }], [{ key: "join.waiting.riders", params: { required: 6 } }]]);
  assert.deepEqual(keys(view({ ...queued, waitingFor: "groups" })), [["join.waiting.groups"]]);
  const paused = view({ ...queued, waitingFor: "team" });
  assert.deepEqual([paused?.title.key, keys(paused), paused?.action], ["join.title.signedUp", [["join.waiting.team"]], "withdraw"]);
  assert.deepEqual([view(queued)?.title.key, keys(view(queued))], ["join.title.signedUp", [["join.waiting.notFree"]]]);
});

test("fortrudt: siger det, og man kan melde sig igen; også fra Kun træning", () => {
  assert.deepEqual([view({}, true)?.kind, view({}, true)?.title.key, view({}, true)?.action], ["withdrawn", "join.title.withdrawn", "join"]);
  assert.deepEqual(keys(view({ trainOnly: true }, true)), [["join.withdrawn"], ["join.switch", "join.nextRace"]]);
});

test("er med: udtag ryttere til første løb, indtil det første løb er kørt", () => {
  const mine = { status: "seated" as const, joinedThisSeason: true };
  const v = view(mine);
  assert.deepEqual([v?.kind, v?.action], ["in", "pick"]);
  assert.deepEqual([view({ ...mine, nextRaces: [] })?.action, keys(view({ ...mine, nextRaces: [] }))], [null, [["join.noRaces"]]]);
  assert.equal(view({ ...mine, hasRaced: true }), null);
  assert.equal(view({ ...mine, trainOnly: true }), null, "valgt Kun træning bagefter");
  const stays = view({ ...mine, trainOnly: true }, false, true);
  assert.deepEqual([stays?.kind, stays?.action, keys(stays)], ["in", null, []], "en åben fane forsvinder ikke under manageren");
  assert.deepEqual(listedRaces(seat({ ...mine, trainOnly: true })), []);
  assert.equal(view({ status: "seated" }), null, "holdet havde pladsen fra sæsonstart");
  assert.equal(view({ status: "closed" }), null);
});

test("et tryk uden svar er lykkedes, når pladsen siger det", () => {
  const after = (action: "join" | "withdraw", status: YouthSeat["status"]) => tookEffect(action, seat({ status }));
  assert.deepEqual([after("join", "seated"), after("join", "waiting"), after("join", "ready"), after("join", "full")], [true, true, false, false]);
  assert.deepEqual([after("withdraw", "ready"), after("withdraw", "seated"), after("withdraw", "waiting")], [true, true, false]);
  assert.deepEqual([tookEffect("join", null), tookEffect("withdraw", null)], [false, false]);
});

test("alt fyldt, eller grupperne er ikke klar: man kan altid tilmelde sig", () => {
  const none = { group: null, nextRaces: [] };
  const full = view({ ...none, status: "full" });
  assert.deepEqual([full?.kind, full?.title.key, full?.action, keys(full)], ["full", "join.title.full", "join", [["join.have.junior", "join.signUp.full"]]]);
  const preparing = view({ ...none, status: "preparing" });
  assert.deepEqual([preparing?.kind, preparing?.title.key, preparing?.action, keys(preparing)], ["preparing", "join.title.preparing", "join", [["join.signUp.preparing"]]]);
  assert.deepEqual(keys(view({ ...none, status: "full", trainOnly: true })), [["join.have.junior", "join.signUp.full"], ["join.alsoTraining"]]);
});

test("holdet uden plads har ikke noget løbsvalg at vise", () => {
  for (const status of ["ready", "short", "waiting", "full", "preparing"] as const) assert.equal(hasNoPlace(seat({ status })), true, status);
  for (const status of ["seated", "closed"] as const) assert.equal(hasNoPlace(seat({ status })), false, status);
  assert.equal(hasNoPlace(null), false);
});

test("vejene til flere ryttere: kun dem, der findes, og auktioner altid", () => {
  const ways = (squad: "junior" | "u23", find: YouthSeat["find"]) => waysToFind(seat({ squad, find })).map((w) => [w.kind, w.to, w.count]);
  assert.deepEqual(ways("junior", { junior: 0, u23: 1, senior: 0, offers: 3 }), [["u23", "/squads/u23", 1], ["academy", "/academy", 3], ["auctions", "/auctions", null]]);
  assert.deepEqual(ways("u23", { junior: 4, u23: 0, senior: 2, offers: 0 }), [["junior", "/squads/junior", 4], ["senior", "/team", 2], ["auctions", "/auctions", null]]);
  assert.deepEqual(ways("junior", null), [["auctions", "/auctions", null]]);
});

test("løbsvalget er der som i dag, undtagen mens holdet venter: der er Fortryd vejen ud", () => {
  assert.equal(canChooseRaces(null), true);
  for (const status of ["ready", "short", "full", "preparing", "seated", "closed"] as const) assert.equal(canChooseRaces(seat({ status })), true, status);
  assert.equal(canChooseRaces(seat({ status: "waiting" })), false);
});

test("et ventende hold på Kun træning kan se, at det skifter til Kør løb", () => {
  assert.deepEqual(keys(view({ status: "waiting", trainOnly: true })), [["join.waiting.notFree"], ["join.alsoTraining"]]);
  assert.deepEqual(keys(view({ status: "waiting", waitingFor: "riders", startable: 4, trainOnly: true })),
    [["join.needs.junior"], ["join.waiting.riders"], ["join.alsoTraining"]]);
});

test("#9955 mangler ryttere: de andre faner siger det samme som Deltag, og kun når det er grunden", () => {
  const short = seat({ status: "short", startable: 4, group: null, nextRaces: [] });
  assert.deepEqual(riderShortage(short), {
    title: { key: "join.title.short", params: { count: 2 } }, needs: { key: "join.needs.junior", params: { count: 4, required: 6 } },
  });
  const signedUp = seat({ squad: "u23", status: "waiting", waitingFor: "riders", startable: 5 });
  assert.deepEqual(riderShortage(signedUp)?.title, { key: "join.title.signedUpShort", params: { count: 1 } });
  assert.equal(riderShortage(signedUp)?.needs.key, "join.needs.u23");
  for (const other of [null, seat(), seat({ status: "full" }), seat({ status: "seated" }), seat({ status: "waiting", waitingFor: "places" }), seat({ status: "closed", startable: 2 })]) {
    assert.equal(riderShortage(other), null);
  }
});

test("#9955 er tallet lavere end truppen, siger sætningen hvorfor: på vej væk, for gammel eller begge", () => {
  const out = (reason: "leaving" | "too_old", n: number) => Array.from({ length: n }, (_, i) => ({ id: `${reason}-${i}`, name: "X", reason }));
  const needs = (unavailable: YouthSeat["unavailable"], over: Partial<YouthSeat> = {}) =>
    riderShortage(seat({ status: "short", startable: 4, unavailable, ...over }))?.needs;
  assert.deepEqual(needs([]), { key: "join.needs.junior", params: { count: 4, required: 6 } });
  assert.deepEqual(needs(out("leaving", 1)), { key: "join.needsFewer.junior.leaving", params: { count: 4, required: 6, leaving: 1, tooOld: 0 } });
  assert.deepEqual(needs(out("too_old", 2), { squad: "u23" }), { key: "join.needsFewer.u23.tooOld", params: { count: 4, required: 6, leaving: 0, tooOld: 2 } });
  assert.deepEqual(needs([...out("leaving", 2), ...out("too_old", 1)]),
    { key: "join.needsFewer.junior.both", params: { count: 4, required: 6, leaving: 2, tooOld: 1 } });
  // Tallet står også på Deltag, når holdet har ryttere nok.
  assert.deepEqual(view({ unavailable: out("leaving", 1) })?.text[0][0], { key: "join.haveFewer.junior.leaving", params: { count: 7, leaving: 1, tooOld: 0 } });
});
