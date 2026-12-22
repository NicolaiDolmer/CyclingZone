// #9447 · Hver sætning i linjen over truppen har sin egen regel og sin egen test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  activeSquadAction, averageAge, clubRiderCount, freeSeniorSeats, leadingSeatsOf, leadingSeniorSeats, matchesSquadAction, squadActions, sumOf,
  type SquadActionContext, type SquadActionRider,
} from "./squadActionModel.ts";
import { getAuctionBidRoomBlock } from "../../../../backend/lib/auctionRules.ts";
import { CLUB_RIDER_CAP } from "../../lib/squadCaps.ts";

const ctx: SquadActionContext = { seasonNumber: 6, squadCap: 30, listings: {}, leadingSeats: { senior: 0, club: 0 } };
const rider = (id: string, extra: Partial<SquadActionRider> = {}): SquadActionRider => ({ id, contract_end_season: 8, ...extra });
const seniors = (n: number, extra: Partial<SquadActionRider> = {}) => Array.from({ length: n }, (_, i) => rider(`s${i}`, extra));
const countOf = (riders: SquadActionRider[], key: string, c = ctx) => squadActions(riders, c).find((a) => a.key === key)?.count;

test("ledige pladser: divisionens loft minus egne seniorer", () => {
  assert.equal(countOf(seniors(25), "places"), 5);
  const mixed = [...seniors(25), rider("u", { is_academy: true }), rider("ind", { _isIncoming: true })];
  assert.equal(countOf(mixed, "places"), 4, "ungdom tæller ikke; en indgående senior optager en plads (#9492)");
  assert.equal(countOf(seniors(30), "places"), undefined, "fuld trup: punktet er væk");
  assert.equal(countOf(seniors(32), "places"), undefined, "over loftet: aldrig et negativt tal");
});

// #9492: samme regel som backendens budtjek (getAuctionBidSquadBlock + team_seat_commitment).
test("ledige pladser: indgående ryttere optager en plads", () => {
  const riders = [...seniors(25), rider("ind1", { _isIncoming: true }), rider("ind2", { _isIncoming: true })];
  assert.equal(countOf(riders, "places"), 3);
  assert.equal(countOf([...seniors(28), rider("ind1", { _isIncoming: true }), rider("ind2", { _isIncoming: true })], "places"), undefined, "fyldt af indgående: punktet er væk");
  const swap = [...seniors(29, {}), rider("ud", { _isOutgoing: "andet-hold" }), rider("ind", { _isIncoming: true })];
  assert.equal(freeSeniorSeats(swap, 30, 0), 0, "udgående frigiver først pladsen, når handlen er gennemført");
  const youngIn = [...seniors(25), rider("ind-u23", { _isIncoming: true, is_academy: true, squad: "u23" })];
  assert.equal(countOf(youngIn, "places"), 5, "en indgående akademirytter tager ingen seniorplads");
});

test("ledige pladser: førende bud reserverer en plads", () => {
  assert.equal(countOf(seniors(25), "places", { ...ctx, leadingSeats: { senior: 2, club: 2 } }), 3);
  assert.equal(countOf(seniors(25), "places", { ...ctx, leadingSeats: { senior: 5, club: 5 } }), undefined, "fyldt af førende bud: punktet er væk");
  assert.equal(countOf(seniors(25), "places", { ...ctx, leadingSeats: { senior: 9, club: 9 } }), undefined, "aldrig negativt");
  assert.equal(countOf(seniors(25), "places", { ...ctx, leadingSeats: null }), undefined, "ukendt antal bud: intet påstås");
  assert.equal(leadingSeniorSeats([
    { is_youth: false, reservation_squad: null }, { is_youth: false, reservation_squad: "senior" },
    { is_youth: true, reservation_squad: null }, { is_youth: true, reservation_squad: "u23" }, { is_youth: true, reservation_squad: "junior" },
  ]), 3, "et bud reserveret til U23 eller junior tager ingen seniorplads");
});

