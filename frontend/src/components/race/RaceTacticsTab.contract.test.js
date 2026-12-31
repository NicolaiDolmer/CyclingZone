// Kilde-struktur-guards for Taktik-fanen (#4613, variant A) — samme mønster som
// RaceSelectionPanel.autoSelect.test.js: repoet kører node --test uden jsdom, så
// komponent-kontrakter pinnes på kilden.
//
// Hvad der pinnes, og hvorfor det er værd at pinne:
//   1. Trinnene kommer fra serverens valid_efforts, ALDRIG en lokal femtrins-
//      liste — ellers ville et UI deployet før flag-flippet tilbyde valg
//      backenden afviser med 400 (stage_roles_invalid_effort).
//   2. Endagsløb har ingen etape-vælger, og kolonnen hedder "løbsdag".
//   3. Præcis ÉN guld-knap i fanen (TASTE P3): "Gem etape N". "Kopiér til
//      etape N" er sekundær.
//   4. Rollen kan redigeres i kolonnen (#4980), men gælder resten af løbet —
//      aldrig pr. etape, aldrig på en låst etape, og aldrig i et <select>.
//   5. Et gem rammer BEGGE endpoints for den åbne etape (#4613's hele pointe:
//      intention og ordrer hører til samme dag og samme knap).
//   6. En låst etape kan åbnes, men aldrig gemmes.
//   7. Fladen viser ingen tal ud over etapenumre og rute-match (fog of war).
//      Rute-match (#4992) er 0-100 og bevidst tilladt: det er PRÆCIS det tal
//      Hold-fanen og holdudtagelsen allerede viser for spillerens egne ryttere,
//      ikke et nyt kig ind i motoren.
//   8. Rute-match-kolonnen (#4992) står mellem ROLE og INTENTION, følger den
//      åbne etape, og er fanens ENESTE sorterbare kolonne.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(__dirname, "RaceTacticsTab.jsx"), "utf8");

test("trinnene kommer fra serverens valid_efforts, ikke fra en hardkodet liste", () => {
  // #7332: pr. etape (enkeltstart skjuler grupetto/protect), stadig fra serverens valid_efforts.
  assert.match(source, /effortsForStage\(roles\?\.valid_efforts, stageProfileType\)/);
  // Ingen lokal opremsning af de fem værdier i selve fladen.
  assert.doesNotMatch(source, /"grupetto"/);
  assert.doesNotMatch(source, /"all_out"/);
});

