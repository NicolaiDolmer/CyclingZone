import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./RaceColumn.jsx", import.meta.url), "utf8");

test("the remove target grows on touch without widening its grid track", () => {
  const grid = /const RIDER_GRID = "([^"]+)"/.exec(source)?.[1] ?? "";
  assert.deepEqual(grid.split(" ").filter((token) => token.includes("grid-cols-")), [
    "grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,.75fr)_minmax(0,.55fr)_1.5rem]",
  ]);

  const button = /const REMOVE_BUTTON = "([^"]+)"/.exec(source)?.[1] ?? "";
  assert.ok(button.includes("[@media(max-width:640px),(pointer:coarse)]:w-11"));
  assert.ok(button.includes("[@media(max-width:640px),(pointer:coarse)]:min-h-11"));
  assert.equal(source.match(/className=\{REMOVE_BUTTON\}/g)?.length, 2);
});
