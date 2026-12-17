// frontend/src/lib/raceHubLogic.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { computeColumnStatus, isRiderBound, deriveRaceStatus, poolStageTotals, fitTier, freshnessTier, draftBindingMap, windowsOverlap, canAddRiderToColumn, overlapConflictColumn, riderColumnState, riderLockReason, riderLockLabel, freeRiderCountForColumn, findSelectionOverlaps, groupColumnsByGameDay, sameDayCompatibilityHint, mergeBindingMaps, formatStartsIn, shouldShowClearAllDialog, raceDateRangeLabel, raceGameDayLabel, toDisplayRaceDay, raceDayOverlaps, raceDayClashes, countDistinctClashRiders, RACE_DAY_DISPLAY_OFFSET, isTrainNowLockedInColumn, trainNowLockSummary, dayClearImpact } from "./raceHubLogic.js";

const W = (g) => ({ start: g, end: g }); // 1-dags in-game-vindue på game-dag g

test("groupColumnsByGameDay: grupperer + sorterer efter spil-dag, null-gruppe sidst", () => {
  const cols = [
    { id: "A", game_day: 11, game_day_end: 11 },
    { id: "B", game_day: 10, game_day_end: 10 },
    { id: "C", game_day: null },
    { id: "D", game_day: 10, game_day_end: 10 },
  ];
  const groups = groupColumnsByGameDay(cols);
  assert.deepEqual(groups.map((g) => g.gameDay), [10, 11, null]);
  assert.deepEqual(groups[0].columns.map((c) => c.id), ["B", "D"]); // rækkefølge bevaret i gruppen
});

test("groupColumnsByGameDay: etapeløb → gameDayEnd = seneste spil-dag", () => {
  const groups = groupColumnsByGameDay([{ id: "S", game_day: 12, game_day_end: 15 }]);
  assert.deepEqual(groups, [{ gameDay: 12, gameDayEnd: 15, columns: [{ id: "S", game_day: 12, game_day_end: 15 }] }]);
});

test("sameDayCompatibilityHint: rytter i et andet (ikke-overlappende) løb → navn + spil-dag", () => {
  const columns = [
    { id: "A", game_day: 10, name: "Léon", selection: { rider_ids: ["r1"] } },
    { id: "B", game_day: 11, name: "Navarra", selection: { rider_ids: [] } },
  ];
  const hint = sameDayCompatibilityHint({ column: columns[1], columns, riderId: "r1" });
  assert.deepEqual(hint, { raceId: "A", name: "Léon", gameDay: 10 });
});

test("sameDayCompatibilityHint: afmeldte løb tæller ikke; ingen andre løb → null", () => {
  const columns = [
    { id: "A", game_day: 10, name: "Léon", withdrawn: true, selection: { rider_ids: ["r1"] } },
    { id: "B", game_day: 11, name: "Navarra", selection: { rider_ids: [] } },
  ];
  assert.equal(sameDayCompatibilityHint({ column: columns[1], columns, riderId: "r1" }), null);
});

test("draftBindingMap: binder rytter til de kolonner han er i kladden, med game-dag-vindue (ekskl. afmeldte)", () => {
  const cols = [
    { id: "A", withdrawn: false, bindingWindow: W(4), selection: { rider_ids: ["r1", "r2"] } },
    { id: "B", withdrawn: false, bindingWindow: W(4), selection: { rider_ids: ["r2"] } },
    { id: "C", withdrawn: true, bindingWindow: W(5), selection: { rider_ids: ["r1"] } },
  ];
  const map = draftBindingMap(cols);
  assert.deepEqual(map.r1, [{ id: "A", window: W(4) }]); // C er afmeldt → tæller ikke
  assert.deepEqual(map.r2.map((e) => e.id).sort(), ["A", "B"]);
});

test("windowsOverlap: deler game-dag → true; forskellige game-dage → false", () => {
  assert.equal(windowsOverlap(W(4), W(4)), true);
  assert.equal(windowsOverlap(W(4), W(5)), false);
  assert.equal(windowsOverlap({ start: 4, end: 8 }, W(5)), true); // etapeløb-span dækker gd5 (fallback uden days)
  assert.equal(windowsOverlap(null, W(4)), false);
});

// #4173: bærer begge vinduer en days-array (backendens serialiserede dag-MÆNGDE),
// binder kun FAKTISK delte løbsdage — et etapeløb med pause frigiver pausedagen.
test("windowsOverlap (#4173): days-mængder skæres — pausedag binder ikke", () => {
  const emirats = { start: 8, end: 13, days: [8, 9, 10, 12, 13] };
  assert.equal(windowsOverlap(emirats, { start: 11, end: 11, days: [11] }), false, "dag 11 er pause");
  assert.equal(windowsOverlap(emirats, { start: 12, end: 12, days: [12] }), true, "dag 12 køres");
  // Én side uden days → spænd-fallback (gamle payloads må ikke ændre dom).
  assert.equal(windowsOverlap(emirats, { start: 11, end: 11 }), true);
});

test("computeColumnStatus: full / understaffed / withdrawn", () => {
  assert.deepEqual(computeColumnStatus({ selected: 6, target: 6, withdrawn: false }), { kind: "full", selected: 6, target: 6 });
  assert.deepEqual(computeColumnStatus({ selected: 5, target: 7, withdrawn: false }), { kind: "understaffed", selected: 5, target: 7 });
  assert.deepEqual(computeColumnStatus({ selected: 0, target: 8, withdrawn: true }), { kind: "withdrawn", selected: 0, target: 8 });
  // Rod A: transient over max (kladde-bytte på fuld trup) → overfull, ikke full.
  assert.deepEqual(computeColumnStatus({ selected: 7, target: 6, max: 6, withdrawn: false }), { kind: "overfull", selected: 7, target: 6 });
  assert.deepEqual(computeColumnStatus({ selected: 6, target: 6, max: 6, withdrawn: false }), { kind: "full", selected: 6, target: 6 });
});

