import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KNOWN_ROUTE_SEGMENTS, normalizeUnknownPath } from "./routeNotFound.ts";

test("normalizeUnknownPath: kendte ord bevares, id'er og tal bliver :id", () => {
  assert.equal(normalizeUnknownPath("/riders/3f2a1b4c-1111-2222-3333-444455556666/old"), "/riders/:id/:text");
  assert.equal(normalizeUnknownPath("/season/12/teams"), "/season/:id/teams");
  assert.equal(normalizeUnknownPath("/"), "/");
});

test("normalizeUnknownPath: fritekst, mellemrum og lange segmenter bliver :text", () => {
  assert.equal(normalizeUnknownPath("/riders/Jonas%20Vingegaard"), "/riders/:text");
  assert.equal(normalizeUnknownPath("/teams/" + "x".repeat(40)), "/teams/:text");
  assert.equal(normalizeUnknownPath("/mail@example.com"), "/:text");
});

test("normalizeUnknownPath: query og hash tages aldrig med, maks 6 segmenter", () => {
  assert.equal(normalizeUnknownPath("/riders?token=abc#x"), "/riders");
  assert.equal(normalizeUnknownPath("/a/b/c/d/e/f/g/h"), "/:text/:text/:text/:text/:text/:text/...");
});

test("normalizeUnknownPath: ugyldig %-kodning kaster ikke", () => {
  assert.equal(normalizeUnknownPath("/bad%zz"), "/:text");
});

test("normalizeUnknownPath: allowlist, bogstav-slugs (navne, holdnavne) sendes aldrig ordret", () => {
  assert.equal(normalizeUnknownPath("/jonas-vingegaard"), "/:text");
  assert.equal(normalizeUnknownPath("/teams/mit-holdnavn"), "/teams/:text");
  assert.equal(normalizeUnknownPath("/Riders/old-page"), "/riders/:text");
});

test("KNOWN_ROUTE_SEGMENTS daekker hvert statisk rutenavn i App.jsx", () => {
  const app = readFileSync(new URL("../App.jsx", import.meta.url), "utf8");
  const segments = new Set<string>();
  for (const m of app.matchAll(/path="([^"]*)"/g)) {
    for (const seg of m[1].split("/")) if (seg && !seg.startsWith(":") && !seg.includes("*")) segments.add(seg);
  }
  assert.ok(segments.size > 20, "parseren skal finde ruterne");
  const missing = [...segments].filter((s) => !KNOWN_ROUTE_SEGMENTS.has(s));
  assert.deepEqual(missing, [], "nye rutenavne i App.jsx skal i KNOWN_ROUTE_SEGMENTS");
});
