// #8419 · Navnene på rutens stigninger: målstigningen og de hårdeste først, og højden regnes med.
import test from "node:test";
import assert from "node:assert/strict";
import { boxesHit, climbLabelOrder, climbLabelVariants, climbMarkBoxes, isFinishClimb, placeClimbLabels, sprintMarkBoxes, type ClimbLabelItem, type LabelBox } from "./climbLabels.ts";

/** Navn og tal med de givne bredder; så navnet alene. */
const wide = (...w: number[]): ClimbLabelItem["variants"] => w.map((_, i) => w.slice(0, w.length - i).map((width) => ({ text: "", width, kind: "name" })));

const flat = { rank: 3, lengthKm: 5, gradient: 5 };

test("rækkefølgen: målstigningen, hårdeste kategori, flest stigningsmeter, tidligst", () => {
  const climbs = [
    { ...flat, crestKm: 20 },
    { crestKm: 60, rank: 1, lengthKm: 8, gradient: 6 },
    { crestKm: 90, rank: 1, lengthKm: 14, gradient: 8 },
    { ...flat, crestKm: 110 },
    { ...flat, crestKm: 149.5 },
  ];
  assert.deepEqual(climbLabelOrder(climbs, 150), [4, 2, 1, 0, 3]);
  assert.deepEqual(climbLabelOrder(climbs, 170), [2, 1, 0, 3, 4], "uden mål på toppen er den sidste bare en stigning");
  assert.equal(isFinishClimb(149.5, 150), true);
  assert.equal(isFinishClimb(149, 150), false);
});

test("målstigningen har sit navn, selv om en anden top ligger tæt på", () => {
  // Som Col de Vars: målet ved højre kant, en hårdere top kort før og i samme højde.
  const items: ClimbLabelItem[] = [{ x: 700, y: 110, variants: wide(120, 150) }, { x: 800, y: 110, variants: wide(80, 150) }];
  const order = climbLabelOrder([{ crestKm: 140, rank: 0 }, { crestKm: 160, rank: 1 }], 160);
  const spots = placeClimbLabels({ width: 800, items, order, finish: 1, lineTop: 48 });
  assert.equal(spots[1]?.lines.length, 2, "målstigningen har navn og tal");
  assert.ok(spots[0], "den anden har også plads, når højden regnes med");
  assert.ok(!boxesHit(spots[0]!.box, spots[1]!.box));
});

test("to navne må stå over hinanden, når toppene har hver sin højde", () => {
  const items: ClimbLabelItem[] = [{ x: 300, y: 90, variants: wide(100) }, { x: 330, y: 250, variants: wide(100) }];
  const spots = placeClimbLabels({ width: 800, items, order: [0, 1] });
  assert.deepEqual(spots.map((s) => s?.side), ["right", "right"]);
});

test("et navn i vejen flytter sig, når begge så får plads", () => {
  // Den hårdeste vælger venstre side (fri af kurven) og ville ellers tage den eneste plads til den første.
  const items: ClimbLabelItem[] = [{ x: 100, y: 200, variants: wide(137) }, { x: 285, y: 200, variants: wide(110) }];
  const curveY = (x: number) => (x > 296 ? 150 : 200);
  const top = 145; // ingen plads over mærkerne
  assert.equal(placeClimbLabels({ width: 966, items: [items[1]], order: [0], curveY, top })[0]?.side, "left");
  assert.deepEqual(placeClimbLabels({ width: 966, items, order: [1, 0], curveY, top }).map((s) => s?.side), ["right", "right"]);
});

test("et felt fri af kurven foretrækkes, men navnet udelades ikke, fordi kurven er høj", () => {
  const items: ClimbLabelItem[] = [{ x: 200, y: 200, variants: wide(60) }];
  const wall = (x: number) => (x > 215 ? 60 : 200);
  assert.equal(placeClimbLabels({ width: 800, items, order: [0], curveY: wall })[0]?.side, "left");
  assert.ok(placeClimbLabels({ width: 800, items, order: [0], curveY: () => 0 })[0]);
});