test("isRiderBound: kun bundet når game-dag-vinduer overlapper (samme IRL-dag ≠ binding)", () => {
  // r1 er i a (gd4); b er gd4 (overlapper → bundet); c er gd5 (samme IRL-dag, anden game-dag → IKKE bundet).
  const bindingMap = { r1: [{ id: "a", window: W(4) }] };
  assert.equal(isRiderBound({ bindingMap, riderId: "r1", forRaceId: "b", forWindow: W(4) }), true);
  assert.equal(isRiderBound({ bindingMap, riderId: "r1", forRaceId: "c", forWindow: W(5) }), false, "anden game-dag → fri");
  assert.equal(isRiderBound({ bindingMap, riderId: "r1", forRaceId: "a", forWindow: W(4) }), false); // a er hans eget løb
  assert.equal(isRiderBound({ bindingMap, riderId: "r9", forRaceId: "b", forWindow: W(4) }), false);
});

test("canAddRiderToColumn: game-dag-fri kolonne på samme IRL-dag er tilføjbar", () => {
  const bindingMap = { r1: [{ id: "a", window: W(4) }] };
  const colB = { id: "b", bindingWindow: W(4), selection: { rider_ids: [] } }; // gd4 → bundet
  const colC = { id: "c", bindingWindow: W(5), selection: { rider_ids: [] } }; // gd5 → fri
  assert.equal(canAddRiderToColumn({ column: colB, bindingMap, riderId: "r1" }), false);
  assert.equal(canAddRiderToColumn({ column: colC, bindingMap, riderId: "r1" }), true);
  assert.equal(canAddRiderToColumn({ column: { ...colC, withdrawn: true }, bindingMap, riderId: "r1" }), false);
  assert.equal(canAddRiderToColumn({ column: { ...colC, selection: { rider_ids: ["r1"] } }, bindingMap, riderId: "r1" }), false);
});

// deriveRaceStatus (#1828): visnings-status afledt af stages_completed. Backend
// skriver ALDRIG 'active' (finalization-invarianter); fronten afleder "live".
test("deriveRaceStatus: scheduled + ingen etaper kørt → scheduled", () => {
  assert.equal(deriveRaceStatus("scheduled", 0, 7), "scheduled");
});

test("deriveRaceStatus: scheduled + nogle (ikke alle) etaper kørt → live (#1828)", () => {
  assert.equal(deriveRaceStatus("scheduled", 3, 7), "live");
  assert.equal(deriveRaceStatus("scheduled", 1, 7), "live");
});

test("deriveRaceStatus: completed → completed uanset etape-tal", () => {
  assert.equal(deriveRaceStatus("completed", 7, 7), "completed");
  assert.equal(deriveRaceStatus("completed", 0, 7), "completed");
});

test("deriveRaceStatus: scheduled men alle etaper kørt → completed (status-flip undervejs)", () => {
  assert.equal(deriveRaceStatus("scheduled", 7, 7), "completed");
});

test("deriveRaceStatus: endagsløb (stages=1) bliver aldrig live", () => {
  assert.equal(deriveRaceStatus("scheduled", 0, 1), "scheduled");
  assert.equal(deriveRaceStatus("scheduled", 1, 1), "completed");
});

test("deriveRaceStatus: robust mod manglende stages", () => {
  assert.equal(deriveRaceStatus("scheduled", 0, 0), "scheduled");
  assert.equal(deriveRaceStatus("scheduled", 0, null), "scheduled");
});

// poolStageTotals (#1829/#4245): per-pulje ETAPE-tæller. total = sum(stages);
// completed = etaper faktisk kørt INKL. igangværende; inProgress = de
// etaper der hører til løb som stadig kører (ærligt mellemregnings-tal).
test("poolStageTotals: total = sum(stages); completed inkluderer igangværende etaper", () => {
  const races = [
    { status: "completed", stages: 1, stages_completed: 1 },  // endagsløb færdig → 1/1
    { status: "scheduled", stages: 7, stages_completed: 3 },  // etapeløb i gang → 3 af 7
    { status: "scheduled", stages: 5, stages_completed: 0 },  // ikke startet → 0 af 5
  ];
  assert.deepEqual(poolStageTotals(races), { completed: 4, total: 13, inProgress: 3 });
});

test("poolStageTotals: completed-løb tæller alle sine etaper selv hvis stages_completed mangler", () => {
  assert.deepEqual(poolStageTotals([{ status: "completed", stages: 21, stages_completed: 0 }]),
    { completed: 21, total: 21, inProgress: 0 });
});

test("poolStageTotals: tom liste → nul", () => {
  assert.deepEqual(poolStageTotals([]), { completed: 0, total: 0, inProgress: 0 });
  assert.deepEqual(poolStageTotals(), { completed: 0, total: 0, inProgress: 0 });
});

test("poolStageTotals: manglende stages → tæller som 1 (matcher DEFAULT 1)", () => {
  assert.deepEqual(poolStageTotals([{ status: "scheduled", stages: null, stages_completed: 0 }]),
    { completed: 0, total: 1, inProgress: 0 });
});

test("poolStageTotals: stages_completed klampes til [0, stages] (defensivt mod inkonsistent data)", () => {
  assert.deepEqual(poolStageTotals([{ status: "scheduled", stages: 7, stages_completed: 9 }]),
    { completed: 7, total: 7, inProgress: 0 });
});

