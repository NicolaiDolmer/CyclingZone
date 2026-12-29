// backend/lib/raceAutopick.js
// #1307: assistent-autopick — fornuftigt 6-8-rytter-hold + kaptajn når manageren
// ikke selv har udtaget. Ren funktion (ingen DB); raceRunner kalder med beriget data.
// Egnethed = rutematch-tallet fra routeMatch.js (#6207, det samme tal manageren ser),
// let dæmpet af træthed (assistenten skåner smadrede ryttere). Deterministisk
// (stabil tiebreak).

import { terrainScore } from "./raceSimulator.js";
import { raceRouteVector, routeMatchRaw, routeMatchRevisionFor } from "./routeMatch.js";

// Spec 8.1 + race-hub Fase 0a: startfelt-størrelse pr. kategori — 8 (Grand Tours),
// 7 (WorldTour-niveau), 6 (øvrige). Nøgler = race_class-værdier (database/2026-05-09-race-pool.sql).
// KALIBRERBAR: de præcise klasse→antal bekræftes i simulér-før-ship (Fase 0c).
// default = generøs fallback (6-8) for løb uden kendt race_class (legacy/test); de
// rigtige sæson-løb har altid en klasse, så fallbacken rammer kun edge-tilfælde.
export const SELECTION_SIZE = Object.freeze({
  default:         Object.freeze({ min: 6, max: 8 }),
  Class2:          Object.freeze({ min: 6, max: 6 }),
  Class1:          Object.freeze({ min: 6, max: 6 }),
  ProSeries:       Object.freeze({ min: 6, max: 6 }),
  OtherWorldTourC: Object.freeze({ min: 7, max: 7 }),
  OtherWorldTourB: Object.freeze({ min: 7, max: 7 }),
  OtherWorldTourA: Object.freeze({ min: 7, max: 7 }),
  Monuments:       Object.freeze({ min: 7, max: 7 }),
  GiroVuelta:      Object.freeze({ min: 8, max: 8 }),
  TourFrance:      Object.freeze({ min: 8, max: 8 }),
});

export function selectionSizeForRace(race) {
  return SELECTION_SIZE[race?.race_class] || SELECTION_SIZE.default;
}

// #4295 (ejer-beslutning 27/8): et hold skal have MINDST 6 udtagne ryttere for at
// stille op i et løb. Fladt gulv — tallet er UAFHÆNGIGT af SELECTION_SIZE ovenfor,
// som varierer pr. klasse. For Class1/Class2/ProSeries falder gulv og feltstørrelse
// sammen (6/6); for WorldTour + Monumenter (7) og Grand Tours (8) ligger gulvet
// LAVERE end feltet, så en trup på 6 til en Grand Tour er lovlig og starter.
//
// Gulvet ligger på DELTAGELSEN, ikke på Gem-knappen: validateSelection afviser stadig
// kun for-mange (> sizeRule.max) og manglende kaptajn, så en manager frit kan gemme
// 3 ryttere. Konsekvensen indtræder ved afvikling (loadEntrantsForRace) — er holdet
// stadig under gulvet når løbet køres, er det ikke i startfeltet. Sen-redningen i
// raceRunner.fillMissingTeamEntries fylder først op til netop dette tal.
//
// FORVEKSL IKKE med marketUtils.MIN_RIDERS_FOR_RACE (8). Det er transfer-markedets
// TRUP-gulv (du må ikke sælge dig under 8 ryttere i truppen); dette er antallet af
// ryttere der skal stå på startlisten til ét løb. To forskellige tal, to lag.
// SSOT-prosa: docs/CALENDAR_RULES.md §8.
export const MIN_RACE_ENTRIES = 6;

const AUTOPICK_FATIGUE_DAMPING = 0.3; // træthed 100 → egnethed × 0.7

// #6207: assistenten rangerer på det rutematch-tal manageren ser i sæsonmatrix og
// Planlæg dag (urundet, så to ryttere på samme viste tal stadig skilles). Den udtager
// kun til løb der ikke er startet, og de regnes alle på den aktuelle regel-revision;
// derfor routeMatchRevisionFor(null). Vektoren regnes én gang pr. løb, ikke pr. rytter.
export function routeFitScorer(stages) {
  const vector = stages?.length ? raceRouteVector(stages, routeMatchRevisionFor(null)) : null;
  return (abilities) => routeMatchRaw(abilities, vector) ?? 0;
}

export function suitabilityScore(abilities, stages) {
  return routeFitScorer(stages)(abilities);
}

