// backend/lib/youthMiniEditions7471.js
// #7471 (ejer 26/11): ungdomskalenderen bliver MINI-UDGAVER af seniorloebene.
//
// Ejerens 9 beslutninger (issue #7471, kommentar 26/11), som modulet her bygger:
//   1. U23 ca. 40 og junior ca. 28 loebsdage pr. saeson.
//   2. Mini-GT'er: U23 3 a 7 etaper, junior 3 a 4 etaper.
//   3. Alle 5 monumenter faar en mini-udgave paa begge niveauer.
//   4. Mini-udgaven koerer paa SAMME dage som seniorudgaven.
//   5. Samme loebstype og signatur som seniorloebet; kortere distance.
//   6. Praecis seniorloebets navn med "U23"/"Junior" ved navnet.
//   7. Resten fyldes med de mest kendte seniorloeb efter en regel: hver ryttertype
//      (sprinter, bakke, brosten, enkeltstart, klatrer, allround) faar mindst 2 maal.
//   8. Alle ungdomsdivisioner paa samme niveau koerer de samme loeb.
//   9. Ejeren godkender listen og kalenderen foer noget koeres.
//
// Modulet er RENT (ingen I/O). Kataloget (race_pool-raekkerne) laegges af migrationen
// database/2026-11-26-7471-youth-mini-editions.sql, som er bygget af SAMME regler
// (miniEditionStages, miniEditionName, miniEditionExternalId, miniEditionId); testen
// holder SQL og JS i takt. Kalenderen bygges af packMiniEditionCalendar ud fra
// seniorens 1. division i samme saeson (GT'er og monumenter findes kun dér).
//
// Seniorkalenderen roeres ikke: alt her gaelder kun raekker hvis external_id har
// mini-praefikset, og kun ungdomstrupperne laeser dem.

import { createHash } from "node:crypto";
// #8830 (ejer 26/11 aften): ungdommens overlap-baand har EEN kilde (S6: intet overlap).
import { SQUAD_MULTI_RACE_DAY_SHARE_BAND, youthRaceProgramForSeason } from "./calendarTierCaps.js";

export const MINI_SQUADS = Object.freeze(["u23", "junior"]);

/** Hvilken seniordivision mini-udgaverne spejler: GT'er og monumenter koerer kun i D1. */
export const MINI_SOURCE_TIER = 1;

/** Senior-klasserne der kan faa en mini-udgave (D1's klasser, #2276-kaskaden). */
export const MINI_SOURCE_CLASSES = Object.freeze([
  "TourFrance", "GiroVuelta", "Monuments", "OtherWorldTourA", "OtherWorldTourB", "OtherWorldTourC",
]);

const GT_CLASSES = new Set(["TourFrance", "GiroVuelta"]);
const PRESTIGE = Object.freeze({
  TourFrance: 0, GiroVuelta: 0, Monuments: 1, OtherWorldTourA: 2, OtherWorldTourB: 3, OtherWorldTourC: 4,
});

/**
 * Ejerens tal pr. niveau (beslutning 1, 2, 5 og 7). Distance-faktoren er ejerens
 * procentsats; filler-etapeloeb forkortes med samme tanke som GT'erne (se PR-spoergsmaal).
 */
export const MINI_EDITION_RULES = Object.freeze({
  u23: Object.freeze({
    label: "U23", externalPrefix: "u23-mini-", gtStages: 7, monuments: 5, targetRaceDays: 40,
    distanceScale: 0.75, stageRaceDivisor: 2, minStageRaceStages: 3, overlapShare: SQUAD_MULTI_RACE_DAY_SHARE_BAND.u23,
  }),
  junior: Object.freeze({
    label: "Junior", externalPrefix: "jun-mini-", gtStages: 4, monuments: 5, targetRaceDays: 28,
    distanceScale: 0.6, stageRaceDivisor: 3, minStageRaceStages: 3, overlapShare: SQUAD_MULTI_RACE_DAY_SHARE_BAND.junior,
  }),
});

/** Ryttertyperne i beslutning 7, og hvor mange maal hver skal have. */
export const RIDER_TYPES = Object.freeze(["sprinter", "bakke", "brosten", "enkeltstart", "klatrer", "allround"]);
export const MIN_GOALS_PER_RIDER_TYPE = 2;

function rulesFor(squad) {
  const rules = MINI_EDITION_RULES[squad];
  if (!rules) throw new Error(`youthMiniEditions7471: unknown youth squad "${squad}"`);
  return rules;
}

/** Beslutning 6: praecis seniorloebets navn, med niveauet ved navnet. */
export function miniEditionName(seniorName, squad) {
  return `${String(seniorName).trim()} ${rulesFor(squad).label}`;
}

export function miniEditionExternalId(seniorExternalId, squad) {
  return `${rulesFor(squad).externalPrefix}${seniorExternalId}`;
}

/** { squad, seniorExternalId } for en mini-raekke, ellers null. */
export function parseMiniEditionExternalId(externalId) {
  const id = String(externalId ?? "");
  for (const squad of MINI_SQUADS) {
    const prefix = MINI_EDITION_RULES[squad].externalPrefix;
    if (id.startsWith(prefix) && id.length > prefix.length) return { squad, seniorExternalId: id.slice(prefix.length) };
  }
  return null;
}

export function isMiniEditionRow(row) {
  return parseMiniEditionExternalId(row?.external_id) != null;
}

