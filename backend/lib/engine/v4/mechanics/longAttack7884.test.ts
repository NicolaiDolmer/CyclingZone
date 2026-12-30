// #7884/#8828: motorens dommer-scenarier M1-M8 (docs/superpowers/specs/2026-11-26-7884-taktik-klager-og-angreb-paa-stigning.md,
// afsnit 6), skrevet foer koden. Hvert scenarie fejler uden sin regel.
import test from "node:test";
import assert from "node:assert/strict";
import type { RaceGroup } from "../types.ts";
import {
  LONG_ATTACK_7884_AFTER_CAUGHT_TASK,
  allOutGainEligible7884,
  attackEffort7884,
  attackField7884,
  isLongAttackGroup7884,
  launchLongAttack7884,
  longAttackCaught7884,
  longAttackGroupId7884,
  longAttackStep7884,
} from "./longAttack7884.ts";
import { LONG_ATTACK_7884_TUNING } from "../tuning.ts";

const g = (id: string, rider_ids: string[], gap_seconds: number, extra: Partial<RaceGroup> = {}): RaceGroup => ({ id, kind: "peloton", rider_ids, gap_seconds, cohesion: 1, ...extra });

test("M1: afsaet fra foden med samme hul som gruppen, ingen flytning frem; alene i gruppen = intet", () => {
  const groups = [g("brk", ["b1", "b2"], 0, { kind: "breakaway", origin: "breakaway" }), g("pel", ["a", "p1", "p2"], 90)];
  const out = launchLongAttack7884(groups, "a", 4);
  const attack = out.find((x) => x.rider_ids.includes("a"))!;
  assert.equal(attack.id, longAttackGroupId7884("a", 4));
  assert.equal(attack.kind, "solo");
  assert.equal(attack.gap_seconds, 90);
  assert.equal(attack.origin, undefined);
  assert.deepEqual(out.find((x) => x.id === "pel")!.rider_ids, ["p1", "p2"]);
  assert.deepEqual(groups[1].rider_ids, ["a", "p1", "p2"], "input uaendret");
  // Fra udbruddet arves oprindelsen.
  assert.equal(launchLongAttack7884(groups, "b1", 4).find((x) => x.rider_ids.includes("b1"))!.origin, "breakaway");
  // Alene, eller ukendt rytter: samme array.
  const solo = [g("s", ["x"], 10), g("pel", ["p1"], 30)];
  assert.equal(launchLongAttack7884(solo, "x", 1), solo);
  assert.equal(launchLongAttack7884(solo, "nobody", 1), solo);
});

test("M2: tillaegget betales af reserven; tom reserve = intet tillaeg", () => {
  const full = longAttackStep7884({ wprime: 1, wprimeMax: 1, dtSeconds: 60 });
  assert.ok(full.cpMultiplier > 1);
  assert.ok(full.wprimeAfter < 1);
  assert.equal(full.bonusSeconds, 60);
  const empty = longAttackStep7884({ wprime: 0, wprimeMax: 1, dtSeconds: 60 });
  assert.deepEqual(empty, { cpMultiplier: 1, wprimeAfter: 0, bonusSeconds: 0 });
  // Intet gratis: uden pris findes tillaegget ikke.
  assert.equal(longAttackStep7884({ wprime: 1, wprimeMax: 1, dtSeconds: 60 }, { ...LONG_ATTACK_7884_TUNING, reserveSharePerHour: 0 }).cpMultiplier, 1);
  // Reserven loeber toer paa et langt skridt, og tillaegget holder kun saa laenge.
  const long = longAttackStep7884({ wprime: 0.05, wprimeMax: 1, dtSeconds: 3600 });
  assert.equal(long.wprimeAfter, 0);
  assert.ok(long.bonusSeconds < 3600);
});

test("M3: en traet rytter (mindre reserve) faar maalbart mindre ud af angrebet end en frisk", () => {
  const fresh = longAttackStep7884({ wprime: 0.9, wprimeMax: 1, dtSeconds: 1800 });
  const tired = longAttackStep7884({ wprime: 0.2, wprimeMax: 1, dtSeconds: 1800 });
  assert.ok(tired.cpMultiplier < fresh.cpMultiplier);
  assert.ok(tired.bonusSeconds < fresh.bonusSeconds);
});

test("M4: ingen ny tilfaeldighed; samme input giver samme output", () => {
  const args = { wprime: 0.4, wprimeMax: 1, dtSeconds: 420 };
  assert.deepEqual(longAttackStep7884(args), longAttackStep7884(args));
  const groups = [g("pel", ["a", "b", "c"], 12)];
  assert.deepEqual(launchLongAttack7884(groups, "b", 2), launchLongAttack7884(groups, "b", 2));
  assert.equal(longAttackStep7884.length <= 2 && launchLongAttack7884.length === 3, true);
});