// Rå terræn-score pr. etape mod den gemte demand_vector. Kun udviklingsværktøjerne
// (scripts/dev/v4VisualPack) bruger den; spillet viser rutematch fra routeMatch.js.
export function stageSuitabilityScores(abilities, stages) {
  if (!Array.isArray(stages)) return [];
  return stages.map((s) => Math.round(terrainScore(abilities, s.demand_vector || {}) * 100));
}

// Flade etaper (sprint-stages) bruges ikke til GC-captain-udvælgelse.
// Captain = bedst på non-sprint etaper (bjerg/TT/etc.); sprint_captain = bedste
// sprinter på flat stages der ikke allerede er captain.
const FLAT_PROFILES = new Set(["flat"]);

function gcStages(stages) {
  const nonFlat = stages.filter((s) => !FLAT_PROFILES.has(s.profile_type));
  return nonFlat.length ? nonFlat : stages; // fallback: brug alle hvis kun flade
}

/**
 * lineup (#7880): holdets gemte startopstilling, pladserne i spillerens rækkefølge (riderId null = åben).
 * neverPick (#3374): ryttere, assistenten aldrig vælger, heller ikke når holdet så ikke kan stille op.
 * Uden de to er udvælgelsen præcis som før.
 * @param {{riders:Array<{rider_id:string, abilities:object, fatigue?:number}>, stages:Array, sizeRule:{min:number,max:number},
 *   preference?:{isTargetRace?:boolean, aChain?:string[], captains?:string[], roleRules?:Record<string,string>}|null, lineup?:Array<{role:string, riderId:string|null}>|null, neverPick?:Iterable<string>|null}} args
 * @returns {Array<{rider_id:string, race_role:string}>} tom hvis ingen ryttere.
 */
export function autopickTeamSelection({ riders = [], stages = [], sizeRule, preference = null, lineup = null, neverPick = null }) {
  const never = new Set(neverPick || []);
  const rule = sizeRule || SELECTION_SIZE.default;

  // Samlet egnethed (alle etaper) bruges til holdudvælgelsen.
  const fit = routeFitScorer(stages);
  const scored = riders
    .filter((r) => r?.rider_id && r.abilities && !never.has(r.rider_id))
    .map((r) => {
      const raw = Number(r.fatigue);
      const clampedFatigue = Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) / 100 : 0;
      const freshness = 1 - clampedFatigue * AUTOPICK_FATIGUE_DAMPING;
      return { rider_id: r.rider_id, abilities: r.abilities, score: fit(r.abilities) * freshness };
    })
    .sort((a, b) => b.score - a.score || String(a.rider_id).localeCompare(String(b.rider_id)));

  // S3 præference-lag (Fork A): ved MÅL-LØB sorteres A-kæden FØRST (rang→score→rider_id),
  // så managerens kerne-ryttere garanteres pladser dér. preference==null ELLER ikke-mål-løb
  // ELLER tom A-kæde → uændret score-rækkefølge (idempotens: byte-identisk gammel adfærd).
  let ordered = scored;
  if (preference?.isTargetRace && preference.aChain?.length) {
    const rank = new Map(preference.aChain.map((id, i) => [id, i]));
    ordered = [...scored].sort((a, b) => {
      const ra = rank.has(a.rider_id) ? rank.get(a.rider_id) : Infinity;
      const rb = rank.has(b.rider_id) ? rank.get(b.rider_id) : Infinity;
      if (ra !== rb) return ra - rb;
      return b.score - a.score || String(a.rider_id).localeCompare(String(b.rider_id));
    });
  }

  if (lineup?.length) return pickWithLineup({ lineup, ordered, max: rule.max, stages, preference });

  const picked = ordered.slice(0, Math.min(rule.max, ordered.length));
  if (!picked.length) return [];
  const pickedIds = new Set(picked.map((p) => p.rider_id));

  const captainId = resolveCaptain({ picked, pickedIds, stages, preference });
  const sprintCaptainId = resolveSprintCaptain({ picked, stages, captainId, preference });

  return picked.map((p) => ({
    rider_id: p.rider_id,
    race_role: p.rider_id === captainId ? "captain"
      : p.rider_id === sprintCaptainId ? "sprint_captain"
      : "helper",
  }));
}

