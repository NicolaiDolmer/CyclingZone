// #4629 · preview-mock for /api/training/programs (Program-fanen, beta 26/9).
//
// Bevidst KUN i installPreviewMock.js og ikke i mockHandlers.js: Playwright-
// fixtures deler mockHandlers, og en ny Program-fane ville flytte de
// eksisterende /training-snapshots. Her er funktionen ON (preview-override af den
// aegte beta-gate), saa ejeren kan se og gennemklikke den paa preview foer
// flaget flyttes. ?programs=off giver dagens Ugeplan-fane til et foer/efter-par.
//
// KATALOGET er en KOPI af backend/lib/trainingPrograms.js (preview kan ikke
// importere backend-kode). Kopien holdes aerlig af en drift-test:
// backend/lib/trainingPrograms.previewDrift.test.js fejler hvis de to afviger.

import { injuredSlotsToday } from "../lib/training.js";

const SLOTS = 5;
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const INTENSITY = {
  rest: "rest", recovery: "recovery", technique: "easy", aero: "easy", loebslaere: "easy", endurance: "easy",
  tempo: "normal", vo2max: "hard", vo2max_climb: "hard", vo2max_punch: "hard", threshold: "hard", sprint: "hard",
  cobbled_sectors: "hard", echelon_drills: "hard", attack_repeats: "hard",
};

