import { test } from "node:test";
import assert from "node:assert/strict";
import { dateToOrdinal, monthTicks, formatOrdinalShort, formatRaceDateLabel, statusMeta, riderFullName, railName, railNameLines, nextPlannableSeason, effectivePlannerFilter, plannerDivisions, defaultPlannerDivision, plannerBoardRaces, placeAxisLabels } from "./plannerShared.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

test("placeAxisLabels: ingen datoer oven i hinanden, vigtigst foerst, og aldrig ud over kanten", () => {
  const items = [
    { id: "today", x: 100, w: 32, priority: 0 },
    { id: "mine", x: 104, w: 40, priority: 2 },
    { id: "other", x: 102, w: 40, priority: 3 },
    { id: "last", x: 299, w: 50, priority: 3 },
  ];
  const placed = placeAxisLabels(items, { min: 0, max: 300 });
  assert.deepEqual(placed.get("today"), { x: 100, row: 0 });
  assert.equal(placed.get("mine").row, 1, "en nabo rykker en raekke op");
  assert.equal(placed.has("other"), false, "uden plads udelades den");
  assert.deepEqual(placed.get("last"), { x: 275, row: 0 }, "holdes inden for kanten");
});

test("dateToOrdinal: gyldig dato → heltal, ugyldig → null", () => {
  const a = dateToOrdinal("2026-07-13");
  const b = dateToOrdinal("2026-07-14");
  assert.equal(typeof a, "number");
  assert.equal(b - a, 1, "en dags forskel = ordinal +1");
  assert.equal(dateToOrdinal(null), null);
  assert.equal(dateToOrdinal("nonsense"), null);
});

test("monthTicks: ét tick pr. måned inden for intervallet med lokaliseret label", () => {
  const ticks = monthTicks(dateToOrdinal("2026-03-15"), dateToOrdinal("2026-06-10"), MONTHS);
  const labels = ticks.map((t) => t.label);
  // Apr, May, Jun ligger i intervallet (Mar 1 er før start).
  assert.deepEqual(labels, ["Apr", "May", "Jun"]);
});

test("monthTicks: tomt ved ugyldigt interval", () => {
  assert.deepEqual(monthTicks(null, null, MONTHS), []);
  assert.deepEqual(monthTicks(100, 100, MONTHS), []);
});

test("formatOrdinalShort: '12 Jun'-form", () => {
  assert.equal(formatOrdinalShort(dateToOrdinal("2026-06-12"), MONTHS), "12 Jun");
  assert.equal(formatOrdinalShort(null, MONTHS), "");
});

test("statusMeta: redundant glyf pr. status (ikke kun farve)", () => {
  assert.equal(statusMeta("on_track").icon, "check");
  assert.equal(statusMeta("at_risk").icon, "down");
  assert.equal(statusMeta("pending").glyph, "•");
  assert.equal(statusMeta("unknown").key, "pending");
});

test("railNameLines: lange navne deles på to linjer og afkortes aldrig", () => {
  assert.deepEqual(railNameLines("Lars Vermeulen"), ["Lars Vermeulen"]);
  assert.deepEqual(railNameLines("Maximiliaan van den Broecke"), ["Maximiliaan", "van den Broecke"]);
  for (const name of ["Jean-Christophe de la Rochefoucauld", "Enmellemrumsløsogmegetlangnavn"]) {
    const lines = railNameLines(name);
    assert.equal(lines.join(" "), name);
    assert.ok(lines.length <= 2);
  }
});

test("railName: et navn, der er for bredt til feltet, deles på flere linjer, aldrig færre tegn og aldrig under 12", () => {
  const wide = (text) => text.length * 7;
  assert.deepEqual(railName("Lars Vermeulen", wide, 146), { lines: ["Lars Vermeulen"], size: 13.5 });
  assert.deepEqual(railName("Wilhelmina Wolfsberger", wide, 146), { lines: ["Wilhelmina", "Wolfsberger"], size: 13.5 }, "22 tegn, men for bredt");
  assert.deepEqual(railName("Jean-Christophe Vandenbroucke-Rochefoucauld", wide, 146).lines, ["Jean-Christophe", "Vandenbroucke-", "Rochefoucauld"], "deles ved bindestregen");
  for (const name of ["Enmellemrumsløsogmegetlangnavn", "Jean-Christophe Vandenbroucke-Rochefoucauld", "Jo Enmellemrumsløsogmegetlangnavn"]) {
    const { lines, size } = railName(name, wide, 146);
    // Et brud midt i et ord har en bindestreg; et ord delt ved mellemrum eller egen bindestreg får ingen ekstra.
    const plain = (text) => text.replace(/[\s-]/g, "");
    assert.equal(plain(lines.join("")), plain(name));
    assert.ok(lines.slice(0, -1).every((line, i) => line.endsWith("-") || name.includes(`${line} ${lines[i + 1].split("-")[0]}`)), lines.join("|"));
    assert.equal(size, 12);
    assert.ok(lines.length <= 3);
    for (const line of lines) assert.ok((wide(line) * size) / 13.5 <= 146, `${line} går ind under ratingen`);
  }
});

