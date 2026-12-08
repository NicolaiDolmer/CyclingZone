// #5685/#5630 · wiring-vagt: raekken bruger samme prognose, samme hurtig-valg
// og samme laas som resten af siden — ingen kopi af formler eller mutationer.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), "utf8");
const row = read("TodayRowMobile.tsx");
const page = read("../../pages/TrainingPage.jsx");

test("raekken regner ingen prognose selv (I5): kun rowForecast fra modellen", () => {
  assert.match(row, /rowForecast\(forecastFor\(rider\.id\)\)/);
  assert.doesNotMatch(row, /fetch\(|apiFetch/);
});

test("touch-targets er mindst 40 px og ingen piller", () => {
  assert.match(row, /min-h-10/);
  // #8279 (rettelse 15): Rest/Recovery/Program er 44 px (P16).
  assert.match(row, /className=\{`min-h-11 px-2 text-xs font-medium/);
  assert.doesNotMatch(row, /rounded-full|rounded-cz-pill/);
});

test("i18n en+da har alle raekkens noegler", () => {
  for (const lang of ["en", "da"]) {
    const json = JSON.parse(readFileSync(join(here, `../../../public/locales/${lang}/training.json`), "utf8"));
    for (const key of ["choice_rest", "choice_recovery", "choice_session", "groupAria", "approx", "stageToday", "locked"]) {
      assert.equal(typeof json.oneTap?.[key], "string", `${lang} oneTap.${key}`);
    }
  }
});

test("#6123 'Back to team program': raekken og tabellen rummer slottet, siden kalder begge DELETE-lag", () => {
  const reset = read("ResetToTeamProgram.tsx");
  const table = read("TrainingTodayTable.tsx");
  assert.match(row, /\{!pickMode && renderReset\?\.\(rider\.id\)\}/);
  assert.match(table, /renderReset\?\.\(row\.id\)/);
  assert.match(page, /await clearRiderWeekPlan\(riderId\)/);
  assert.match(page, /await clearPlan\(riderId\)/);
  assert.match(reset, /trainNowSaveErrorKey\(error, "resetProgram\.error"\)/);
  assert.match(reset, /disabled=\{locked \|\| busy \|\| working\}/);
  assert.match(reset, /role="status"/);
  assert.doesNotMatch(reset, /fetch\(|apiFetch/);
});

test("#6123 i18n en+da har alle nulstil-noeglerne", () => {
  for (const lang of ["en", "da"]) {
    const json = JSON.parse(readFileSync(join(here, `../../../public/locales/${lang}/training.json`), "utf8"));
    for (const key of ["action", "done", "error"]) {
      assert.equal(typeof json.resetProgram?.[key], "string", `${lang} resetProgram.${key}`);
    }
  }
});