export const PREVIEW_TRAINING_PROGRAMS = [
  {"key":"sprinter","name":{"en":"Sprinter","da":"Sprinter"},"tagline":{"en":"Sprint twice a week and echelon drills once, so the finish stays fast.","da":"Sprint to gange og vifteøvelser én gang om ugen, så afslutningen forbliver hurtig."},"targetTypes":["sprinter"],"audience":null,"days":{"mon":"sprint","tue":"endurance","wed":"echelon_drills","thu":"recovery","fri":"sprint","sat":"endurance","sun":"rest"}},
  {"key":"hill_climber","name":{"en":"Hill climber","da":"Bjergrytter"},"tagline":{"en":"Four interval days a week, two of them on climbs, for riders who win uphill.","da":"Fire intervaldage om ugen, to af dem på stigninger, til ryttere der vinder op ad bakke."},"targetTypes":["climber"],"audience":null,"days":{"mon":"vo2max","tue":"vo2max_climb","wed":"recovery","thu":"vo2max","fri":"vo2max_climb","sat":"endurance","sun":"rest"}},
  {"key":"cobbles_rider","name":{"en":"Cobbles rider","da":"Brostensrytter"},"tagline":{"en":"Three technique days, two long rides and one hard day on the cobbles.","da":"Tre teknikdage, to lange ture og én hård dag på brostenene."},"targetTypes":["brostensrytter"],"audience":null,"days":{"mon":"technique","tue":"endurance","wed":"technique","thu":"endurance","fri":"technique","sat":"cobbled_sectors","sun":"rest"}},
  {"key":"gc_rider","name":{"en":"GC rider","da":"GC-rytter"},"tagline":{"en":"Intervals, threshold and climbing for riders who have to last three weeks.","da":"Intervaller, tærskel og klatring til ryttere der skal holde i tre uger."},"targetTypes":["gc"],"audience":null,"days":{"mon":"vo2max","tue":"threshold","wed":"vo2max_climb","thu":"recovery","fri":"vo2max","sat":"endurance","sun":"rest"}},
  {"key":"all_rounder","name":{"en":"All-rounder","da":"Rouleur"},"tagline":{"en":"Tempo, aero and crosswind work for the rider who does a bit of everything.","da":"Tempo, aero og sidevind til rytteren der kan lidt af det hele."},"targetTypes":["rouleur"],"audience":null,"days":{"mon":"tempo","tue":"aero","wed":"echelon_drills","thu":"threshold","fri":"recovery","sat":"endurance","sun":"rest"}},
  {"key":"puncheur","name":{"en":"Puncheur","da":"Bakkerytter"},"tagline":{"en":"Short, hard efforts for steep finishes and late attacks.","da":"Korte, hårde tag til stejle afslutninger og sene angreb."},"targetTypes":["puncheur"],"audience":null,"days":{"mon":"vo2max_punch","tue":"attack_repeats","wed":"recovery","thu":"vo2max","fri":"attack_repeats","sat":"endurance","sun":"rest"}},
  {"key":"breakaway","name":{"en":"Breakaway rider","da":"Baroudeur"},"tagline":{"en":"Threshold, race craft and attacks for riders who go early.","da":"Tærskel, løbslære og angreb til ryttere der kører tidligt væk."},"targetTypes":["baroudeur"],"audience":null,"days":{"mon":"threshold","tue":"loebslaere","wed":"endurance","thu":"attack_repeats","fri":"recovery","sat":"tempo","sun":"rest"}},
  {"key":"classics","name":{"en":"Classics rider","da":"Klassikerrytter"},"tagline":{"en":"Cobbles, crosswinds and punch for the one-day races in spring.","da":"Brosten, sidevind og punch til forårets endagsløb."},"targetTypes":["brostensrytter","puncheur"],"audience":null,"days":{"mon":"cobbled_sectors","tue":"endurance","wed":"echelon_drills","thu":"recovery","fri":"vo2max_punch","sat":"tempo","sun":"rest"}},
  {"key":"time_trial","name":{"en":"Time triallist","da":"TT-specialist"},"tagline":{"en":"Threshold and aero position for the race against the clock.","da":"Tærskel og aerostilling til løbet mod uret."},"targetTypes":["tt"],"audience":null,"days":{"mon":"threshold","tue":"aero","wed":"recovery","thu":"threshold","fri":"endurance","sat":"echelon_drills","sun":"rest"}},
  {"key":"build_base","name":{"en":"Build base","da":"Byg base"},"tagline":{"en":"Long, easy volume that builds the foundation for everything else.","da":"Lange, rolige kilometer der bygger fundamentet til alt det andet."},"targetTypes":[],"audience":"all","days":{"mon":"endurance","tue":"technique","wed":"endurance","thu":"recovery","fri":"endurance","sat":"tempo","sun":"rest"}},
  {"key":"recovery_week","name":{"en":"Recovery week","da":"Restitutionsuge"},"tagline":{"en":"A light week that brings fatigue down before the next block.","da":"En let uge der får trætheden ned før næste blok."},"targetTypes":[],"audience":"all","days":{"mon":"recovery","tue":"recovery","wed":"technique","thu":"recovery","fri":"rest","sat":"recovery","sun":"rest"}},
  {"key":"technical_focus","name":{"en":"Technical focus","da":"Teknisk fokus"},"tagline":{"en":"Technique, aero and race craft, light on the legs.","da":"Teknik, aero og løbslære, let for benene."},"targetTypes":[],"audience":"allYouth","days":{"mon":"technique","tue":"aero","wed":"loebslaere","thu":"technique","fri":"recovery","sat":"endurance","sun":"rest"}},
  {"key":"balanced_week","name":{"en":"Balanced week","da":"Afbalanceret uge"},"tagline":{"en":"A bit of everything: endurance, technique, tempo and one interval day.","da":"Lidt af det hele: udholdenhed, teknik, tempo og én intervaldag."},"targetTypes":[],"audience":"all","days":{"mon":"endurance","tue":"technique","wed":"tempo","thu":"recovery","fri":"vo2max","sat":"endurance","sun":"rest"}},
  {"key":"hard_block","name":{"en":"Hard block","da":"Hård blok"},"tagline":{"en":"A demanding week of intervals and threshold for riders in good shape.","da":"En krævende uge med intervaller og tærskel til ryttere i god form."},"targetTypes":[],"audience":"experienced","days":{"mon":"vo2max","tue":"threshold","wed":"recovery","thu":"vo2max","fri":"recovery","sat":"tempo","sun":"rest"}},
  {"key":"active_recovery","name":{"en":"Active recovery block","da":"Aktiv restitutionsblok"},"tagline":{"en":"Mostly recovery rides with a few light days to keep the legs moving.","da":"Mest restitution med et par lette dage, så benene bliver ved med at køre."},"targetTypes":[],"audience":"all","days":{"mon":"recovery","tue":"endurance","wed":"recovery","thu":"technique","fri":"recovery","sat":"endurance","sun":"rest"}},
  {"key":"youth_development","name":{"en":"Youth development","da":"Ungdomsopbygning"},"tagline":{"en":"Skills and endurance first, no hard days.","da":"Færdigheder og udholdenhed først, ingen hårde dage."},"targetTypes":[],"audience":"youth","days":{"mon":"technique","tue":"endurance","wed":"aero","thu":"endurance","fri":"loebslaere","sat":"tempo","sun":"rest"}},
  {"key":"peak_week","name":{"en":"Peak week","da":"Topformuge"},"tagline":{"en":"Sharpen with intervals, then rest before the goal race.","da":"Skærp med intervaller, og hvil så før målløbet."},"targetTypes":[],"audience":"all","days":{"mon":"vo2max","tue":"recovery","wed":"threshold","thu":"recovery","fri":"rest","sat":"tempo","sun":"rest"}},
  {"key":"every_other_day","name":{"en":"Every other day","da":"Hver anden dag"},"tagline":{"en":"Hard and easy days in turn, so every hard day starts fresh.","da":"Hårde og lette dage på skift, så hver hård dag starter frisk."},"targetTypes":[],"audience":"all","days":{"mon":"vo2max","tue":"recovery","wed":"threshold","thu":"recovery","fri":"vo2max","sat":"endurance","sun":"rest"}},
  {"key":"race_rest","name":{"en":"Race rest","da":"Løbshvile"},"tagline":{"en":"Mostly rest for riders with many race days in their legs.","da":"Mest hvile til ryttere med mange løbsdage i benene."},"targetTypes":[],"audience":"manyRaceDays","days":{"mon":"rest","tue":"recovery","wed":"vo2max","thu":"rest","fri":"endurance","sat":"rest","sun":"recovery"}},
  {"key":"six_and_one","name":{"en":"Six and one","da":"Seks-og-én"},"tagline":{"en":"Six training days and one rest day for young talents with few races.","da":"Seks træningsdage og én hviledag til unge talenter med få løb."},"targetTypes":[],"audience":"youngStars","days":{"mon":"vo2max","tue":"threshold","wed":"vo2max","thu":"tempo","fri":"vo2max","sat":"endurance","sun":"rest"}},
  {"key":"veteran_maintenance","name":{"en":"Veteran maintenance","da":"Veteranvedligehold"},"tagline":{"en":"More rest and steady work to keep an older rider going.","da":"Mere hvile og jævnt arbejde, så en ældre rytter holder niveauet."},"targetTypes":[],"audience":"veterans","days":{"mon":"rest","tue":"endurance","wed":"threshold","thu":"recovery","fri":"endurance","sat":"rest","sun":"recovery"}},
  {"key":"youth_push","name":{"en":"Youth push","da":"Ungdomsfremdrift"},"tagline":{"en":"Intervals and sprint for juniors, U23 riders and the academy.","da":"Intervaller og sprint til juniorer, U23-ryttere og akademiet."},"targetTypes":[],"audience":"youthSquads","days":{"mon":"vo2max","tue":"sprint","wed":"vo2max","thu":"recovery","fri":"vo2max","sat":"threshold","sun":"rest"}},
];

