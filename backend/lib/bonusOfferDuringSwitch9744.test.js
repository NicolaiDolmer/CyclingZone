import test from "node:test";
import assert from "node:assert/strict";

import { areBonusOffersHidden, isSeasonSwitchRunning, withoutClosedBonusOffers } from "./bonusOfferDuringSwitch9744.ts";

const season = (number, status) => ({ id: `s${number}`, number, status });

function client({ seasons, receipt = null, seasonError = null, receiptError = null }) {
  const calls = [];
  return {
    calls,
    from: () => ({
      select: () => ({
        in: async (_column, statuses) => ({ data: seasons?.filter((row) => statuses.includes(row.status)) ?? null, error: seasonError }),
      }),
    }),
    rpc: async (name, args) => {
      calls.push([name, args]);
      return { data: receipt, error: receiptError };
    },
  };
}

const EMPTY = { from_season_id: null, to_season_id: null, opened_at: null };
const RUNNING = { from_season_id: "s6", to_season_id: "s7", opened_at: null };
const BEFORE = [season(6, "active"), season(7, "upcoming")];

for (const [name, setup, expected] of [
  ["ingen næste sæson endnu", { seasons: [season(6, "active")] }, false],
  ["næste sæson er oprettet, men skiftet er ikke begyndt", { seasons: BEFORE, receipt: EMPTY }, false],
  ["skiftet er i gang", { seasons: BEFORE, receipt: RUNNING }, true],
  ["sæson 7 er åben, og sæson 8 er oprettet", { seasons: [season(7, "active"), season(8, "upcoming")], receipt: EMPTY }, false],
  ["kvitteringen er åbnet, mens sæsonerne blev læst", { seasons: BEFORE, receipt: { ...RUNNING, opened_at: "2026-12-26T16:05:00Z" } }, false],
]) {
  test(`#9744 ${name}: skiftet er ${expected ? "" : "ikke "}i gang`, async () => {
    const supabase = client(setup);
    assert.equal(await isSeasonSwitchRunning(supabase), expected);
    assert.equal(await areBonusOffersHidden(supabase), expected);
  });
}

test("#9744 kan skiftet ikke læses, skjules tilbuddet, og et svar kaster, før noget skrives", async () => {
  for (const setup of [{ seasonError: { message: "timeout" } }, { seasons: BEFORE, receiptError: { message: "timeout" } }]) {
    await assert.rejects(isSeasonSwitchRunning(client(setup)), /season switch: timeout/);
    assert.equal(await areBonusOffersHidden(client(setup)), true);
  }
});

test("#9744 kun åbne bonustilbud fjernes; kvitteringer og andre konsekvenser bliver", () => {
  const rows = [
    { id: "cap", layer: 2, status: "active", expires_at_season_id: null },
    { id: "receipt", layer: 6, status: "accepted", expires_at_season_id: "s6" },
    { id: "next", layer: 6, status: "active", expires_at_season_id: null },
    { id: "expired", layer: 6, status: "active", expires_at_season_id: "s6" },
    { id: "current", layer: 6, status: "active", expires_at_season_id: "s7" },
  ];
  const ids = (options) => withoutClosedBonusOffers(rows, options).map((row) => row.id);
  assert.deepEqual(ids({ hidden: true, currentSeasonId: "s7" }), ["cap", "receipt"]);
  assert.deepEqual(ids({ hidden: false, currentSeasonId: "s7" }), ["cap", "receipt", "next", "current"]);
  assert.deepEqual(withoutClosedBonusOffers(null, { hidden: true, currentSeasonId: null }), []);
});