test("endagsløb: ingen etape-vælger, og kolonnen hedder løbsdag", () => {
  assert.match(source, /const isOneDay = stageCount <= 1;/);
  assert.match(source, /isOneDay \? \(\s*<span/);
  assert.match(source, /intention\.colIntentionRaceDay/);
  assert.match(source, /intention\.saveRaceDay/);
});

test("præcis én guld-knap: Gem er primary, Kopiér er secondary", () => {
  const primaries = source.match(/variant="primary"/g) || [];
  assert.equal(primaries.length, 1, "fanen må have præcis én guld-primær knap");
  assert.match(source, /variant="secondary"[\s\S]{0,200}intention\.copyToStage/);
  const saveButton = source.match(/<Button\b[^>]*variant="primary"[\s\S]*?<\/Button>/)?.[0] ?? "";
  assert.match(saveButton, /onClick=\{save\}/);
  assert.match(saveButton, /intention\.save/);
  assert.match(saveButton, /tacticsOrders\.save/);
});

// #4980: rollen kan nu redigeres i kolonnen (ejer-godkendt spillerønske), men
// stadig ALDRIG pr. etape: et valg skrives på alle ulåste etaper via
// applyRoleForRest, og vælgeren er den samme knap-liste som intentionen bruger
// (aldrig et <select>, som resten af fladen heller ikke har).
test("rollen redigeres for resten af løbet, aldrig pr. etape og aldrig i et <select>", () => {
  assert.doesNotMatch(source, /race_role: e\.target\.value/);
  assert.doesNotMatch(source, /<select/);
  // Kolonnen viser den EFFEKTIVE rolle (override → basis-rolle), ikke
  // race_entries-rollen alene.
  assert.match(source, /tacticsOrders\.roleLabel\.\$\{roleKey\(role\)\}/);
  assert.match(source, /const roleFor = \(rider\) =>/);
  // Uden beta-flaget rammer skrivningen editableStages (de ULÅSTE etaper).
  // #6095 (beta): "etape N og løbet ud" = ulåste etaper >= den åbne; "kun etape N"
  // = kun den åbne. Aldrig en etape FØR den åbne.
  assert.match(source, /applyRoleForRest\(\{ matrix: m, riderId, role, stages \}\)/);
  assert.match(source, /scope === "stage" \? \[activeStage\] : editableStages\.filter\(\(sn\) => sn >= activeStage\)/);
  assert.match(source, /: editableStages;/);
  // Rollerne kommer fra den delte liste, ikke fra en lokal opremsning i fladen.
  assert.match(source, /SELECTABLE_ROLES\.map/);
});

// #4980: en låst etape og en udgået rytter er ren visning — serveren afviser
// dem alligevel (stage_roles_stage_locked / stage_roles_rider_abandoned).
test("rolle-vælgeren vises ikke på låst etape eller for en udgået rytter", () => {
  assert.match(source, /const canEdit = !stageLocked && !rider\.abandoned && editableStages\.length > 0;/);
  assert.match(source, /\{canEdit && \(/);
});

// #4979: profilen for den åbne etape, over kortet — én ad gangen, og den følger
// etape-vælgeren.
test("etapeprofilen ligger over kortet og følger den åbne etape", () => {
  assert.match(source, /<RaceStageProfileRow/);
  assert.match(source, /profile=\{profileByStage\[activeStage\]\}/);
  // Rækken står FØR fanens kort i træet.
  const rowAt = source.indexOf("<RaceStageProfileRow");
  const cardAt = source.indexOf('data-testid="race-tactics-tab"');
  assert.ok(rowAt > 0 && cardAt > rowAt, "profil-rækken skal renderes over taktik-kortet");
});

test("ét gem rammer begge endpoints for den åbne etape", () => {
  // #7332: kladden normaliseres (grupetto/protect -> save paa en enkeltstart) foer diffen.
  // #7327: snapshottet (det der sendes) normaliseres; flowet bor i tacticsSaveFlow.ts.
  // asStoredBySave: kvitteringen sammenlignes med det sendte (Codex P1), saa begge sider normaliseres ens.
  assert.match(source, /const normalize = \(m, rs = riders\) => asStoredBySave\(\{ matrix: withIndividualTimeTrialEfforts\(\{ matrix: m, profileByStage \}\), riders: rs \}\);/);
  assert.match(source, /diffToOverrides\(\{ matrix: normalize\(draftSnapshot\), riders \}\)/);
  assert.match(source, /\/api\/races\/\$\{raceId\}\/stage-roles/);
  // #6647: ordren gemmes med intentionens indsats, ikke rollens "normal".
  // #8013 g: paa en kopi-etape er det kildeetapens ordre (ordersStage), ellers den aabne etape.
  // #8381: putOrders faar etapen; default er ordersStage, og dens snapshot er ordersStageSnapshot.
  assert.match(source, /const sentOrder = \(sn\) => withoutRoadOrders\(withIntentionEfforts\(orderSnapshotOf\(sn\), /); // #7317
  assert.match(source, /putOrders: \(sn = ordersStage\) => saveTacticsCard\(\{ raceId, stage: sn, order: sentOrder\(sn\), stagePlan \}\)/);
  // #9993: den samme ordre følger med rollerne, så serveren gemmer begge dele eller intet.
  assert.match(source, /orders: orderStages\.map\(\(sn\) => \(\{ stage_number: sn, order: tacticsCardBody\(\{ order: sentOrder\(sn\), stagePlan \}\) \}\)\)/);
  assert.match(source, /const orderSnapshotOf = \(sn\) => \(sn === ordersStage \? ordersStageSnapshot : ordersSnapshot\[sn\]\);/);
  assert.match(source, /const ordersStage = fillSource \?\? stage;/);
  assert.match(source, /const ordersStageSnapshot = fillSource === undefined \? orderSnapshot : /);
  // Ordrerne gemmes EFTER intentionen (runTacticsSave: putRoles foer putOrders), saa
  // en afvist intention (400) ikke efterlader en halvt gemt dag.
  const rolesAt = source.indexOf("/stage-roles`");
  const ordersAt = source.indexOf("saveTacticsCard({ raceId");
  assert.ok(rolesAt > 0 && ordersAt > rolesAt, "intentionen skal gemmes før ordrerne");
});

test("en låst etape kan åbnes, men aldrig gemmes", () => {
  assert.match(source, /if \(stageLocked \|\| !dirty\) return;/);
  assert.match(source, /const dirty = !stageLocked &&/);
  // Vælgerens knapper er IKKE disabled på låste etaper — man skal kunne se
  // tilbage på hvad man sendte dem ud med.
  assert.doesNotMatch(source, /disabled=\{locked \|\| saving\}/);
});

test("#8355: uden ændringer er Gem kun åben, når et svar om kaptajnen mangler, og så gemmes intet", () => {
  // Samme regel på begge gem-knapper (klassisk kort og fælles panel).
  assert.equal(source.split('!(dirty || roleQuestionOpen) || saving || status === "conflict"').length - 1, 2);
  // Kun rollevælgeren kan åbne knappen, og kun mens dens spørgsmål er ubesvaret.
  assert.match(source, /const setRoleQuestionOpen = useCallback\(.* => setQuestionsOpen\(\(n\) => n \+ \(on \? 1 : -1\)\), \[\]\);/);
  assert.match(source, /const roleQuestionOpen = questionsOpen > 0;/);
  assert.equal(source.split("setRoleQuestionOpen").length - 1, 1 + source.split("onAsking={setRoleQuestionOpen}").length - 1);
  assert.match(source, /const unanswered = askRole != null && losingFor\(askRole\) != null;/);
  assert.match(source, /if \(!unanswered\) return undefined;\s*onAsking\?\.\(true\);\s*return \(\) => onAsking\?\.\(false\);/);
  // save(): først spørgsmålet, så låst eller uændret, og først derefter noget til serveren.
  const save = source.slice(source.indexOf("async function save("));
  const at = ["if (question) {", "if (stageLocked || !dirty) return;", "await authHeaders()"].map((part) => save.indexOf(part));
  assert.ok(at[0] > 0 && at[0] < at[1] && at[1] < at[2], "rækkefølgen i save()");
  assert.match(save.slice(at[0], at[1]), /\.focus\(\); return "kept"; \}/);
});

// ── #4992: rute-match pr. etape ──────────────────────────────────────────────

test("rute-match-kolonnen står mellem ROLE og INTENTION (ejerens skitse)", () => {
  const roleAt = source.indexOf("{renderRoleCell(rider)}");
  const fitAt = source.indexOf("{renderRouteMatchCell(rider)}");
  const intentionAt = source.indexOf("{renderIntentionCell(rider)}");
  assert.ok(roleAt > 0 && fitAt > roleAt && intentionAt > fitAt, "kolonne-rækkefølge: rolle → rute-match → intention");
  // Header-rækkefølgen skal matche celle-rækkefølgen.
  const roleThAt = source.indexOf('t("intention.colRole")');
  const fitThAt = source.indexOf("{routeMatchColumn}");
  const intentionThAt = source.indexOf("{intentionColumn}");
  assert.ok(roleThAt < fitThAt && fitThAt < intentionThAt, "header-rækkefølgen skal matche cellerne");
});

test("rute-match følger den ÅBNE etape og kommer fra serverens stage_fit", () => {
  assert.match(source, /stageRouteMatch\(rider, activeStage\)/);
  // Ingen lokal genberegning af egnethed i fladen: tallet slås OP i den delte
  // helper, som bare læser serverens stage_fit.
  assert.doesNotMatch(source, /rider\.abilities|climbing|demand_vector\[/);
});

test("kolonnen er sorterbar, og listen står i holdets rækkefølge indtil man klikker", () => {
  assert.match(source, /<table data-sortable/);
  assert.match(source, /<SortableTh\s+sortKey="routeMatch"/);
  assert.match(source, /routeMatchComparator\(activeStage, routeSortDir\)/);
  // Opt-in: uden en valgt retning bruges `riders` uændret.
  assert.match(source, /routeSortDir \? \[\.\.\.riders\]\.sort\(routeMatchComparator\(activeStage, routeSortDir\)\) : riders/);
  // Sorteringen gælder BEGGE flader — ellers viser mobil en anden rækkefølge
  // end desktop for de samme data.
  assert.equal((source.match(/visibleRiders\.map\(/g) || []).length, 3, "tabellen, mobil-listen og det fælles panel (#8297) tegner den sorterede liste");
});

test("colSpan for den udfoldede vælger følger antallet af kolonner", () => {
  // En kolonne mere = en kolonne mere at spænde over; ellers efterlader
  // vælger-rækken et hul i hairline-gitteret.
  assert.match(source, /colSpan=\{showOrders \? 5 : 4\}/);
});

test("mobil viser kun tallet — ingen bar, ingen vandret scroll", () => {
  assert.match(source, /renderRouteMatchCell\(rider, \{ numberOnly: true \}\)/);
  assert.match(source, /if \(numberOnly\) \{/);
  assert.match(source, /return <FitBar score=\{score\} \/>;/);
});

test("fog of war: ingen tal, procenter eller loft-signaler i fladens tekst", () => {
  assert.doesNotMatch(source, /%/);
  assert.doesNotMatch(source, /WORK_COST|\bMULT\b|multiplier/i);
});

// #6095: gemmet sender kun de ændrede etaper + deres version, og en konflikt
// henter den nyeste udgave i stedet for at overskrive den.
test("#6095 gem skriver kun ændrede etaper og respekterer konflikter", () => {
  // Same-type drafts use the atomic fill, never the ordinary role overwrite.
  assert.match(source, /const stages = changedStages\(draftMatrix, initialMatrix\)\.filter\(\(sn\) => editableStages\.includes\(sn\) && bulkSnapshot\[sn\] === undefined\);/);
  assert.match(source, /stages: sts, base_versions: base,/);
  // #7327: en konflikt kasserer ALDRIG kladden af sig selv. Versionerne flyttes
  // foerst ved "Behold mine"; "Hent den nye" er det eneste der genindlaeser.
  assert.doesNotMatch(source, /stage_roles_conflict"\) await load\(\)/);
  assert.match(source, /if \(outcome\.status !== "conflict"\) \{/);
  assert.match(source, /async function loadNewAfterConflict\(\)/);
  assert.match(source, /keepMineAfterConflict\(\{ draft: draftMatrix, baseline: initialMatrix, server \}\)/);
  // Et ordre-gem uden intentions-ændringer må ikke røre intentionen (flowet springer
  // stage-roles over naar `stages` er tom, se tacticsSaveFlow.test.ts).
  assert.match(source, /runTacticsSave\(\{\s*stages,/);
});

test("#6095 etape-valget i rollevælgeren findes kun bag serverens flag", () => {
  assert.match(source, /const scopeChoice = roles\.role_scope_choice === true && !isOneDay;/);
  assert.match(source, /racePage\.tactics\.roleScopeRest/);
  assert.match(source, /racePage\.tactics\.roleScopeStageOnly/);
});

// #5945: et hold under startgulvet, som ikke kan fyldes op, stiller ikke op. Serveren
// siger det (stage-roles start_outlook); fanen viser banneret i stedet for en taktik-matrix
// for ryttere der aldrig starter, og genbruger udtagelsens egen sætning.
test("#5945 start_outlook.starts === false giver banner i stedet for matrix", () => {
  assert.match(source, /roles\.enabled && roles\.start_outlook\?\.starts === false/);
  assert.match(source, /data-testid="tactics-not-starting"/);
  assert.match(source, /t\("selection\.willNotStart", \{ min: roles\.start_outlook\.min \}\)/);
  // Banneret returnerer FØR rytter-matrixen, så ingen deltager-markering rendres.
  const bannerAt = source.indexOf("tactics-not-starting");
  const matrixAt = source.indexOf("stageIntentionCounts({ matrix: draftMatrix");
  const flagOffAt = source.indexOf("Flag OFF, eller holdet har ingen ryttere");
  assert.ok(bannerAt > 0 && flagOffAt > 0 && bannerAt < flagOffAt, "banneret ligger foer de normale grene");
  assert.ok(matrixAt > 0);
});

// #6746: trinnet "protect" hedder efter rollen. Alle seks roller er daekket: ledere
// (ogsaa den delte kaptajn, som aldrig arbejder) foelger angrebene, fri rolle koerer
// offensivt, resten (hjaelper, jaeger) arbejder. Ingen af dem falder tilbage til det
// gamle "arbejd eller angrib".
test("#6746 protect-trinnet er rollebevidst for alle roller", () => {
  const map = source.match(/const PROTECT_VARIANT = \{([^}]*)\}/)?.[1] ?? "";
  for (const role of ["captain", "co_captain", "sprint_captain"]) {
    assert.match(map, new RegExp(`${role}: "follow"`), `${role} skal foelge angrebene`);
  }
  assert.match(map, /free_role: "free"/);
  assert.doesNotMatch(map, /helper|hunter/, "hjaelper og jaeger er default (work)");
  assert.match(source, /PROTECT_VARIANT\[role\] \|\| "work"/);
  assert.match(source, /effort === "protect" \? protectText\(t, role, "step"\)/);
});

// ── #7334: rute-match følger med, når etapeplanen erstatter den gamle tabel ──

test("etapeplanen får rute-match, sortering og mobiltal fra samme kilde som den gamle tabel", () => {
  const boardAt = source.indexOf("<StagePlanBoard");
  const boardEnd = source.indexOf("renderCell: renderRouteMatchCell", boardAt) + 40;
  const call = source.slice(boardAt, boardEnd);
  assert.match(call, /routeMatch=\{\{/);
  assert.match(call, /renderCell: renderRouteMatchCell/);
  assert.match(call, /onSort: toggleRouteSort/);
  assert.match(call, /sortDir: routeSortDir/);
  // Planen tegner den samme sorterede liste (visibleRiders), ikke en egen rækkefølge.
  assert.match(call, /riders=\{visibleRiders\}/);
});

test("etapeplanens tabel og mobilkort tegner rute-match", () => {
  const board = readFileSync(join(__dirname, "StagePlanBoard.tsx"), "utf8");
  assert.match(board, /<SortableTh\s+sortKey="routeMatch"/);
  assert.match(board, /routeMatch\.renderCell\(rider\)/);
  assert.match(board, /routeMatch\.renderCell\(rider, \{ numberOnly: true \}\)/);
  assert.match(board, /colSpan=\{routeMatch \? 4 : 3\}/);
});

test("#7332 enkeltstart: tre trin, gamle valg vises som save, kopi og gem skriver aldrig grupetto/protect", () => {
  // Vaelgeren faar etapens trin (begge layouts), aldrig serverens raa liste.
  // #8298: det fælles panels indsatstrin (bag "All orders") faar de samme trin.
  assert.equal((source.match(/steps=\{steps\}/g) || []).length, 2);
  assert.match(source, /steps: \{ steps, value: effort, labelFor: effortLabel\(rider\), blocked: effortReason\(rider\), editable \}/);
  assert.match(source, /const steps = effortsForStage\(roles\?\.valid_efforts, stageProfileType\);/);
  // Aaben etape: visningen gaar gennem effortForStage; laast etape viser det der blev sendt.
  assert.match(source, /: effortForStage\(intentionFor\(\{ matrix: draftMatrix, stageNumber: activeStage, riderId: rider\.rider_id \}\), stageProfileType\)\);/);
  // Kopi kender maal-etapens profil; ordren gemmes med den normaliserede indsats.
  assert.match(source, /copyStageIntentions\(\{ matrix: m, fromStage: activeStage, toStage: nextStage, riders, fromProfileType: profileTypeOfStage\(activeStage\), toProfileType: profileTypeOfStage\(nextStage\) \}\)/);
  assert.match(source, /withIntentionEfforts\(orderSnapshotOf\(sn\), \(riderId\) => effortForStage\(intentionFor\(/);
});

test("#8013 b: delstatus efter fill beholder de faktiske kvitteringer for roller og ordrer", () => {
  assert.doesNotMatch(source, /roles: "failed", orders: "failed"/);
  assert.match(source, /setSaveOutcome\(\{ \.\.\.outcome, status: combined, choicesKept: !ownRaceClosed \}\);/);
  // Kun "saved", naar intet mangler; ellers delvist eller fejlet.
  assert.match(source, /const combined = pending \? \(someSaved \? "partial" : "failed"\) : "saved";/);
});

test("#8013 g: gem fra en kopi-etape sender kildeetapens beskidte ordrer foer fill", () => {
  assert.match(source, /const fillSource = bulkSnapshot\[stage\];/);
  // Kildens ordre er beskidt mod sin egen kvittering, eller dens intention er aendret.
  assert.match(source, /JSON\.stringify\(ordersStageSnapshot\) !== JSON\.stringify\(initialOrdersByStage\[fillSource\]\) \|\| stages\.includes\(fillSource\)/);
  // Kvitteringen lander paa kildeetapen, og fill koerer kun efter et helt gemt forloeb.
  // #8381: pr. etape; kun en bekraeftet ordre faar kvittering, resten staar som ugemt (null).
  assert.match(source, /orderStages\.map\(\(sn\) => \[sn, outcome\.ordersSaved\.includes\(sn\) \? orderSnapshotOf\(sn\) : null\]\)/);
  assert.match(source, /const orderStages = \[\.\.\.new Set\(\[\.\.\.\(ordersNeeded \? \[ordersStage\] : \[\]\), \.\.\.otherDirtyOrderStages\]\)\];/);
  assert.match(source, /if \(outcome\.status !== "saved" \|\| !Object\.keys\(bulkSnapshot\)\.length\) \{/);
});

test("#7864: kopi-knappen bruger flertal ved flere etaper og ental ved en", () => {
  assert.match(source, /sameTypePlans\.length === 1\s*\? t\("intention\.copyToStage", \{ number: sameTypePlans\[0\]\.stage \}\)\s*: t\("intention\.copyToStages", \{ numbers: /);
});


// ── #8297: det fælles taktikpanel (wireframe v6c) under løbssiden v6 ──────────

const panel = readFileSync(join(__dirname, '../tactics/TacticsPanel.tsx'), 'utf8');
const panelV6c = source.slice(source.indexOf('function renderPanelV6c()'), source.indexOf('if (layout === "v6c") return renderPanelV6c();'));
const has = (text, needle, message) => assert.ok(text.includes(needle), message ?? `mangler: ${needle}`);

test("#8297: kun v6 vælger panelet; uden provider tegnes det klassiske kort uændret", () => {
  has(source, "const layout = useTacticsLayout();");
  has(source, 'if (layout === "v6c") return renderPanelV6c();');
  const ctx = readFileSync(join(__dirname, "../tactics/tacticsLayout.ts"), "utf8");
  has(ctx, 'createContext<TacticsLayout>("classic")', "uden provider: classic");
  const page = readFileSync(join(__dirname, "v6/RacePageV6.tsx"), "utf8");
  has(page, '<TacticsLayoutContext.Provider value="v6c">');
});

test("#8297/#8298: panelet bruger samme gem, kopi, holdplaner og spærrede valg som det klassiske kort", () => {
  assert.ok(panelV6c.length > 0, "renderPanelV6c findes");
  has(panelV6c, "onSave: save,");
  has(panelV6c, "onCopy: copyToNextStage,");
  has(panelV6c, 'saveDisabled: !(dirty || roleQuestionOpen) || saving || status === "conflict",');
  has(panelV6c, "onApply={applyReadyPlan}");
  has(panelV6c, "onStep={(id, step) => pickIntention(id, step)}");
  has(panelV6c, "const key = effortBlockedKey(rider, step);");
  has(panelV6c, "onClick={() => updateOrder((o) => setBreakawayStance(o, stance))}");
  // Rollens vælger: samme som det klassiske kort (én definition, samme pickRole).
  has(panelV6c, "rolePicker: rolePickerFor(rider),");
  has(panelV6c, "teamPlan={ready7864 && stagePlanOn ? {");
  // Etapeplanen skrives som serverens kæde (setRiderPlan), valideret af modellen.
  has(panelV6c, "options: editable ? partTaskChoices(lastAttack && index === lastPart ? tasks : under, index, parts, role, planRoute, lastAttack && index === lastPart ? lastAttack : shown, { explain: whenOn, oneAttack: startAttack })");
  const partPicker = panelV6c.slice(panelV6c.indexOf("onPart: (index, choiceKey)"), panelV6c.indexOf("// Uden etapeplan"));
  assert.match(partPicker, /const part = orderParts\[index\];\s*if \(!editable \|\| !part \|\| taskChoiceKey\(part.choice\) === choiceKey\) return;/);
  assert.match(partPicker, /const picked = part.options.find\(\(option\) => taskChoiceKey\(option.choice\) === choiceKey && !option.error\);\s*if \(!picked\) return;/);
  has(partPicker, "const { attackLegs, legs: pickedLegs } = picked;");
  has(partPicker, "updateOrder((o) => attackPlace ? setRiderPlan7884(o, id, attackLegs ?? pickedLegs) : setRiderPlan(o, id, pickedLegs));");
  has(panelV6c, "const legsNext = legsFromParts(next, parts, role, planRoute, droppedLeg(shown), shown);");
  has(panelV6c, "if (!preservesHuntAndDropped(shown, legsNext)) return null;");
  has(panelV6c, "updateOrder((o) => attackPlace ? setRiderPlan7884(o, id, next.legs) : setRiderPlan(o, id, next.legs));");
  // Udgået rytter og låst etape: ingen vælgere, kun det der blev sendt.
  has(panelV6c, "if (rider.abandoned) {");
  has(panelV6c, "levelText: stageLocked ?");
});

test("#8298: låste ryttere beholder planen, og det valgte kort afledes af rytternes planer", () => {
  has(source, "const applied = planWithLocks(plan); // #8298: låste ryttere røres ikke");
  has(source, "setDraftMatrix((matrix) => applyTeamPlanRoles(matrix, stage, applied.roleChanges, applied.editableRiderIds));");
  has(source, "order: withLockedRiders(plan.order, order, lockedSet),");
  has(source, "if (best && bestCount * 2 > active.length) return best;");
  // #8419: Let, Normal og Hård oven i holdplanen taler ikke imod den (tacticsUndo8419.test.ts har reglen).
  has(source, "return teamPlanBehindEfforts(TEAM_PLAN_KINDS, plans, rowsOf(order), route,");
  // Codex P1: en plan, der skifter en låst rytters rolle, er spærret (ellers to kaptajner og overlap ved gem).
  has(source, "const change = plan?.roleChanges?.find((c) => lockedSet.has(c.riderId));");
  has(source, "if (lockedRoleConflict(plan)) return; // #8298: kortet er spærret med forklaring");
  // Låsen gemmes med etapens ordre (serveren tager kun imod den med etapeplanen).
  has(source, "const lockedSet = new Set((order.riders ?? []).filter((r) => r.locked === true).map((r) => r.rider_id));");
  const payload = readFileSync(join(__dirname, "../../lib/tacticsOrderPayload7864.ts"), "utf8");
  has(payload, "...(stagePlan&&rider.locked===true?{locked:true}:{})");
  // Holdets plan markerer intet, og spilleren kan vælge den igen via rowens genvej.
  has(panelV6c, "const selected = JSON.stringify(legsWithPlace) === JSON.stringify(medium) ? null : quickEffortOf(legs, role);");
  has(panelV6c, "const next = quickPlans.get(picked)?.legs;");
  has(panelV6c, "onFollowTeam={(id) => byId.get(id)?.followTeam?.()}");
  // Teksterne ligger i det route-gatede namespace "tactics"; panelet venter på dem.
  has(source, 'useTranslation(layout === "v6c" ? "tactics" : "races")');
  has(panelV6c, "if (!tacticsTextReady) {");
});

test("#6912: computer og telefon viser den samme linje under holdets valg, og serveren afgør, om løbet har reglerne", () => {
  const adapter = readFileSync(join(__dirname, "../../lib/tacticsOrdersAdapter.js"), "utf8");
  has(adapter, "breakawayHold6912: body.breakaway_hold_6912 === true,");
  has(panelV6c, "mountainStanceNote6912({ stance, profileType: stageProfileType, isOneDay, breakawayRules: orders?.breakawayHold6912 === true, leaderName: captainSurname })");
  has(panelV6c, "BREAKAWAY_STANCES.some(mountainNote) ? (");
  has(panelV6c, "note: stanceNote(stance)");
  assert.equal(panelV6c.split('tt("team.reacts"').length, 2, "dagens linje står ét sted");
});

test("#5574: serveren afgør, om løbet har reglen; ellers vises og gemmes ordren uden valget, og ingen får feltet", () => {
  const adapter = readFileSync(join(__dirname, "../../lib/tacticsOrdersAdapter.js"), "utf8");
  has(adapter, "helperIfCaptainDropped5574: body.helper_if_captain_dropped_5574 === true,");
  has(adapter, "context?.helperIfCaptainDropped5574 !== true && stage > (context?.stagesCompleted ?? 0) ? orderWithoutOwnRace5574(attackSaved) : attackSaved;");
  has(panelV6c, "ifCaptain: orders?.helperIfCaptainDropped5574 && canOwnRace5574(tacticsRoleValue) ?");
  has(source, "copyOwnRace5574(order, item.plan.order)");
  has(source, "if (saved.ownRaceOff) ownRaceClosed = true;");
});

test("#8355: computer og telefon viser den samme linje under holdets valg, og et endagsløb nævner intet klassement", () => {
  has(panelV6c, 'if (stance === "neutral") return isOneDay ? tt("team.reactsOneDay") : captainSurname ? tt("team.reacts", { name: captainSurname }) : tt("team.reactsNoLeader");');
  has(panelV6c, ") : stanceNote(order.breakaway_stance)}");
  has(panelV6c, "note: stanceNote(stance)");
  assert.equal(panelV6c.split('tt("team.reacts"').length, 2, "linjen står ét sted");
});

test("#8297: panelet har præcis én guldknap, og den gemmer", () => {
  assert.equal((panel.match(/variant="primary"/g) || []).length, 1);
  assert.match(panel, /<Button variant="primary"[^>]*onClick=\{footer\.onSave\}/);
  assert.equal((panelV6c.match(/variant="primary"/g) || []).length, 0, "værten tilføjer ingen guldknap");
});