export function previewTrainingProgramsEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("programs");
    if (param === "on") localStorage.setItem("cz_mock_programs", "1");
    if (param === "off") localStorage.setItem("cz_mock_programs", "0");
    return localStorage.getItem("cz_mock_programs") !== "0";
  } catch {
    return true;
  }
}

// Loebsdags-kolonnerne paa preview: SEED_TRAINING baerer allerede dayClose
// (training_tick_per_race_day on, 5 loebsdage i gitteret). ?raceDays=1 fjerner
// den, saa gitteret kan ses som i prod i dag (flag off: kun "Hele dagen").
function previewTrainingWeekEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("trainingWeek");
    if (param === "1") localStorage.setItem("cz_mock_training_week", "1");
    if (param === "0") localStorage.setItem("cz_mock_training_week", "0");
    return localStorage.getItem("cz_mock_training_week") !== "0";
  } catch {
    return false;
  }
}

// #8592: "Kun denne dag" paa preview. Kontakten er on i prod, saa preview er det ogsaa; ?dayOverride=0 slukker. Valgene lever i
// hukommelsen for preview-sessionen (Map dato -> { rytter: { session, effort?, trainingBeforeRest?, beatsRule? } }).
function previewDayOverrideEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("dayOverride");
    if (param === "1") localStorage.setItem("cz_mock_day_override", "1");
    if (param === "0") localStorage.setItem("cz_mock_day_override", "0");
    return localStorage.getItem("cz_mock_day_override") !== "0";
  } catch {
    return false;
  }
}
const previewDayOverrides = new Map();
const ymdPlus = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
// #8819: preview-fiktion for markeringerne. Grænsens markering i morgen for ryttere, hvis prognose
// for i aften er hoej (samme greb som serveren: aftenens tal er morgendagens start), og et par
// udfald i gaar, saa "Kun denne dag" over I dag kan ses. Ingen motortal.
const PREVIEW_RULE_FATIGUE = 60;
function previewRuleMarks(seedTraining) {
  const riders = previewForecast(seedTraining).riders ?? {};
  return Object.fromEntries(Object.entries(riders).filter(([, r]) => r.fatigue > PREVIEW_RULE_FATIGUE).map(([id]) => [id, { kind: "fatigue", fallback: "rest" }]));
}
function previewRecent(seedTraining) {
  const ids = Object.keys(seedTraining.condition ?? {});
  if (ids.length < 3) return [];
  const yesterday = ymdPlus(-1);
  return [
    { date: yesterday, riderId: ids[1], session: "threshold", outcome: "fatigue_rule", some: false, beatsRule: false },
    { date: yesterday, riderId: ids[0], session: "rest", outcome: "race", some: true, beatsRule: false },
    { date: yesterday, riderId: ids[2], session: "endurance", outcome: "trained", some: false, beatsRule: false },
  ];
}
// #9173: dagens valg. To ryttere har et fra start (fiktion), saa linjerne kan ses: loebet tog noget af den enes, og
// graensen tager hele den andens, indtil der vaelges igen. Alle andre valg koerer som valgt.
function previewChoiceRiders(seedTraining) {
  const ids = Object.keys(seedTraining.condition ?? {});
  const raced = ids.find((id) => seedTraining.racingToday?.[id]) ?? ids[0];
  return { raced, limited: ids.find((id) => id !== raced) };
}
function previewChoicesToday(seedTraining) {
  const today = ymdPlus(0);
  const { raced, limited } = previewChoiceRiders(seedTraining);
  if (!previewDayOverrides.has(today)) {
    previewDayOverrides.set(today, limited ? { [raced]: { session: "rest" }, [limited]: { session: "threshold" } } : {});
  }
  return previewDayOverrides.get(today);
}
// Som serveren (nextChoice i backend/lib/trainingDayOverride8592.js): det, trykket ikke naevner, staar, og traeningen
// huskes hen over Hvile.
function nextPreviewChoice(before, body) {
  const effort = body.effort === undefined ? before?.effort : body.effort;
  const training = before?.session && !["rest", "recovery"].includes(before.session) ? before.session : before?.trainingBeforeRest;
  const session = body.levelOnly ? training ?? null : body.session;
  return { session, ...(effort ? { effort } : {}), ...(session === "rest" && training ? { trainingBeforeRest: training } : {}) };
}
function previewOutcomeToday(seedTraining, id, choice) {
  const { raced, limited } = previewChoiceRiders(seedTraining);
  const { trainingBeforeRest: _kept, ...shown } = choice;
  if (id === raced) return { ...shown, outcome: "race", some: true };
  if (id === limited && !choice.beatsRule) {
    const limitSlots = Object.fromEntries(Array.from({ length: SLOTS }, (_, slot) => [slot, { session: "rest", intensity: "rest" }]));
    return { ...shown, outcome: "fatigue_rule", some: false, limitSlots };
  }
  return { ...shown, outcome: "trained", some: false };
}
function dayOverridesMockRoute(method, body, seedTraining) {
  if (!previewDayOverrideEnabled()) {
    return method === "GET" ? { status: 200, body: { enabled: false, overrides: [] } } : { status: 409, body: { error: "feature_disabled" } };
  }
  const window7 = Array.from({ length: 7 }, (_, i) => ymdPlus(i + 1));
  const today = ymdPlus(0);
  previewChoicesToday(seedTraining);
  if (method === "GET") {
    const overrides = [...previewDayOverrides].flatMap(([date, map]) => Object.entries(map).map(([riderId, o]) => ({ riderId, date, ...o })));
    return { status: 200, body: { enabled: true, today, window: window7, overrides, recent: previewRecent(seedTraining) } };
  }
  if (![today, ...window7].includes(body?.date)) return { status: 400, body: { error: "invalid_date" } };
  const ids = Array.isArray(body?.riderIds) ? body.riderIds : [];
  const map = { ...(previewDayOverrides.get(body.date) ?? {}) };
  const marks = body.date === ymdPlus(1) ? previewRuleMarks(seedTraining) : {}; // DO-10: som serveren, kun i morgen
  const beatsLimit = (id) => !!marks[id] || (body.date === today && id === previewChoiceRiders(seedTraining).limited); // valget er nyere end graensen
  for (const id of ids) {
    if (method === "PUT") map[id] = { ...nextPreviewChoice(map[id], body), ...(beatsLimit(id) ? { beatsRule: true } : {}) };
    else delete map[id];
  }
  previewDayOverrides.set(body.date, map);
  const overrides = method === "PUT" ? ids.map((riderId) => ({ riderId, date: body.date, ...map[riderId] })) : undefined;
  return { status: 200, body: { ok: true, date: body.date, riderIds: ids, ...(overrides ? { overrides } : {}) } };
}

