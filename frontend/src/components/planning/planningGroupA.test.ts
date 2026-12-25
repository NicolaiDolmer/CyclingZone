// #8419 · Gruppe A: intet paa den nye planlaegningsside maa vaere daarligere end paa den gamle.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  bindingKey,
  buildSquadRows,
  copySquadFrom,
  draftSelection,
  draftSubmission,
  hardBindingsFrom,
  injuredAmong,
  injuredCounts,
  movableRiders,
  raceReadiness,
  releaseMoved,
  scopeRaces,
  squadNeed,
  suggestSquad,
  toPutBody,
  withoutMoved,
  type SeasonRace,
} from "../../lib/planningWorkbench.ts";
import { buildSeasonTimeline, squadCount } from "./seasonTimelineModel.ts";
import { paramsForMode } from "./planningViews.ts";
import { lensUsesProblemsFilter } from "./seasonMatrixLenses.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const LANGS = ["da", "en", "es", "fr", "nl"];
const planning = (lng: string) => JSON.parse(read(`../../../public/locales/${lng}/planning.json`));
const race = (id: string, day: number, extra: Partial<SeasonRace> = {}) =>
  ({ id, name: id, status: "scheduled", sizeMax: 6, gameDayStart: day, gameDayEnd: day, stages: 1, ...extra }) as SeasonRace;
const entry = (raceId: string, riderId: string) => ({ raceId, riderId, raceRole: null });
const dates = new Map([[1, "2026-12-26"], [2, "2026-12-30"], [20, "2027-01-20"]]);

test("fund 1: uden løb roser toppen ikke trupper, der ikke findes", () => {
  const until = "2027-01-02";
  assert.deepEqual(squadNeed([], { counts: new Map(), dates, until }), { races: 0, running: 0, need: 0 });
  assert.deepEqual(squadNeed([race("kørt", 1, { status: "completed" })], { counts: new Map(), dates, until }), { races: 0, running: 0, need: 0 });
  assert.deepEqual(squadNeed([race("ude", 1)], { counts: new Map(), withdrawn: new Set(["ude"]), dates, until }), { races: 1, running: 0, need: 0 });
  const head = read("./PlanningHeadLine.tsx");
  assert.match(head, /raceCount === 0 \? t\("subtitle\.noRaces"\) : runningCount > 0 \? t\("subtitle\.allReady"\) : null/);
  for (const lng of LANGS) assert.ok(planning(lng).subtitle.noRaces, lng);
});

test("fund 2: sæsonens linje tæller alle kommende løb, toppen kun de næste 8 dage", () => {
  const races = [race("nu", 1), race("senere", 20)];
  const counts = new Map([["nu", 6]]);
  assert.equal(squadNeed(races, { counts, dates, until: "2027-01-02" }).need, 0);
  assert.equal(squadNeed(races, { counts }).need, 1);
});

