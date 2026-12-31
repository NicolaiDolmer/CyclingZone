// #9164 (ejer 24/12, "Noget til alle typer"): U23's korte Grand Tours fra saeson 7.
// Een tidskoersel (sidste etape), to flade etaper med massespurt, mindst een bakkeetape og
// resten bjerge efter loebets egen type. Fast regel for alle saesoner fra 7, ingen loeb ved navn.
// Junior, senior og saeson 6 er uaendrede (S3-S6's aftryk ligger i s7CalendarTargets9431.test.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateRaceStageProfiles } from "./raceStageProfileGenerator.js";
import { checkGrandTour, isGrandTourRace } from "./s5BenchmarkGate.js";
import { buildMiniEditionRow, riderTypeGoalOfStage, withMiniEditionRoutes } from "./youthMiniEditions7471.js";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__");
const youthFx = JSON.parse(readFileSync(join(FIX, "youthMiniEditions7471.json"), "utf8"));
const uuid = (/** @type {number} */ n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const minis = (/** @type {string} */ squad) => withMiniEditionRoutes(youthFx.catalog.map((/** @type {any} */ c) => ({ ...buildMiniEditionRow(c, squad), squad, retired_at: null })));
const tours = (/** @type {string} */ squad) => minis(squad).filter((/** @type {any} */ r) => isGrandTourRace(r));
const stagesOf = (/** @type {any} */ race, /** @type {number} */ season, /** @type {number} */ id) =>
  generateRaceStageProfiles({ ...race, season_id: uuid(id), season_number: season }, { profileModel: "s5" });
const isTT = (/** @type {any} */ s) => ["itt", "itt_hilly", "ttt"].includes(s.profile_type);
const isMountain = (/** @type {any} */ s) => String(s.profile_type).endsWith("mountain");

test("U23's korte Grand Tours fra S7: noget til alle ryttertyper, i hver saeson og hvert loeb", () => {
  const races = tours("u23");
  assert.equal(races.length, 3);
  for (const race of races) {
    for (const season of [7, 8, 12]) for (let id = 1; id <= 40; id++) {
      const stages = stagesOf(race, season, id);
      const label = `${race.name} S${season} id ${id}: ${stages.map((/** @type {any} */ s) => `${s.profile_type}/${s.finale_type}`).join(", ")}`;
      assert.equal(stages.length, 7, label);
      assert.equal(stages.filter(isTT).length, 1, label);
      assert.ok(isTT(stages[6]), label);
      assert.equal(stages.filter((/** @type {any} */ s) => s.profile_type === "flat" && s.finale_type === "flat_sprint").length, 2, label);
      assert.ok(stages.some((/** @type {any} */ s) => s.profile_type === "hilly"), label);
      assert.ok(stages.filter(isMountain).length >= 2, label);
      assert.ok(stages.filter(isMountain).every((/** @type {any} */ s) => s.finale_type === "long_climb"), label);
      const goals = new Set(stages.map(riderTypeGoalOfStage));
      for (const type of ["sprinter", "klatrer", "enkeltstart"]) assert.ok(goals.has(type), `${type}: ${label}`);
    }
  }
});

test("De tre loeb beholder hver sin karakter", () => {
  const signature = (/** @type {any} */ race) => stagesOf(race, 7, 1).map((/** @type {any} */ s) => s.profile_type).sort().join();
  assert.equal(new Set(tours("u23").map(signature)).size, 3);
});

test("Porten doemmer efter samme regel: den nye rute bestaar, den gamle stoppes", () => {
  for (const race of tours("u23")) {
    for (let id = 1; id <= 40; id++) {
      const ok = checkGrandTour({ ...race, stages: stagesOf(race, 7, id) }, { s6: true, s7: true });
      assert.deepEqual(ok.violations, [], `${race.name} id ${id}`);
    }
    const old = checkGrandTour({ ...race, stages: stagesOf(race, 6, 1) }, { s6: true, s7: true });
    assert.ok(old.violations.some((/** @type {string} */ v) => v.startsWith("tidskørsler 2 mod kvote 1")), old.violations.join(" | "));
    const uphill = stagesOf(race, 7, 1).map((/** @type {any} */ s) => (s.profile_type === "flat" ? { ...s, finale_type: "uphill_sprint" } : s));
    const noSprint = checkGrandTour({ ...race, stages: uphill }, { s6: true, s7: true });
    assert.ok(noSprint.violations.some((/** @type {string} */ v) => v.startsWith("massespurter 0")), noSprint.violations.join(" | "));
    const good = stagesOf(race, 7, 1);
    const broken = (/** @type {any[]} */ stages) => checkGrandTour({ ...race, stages }, { s6: true, s7: true }).violations.join(" | ");
    const flat = good.find((/** @type {any} */ s) => s.profile_type === "flat");
    assert.match(broken(good.map((/** @type {any} */ s) => (s.profile_type === "hilly" ? flat : s))), /bakkeetaper 0, mindst 1/);
    assert.match(broken([good[6], ...good.slice(0, 6)]), /tidskørslen er ikke sidste etape/);
    assert.match(broken([]), /massespurter 0, mindst 2/, "manglende etaper er et brud, ikke et kast");
  }
});

// Aftrykket er taget med koden FOER reglen og maa aldrig opdateres for at goere testen groen.
test("Junior, senior og U23's andre loeb er uaendrede fra S7", () => {
  const hash = createHash("sha256");
  for (const season of [7, 8]) for (const id of [1, 2, 3]) {
    for (const c of youthFx.catalog) hash.update(JSON.stringify(stagesOf(c, season, id)));
    for (const r of minis("junior")) hash.update(JSON.stringify(stagesOf(r, season, id)));
    for (const r of minis("u23").filter((/** @type {any} */ x) => !isGrandTourRace(x))) hash.update(JSON.stringify(stagesOf(r, season, id)));
  }
  assert.equal(hash.digest("hex"), "7ad207a06447c5a107d67449b9fb56f9071b3f6f8bd4db0e15908f62172c8806");
});