// #8580: i dag + 7 dage. Loebene frem er preview-fiktion; dag 6 har ingen fuld akse endnu.
function previewWeek(seedTraining) {
  const ids = Object.keys(seedTraining.condition ?? {});
  const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const fixtures = {
    2: { race: { raceId: "pv-trofeo", name: "Trofeo Preview", kind: "oneday", stages: [1] }, slots: [2] },
    4: { race: { raceId: "pv-ronde", name: "Ronde Preview", kind: "stage", stages: [1] }, slots: [1, 3] },
    5: { race: { raceId: "pv-ronde", name: "Ronde Preview", kind: "stage", stages: [3] }, slots: [0, 2, 4] },
  };
  const days = [];
  for (let i = 0; i < 8; i += 1) {
    const d = new Date();
    d.setDate(d.getDate() + i);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const weekday = weekdays[d.getDay()];
    if (i === 0) {
      // Dagens etape i preview-kalenderen (Tour de Preview); holdets ryttere med = dem med loebsfelter i dag.
      const today = previewForecast(seedTraining);
      const own = Object.values(today.riders ?? {}).filter((r) => (r.raceSlots ?? []).length > 0).length;
      days.push({ date, weekday, available: true, races: own ? [{ raceId: "pv-tour", name: "Tour de Preview", kind: "stage", stages: [3], ownRiders: own }] : [], today });
      continue;
    }
    if (i === 6) { days.push({ date, weekday, available: false, races: [], riders: {} }); continue; }
    const fx = fixtures[i];
    // #9253: en skadet rytter hviler sine skadede felter og starter ikke (som motoren); ugens
    // prognose sender skadede felter som restSlots for alle ryttere (trainingWeekForecast.js).
    const injured = Object.fromEntries(ids.map((id) => [id, injuredSlotsToday(seedTraining.condition[id], new Date(), SLOTS, i)]));
    const racers = fx ? ids.filter((id, idx) => idx % 3 === 0 && injured[id].length === 0) : [];
    const riders = Object.fromEntries(ids.map((id, idx) => [id, {
      raceSlots: racers.includes(id) ? fx.slots : [],
      restSlots: i === 3 && idx === 1 ? [0, 1, 2, 3, 4] : injured[id],
    }]));
    const overrides = previewDayOverrideEnabled() ? previewDayOverrides.get(date) : null; // #8592
    const marks = previewDayOverrideEnabled() && i === 1 ? previewRuleMarks(seedTraining) : {}; // #8819 DO-10
    days.push({ date, weekday, available: true, races: fx ? [{ ...fx.race, ownRiders: racers.length }] : [], riders,
      ...(overrides && Object.keys(overrides).length ? { dayOverrides: { ...overrides } } : {}),
      ...(Object.keys(marks).length ? { fatigueRuleAhead: marks } : {}) });
  }
  return { available: true, tickDate: days[0].date, days };
}

