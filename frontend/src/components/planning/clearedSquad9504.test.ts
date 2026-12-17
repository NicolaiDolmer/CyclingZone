// #9504: alle veje på den nye side, der kan gemme en tom trup, siger det til serveren (så den huskes som
// ryddet). Den gamle side sender aldrig flaget. Komponenternes ledninger pinnes på kilden (ingen jsdom);
// selve reglerne er prøvet i lib/planningWorkbench.test.ts og backend/lib/clearedSquad9504.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("#9504: fladens gem bruger reglen, der tillader en ryddet trup, og læser den ikke tilbage som bevis", () => {
  const src = read("./RaceWorkbench.tsx");
  assert.match(src, /squadSaveErrors\(sel, \(\) => validateSelectionClient\(/);
  assert.match(src, /current\.sel\.riderIds\.length === 0 \? await write\(\) : await saveSelectionWithReadback\(/);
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

test("#9504: sæsonvisningen og Fordel ryttere husker kun rydninger på den nye side", () => {
  assert.match(read("../racehub/SeasonMatrix.jsx"), /embedded \? withClearedMark\(change\) : change/);
  assert.match(read("./SeasonMatrixView.tsx"), /<SeasonMatrix\s[^>]*\bembedded\b/);
  const board = read("../racehub/RaceHubBoard.jsx");
  assert.match(board, /rememberClears = false/);
  assert.match(board, /const cleared = rememberClears && draftIdsOf\(col\)\.length === 0;/);
  assert.match(read("../../pages/PlanningWorkbenchPage.tsx"), /<RaceHubBoard [^>]*rememberClears/);
  assert.doesNotMatch(read("../../pages/PlanningHubPage.jsx"), /rememberClears|embedded/);
});
