import { test } from "node:test";
import assert from "node:assert/strict";
import { apiResponse, restRows } from "./mockHandlers.js";
import { AUCTIONS, TEST_TEAM } from "./seedData.js";

test("extra preview rows and bids only appear when requested, leaving transfers alone", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 16, 12) });
  const url = "https://example.test/rest/v1/";
  const auctions = () => restRows("auctions", url + "auctions");
  const bids = () => restRows("auction_bids", url + "auction_bids");
  const transfers = apiResponse("/api/transfers");
  const storage = new Map<string, string>();
  const location = { search: "" };
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: { location } },
    localStorage: { configurable: true, value: {
      setItem: (key: string, value: string) => storage.set(key, value),
      getItem: (key: string) => storage.get(key) ?? null,
    } },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "localStorage");
  });
  assert.deepEqual(auctions(), AUCTIONS);
  assert.deepEqual(bids(), []);
  location.search = "?auctionRows=4";
  const rows = auctions();
  assert.equal(rows.length, AUCTIONS.length + 4);
  assert.deepEqual(apiResponse("/api/auctions"), rows);
  assert.equal(bids().length, 2);
  assert.equal(restRows("auctions", url + "auctions?current_bidder_id=eq." + TEST_TEAM.id).length, 1);
  assert.deepEqual(apiResponse("/api/transfers"), transfers);
  location.search = "?auctionRows=0";
  assert.deepEqual(auctions(), AUCTIONS);
  assert.deepEqual(bids(), []);
});
