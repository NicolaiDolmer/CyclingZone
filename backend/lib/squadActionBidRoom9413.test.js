// #9413 · Ledige pladser på holdsiden mod serverens rigtige budregel. Prøven bor her og ikke i frontend/src,
// fordi auctionRules.ts trækker serverens pakker (express, supabase-js) med, og frontend-bygget har dem ikke.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clubRiderCount, squadActions } from "../../frontend/src/components/team/squadActionModel.ts";
import { CLUB_RIDER_CAP } from "../../frontend/src/lib/squadCaps.ts";
import { getAuctionBidRoomBlock } from "./auctionRules.ts";

const ctx = { seasonNumber: 6, squadCap: 30, listings: {}, leadingSeats: { senior: 0, club: 0 } };
const rider = (id, extra = {}) => ({ id, contract_end_season: 8, ...extra });
const countOf = (riders, key, c = ctx) => squadActions(riders, c).find((a) => a.key === key)?.count;

// Klubteksten, ledige pladser og serverens afvisning regnes hver for sig og må aldrig modsige
// hinanden. Serverens side er den rigtige budregel, ikke en kopi.
test("alle kombinationer: ledige pladser siger det samme som serverens afvisning og klubteksten", () => {
  const counts = (...n) => n;
  const many = (prefix, n, extra) => Array.from({ length: n }, (_, i) => rider(`${prefix}${i}`, extra));
  let checked = 0;
  const seen = new Set();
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
        const block = (extra) => getAuctionBidRoomBlock({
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
