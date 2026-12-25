// #9504: alle veje på den nye side, der kan gemme en tom trup, siger det til serveren (så den huskes som
// ryddet). Den gamle side sender aldrig flaget. Komponenternes ledninger pinnes på kilden (ingen jsdom);
// selve reglerne er prøvet i lib/planningWorkbench.test.ts og backend/lib/clearedSquad9504.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("#9504: fladens gem bruger reglen, der tillader en ryddet trup, og Kassér henter løbet igen efter et gem uden svar", () => {
  const src = read("./RaceWorkbench.tsx");
  assert.match(src, /squadSaveErrors\(sel, \(\) => validateSelectionClient\(/);
  assert.match(src, /if \(writeOutcomeUnknown\(res\)\) setUnsure\(true\);/);
  assert.match(src, /if \(latest\.current\.unsure\) await gate\.run\("read", async \(\) => \{ await onReread\?\.\(race\.id, await fetchSaved\(\{ keepEdits: false \}\)\); \}\);/);
});

test("#9504: ligger løbet i Handlinger-kladden, siger fladen intet om den gamle trup ved siden af kladdens linje", () => {
  assert.match(read("./RaceWorkbench.tsx"), /const outlookText = draftKind\s*\? null/);
  assert.match(read("../../pages/PlanningWorkbenchPage.tsx"), /const draftKind = selected \? draft\.kinds\.get\(selected\.id\) \?\? null : null;[\s\S]*draftKind=\{draftKind\}/);
});

test("#9504: kan serveren ikke se, om løbet er ryddet, siger begge flader det, på alle sprog", () => {
  for (const src of ["./RaceWorkbench.tsx", "../race/RaceSelectionPanel.jsx"]) assert.match(read(src), /selection\.clearedUnknown/, src);
  for (const lng of ["en", "da", "es", "fr", "nl"]) assert.ok(JSON.parse(read(`../../../public/locales/${lng}/races.json`)).selection.clearedUnknown, lng);
});

test("#9504: konsekvensen er samme sætning alle steder, på alle sprog, med antal løb", () => {
  for (const src of ["./RaceWorkbench.tsx", "./BulkActions.tsx", "../race/RaceSelectionPanel.jsx", "../racehub/RaceColumn.jsx"]) {
    assert.match(read(src), /selection\.clearedOutcome/, src);
  }
  for (const lng of ["en", "da", "es", "fr", "nl"]) {
    const { selection } = JSON.parse(read(`../../../public/locales/${lng}/races.json`));
    const one = /one \{([^}]+)\}/.exec(selection.clearedOutcome)?.[1] ?? "";
    assert.ok(one, lng);
    assert.match(selection.clearedOutcome, /other \{[^}]*#[^}]*\}/, `${lng}: antallet står i sætningen`);
    assert.ok(selection.clearHint.toLowerCase().endsWith(one.toLowerCase()), `${lng}: knappens tekst og udfaldet er samme ord`);
  }
});

test("#9504: kun et tryk på Ryd udtagelse er en rydning; sæsonvisningen har ingen og sender aldrig mærket", () => {
  assert.doesNotMatch(read("../racehub/SeasonMatrix.jsx"), /withClearedMark|cleared:/);
  const board = read("../racehub/RaceHubBoard.jsx");
  assert.match(board, /rememberClears = false/);
  assert.match(board, /withClearedMark\([^;]*, rememberClears && sel\.cleared === true\);/);
  assert.match(read("../../pages/PlanningWorkbenchPage.tsx"), /<RaceHubBoard [^>]*rememberClears/);
  assert.doesNotMatch(read("../../pages/PlanningHubPage.jsx"), /rememberClears|embedded/);
});
