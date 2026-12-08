// #9213 · Rytterprofilens auktion: kun den nyeste hentning må vises.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLatestLoadGate } from "./latestLoadGate.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

test("nummeret tages ved hentning: en senere startet hentning vinder, selv om den bliver færdig først", async () => {
  const gate = createLatestLoadGate();
  const shown: string[] = [];
  // Profilen henter auktionsrækken (gammel pris) og tager nummer nu ...
  const profileSeq = gate.take();
  // ... et realtime-bud henter imens den nye pris og bliver færdig først.
  const realtime = gate.run(undefined, async () => "ny pris", (v) => shown.push(v));
  await realtime;
  // Først nu sender profilen sin gamle række videre.
  const profile = await gate.run(profileSeq, async () => "gammel pris", (v) => shown.push(v));
  assert.deepEqual(shown, ["ny pris"]);
  assert.equal(profile, "ny pris");
});

test("en overhalet indlæsning venter på den nyere og giver dens svar videre", async () => {
  const gate = createLatestLoadGate();
  const shown: string[] = [];
  const slow = deferred<string>();
  const old = gate.run(undefined, async () => "gammel", (v) => shown.push(v));
  const newer = gate.run(undefined, () => slow.promise, (v) => shown.push(v));
  let oldDone: string | null = null;
  void old.then((v) => { oldDone = v; });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(oldDone, null, "den gamle må ikke melde færdig før den nye");
  slow.resolve("ny");
  assert.equal(await old, "ny");
  assert.equal(await newer, "ny");
  assert.deepEqual(shown, ["ny"]);
});

test("taget nummer uden startet kald: den overhalede venter ikke på sig selv", async () => {
  const gate = createLatestLoadGate();
  const shown: string[] = [];
  const first = gate.run(undefined, async () => "første", (v) => shown.push(v));
  gate.take(); // en ny hentning er i gang, men har ikke kaldt run endnu
  assert.equal(await first, "første");
  assert.deepEqual(shown, []);
});

test("én indlæsning ad gangen vises som altid", async () => {
  const gate = createLatestLoadGate();
  const shown: Array<string | null> = [];
  await gate.run(undefined, async () => "a", (v) => shown.push(v));
  await gate.run(undefined, async () => null, (v) => shown.push(v));
  assert.deepEqual(shown, ["a", null]);
});
