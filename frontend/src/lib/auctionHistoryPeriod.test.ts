import test from "node:test";
import assert from "node:assert/strict";
import { auctionPeriods, loadHistoryTotals } from "./auctionHistoryPeriod.ts";
import { buildSeasonResolver } from "../../../backend/lib/teamTransferHistory.js";

const seasons = [
  { number: 0, start_date: "2027-12-01", end_date: "2027-12-01" },
  { number: 1, start_date: "2027-12-01", end_date: "2027-12-31" },
  { number: 2, start_date: "2027-12-31", end_date: "2028-01-30" },
  { number: 3, start_date: "2028-02-05", end_date: "2028-03-01" },
];

test("auction periods agree with transfer history on shared dates, gaps and year changes", () => {
  const resolve = buildSeasonResolver(seasons);
  const periods = auctionPeriods([...seasons].reverse());
  for (const date of ["2027-11-30", "2027-12-01", "2027-12-31", "2028-01-01", "2028-01-30", "2028-01-31", "2028-02-05", "2028-04-01"]) {
    const at = date + "T23:59:59.999Z";
    const matches = periods.filter(p => p.from <= at && (!p.until || at < p.until));
    assert.deepEqual(matches.map(p => p.number), resolve(at) == null ? [] : [resolve(at)], at);
  }
});

test("totals include later pages and count a self purchase without adding money", async () => {
  const query = (rows: object[]) => () => {
    let after = 0;
    return {
      gt(_key: string, value: unknown) { after = Number(value); return this; },
      in() { return this; },
      order() { return this; },
      async limit(n: number) { return { data: rows.slice(after, after+n), error: null }; },
    };
  };
  const self = { id: 1, current_price: 55, seller_team_id: "mine", current_bidder_id: "mine" };
  const bought = Array.from({length: 1002}, (_, i) => ({id: i+2, current_price: 2, seller_team_id: null}));
  const sold = {id: 2, current_price: 10, current_bidder_id: "other"};
  assert.deepEqual(await loadHistoryTotals("mine",query([self, ...bought]),query([self,sold])),
    {wins:1003, sales:2, spent:2004, earned:10});
});