// fitTier/freshnessTier: centraliserede tærskler (erstatter inline-tal som fatigue>50).
test("fitTier: strong/average/poor + null ved manglende score", () => {
  assert.equal(fitTier(80), "strong");
  assert.equal(fitTier(66), "strong");
  assert.equal(fitTier(50), "average");
  assert.equal(fitTier(40), "average");
  assert.equal(fitTier(20), "poor");
  assert.equal(fitTier(null), null);
  assert.equal(fitTier(undefined), null);
});

test("freshnessTier: fresh/ok/tired + null ved manglende værdi", () => {
  assert.equal(freshnessTier(0), "fresh");
  assert.equal(freshnessTier(33), "fresh");
  assert.equal(freshnessTier(34), "ok");
  assert.equal(freshnessTier(66), "ok");
  assert.equal(freshnessTier(67), "tired");
  assert.equal(freshnessTier(null), null);
});

test("overlapConflictColumn: returnerer det overlappende løb rytteren allerede er i (#1984)", () => {
  const colBur = { id: "bur", name: "Burgalesa", bindingWindow: W(3), selection: { rider_ids: ["yonas"] } };
  const colChe = { id: "che", name: "Chesapeake", bindingWindow: W(3), selection: { rider_ids: [] } };
  const colMun = { id: "mun", name: "Münsterland", bindingWindow: W(5), selection: { rider_ids: [] } };
  const columns = [colBur, colChe, colMun];
  const bindingMap = draftBindingMap(columns);
  // Yonas blokeret fra Chesapeake (gd3) → konflikt er Burgalesa.
  assert.deepEqual(
    overlapConflictColumn({ column: colChe, columns, bindingMap, riderId: "yonas" }),
    colBur,
  );
  // Münsterland (gd5) overlapper ikke → ingen konflikt.
  assert.equal(overlapConflictColumn({ column: colMun, columns, bindingMap, riderId: "yonas" }), null);
  // Ukendt rytter → null.
  assert.equal(overlapConflictColumn({ column: colChe, columns, bindingMap, riderId: "nobody" }), null);
});

test("riderColumnState: riding / overlap / available / locked (#1984)", () => {
  const colBur = { id: "bur", name: "Burgalesa", bindingWindow: W(3), selection: { rider_ids: ["yonas"] } };
  const colChe = { id: "che", name: "Chesapeake", bindingWindow: W(3), selection: { rider_ids: [] } };
  const colMun = { id: "mun", name: "Münsterland", bindingWindow: W(5), selection: { rider_ids: [] } };
  const colDone = { id: "done", name: "Started", bindingWindow: W(5), lineup_locked: true, selection: { rider_ids: [] } };
  const bindingMap = draftBindingMap([colBur, colChe, colMun, colDone]);
  assert.equal(riderColumnState({ column: colBur, bindingMap, riderId: "yonas" }), "riding");
  assert.equal(riderColumnState({ column: colChe, bindingMap, riderId: "yonas" }), "overlap");
  assert.equal(riderColumnState({ column: colMun, bindingMap, riderId: "yonas" }), "available");
  assert.equal(riderColumnState({ column: colDone, bindingMap, riderId: "yonas" }), "locked");
});

// #4119: solgt rytter der kører løbet færdigt for sælgeren.
test("riderColumnState: outgoing — 'riding' vinder, men han kan ikke tilføjes et nyt løb (#4119)", () => {
  const colBur = { id: "bur", name: "Burgalesa", bindingWindow: W(3), selection: { rider_ids: ["yonas"] } };
  const colMun = { id: "mun", name: "Münsterland", bindingWindow: W(5), selection: { rider_ids: [] } };
  const bindingMap = draftBindingMap([colBur, colMun]);
  // Han kører allerede Burgalesa — det løb skal han køre færdigt, så tilstanden er "riding".
  assert.equal(riderColumnState({ column: colBur, bindingMap, riderId: "yonas", outgoing: true }), "riding");
  // Münsterland ville ellers være ledig; som udgående kan han ikke udtages.
  assert.equal(riderColumnState({ column: colMun, bindingMap, riderId: "yonas", outgoing: true }), "outgoing");
  assert.equal(canAddRiderToColumn({ column: colMun, bindingMap, riderId: "yonas", outgoing: true }), false);
  // Uden flaget er adfærden PRÆCIS som før.
  assert.equal(canAddRiderToColumn({ column: colMun, bindingMap, riderId: "yonas" }), true);
});

test("riderLockReason/riderLockLabel: udgående rytter får sin egen forklaring (#4119)", () => {
  const colMun = { id: "mun", name: "Münsterland", bindingWindow: W(5), selection: { rider_ids: [] } };
  const bindingMap = draftBindingMap([colMun]);
  const reason = riderLockReason({ riderId: "yonas", columns: [colMun], bindingMap, outgoing: true });
  assert.deepEqual(reason, { code: "outgoing_transfer", raceId: null, raceName: null });
  assert.equal(riderLockLabel({ reason, t: (k) => k }), "racehub.lockOutgoing");
  // Ikke udgående → ingen lås (kolonnen er ledig).
  assert.equal(riderLockReason({ riderId: "yonas", columns: [colMun], bindingMap }), null);
});

