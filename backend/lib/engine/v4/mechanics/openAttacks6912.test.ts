// #6912 + #7884: hvem har et angreb i gang? Syntetiske grupper, ingen motorvaerdier.
import test from "node:test";
import assert from "node:assert/strict";
import { openAttacks6912, trackAttacks6912, type LongAttacks6912 } from "./openAttacks6912.ts";
import { longAttackGroupId7884 } from "./longAttack7884.ts";
import type { RaceGroup } from "../types.ts";

const ID = longAttackGroupId7884("a", 3);
const g = (id: string, gap_seconds: number, ...rider_ids: string[]): RaceGroup => ({ id, kind: "chase", rider_ids, gap_seconds, cohesion: 1 });
const field = (gap = 60, ...more: string[]) => g("felt", gap, "x", "y", "z", ...more);
const track = (known: LongAttacks6912 | undefined, now: RaceGroup[], entry?: RaceGroup[]) => trackAttacks6912(known, now, entry, () => now.find((q) => q.rider_ids.includes("x")) ?? null);
const OPEN: LongAttacks6912 = { a: "open" };

test("et nyt angreb er i gang, ogsaa naar det endnu har feltets hul", () => {
  assert.deepEqual(track(undefined, [g(ID, 60, "a"), field()]), OPEN);
  assert.deepEqual(openAttacks6912(track({ b: "over" }, [g(ID, 30, "a"), field()])), ["a"]);
});

test("angriberen, ikke gruppen: nyt navn aendrer intet, og en anden i gruppen har ikke angrebet", () => {
  assert.equal(track(OPEN, [g("ny", 30, "a", "b"), field()]), OPEN, "intet nyt: samme objekt");
});

test("er han i feltet, er angrebet slut og begynder aldrig igen; er han kun bag det, er han ikke hentet", () => {
  assert.deepEqual(track(OPEN, [{ ...field(60, "a"), id: ID }]), { a: "over" }, "feltet beholdt navnet");
  assert.equal(track(OPEN, [field(), g("bag", 90, "a")]), OPEN);
  const over: LongAttacks6912 = { a: "over" };
  assert.equal(track(over, [g(ID, 30, "a"), field()]), over, "samme navn, men angrebet er slut");
});

test("var han i feltet, da stykket begyndte, blev han hentet, selv om han er foran nu", () => {
  const now = [g(ID, 30, "a"), field()];
  assert.deepEqual(track(OPEN, now, [field(60, "a")]), { a: "over" });
  assert.deepEqual(track(undefined, now, [field(60, "a")]), OPEN, "satte han af i stykket, er det et nyt angreb");
});

test("hentet i samme stykke, som han satte af: angrebet er slut med det samme", () => {
  assert.deepEqual(track(undefined, [field(60, "a")], [g(ID, 60, "a"), field()]), { a: "over" });
});

test("er favoritterne koert fra hinanden, og er han selv en favorit, henter hans egen gruppe ham ikke", () => {
  const alone = g(ID, 30, "a"), big = field(), own = (...ids: string[]) => trackAttacks6912(OPEN, [g(ID, 30, "a", ...ids), big], [g(ID, 30, "a", ...ids), big], () => g(ID, 30, "a", ...ids), new Set(["e1"]));
  assert.equal(own(), OPEN, "han er alene");
  assert.equal(own("e1"), OPEN, "han har kun naaet en rytter fra dagens udbrud");
  assert.deepEqual(own("b"), { a: "over" }, "en rytter fra feltet er naaet op til ham");
  assert.deepEqual(trackAttacks6912(undefined, [alone, big], undefined, () => alone), OPEN, "heller ikke i det stykke, hvor han saetter af");
  const two: LongAttacks6912 = { a: "open", c: "open" }, pair = g(ID, 30, "a", "c");
  assert.equal(trackAttacks6912(two, [pair, big], [pair, big], () => pair), two, "to angribere sammen har ikke hentet hinanden");
});

test("uden et angreb bliver intet regnet", () => {
  assert.equal(trackAttacks6912(undefined, [field()], undefined, () => assert.fail("feltet blev regnet")), undefined);
});
