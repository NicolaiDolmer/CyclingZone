import test from "node:test";
import assert from "node:assert/strict";
import { normalizeUnknownPath } from "./routeNotFound.ts";

test("normalizeUnknownPath: kendte ord bevares, id'er og tal bliver :id", () => {
  assert.equal(normalizeUnknownPath("/riders/3f2a1b4c-1111-2222-3333-444455556666/old"), "/riders/:id/old");
  assert.equal(normalizeUnknownPath("/season/12/teams"), "/season/:id/teams");
  assert.equal(normalizeUnknownPath("/"), "/");
});

test("normalizeUnknownPath: fritekst, mellemrum og lange segmenter bliver :text", () => {
  assert.equal(normalizeUnknownPath("/search/Jonas%20Vingegaard"), "/search/:text");
  assert.equal(normalizeUnknownPath("/a/" + "x".repeat(40)), "/a/:text");
  assert.equal(normalizeUnknownPath("/mail@example.com"), "/:text");
});

test("normalizeUnknownPath: query og hash tages aldrig med, maks 6 segmenter", () => {
  assert.equal(normalizeUnknownPath("/old-page?token=abc#x"), "/old-page");
  assert.equal(normalizeUnknownPath("/a/b/c/d/e/f/g/h"), "/a/b/c/d/e/f/...");
});

test("normalizeUnknownPath: ugyldig %-kodning kaster ikke", () => {
  assert.equal(normalizeUnknownPath("/bad%zz"), "/:text");
});
