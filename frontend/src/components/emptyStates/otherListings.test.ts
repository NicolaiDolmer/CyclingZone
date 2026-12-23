// #9447: listen under en tom "Sendte tilbud"-fane viser aldrig egne opslag.
import { test } from "node:test";
import assert from "node:assert/strict";
import { otherListings } from "./otherListings.ts";

const listing = (id: string, seller: string, withRider = true) => ({
  id,
  asking_price: 100,
  seller: { id: seller },
  rider: withRider ? { id: `r-${id}`, firstname: "A", lastname: id, nationality_code: "dk" } : null,
});

test("egne opslag og opslag uden rytter udelades", () => {
  const out = otherListings([listing("1", "me"), listing("2", "other"), listing("3", "other", false)], "me");
  assert.deepEqual(out.map((l) => l.id), ["2"]);
});

test("højst seks rækker", () => {
  const many = Array.from({ length: 9 }, (_, i) => listing(String(i), "other"));
  assert.equal(otherListings(many, "me").length, 6);
});