function previewProgramsState() {
  try { return new URLSearchParams(window.location.search).get("programsState"); } catch { return null; }
}

export function previewSingleRaceDay() {
  try {
    const param = new URLSearchParams(window.location.search).get("raceDays");
    if (param === "1") localStorage.setItem("cz_mock_race_days", "1");
    if (param === "5") localStorage.setItem("cz_mock_race_days", "5");
    return localStorage.getItem("cz_mock_race_days") === "1";
  } catch {
    return false;
  }
}

const assigned = {};

// #8548/#8549 (spor 9, 5/12): plantype pr. rytter, som GET /programs' rotations-del. Kontakterne
// training_rotation og training_week_priority er on i prod, saa preview viser dem ogsaa.
// ?weekBlocks=0 slukker begge (Program som foer ugeblokkene).
const planKinds = {};
let weekBlocksSeeded = false;

export function previewWeekBlocksEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("weekBlocks");
    if (param === "1" || param === "on") localStorage.setItem("cz_mock_week_blocks", "1");
    if (param === "0" || param === "off") localStorage.setItem("cz_mock_week_blocks", "0");
    return localStorage.getItem("cz_mock_week_blocks") !== "0";
  } catch {
    return false;
  }
}

// Een rytter (den der koerer loeb i preview-ugen) staar paa ugeblokke med det haarde pas laast
// paa foerste felt, saa laasen og "taget af loeb" kan ses uden at klikke noget. Fiktion, ingen motortal.
const PREVIEW_BLOCK_HARD = { mon: "vo2max", tue: "threshold", wed: "vo2max", thu: "recovery", fri: "threshold", sat: "tempo" };
export function previewWeekBlockDays() {
  return Object.fromEntries(WEEKDAYS.map((w) => {
    if (w === "sun") return [w, { session: "rest", intensity: INTENSITY.rest }];
    const hard = PREVIEW_BLOCK_HARD[w];
    const slots = [hard, "endurance", "technique", "recovery", "endurance"];
    return [w, { session: hard, intensity: INTENSITY[hard], slots, lockSlot: 0 }];
  }));
}