// #6383: Train now-låsen pr. rytter og pr. løb — kun ryttere med lås er låst.
test("riderColumnState/canAdd: Train now-låst rytter kan ikke tilføjes, en uden lås kan (#6383)", () => {
  const lock = { riderIds: ["yonas"], pressedAt: "2026-10-08T07:12:00.000Z" };
  const colMun = { id: "mun", name: "Münsterland", bindingWindow: W(5), selection: { rider_ids: [] }, trainNowLock: lock };
  const bindingMap = draftBindingMap([colMun]);
  assert.equal(riderColumnState({ column: colMun, bindingMap, riderId: "yonas" }), "trainNow");
  assert.equal(canAddRiderToColumn({ column: colMun, bindingMap, riderId: "yonas" }), false);
  // Købt/rykket efter trykket: ingen lås-række → stadig fri.
  assert.equal(canAddRiderToColumn({ column: colMun, bindingMap, riderId: "moreau" }), true);
  // Allerede udtaget og låst: låsen vinder over "riding" (han kan hverken ind eller ud).
  const colRiding = { ...colMun, selection: { rider_ids: ["yonas"] } };
  assert.equal(riderColumnState({ column: colRiding, bindingMap, riderId: "yonas" }), "trainNow");
  // Uden lås-felt (gammelt svar) er adfærden uændret.
  assert.equal(canAddRiderToColumn({ column: { ...colMun, trainNowLock: undefined }, bindingMap, riderId: "yonas" }), true);
  assert.equal(isTrainNowLockedInColumn(colMun, "yonas"), true);
  assert.equal(isTrainNowLockedInColumn(colMun, "moreau"), false);
  assert.equal(isTrainNowLockedInColumn(null, "yonas"), false);
});

test("riderLockReason/riderLockLabel: trænet i dag får sin egen forklaring, men kun når intet andet løb er ledigt (#6383)", () => {
  const locked = { id: "a", name: "Race A", bindingWindow: W(5), selection: { rider_ids: [] }, trainNowLock: { riderIds: ["yonas"], pressedAt: null } };
  const free = { id: "b", name: "Race B", bindingWindow: W(7), selection: { rider_ids: [] } };
  const bindingMap = draftBindingMap([locked, free]);
  // Et andet løb er ledigt → ikke låst i puljen.
  assert.equal(riderLockReason({ riderId: "yonas", columns: [locked, free], bindingMap }), null);
  const reason = riderLockReason({ riderId: "yonas", columns: [locked], bindingMap });
  assert.deepEqual(reason, { code: "trained_today", raceId: null, raceName: null });
  assert.equal(riderLockLabel({ reason, t: (k) => k }), "selection.trainNowLock.rider");
});

test("trainNowLockSummary: antal låste ryttere og tidligste tryk på tværs af løb (#6383)", () => {
  assert.deepEqual(trainNowLockSummary(null), { count: 0, pressedAt: null });
  assert.deepEqual(trainNowLockSummary([undefined, { riderIds: [], pressedAt: "2026-10-08T07:00:00.000Z" }]), { count: 0, pressedAt: null });
  assert.deepEqual(
    trainNowLockSummary([
      { riderIds: ["a", "b"], pressedAt: "2026-10-08T07:12:00.000Z" },
      { riderIds: ["b", "c"], pressedAt: "2026-10-08T07:05:00.000Z" },
      { riderIds: ["d"], pressedAt: null },
    ]),
    { count: 4, pressedAt: "2026-10-08T07:05:00.000Z" },
  );
});

test("freeRiderCountForColumn: udgående ryttere tæller ikke som frie (#4119)", () => {
  const colMun = { id: "mun", name: "Münsterland", bindingWindow: W(5), selection: { rider_ids: [] } };
  const bindingMap = draftBindingMap([colMun]);
  const roster = [
    { id: "a", injured: false },
    { id: "b", injured: false, outgoing: true },
    { id: "c", injured: true },
  ];
  assert.equal(freeRiderCountForColumn({ column: colMun, roster, bindingMap }), 1);
});

test("findSelectionOverlaps: én rytter i to overlappende løb → konflikt med begge navne (#1983/#1984)", () => {
  const cols = [
    { id: "bur", name: "Burgalesa", bindingWindow: W(3), selection: { rider_ids: ["yonas", "theo"] } },
    { id: "che", name: "Chesapeake", bindingWindow: W(3), selection: { rider_ids: ["yonas"] } },
    { id: "mun", name: "Münsterland", bindingWindow: W(5), selection: { rider_ids: ["yonas"] } },
    { id: "wd", name: "Withdrawn", withdrawn: true, bindingWindow: W(3), selection: { rider_ids: ["theo"] } },
  ];
  const overlaps = findSelectionOverlaps({ columns: cols });
  assert.equal(overlaps.length, 1, "kun Burgalesa∩Chesapeake (gd3); Münsterland gd5 overlapper ikke; afmeldt tæller ikke");
  assert.equal(overlaps[0].riderId, "yonas");
  assert.deepEqual(overlaps[0].raceNames.sort(), ["Burgalesa", "Chesapeake"]);
});

test("findSelectionOverlaps: ingen overlap → tom liste", () => {
  const cols = [
    { id: "a", name: "A", bindingWindow: W(3), selection: { rider_ids: ["r1"] } },
    { id: "b", name: "B", bindingWindow: W(5), selection: { rider_ids: ["r1"] } },
  ];
  assert.deepEqual(findSelectionOverlaps({ columns: cols }), []);
});

// #2256: mergeBindingMaps — kladde-binding + serverens eksterne bindings.
test("mergeBindingMaps: fletter eksterne entries ind uden dubletter og uden at mutere input", () => {
  const base = { r1: [{ id: "a", window: W(4) }] };
  const extra = {
    r1: [{ id: "a", window: W(4), name: "Dublet" }, { id: "ext", window: W(9), name: "Vuelta al Sol" }],
    r2: [{ id: "ext2", window: W(5), name: "Giro di Notte" }],
  };
  const merged = mergeBindingMaps(base, extra);
  assert.deepEqual(merged.r1.map((e) => e.id), ["a", "ext"], "samme id fra extra ignoreres");
  assert.equal(merged.r1[1].name, "Vuelta al Sol");
  assert.equal(merged.r2[0].id, "ext2");
  assert.deepEqual(base.r1.map((e) => e.id), ["a"], "input muteres ikke");
  assert.deepEqual(mergeBindingMaps(base, undefined).r1.map((e) => e.id), ["a"], "extra=null tolereres");
});