test("højdetal og måltekst dækkes aldrig, og uden plads til tal står navnet alene", () => {
  const axis: LabelBox = { x0: 4, x1: 45, y0: 130, y1: 145 };
  const items: ClimbLabelItem[] = [{ x: 60, y: 176, variants: wide(40, 200) }];
  const [spot] = placeClimbLabels({ width: 130, items, order: [0], blocked: [axis] });
  assert.equal(spot?.lines.length, 1);
  assert.ok(!boxesHit(spot!.box, axis));
});

test("intet rammer hinanden i tilfældige tætte ruter", () => {
  let seed = 8419;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let run = 0; run < 400; run++) {
    const width = 320 + Math.floor(rnd() * 800);
    const items = Array.from({ length: 1 + Math.floor(rnd() * 12) }, () => ({ x: rnd() * width, y: 80 + rnd() * 200, variants: wide(40 + rnd() * 130, 150) }));
    const blocked = [{ x0: 4, x1: 45, y0: 100, y1: 114 }, ...sprintMarkBoxes(rnd() * width, 200)];
    const spots = placeClimbLabels({ width, items, order: items.map((_, i) => i), blocked });
    const boxes = spots.flatMap((s) => (s ? [s.box] : []));
    boxes.forEach((b, i) => {
      assert.ok(b.x0 >= 0 && b.x1 <= width && b.y0 >= 0, "inden for tegningen");
      for (const o of boxes.slice(i + 1)) assert.ok(!boxesHit(b, o), "to tekster");
      for (const m of [...blocked, ...items.flatMap((it) => climbMarkBoxes(it.x, it.y))]) assert.ok(!boxesHit(b, m), "tekst og mærke");
    });
  }
});

test("skrivemåder: navn og tal, navnet alene, navnet på to jævne linjer", () => {
  const texts = (name: string, detail: string | null) => climbLabelVariants(name, detail).map((v) => v.map((l) => l.text));
  assert.deepEqual(texts("Via Santa Caterina", "0,5 km"), [["Via Santa Caterina", "0,5 km"], ["Via Santa Caterina"], ["Via Santa", "Caterina"]]);
  assert.deepEqual(texts("Waseberg", null), [["Waseberg"]]);
  assert.deepEqual(texts("", "#2"), [["#2"]]);
  assert.deepEqual(texts("", null), []);
});

test("målstigningen på en smal tegning står på to linjer, når en højere top er tæt på", () => {
  // Som Jebel Hafira på telefonen: toppen før mål er højere, og navnet i ét stykke ville ramme dens mærke.
  const items: ClimbLabelItem[] = [{ x: 252, y: 105, variants: climbLabelVariants("Col de la Croix", null) }, { x: 328, y: 110, variants: climbLabelVariants("Jebel Hafira", null) }];
  const spots = placeClimbLabels({ width: 328, items, order: [1, 0] });
  assert.deepEqual(spots[1]?.lines.map((l) => l.text), ["Jebel", "Hafira"]);
});

test("en tekst står aldrig lige over en anden stignings mærke; målstigningens navn sidder så øverst på målstregen", () => {
  // Som på telefonen: en højere top 22 km før mål. Navnet lige over dens mærke ville ligne dens navn.
  const items: ClimbLabelItem[] = [{ x: 283, y: 124, variants: wide(90) }, { x: 328, y: 132, variants: wide(68) }];
  const [, finish] = placeClimbLabels({ width: 328, items, order: [1, 0], finish: 1, lineTop: 36 });
  assert.equal(finish?.box.x1, 328);
  assert.equal(finish?.box.y1, 35);
  assert.equal(placeClimbLabels({ width: 328, items, order: [1, 0], finish: 1 })[1], null);
});