test("riderFullName: hele navnet, ingen initialer", () => {
  assert.equal(riderFullName({ firstname: "Lars", lastname: "Vermeulen" }), "Lars Vermeulen");
  assert.equal(riderFullName({ lastname: "Novak" }), "Novak");
});

// #2883: sæson-nudge — planneren viste ingen proaktiv besked om at S2 kunne
// planlægges, selvom sæson-vælgeren (#2518) allerede understøttede det.
test("nextPlannableSeason: finder nærmeste senere sæson end den viste", () => {
  const seasons = [
    { id: "s1", number: 1, status: "active" },
    { id: "s2", number: 2, status: "upcoming" },
  ];
  assert.deepEqual(nextPlannableSeason(seasons, 1), { id: "s2", number: 2, status: "upcoming" });
});

test("nextPlannableSeason: ingen kandidat når den viste sæson allerede er den seneste", () => {
  const seasons = [
    { id: "s1", number: 1, status: "active" },
    { id: "s2", number: 2, status: "upcoming" },
  ];
  assert.equal(nextPlannableSeason(seasons, 2), null);
});

test("nextPlannableSeason: vælger den NÆRMESTE senere sæson, ikke den seneste, når flere findes", () => {
  const seasons = [
    { id: "s1", number: 1, status: "active" },
    { id: "s2", number: 2, status: "upcoming" },
    { id: "s3", number: 3, status: "upcoming" },
  ];
  assert.deepEqual(nextPlannableSeason(seasons, 1), { id: "s2", number: 2, status: "upcoming" });
});

test("nextPlannableSeason: null/tom liste eller ukendt viewingNumber → ingen nudge", () => {
  assert.equal(nextPlannableSeason(null, 1), null);
  assert.equal(nextPlannableSeason([], 1), null);
  assert.equal(nextPlannableSeason([{ id: "s2", number: 2 }], null), null);
});

// ── #3018 · ingen "mine løb" før divisionen er afgjort ────────────────────────
// thelamba 26/7: planlæggeren viste D3's kalender for S2 til et hold på vej op i
// D2. Boardet markerer nu intet som isMine i den situation, så default-filteret
// "mine" ville tegne et TOMT bræt. effectivePlannerFilter tvinger hele
// kalenderen frem i stedet, så manageren stadig kan orientere sig.

test("effectivePlannerFilter: divisionPending tvinger 'all' uanset valgt filter", () => {
  assert.equal(effectivePlannerFilter("mine", true), "all");
  assert.equal(effectivePlannerFilter("all", true), "all");
});

test("effectivePlannerFilter: uden divisionPending er managerens valg urørt", () => {
  assert.equal(effectivePlannerFilter("mine", false), "mine");
  assert.equal(effectivePlannerFilter("all", false), "all");
});

// #4312: maerkatet skal komme fra AEGTE etapedatoer. Funktionen havde ingen test
// da fejlen blev fundet, saa adfaerden var ikke laast af noget.
test("formatRaceDateLabel: endagsloeb viser en dato", () => {
  assert.equal(formatRaceDateLabel({ date: "2026-09-02", dateEnd: "2026-09-02" }, MONTHS), "2 Sep");
});

test("formatRaceDateLabel: etapeloeb viser spaendet fra dateEnd, samme maaned", () => {
  assert.equal(formatRaceDateLabel({ date: "2026-09-07", dateEnd: "2026-09-12" }, MONTHS), "7-12 Sep");
});

test("formatRaceDateLabel: maaned-skift skriver begge maaneder", () => {
  assert.equal(formatRaceDateLabel({ date: "2026-08-28", dateEnd: "2026-09-02" }, MONTHS), "28 Aug - 2 Sep");
});