test("isRiderBound + riderColumnState: ekstern binding (løb uden for brættet) greyer rytteren (#2256)", () => {
  const colB = { id: "b", bindingWindow: W(9), selection: { rider_ids: [] } };
  const map = mergeBindingMaps({}, { r1: [{ id: "ext", window: W(9), name: "Vuelta al Sol" }] });
  assert.equal(isRiderBound({ bindingMap: map, riderId: "r1", forRaceId: "b", forWindow: colB.bindingWindow }), true);
  assert.equal(riderColumnState({ column: colB, bindingMap: map, riderId: "r1" }), "overlap");
});

test("overlapConflictColumn: løb uden for brættet → navn fra binding-entry (#2256)", () => {
  const colB = { id: "b", bindingWindow: W(9) };
  const map = { r1: [{ id: "ext", window: W(9), name: "Vuelta al Sol" }] };
  const hit = overlapConflictColumn({ column: colB, columns: [colB], bindingMap: map, riderId: "r1" });
  assert.deepEqual(hit, { id: "ext", name: "Vuelta al Sol" });
});

// formatStartsIn (#3061): "Clear all"-dialogens nedtælling. Minut-præcision, altid rundet OP.
test("formatStartsIn: dage/timer/minutter, altid rundet op", () => {
  assert.equal(formatStartsIn(4 * 3_600_000 + 12 * 60_000), "4h 12m");
  assert.equal(formatStartsIn(30_000), "1m", "30 sekunder rundes op til 1m, aldrig 0m");
  assert.equal(formatStartsIn(90_000), "2m");
  assert.equal(formatStartsIn(26 * 3_600_000), "1d 2h");
  assert.equal(formatStartsIn(59_000), "1m");
});

test("formatStartsIn: ikke-positive/ugyldige differencer → null", () => {
  assert.equal(formatStartsIn(0), null);
  assert.equal(formatStartsIn(-1000), null);
  assert.equal(formatStartsIn(NaN), null);
  assert.equal(formatStartsIn(undefined), null);
});

// shouldShowClearAllDialog (#3061): ALDRIG støj — kun vis dialogen når mindst ét ægte
// kommende løb rammes.
test("shouldShowClearAllDialog: tom/manglende liste → false; mindst ét løb → true", () => {
  assert.equal(shouldShowClearAllDialog([]), false);
  assert.equal(shouldShowClearAllDialog(undefined), false);
  assert.equal(shouldShowClearAllDialog(null), false);
  assert.equal(shouldShowClearAllDialog([{ id: "a", name: "Tour Belge", startAt: 1 }]), true);
});

// ── #4193: løbskortets mærkat skal vise datoer, ikke løbsdags-spændet ────────────

test("raceDateRangeLabel: etapeløb over flere dage giver et datointerval", () => {
  const label = raceDateRangeLabel({
    startMs: Date.parse("2026-08-30T09:00:00Z"),
    endMs: Date.parse("2026-09-04T11:00:00Z"),
    locale: "en",
  });
  assert.equal(label, "Aug 30 - Sep 4");
});

test("raceDateRangeLabel: endagsløb giver ÉT datostykke, ikke 'x - x'", () => {
  const label = raceDateRangeLabel({
    startMs: Date.parse("2026-08-30T09:00:00Z"),
    endMs: Date.parse("2026-08-30T15:00:00Z"),
    locale: "en",
  });
  assert.equal(label, "Aug 30");
});

test("raceDateRangeLabel: dansk locale formaterer dansk", () => {
  const label = raceDateRangeLabel({
    startMs: Date.parse("2026-08-30T09:00:00Z"),
    endMs: Date.parse("2026-09-04T11:00:00Z"),
    locale: "da",
  });
  assert.ok(label.includes("30."), `forventede dansk datoform, fik: ${label}`);
  assert.ok(label.includes(" - "), `forventede interval, fik: ${label}`);
  // #4296: bindestreg, ALDRIG en-dash eller em-dash i spiller-vendt copy.
  assert.ok(!label.includes("–") && !label.includes("—"), `dash i copy: ${label}`);
});

test("raceDateRangeLabel: projiceres i Europe/Copenhagen, ikke UTC", () => {
  // 23:30 UTC den 30/8 er 01:30 dansk tid den 31/8 (CEST, +2).
  const label = raceDateRangeLabel({ startMs: Date.parse("2026-08-30T23:30:00Z"), locale: "en" });
  assert.equal(label, "Aug 31");
});

test("raceDateRangeLabel: ukendt start giver null, saa kortet skjuler maerkatet", () => {
  assert.equal(raceDateRangeLabel({ startMs: null, endMs: 123 }), null);
  assert.equal(raceDateRangeLabel({}), null);
});

// ── #4296: RaceDaySpan, spændet på kortet, modparten navngivet ─────────────
// HÅRD INVARIANT: DISPLAY-tal kommer KUN fra game_day/game_day_end, ALDRIG fra
// bindingWindow (som falder tilbage til CET-ordinaler ~20.000 når game_day mangler).

const fakeT = (key, params) => {
  if (key === "racehub.raceDay") return `Race day ${params.day}`;
  if (key === "racehub.raceDays") return `Race days ${params.start}-${params.end}`;
  return key;
};

test("raceGameDayLabel (T1/T2/T3): 1-baseret enkeltdag, spænd, og null når spændet mangler", () => {
  assert.equal(raceGameDayLabel({ start: 0, end: 0, t: fakeT }), "Race day 1");
  assert.equal(raceGameDayLabel({ start: 0, end: 19, t: fakeT }), "Race days 1-20");
  assert.equal(raceGameDayLabel({ start: null, end: 5, t: fakeT }), null);
});

