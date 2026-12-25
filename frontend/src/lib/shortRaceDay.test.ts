import test from "node:test";
import assert from "node:assert/strict";
import { shortRaceDay } from "./shortRaceDay.ts";

test("ugedag, dag og måned på spillerens sprog; midt i en sætning beholder dansk sit punktum, til sidst gør den ikke", () => {
  assert.equal(shortRaceDay("2026-12-31", "en"), "Thu 31 Dec");
  assert.equal(shortRaceDay("2026-12-31", "da"), "tors. 31. dec.");
  assert.equal(shortRaceDay("2026-12-31", "da", { endsSentence: true }), "tors. 31. dec");
  assert.equal(shortRaceDay("2027-01-05", "nl", { endsSentence: true }), "di 5 jan");
});

test("et tidspunkt vises i den ønskede tidszone, og ukendt dato er tom", () => {
  assert.equal(shortRaceDay("2026-12-31T23:30:00Z", "en", { timeZone: "Europe/Copenhagen" }), "Fri 1 Jan");
  assert.equal(shortRaceDay(null, "en"), "");
  assert.equal(shortRaceDay("vrøvl", "en"), "");
});
