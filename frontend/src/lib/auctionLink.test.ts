// #8784 · Linket fra en push: kun et gyldigt id åbner arket, og linket forsvinder igen.
import test from "node:test";
import assert from "node:assert/strict";
import { readAuctionLink, stripAuctionLink } from "./auctionLink.ts";

const ID = "3f2b8c1e-1111-4222-8333-944445555666";

test("?auction= åbner auktionen; kun bid=1 åbner budfeltet", () => {
  assert.deepEqual(readAuctionLink(new URLSearchParams(`auction=${ID}`)), { id: ID, bid: false });
  assert.deepEqual(readAuctionLink(new URLSearchParams(`auction=${ID}&bid=1`)), { id: ID, bid: true });
  assert.deepEqual(readAuctionLink(new URLSearchParams(`auction=${ID}&bid=250000`)), { id: ID, bid: false }, "et beløb i linket er aldrig et bud");
});

test("et manglende eller skævt id åbner siden som normalt", () => {
  assert.equal(readAuctionLink(new URLSearchParams("tab=all")), null);
  assert.equal(readAuctionLink(new URLSearchParams("auction=")), null);
  assert.equal(readAuctionLink(new URLSearchParams("auction=a,b.eq.c")), null);
});

test("linket fjernes af adressen, fanen bliver", () => {
  assert.equal(stripAuctionLink(new URLSearchParams(`tab=all&auction=${ID}&bid=1`)).toString(), "tab=all");
});