/**
 * Stabilt race_pool.id: md5 af "7471:<trup>:<senior-id>" formateret som uuid. Samme udtryk
 * som migrationens md5(...)::uuid, saa genkoersel rammer ON CONFLICT og aldrig dublerer.
 */
export function miniEditionId(seniorId, squad) {
  rulesFor(squad);
  const hex = createHash("md5").update(`7471:${squad}:${seniorId}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isGrandTourRow(row) {
  return GT_CLASSES.has(row?.race_class) || row?.terrain_archetype === "grand_tour";
}

/** Beslutning 2 + filler-reglen: hvor mange etaper mini-udgaven har. */
export function miniEditionStages(seniorRow, squad) {
  const rules = rulesFor(squad);
  if (seniorRow?.race_type !== "stage_race") return 1;
  if (isGrandTourRow(seniorRow)) return rules.gtStages;
  const n = Math.max(2, Number(seniorRow?.stages) || 2);
  return Math.min(n, Math.max(rules.minStageRaceStages, Math.ceil(n / rules.stageRaceDivisor)));
}

/**
 * Beslutning 5: distancen. 1 for alt der ikke er en mini-udgave (seniorloeb og de gamle
 * ungdomsloeb), saa ruten for dem er uaendret.
 */
export function miniEditionDistanceScale(race) {
  const parsed = parseMiniEditionExternalId(race?.external_id);
  return parsed ? MINI_EDITION_RULES[parsed.squad].distanceScale : 1;
}

/** Et distance-baand [lo, hi] skaleret til mini-udgaven (heltal, aldrig under 1 km). */
export function scaleDistanceBand([lo, hi], race) {
  const f = miniEditionDistanceScale(race);
  if (f === 1) return [lo, hi];
  const a = Math.max(1, Math.round(lo * f));
  return [a, Math.max(a, Math.round(hi * f))];
}

const roundKm = (km) => Math.round(km * 10) / 10;

/**
 * Et monuments haandskrevne rute (authored_route) i mini-format: distancen og alle
 * positioner (toppe, spurter, sektor-starter) skaleres; stigningernes og sektorernes
 * egen laengde bevares, saa signaturen (samme mur, samme brostensafsnit) er den samme.
 * En stigning der ikke laengere kan starte efter km 0, klippes til sin top.
 */
export function scaleAuthoredRoute(route, factor) {
  if (route == null || factor === 1) return route;
  // race_stage_profiles.distance_km er et heltal: junior-apply 27/11 fejlede paa "119.4".
  const distance = Math.max(1, Math.round(route.distance_km * factor));
  const pos = (km) => Math.min(distance, roundKm(km * factor));
  const climbs = route.climbs.map((c) => {
    const crest = c.summit_finish ? distance : pos(c.crest_km);
    return { ...c, crest_km: crest, length_km: Math.min(c.length_km, crest) };
  });
  const sprints = route.sprints.map((s) => ({ ...s, km: s.kind === "finish" ? distance : pos(s.km) }));
  const sectors = route.sectors.map((s) => {
    const start = pos(s.start_km);
    return { ...s, start_km: start, length_km: Math.min(s.length_km, roundKm(distance - start)) };
  }).filter((s) => s.length_km > 0);
  return {
    ...route,
    distance_km: distance,
    elevation_gain_m: Math.round(route.elevation_gain_m * factor),
    climbs, sprints, sectors,
  };
}

/**
 * Kataloget som pakkeren skal se det: mini-monumenternes rute skaleres i hukommelsen
 * (raekken i race_pool er seniorens rute, saa SQL'en ikke skal regne paa JSON).
 */
export function withMiniEditionRoutes(rows) {
  return (rows || []).map((row) => {
    if (!isMiniEditionRow(row) || row.authored_route == null) return row;
    return { ...row, authored_route: scaleAuthoredRoute(row.authored_route, miniEditionDistanceScale(row)) };
  });
}

/** Mini-raekken for et seniorloeb, med praecis migrationens felter. */
export function buildMiniEditionRow(seniorRow, squad) {
  return {
    id: miniEditionId(seniorRow.id, squad),
    external_id: miniEditionExternalId(seniorRow.external_id, squad),
    name: miniEditionName(seniorRow.name, squad),
    race_class: seniorRow.race_class,
    race_type: seniorRow.race_type,
    stages: miniEditionStages(seniorRow, squad),
    date_text: seniorRow.date_text ?? null,
    country: seniorRow.country ?? null,
    terrain_archetype: seniorRow.terrain_archetype ?? null,
    race_identity_type: seniorRow.race_identity_type ?? null,
    signature: seniorRow.signature ?? null,
    authored_route: seniorRow.authored_route ?? null,
    squad,
  };
}

// ── Ryttertyper (beslutning 7) ─────────────────────────────────────────────────

const IDENTITY_TO_TYPE = Object.freeze({
  sprinters: "sprinter", climbers_gt_prelude: "klatrer", mountains_first: "klatrer", hilly: "bakke",
  cobbles_benelux: "brosten", gravel: "brosten", time_trial: "enkeltstart", allround: "allround",
});

function archetypeType(archetype) {
  const a = String(archetype ?? "");
  if (/itt/.test(a)) return "enkeltstart";
  if (/cobbl|gravel/.test(a)) return "brosten";
  if (/sprint/.test(a)) return "sprinter";
  if (/puncheur|hilly/.test(a)) return "bakke";
  if (/mountain|summit|climb/.test(a)) return "klatrer";
  if (/balanced/.test(a)) return "allround";
  return null;
}

/**
 * Hvilke ryttertyper et loeb er et maal for. Et etapeloeb har et samlet klassement og er
 * derfor ogsaa et allround-maal; en Grand Tour er klatrernes og allroundernes loeb, og med
 * sine to enkeltstarter (ogsaa mini-GT'en, #8830) et maal for enkeltstartsrytterne.
 * Loebets type kommer foerst fra identiteten (#6857), ellers fra terraenet.
 */
export function riderTypeGoalsFor(row) {
  const goals = new Set();
  if (isGrandTourRow(row)) { goals.add("klatrer"); goals.add("allround"); goals.add("enkeltstart"); return goals; }
  const own = IDENTITY_TO_TYPE[row?.race_identity_type] ?? archetypeType(row?.terrain_archetype);
  if (own) goals.add(own);
  if (row?.race_type === "stage_race") goals.add("allround");
  return goals;
}

export function riderTypeCoverage(rows) {
  const counts = Object.fromEntries(RIDER_TYPES.map((t) => [t, 0]));
  for (const row of rows) for (const t of riderTypeGoalsFor(row)) counts[t] += 1;
  return counts;
}

// ── Kalenderen (beslutning 4 og 8) ─────────────────────────────────────────────

/**
 * Hvilke af seniorudgavens etaper mini-udgaven koerer med: jaevnt fordelt, altid foerste
 * og sidste, saa mini-udgaven starter og slutter med seniorudgaven.
 * @returns {number[]} index i seniorens etaper (sorteret efter game_day)
 */
export function miniStageIndexes(seniorStageCount, miniStages) {
  const n = Math.max(1, Math.floor(seniorStageCount));
  const m = Math.min(n, Math.max(1, Math.floor(miniStages)));
  if (m === 1) return [n - 1];
  return Array.from({ length: m }, (_, i) => Math.round((i * (n - 1)) / (m - 1)));
}

const CPH_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Copenhagen", year: "numeric", month: "2-digit", day: "2-digit" });
const CPH_TIME = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Copenhagen", hour: "2-digit", minute: "2-digit", hour12: false });
const cphDate = (iso) => CPH_DATE.format(new Date(iso));
const cphTime = (iso) => CPH_TIME.format(new Date(iso)).replace(/^24:/, "00:");
const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const toHHMM = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
/** Kalenderens dag 0 som dansk dato: samme regel som buildScheduleRows (real_day 0 = from + 1). */
export function calendarDayZero(from) {
  const [y, m, d] = CPH_DATE.format(new Date(from)).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}
const dayIndex = (fromDate, localDate) => Math.round((Date.parse(`${localDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / 86_400_000);

/** Ungdommens etape ligger lidt efter seniorens, saa de aldrig starter paa samme minut (#6667). */
export const MINI_SLOT_OFFSET_MINUTES = Object.freeze({ u23: 10, junior: 20 });
const SLOT_STEP = 5;
export const MINI_LATEST_SLOT = "22:00";

/**
 * Seniorens 1. division som mini-pakkeren laeser den: et loeb pr. seniorudgave med dens
 * etaper (game_day + scheduled_at). Samme form fra DB (races + race_stage_schedule) og fra
 * seniorens toerkoersels-plan.
 * @typedef {{ pool_race_id: string, external_id: string, name?: string, race_class?: string,
 *   race_type?: string, stages: Array<{ stage_number: number, game_day: number, scheduled_at: string }> }} SeniorAnchor
 */

function seniorTimesByDate(anchors) {
  const byDate = new Map();
  for (const a of anchors) for (const s of a.stages) {
    const d = cphDate(s.scheduled_at);
    if (!byDate.has(d)) byDate.set(d, new Set());
    byDate.get(d).add(toMin(cphTime(s.scheduled_at)));
  }
  return byDate;
}

function candidateFor(anchor, miniRow, squad) {
  const ordered = [...anchor.stages].sort((a, b) => a.game_day - b.game_day || a.stage_number - b.stage_number);
  const stages = Math.min(ordered.length, Number(miniRow.stages) || 1);
  const picks = miniStageIndexes(ordered.length, stages).map((i) => ordered[i]);
  return { anchor, row: miniRow, squad, stages: picks.length, picks, gameDays: picks.map((p) => p.game_day) };
}

function overlapShare(gameDayCounts) {
  const days = [...gameDayCounts.values()];
  if (!days.length) return 0;
  return days.filter((n) => n > 1).length / days.length;
}

/**
 * Udvalget (beslutning 2, 3 og 7): alle seniorens GT'er og monumenter i D1, derefter de mest
 * kendte loeb (prestige, saa seniorens kronologi) indtil loebsdags-maalet er naaet, med
 * ryttertype-daekningen foerst. Et filler-loeb springes over, hvis det ville loefte andelen
 * af loebsdage med to ungdomsloeb samtidig over ejerens loft for niveauet.
 * @param {{ squad: string, anchors?: any[], miniCatalog?: any[] }} args
 */
export function selectMiniEditions({ squad, anchors = [], miniCatalog = [] }) {
  const rules = rulesFor(squad);
  const miniBySenior = new Map();
  for (const row of miniCatalog) {
    const parsed = parseMiniEditionExternalId(row.external_id);
    if (parsed && parsed.squad === squad) miniBySenior.set(parsed.seniorExternalId, row);
  }
  const missingMini = [];
  const candidates = [];
  for (const a of anchors) {
    if (!a?.stages?.length) continue;
    const row = miniBySenior.get(a.external_id);
    // Kun D1-klasserne har en mini-udgave; et lavere klasset loeb i D1 (fx ProSeries) springes over.
    if (!row) { if (MINI_SOURCE_CLASSES.includes(a.race_class)) missingMini.push(a.name ?? a.external_id); continue; }
    candidates.push(candidateFor(a, row, squad));
  }
  const firstDay = (c) => Math.min(...c.gameDays);
  const byPrestige = (x, y) => (PRESTIGE[x.row.race_class] ?? 9) - (PRESTIGE[y.row.race_class] ?? 9) || firstDay(x) - firstDay(y)
    || String(x.row.external_id).localeCompare(String(y.row.external_id));

  const core = candidates.filter((c) => isGrandTourRow(c.row) || c.row.race_class === "Monuments").sort(byPrestige);
  const rest = candidates.filter((c) => !core.includes(c)).sort(byPrestige);
  const picked = [...core];
  const counts = new Map();
  const add = (c) => { for (const g of c.gameDays) counts.set(g, (counts.get(g) ?? 0) + 1); };
  core.forEach(add);
  const raceDays = () => counts.size;
  const wouldOverlap = (c) => {
    const next = new Map(counts);
    for (const g of c.gameDays) next.set(g, (next.get(g) ?? 0) + 1);
    return overlapShare(next);
  };
  const fits = (c) => wouldOverlap(c) <= rules.overlapShare.max
    && raceDays() + c.gameDays.filter((g) => !counts.has(g)).length <= rules.targetRaceDays;
  const take = (c) => { picked.push(c); add(c); rest.splice(rest.indexOf(c), 1); };

  // 1) Ryttertype-reglen: den mest kendte kandidat for hver type der mangler maal.
  for (const type of RIDER_TYPES) {
    let have = riderTypeCoverage(picked.map((p) => p.row))[type];
    while (have < MIN_GOALS_PER_RIDER_TYPE) {
      const next = rest.find((c) => riderTypeGoalsFor(c.row).has(type) && fits(c));
      if (!next) break;
      take(next);
      have += 1;
    }
  }
  // 2) De mest kendte loeb indtil loebsdags-maalet.
  for (const c of [...rest]) {
    if (raceDays() >= rules.targetRaceDays) break;
    if (fits(c)) take(c);
  }
  const coverage = riderTypeCoverage(picked.map((p) => p.row));
  return {
    squad, picked, missingMini,
    raceDays: raceDays(), stageCount: picked.reduce((n, c) => n + c.stages, 0),
    overlapShare: overlapShare(counts), coverage,
    gtCount: picked.filter((c) => isGrandTourRow(c.row)).length,
    monumentCount: picked.filter((c) => c.row.race_class === "Monuments").length,
  };
}

// ── Maal pr. ryttertype, talt paa etaperne (#9164, ejer 22/12) ─────────────────────

/**
 * Hvilken ryttertype én etape er et maal for, eller null. Dommen bruger etapens terraen og
 * afslutning, altsaa det rytterne faktisk koerer. En flad etape med spurt op ad bakke er ikke
 * entydig og taeller for ingen.
 * @param {{ profile_type?: string|null, finale_type?: string|null }} stage
 */
export function riderTypeGoalOfStage(stage) {
  const terrain = String(stage?.profile_type ?? ""), finale = String(stage?.finale_type ?? "");
  if (terrain.startsWith("itt")) return "enkeltstart";
  if (terrain === "ttt") return null;
  if (terrain === "cobbles" || terrain === "gravel") return "brosten";
  if (finale === "flat_sprint") return "sprinter";
  if (terrain.endsWith("mountain")) return "klatrer";
  if (finale === "punch" || finale === "wall_finish" || (terrain === "hilly" && finale === "uphill_sprint")) return "bakke";
  return null;
}

/**
 * Ejerens regel fra S7: antal FORSKELLIGE loeb hver ryttertype har et maal i. Et loeb taeller
 * hoejst én gang pr. type, uanset hvor mange passende etaper det har. Et etapeloeb er ogsaa et
 * maal for allrounderne (det samlede klassement).
 * @param {{ raceRows?: any[], profilesByPoolRaceId?: Map<any, any[]> }} args
 */
export function youthRiderTypeGoals({ raceRows = [], profilesByPoolRaceId = new Map() } = {}) {
  /** @type {Record<string, number>} */
  const counts = Object.fromEntries(RIDER_TYPES.map((t) => [t, 0]));
  for (const row of raceRows) {
    /** @type {Set<string|null>} */
    const goals = new Set((profilesByPoolRaceId.get(row.pool_race_id) ?? []).map(riderTypeGoalOfStage));
    if (row.race_type === "stage_race") goals.add("allround");
    for (const t of goals) if (t) counts[t] += 1;
  }
  return counts;
}

/** Brud paa reglen om mindst to maal pr. ryttertype. @param {string} squad @param {Record<string, number>} goals */
export function youthRiderTypeGoalViolations(squad, goals) {
  return RIDER_TYPES.filter((t) => (goals[t] ?? 0) < MIN_GOALS_PER_RIDER_TYPE)
    .map((t) => `${squad}: rider type ${t} has a goal in ${goals[t] ?? 0} race(s), below ${MIN_GOALS_PER_RIDER_TYPE} (#7471, #9164)`);
}

// ── Det faste program fra S7 (#9164, ejer 16/12) ───────────────────────────────

const DAY_MS = 86_400_000;
const dateNumber = (/** @type {string} */ localDate) => Date.parse(`${localDate}T00:00:00Z`) / DAY_MS;

/**
 * Hvor mange etaper hver dato faar, naar `stages` fordeles paa `dates` datoer i traek: de
 * foerste datoer tager resten, saa et loeb slutter med faerrest etaper (7 paa 4 = 2/2/2/1).
 * @param {number} stages @param {number} dates
 */
export function stagesPerDate(stages, dates) {
  return Array.from({ length: dates }, (_, i) => Math.floor(stages / dates) + (i < stages % dates ? 1 : 0));
}

/**
 * De vinduer af datoer i traek et loeb kan koere paa inden for seniorudgavens egne datoer. En
 * dato taeller kun med, hvis senioren har mindst lige saa mange etaper dér: hver ungdomsetape
 * arver én senioretapes game_day.
 * @param {any} anchor @param {number} stages @param {number} dates
 */
function programWindows(anchor, stages, dates) {
  /** @type {Map<number, any[]>} */
  const byDate = new Map();
  for (const s of [...anchor.stages].sort((a, b) => a.game_day - b.game_day || a.stage_number - b.stage_number)) {
    const day = dateNumber(cphDate(s.scheduled_at));
    byDate.set(day, [...(byDate.get(day) ?? []), s]);
  }
  const seniorDays = [...byDate.keys()].sort((a, b) => a - b);
  const counts = stagesPerDate(stages, dates);
  const middle = (seniorDays[0] + seniorDays[seniorDays.length - 1]) / 2;
  const windows = [];
  for (const first of seniorDays) {
    if (!counts.every((n, i) => (byDate.get(first + i)?.length ?? 0) >= n)) continue;
    const last = first + dates - 1;
    const picks = counts.flatMap((n, i) => {
      const onDate = byDate.get(first + i) ?? [];
      return miniStageIndexes(onDate.length, n).map((k) => onDate[k]);
    });
    windows.push({ first, last, picks, offCentre: Math.abs((first + last) / 2 - middle) });
  }
  return windows;
}

/**
 * #9164: udvalget naar saesonen har et fast program. Endagsloeb ligger paa seniorens dato.
 * Etapeloeb ligger midt i seniorens Grand Tour, flyttet saa lidt som muligt for at undgaa
 * (1) overlap med et andet ungdomsloeb og (2) et loeb dagen foer eller efter: helst en
 * loebsfri dato efter et etapeloeb (#6667). Det er de datoer ejeren saa dag for dag 16/12.
 *
 * Mangler et loeb, staar det i `missing` og erstattes ALDRIG af et andet.
 * @param {{ squad: string, program: readonly any[], anchors?: any[], miniCatalog?: any[] }} args
 */
export function selectYouthProgram({ squad, program, anchors = [], miniCatalog = [] }) {
  const anchorByExternalId = new Map(anchors.filter((a) => a?.stages?.length).map((a) => [a.external_id, a]));
  const miniByExternalId = new Map(miniCatalog.map((r) => [r.external_id, r]));
  /** @type {string[]} */
  const missing = [];
  const options = [];
  for (const race of program) {
    const anchor = anchorByExternalId.get(race.externalId);
    const row = miniByExternalId.get(miniEditionExternalId(race.externalId, squad));
    if (!anchor) { missing.push(`${race.name} is not in the senior Division 1 calendar`); continue; }
    if (!row) { missing.push(`${race.name} has no mini row in the catalog`); continue; }
    if (Number(row.stages) !== race.stages) { missing.push(`${race.name} has ${row.stages} stages in the catalog, the program has ${race.stages}`); continue; }
    const windows = programWindows(anchor, race.stages, race.dates);
    if (!windows.length) { missing.push(`${race.name} has no ${race.dates} consecutive senior dates with room for ${race.stages} stages`); continue; }
    options.push({ race, anchor, row, windows });
  }
  // Faerrest muligheder foerst: endagsloebene ligger fast, etapeloebene viger for dem.
  options.sort((a, b) => a.windows.length - b.windows.length || a.windows[0].first - b.windows[0].first);
  /** @type {any[]} */
  const placed = [];
  const picked = options.map(({ anchor, row, windows }) => {
    const cost = (/** @type {any} */ w) => {
      const overlaps = placed.filter((p) => w.first <= p.last && p.first <= w.last).length;
      const noRest = placed.filter((p) => (w.stageRace && p.first === w.last + 1) || (p.stageRace && w.first === p.last + 1)).length;
      return [overlaps, noRest, w.offCentre, -w.first];
    };
    const ranked = windows.map((w) => ({ ...w, stageRace: w.picks.length > 1 })).map((w) => ({ w, c: cost(w) }))
      .sort((x, y) => x.c.map((v, i) => v - y.c[i]).find((d) => d !== 0) ?? 0);
    const best = ranked[0].w;
    placed.push(best);
    return { anchor, row, squad, stages: best.picks.length, picks: best.picks, gameDays: best.picks.map((/** @type {any} */ p) => p.game_day) };
  });
  return {
    squad, picked, missing,
    stageCount: picked.reduce((n, c) => n + c.stages, 0),
    coverage: riderTypeCoverage(picked.map((c) => c.row)),
  };
}

/**
 * #9164: den uafhaengige maaling af en trups FAERDIGE kalender (de raekker der skrives), saa
 * pakkeren ikke godkender sig selv. En rytter er bundet fra loebets foerste til sidste etape, saa
 * to loeb overlapper, naar perioderne deler mindst én dansk dato (eller ét game_day-nummer, som
 * databasen binder paa), ogsaa naar der ingen etape er den dag.
 * @param {{ raceRows?: any[], stageRows?: any[] }} args
 */
export function measureYouthCalendar({ raceRows = [], stageRows = [] } = {}) {
  /** @type {Map<any, any[]>} */
  const stagesByRace = new Map();
  for (const s of stageRows) stagesByRace.set(s.pool_race_id, [...(stagesByRace.get(s.pool_race_id) ?? []), s]);
  const races = raceRows.flatMap((r) => {
    const stages = [...(stagesByRace.get(r.pool_race_id) ?? [])].sort((a, b) => a.stage_number - b.stage_number);
    if (!stages.length) return [];
    const days = stages.map((s) => dateNumber(cphDate(s.scheduled_at)));
    const gameDays = stages.map((s) => Number(s.game_day));
    const first = Math.min(...days), last = Math.max(...days);
    return [{
      id: r.pool_race_id, name: r.name ?? String(r.pool_race_id), stages: stages.length, first, last,
      firstGameDay: Math.min(...gameDays), lastGameDay: Math.max(...gameDays),
      dates: new Set(days).size, missingDates: last - first + 1 - new Set(days).size,
      inOrder: stages.every((s, i) => i === 0 || Date.parse(s.scheduled_at) > Date.parse(stages[i - 1].scheduled_at)),
    }];
  }).sort((a, b) => a.first - b.first || a.last - b.last);
  const asDate = (/** @type {number} */ day) => new Date(day * DAY_MS).toISOString().slice(0, 10);
  const period = (/** @type {any} */ r) => `${r.name} (${asDate(r.first)}${r.last > r.first ? ` - ${asDate(r.last)}` : ""})`;
  const overlaps = [], noRest = [];
  for (const [i, a] of races.entries()) for (const b of races.slice(i + 1)) {
    const sameDate = a.first <= b.last && b.first <= a.last;
    if (sameDate || (a.firstGameDay <= b.lastGameDay && b.firstGameDay <= a.lastGameDay)) overlaps.push(`${period(a)} x ${period(b)}`);
    else if (a.stages > 1 && b.first === a.last + 1) noRest.push(`${period(b)} starts the day after ${period(a)}`);
  }
  /** @type {Map<number, number>} */
  const racesOnDate = new Map();
  for (const r of races) for (let d = r.first; d <= r.last; d += 1) racesOnDate.set(d, (racesOnDate.get(d) ?? 0) + 1);
  return {
    raceCount: races.length, stageCount: races.reduce((n, r) => n + r.stages, 0),
    racingDates: new Set(stageRows.map((s) => cphDate(s.scheduled_at))).size,
    // Datoer hvor to eller flere loeb binder truppens ryttere, og det hoejeste antal paa én dato.
    overlapDays: [...racesOnDate.values()].filter((n) => n > 1).length,
    maxOverlap: Math.max(0, ...racesOnDate.values()),
    overlaps, noRest,
    gaps: races.filter((r) => r.missingDates > 0).map((r) => `${period(r)} has ${r.missingDates} date(s) without a stage`),
    outOfOrder: races.filter((r) => !r.inOrder).map(period),
  };
}

/**
 * #9164: de haarde stop for en trup med fast program, doemt paa de faerdige raekker. Uden fast
 * program (S6 og foer) er listen tom, saa de saesoner er uaendrede.
 * @param {{ squad: string, seasonNumber?: number|null, raceRows?: any[], stageRows?: any[], externalIdOf?: (id: any) => any }} args
 */
export function detectYouthProgramViolations({ squad, seasonNumber = null, raceRows = [], stageRows = [], externalIdOf = () => null }) {
  const program = youthRaceProgramForSeason(squad, seasonNumber);
  if (!program) return [];
  const m = measureYouthCalendar({ raceRows, stageRows });
  const violations = [
    ...m.overlaps.map((v) => `${squad}: two youth races share dates: ${v} (#9164)`),
    ...m.gaps.map((v) => `${squad}: stages must be on consecutive dates: ${v} (#9164)`),
    ...m.outOfOrder.map((v) => `${squad}: stages are not in order: ${v} (#9164)`),
  ];
  const stagesByExternalId = new Map(raceRows.map((r) => [
    externalIdOf(r.pool_race_id), stageRows.filter((s) => s.pool_race_id === r.pool_race_id).length,
  ]));
  for (const race of program) {
    const id = miniEditionExternalId(race.externalId, squad);
    const stages = stagesByExternalId.get(id) ?? 0;
    if (stages !== race.stages) violations.push(`${squad}: ${race.name} has ${stages} of ${race.stages} stages in the calendar (#9164)`);
    stagesByExternalId.delete(id);
  }
  if (stagesByExternalId.size) violations.push(`${squad}: ${stagesByExternalId.size} race(s) outside the owner's program (#9164)`);
  return violations;
}

/**
 * Den faerdige trup-kalender i packSquadCalendar's form (saa materializerens skrive-sti,
 * rapport og gates er de samme), plus `slotsForDate` med ungdommens egne klokkeslaet.
 *
 * Hver ungdomsetape faar seniorudgavens game_day og dato (beslutning 4). Klokkeslaettet er
 * seniorudgavens + truppens forskydning, flyttet videre i 5-minutters skridt hvis det rammer
 * en senior-tid eller en anden ungdomsetape paa datoen.
 *
 * @param {{ squad: "u23"|"junior", anchors: SeniorAnchor[], miniCatalog: object[], from: Date,
 *   days: number, latest?: string, seasonLastRaceDay?: string|null, seasonNumber?: number|null }} args  from = materializerens anker
 *   (real_day 0 = dagen efter); seasonLastRaceDay = saesonens sidste loebsdag (dansk dato).
 */
export function packMiniEditionCalendar({ squad, anchors = [], miniCatalog = [], from, days, latest = MINI_LATEST_SLOT, seasonLastRaceDay = null, seasonNumber = null }) {
  const rules = rulesFor(squad);
  const firstDate = calendarDayZero(from);
  // #9164: fra S7 er loebene valgt af ejeren. Foer S7 fyldes der op som hidtil (bit-identisk).
  const program = youthRaceProgramForSeason(squad, seasonNumber);
  const fixed = program ? selectYouthProgram({ squad, program, anchors, miniCatalog }) : null;
  const filled = fixed ? null : selectMiniEditions({ squad, anchors, miniCatalog });
  const selection = /** @type {NonNullable<typeof fixed | typeof filled>} */ (fixed ?? filled);
  const seniorTimes = seniorTimesByDate(anchors);
  const youthTimes = new Map();
  const violations = [];
  const placements = [];
  const chronological = [...selection.picked].sort((a, b) => Math.min(...a.gameDays) - Math.min(...b.gameDays)
    || String(a.row.external_id).localeCompare(String(b.row.external_id)));
  const stageTimes = [];
  for (const c of chronological) {
    const stagesPlaced = c.picks.map((s, i) => {
      const localDate = cphDate(s.scheduled_at);
      const taken = new Set([...(seniorTimes.get(localDate) ?? []), ...(youthTimes.get(localDate) ?? [])]);
      // Saesonens sidste loebsdag slutter kl. 15 (#5592): dér ligger ungdommen lige FOER seniorens etape.
      const dir = localDate === seasonLastRaceDay ? -1 : 1;
      let at = toMin(cphTime(s.scheduled_at)) + dir * MINI_SLOT_OFFSET_MINUTES[squad];
      while (taken.has(at)) at += dir * SLOT_STEP;
      if (at > toMin(latest)) violations.push(`${squad}: ${c.row.name} stage ${i + 1} would start at ${toHHMM(at)}, after ${latest} (#7471)`);
      if (!youthTimes.has(localDate)) youthTimes.set(localDate, new Set());
      youthTimes.get(localDate).add(at);
      const realDay = dayIndex(firstDate, localDate);
      if (realDay < 0 || realDay >= days) violations.push(`${squad}: ${c.row.name} stage ${i + 1} falls outside the season window (${localDate}) (#7471)`);
      const placed = { stage_number: i + 1, real_day: realDay, game_day: s.game_day, lane: 0, localDate, minute: at };
      stageTimes.push(placed);
      return placed;
    });
    placements.push({
      id: c.row.id, type: c.stages > 1 ? "stage_race" : "single", race_class: c.row.race_class ?? null,
      stages: c.stages, startRealDay: stagesPlaced[0].real_day, stagesPlaced,
      seniorPoolRaceId: c.anchor.pool_race_id,
    });
  }
  // lane = index i datoens sorterede ungdoms-tider, saa buildScheduleRows rammer praecis tiden.
  const slotsByDate = new Map([...youthTimes.entries()].map(([d, set]) => [d, [...set].sort((a, b) => a - b)]));
  for (const st of stageTimes) st.lane = (slotsByDate.get(st.localDate) ?? []).indexOf(st.minute);
  for (const p of placements) for (const st of p.stagesPlaced) { delete st.localDate; delete st.minute; }

  if (fixed) for (const reason of fixed.missing) violations.push(`${squad}: ${reason} (#9164)`);
  if (filled && filled.gtCount < 3) violations.push(`${squad}: ${filled.gtCount} of 3 mini Grand Tours (senior D1 has fewer GTs or a mini row is missing) (#7471)`);
  if (filled && filled.overlapShare > rules.overlapShare.max + 1e-9) violations.push(`${squad}: ${(100 * filled.overlapShare).toFixed(1)} % of race days have two youth races at once, above ${(100 * rules.overlapShare.max).toFixed(0)} % (#8830)`);
  if (filled && filled.monumentCount < rules.monuments) violations.push(`${squad}: ${filled.monumentCount} of ${rules.monuments} mini monuments (#7471)`);
  // #9164: med fast program taelles maalene paa ruternes etaper (youthRiderTypeGoalViolations), naar
  // de er trukket. Her kendes kun loebets maerkat, og det gaelder stadig for S6 og foer.
  for (const t of filled ? RIDER_TYPES : []) {
    if (selection.coverage[t] < MIN_GOALS_PER_RIDER_TYPE) violations.push(`${squad}: rider type ${t} has ${selection.coverage[t]} goal(s), below ${MIN_GOALS_PER_RIDER_TYPE} (#7471)`);
  }
  for (const name of filled?.missingMini ?? []) violations.push(`${squad}: senior D1 race "${name}" has no mini row in the catalog (#7471)`);

  const usedGameDays = new Set(placements.flatMap((p) => p.stagesPlaced.map((s) => s.game_day)));
  const racingDates = new Set(placements.flatMap((p) => p.stagesPlaced.map((s) => s.real_day)));
  return {
    placements,
    selectedIds: placements.map((p) => p.id),
    totalGameDays: selection.stageCount,
    raceCount: placements.length,
    timelineLength: null,
    naturalRaceDays: usedGameDays.size,
    trainingGameDays: [],
    dateOfTrainingGameDay: [],
    raceDaysPerDate: [],
    weeklyStarts: [],
    racingDates: racingDates.size,
    violations,
    slotsForDate: (localDate) => (slotsByDate.get(localDate) ?? []).map(toHHMM),
    selection,
  };
}

/**
 * Seniorens D1-ankre fra DB-raekker: races (pool_race_id, name, race_class, race_type) +
 * race_stage_schedule (race_id, stage_number, game_day, scheduled_at) + race_pool's
 * external_id. Een representativ pulje er nok: alle D1-puljer har samme kalender (#2276).
 * @param {{ races?: any[], schedule?: any[], externalIdByPoolRace?: Map<any, any> }} args
 */
export function seniorAnchorsFromRows({ races = [], schedule = [], externalIdByPoolRace = new Map() }) {
  const byRace = new Map();
  for (const s of schedule) {
    if (!byRace.has(s.race_id)) byRace.set(s.race_id, []);
    byRace.get(s.race_id).push({ stage_number: s.stage_number, game_day: s.game_day, scheduled_at: s.scheduled_at });
  }
  const seen = new Set();
  const anchors = [];
  for (const r of races) {
    if (seen.has(r.pool_race_id)) continue;
    const stages = byRace.get(r.id) ?? [];
    if (!stages.length) continue;
    seen.add(r.pool_race_id);
    anchors.push({
      pool_race_id: r.pool_race_id, external_id: externalIdByPoolRace.get(r.pool_race_id) ?? null,
      name: r.name, race_class: r.race_class, race_type: r.race_type, stages,
    });
  }
  return anchors;
}

/**
 * Seniorens D1-ankre fra en (toerkoersels-)plan: tier-planens foerste pulje (raceRows +
 * stageRows, materializerens form) og kataloget til external_id.
 */
export function seniorAnchorsFromPlan({ tierPlan, catalog = [] }) {
  const pool = tierPlan?.pools?.[0];
  if (!pool) return [];
  const extById = new Map(catalog.map((c) => [c.id, c.external_id ?? null]));
  const races = pool.raceRows.map((r) => ({ ...r, id: r.pool_race_id }));
  const schedule = pool.stageRows.map((s) => ({ ...s, race_id: s.pool_race_id }));
  return seniorAnchorsFromRows({ races, schedule, externalIdByPoolRace: extById });
}

/**
 * Den eneste I/O i modulet (kun SELECT): seniorens D1 for saesonen. Bruges af ungdommens
 * materialisering, som koerer EFTER seniorkalenderen (buildSeasonCalendar --squad).
 */
export async function loadSeniorMiniAnchors({ supabase, seasonId }) {
  // #5517: senior-scopet gaar gennem withSeniorSquadScope (dynamisk import, se nedenfor).
  const { withSeniorSquadScope } = await import("./squads.js");
  const { data: pools, error: pErr } = await withSeniorSquadScope((senior) =>
    senior(supabase.from("league_divisions").select("id, tier, squad, retired_at"))
      .eq("tier", MINI_SOURCE_TIER).is("retired_at", null).order("id"));
  if (pErr) throw new Error(`#7471 senior D1 pools: ${pErr.message}`);
  const poolId = pools?.[0]?.id;
  if (poolId == null) return [];
  const { data: races, error: rErr } = await withSeniorSquadScope((senior) =>
    senior(supabase.from("races").select("id, pool_race_id, name, race_class, race_type, stages"))
      .eq("season_id", seasonId).eq("league_division_id", poolId)); // pagination-safe: én sæson og én senior-D1-pulje, et kalenderår har langt under 1000 løb
  if (rErr) throw new Error(`#7471 senior D1 races: ${rErr.message}`);
  const raceIds = (races ?? []).map((r) => r.id);
  const poolRaceIds = [...new Set((races ?? []).map((r) => r.pool_race_id).filter(Boolean))];
  // Dynamisk import: modulet laeses ogsaa af rutegeneratoren, som ikke skal traekke DB-hjaelperne med.
  const { fetchAllRowsChunkedIn } = await import("./supabasePagination.js");
  const schedule = await fetchAllRowsChunkedIn(raceIds, (chunk) => supabase.from("race_stage_schedule")
    .select("race_id, stage_number, game_day, scheduled_at").in("race_id", chunk).order("race_id").order("stage_number"));
  const { data: pool, error: cErr } = poolRaceIds.length
    ? await supabase.from("race_pool").select("id, external_id").in("id", poolRaceIds) // pagination-safe: højst ét katalogløb pr. løb ovenfor
    : { data: [], error: null };
  if (cErr) throw new Error(`#7471 senior D1 catalog: ${cErr.message}`);
  const externalIdByPoolRace = new Map((pool ?? []).map((c) => [c.id, c.external_id]));
  return seniorAnchorsFromRows({ races: races ?? [], schedule, externalIdByPoolRace });
}