test("fund 6: en rytter, der er skadet ved start, fylder ingen plads", () => {
  const races = [race("a", 1), race("b", 2)];
  const entries = ["1", "2", "3", "4", "5", "6"].flatMap((id) => [entry("a", id), entry("b", id)]);
  const details = new Map([["6", { injuredUntil: "2026-12-26" }]]);
  const injured = injuredCounts(entries, races, dates, details, "2026-12-25");
  assert.deepEqual([...injured], [["a", 1]], "ude til og med slutdagen, klar til løbet efter");
  assert.equal(injuredAmong(["5", "6"], "2026-12-26", details), 1, "det åbne løb og sæsonens gitter bruger samme regel");
  assert.equal(injuredAmong(["5", "6"], "2026-12-30", details), 0);
  assert.match(read("./RaceWorkbench.tsx"), /picked: sel\.riderIds\.length - injuredPicked/);
  assert.match(read("../racehub/SeasonMatrix.jsx"), /raceCurrentCount\(draftByRace, race\.id\) - \(injuredIn\?\./);
  assert.deepEqual(raceReadiness(races[0], 6, new Set(), injured.get("a")), { state: "missing", picked: 5, target: 6, missing: 1, injured: 1 });
  assert.deepEqual(raceReadiness(races[1], 6, new Set(), injured.get("b")), { state: "ready", picked: 6, target: 6, missing: 0 });
  assert.equal(raceReadiness({ ...races[0], lineupLocked: true } as SeasonRace, 6, new Set(), 1).picked, 6, "et låst løb står, som det er");
  // Handlinger: assistenten fylder kun tomme pladser, saa et fuldt loeb med en skadet skjuler ikke det loeb, der mangler ryttere.
  const missing = (counts: [string, number][]) =>
    scopeRaces("missing", { allRaces: races, listRaces: races, checked: new Set(), withdrawn: new Set(), counts: new Map(counts) }).map((r) => r.id);
  assert.deepEqual(missing([["a", 6], ["b", 3]]), ["b"]);
  assert.deepEqual(missing([["a", 6], ["b", 6]]), []);
  const model = buildSeasonTimeline([races[0]] as any, [{ gameDay: 1, date: "2026-12-26" }], { a: 6 }, "2026-12-25", { injured });
  assert.equal(squadCount(model!.spans[0]), "5/6");
  for (const lng of LANGS) assert.match(planning(lng).status.injured, /#/, lng);
});

const board = {
  columns: [
    { id: "dag", withdrawn: false, lineup_locked: false, selection: { rider_ids: ["auto", "egen"], manual_rider_ids: ["egen"] } },
    { id: "ude", withdrawn: true, selection: { rider_ids: ["x"], manual_rider_ids: ["x"] } },
  ],
  externalBindings: { hånd: [{ id: "andet" }] },
};

test("fund 5: kun spillerens egne valg og låste løb binder, som på dagens tavle", () => {
  const hard = hardBindingsFrom(board)!;
  assert.deepEqual([...hard].sort(), [bindingKey("egen", "dag"), bindingKey("hånd", "andet")].sort());
  const locked = hardBindingsFrom({ columns: [{ ...board.columns[0], lineup_locked: true }], externalBindings: {} })!;
  assert.ok(locked.has(bindingKey("auto", "dag")));
  const old = hardBindingsFrom({ columns: [{ id: "dag", selection: { rider_ids: ["auto"] } }], externalBindings: {} })!;
  assert.ok(old.has(bindingKey("auto", "dag")), "uden oplysning om hvem der valgte, er rytteren låst");
  assert.equal(hardBindingsFrom({ columns: [] }), null);
});

test("fund 5: assistentens rytter kan flyttes, men aldrig en rytter vi er i tvivl om", () => {
  const races = [race("her", 1), race("dag", 1), race("andet", 1)];
  const entries = [entry("dag", "auto"), entry("dag", "egen"), entry("andet", "hånd")];
  const bound = [
    { rider_id: "auto", bound_race_id: "dag" },
    { rider_id: "egen", bound_race_id: "dag" },
    { rider_id: "hånd", bound_race_id: "andet" },
    { rider_id: "ukendt", bound_race_id: "findes-ikke" },
  ];
  const args = { race: races[0], bound, races, entries, hard: hardBindingsFrom(board) };
  assert.deepEqual([...movableRiders(args)], ["auto"]);
  assert.equal(movableRiders({ ...args, hard: null }).size, 0, "uden svar er alle låst, som før");
  assert.equal(movableRiders({ ...args, withdrawn: new Set(["her"]) }).size, 0, "at melde til igen flytter ingen");
  assert.equal(movableRiders({ ...args, locks: { dag: { riderIds: ["auto"] } } }).size, 0, "Træn nu låser i det andet løb");
  assert.equal(movableRiders({ ...args, races: races.map((r) => (r.id === "dag" ? { ...r, lineupLocked: true } as SeasonRace : r)) }).size, 0);
  assert.equal(movableRiders({ ...args, hard: new Set([...args.hard!, bindingKey("auto", "andet")]) }).size, 0, "bundet i endnu et løb samme dag");
});

test("fund 5: har assistenten sat rytteren i to løb på dagene, er han låst (serveren frigiver kun det ene)", () => {
  const races = [race("her", 1), race("dag", 1), race("andet", 1), race("senere", 20)];
  const bound = [{ rider_id: "auto", bound_race_id: "dag" }];
  const args = { race: races[0], bound, races, hard: new Set<string>() };
  const two = [entry("dag", "auto"), entry("andet", "auto")];
  assert.equal(movableRiders({ ...args, entries: two }).size, 0);
  assert.equal(movableRiders({ ...args, entries: two, withdrawn: new Set(["andet"]) }).size, 1, "et afmeldt løb holder ingen");
  assert.equal(movableRiders({ ...args, entries: [two[0], entry("senere", "auto")] }).size, 1, "et løb på andre dage tæller ikke");
});

test("fund 5: rytteren kan vælges, men forslag og kopi flytter ham ikke af sig selv", () => {
  const payload = {
    riders: [{ id: "auto", name: "A", suitability: 90 }, { id: "fri", name: "B", suitability: 50 }],
    bound_riders: [{ rider_id: "auto", bound_race_id: "dag", bound_race_name: "Dagsløb" }],
  } as any;
  const rows = buildSquadRows(payload, [], () => ({ rating: null, role: null }), new Set(["auto"]));
  assert.equal(rows[0].selectable, true);
  assert.equal(rows[0].busyIn, "Dagsløb");
  assert.equal(buildSquadRows(payload, [], () => ({ rating: null, role: null }))[0].selectable, false);
  assert.deepEqual(suggestSquad({ rows, max: 2, sprintLeaderAllowed: false }).riderIds, ["fri"]);
  assert.equal(copySquadFrom({ source: [entry("x", "auto")], rows, max: 2, sprintLeaderAllowed: false }).skipped, 1);
  for (const lng of LANGS) for (const key of ["moves", "movesTitle"]) assert.match(planning(lng).status[key], /\{race\}/, `${lng} ${key}`);
});

test("fund 5: efter gem står rytteren kun i det nye løb", () => {
  const races = [race("her", 1), race("dag", 1), race("senere", 20), race("låst", 1, { lineupLocked: true } as Partial<SeasonRace>)];
  const entries = [entry("her", "auto"), entry("dag", "auto"), entry("dag", "anden"), entry("senere", "auto"), entry("låst", "auto")];
  assert.deepEqual(releaseMoved(entries, "her", ["auto"], races).map((e) => `${e.raceId}:${e.riderId}`), ["her:auto", "dag:anden", "senere:auto", "låst:auto"]);
  assert.deepEqual(withoutMoved([{ rider_id: "auto" }, { rider_id: "egen" }], ["auto"]), [{ rider_id: "egen" }], "han står ikke længere som optaget");
});

test("fund 7: kladden fra Handlinger vises i det åbne løb uden at være løbets egen ændring", () => {
  const bench = read("./RaceWorkbench.tsx");
  assert.match(bench, /const dirty = state === "ready" && \(unsure \|\| selectionDirty\(ownSel, saved\)\);/);
  assert.match(bench, /const draftShown = state === "ready" && !dirty \? draftSquad : null;\s*const sel = draftShown \?\? ownSel;/);
  // Gem ved løbet gemmer den trup, spilleren ser: "intet ændres, før du gemmer" må ikke stå ved en død knap.
  assert.match(bench, /const squadUnsaved = dirty \|\| draftShown != null;/);
  assert.match(bench, /disabled=\{!squadUnsaved \|\| locked/);
  assert.match(bench, /const target = current\.draft \?\? current\.sel;/);
  assert.match(bench, /toPutBody\(target, /);
  assert.match(read("../../pages/PlanningWorkbenchPage.tsx"), /draftSquad=\{draftSquad\}/);
  for (const lng of LANGS) assert.ok(planning(lng).bulk.draft.open.own, lng);
});

test("fund 3: Formtop på telefon bruger de korte overskrifter, og hele ordet står i titlen", () => {
  const peak = read("./PeakView.tsx");
  for (const key of ["rating", "routeMatch", "fatigue"]) assert.ok(peak.includes(`t("squad.${key}"), { mobile: true, short: t("squad.short.${key}") }`), key);
  assert.match(peak, /title=\{short \? label : undefined\}/);
  assert.match(peak, /<span className="sr-only wide-table:hidden">\{label\}<\/span>/, "skærmlæseren får hele ordet");
  assert.match(peak, /data-testid="planning-peak-help"/, "og ?-knappen forklarer de korte ord");
});

test("fund 4: trup-tabellen måles igen, når indholdet bliver bredere, ikke kun når rammen ændres", () => {
  assert.match(read("./SquadTable.tsx"), /ro\.observe\(box\);[\s\S]{0,160}ro\.observe\(table\);/);
});

test("fund 8: Rutematch har en løbsmenu på telefon, der springer til løbet", () => {
  const view = read("./SeasonMatrixView.tsx");
  assert.match(view, /id="season-route-race"[\s\S]{0,200}jumpTo\(e\.target\.value\)/);
  assert.match(view, /scrollLeft = col \* RACE_COL/);
});

test("fund 9: ?lens=form åbner Form uden at ændre den huskede linse, og et eget valg rydder adressen", () => {
  const view = read("./SeasonMatrixView.tsx");
  assert.match(view, /isSeasonLens\(asked\) \? asked : readStoredLens/);
  assert.match(view, /p\.delete\("lens"\)/);
  assert.equal(paramsForMode(new URLSearchParams("mode=season&lens=form"), "week").has("lens"), false);
});

test("fund 10: U23 og juniorer uden formtop vises ikke i Formtop, men en gammel formtop bliver aldrig usynlig", () => {
  assert.match(read("./PeakView.tsx"), /shownRows = useMemo\(\(\) => peak\.rows\.filter\(\(r\) => r\.state !== "notSenior" \|\| r\.targets\.length > 0\)/);
});

test("fund 13: Kun problemer filtrerer også rytterne i Rutematch", () => {
  assert.equal(lensUsesProblemsFilter("routeMatch"), true);
  assert.match(read("../racehub/SeasonMatrix.jsx"), /visibleRiderIds: new Set\(visibleRiders\.map/);
  assert.match(read("./SeasonMatrixView.tsx"), /filter\(\(\{ rider \}\) => matrix\.visibleRiderIds\.has\(rider\.id\)\)/);
});

test("fund 17 og 18: hjælpen siger ikke længere, at kurven står over listen, og nævner Startlister med sidens egne ord", () => {
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const json = (ns: string) => JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/${ns}.json`, import.meta.url), "utf8"));
    const help = json("help");
    const tabs = json("planner").tabs;
    const form = help.faq.seasonPlannerNewPlanning.a;
    assert.ok(form.includes(tabs.squad) && form.includes(tabs.season), `${lang} form`);
    assert.doesNotMatch(form, /above the list|over listen|sobre la lista|au-dessus de la liste|boven de lijst/);
    const scouting = help.sections.raceSelection.scoutingNewPlanning.text;
    assert.ok(scouting.includes(json("planning").views.startlists), `${lang} startlister`);
    assert.ok(scouting.includes(json("races").racehub.scope.others), `${lang} andre divisioner`);
    assert.notEqual(help.sections.raceSelection.scouting.text, scouting, `${lang}: den gamle side har sin egen vejledning`);
  }
});

test("fund 21: hop via Deler løbsdag flytter tastaturet til det nye løbs navn", () => {
  const page = read("../../pages/PlanningWorkbenchPage.tsx");
  assert.match(page, /onOpenRace=\{hopToRace\}/);
  assert.match(page, /const stay = \(\) => \{\s*focusHeading\.current = false;/, "Bliv her glemmer hoppet");
  assert.match(page, /planning-race-heading"\]'\)\?\.focus\(\)/);
  assert.match(read("./RaceWorkbench.tsx"), /<h2 tabIndex=\{-1\} data-testid="planning-race-heading"/);
});

test("en trang truptabel viser typen under navnet, når kolonnen falder væk", () => {
  assert.match(read("./SquadTable.tsx"), /\{tight && type && \([\s\S]{0,240}planning-type-under-name/);
});

test("en rydning fra Handlinger sender spillerens mærke, også når løbet gemmes for sig", () => {
  const draft = { kinds: new Map([["a", "clear" as const]]), auto: new Map() };
  const single = toPutBody(draftSelection([], "a", "clear"), false);
  assert.equal(single.cleared, true, "uden mærket må assistenten fylde løbet igen (#9504)");
  const { changes } = draftSubmission([entry("a", "1")] as any, draft);
  assert.deepEqual(changes, [{ raceId: "a", ...single }], "løbets eget Gem og bjælkens Gem sender det samme");
  assert.match(read("../../pages/PlanningWorkbenchPage.tsx"), /\? draftSelection\(shownEntries, selectedId, draftKind\) : null/);
});

test("fund 6: dagens tavle tæller skadede fra på den nye side, og den gamle side er som før", () => {
  assert.match(read("../../pages/PlanningWorkbenchPage.tsx"), /<RaceHubBoard [^>]*countInjuredAsMissing \/>/);
  assert.match(read("../../pages/PlanningHubPage.jsx"), /<RaceHubBoard \/>/);
  assert.match(read("../racehub/RaceColumn.jsx"), /countInjuredAsMissing && column\.counts\.selected <= \(column\.size\?\.max \?\? Infinity\) \? fitSelected : column\.counts\.selected/);
});
