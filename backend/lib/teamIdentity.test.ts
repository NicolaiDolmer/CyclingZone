// #5115: the rules for a team's look.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  accentColorsFor, checkLivery, colorContrast, colorDistance, DEFAULT_COLOR_SETS, defaultLivery, GLASSES_MODELS, KIT_PATTERNS, LENS_KEYS, letterOptions,
  MARK_STYLES, MIN_ACCENT_CONTRAST, MIN_ACCENT_DISTANCE, MIN_NAME_CONTRAST, nameColorsFor, resolveLivery, splitTeamName, TEAM_COLOR_KEYS, TEAM_COLORS, WORDMARK_STYLES,
} from "./teamIdentity.ts";

const GOOD = {
  main: "navy", name: "white", accent: "yellow", wordmark: "italic", mark: "split", letters: null, kit: "diagonal", kit_order: 0, glasses: "half_frame", lens: "gold",
} as const;
const field = (change: object, team = "Bad At Names", keep: string | null = null) => {
  const check = checkLivery({ ...GOOD, ...change }, team, keep);
  return check.ok ? null : check.field;
};
const FROZEN = {
  main: "red",
  name: "yellow",
  accent: "white",
  wordmark: "lowercase",
  mark: "speed",
  letters: null,
  kit: "shoulder_band",
  kit_order: 0,
  glasses: "full_frame",
  lens: "purple",
};
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("the backend and frontend copies are the same file", async () => {
  const read = async (path: string) => (await readFile(new URL(path, import.meta.url), "utf8")).replaceAll("\r\n", "\n");
  assert.equal(await read("./teamIdentity.ts"), await read("../../frontend/src/lib/teamIdentity.ts"));
});

test("the approved lists: 24 different colours, 8 wordmarks, 8 marks, 6 jerseys, 3 glasses, 8 lenses", () => {
  assert.equal(new Set(Object.values(TEAM_COLORS)).size, 24);
  assert.deepEqual([WORDMARK_STYLES.length, MARK_STYLES.length, KIT_PATTERNS.length, GLASSES_MODELS.length, LENS_KEYS.length], [8, 8, 6, 3, 8]);
});

test("every main colour has a readable name colour, and an accent whichever name colour is chosen", () => {
  assert.ok(Math.abs(colorContrast("white", "black") - 18.75) < 0.01);
  for (const main of TEAM_COLOR_KEYS) {
    assert.ok(nameColorsFor(main).length >= 2, main);
    for (const name of nameColorsFor(main)) assert.ok(accentColorsFor(main, name).length >= 5, `${main}/${name}`);
  }
});

test("a complete look passes; unknown colours, styles, patterns and orders are refused", () => {
  assert.deepEqual(checkLivery({ ...GOOD, extra: "ignored" }, "Bad At Names"), { ok: true, livery: GOOD });
  assert.equal(field({ main: "#14285c" }), "main");
  assert.equal(field({ main: "toString" }), "main");
  assert.equal(field({ wordmark: "comic" }), "wordmark");
  assert.equal(field({ mark: "shield" }), "mark");
  assert.equal(field({ kit: "dots" }), "kit");
  assert.equal(field({ glasses: "monocle" }), "glasses");
  assert.equal(field({ lens: "navy" }), "lens");
  assert.equal(field({ lens: "toString" }), "lens");
  for (const kit_order of [3, -1, 1.5, "1", null]) assert.equal(field({ kit_order }), "kit_order");
  for (const input of [null, undefined, [], "x", 1]) assert.equal(checkLivery(input, "Bad At Names").ok, false);
});

test("colours that cannot be told apart are refused", () => {
  assert.equal(field({ name: "burgundy" }), "name"); // dark on dark
  assert.equal(field({ main: "orange", name: "white", accent: "black" }), "name"); // looks fine, contrast under 3.5
  assert.equal(field({ accent: "black" }), "accent"); // dark on dark
  assert.equal(field({ accent: "white" }), "accent"); // the same as the name
});