// FORWARD-GUARD, hele grunden til #4312. Loebsdags-spaendet maa ALDRIG blive lagt
// oven i startdatoen. Tour de l'Hexagone i S3: game_day 28-46 (19 loebsdage), men
// loebet koerer 7. til 12. september (6 kalenderdage). Den gamle formel
// startOrd + (gameDayEnd - gameDayStart) gav "7-25 Sep".
test("formatRaceDateLabel: loebsdags-spaend lægges ALDRIG oven i datoen (#4312)", () => {
  const tour = { date: "2026-09-07", dateEnd: "2026-09-12", gameDayStart: 28, gameDayEnd: 46 };
  const out = formatRaceDateLabel(tour, MONTHS);
  assert.equal(out, "7-12 Sep");
  assert.ok(!out.includes("25"), "25 Sep var den gamle, forkerte slutdato");
});

// Vueltaen var det vaerste tilfaelde: maerkatet sluttede 4. oktober, en uge efter
// saesonen sluttede 27. september.
test("formatRaceDateLabel: Vuelta-tilfaeldet rækker ikke ud over saesonen (#4312)", () => {
  const vuelta = { date: "2026-09-16", dateEnd: "2026-09-21", gameDayStart: 53, gameDayEnd: 71 };
  const out = formatRaceDateLabel(vuelta, MONTHS);
  assert.equal(out, "16-21 Sep");
  assert.ok(!out.includes("Oct"), "maerkatet maa ikke naa oktober");
});

test("formatRaceDateLabel: manglende dateEnd viser startdatoen alene, ikke et opdigtet spaend", () => {
  assert.equal(formatRaceDateLabel({ date: "2026-09-07", gameDayStart: 28, gameDayEnd: 46 }, MONTHS), "7 Sep");
  assert.equal(formatRaceDateLabel({ date: "2026-09-07", dateEnd: null }, MONTHS), "7 Sep");
});

test("formatRaceDateLabel: ugyldig startdato giver tom streng", () => {
  assert.equal(formatRaceDateLabel({ date: null, dateEnd: "2026-09-12" }, MONTHS), "");
  assert.equal(formatRaceDateLabel(null, MONTHS), "");
});

// ── #5841: Formplans divisionsvaelger + een kopi pr. loeb ──────────────────────

const strip = (...terrains) => terrains.map((terrain, i) => ({ stage: i + 1, terrain, summit: false }));
const boardRace = (id, division, extra = {}) => ({
  id, name: "Ronde X", division, date: "2026-12-01", dateEnd: "2026-12-02", stages: 2,
  stageProfiles: strip("flat", "hilly"), isMine: false, ...extra,
});

test("plannerDivisions: distinkte divisioner, sorteret, uden huller", () => {
  assert.deepEqual(plannerDivisions([boardRace("a", 3), boardRace("b", 1), boardRace("c", 3), { id: "d", division: null }]), [1, 3]);
  assert.deepEqual(plannerDivisions(null), []);
});

test("defaultPlannerDivision: kommende saeson starter paa den forventede, ellers holdets egen", () => {
  const races = [boardRace("a", 1), boardRace("b", 2, { isMine: true })];
  assert.equal(defaultPlannerDivision(races, { divisionPending: true, expectedDivision: 3 }), 3);
  assert.equal(defaultPlannerDivision(races, { divisionPending: true, expectedDivision: null }), null, "ukendt = alle divisioner");
  assert.equal(defaultPlannerDivision(races, { divisionPending: false }), 2);
  assert.equal(defaultPlannerDivision([boardRace("a", 1)], {}), null);
});

test("plannerBoardRaces: puljernes ens loeb staar een gang, holdets eget vinder", () => {
  const races = [boardRace("a", 3), boardRace("b", 3, { isMine: true }), boardRace("c", 3), boardRace("d", 3)];
  const out = plannerBoardRaces(races, { division: 3 });
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "b");
  assert.equal(plannerBoardRaces(races.filter((r) => !r.isMine), { division: 3 })[0].id, "a", "uden eget loeb vinder den foerste pulje");
});

test("plannerBoardRaces: divisionsfilteret og afvigende ruter/datoer holder loebene adskilt", () => {
  const races = [
    boardRace("a", 3),
    boardRace("b", 3, { stageProfiles: strip("flat", "mountain") }),
    boardRace("c", 3, { date: "2026-12-03", dateEnd: "2026-12-04" }),
    boardRace("d", 1),
  ];
  assert.deepEqual(plannerBoardRaces(races, { division: 3 }).map((r) => r.id), ["a", "b", "c"]);
  assert.deepEqual(plannerBoardRaces(races, { division: 1 }).map((r) => r.id), ["d"]);
  assert.deepEqual(plannerBoardRaces(races, { division: null }).map((r) => r.id), ["a", "b", "c", "d"], "null = alle divisioner");
  assert.deepEqual(plannerBoardRaces(null), []);
});
