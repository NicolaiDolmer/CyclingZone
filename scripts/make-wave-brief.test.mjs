// scripts/make-wave-brief.test.mjs
// ============================================================
// Tests for boelge-brief-generatoren (#4918). Sikrer at de faste,
// bindende blokke ALTID er med i en genereret brief - uanset input -
// saa en brief aldrig kan glemme livstegn-reglen eller heredoc-forbuddet
// slik det skete manuelt 5-6/9.
// Run: node --test scripts/make-wave-brief.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CI_GUARDS, generateBrief, needsFrozenGolden, resolveWorktreePath } from "./make-wave-brief.mjs";

const baseConfig = {
  issue: 4918,
  slug: "chore-4918-wave-ops",
  branch: "chore/4918-wave-ops",
  model: "sonnet",
  title: "[ops] Stall-watch hvert 15. min",
  scopeText: "Byg stall-watch paa branch-fremdrift.",
  ownership: ["scripts/wave-lane-watch.ps1"],
  tier: "TARGETED",
  verifyCommands: ["node --test scripts/wave-lane-watch.test.mjs"],
};

test('#5509: build brief requires measured before-state and stops when already green', () => {
  const brief = generateBrief(baseConfig);
  assert.match(brief, /FOER kode:.*prod SQL\/endpoint \+ maalt resultat \+ player-report-evidence/);
  assert.match(brief, /already-green.*STOP.*byg intet/);
  assert.match(brief, /Admission erstatter aldrig mandat, SSOT eller byggestop/);
  const investigation = generateBrief({ ...baseConfig, kind: 'investigate' });
  assert.doesNotMatch(investigation, /# Maalt foerstatus/);
  assert.match(investigation, /bygger INTET/);
});

test("kraever paakraevede felter", () => {
  assert.throws(() => generateBrief({}), /issue/);
  assert.throws(() => generateBrief({ issue: 1 }), /slug/);
});

// 18/9: to workers lagde balance-tal og holdnavne i det offentlige repo, fordi
// reglen kun stod i AGENTS.md og ikke i den brief de faktisk laeste.
test("indeholder offentligheds-reglen (hard rule 17 + anonymisering) uanset input", () => {
  const brief = generateBrief(baseConfig);
  assert.match(brief, /REPOET ER OFFENTLIGT/);
  assert.match(brief, /balance-internals\//);
  assert.match(brief, /holdnavne/);
});

test("indeholder heredoc-forbuddet og guard-commit-kaeden", () => {
  const brief = generateBrief(baseConfig);
  assert.match(brief, /Heredoc er FORBUDT/);
  assert.match(brief, /guard-commit-branch\.sh/);
  assert.match(brief, /git commit -F/);
});

test("indeholder LIVSTEGN-blokken med 10-min og 15-min reglerne", () => {
  const brief = generateBrief(baseConfig);
  assert.match(brief, /# Livstegn/);
  assert.match(brief, /Inden 10 min/);
  assert.match(brief, /hvert 15\. minut/);
  assert.match(brief, /Tavshed >45 min/);
});

test("indeholder TIER WAVE-verifikationsblokken", () => {
  const brief = generateBrief(baseConfig);
  assert.match(brief, /Verifikation, niveau TIER WAVE/);
  assert.match(brief, /TARGETED/);
  assert.match(brief, /preflight-pr\.ps1/);
});

test("kraever hele pakkens testsuite som i CI foer gh pr ready (ejer 8/10, #6348)", () => {
  for (const tier of ["TARGETED", "FULL"]) {
    const brief = generateBrief({ ...baseConfig, tier });
    assert.match(brief, /Hele pakkens test \+ lint \+ de typiske CI-vagter/);
    assert.match(brief, /npm --prefix frontend test/);
    assert.match(brief, /npm --prefix backend test/);
    // Review #6357 M4: catch- og log-vagten hoerer under backend (det er dér #6348's fejl opstod).
    assert.match(brief, /backend\/ roert:[^]*lint-swallowed-catches\.mjs[^]*railway-log-watch\.test\.mjs[^]*scripts\/ eller \.github\/ roert/);
    assert.match(brief, /Merge `origin\/main` ind og koer det igen lige foer `gh pr ready`/);
  }
});

test("FULL-tier skifter verifikationsteksten men beholder e2e-slot-reglen", () => {
  const brief = generateBrief({ ...baseConfig, tier: "FULL" });
  assert.match(brief, /KUN én worker i boelgen maa have FULL/);
  assert.match(brief, /orkestratoren ejer e2e-slottet/);
});

test("indeholder PR-skabelon med Refs, ikke Closes", () => {
  const brief = generateBrief(baseConfig);
  assert.match(brief, /Brugerverifikation/);
  assert.match(brief, /Refs #4918/);
  assert.doesNotMatch(brief, /Closes #4918/);
});

test("instruerer draft-PR ved foerste push og gh pr ready som sidste handling (CodeRabbit-attempts, 7/9)", () => {
  const brief = generateBrief(baseConfig);
  assert.match(brief, /--draft/);
  assert.match(brief, /gh pr ready/);
});

test("instruerer lokal Codex-review foer gh pr ready, maks EEN runde (ejer 16/10, tiltag B)", () => {
  const brief = generateBrief(baseConfig);
  assert.match(brief, /codex review --base origin\/main/);
  assert.match(brief, /Ret aegte fund/);
  assert.match(brief, /maks 1 lokal Codex-runde pr\. spor/);
  assert.match(brief, /koer IKKE CLI-reviewet igen, den ene runde er brugt/);
  // Den gamle "koer CLI-reviewet igen" (flere runder) maa vaere vaek - #5220
  // saetter et hardt loft paa EEN CLI-runde pr. spor.
  assert.doesNotMatch(brief, /koer CLI-reviewet igen paa den endelige committed diff/);
  const cliIdx = brief.indexOf("codex review --base origin/main");
  const readyIdx = brief.indexOf("gh pr ready <N>");
  assert.ok(cliIdx > 0 && readyIdx > cliIdx, "CLI-review skal staa FOER gh pr ready");
});

test("indeholder forbud mod watchers/dev-servere og under-agenter", () => {
  const brief = generateBrief(baseConfig);
  assert.match(brief, /watcher eller dev-server/);
  assert.match(brief, /Spawn ALDRIG under-agenter/);
});

test("aldrig 'laes det store workflow-script foerst'", () => {
  const brief = generateBrief(baseConfig);
  assert.doesNotMatch(brief, /læs det store workflow-script/i);
  assert.doesNotMatch(brief, /laes det store workflow-script/i);
});

test("bruger den angivne worktrees-rod og branch i arbejdsmappen", () => {
  const brief = generateBrief({ ...baseConfig, repoWorktreesRoot: "D:\\wt" });
  assert.match(brief, /D:\\wt\\chore-4918-wave-ops/);
  assert.match(brief, /BRANCH: chore\/4918-wave-ops/);
});

test("optionelt ejerskab-afsnit medtages naar givet", () => {
  const brief = generateBrief(baseConfig);
  assert.match(brief, /# Ejerskab/);
  assert.match(brief, /scripts\/wave-lane-watch\.ps1/);
});

test("#5997: touches giver et afsnit om delte filer; uden touches er briefen uaendret", () => {
  assert.doesNotMatch(generateBrief(baseConfig), /Delte filer/);
  const brief = generateBrief({ ...baseConfig, touches: ["frontend/src/pages/X.jsx"], sharedWith: { files: [{ path: "frontend/src/pages/X.jsx", with: [7] }], mergeOrder: [3, 7] } });
  assert.match(brief, /# Delte filer \(touches\) - kun minimal kobling/);
  assert.match(brief, /Ejede filer maa du aendre frit/);
  assert.match(brief, /minimal kobling \(faa linjer\)/);
  assert.match(brief, /deles med #7/);
  assert.match(brief, /#3 -> #7/);
});

// ===== Orkestrator-standard v2 (#5142) =====
// Hver af disse svarer til en konkret fejl fra 11/9-boelgen. De er tests og
// ikke prosa, fordi praecis den slags regler er dem der forsvinder naar en
// brief skrives i haanden under tidspres.

test("kraever draft-PR inden 30 min", () => {
  const brief = generateBrief(baseConfig);
  assert.match(brief, /Draft-PR'en SKAL eksistere senest 30 min/);
});

test("giver lanen sin egen scratch-mappe og en commit-besked-fil med branch-slug uden for worktreet", () => {
  const brief = generateBrief(baseConfig);
  // Egen mappe pr. lane (11/9: to workers delte scratchpad-sti).
  assert.match(brief, /SCRATCH-MAPPE \(kun din\): C:\\Dev\\CyclingZone-worktrees\\\.wave-scratch\\chore-4918-wave-ops/);
  // Slug i filnavnet, og filen ligger IKKE under selve worktreet.
  assert.match(brief, /msg-chore-4918-wave-ops\.txt/);
  assert.doesNotMatch(brief, /CyclingZone-worktrees\\chore-4918-wave-ops\\msg-/);
  assert.match(brief, /commit -F "C:\\Dev\\CyclingZone-worktrees\\\.wave-scratch\\chore-4918-wave-ops\\msg-chore-4918-wave-ops\.txt"/);
});

test("tvinger tunge kommandoer gennem verifikations-semaforen", () => {
  const brief = generateBrief(baseConfig);
  assert.match(brief, /verify-lock\.ps1" -Max 2 -Timeout 1800 --/);
  assert.match(brief, /Maks 2 saadanne koerer ad gangen/);
  // Preflight er wrappet paa den lette plads, ikke i koeen bag hele suiter.
  const preflightLine = brief.split("\n").find((l) => l.includes("preflight-pr.ps1") && l.includes("foer push"));
  assert.ok(preflightLine && /verify-lock\.ps1" -Light -Timeout 1800 --/.test(preflightLine), "preflight skal koeres paa den lette plads");
});

test("forbyder baggrundsjob og 'vent paa monitoren'", () => {
  const brief = generateBrief(baseConfig);
  assert.match(brief, /INGEN baggrundsjob/);
  assert.match(brief, /FORGRUNDEN/);
  assert.match(brief, /venter paa monitoren/);
});

test("TARGETED forbyder fuld e2e og verify-local", () => {
  const brief = generateBrief(baseConfig);
  assert.match(brief, /FORBUDT paa TARGETED/);
  assert.match(brief, /npm run test:e2e/);
  assert.match(brief, /verify-local\.ps1/);
});

test("npm install er forbudt som default, tilladt med ownNodeModules", () => {
  const uden = generateBrief(baseConfig);
  assert.match(uden, /`npm install`\/`npm ci` er FORBUDT i dette worktree/);
  assert.doesNotMatch(uden, /opret dit worktree med .scripts\/new-worktree\.ps1/);

  const med = generateBrief({ ...baseConfig, ownNodeModules: true });
  assert.match(med, /opret dit worktree med .scripts\/new-worktree\.ps1/);
  assert.doesNotMatch(med, /`npm install`\/`npm ci` er FORBUDT/);
});

// #5143: naer-haendelse 11/9 - en dependency-lane fik besked om at koere `npm
// install` i et worktree med junction-node_modules. Linjen skal staa for ALLE
// laner (default OG ownNodeModules), saa den ikke kun findes i det ene tilfaelde.
test("indeholder 'koer ALDRIG npm install i et worktree med junction' for ALLE laner", () => {
  const uden = generateBrief(baseConfig);
  const med = generateBrief({ ...baseConfig, ownNodeModules: true });
  const universalLine = /Koer ALDRIG npm install i et worktree med junction-node_modules/;
  assert.match(uden, universalLine);
  assert.match(med, universalLine);
});

test("ownNodeModules-lanen faar besked om selv at oprette worktree/koere npm ci", () => {
  const med = generateBrief({ ...baseConfig, ownNodeModules: true });
  assert.match(med, /-OwnNodeModules/);
  assert.match(med, /koerer selv .npm ci. for hver package\.json-mappe/);
});

test("scratchRoot kan overstyres", () => {
  const brief = generateBrief({ ...baseConfig, scratchRoot: "D:\\scratch" });
  assert.match(brief, /D:\\scratch\\chore-4918-wave-ops/);
});

// ===== Boelge-kvalitet 2.0 (#7587) =====

test("#7587 punkt 1: CI-vagterne (ratchet, typecheck-baseline, registry) koeres lokalt foer push", () => {
  for (const tier of ["TARGETED", "FULL"]) {
    const brief = generateBrief({ ...baseConfig, tier });
    assert.match(brief, /CI-vagterne lokalt FOER push \(bindende, #7587\)/);
    for (const g of CI_GUARDS) {
      assert.ok(brief.includes(g.cmd), `briefen mangler CI-vagten ${g.name} (${g.cmd})`);
      assert.ok(brief.includes(`CI-jobbet ${g.name}`), `briefen skal navngive CI-jobbet ${g.name}`);
    }
    // De tunge vagter (tsc) gaar gennem semaforen.
    assert.match(brief, /verify-lock\.ps1" -Max 2 -Timeout 1800 -- node scripts\/check-ts-core-ratchet\.mjs/);
    assert.match(brief, /verify-lock\.ps1" -Max 2 -Timeout 1800 -- node scripts\/ci\/typecheck-baseline\.mjs/);
    assert.match(brief, /haev ALDRIG budgettet/);
  }
  assert.deepEqual(CI_GUARDS.map((g) => g.name), ["ts-core-ratchet", "frontend-typecheck-baseline", "feature-registry-check"]);
});

test("#7587 punkt 1: CI-vagternes kommandoer er de samme som CI-workflowene koerer", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const files = { "ts-core-ratchet": "ts-core-ratchet.yml", "frontend-typecheck-baseline": "frontend-typecheck.yml", "feature-registry-check": "feature-registry-check.yml" };
  for (const g of CI_GUARDS) {
    const wf = readFileSync(path.join(root, ".github", "workflows", files[g.name]), "utf8");
    assert.ok(wf.includes(`run: ${g.cmd}`), `${files[g.name]} koerer ikke laengere \`${g.cmd}\` - ret CI_GUARDS i make-wave-brief.mjs`);
    assert.ok(existsSync(path.join(root, g.cmd.split(" ")[1])), `${g.cmd.split(" ")[1]} findes ikke`);
  }
});

test("#7587 punkt 1: lanen laeser CI selv EEN gang efter push og retter roedt foer den melder faerdig", () => {
  const brief = generateBrief(baseConfig);
  assert.match(brief, /Laes CI selv efter push \(bindende, #7587\)/);
  assert.match(brief, /`gh pr checks <N>` EEN gang efter dit sidste push/);
  assert.match(brief, /gh run view <run-id> --log-failed/);
  assert.match(brief, /Aldrig `--watch`/);
  assert.match(brief, /samme roede symptom to gange = STOP/);
  assert.match(brief, /CI-status fra dit sidste `gh pr checks <N>`/, "slutrapporten skal have CI-status");
});

test("#7587 punkt 3: hard rule 17 gaelder ogsaa forklarende kode-kommentarer, for alle byggespor", () => {
  for (const extra of [{}, { ownNodeModules: true }, { tier: "FULL" }]) {
    const brief = generateBrief({ ...baseConfig, ...extra });
    assert.match(brief, /Hard rule 17 gaelder OGSAA forklarende kode-kommentarer \(#7587\)/);
    assert.match(brief, /praecise formel, vaegt, taerskel eller dit parametervalg i en kommentar/);
  }
});

test("#7587 punkt 2: motor/traening faar frossen-golden-blokken mod merge-base, andre spor kun reglen", () => {
  const plain = generateBrief(baseConfig);
  assert.match(plain, /bevises mod en FROSSET kopi af merge-base-koden/, "reglen staar i alle byggebriefs");
  assert.doesNotMatch(plain, /# Frossen golden/);
  for (const extra of [
    { ownership: ["backend/lib/engine/stageSim.ts"] },
    { touches: ["backend/lib/trainingEngine.js"] },
    { scopeText: "Ny kontakt i motoren for sprintere" },
  ]) {
    const brief = generateBrief({ ...baseConfig, ...extra });
    assert.match(brief, /# Frossen golden \(motor\/traening bag kontakt, bindende, #7587\)/, JSON.stringify(extra));
    assert.match(brief, /merge-base HEAD origin\/main/);
    assert.match(brief, /worktree add --detach "C:\\Dev\\CyclingZone-worktrees\\\.wave-scratch\\chore-4918-wave-ops\\golden-base"/);
    assert.match(brief, /genereres ALDRIG igen med den nye kode/);
    assert.match(brief, /aldrig raa `git worktree remove`/);
    assert.match(brief, /Remove-WorktreeSafely/);
  }
  assert.equal(needsFrozenGolden({ ownership: ["docs/X.md"], scopeText: "doc" }), false);
  assert.equal(needsFrozenGolden({ ownership: ["backend/lib/engine/"] }), true);
  // Investigate-spor bygger intet og faar ingen golden-blok.
  assert.doesNotMatch(generateBrief({ ...baseConfig, kind: "investigate", ownership: ["backend/lib/engine/x.ts"] }), /# Frossen golden/);
});

test("#7587 punkt 8: worktreePath genbruger et eksisterende worktree med andet mappenavn end slug", () => {
  const brief = generateBrief({ ...baseConfig, worktreePath: "C:/dev/CyclingZone-worktrees/fix-7516-no-fetch" });
  assert.match(brief, /ABSOLUT WORKING DIR: C:\\dev\\CyclingZone-worktrees\\fix-7516-no-fetch\n/);
  assert.match(brief, /guard-commit-branch\.sh" chore\/4918-wave-ops "C:\\dev\\CyclingZone-worktrees\\fix-7516-no-fetch"/);
  assert.doesNotMatch(brief, /CyclingZone-worktrees\\chore-4918-wave-ops"/, "slug-stien maa ikke snige sig ind som arbejdsmappe");
  // Scratch-mappen foelger stadig slug (den er boelgens, ikke worktreets).
  assert.match(brief, /\.wave-scratch\\chore-4918-wave-ops\\msg-chore-4918-wave-ops\.txt/);
  assert.equal(resolveWorktreePath({}, "D:\\wt", "a-b"), "D:\\wt\\a-b");
  assert.equal(resolveWorktreePath({ worktreePath: "C:\\x\\y\\" }, "D:\\wt", "a-b"), "C:\\x\\y");
  assert.throws(() => generateBrief({ ...baseConfig, worktreePath: "relativ/sti" }), /absolut Windows-sti/);
});

// ===== kind: "investigate" (#5220) =====

test("kind: 'build' (default) faar INGEN undersoegelsesspor-blok", () => {
  const brief = generateBrief(baseConfig);
  assert.doesNotMatch(brief, /# Undersoegelsesspor/);
  assert.doesNotMatch(brief, /bekraeftet \+ fix-plan/);
});

test("kind: 'investigate' skriver den tvungne aflevering ordret ind i briefen", () => {
  const brief = generateBrief({ ...baseConfig, kind: "investigate" });
  assert.match(brief, /# Undersoegelsesspor \(kind: investigate, #5220\)/);
  assert.match(brief, /fast vindue paa 60 min, IKKE forlaengeligt/);
  assert.match(brief, /"bekraeftet \+ fix-plan"/);
  assert.match(brief, /"afvist \+ bevis-test"/);
  assert.match(brief, /Lever ALDRIG et tredje svar/);
});

// CodeRabbit (#5220): et undersoegelsesspor bygger ingen kode - briefen maa
// IKKE kraeve livstegn, TIER-verifikation, CodeRabbit-CLI eller gh pr ready.
test("kind: 'investigate' udelader ALLE build-only-blokke (livstegn, TIER-verifikation, PR-skabelon)", () => {
  const brief = generateBrief({ ...baseConfig, kind: "investigate" });
  assert.doesNotMatch(brief, /# Livstegn/);
  assert.doesNotMatch(brief, /# Verifikation, niveau TIER WAVE/);
  assert.doesNotMatch(brief, /# PR-skabelon/);
  assert.doesNotMatch(brief, /codex review/);
  assert.doesNotMatch(brief, /^- .*`gh pr ready <N>`/m, "intet trin markerer PR'en klar");
  assert.match(brief, /Dette spor bygger INTET/);
});

// #8233: to gange 16/11 endte et undersoegelsesspors resultat kun i scratch.
// Rapporten skal committes bag guarden og leveres i en draft-PR.
test("#8233: kind: 'investigate' med deliverPr leverer rapporten i en draft-PR, aldrig kun i scratch", () => {
  const brief = generateBrief({ ...baseConfig, kind: "investigate", deliverPr: true });
  assert.match(brief, /# Leverance \(#8233, bindende\)/);
  assert.match(brief, /docs\/audits\/undersoegelse-chore-4918-wave-ops\.md/);
  assert.match(brief, /guard-commit-branch\.sh" chore\/4918-wave-ops /, "commit kun bag guarden paa sporets branch");
  assert.match(brief, /gh pr create --draft --base main --head chore\/4918-wave-ops /);
  assert.match(brief, /Refs #4918/);
  assert.doesNotMatch(brief, /Closes #4918/);
  assert.match(brief, /aldrig `gh pr ready`, aldrig merge/);
  assert.match(brief, /not-delivered/);
  assert.match(brief, /kun den linje taeller som levering/);
  assert.doesNotMatch(brief, /ingen push, ingen PR/, "den gamle 'ingen PR'-regel maa ikke staa tilbage");
});

// Codex-fund (#8233): Codex-runtimen (codex-wave.mjs) koerer undersoegelser med
// read-only .git og kalder generateBrief uden deliverPr - dens brief er uaendret.
test("#8233: kind: 'investigate' uden deliverPr beholder den gamle 'ingen PR'-brief", () => {
  const brief = generateBrief({ ...baseConfig, kind: "investigate" });
  assert.doesNotMatch(brief, /# Leverance/);
  assert.doesNotMatch(brief, /guard-commit-branch\.sh/);
  assert.doesNotMatch(brief, /gh pr create/);
  assert.match(brief, /intet commit, ingen push, ingen PR/);
});

test("et ugyldigt kind falder tilbage til 'build' (ingen undersoegelsesspor-blok)", () => {
  const brief = generateBrief({ ...baseConfig, kind: "noget-andet" });
  assert.doesNotMatch(brief, /# Undersoegelsesspor/);
});