test("toDisplayRaceDay: RACE_DAY_DISPLAY_OFFSET er den eneste plads en løbsdag bliver +1", () => {
  assert.equal(RACE_DAY_DISPLAY_OFFSET, 1);
  assert.equal(toDisplayRaceDay(0), 1);
  assert.equal(toDisplayRaceDay(19), 20);
  assert.equal(toDisplayRaceDay(null), null);
  assert.equal(toDisplayRaceDay(undefined), null);
});

test("raceDayOverlaps (T4, FORWARD-GUARD): for ethvert par med endelige game_day-spænd er raceDayOverlaps-medlemskab === windowsOverlap på bindingWindow", () => {
  const pairs = [
    // deler dage 6-7 (endeligt spænd begge sider) → overlap
    [{ id: "a", game_day: 5, game_day_end: 7, bindingWindow: { start: 5, end: 7 } },
     { id: "b", game_day: 6, game_day_end: 9, bindingWindow: { start: 6, end: 9 } }],
    // ingen fælles dage → intet overlap
    [{ id: "a", game_day: 1, game_day_end: 2, bindingWindow: { start: 1, end: 2 } },
     { id: "b", game_day: 10, game_day_end: 12, bindingWindow: { start: 10, end: 12 } }],
    // samme enkeltdag → overlap
    [{ id: "a", game_day: 4, game_day_end: 4, bindingWindow: { start: 4, end: 4 } },
     { id: "b", game_day: 4, game_day_end: 4, bindingWindow: { start: 4, end: 4 } }],
    // rørende ender (a slutter hvor b starter) → overlap
    [{ id: "a", game_day: 1, game_day_end: 5, bindingWindow: { start: 1, end: 5 } },
     { id: "b", game_day: 5, game_day_end: 8, bindingWindow: { start: 5, end: 8 } }],
    // lige ved siden af, ingen fælles dag → intet overlap
    [{ id: "a", game_day: 1, game_day_end: 4, bindingWindow: { start: 1, end: 4 } },
     { id: "b", game_day: 5, game_day_end: 8, bindingWindow: { start: 5, end: 8 } }],
  ];
  for (const [a, b] of pairs) {
    const columns = [a, b];
    const actual = raceDayOverlaps({ columns, columnId: a.id }).some((x) => x.id === b.id);
    const expected = windowsOverlap(a.bindingWindow, b.bindingWindow);
    assert.equal(actual, expected, `mismatch for ${a.id}/${b.id}: raceDayOverlaps=${actual} windowsOverlap=${expected}`);
  }
});

test("raceDayOverlaps (T5): CET-ordinal-bindingWindow uden game_day overlapper → posten findes, men INGEN femcifret dagtal (sharedStart/sharedEnd null)", () => {
  const columns = [
    { id: "a", game_day: null, game_day_end: null, bindingWindow: { start: 20123, end: 20124 } },
    { id: "b", game_day: null, game_day_end: null, bindingWindow: { start: 20123, end: 20125 } },
  ];
  const out = raceDayOverlaps({ columns, columnId: "a" });
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "b");
  assert.equal(out[0].sharedStart, null);
  assert.equal(out[0].sharedEnd, null);
});

test("raceDayOverlaps (T6): withdrawn kolonne → tom liste både som SELV og som modpart", () => {
  const columns = [
    { id: "a", withdrawn: true, game_day: 5, game_day_end: 5, bindingWindow: { start: 5, end: 5 } },
    { id: "b", game_day: 5, game_day_end: 5, bindingWindow: { start: 5, end: 5 } },
  ];
  assert.deepEqual(raceDayOverlaps({ columns, columnId: "a" }), []);
  assert.deepEqual(raceDayOverlaps({ columns, columnId: "b" }), []);
});

test("raceDayClashes: bygger på findSelectionOverlaps, kun overlap MED en delt rytter tæller som clash", () => {
  const columns = [
    { id: "a", name: "Le Mur de Huy", bindingWindow: { start: 5, end: 6 }, selection: { rider_ids: ["r1"] } },
    { id: "b", name: "Amstel Gold", bindingWindow: { start: 5, end: 6 }, selection: { rider_ids: ["r1", "r2"] } },
    { id: "c", name: "La Flèche", bindingWindow: { start: 100, end: 100 }, selection: { rider_ids: ["r1"] } },
  ];
  const clashes = raceDayClashes({ columns, columnId: "a" });
  assert.equal(clashes.length, 1);
  assert.equal(clashes[0].riderId, "r1");
  assert.equal(clashes[0].otherId, "b");
  assert.equal(clashes[0].otherName, "Amstel Gold");
});

// #4317: raceDayClashes() returnerer med vilje én post pr. (riderId, modløb)-par
// (RaceDayOverlapRow grupperer pr. modløb via otherId). Men tælles disse poster
// direkte som "antal ryttere i konflikt" (clashes.length), tælles én rytter der
// clasher med flere modløb flere gange. countDistinctClashRiders retter det.
test("countDistinctClashRiders: én rytter i konflikt med to modløb tæller som 1, ikke 2", () => {
  const columns = [
    { id: "a", name: "Le Mur de Huy", bindingWindow: { start: 5, end: 6 }, selection: { rider_ids: ["r1"] } },
    { id: "b", name: "Amstel Gold", bindingWindow: { start: 5, end: 6 }, selection: { rider_ids: ["r1"] } },
    { id: "c", name: "La Flèche", bindingWindow: { start: 5, end: 6 }, selection: { rider_ids: ["r1"] } },
  ];
  const clashes = raceDayClashes({ columns, columnId: "a" });
  // r1 clasher med BÅDE b og c -> to par i den rå liste ...
  assert.equal(clashes.length, 2);
  // ... men det er stadig kun ÉN rytter i konflikt.
  assert.equal(countDistinctClashRiders(clashes), 1);
});

