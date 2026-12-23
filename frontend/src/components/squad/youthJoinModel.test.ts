// #8931 "Deltag": hvornår fanen vises, og hvad den siger i hver tilstand.
import test from "node:test";
import assert from "node:assert/strict";
import { hasNoPlace, joinView, listedRaces, parseYouthSeat, waysToFind, type YouthSeat } from "./youthJoinModel.ts";

const RACES = [
  { id: "r1", name: "De Vlaamse Ronde", stages: 1, startsAt: "2026-12-31T18:20:00Z" },
  { id: "r2", name: "Giro della Penisola", stages: 4, startsAt: "2027-01-02T14:20:00Z" },
];
const seat = (over: Partial<YouthSeat> = {}): YouthSeat => ({
  squad: "junior", status: "ready", required: 6, startable: 7, trainOnly: false, startsNow: true, fit: 7, find: null,
  group: { id: 12, name: "Junior Group B", letter: "B", managers: 1, computerTeams: 19, rivals: [{ id: "t1", name: "Nordkyst Racing" }] },
  nextRaces: RACES, wait: null, unavailable: [], joinedThisSeason: false, hasRaced: false, ...over,
});
const day = (iso: string) => iso.slice(0, 10);
const view = (over: Partial<YouthSeat> = {}, withdrawn = false) => joinView(seat(over), { withdrawn, day });
const keys = (v: ReturnType<typeof view>) => v?.text.map((line) => line.map((s) => s.key));

test("svaret læses kun, når serveren siger, at Deltag er åben, og tilstanden er kendt", () => {
  assert.equal(parseYouthSeat({ available: false }), null);
  assert.equal(parseYouthSeat(null), null);
  assert.equal(parseYouthSeat({ ...seat(), status: "ready" }), null, "available skal være true");
  assert.equal(parseYouthSeat({ available: true, ...seat(), status: "noget nyt" }), null);
  assert.equal(parseYouthSeat({ available: true, ...seat() })?.status, "ready");
});

test("klar: plads, antal ryttere og første løb, og knappen er Deltag", () => {
  const v = view();
  assert.deepEqual([v?.kind, v?.action, v?.title], ["ready", "join", { key: "join.title.ready", params: { group: "B" } }]);
  assert.deepEqual(keys(v), [["join.have.junior", "join.firstRace"]]);
  assert.deepEqual(v?.text[0].map((s) => s.params), [{ count: 7 }, { race: "De Vlaamse Ronde", date: "2026-12-31" }]);
});

test("klar, mens et løb er i gang i gruppen: intet løfte om et bestemt løb", () => {
  const v = view({ startsNow: false });
  assert.deepEqual(keys(v), [["join.have.junior", "join.underWay"]]);
  assert.deepEqual(listedRaces(seat({ startsNow: false })), []);
});

test("Kun træning: samme tryk skifter holdet til Kør løb", () => {
  const v = view({ trainOnly: true });
  assert.deepEqual([v?.kind, v?.title.key, v?.action], ["training", "join.title.training.junior", "join"]);
  assert.deepEqual(keys(v), [["join.trainingPlace"], ["join.switch", "join.firstRace"]]);
});

test("mangler ryttere: ingen knap, og Kun træning nævnes, når det også gælder", () => {
  const v = view({ status: "short", startable: 4, group: null, nextRaces: [], fit: null });
  assert.deepEqual([v?.kind, v?.action, v?.title], ["short", null, { key: "join.title.short", params: { count: 2 } }]);
  assert.deepEqual(keys(v), [["join.needs.junior"]]);
  assert.deepEqual(keys(view({ status: "short", startable: 4, trainOnly: true })), [["join.needs.junior"], ["join.alsoTraining"]]);
});

test("venter: hvad der ventes på, og det kan fortrydes", () => {
  const wait = { ahead: 0, raceId: "r2", raceName: "Giro della Penisola", until: "2027-01-05T14:20:00Z" };
  const v = view({ status: "waiting", wait });
  assert.deepEqual([v?.kind, v?.action], ["waiting", "withdraw"]);
  assert.deepEqual(v?.text, [[{ key: "join.waiting.race", params: { race: "Giro della Penisola", date: "2027-01-05" } }]]);
  assert.deepEqual(keys(view({ status: "waiting", wait: { ...wait, until: null } })), [["join.waiting.unknown"]]);
  assert.deepEqual(listedRaces(seat({ status: "waiting", wait })).map((r) => r.id), ["r1"], "kun holdets første løb");
});

test("fortrudt: siger det, og man kan melde sig igen; også fra Kun træning", () => {
  assert.deepEqual([view({}, true)?.kind, view({}, true)?.title.key, view({}, true)?.action], ["withdrawn", "join.title.withdrawn", "join"]);
  assert.deepEqual(keys(view({ trainOnly: true }, true)), [["join.withdrawn"], ["join.switch", "join.firstRace"]]);
});

test("er med: udtag ryttere til første løb, indtil det første løb er kørt", () => {
  const mine = { status: "seated" as const, joinedThisSeason: true };
  const v = view(mine);
  assert.deepEqual([v?.kind, v?.action], ["in", "pick"]);
  assert.deepEqual([view({ ...mine, nextRaces: [], fit: null })?.action, keys(view({ ...mine, nextRaces: [], fit: null }))], [null, [["join.noRaces"]]]);
  assert.equal(view({ ...mine, hasRaced: true }), null);
  assert.equal(view({ ...mine, trainOnly: true }), null, "valgt Kun træning bagefter");
  assert.equal(view({ status: "seated" }), null, "holdet havde pladsen fra sæsonstart");
  assert.equal(view({ status: "closed" }), null);
});

test("fuldt: ingen knap", () => {
  const v = view({ status: "full", group: null, nextRaces: [], fit: null });
  assert.deepEqual([v?.kind, v?.action, keys(v)], ["full", null, [["join.full"]]]);
});

test("for få raske til første løb siges, men kun når holdet kender sit første løb", () => {
  assert.deepEqual(keys(view({ fit: 5 }))?.at(-1), ["join.fit.junior"]);
  assert.deepEqual(keys(view({ fit: 6 }))?.length, 1);
  assert.equal(keys(view({ fit: 5, startsNow: false }))?.length, 1);
  assert.equal(keys(view({ status: "seated", joinedThisSeason: true, fit: 5 }))?.length, 2);
});

test("holdet uden plads har ikke noget løbsvalg at vise", () => {
  for (const status of ["ready", "short", "waiting", "full"] as const) assert.equal(hasNoPlace(seat({ status })), true, status);
  for (const status of ["seated", "closed"] as const) assert.equal(hasNoPlace(seat({ status })), false, status);
  assert.equal(hasNoPlace(null), false);
});

test("vejene til flere ryttere: kun dem, der findes, og auktioner altid", () => {
  const ways = (squad: "junior" | "u23", find: YouthSeat["find"]) => waysToFind(seat({ squad, find })).map((w) => [w.kind, w.to, w.count]);
  assert.deepEqual(ways("junior", { junior: 0, u23: 1, senior: 0, offers: 3 }), [["u23", "/squads/u23", 1], ["academy", "/academy", 3], ["auctions", "/auctions", null]]);
  assert.deepEqual(ways("u23", { junior: 4, u23: 0, senior: 2, offers: 0 }), [["junior", "/squads/junior", 4], ["senior", "/team", 2], ["auctions", "/auctions", null]]);
  assert.deepEqual(ways("junior", null), [["auctions", "/auctions", null]]);
});
