// #9447: hvem den tomme ønskeliste foreslår, og hvornår den næste auktion slutter.
import { test } from "node:test";
import assert from "node:assert/strict";
import { msToNextEnd, suggestable, type SuggestedAuction, type SuggestedRider } from "./suggestedAuctions.ts";

const NOW = Date.parse("2026-12-16T12:00:00Z");
const ending = (id: string, ms: number, teamId: string | null = null): SuggestedAuction => ({
  id, current_price: 1, current_bidder_id: null, calculated_end: new Date(NOW + ms).toISOString(),
  rider: { id: `r-${id}`, team_id: teamId } as SuggestedRider,
});

test("sluttede auktioner og auktioner uden rytter er ikke med", () => {
  const out = suggestable([ending("a", -1), ending("b", 0), ending("c", 1), { ...ending("d", 1), rider: null }], "me", NOW);
  assert.deepEqual(out.map((a) => a.id), ["c"]);
});

test("egne ryttere er ikke med; frie og andres er", () => {
  const rows = [ending("own", 1, "me"), ending("free", 1), ending("other", 1, "them")];
  assert.deepEqual(suggestable(rows, "me", NOW).map((a) => a.id), ["free", "other"]);
  assert.deepEqual(suggestable(rows, null, NOW).map((a) => a.id), ["own", "free", "other"]);
});

test("ventetiden er tiden til den første, der slutter", () => {
  assert.equal(msToNextEnd([ending("a", 5000), ending("b", 2000)], NOW), 2000);
  assert.equal(msToNextEnd([ending("a", -5000)], NOW), 0);
  assert.equal(msToNextEnd([], NOW), null);
});

test("en auktion om 40 dage giver ikke en ventetid, setTimeout løber over på", () => {
  assert.ok(msToNextEnd([ending("a", 40 * 86_400_000)], NOW)! < 2 ** 31);
});