test("the three approved limits, each with a pair only that limit stops", () => {
  assert.deepEqual([MIN_NAME_CONTRAST, MIN_ACCENT_CONTRAST, MIN_ACCENT_DISTANCE], [3.5, 1.7, 18]);
  // Petrol on forest: enough contrast, but the two look alike.
  assert.ok(colorContrast("forest", "petrol") >= 1.7 && colorDistance("forest", "petrol") < 18);
  assert.equal(field({ main: "forest", accent: "petrol" }), "accent");
  // Red on blue: two very different colours, equally dark.
  assert.ok(colorContrast("blue", "red") < 1.7 && colorDistance("blue", "red") >= 18);
  assert.equal(field({ main: "blue", accent: "red" }), "accent");
});

test("letters come from the team's name, or from what the team has saved already", () => {
  assert.equal(field({ letters: "BAN" }), null);
  for (const letters of ["X", "ban", "", "BADA", 7]) assert.equal(field({ letters }), "letters");
  assert.equal(field({ letters: "BAN" }, "Liska"), "letters");
  assert.equal(field({ letters: "BAN" }, "Liska", "BAN"), null);
});

test("letter options and the split of long names", () => {
  assert.deepEqual(letterOptions("Bad At Names"), ["B", "BAN", "BA", "BAD"]);
  assert.deepEqual(letterOptions("LiquidGas-AEO"), ["L", "LA", "LI"]);
  assert.deepEqual(letterOptions("1ei"), ["1", "1E", "1EI"]);
  assert.deepEqual(letterOptions("\u00d8vre \u00c5"), ["\u00d8", "\u00d8\u00c5", "\u00d8V"]);
  assert.deepEqual(letterOptions("(X) 'Team"), ["X", "XT"]);
  assert.deepEqual(letterOptions("!!!"), ["T"]);
  assert.deepEqual(splitTeamName("Boonen Racing Team"), ["Boonen", "Racing Team"]);
  assert.deepEqual(splitTeamName("  Team  Cycling "), ["Team", "Cycling"]);
  assert.deepEqual(splitTeamName("Pro Cycling Legends"), ["Pro Cycling Legends", ""]);
});

test("teams that have not chosen: valid, stable and varied, and the name does not change the colours", () => {
  for (const [main, name, accent] of DEFAULT_COLOR_SETS) assert.equal(field({ main, name, accent }), null, `${main}/${name}/${accent}`);
  assert.deepEqual(new Set(DEFAULT_COLOR_SETS.map((set) => set[0])).size >= 18, true);
  const looks = Array.from({ length: 800 }, (_, i) => defaultLivery(uuid(i)));
  for (const look of looks) assert.equal(checkLivery(look, "Liska").ok, true);
  assert.ok(new Set(looks.map((look) => JSON.stringify(look))).size > 750);
  assert.equal(new Set(looks.map((look) => look.wordmark)).size, 8);
  // Frozen on purpose: a release must never repaint the teams that have not chosen.
  assert.deepEqual(defaultLivery(uuid(1)), FROZEN);
  assert.deepEqual({ ...resolveLivery(uuid(1), "Liska", null) }, { ...FROZEN, letters: "L" });
  assert.deepEqual({ ...resolveLivery(uuid(1), "Apex Cycling", null) }, { ...FROZEN, letters: "A" });
});

test("a saved look follows a new team name, but letters the player chose stay", () => {
  assert.equal(resolveLivery(uuid(1), "Liska", { ...GOOD }).letters, "L");
  assert.equal(resolveLivery(uuid(1), "Liska", { ...GOOD, letters: "BAN" }).letters, "BAN");
  assert.equal(resolveLivery(uuid(1), "Liska", { ...GOOD, letters: "BAN" }).main, "navy");
});

test("a damaged saved look falls back to the default instead of breaking a list", () => {
  assert.deepEqual(resolveLivery(uuid(1), "Liska", { main: "navy" }), { ...FROZEN, letters: "L" });
});