// #9366 (ejer 22/12: "Vis det laveste tal"): truppen har plads, men klubben har ikke.
test("ledige pladser: det laveste af trup og klub, og 0 når klubben er fuld", () => {
  const youth = (n: number) => Array.from({ length: n }, (_, i) => rider(`u${i}`, { is_academy: true, squad: "u23" }));
  assert.equal(countOf([...seniors(25), ...youth(33)], "places"), 2, "klubben er den laveste");
  assert.equal(countOf([...seniors(25), ...youth(10)], "places"), 5, "truppen er den laveste");
  assert.equal(countOf([...seniors(25), ...youth(33)], "places", { ...ctx, leadingSeats: { senior: 0, club: 1 } }), 1, "et førende U23-bud tager en plads i klubben");
  assert.equal(countOf([...seniors(25), ...youth(35)], "places"), 0, "klubben er fuld");
  assert.equal(countOf([...seniors(25), ...youth(35)], "places", { ...ctx, leadingSeats: null }), 0, "fuld uanset ukendte bud");
  assert.equal(countOf([...seniors(25), ...youth(34)], "places", { ...ctx, leadingSeats: null }), undefined, "ukendt antal bud: intet påstås");
  assert.deepEqual(leadingSeatsOf([{ reservation_squad: null }, { is_youth: true, reservation_squad: "u23" }]), { senior: 1, club: 2 });
});

// Klubteksten, ledige pladser og serverens afvisning regnes hver for sig og må aldrig modsige
// hinanden. Serverens side er den rigtige budregel, ikke en kopi.
test("alle kombinationer: ledige pladser siger det samme som serverens afvisning og klubteksten", () => {
  const counts = (...n: number[]) => n;
  const many = (prefix: string, n: number, extra: Partial<SquadActionRider>) => Array.from({ length: n }, (_, i) => rider(`${prefix}${i}`, extra));
  let checked = 0;
  const seen = new Set<string>();
  for (const own of counts(1, 24, 27, 28, 29, 30, 31)) for (const youth of counts(0, 26, 28, 29, 30, 31, 32, 33, 34, 35, 36, 59, 60))
    for (const out of counts(0, 1, 2)) for (const inSenior of counts(0, 1, 2)) for (const inYouth of counts(0, 1, 2)) {
      if (out > own) continue;
      const riders = [
        ...many("s", own - out, {}), ...many("ud", out, { _isOutgoing: "andet-hold" }),
        ...many("u", youth, { is_academy: true, squad: "u23" }),
        ...many("is", inSenior, { _isIncoming: true }), ...many("iu", inYouth, { _isIncoming: true, is_academy: true, squad: "u23" }),
      ];
      const teamState = {
        rider_count: own, future_count: own - out + inSenior, squad_limits: { max: ctx.squadCap },
        club_count: own + youth + inSenior + inYouth,
      };
      const clubText = clubRiderCount(riders);
      assert.equal(clubText, teamState.club_count, "klubteksten er serverens club_count");
      for (const leadSenior of counts(0, 1, 2, 3)) for (const leadYouth of counts(0, 1, 2, 3)) {
        const leadingSeats = { senior: leadSenior, club: leadSenior + leadYouth };
        const places = countOf(riders, "places", { ...ctx, leadingSeats });
        // Bud `extra` + 1 oven i dem, holdet allerede fører.
        const block = (extra: number) => getAuctionBidRoomBlock({
          teamState, activeLeadingCount: leadingSeats.club + extra, activeLeadingSeniorCount: leadSenior + extra,
        });
        const where = JSON.stringify({ own, youth, out, inSenior, inYouth, leadSenior, leadYouth, places });
        for (let extra = 0; extra < (places ?? 0); extra++) assert.equal(block(extra), null, `bud ${extra + 1} skal gå igennem ${where}`);
        const refusal = block(places ?? 0);
        assert.equal(refusal?.code, "squad_full_bid", `næste bud skal afvises ${where}`);
        // 0 vises netop, når det er klubloftet, der afviser. Er kun truppen fuld, er punktet væk.
        assert.equal(places === 0, block(0)?.maxRiders === CLUB_RIDER_CAP, where);
        assert.ok((places ?? 0) + clubText + leadingSeats.club <= CLUB_RIDER_CAP || places === undefined || places === 0, where);
        if (clubText >= CLUB_RIDER_CAP) assert.equal(places, 0, `60/60 i klubben er altid 0 ledige pladser ${where}`);
        seen.add(places === undefined ? "trup" : places === 0 ? "klub" : "plads");
        checked++;
      }
    }
  assert.deepEqual([...seen].sort(), ["klub", "plads", "trup"]);
  assert.ok(checked > 30_000, String(checked));
});