function seedWeekBlocks(seedTraining, riderIds) {
  if (weekBlocksSeeded || !riderIds.length) return;
  weekBlocksSeeded = true;
  seedTraining.riderWeekPlans[riderIds[0]] = previewWeekBlockDays();
  planKinds[riderIds[0]] = { planKind: "week", rotation: null };
}

// #9173: planen skal med i sidens foerste /api/training/me som i prod, ellers tror I dag, at rytteren er uden program.
export function seedPreviewWeekBlocks(seedTraining) {
  if (!previewTrainingCellsEnabled() || !previewWeekBlocksEnabled()) return;
  seedTraining.riderWeekPlans ??= {};
  seedWeekBlocks(seedTraining, Object.keys(seedTraining.condition ?? {}));
}

function rotationWrite(body, seedTraining) {
  const riderId = body?.riderId;
  if (typeof riderId !== "string" || !(riderId in (seedTraining.condition ?? {}))) return { status: 400, body: { error: "invalid_rider" } };
  const prev = planKinds[riderId] ?? { planKind: null, rotation: null };
  const rotation = Array.isArray(body.passes)
    ? { passes: body.passes, keepPlace: body.keepPlace === true, startIndex: Number.isInteger(body.startIndex) ? body.startIndex : 0 }
    : prev.rotation;
  const planKind = body.planKind === "week" || body.planKind === "rotation" ? body.planKind : prev.planKind;
  planKinds[riderId] = { planKind, rotation };
  if (!seedTraining.riderWeekPlans[riderId]?.mon?.session) seedTraining.riderWeekPlans[riderId] = previewSeed();
  return { status: 200, body: { ok: true, riderId, ...planKinds[riderId] } };
}

function copyOf(program) {
  return Object.fromEntries(WEEKDAYS.map((w) => [w, { session: program.days[w], intensity: INTENSITY[program.days[w]] }]));
}

// Statefuld: tildeling/celle-rettelse muterer seedTraining.riderWeekPlans, saa
// /api/training/me viser planen bagefter (samme kilde som i prod).
// #5932: felterne for alle (training_program_cells). ?cells=off giver fladen
// foer #5932 (et foer/efter-par); ?programs=off&cells=on er "alle spillere":
// gitteret uden katalog.
export function previewTrainingCellsEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("cells");
    if (param === "on") localStorage.setItem("cz_mock_cells", "1");
    if (param === "off") localStorage.setItem("cz_mock_cells", "0");
    return localStorage.getItem("cz_mock_cells") !== "0";
  } catch {
    return true;
  }
}

// Saaning paa preview: en enkel uge (rolig tur, hvile om soendagen). Serveren
// saar fra rytterens faktiske plan (trainingWeekPlanCells.js).
function previewSeed() {
  return Object.fromEntries(WEEKDAYS.map((w) => {
    const session = w === "sun" ? "rest" : w === "thu" ? "tempo" : "endurance";
    return [w, { session, intensity: INTENSITY[session] }];
  }));
}