test("countDistinctClashRiders: to forskellige ryttere i konflikt med hver sit modløb tæller som 2", () => {
  const columns = [
    { id: "a", name: "Le Mur de Huy", bindingWindow: { start: 5, end: 6 }, selection: { rider_ids: ["r1", "r2"] } },
    { id: "b", name: "Amstel Gold", bindingWindow: { start: 5, end: 6 }, selection: { rider_ids: ["r1"] } },
    { id: "c", name: "La Flèche", bindingWindow: { start: 5, end: 6 }, selection: { rider_ids: ["r2"] } },
  ];
  const clashes = raceDayClashes({ columns, columnId: "a" });
  assert.equal(clashes.length, 2);
  assert.equal(countDistinctClashRiders(clashes), 2);
});

test("countDistinctClashRiders: tom liste giver 0", () => {
  assert.equal(countDistinctClashRiders([]), 0);
  assert.equal(countDistinctClashRiders(), 0);
});

// ---------------------------------------------------------------------------
// #3410: låse-årsag i puljen. Puljens lås er "kan ikke tilføjes NOGEN kolonne";
// den kunne udløses af fire grunde, mens forklaringen kun kunne komme fra én.
// Nedenfor spejles puljens eget prædikat, så testene binder årsagen til den
// FAKTISKE lås og ikke til en parallel udledning.
// ---------------------------------------------------------------------------
const poolIsLocked = (riderId, columns, bindingMap) =>
  !columns.some((c) => canAddRiderToColumn({ column: c, bindingMap, riderId }));
const keyOnly = (key) => key; // fake t: returnér nøglen, så nøglevalget kan asserteres

test("riderLockReason: alle dagens løb er begyndt → all_races_started (#3410)", () => {
  const cols = [
    { id: "adr", name: "Adriatique", bindingWindow: W(3), lineup_locked: true, selection: { rider_ids: [] } },
    { id: "chn", name: "South China", bindingWindow: W(4), lineup_locked: true, selection: { rider_ids: [] } },
  ];
  const bindingMap = draftBindingMap(cols);
  // Rytteren er hverken udtaget eller bundet — han er låst udelukkende fordi løbene er startet.
  assert.equal(poolIsLocked("sprinter", cols, bindingMap), true);
  assert.deepEqual(riderLockReason({ riderId: "sprinter", columns: cols, bindingMap }),
    { code: "all_races_started", raceId: null, raceName: null });
  assert.equal(riderLockLabel({ reason: riderLockReason({ riderId: "sprinter", columns: cols, bindingMap }), t: keyOnly }),
    "racehub.lockAllStarted");
});

test("riderLockReason: alle dagens løb afmeldt → all_races_withdrawn (#3410)", () => {
  const cols = [
    { id: "adr", name: "Adriatique", bindingWindow: W(3), withdrawn: true, selection: { rider_ids: [] } },
    { id: "chn", name: "South China", bindingWindow: W(4), withdrawn: true, selection: { rider_ids: ["sprinter"] } },
  ];
  const bindingMap = draftBindingMap(cols);
  assert.equal(poolIsLocked("sprinter", cols, bindingMap), true);
  // Afmeldte løb navngives ALDRIG som årsag (Rod A, #1823) — heller ikke det han står i.
  assert.deepEqual(riderLockReason({ riderId: "sprinter", columns: cols, bindingMap }),
    { code: "all_races_withdrawn", raceId: null, raceName: null });
});

test("riderLockReason: blandet startet/afmeldt eller tomt bræt → all_races_unavailable (#3410)", () => {
  const cols = [
    { id: "adr", name: "Adriatique", bindingWindow: W(3), withdrawn: true, selection: { rider_ids: [] } },
    { id: "chn", name: "South China", bindingWindow: W(4), lineup_locked: true, selection: { rider_ids: [] } },
  ];
  const bindingMap = draftBindingMap(cols);
  assert.equal(riderLockReason({ riderId: "sprinter", columns: cols, bindingMap }).code, "all_races_unavailable");
  assert.equal(riderLockReason({ riderId: "sprinter", columns: [], bindingMap: {} }).code, "all_races_unavailable");
});

test("riderLockReason: udtaget i et overlappende løb → bound_overlap med løbsnavn (#3410)", () => {
  const cols = [
    { id: "bur", name: "Burgalesa", bindingWindow: W(3), selection: { rider_ids: ["yonas"] } },
    { id: "che", name: "Chesapeake", bindingWindow: W(3), selection: { rider_ids: [] } },
  ];
  const bindingMap = draftBindingMap(cols);
  assert.equal(poolIsLocked("yonas", cols, bindingMap), true);
  assert.deepEqual(riderLockReason({ riderId: "yonas", columns: cols, bindingMap }),
    { code: "bound_overlap", raceId: "bur", raceName: "Burgalesa" });
  assert.equal(riderLockLabel({ reason: riderLockReason({ riderId: "yonas", columns: cols, bindingMap }), t: (k, o) => `${k}:${o?.race}` }),
    "racehub.boundNamed:Burgalesa");
});

test("riderLockReason: ekstern binding uden navn → bound_overlap uden løbsnavn (#3410/#2256)", () => {
  const cols = [{ id: "che", name: "Chesapeake", bindingWindow: W(3), selection: { rider_ids: [] } }];
  // Løb uden for brættet, hvor backend ikke har båret et navn med.
  const bindingMap = { r1: [{ id: "ext", name: null, window: W(3) }] };
  assert.equal(poolIsLocked("r1", cols, bindingMap), true);
  assert.deepEqual(riderLockReason({ riderId: "r1", columns: cols, bindingMap }),
    { code: "bound_overlap", raceId: "ext", raceName: null });
  // Uden navn må teksten IKKE være den navngivne variant med et tomt hul i.
  assert.equal(riderLockLabel({ reason: riderLockReason({ riderId: "r1", columns: cols, bindingMap }), t: keyOnly }),
    "racehub.lockBoundUnnamed");
});

