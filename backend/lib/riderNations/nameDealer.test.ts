import assert from "node:assert/strict";
import test from "node:test";

import { foldNameNordic } from "../pcmRiderMatcher.js";
import { dealNames, MAX_FULL_NAME_LENGTH } from "./nameDealer.ts";
import { tradition } from "./nameTradition.ts";

const A = tradition(
  "Anders, Bo, Carl, Dan, Emil, Finn, Gert, Hans, Ivar, Jens, Karl, Lars",
  "Aagaard, Bæk, Clausen, Dahl, Enevoldsen, Friis, Greve, Holm, Iversen, Juhl, Krogh, Lauridsen, Munk, Nygaard, Olesen, Poulsen",
);
const B = tradition("Juan, José, Luis, Pedro, Raúl, Iván", "Gil, Ruiz, Ortega, Vega, Soler, Campos, Rivas, Molina");
const full = (n: { firstname: string; lastname: string }) => `${n.firstname} ${n.lastname}`;
const slots = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `plads-${i}`, names: i % 3 === 0 ? B : A }));

test("samme seed giver samme navne, og for- og efternavn kommer fra samme tradition", () => {
  const deal = () => dealNames(slots(18), { taken: new Set(), avoid: new Set(), seed: 7 });
  assert.deepEqual(deal(), deal());
  deal().forEach((name, i) => {
    const { names } = slots(18)[i]!;
    assert.ok(names.first.includes(name.firstname) && names.last.includes(name.lastname), full(name));
  });
});

// #9659: et navn, der er taget i forvejen, må kun ændre den ene rytter.
test("et optaget navn ændrer kun den rytter, det rammer", () => {
  const before = dealNames(slots(18), { taken: new Set(), avoid: new Set(), seed: 7 });
  for (const hit of [0, 5, 17]) {
    const after = dealNames(slots(18), { taken: new Set([foldNameNordic(full(before[hit]!))]), avoid: new Set(), seed: 7 });
    after.forEach((name, i) => (i === hit ? assert.notDeepEqual(name, before[i]) : assert.deepEqual(name, before[i])));
  }
});

test("efternavnene deles ud som et spil kort: ingen gentages, før alle er brugt", () => {
  const names = dealNames(Array.from({ length: 16 }, (_, i) => ({ key: `${i}`, names: A })), { taken: new Set(), avoid: new Set(), seed: 3 });
  assert.equal(new Set(names.map((n) => n.lastname)).size, 16);
});

test("flere ryttere end navne: stadig ingen ens, og er listen brugt op, stopper den", () => {
  const small = tradition("Bo, Kaj, Per", "Dam, Lind, Skov, Vang");
  const names = dealNames(Array.from({ length: 11 }, (_, i) => ({ key: `${i}`, names: small })), { taken: new Set(), avoid: new Set(), seed: 1 });
  assert.equal(new Set(names.map((n) => foldNameNordic(full(n)))).size, 11);
  assert.throws(() => dealNames(Array.from({ length: 13 }, (_, i) => ({ key: `${i}`, names: small })), { taken: new Set(), avoid: new Set(), seed: 1 }), /navne/);
});

// Søren Sørensen og Hunter Hunt findes, men ligner en fejl i listen. Li og Liu er to forskellige navne.
test("for- og efternavn er aldrig det samme navn i to former", () => {
  const names = tradition("Søren, Hunter, Angelo, Jan, Li", "Sørensen, Hunt, D'Angelo, Janssens, Liu, Lund");
  const seen = new Set(Array.from({ length: 60 }, (_, seed) =>
    dealNames([0, 1, 2, 3, 4].map((i) => ({ key: `${i}`, names })), { taken: new Set(), avoid: new Set(), seed }).map(full)).flat());
  for (const name of ["Søren Sørensen", "Hunter Hunt", "Angelo D'Angelo", "Jan Janssens"]) assert.ok(!seen.has(name), name);
  assert.ok(seen.has("Li Liu"));
});

test("aldrig en kendt rytter, aldrig ens for- og efternavn og aldrig et for langt navn", () => {
  const names = tradition("Aron, Gíl, Christoffer-Emmanuel, Bo", "Gil, Aron, Vandenbroucke-Lefebvre, Lund, Berg, Falk");
  const avoid = new Set([foldNameNordic("Bo Lund")]);
  for (let seed = 0; seed < 60; seed++) {
    for (const name of dealNames([0, 1, 2, 3, 4].map((i) => ({ key: `${i}`, names })), { taken: new Set(), avoid, seed })) {
      assert.notEqual(full(name), "Bo Lund");
      assert.notEqual(foldNameNordic(name.firstname), foldNameNordic(name.lastname));
      assert.ok(full(name).length <= MAX_FULL_NAME_LENGTH, full(name));
    }
  }
});