// #5933: prognosen paa preview. ILLUSTRATIVE tal, ikke motorens: serveren
// regner med aftenopgoerelsens egne funktioner, og preview kan ikke importere
// backend-kode. Kun retningen er aegte (restitution saenker, haardt haever).
const PREVIEW_LOAD = { rest: -3, recovery: -2, easy: 0, normal: 1, hard: 3, race: 4 };
const TODAY_WEEKDAY = () => WEEKDAYS[(new Date().getDay() + 6) % 7];

function previewForecast(seedTraining) {
  const riders = {};
  const ids = Object.keys(seedTraining.condition ?? {});
  const choices = previewDayOverrideEnabled() ? previewChoicesToday(seedTraining) : {}; // #9173
  ids.forEach((id) => {
    const days = seedTraining.riderWeekPlans?.[id] ?? previewSeed();
    const entry = days[TODAY_WEEKDAY()] ?? { session: "endurance" };
    // #9157: en rytter i dagens loeb (racingToday) koerer loebet paa et af felterne, som i prod.
    // #9253 fund 4: KUN racingToday giver et loebsfelt, ellers siger overblikket "2 koerer loeb"
    // mens 3 ryttere har en etape (den gamle `index === 0` gav seedets foerste rytter et loeb).
    // #9253 fund 3: en skadet rytter starter ikke og hviler sine skadede felter (motoren). Prod-
    // prognosen sender kun restSlots ved Ugeblokke/rotation (trainingWeekPlanForecast.js), saa
    // dagsprognosen her sender dem heller ikke; hvilen taeller kun med i traetheden. At I dag viser
    // en skadet rytters plan, er en produktfejl med egen opfoelgning (se previewFixtureRules.test.ts).
    const injured = injuredSlotsToday(seedTraining.condition[id], new Date(), SLOTS);
    const raceSlots = seedTraining.racingToday?.[id] && !injured.includes(2) ? [2] : [];
    const outcome = choices[id] ? previewOutcomeToday(seedTraining, id, choices[id]) : null;
    let fatigue = Number(seedTraining.condition[id]?.fatigue ?? 40);
    for (let slot = 0; slot < SLOTS; slot += 1) {
      const session = raceSlots.includes(slot) ? "race" : injured.includes(slot) ? "rest" : outcome?.limitSlots ? "rest" : (choices[id]?.session ?? entry.slots?.[slot] ?? entry.session);
      const own = session === "race" ? "race" : INTENSITY[session];
      fatigue += PREVIEW_LOAD[["easy", "normal", "hard"].includes(own) ? choices[id]?.effort ?? own : own] ?? 0;
    }
    fatigue = Math.max(0, Math.min(100, Math.round(fatigue)));
    riders[id] = { fatigue, band: fatigue >= 70 ? "risk" : fatigue > 60 ? "warn" : "ok", raceSlots, ...(outcome ? { dateOverride: outcome } : {}) };
  });
  return { available: true, settled: false, riders };
}