test("riderLockReason: en ledig kolonne → ikke låst → null (#3410)", () => {
  const cols = [
    { id: "bur", name: "Burgalesa", bindingWindow: W(3), selection: { rider_ids: ["yonas"] } },
    { id: "mun", name: "Münsterland", bindingWindow: W(5), selection: { rider_ids: [] } },
  ];
  const bindingMap = draftBindingMap(cols);
  assert.equal(poolIsLocked("yonas", cols, bindingMap), false);
  assert.equal(riderLockReason({ riderId: "yonas", columns: cols, bindingMap }), null);
  assert.equal(riderLockLabel({ reason: null, t: keyOnly }), null);
});

// FORWARD-GUARD 1 (#3410): låsen og årsagen må ALDRIG kunne blive uenige. Rod-årsagen var
// præcis to udledninger side om side. canAddRiderToColumn er nu riderColumnState's boolske
// skygge, og riderLockReason bygger på samme klassifikator — denne test fejler hvis nogen
// splitter dem ad igen.
test("riderLockReason: hver låst rytter får en årsag, hver ulåst får null (#3410)", () => {
  const shapes = [
    { id: "open", name: "Open", bindingWindow: W(3), selection: { rider_ids: [] } },
    { id: "mine", name: "Mine", bindingWindow: W(3), selection: { rider_ids: ["r1"] } },
    { id: "wd", name: "Withdrawn", bindingWindow: W(3), withdrawn: true, selection: { rider_ids: [] } },
    { id: "started", name: "Started", bindingWindow: W(3), lineup_locked: true, selection: { rider_ids: [] } },
    { id: "later", name: "Later", bindingWindow: W(9), selection: { rider_ids: [] } },
    { id: "laterMine", name: "Later mine", bindingWindow: W(9), selection: { rider_ids: ["r1"] } },
  ];
  // Alle delmængder af brættet (64 bræt) × den delte binding-kladde.
  for (let mask = 0; mask < 1 << shapes.length; mask++) {
    const columns = shapes.filter((_, i) => mask & (1 << i));
    const bindingMap = draftBindingMap(columns);
    for (const riderId of ["r1", "r2"]) {
      const locked = poolIsLocked(riderId, columns, bindingMap);
      const reason = riderLockReason({ riderId, columns, bindingMap });
      assert.equal(reason !== null, locked, `mask=${mask} rider=${riderId}: lås og årsag er uenige`);
      // Ingen låst chip uden en synlig forklaring — det var HELE fejlen i #3410.
      if (locked) {
        const label = riderLockLabel({ reason, t: keyOnly });
        assert.ok(label && label.length > 0, `mask=${mask} rider=${riderId}: låst uden tekst`);
      }
      // Og hver kolonne-tilstand skal matche det boolske svar, ellers er de to udledninger
      // drevet fra hinanden igen.
      for (const column of columns) {
        assert.equal(
          canAddRiderToColumn({ column, bindingMap, riderId }),
          riderColumnState({ column, bindingMap, riderId }) === "available",
          `mask=${mask} rider=${riderId} col=${column.id}: canAdd != state==="available"`,
        );
      }
    }
  }
});

// FORWARD-GUARD 2 (#3410): en årsagskode uden i18n-nøgle i BEGGE sprog ville rendere
// som rå nøgle-tekst i UI'et — samme klasse af fejl som den vi lukker her.
test("riderLockLabel: alle årsags-nøgler findes i både en og da (#3410)", () => {
  const codes = ["bound_overlap", "all_races_started", "all_races_withdrawn", "all_races_unavailable"];
  const keys = new Set(codes.map((code) => riderLockLabel({ reason: { code, raceName: null }, t: keyOnly })));
  keys.add(riderLockLabel({ reason: { code: "bound_overlap", raceName: "Adriatique" }, t: keyOnly }));
  assert.equal(keys.size, 5);
  for (const lng of ["en", "da"]) {
    const json = JSON.parse(readFileSync(fileURLToPath(new URL(`../../public/locales/${lng}/races.json`, import.meta.url)), "utf8"));
    for (const key of keys) {
      const value = key.split(".").reduce((node, part) => (node == null ? node : node[part]), json);
      assert.equal(typeof value, "string", `${lng}: mangler i18n-nøgle ${key}`);
      assert.ok(value.length > 0, `${lng}: tom i18n-nøgle ${key}`);
    }
  }
});

test("dayClearImpact: tæller kladden før serverens udtagelse og springer afmeldte løb over (#3428)", () => {
  const columns = [
    { id: "a", selection: { rider_ids: ["r1", "r2"] } },
    { id: "b", withdrawn: true, selection: { rider_ids: ["r3"] } },
    { id: "c", selection: { rider_ids: ["r4"] } },
    { id: "d", selection: null },
  ];
  assert.deepEqual(dayClearImpact(columns, { a: { rider_ids: ["r1", "r5", "r6"] } }), { races: 2, riders: 4 });
  assert.deepEqual(dayClearImpact(null), { races: 0, riders: 0 });
});

test("dayClearImpact: et løb med en låst, udtagen rytter bliver stående og tælles ikke (#9499)", () => {
  const locked = { id: "a", selection: { rider_ids: ["r1", "r2"] }, trainNowLock: { riderIds: ["r1"] } };
  const free = { id: "b", selection: { rider_ids: ["r3"] }, trainNowLock: { riderIds: ["r9"] } };
  assert.deepEqual(dayClearImpact([locked, free]), { races: 1, riders: 1 });
  assert.deepEqual(dayClearImpact([locked], { a: { rider_ids: ["r2"] } }), { races: 0, riders: 0 });
});
