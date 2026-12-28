// #8458: advarslen når kaptajnen eller co-kaptajnen får "Kør roligt i mål".
import test from "node:test";
import assert from "node:assert/strict";
import { rideInWarning, type StagePlanLeg } from "./StagePlanModel.ts";

const rideInLast: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "final_km" } }];
const rideInWhenDropped: StagePlanLeg[] = [{ task: "breakaway" }, { task: "ride_in", from: { at: "dropped" } }];
const forResult: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "ride_for_result", from: { at: "final_km" } }];

test("#8458: kaptajn og co-kaptajn med valgt Kør roligt i mål giver advarsel", () => {
  assert.equal(rideInWarning(rideInLast, "captain"), true);
  assert.equal(rideInWarning(rideInLast, "co_captain"), true);
  assert.equal(rideInWarning([{ task: "ride_in" }], "captain"), true);
});

test("#8458: hjælpere, jægere, spurtkaptajn og fri rolle får ingen advarsel", () => {
  for (const role of ["helper", "luxury_helper", "hunter", "sprint_captain", "free_role", null]) {
    assert.equal(rideInWarning(rideInLast, role), false, String(role));
  }
});

test("#8458: den automatiske sidste del, når han er sat, tæller ikke", () => {
  assert.equal(rideInWarning(rideInWhenDropped, "captain"), false);
});

test("#8458: uden Kør roligt i mål eller uden plan ingen advarsel", () => {
  assert.equal(rideInWarning(forResult, "captain"), false);
  assert.equal(rideInWarning(null, "captain"), false);
  assert.equal(rideInWarning([], "co_captain"), false);
});

// Fladerne: repoet kører node --test uden jsdom, så koblingen pinnes på kilden (samme mønster som RaceTacticsTab.contract.test.js).
import { readFileSync } from "node:fs";
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("#8458: taktikfanen bruger reglen på spillerens egen plan (legs), ikke forslaget", () => {
  assert.match(src("./RaceTacticsTab.jsx"), /rideInWarning:\s*rideInWarning\(legs,\s*tacticsRoleValue\)/);
});

test("#8458: tabellen, telefonens kort og arket viser den samme linje", () => {
  assert.match(src("../tactics/TacticsBoardV6c.tsx"), /warning:\s*\[r\.roleNote, r\.rideInWarning \? t\("rideInCaptainWarning"\) : null\]/);
  const table = src("../tactics/TacticsRiderTable.tsx");
  assert.match(table, /export function TacticsWarningLine/);
  assert.match(table, /!shown && row\.warning/, "ses også uden åbne ordrer");
  const phone = src("../tactics/mobile/TacticsPhoneBoard.tsx");
  assert.equal((phone.match(/<TacticsWarningLine text=\{row\.warning\}/g) || []).length, 2, "kortet og arket");
  // TASTE: ingen farvet boks, ikke guld.
  assert.doesNotMatch(table.slice(table.indexOf("export function TacticsWarningLine"), table.indexOf("/** Navnecellen")), /bg-|cz-accent|shadow/);
});

test("#8458: planlægningen (StagePlanBoard) viser linjen på en åben etape", () => {
  assert.match(src("./StagePlanBoard.tsx"), /!stageLocked && rideInWarning\(legs, roleFor\(rider\)\)/);
});

test("#8458: teksten findes på fem sprog i begge navnerum, DA med ejerens ordlyd", () => {
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const tactics = JSON.parse(src(`../../../public/locales/${lang}/tactics.json`));
    const races = JSON.parse(src(`../../../public/locales/${lang}/races.json`));
    assert.ok(tactics.rideInCaptainWarning, `${lang} tactics`);
    assert.equal(races.stagePlan.rideInCaptainWarning, tactics.rideInCaptainWarning, `${lang} races`);
  }
  assert.equal(JSON.parse(src("../../../public/locales/da/tactics.json")).rideInCaptainWarning, "Han kører roligt i finalen og kan miste tid i klassementet.");
});
