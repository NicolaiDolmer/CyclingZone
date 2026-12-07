// #7866: advarslen før låsning er koblet på begge steder, ejeren valgte 5/12 (kildekontrakt,
// node --test har ingen DOM): løbssidens fristlinje og forsidens "Næste træk". Ingen bannere.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const json = (p: string) => JSON.parse(read(p));
const LANGS = ["en", "da", "es", "fr", "nl"];

test("#7866: løbssiden bruger etapens plantilstand og viser linjen i hovedets fristlinje", () => {
  const page = read("../components/race/v6/RacePageV6.tsx");
  assert.match(page, /showLockWarning\(\{[\s\S]{0,200}planState: v6PlanState\(/);
  assert.match(page, /tTactics\("hero\.lockWarning"\)/);
  assert.match(page, /lockWarning=\{lockWarning\}/);
  const hero = read("../components/race/v6/V6RaceHeroCard.tsx");
  assert.match(hero, /data-race-lock-warning/);
  assert.doesNotMatch(hero.slice(hero.indexOf("data-race-lock-warning"), hero.indexOf("data-race-lock-warning") + 400), /bg-|shadow|role="alert"/, "ingen boks eller banner");
});

test("#7866: forsiden lægger punktet i Næste træk, ingen ekstra boks", () => {
  const dash = read("../pages/DashboardPage.jsx");
  assert.match(dash, /useLockWarnings7866\(todayStages\.cards, nowMs\)/);
  assert.match(dash, /lockWarnings=\{lockWarnings\}/);
  const card = read("../components/NextActionsCard.jsx");
  assert.match(card, /nextActions\.lockWarningStage/);
  assert.match(card, /nextActions\.lockWarningOneDay/);
  assert.match(card, /tab=tactics/);
  const hook = read("../hooks/useLockWarnings7866.ts");
  assert.match(hook, /=== "not_saved"/, "kun Ikke gemt tæller");
});

test("#7866: teksterne findes på alle sprog og siger plan OG kaptajn", () => {
  for (const l of LANGS) {
    const tac = json(`../../public/locales/${l}/tactics.json`);
    const dash = json(`../../public/locales/${l}/dashboard.json`);
    assert.ok(tac.hero.lockWarning, `${l} hero.lockWarning`);
    for (const k of ["lockWarningStage", "lockWarningOneDay"]) {
      const s = dash.nextActions[k];
      assert.ok(s?.includes("{race}") && s.includes("{minutes"), `${l} ${k}`);
      assert.doesNotMatch(s, /—/, "ingen em-dash");
    }
    assert.ok(dash.nextActions.lockWarningStage.includes("{stage}"));
  }
  assert.equal(json("../../public/locales/da/tactics.json").hero.lockWarning, "Ingen gemt plan og ingen kaptajn");
  assert.equal(json("../../public/locales/en/tactics.json").hero.lockWarning, "No saved plan and no captain");
});

test("#7866: forsiden advarer ikke, når alle holdets ryttere er udgået (samme regel som løbssiden)", () => {
  const hook = read("../hooks/useLockWarnings7866.ts");
  assert.match(hook, /if \(activeRiders\(riders\)\.length === 0\) return null;/);
});