test("kontrakter der udløber: kun seniorer, hvis sidste sæson er denne", () => {
  const riders = [
    rider("nu", { contract_end_season: 6 }),
    rider("næste", { contract_end_season: 7 }),
    rider("allerede udløbet", { contract_end_season: 5 }),
    rider("ingen kontrakt", { contract_end_season: null }),
    rider("ungdom", { contract_end_season: 6, is_academy: true }),
    rider("indgående", { contract_end_season: 6, _isIncoming: true }),
  ];
  assert.equal(countOf(riders, "contracts"), 1);
  assert.equal(countOf(riders, "contracts", { ...ctx, seasonNumber: null }), undefined, "ukendt sæson: intet påstås");
  assert.equal(countOf(seniors(3), "contracts"), undefined);
});

test("på transferlisten: egne ryttere med en åben annonce", () => {
  const listings = { s0: { asking_price: 1 }, u: {}, ind: {}, solgt: {} };
  const riders = [...seniors(3), rider("u", { is_academy: true }), rider("ind", { _isIncoming: true })];
  assert.equal(countOf(riders, "listed", { ...ctx, listings }), 2);
  assert.equal(countOf(riders, "listed"), undefined);
});

test("et tryk viser præcis de ryttere, punktet tæller", () => {
  const listings = { s1: {}, u: {} };
  const riders = [...seniors(4, { contract_end_season: 6 }), rider("u", { is_academy: true }), rider("ind", { _isIncoming: true })];
  const c = { ...ctx, listings };
  const shown = (key: "contracts" | "listed") => riders.filter((r) => matchesSquadAction(key, r, c)).length;
  assert.equal(shown("contracts"), countOf(riders, "contracts", c));
  assert.equal(shown("listed"), countOf(riders, "listed", c));
});

test("linjen er væk, når der intet er at gøre, og når truppen er tom", () => {
  assert.deepEqual(squadActions(seniors(30), ctx), []);
  assert.deepEqual(squadActions([], ctx), []);
  assert.deepEqual(squadActions(seniors(25, { contract_end_season: 6 }), ctx).map((a) => a.key), ["places", "contracts"]);
});

test("filteret slipper, når dets punkt forsvinder", () => {
  const actions = squadActions(seniors(25, { contract_end_season: 6 }), ctx);
  assert.equal(activeSquadAction("contracts", actions), "contracts");
  assert.equal(activeSquadAction("listed", actions), null);
  assert.equal(activeSquadAction(null, actions), null);
});

test("summen tåler manglende beløb og bliver aldrig NaN eller sat sammen som tekst", () => {
  assert.equal(sumOf([100, null, undefined, 50]), 150);
  assert.equal(sumOf(["100", 50, "", Number.NaN]), 150);
  assert.equal(sumOf([null, undefined]), 0);
  assert.equal(sumOf([]), 0);
});

test("gennemsnitsalderen springer ukendte aldre over", () => {
  assert.equal(averageAge([20, 21, 22]), 21);
  assert.equal(averageAge([20, null, 23]), 21.5);
  assert.equal(averageAge([null, undefined]), null);
});

test("teksterne findes på alle fem sprog med samme felter", () => {
  const locales = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "public", "locales");
  for (const lng of ["en", "da", "es", "fr", "nl"]) {
    const team = JSON.parse(readFileSync(join(locales, lng, "team.json"), "utf8").replace(/^\uFEFF/, ""));
    assert.match(team.squad.actions.contracts, /\{season\}/, lng);
    assert.match(team.squad.summary.total, /\{count, plural/, lng);
    assert.match(team.squad.summary.averageAge, /\{age\}/, lng);
    for (const key of ["ariaLabel", "places", "contractsShort", "listed", "listedShort"]) assert.ok(team.squad.actions[key], `${lng}.${key}`);
    assert.ok(team.tabs.squadName, lng);
  }
});
