// #9447: sluttede auktioner falder ud af forslagene, og listen hentes, når den næste slutter.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dropEnded, msToNextEnd, type SuggestedAuction } from "./suggestedAuctions.ts";

const NOW = Date.parse("2026-12-16T12:00:00Z");
const ending = (id: string, ms: number): SuggestedAuction => ({
  id, current_price: 1, current_bidder_id: null, calculated_end: new Date(NOW + ms).toISOString(), rider: null,
});

test("en sluttet auktion falder ud, og antallet følger med", () => {
  const out = dropEnded({ auctions: [ending("a", -1), ending("b", 0), ending("c", 1)], total: 9 }, NOW);
  assert.deepEqual(out.auctions.map((a) => a.id), ["c"]);
  assert.equal(out.total, 7);
});

test("ventetiden er tiden til den første, der slutter", () => {
  assert.equal(msToNextEnd([ending("a", 5000), ending("b", 2000)], NOW), 2000);
  assert.equal(msToNextEnd([ending("a", -5000)], NOW), 0);
  assert.equal(msToNextEnd([], NOW), null);
});

test("en auktion om 40 dage giver ikke en ventetid, setTimeout løber over på", () => {
  assert.ok(msToNextEnd([ending("a", 40 * 86_400_000)], NOW)! < 2 ** 31);
});