test("M5: hentet = gruppen rummer ryttere bagfra; saa er angrebet slut, og leddet koeres som Foelg med", () => {
  const before = [g("att", ["a"], 30, { kind: "solo" }), g("pel", ["p1", "p2"], 45)];
  const after = [g("pel", ["a", "p1", "p2"], 30)];
  assert.equal(longAttackCaught7884(before, after, "a"), true);
  assert.equal(LONG_ATTACK_7884_AFTER_CAUGHT_TASK, "follow_moves");
  // Stadig alene foran: ikke hentet.
  assert.equal(longAttackCaught7884(before, [g("att", ["a"], 20, { kind: "solo" }), g("pel", ["p1", "p2"], 45)], "a"), false);
});

test("M6: at koere op til en gruppe foran er ikke at blive hentet", () => {
  const before = [g("brk", ["b1", "b2"], 0, { kind: "breakaway" }), g("att", ["a"], 25, { kind: "solo" }), g("pel", ["p1"], 80)];
  const after = [g("brk", ["b1", "b2", "a"], 0, { kind: "breakaway" }), g("pel", ["p1"], 70)];
  assert.equal(longAttackCaught7884(before, after, "a"), false);
  assert.equal(longAttackCaught7884(before, [], "a"), false);
});

test("M7: uden en angrebsordre goer mekanikken intet (samme objekter)", () => {
  const groups = [g("pel", ["p1", "p2"], 0)];
  assert.equal(launchLongAttack7884(groups, "a", 0), groups);
  assert.equal(allOutGainEligible7884("p1", undefined), true);
});

test("M8: én ejer af gevinsten: en rytter paa langt angreb faar ikke ogsaa Alt ud-gevinsten", () => {
  assert.equal(allOutGainEligible7884("a", new Set(["a"])), false);
  assert.equal(allOutGainEligible7884("b", new Set(["a"])), true);
});

// Ejer 28/12: ingen fast straf eller bonus. Rytterens niveau, feltets fart og de kraefter, han har tilbage, afgoer det.
const ENERGY = { gain: 0.05, cap: 0.2, drain: 1 }; // runde proevetal, ikke spillets
/** En rytter med evnen `cp` paa et stykke, hvor feltet bruger `field` sekunder. */
const effort = (cp: number, field: number, reserve = 1000) => attackEffort7884({ cp, reserve, fieldSeconds: field, secondsAt: (m) => 100_000 / (cp * m) }, ENERGY);

test("pris: kan han koere fra feltet paa sit eget niveau, koster det intet ekstra", () => {
  assert.deepEqual(effort(400, 300), { multiplier: 1, cost: 0 });
});

test("pris: jo svagere han er, og jo hurtigere feltet koerer, desto mere betaler han", () => {
  const strong = effort(360, 280), weak = effort(330, 280), fast = effort(360, 270);
  assert.ok(strong.multiplier > 1 && strong.cost > 0);
  assert.ok(weak.cost > strong.cost);
  assert.ok(fast.cost > strong.cost);
});

test("pris: er han naesten toemt, holder angrebet kun saa laenge, kraefterne raekker, og han betaler aldrig mere, end han har", () => {
  const fresh = effort(330, 280), tired = effort(330, 280, fresh.cost / 2), empty = effort(330, 280, 0);
  assert.ok(tired.multiplier < fresh.multiplier);
  assert.ok(Math.abs(tired.cost - fresh.cost / 2) < 1e-9);
  assert.deepEqual(empty, { multiplier: 1, cost: 0 });
});

test("pris: han kan aldrig koere haardere end loftet over sit niveau", () => {
  assert.ok(effort(200, 280, 1e9).multiplier <= 1 + ENERGY.cap + 1e-12);
});

test("en gruppe kendes som et angreb fra et valgt sted paa sit navn", () => {
  assert.equal(isLongAttackGroup7884(longAttackGroupId7884("a", 4)), true);
  assert.equal(isLongAttackGroup7884("peloton-0"), false);
});

test("prisen maales mod feltet: den stoerste gruppe, der ikke er foran ham, aldrig en lille gruppe lige bag ham", () => {
  const own = g("a", ["a"], 60), field = g("pel", ["p1", "p2", "p3"], 90), near = g("faa", ["n1"], 65), front = g("foran", ["f1", "f2", "f3", "f4"], 0);
  assert.equal(attackField7884([front, own, near, field], own), field);
  assert.equal(attackField7884([own, g("fjern", ["x", "y", "z"], 120), field], own), field, "lige store: den naermeste");
  assert.equal(attackField7884([front, own], own), undefined);
});
