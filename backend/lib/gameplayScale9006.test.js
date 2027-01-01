// #9006: nedkørsel tæller ikke i den viste klassementsrating, men nye rytteres fødsel og
// startevner skal være præcis som før. Tallene er lavet med koden på main før #9006
// (gameplayScale9006.mjs mod b39ab49750) og må ikke regnes om med den nye kode.
import test from "node:test";
import assert from "node:assert/strict";

import * as birth from "./bornToType9868.ts";
import * as derivation from "./abilityDerivation.js";
import { birthPrint, fillPrint } from "./gameplayScale9006.mjs";

test("#9006: nye klassementstalenter fødes som før", () => {
  assert.equal(birthPrint(birth), "5a573c5408460b3fef3f2b064f53c19738a1f12a46e7da6e1bfcf4aa809f44d8");
});

test("#9006: startholdenes fyld-klemme giver de samme evner som før", () => {
  assert.equal(fillPrint(derivation), "8eb33dac0d4d4a0eeb04256fd5ffd4d3adb9368342f93ce3aeb4cd4e772107cc");
});