export function trainingProgramsMockRoute(method, pathname, body, seedTraining) {
  if (!/^\/api\/training\/programs(\/|$)/.test(pathname)) return null;
  if (/\/programs\/day-overrides\/?$/.test(pathname)) return dayOverridesMockRoute(method, body, seedTraining); // #8592
  // #8580: dagsvaelgerens uge. On som i prod; ?trainingWeek=0 slukker den paa preview.
  if (method === "GET" && pathname.endsWith("/forecast/week")) {
    return { status: 200, body: previewTrainingWeekEnabled() ? previewWeek(seedTraining) : { available: false, reason: "disabled", days: [] } };
  }
  // #8561: ?programsState=error giver Program-fanen R5's fejl-tilstand paa preview (kun katalog-GET'et).
  if (method === "GET" && /\/programs\/?$/.test(pathname) && previewProgramsState() === "error") {
    return { status: 500, body: { error: "preview_error" } };
  }
  const catalogOn = previewTrainingProgramsEnabled();
  const cellsOn = previewTrainingCellsEnabled();
  if (!catalogOn && !cellsOn) {
    return method === "GET" ? { status: 200, body: { enabled: false, cellsEnabled: false } } : { status: 404, body: { error: "not_found" } };
  }
  seedTraining.riderWeekPlans ??= {};
  const riderIds = Object.keys(seedTraining.condition ?? {});
  if (method === "GET" && pathname.endsWith("/forecast")) {
    return { status: 200, body: cellsOn ? previewForecast(seedTraining) : { available: false, riders: {} } };
  }
  const blocksOn = cellsOn && previewWeekBlocksEnabled();
  if (blocksOn) seedWeekBlocks(seedTraining, riderIds);
  if (method === "PUT" && pathname.endsWith("/rotation")) {
    return blocksOn ? rotationWrite(body, seedTraining) : { status: 409, body: { error: "feature_disabled" } };
  }
  if (method === "GET" && /\/programs\/?$/.test(pathname)) {
    const seeds = cellsOn
      ? Object.fromEntries(riderIds.filter((id) => !seedTraining.riderWeekPlans[id]?.mon?.session).map((id) => [id, previewSeed()]))
      : {};
    return {
      status: 200,
      body: {
        enabled: catalogOn, cellsEnabled: cellsOn, slots: SLOTS, catalog: catalogOn ? PREVIEW_TRAINING_PROGRAMS : [], assigned: { ...assigned }, seeds,
        ...(blocksOn ? {
          rotationEnabled: true,
          rotations: Object.fromEntries(Object.entries(planKinds).filter(([, v]) => v.planKind || v.rotation)),
          weekPriorityEnabled: true,
          weekPriorityPlans: Object.keys(planKinds).filter((id) => planKinds[id].planKind === "week"),
        } : {}),
      },
    };
  }
  if (!catalogOn && method === "POST") return { status: 404, body: { error: "not_found" } };
  if (method === "PUT" && pathname.endsWith("/cell") && cellsOn && !seedTraining.riderWeekPlans[body?.riderId]?.mon?.session) {
    seedTraining.riderWeekPlans[body.riderId] = previewSeed();
  }
  if (method === "POST" && pathname.endsWith("/apply")) {
    const program = PREVIEW_TRAINING_PROGRAMS.find((p) => p.key === body?.programKey);
    if (!program) return { status: 400, body: { error: "invalid_program" } };
    const targets = body?.target === "squad" ? riderIds : riderIds.filter((id) => id === body?.target);
    for (const id of targets) {
      seedTraining.riderWeekPlans[id] = copyOf(program);
      assigned[id] = program.key;
    }
    return { status: 200, body: { ok: true, applied: targets.length, programKey: program.key } };
  }
  if (method === "PUT" && pathname.endsWith("/cell")) {
    const days = seedTraining.riderWeekPlans[body?.riderId];
    if (!days?.[body?.weekday]?.session) return { status: 409, body: { error: "no_program" } };
    if (body.weekBlock !== undefined) {
      if (!blocksOn) return { status: 409, body: { error: "feature_disabled" } };
      const block = body.weekBlock;
      if (!Array.isArray(block?.slots) || block.slots.length !== SLOTS) return { status: 400, body: { error: "invalid_week_block" } };
      const day = { ...days[body.weekday], slots: [...block.slots], lockSlot: block.lockSlot };
      if (day.lockSlot == null) delete day.lockSlot;
      seedTraining.riderWeekPlans[body.riderId] = { ...days, [body.weekday]: day };
      if (body.planKind === "week") planKinds[body.riderId] = { ...(planKinds[body.riderId] ?? { rotation: null }), planKind: "week" };
      return { status: 200, body: { ok: true, riderId: body.riderId, days: seedTraining.riderWeekPlans[body.riderId] } };
    }
    const entry = { ...days[body.weekday] };
    if (body.slotIndex == null) {
      entry.session = body.session;
      entry.intensity = INTENSITY[body.session];
    } else {
      const slots = Array.from({ length: SLOTS }, (_, i) => entry.slots?.[i] ?? null);
      slots[body.slotIndex] = body.session;
      entry.slots = slots;
    }
    if (entry.slots) {
      entry.slots = entry.slots.map((s) => (s === entry.session ? null : s));
      if (entry.slots.every((s) => s == null)) delete entry.slots;
    }
    seedTraining.riderWeekPlans[body.riderId] = { ...days, [body.weekday]: entry };
    return { status: 200, body: { ok: true, riderId: body.riderId, days: seedTraining.riderWeekPlans[body.riderId] } };
  }
  return null;
}
