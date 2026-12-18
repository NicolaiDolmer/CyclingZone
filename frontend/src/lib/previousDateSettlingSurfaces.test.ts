// #9435 "Én besked øverst" (ejer 18/12): når et gem afvises med 409 previous_date_settling,
// siger striben øverst det. Gem-fladerne bag backendens gem-vagt må ikke vise en egen
// fejlbesked oveni. Prøven holder listen ærlig: hver flade bruger vagten, og den gamle
// lokale tekst findes ikke længere.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const src = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(join(src, rel), "utf8");

// Flader, hvis gem rammer en rute bag midnightSaveGuard / plan-låsen.
const SURFACES: Record<string, RegExp> = {
  "pages/TrainingPage.jsx": /isPreviousDateSettlingError/,
  "components/training/r5/ProgramR5.tsx": /settlingGuard\(\)/,
  "components/training/r5/ProgramWeekV2.tsx": /settlingGuard\(\)/,
  "components/training/r5/GroupsTabV2.tsx": /settlingGuard\(\)/,
  "components/training/groups/TrainingGroupDialog.tsx": /settlingGuard\(\)/,
  "components/training/r5/DayOverrideV1.tsx": /settlingGuard\(\)/,
  "components/training/FatigueRulePanel.tsx": /settlingGuard\(\)/,
  "components/planning/SeasonMatrixView.tsx": /isPreviousDateSettlingError/,
  "pages/SeasonPlannerPage.jsx": /isPreviousDateSettlingError/,
  "components/klub/StaffPanel.jsx": /isPreviousDateSettlingError/,
  "pages/StaffOverviewPage.jsx": /isPreviousDateSettlingError/,
  "pages/StaffProfilePage.jsx": /isPreviousDateSettlingError/,
};

test("#9435 hver gem-flade bag gem-vagten tier ved previous_date_settling", () => {
  for (const [rel, guard] of Object.entries(SURFACES)) assert.match(read(rel), guard, rel);
});

test("#9435 programfanerne sender hver egen gem-fejl gennem vagten", () => {
  for (const rel of ["components/training/r5/ProgramR5.tsx", "components/training/r5/ProgramWeekV2.tsx", "components/training/r5/GroupsTabV2.tsx"]) {
    const text = read(rel);
    assert.doesNotMatch(text, /setDialogError\(true\)/, `${rel}: dialogfejl uden vagt`);
    assert.doesNotMatch(text, /(?<!quiet\()\{ tone: "error", text: tR5\("programR5\.saveError"\) \}/, `${rel}: note uden vagt`);
    assert.doesNotMatch(text, /setNote\(tR5\("programR5\.saveError"\)\)/, `${rel}: note uden vagt`);
  }
});

test("#9435 den lokale ventetekst er væk fra træningssiden", () => {
  for (const lng of ["en", "da", "fr", "es", "nl"]) {
    const training = JSON.parse(readFileSync(join(src, "..", "public", "locales", lng, "training.json"), "utf8"));
    assert.equal(training.planActionError_previous_date_settling, undefined, lng);
    assert.equal(training.trainNow?.previousSettling, undefined, lng);
  }
});
