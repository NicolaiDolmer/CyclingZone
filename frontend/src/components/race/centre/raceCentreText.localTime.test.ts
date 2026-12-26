// #9090: Løbscenteret viser spillerens egen tid, også når dagen er en anden end i Danmark.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { TFunction } from "i18next";
import { clockTime, startsOnOwnToday, startText } from "./raceCentreText.ts";

const savedTz = process.env.TZ;
test.before(() => { process.env.TZ = "America/Los_Angeles"; });
test.after(() => { if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz; });

const t = ((key: string, opts?: { day: string; time: string }) =>
  opts ? `${opts.day} ${opts.time}` : key.split(".").at(-1)) as unknown as TFunction;

test("klokkeslættet er spillerens eget", () => {
  assert.equal(clockTime(Date.parse("2026-12-17T14:00:00Z")), "06:00");
});

test("kortet siger aldrig både ingen løb i dag og i dag kl.", () => {
  const now = Date.parse("2026-12-17T20:00:00Z");
  assert.equal(startsOnOwnToday(Date.parse("2026-12-17T23:30:00Z"), now), true);
  assert.equal(startsOnOwnToday(Date.parse("2026-12-18T11:00:00Z"), now), false);
  const lead = readFileSync(new URL("./LeadRace.tsx", import.meta.url), "utf8");
  assert.match(lead, /!today && !startsOnOwnToday\(race\.scheduledMs, nowMs\) && <NoRaceToday/);
});

test("i dag og i morgen følger spillerens egen dag", () => {
  // 23:30Z er 00:30 næste dag i Danmark, men stadig samme eftermiddag i Los Angeles.
  const now = Date.parse("2026-12-17T20:00:00Z");
  assert.equal(startText(Date.parse("2026-12-17T23:30:00Z"), now, t), "Today 15:30");
  assert.equal(startText(Date.parse("2026-12-18T11:00:00Z"), now, t), "Tomorrow 03:00");
});
