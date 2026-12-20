import assert from "node:assert/strict";
import test from "node:test";
import {
  isMidnightSettledDate,
  isTrainingDateDue,
  parseTrainingMidnightFrom,
  readTrainingMidnightFrom,
  TRAINING_MIDNIGHT_FROM_KEY,
  trainingDayOpensAtHour,
} from "./trainingMidnight.js";

test("#9435 kontakten: manglende nøgle og off er slukket, en dato er tændt", () => {
  assert.equal(parseTrainingMidnightFrom(null), null);
  assert.equal(parseTrainingMidnightFrom("off"), null);
  assert.equal(parseTrainingMidnightFrom('"off"'), null);
  assert.equal(parseTrainingMidnightFrom("2026-12-22"), "2026-12-22");
  assert.equal(parseTrainingMidnightFrom('"2026-12-22"'), "2026-12-22");
});

test("#9435 kontakten: en ugyldig værdi kaster i stedet for at gætte", () => {
  for (const value of ["on", "", "22-12-2026", "2026-13-40", "2026-02-30", 20261222]) {
    assert.throws(() => parseTrainingMidnightFrom(value), /training_midnight_from/);
  }
});

test("#9435 datoer fra tændingsdatoen afregnes kl. 24, tidligere datoer kl. 20", () => {
  assert.equal(isMidnightSettledDate("2026-12-21", "2026-12-22"), false);
  assert.equal(isMidnightSettledDate("2026-12-22", "2026-12-22"), true);
  assert.equal(isMidnightSettledDate("2026-12-26", "2026-12-22"), true);
  assert.equal(isMidnightSettledDate("2026-12-26", null), false);
});

test("#9435 hvornår en dato må afregnes", () => {
  const at = (tickDate, today, hour, midnightFrom) => isTrainingDateDue({ tickDate, today, hour, midnightFrom });
  // Slukket: dagens dato fra kl. 20, som i dag.
  assert.equal(at("2026-12-22", "2026-12-22", 19, null), false);
  assert.equal(at("2026-12-22", "2026-12-22", 20, null), true);
  // Tændt: dagens dato aldrig samme dag, heller ikke kl. 23; næste dag altid.
  assert.equal(at("2026-12-22", "2026-12-22", 20, "2026-12-22"), false);
  assert.equal(at("2026-12-22", "2026-12-22", 23, "2026-12-22"), false);
  assert.equal(at("2026-12-22", "2026-12-23", 0, "2026-12-22"), true);
  // Dagen før tændingsdatoen følger stadig kl. 20.
  assert.equal(at("2026-12-21", "2026-12-21", 20, "2026-12-22"), true);
  // En senere dato aldrig.
  assert.equal(at("2026-12-23", "2026-12-22", 23, null), false);
});

test("#9435 læsningen er streng: en læsefejl kaster", async () => {
  const client = (result) => ({
    from(table) {
      assert.equal(table, "app_config");
      const query = { select: () => query, eq: (col, key) => { assert.equal(key, TRAINING_MIDNIGHT_FROM_KEY); return query; }, maybeSingle: async () => result };
      return query;
    },
  });
  assert.equal(await readTrainingMidnightFrom(client({ data: null, error: null })), null, "manglende række = slukket");
  // Kontrol 18/12 (P1): en række med null eller en anden type er ugyldig og kaster.
  for (const value of [null, undefined, 20261222, true, {}]) {
    await assert.rejects(readTrainingMidnightFrom(client({ data: { value }, error: null })), /training_midnight_from must be/, String(value));
  }
  assert.equal(await readTrainingMidnightFrom(client({ data: { value: "2026-12-22" }, error: null })), "2026-12-22");
  await assert.rejects(readTrainingMidnightFrom(client({ data: null, error: { message: "timeout" } })), /training_midnight_from read: timeout/);
});

test("#9435 ventetallet: 24 fra og med tændingsdatoen, ellers aftenens time; læsefejl giver aftenens time", async () => {
  const client = (result) => ({ from: () => { const q = { select: () => q, eq: () => q, maybeSingle: async () => result }; return q; } });
  const on = client({ data: { value: "2026-12-22" }, error: null });
  assert.equal(await trainingDayOpensAtHour(on, { today: "2026-12-22", eveningHour: 20 }), 24);
  assert.equal(await trainingDayOpensAtHour(on, { today: "2026-12-21", eveningHour: 20 }), 20);
  assert.equal(await trainingDayOpensAtHour(client({ data: null, error: null }), { today: "2026-12-23", eveningHour: 20 }), 20);
  const reported = [];
  assert.equal(await trainingDayOpensAtHour(client({ data: null, error: { message: "timeout" } }), {
    today: "2026-12-23", eveningHour: 20, reportError: (error) => reported.push(error),
  }), 20);
  assert.equal(reported.length, 1);
});