// #7880: faste ryttere, der kan køre, får deres egen rolle. Resten af pladserne fyldes i dagens rækkefølge, og de
// nye ryttere får de roller, der er åbne i startopstillingen. En fast rytter får kun en anden rolle end sin egen,
// når holdet ellers ingen kaptajn har. Er der flere faste end pladser: kaptajnen, så A-kæden, så pladsernes orden.
function pickWithLineup({ lineup, ordered, max, stages, preference }) {
  const byId = new Map(ordered.map((r) => [r.rider_id, r]));
  const fixed = lineup
    .map((s, i) => ({ rider: byId.get(s.riderId), role: s.role, i }))
    .filter((f) => f.rider)
    .sort((a, b) => Number(b.role === "captain") - Number(a.role === "captain")
      || (aChainRank(a.rider.rider_id, preference) - aChainRank(b.rider.rider_id, preference) || 0)
      || a.i - b.i)
    .slice(0, max);
  const roles = new Map(fixed.map((f) => [f.rider.rider_id, f.role]));
  const filled = ordered.filter((r) => !roles.has(r.rider_id)).slice(0, max - fixed.length);
  const picked = [...fixed.map((f) => f.rider), ...filled];
  if (!picked.length) return [];

  const taken = new Set(roles.values());
  const without = () => filled.filter((r) => !roles.has(r.rider_id));
  if (!taken.has("captain")) {
    const helpers = fixed.filter((f) => f.role === "helper").map((f) => f.rider);
    const from = [filled, helpers, picked].find((list) => list.length);
    roles.set(resolveCaptain({ picked: from, pickedIds: new Set(from.map((r) => r.rider_id)), stages, preference }), "captain");
  }
  if (!taken.has("sprint_captain") && lineup.some((s) => s.role === "sprint_captain") && without().length) {
    roles.set(resolveSprintCaptain({ picked: without(), stages, captainId: null, preference, always: true }), "sprint_captain");
  }
  const open = lineup.map((s) => s.role)
    .filter((role) => !["captain", "sprint_captain", "helper"].includes(role) && (role === "free_role" || !taken.has(role)));
  for (const f of fixed) if (f.role === "free_role") open.splice(open.indexOf("free_role"), 1);
  for (const r of without()) roles.set(r.rider_id, open.shift() ?? "helper");
  return picked.map((r) => ({ rider_id: r.rider_id, race_role: roles.get(r.rider_id) }));
}

// A-kæde-rang som tiebreak blandt lige kandidater (lavere index = højere prioritet).
function aChainRank(id, preference) {
  const i = preference?.aChain?.indexOf(id);
  return i == null || i < 0 ? Infinity : i;
}

// Kaptajn-præcedens (L6): fast regel (always_captain) > terræn-prioritet (captains-liste)
// > GC-fallback (bedst på non-flat etaper). preference==null → kun GC-fallback (uændret).
function resolveCaptain({ picked, pickedIds, stages, preference }) {
  if (preference) {
    const forced = picked
      .filter((p) => preference.roleRules?.[p.rider_id] === "always_captain")
      .sort((a, b) => aChainRank(a.rider_id, preference) - aChainRank(b.rider_id, preference)
        || String(a.rider_id).localeCompare(String(b.rider_id)));
    if (forced.length) return forced[0].rider_id;
    for (const id of preference.captains || []) if (pickedIds.has(id)) return id;
  }
  const gcFit = routeFitScorer(gcStages(stages));
  return [...picked].sort((a, b) =>
    gcFit(b.abilities) - gcFit(a.abilities) ||
    String(a.rider_id).localeCompare(String(b.rider_id))
  )[0].rider_id;
}

// Sprint-kaptajn: fast regel (always_sprint_captain_if_present, ikke == kaptajn) >
// feltets bedste sprinter på flade etaper (ikke == kaptajn). preference==null → kun fallback.
function resolveSprintCaptain({ picked, stages, captainId, preference, always = false }) {
  if (preference) {
    const forced = picked
      .filter((p) => p.rider_id !== captainId
        && preference.roleRules?.[p.rider_id] === "always_sprint_captain_if_present")
      .sort((a, b) => aChainRank(a.rider_id, preference) - aChainRank(b.rider_id, preference)
        || String(a.rider_id).localeCompare(String(b.rider_id)));
    if (forced.length) return forced[0].rider_id;
  }
  if (always || (stages.some((s) => FLAT_PROFILES.has(s.profile_type)) && picked.length > 1)) {
    const bestSprint = [...picked].sort((a, b) =>
      (Number(b.abilities?.sprint) || 0) - (Number(a.abilities?.sprint) || 0) ||
      String(a.rider_id).localeCompare(String(b.rider_id))
    )[0];
    if (bestSprint.rider_id !== captainId) return bestSprint.rider_id;
  }
  return null;
}
