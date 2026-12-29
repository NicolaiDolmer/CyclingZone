// backend/lib/tierCalendarMaterializer.js
// Kalender-rebuild (2026-06-27, prestige/spredning-spec + ejer-billede): bind den rene pipeline
// sammen til en MATERIALISERINGS-PLAN pr. division (tier) og fan-out den IDENTISKE kalender til
// hver LIVE pulje ("Division 3 kører samme løb, parallelt i sine 4 puljer").
//
// Form (ejer-låst): hver division fylder en PRÆCIS game-day-kvote (density × løbsdatoer,
// CALENDAR_RULES.md §1b; #5658) med DE STØRSTE
// løb (prestige), pakket så HVER IRL-dag rammer præcis density (TIER_DENSITY) stage-events: Grand Tours
// komprimeret som spredt rygrad MED overlap, klassikere fylder op. Hver etape kører i sin banes
// faste tids-slot (div 3 = 12/15/18). Monumenter binding-fri (game_day i højt bånd).
//
// buildTierMaterializationPlan er REN (ingen DB) → testbar. materializeTierCalendars = I/O-wrapper.

import { randomUUID } from "node:crypto";
import { poolHasCalendar } from "./divisionCalendarGenerator.js";
import { selectTierRaceSet, rebalanceTierTerrain, GRAND_TOUR_MIN_STAGES, TIER_CLASS_WHITELIST } from "./tierRaceSelection.js";
import { makeTierTerrainPlanner } from "./tierTerrainPlan.js";
import { TIER_IDENTITY_DISTRIBUTION } from "./raceIdentityTypes.js";
import { packLaneCalendar, reshapeCobblesFractionToTwoWindows } from "./raceCalendarLanePacker.js";
import { buildScheduleRows } from "./raceCalendarScheduling.ts";
import { generateRaceStageProfiles, balanceFinaleQuotas, toStageProfileRow } from "./raceStageProfileGenerator.js";
import { applyUniformTierTilt } from "./tierUniformFillerTilt.js";
import { makeS5TierProfileGenerator } from "./s5TierTerrainQuota.js";
import { resolveTierDraw, seasonTargetFailures, S7_MAX_DRAW_ATTEMPTS } from "./raceRouteRealismDraw.js";
import { fetchAllRows, fetchAllRowsChunkedIn } from "./supabasePagination.js";
import { filterSeniorSquadRows, selectSeniorRacePool } from "./racePoolCatalog.js";
import {
  TIER_ONE_DAY_SHARE_TARGET, TIER_ONE_DAY_SHARE_MIN, CLASS_STAGE_LENGTH_BAND,
  SCARCE_TERRAIN_ARCHETYPES, TIER_TERRAIN_FAMILY_MIN, TIER_MOUNTAIN_FREE_STAGE_RACE_MIN,
  TIER_ARCHETYPE_RESERVATIONS,
  computeTierCoverageStats, detectCoverageViolations,
} from "./tierCalendarGuarantees.js";
import { computeCompositionStats } from "./calendarCompositionTargets.js";
import { computeStageOrderStats } from "./stageOrderMetrics.js";
import { computeSeasonSpan, parseRaceDateText, seasonFraction } from "./seasonPhaseProfiles.js";
import { grandTourRestDayCount } from "./grandTourRestDays.js";
import { recomputeSeasonRaceDays } from "./seasonRaceDays.js";
import { captureException } from "./sentry.js";
import { resolveFixedCalendarAnchor, SUNDAY_TRANSITION_FROM_SEASON, RACE_DATES_WITH_SUNDAY_TRANSITION } from "./calendarStartDate.js";
import { loadSingleActiveSeason } from "./activeSeasonLookup.js";
// #5272: remaining-horizon-målet for en pulje der aktiveres midt i sæsonen.
import { assertOverflowCalendarFits, measureDivisionRaceDayAxes, measureOverflowRaceDayHorizon, resolveActivationRaceDayTarget } from "./calendarActivationRaceDays.js";
import { SEASON_RACE_DAY_TARGET } from "./calendarRaceDayTargets.js";
// #5517: puljernes og løbenes senior-scope. Materializeren bygger SENIORkalenderen;
// ungdomspuljer og ungdomsløb (league_divisions.squad / races.squad) må hverken få
// en seniorkalender, tælle i navne-dedup'en eller måles med i løbsdags-aksen.
import { withSeniorSquadScope } from "./squads.js";
// #5644 (Y5): en trups kalender (u23/junior) bygges fra truppens eget katalog med sin egen
// lille pakker og sin egen taethed (SQUAD_CALENDAR). Senior er default og bit-identisk.
import { SQUAD_CALENDAR, youthRaceProgramForSeason, CALENDAR_SQUADS, calendarPlacementRulesForSeason, s7CalendarRulesApply, FIXED_CALENDAR_SEED } from "./calendarTierCaps.js";
import { detectSeasonPlacementRuleViolations } from "./calendarPlacementGates.js";
import { packSquadCalendar, squadSlotsForDate } from "./squadCalendarPacker.js";
// #7471: ungdommens mini-udgaver af seniorloebene (samme dage som seniorens D1).
import { calendarDayZero, isMiniEditionRow, withMiniEditionRoutes, packMiniEditionCalendar, loadSeniorMiniAnchors, parseMiniEditionExternalId, measureYouthCalendar, detectYouthProgramViolations, youthRiderTypeGoals, youthRiderTypeGoalViolations } from "./youthMiniEditions7471.js";
// #6367: hvilken profil-model en saeson SKAL genereres med (v5 til og med S4, "s5" fra S5).
// Afledt af saesonnummeret, aldrig af et flag - samme kilde som benchmark-gaten bruger.
import {
  profileModelForSeason, S5_PROFILE_MODEL, evaluateS5BenchmarkGate, formatS5BenchmarkReport,
  loadS5Benchmark, loadMotorGapFile, DEFAULT_MOTOR_STUB_PATH,
} from "./s5BenchmarkGate.js";

// #8914: traeningens dato-kontrakt (5 loebsdage pr. dato) doemt paa den planlagte kalender.
import {
  checkTrainingCalendarFit, checkFixedSeasonTrainingCalendar, guardDivisionsFromPools, formatTrainingCalendarBreaches, trainingDateContractApplies,
} from "./trainingCalendarGuard8914.js";
import { resolveCalendarRaceDayTarget } from "./trainingRaceDayTick.js";
import { MAX_TRAINING_DAYS_PER_DATE } from "./trainingDateSpans.js";

export { TIER_CLASS_WHITELIST };

/**
 * #6367: loebene benchmark-gaten maaler, formet af den PLANLAGTE kalender. Samme profiler
 * som scorecardet og apply-stien (materializerens `profilesByPoolRaceId`), een
 * repraesentativ pulje pr. division (puljer i en division deler parcours, #2276). Samme
 * loeb i flere divisioner deduplikeres af gaten selv (pool_race_id).
 */
export function s5GateRacesFromPlan(plan) {
  const archetypeByPoolRace = plan?.archetypeByPoolRace ?? new Map();
  const races = [];
  for (const t of plan?.planTiers ?? []) {
    const pool = (t.pools ?? [])[0];
    const profiles = t.profilesByPoolRaceId ?? new Map();
    for (const r of pool?.raceRows ?? []) {
      races.push({
        pool_race_id: r.pool_race_id, name: r.name, race_type: r.race_type, race_class: r.race_class ?? null,
        // #8830 U23 loesning A: gaten skal kende ungdommens mini-GT'er (egen bjergtop-kvote).
        squad: r.squad ?? t.squad ?? plan?.squad ?? parseMiniEditionExternalId(r.external_id)?.squad ?? null,
        terrain_archetype: archetypeByPoolRace.get(r.pool_race_id) ?? null,
        stages: profiles.get(r.pool_race_id) ?? [],
      });
    }
  }
  return races;
}

/**
 * #6367: koer benchmark-gaten for en planlagt kalender. Returnerer gaten + om den DOEMMER
 * (kun S5-modellen, profileModelForSeason). For S1-S4 maales intet: deres etiketter er v5's
 * og ville altid vaere roede her, og deres egne gates (K-B, §7b, realisme) gaelder uaendret.
 *
 * `scope`:
 *   - "season" (default): hele seniorkalenderen planlaegges i kaldet. Alle fire dele doemmer.
 *   - "partial": kun en del af saesonen planlaegges (en enkelt division, fx en pulje der
 *     vaagner midt i saesonen, eller en trups kalender). Del (3) (afslutnings-andele over
 *     saesonens Grand Tours) og kravet om mindst een Grand Tour kan ikke vurderes paa et
 *     udsnit; de blev doemt da seniorkalenderen blev skrevet. Del (1), del (2) for de Grand
 *     Tours der ER med, og del (4) doemmer stadig.
 *
 * @param {{ plan: object, seasonNumber: number|null, motorBenchPath?: string|null,
 *   benchmark?: object[], motor?: object, scope?: "season"|"partial" }} args
 *   benchmark/motor kan injiceres i tests; motorBenchPath er buildSeasonCalendar's --motor-bench
 */
export function runS5BenchmarkGateForPlan({ plan, seasonNumber, motorBenchPath = null, benchmark, motor, scope = "season" }) {
  const profileModel = profileModelForSeason(seasonNumber);
  if (profileModel !== S5_PROFILE_MODEL) return { profileModel, applies: false, scope, green: true, blocking: [], gate: null, lines: [] };
  const gate = evaluateS5BenchmarkGate({
    races: s5GateRacesFromPlan(plan), seasonNumber,
    benchmark: benchmark ?? loadS5Benchmark(),
    motor: motor ?? loadMotorGapFile(motorBenchPath ?? DEFAULT_MOTOR_STUB_PATH),
  });
  const blocking = scope === "partial"
    ? [
      ...gate.parts.stages.violations.map((v) => `S5 (1) etape — ${v}`),
      ...gate.parts.grandTours.violations.map((v) => `S5 (2) Grand Tour — ${v}`),
      ...(gate.parts.motor.stub ? [] : gate.parts.motor.violations.map((v) => `S5 (4) motor — ${v}`)),
    ]
    : gate.blocking;
  const lines = formatS5BenchmarkReport(gate);
  if (scope === "partial") lines.push(`  (udsnit af saesonen: del (3) og GT-kravet doemmes ikke her → ${blocking.length ? `❌ ${blocking.length} brud` : "✅ GRØN"})`);
  return { profileModel, applies: true, scope, green: blocking.length === 0, blocking, gate, lines };
}

/**
 * #6367: profil-modellen for den saeson der materialiseres. `seasonNumber` (eksplicit fra
 * kalderen) vinder; ellers slaas seasons.number op paa seasonId (kun SELECT), saa ALLE
 * materialiserings-stier (admin-knappen, relaunch, reparations-scripts) faar samme model som
 * buildSeasonCalendar uden at hver kalder skal huske at sende den. Findes raekken ikke, er
 * saesonnummeret ukendt og modellen v5 - netop derfor sender buildSeasonCalendar det
 * eksplicit (S5-raekken findes foerst efter --apply har oprettet den). En LAESEFEJL fejler
 * lukket: en S5-kalender maa aldrig skrives med v5, fordi en forespoergsel gik galt.
 *
 * @returns {Promise<{ seasonNumber: number|null, profileModel: string }>}
 */
export async function resolveSeasonProfileModel({ supabase, seasonId, seasonNumber = null }) {
  if (seasonNumber != null) {
    const n = Number(seasonNumber);
    if (!Number.isInteger(n) || n < 1) throw new Error(`seasonNumber "${seasonNumber}" er ikke et heltal >= 1 (#6367)`);
    return { seasonNumber: n, profileModel: profileModelForSeason(n) };
  }
  if (seasonId == null) return { seasonNumber: null, profileModel: profileModelForSeason(null) };
  const { data, error } = await supabase.from("seasons").select("number").eq("id", seasonId).maybeSingle();
  if (error) throw new Error(`seasons (profil-model, #6367): ${error.message}`);
  const n = data?.number != null ? Number(data.number) : null;
  return { seasonNumber: Number.isInteger(n) ? n : null, profileModel: profileModelForSeason(n) };
}

/**
 * #5644: er fejlen "kolonnen league_divisions.retired_at findes IKKE"? Kolonnen tilfoejes af
 * #4592 spor A2 (#5642) og applies post-merge af auto-migrate.yml, saa der er et vindue hvor
 * denne kode koerer mod et skema uden den. Findes kolonnen ikke, kan ingen pulje vaere
 * pensioneret, og en laesning uden filteret er per definition korrekt. Samme dom som
 * isMissingSquadColumnError (#5330): kun 42703 taeller; PGRST204 / "schema cache" er IKKE et
 * bevis for at kolonnen mangler, og dér fejler vi lukket.
 */
export function isMissingRetiredAtColumnError(error) {
  if (!error) return false;
  const code = String(error.code ?? "");
  const text = `${error.message ?? ""} ${error.details ?? ""} ${error.hint ?? ""}`.toLowerCase();
  if (!text.includes("retired_at")) return false;
  if (code === "PGRST204" || text.includes("schema cache")) return false;
  if (code === "42703") return true;
  return /does not exist|undefined column/.test(text);
}

/** #5644: kendt trup, ellers kast (en tastefejl maa aldrig blive til en seniorkalender). */
export function assertCalendarSquad(squad) {
  if (!CALENDAR_SQUADS.includes(squad)) {
    throw new Error(`ukendt trup "${squad}" — kalenderen findes for ${CALENDAR_SQUADS.join(", ")}`);
  }
  return squad;
}

/**
 * #5644: truppens AKTIVE puljer. Senior = squad NULL/'senior' (withSeniorSquadScope, #5517);
 * u23/junior = squad = truppen. Pensionerede puljer (retired_at sat, #4592 A2) er aldrig med.
 * Returnerer PostgREST-formen { data, error }.
 */
export async function loadCalendarPools({ supabase, squad = "senior" }) {
  const run = (withRetired) => {
    const columns = withRetired ? "id, tier, pool_index, label, retired_at" : "id, tier, pool_index, label";
    const active = (q) => (withRetired ? q.is("retired_at", null) : q);
    if (squad === "senior") {
      return withSeniorSquadScope((senior) => active(senior(supabase.from("league_divisions").select(columns))));
    }
    return active(supabase.from("league_divisions").select(columns).eq("squad", squad));
  };
  const first = await run(true);
  if (first?.error && isMissingRetiredAtColumnError(first.error)) return run(false);
  return first;
}

const INSERT_BATCH = 500;

// #4161: TIER_DENSITY + TIER_OVERLAP_CAP bor nu i calendarTierCaps.js, saa verifikations-
// siden kan laese dem uden materializerens DB-/Sentry-afhaengigheder. Re-eksporteres her,
// saa alle eksisterende importstier (regenSeason3Calendar, repair-scripts, scorecards)
// virker uaendret. Vaerdierne er ejer-laaste - aendr dem i calendarTierCaps.js.
// (import + re-export, ikke ren re-export: konstanterne bruges ogsaa lokalt herunder.)
import { TIER_DENSITY, TIER_OVERLAP_CAP } from "./calendarTierCaps.js";
export { TIER_DENSITY, TIER_OVERLAP_CAP };

// Standard-vinduet (antal løbsdatoer) når en kalder ikke sender sit eget `realDays`.
export const DEFAULT_CALENDAR_REAL_DAYS = 28;

/**
 * #5658: kvoten pr. tier når kalderen IKKE sender sin egen `quotas`.
 *
 * density × løbsdatoer (CALENDAR_RULES.md §1b). Det er samme afledning som CLI-stien
 * (`buildSeasonCalendar.js`'s `quotasForRaceDays`) og forsynings-kontrollen
 * (`catalogSupplyCheck.js`'s `quotasForRaceDays`) bruger. FØR #5658 faldt auto-stien
 * (seasonTransition.js's `auto_calendar_enabled`-fase og en pulje-aktivering i en frisk
 * sæson) tilbage på den hardcodede `TIER_GAME_DAY_QUOTA`, hvis division 4 stadig stod på
 * den gamle tæthed. Division 4 fik derfor færre etaper end tætheden kræver, en kortere
 * løbsdags-akse, og nåede ikke sæsonens fælles mål (§1d, TRAINING_RULES.md §13.3).
 *
 * @param {number} realDays antal løbsdatoer i vinduet
 * @param {Record<number, number>} [density]
 * @returns {Readonly<Record<number, number>>}
 */
export function tierGameDayQuotasFor(realDays, density = TIER_DENSITY) {
  const days = Math.max(0, Math.floor(Number(realDays) || 0));
  return Object.freeze(Object.fromEntries(
    Object.entries(density).map(([tier, d]) => [Number(tier), (Number(d) || 0) * days]),
  ));
}

// Etape-tids-slots pr. division: bane k → slots[k] (ejer-låst: div 3 = 12/15/18). Antal slots =
// density, så en dag aldrig har flere etaper end slots.
// #5592 (ejer 23/9 + præcisering 24/9): tabellen bor nu i calendarPlanningWindow.js og
// beskriver en ALMINDELIG dag, også søndage og mandage midt i sæsonen. Kun sæsonens sidste
// løbsdag (slutter kl. 15) og den nye sæsons første (tidligst 24 t efter det tidligst mulige
// skifte) udledes af den med slotsFor(). Re-eksporteres her, så importstierne virker uændret.
import {
  TIER_STAGE_SLOTS, slotsFor, resolveSeasonStartNotBefore, detectPlanningWindowViolations, measurePlanningWindows,
  lastCalendarDay,
} from "./calendarPlanningWindow.js";
export { TIER_STAGE_SLOTS };

export function isRealManagerRow(t) {
  return t.is_ai === false && !t.is_bank && !t.is_frozen && !t.is_test_account;
}
function editionYearFrom(startDate) {
  if (!startDate) return null;
  const y = Number.parseInt(String(startDate).slice(0, 4), 10);
  return Number.isFinite(y) && y >= 2000 && y <= 2099 ? y : null;
}

// #3327/#3328: generér etape-profiler (REN, ingen DB — samme funktion prod-inserten
// bruger) for ét udvalg af raceRows, KUN til dækningsverifikation. Kaldes for én
// repræsentativ pulje pr. tier (alle puljer i en tier deler identisk kalender, #2276),
// i BÅDE dry-run og apply, så dry-run-rapporten viser de tal apply ville håndhæve.
// #3347: seedRace-formen for én planlagt løbsrække — ÉT sted, så dæknings-verifikationen,
// realisme-re-drawet og selve insert'et beviseligt seeder ens.
/** @param {any} r @param {any} ctx */
function seedRaceFor(r, { externalIdByPoolRace, archetypeByPoolRace, identityByPoolRace, seasonId, seasonVariant = 0, seasonNumber = null, squad = null }) {
  return {
    id: r.pool_race_id, name: r.name, race_type: r.race_type, stages: r.stages,
    external_id: externalIdByPoolRace.get(r.pool_race_id) ?? null,
    terrain_archetype: archetypeByPoolRace.get(r.pool_race_id) ?? null,
    // #4104: race_class SKAL med. Uden den prissaetter daeknings-verifikationen
    // monumenterne paa terraen-baandet, mens skrive-stien bruger klasse-baandet -
    // altsaa verificerer man andre ruter end dem der persisteres.
    race_class: r.race_class ?? null,
    season_id: seasonId, season_variant: seasonVariant,
    // #6857: loebets identitet (type, signatur, haandskreven monument-rute). Kun felter der
    // er sat, saa et loeb uden identitet giver PRAECIS samme seedRace som foer.
    ...(identityByPoolRace?.get(r.pool_race_id) ?? {}),
    // #8830: saesonen (S6-parcoursreglerne, isS6Race) og truppen (ungdommens afslutningsvaegte).
    // Kun naar de er sat, saa et seed uden dem er PRAECIS som foer.
    ...seedSeasonFields({ seasonNumber, squad }),
  };
}

/**
 * #8830: season_number/squad paa et seed-loeb, kun de felter der er sat (senior = ingen squad).
 * @param {{ seasonNumber?: number|null, squad?: string|null }} [args]
 */
function seedSeasonFields({ seasonNumber = null, squad = null } = {}) {
  const out = /** @type {Record<string, any>} */ ({});
  if (seasonNumber != null && Number.isInteger(Number(seasonNumber))) out.season_number = Number(seasonNumber);
  if (squad && squad !== "senior") out.squad = squad;
  return out;
}

// #6857: race_pool's tre identitetsfelter (L1) pr. katalog-loeb - kun de felter der er sat.
// Generatoren laeser dem kun i S5-modellen; v5 (S1-S4) er uaendret.
export const RACE_IDENTITY_COLUMNS = Object.freeze(["race_identity_type", "signature", "authored_route"]);
function identityFieldsOf(row) {
  const out = {};
  for (const key of RACE_IDENTITY_COLUMNS) if (row?.[key] != null) out[key] = row[key];
  return out;
}

// ctx.archetypeProfiles (#4103, opt-in): tier-tiltet ARCHETYPE_PROFILES-tabel, hvis
// materializeTierCalendars({ useUniformTierTilt: true }) er slået til for dette kald —
// ellers undefined, og generateRaceStageProfiles falder tilbage til sin egen default
// (bit-identisk med før #4103).
// #5405: finale-typerne fordeles efter kvote over tierens HELE løbssæt
// (balanceFinaleQuotas), samme skridt som realisme-gen-trækket tager i drawTierAttempt.
// Kortet her er derfor også det skrive-stien persisterer — se insert-løkken nedenfor.
// #6367: ctx.profileModel er saesonens model (resolveSeasonProfileModel). S5-etaper har ingen
// finale-kontekst, saa balanceFinaleQuotas lader dem uroerte (S5 vaelger selv inden for
// matrixen); for v5 er kaldet bit-identisk med foer.
// #6367: ctx.generate = S5-seniorens kvote-generator (s5TierTerrainQuota.js); ellers det frie
// traek pr. loeb som foer.
function coverageProfilesFor(raceRows, ctx) {
  const generate = ctx.generate ?? ((seedRace) => generateRaceStageProfiles(seedRace, { archetypeProfiles: ctx.archetypeProfiles, profileModel: ctx.profileModel ?? "v5" }));
  const generated = raceRows.map((r) => generate(seedRaceFor(r, ctx)));
  const balanced = balanceFinaleQuotas(generated);
  return new Map(raceRows.map((r, i) => [r.pool_race_id, balanced[i]]));
}

// #3295/#3326/#3371: form de allerede-genererede profiler som den {race_type,
// terrain_archetype, stages}-liste måle-lagene tager. Genbruger PRÆCIS de profiler
// dæknings-verifikationen (og dermed insert'et) bruger — så kompositions- og
// rækkefølgetallene i dry-run-rapporten beskriver det parcours der ville blive skrevet,
// ikke et nyt træk.
function measurableRacesFrom(raceRows, profilesByPoolRaceId, archetypeByPoolRace) {
  return raceRows.map((r) => ({
    name: r.name,
    race_type: r.race_type,
    terrain_archetype: archetypeByPoolRace.get(r.pool_race_id) ?? null,
    stages: profilesByPoolRaceId.get(r.pool_race_id) ?? [],
  }));
}

// #2251 kalender-invarianter (defense-in-depth oven på selectTierRaceSet's GT-gate):
// (1) GT'er (≥ minStages etaper) må ALDRIG optræde i tier > 1 — spec'ens GT-rygrad hører
//     til Division 1 (to samtidige 21-etapers GT'er i tier 4 kollapsede lav-divisionernes
//     startfelter 5-10/7).
// (2) GT-rygraden må ikke overlappe sig selv (spec: "GT'er lægges spredt og IKKE
//     overlappende hinanden") — målt på game-day-spans.
// Ren + deterministisk; materializeTierCalendars nægter at APPLY'e en tier med brud.
export function detectCalendarViolations({
  tier, placements = [], minStages = GRAND_TOUR_MIN_STAGES,
  catalogById = new Map(), classWhitelist = TIER_CLASS_WHITELIST, usedRaceNamesBeforeTier = new Set(),
} = {}) {
  const violations = [];
  const gtSpans = placements
    .filter((pl) => (pl.stages ?? 1) >= minStages && pl.stagesPlaced?.length)
    .map((pl) => ({
      id: pl.id,
      start: Math.min(...pl.stagesPlaced.map((s) => s.game_day)),
      end: Math.max(...pl.stagesPlaced.map((s) => s.game_day)),
    }));
  if (tier > 1 && gtSpans.length) {
    violations.push(`tier ${tier}: ${gtSpans.length} grand tour(s) in plan — grand tours are only allowed in tier 1 (#2251)`);
  }
  for (let i = 0; i < gtSpans.length; i++) {
    for (let j = i + 1; j < gtSpans.length; j++) {
      const a = gtSpans[i], b = gtSpans[j];
      if (a.start <= b.end && b.start <= a.end) {
        violations.push(`tier ${tier}: grand tour overlap ${a.id} (gd ${a.start}-${a.end}) x ${b.id} (gd ${b.start}-${b.end})`);
      }
    }
  }

  // #2276 invariant 1: klasse-whitelist pr. tier (kaskade) — tier 2+ må ALDRIG få
  // Monuments/GrandTour/OtherWorldTourA, kun de næste klasser nedad.
  const allowed = classWhitelist?.[tier];
  if (Array.isArray(allowed)) {
    const allowedSet = new Set(allowed);
    for (const pl of placements) {
      const cat = catalogById.get(pl.id) || {};
      const raceClass = cat.race_class ?? pl.race_class ?? null;
      if (raceClass != null && !allowedSet.has(raceClass)) {
        violations.push(`tier ${tier}: race ${pl.id} (${cat.name ?? "?"}) has class "${raceClass}" outside whitelist [${allowed.join(", ")}] (#2276)`);
      }
    }
  }

  // #2276 invariant 2: cross-tier dedup — samme løbsnavn må ikke optræde i to tiers i
  // samme sæson. usedRaceNamesBeforeTier = navne allerede brugt af HØJERE tiers i samme plan.
  for (const pl of placements) {
    const cat = catalogById.get(pl.id) || {};
    const name = cat.name ?? pl.name ?? null;
    if (name != null && usedRaceNamesBeforeTier.has(name)) {
      violations.push(`tier ${tier}: race name "${name}" (${pl.id}) already used in a higher tier this season (#2276 cross-tier dedup)`);
    }
  }

  // #4075 invariant 4: within-tier dedup — samme løbsnavn må heller ikke optræde to gange
  // i SAMME tier. Rod-årsag 20/8: kataloget indeholdt både gamle og nye versioner af de 3
  // GT'er (external_id ændrede sig ved seed uden --prune), og selektionen valgte begge —
  // alle 3 GT'er lå dobbelt i D1's live S3-kalender.
  const namesSeenInTier = new Map();
  for (const pl of placements) {
    const cat = catalogById.get(pl.id) || {};
    const name = cat.name ?? pl.name ?? null;
    if (name == null) continue;
    if (namesSeenInTier.has(name)) {
      violations.push(`tier ${tier}: race name "${name}" selected twice in the same tier (${namesSeenInTier.get(name)} + ${pl.id}) (#4075 within-tier dedup)`);
    } else {
      namesSeenInTier.set(name, pl.id);
    }
  }

  // #4075/#4176 invariant 6: et MONUMENT har sin egen, EKSKLUSIVE løbsdag (ejer-låst 21/8)
  // — ingen modløb på samme game_day, så alle ryttere kan stille op. Kalender-DATOEN deles
  // fortsat: de øvrige løb ligger i datoens andre tidsslots. Pakkeren bygger reglen ind
  // (layoutStream, B2), men indtil nu var det kun pakkerens egen hensigt: #4161-akse-
  // reparationen udledte game_day af datoerne alene og klappede D1's fem monumenter sammen
  // med naboløbene i live S3. Reglen gates nu på alle tre niveauer (CI, denne preflight,
  // verify-invariants mod prod).
  // #4236 (ejer-beslutning 25/8): monument-eksklusiviteten er OPHAEVET, og gaten er derfor
  // fjernet her. Reglen sagde at et monument ejer sin loebsdag alene, saa alle ryttere kunne
  // stille op. Den holdt op med at levere da #4217 gjorde bindingen spaend-baseret 24 timer
  // foer: rytteren er bundet hele etapeloebets spaend, ogsaa henover monumentets loebsdag.
  // Maalt mod prod: 0 delte ryttere i alle 9 monument/etapeloeb-kombinationer - gevinsten
  // var vaek. Prisen blev betalt alligevel: det eksklusive indskud rev hul i loebsdagene hos
  // fem D1-etapeloeb og var eneste aarsag til at kronologi-reglen var brudt.
  //
  // Det der stadig gaelder for monumenter - at de ligger spredt over saesonen - maales i
  // raceCalendarLanePackerInvariants.test.js. Se CALENDAR_RULES.md §4.

  // #4075 invariant 5: GT-klasser SKAL bære grand_tour-arketypen — ellers genereres deres
  // etapeprofiler som almindelige etapeløb (ingen åbnings-ITT, ingen GT-finale-regel).
  // Rod-årsag 20/8: race_pool_archetypes.json pegede på de GAMLE external_ids, så de nye
  // korte GT-rækker stod med terrain_archetype=NULL i prod.
  for (const pl of placements) {
    const cat = catalogById.get(pl.id) || {};
    const raceClass = cat.race_class ?? pl.race_class ?? null;
    if ((raceClass === "TourFrance" || raceClass === "GiroVuelta") && cat.terrain_archetype !== "grand_tour") {
      violations.push(`tier ${tier}: race ${pl.id} (${cat.name ?? "?"}) has class "${raceClass}" but terrain_archetype "${cat.terrain_archetype ?? "NULL"}" — grand tours must carry the grand_tour archetype (#4075)`);
    }
  }

  return violations;
}

// #2276 invariant 3: alle puljer i en division skal få IDENTISK kalender (navn, game_day,
// stages)-signatur. Ren assertion-helper — kastes af buildTierMaterializationPlan hvis en
// tier-plans puljer nogensinde afviger (defense-in-depth: poolPlans deles i dag fra samme
// `packed.placements`, så dette bør altid holde — regressions-fanger).
export function detectPoolSignatureMismatch({ tier, pools = [] } = {}) {
  if (pools.length < 2) return [];
  const signatureOf = (pool) => pool.raceRows
    .map((r) => `${r.pool_race_id}:${r.name}:${r.game_day_start}:${r.stages}`)
    .sort()
    .join("|");
  const base = signatureOf(pools[0]);
  const violations = [];
  for (const pool of pools.slice(1)) {
    if (signatureOf(pool) !== base) {
      violations.push(`tier ${tier}: pool ${pool.leagueDivisionId} calendar signature diverges from pool ${pools[0].leagueDivisionId} (#2276 identical-pools invariant)`);
    }
  }
  return violations;
}

/**
 * #5644 (Y5): EN trups tier-plan (u23/junior). Samme form som seniorens tierPlans-post, saa
 * materializeTierCalendars' skrive-sti, dry-run-rapporten og gates virker uaendret. Alle
 * truppens puljer i tieren faar den SAMME kalender (spec 2026-09-15 §4.2 + #2276's
 * identiske-puljer-invariant): i S4 er det ca. 9 grupper i tier 1 pr. trup (ejer 24/9), og
 * de deler eet katalog-udsnit og een plan — ikke en kalender pr. gruppe.
 */
function buildSquadTierPlan({
  tier, tierPools, squad, squadCfg, catalog, catalogById, from, realDays, raceDayTarget, seed,
  usedRaceNamesBeforeTier, seasonFractionOf, seasonTransitionAt, previousSeasonLastStageAtByTier, lastRaceDay,
  usedRaceIds, usedRaceNamesRunning, miniEditionAnchors = null, seasonNumber = null,
}) {
  const packed = miniEditionAnchors
    ? packMiniEditionCalendar({ squad, anchors: miniEditionAnchors, miniCatalog: catalog, from, days: realDays, seasonLastRaceDay: lastRaceDay, seasonNumber })
    : packSquadCalendar({
      squad, catalog, days: realDays, racesPerWeek: squadCfg.racesPerWeek, maxRacingDayShare: squadCfg.maxRacingDayShare,
      raceDayTarget, seed, usedNames: usedRaceNamesBeforeTier, seasonFractionOf,
    });
  for (const id of packed.selectedIds) {
    usedRaceIds.add(id);
    const name = catalogById.get(id)?.name;
    if (name != null) usedRaceNamesRunning.add(name);
  }

  // #5592: samme planlaegningsvindue som senioren (foerste etape mindst 24 t efter skiftet,
  // sidste loebsdag slutter kl. 15) — men paa truppens ene etape-tid (SQUAD_CALENDAR.stageSlot).
  const planningNotBefore = resolveSeasonStartNotBefore({
    from, seasonTransitionAt, previousSeasonLastStageAt: previousSeasonLastStageAtByTier?.[tier] ?? null,
  });
  const squadSlots = { [tier]: [squadCfg.stageSlot] };
  const slotsByDate = new Map();
  const slotsForDate = (localDate) => {
    if (!slotsByDate.has(localDate)) {
      // #6667 (#5893): egen starttid, aldrig inden for en halv time af seniorens foerste etape.
      const otherSquadSlots = Object.entries(SQUAD_CALENDAR).filter(([s]) => s !== squad).map(([, c]) => c.stageSlot);
      slotsByDate.set(localDate, squadSlotsForDate({ squad, tier, localDate, squadSlots: squadSlots[tier], otherSquadSlots, notBefore: planningNotBefore, seasonLastRaceDay: lastRaceDay }));
    }
    return slotsByDate.get(localDate);
  };
  const { raceUpdates, stageRows } = buildScheduleRows({ placements: packed.placements, from, slots: "slotsForDate" in packed ? packed.slotsForDate : slotsForDate });
  const planningWindows = measurePlanningWindows(stageRows);
  const scheduledForById = new Map(raceUpdates.map((u) => [u.id, u.scheduled_for]));

  const poolPlans = tierPools.slice().sort((a, b) => a.id - b.id).map((pool) => ({
    leagueDivisionId: pool.id, tier,
    raceRows: packed.placements.map((pl) => {
      const cat = catalogById.get(pl.id) || {};
      return {
        pool_race_id: pl.id,
        name: cat.name ?? null,
        race_class: cat.race_class ?? pl.race_class ?? null,
        race_type: cat.race_type ?? (pl.type === "single" ? "single" : "stage_race"),
        stages: pl.stages,
        game_day_start: pl.startRealDay,
        scheduled_for: scheduledForById.get(pl.id) ?? null,
      };
    }),
    stageRows: stageRows.map((s) => ({ pool_race_id: s.race_id, stage_number: s.stage_number, scheduled_at: s.scheduled_at, game_day: s.game_day })),
  }));

  // #9164: maalt paa de faerdige raekker, ikke paa pakkerens egne tal.
  const measured = measureYouthCalendar(poolPlans[0]);
  const calendarViolations = [
    ...packed.violations,
    // Hver gruppe doemmes for sig: et brud i én gruppe stopper, foer noget skrives.
    ...new Set(poolPlans.flatMap((pool) => detectYouthProgramViolations({
      squad, seasonNumber, raceRows: pool.raceRows, stageRows: pool.stageRows,
      externalIdOf: (id) => catalogById.get(id)?.external_id ?? null,
    }))),
    // Ingen klasse-kaskade for en trup: kataloget ER truppens (race_pool.squad), og alle
    // truppens grupper ligger i samme tier. Navne-dedup'en gaelder stadig inden for truppen.
    ...detectCalendarViolations({ tier, placements: packed.placements, catalogById, classWhitelist: {}, usedRaceNamesBeforeTier }),
    ...detectPoolSignatureMismatch({ tier, pools: poolPlans }),
    ...detectPlanningWindowViolations({ tier, stageRows, notBefore: planningNotBefore, seasonLastRaceDay: lastRaceDay }),
  ];

  return {
    tier, squad, quota: packed.totalGameDays, density: 1, realDays, overlapCap: squadCfg.overlapCap, calendarViolations,
    totalGameDays: packed.totalGameDays, quotaHit: true, shortfall: 0,
    raceCount: packed.raceCount,
    // #5644: truppens taethed, som den gates (loeb der STARTER pr. uge) + datoer med en etape.
    weeklyRaceStarts: packed.weeklyStarts,
    racingDates: packed.racingDates,
    racesPerWeek: squadCfg.racesPerWeek,
    load: null, emptyDays: realDays - packed.racingDates, underfilledDays: 0,
    overlapDays: measured.overlapDays, maxOverlap: measured.maxOverlap, overlapHistogram: null,
    youthCalendar: measured,
    timelineLength: packed.timelineLength,
    raceDayTarget: raceDayTarget != null ? Number(raceDayTarget) : null,
    raceDayAxisLength: packed.timelineLength,
    naturalRaceDays: packed.naturalRaceDays,
    raceDayDeficit: 0,
    trainingGameDays: packed.trainingGameDays,
    trainingGameDayRealDays: packed.dateOfTrainingGameDay,
    trainingGameDayCount: packed.trainingGameDays.length,
    restDayGameDayCount: 0,
    raceDayPaddingHeld: true,
    freeAxisPositions: 0,
    longestDateStreakWithoutTraining: null,
    raceDaysPerDate: packed.raceDaysPerDate,
    trainingDaysInsideStageRaceSpans: 0,
    raceDayPerDateDeviations: [],
    straddleGameDays: 0,
    gtRealDaySeparationViolations: [],
    daysWithoutDecision: [], daysWithoutDecisionCount: 0,
    monuments: null, monumentRulesHeld: true, solveAttempts: [],
    unplacedStages: 0, unplacedSingles: 0,
    planningWindow: {
      notBefore: planningNotBefore ? planningNotBefore.toISOString() : null,
      firstStageAt: planningWindows.firstStageAt,
      seasonLastRaceDay: lastRaceDay,
      lastStageAt: planningWindows.lastStageAt,
    },
    chronologyRaces: [],
    grandTourRestDays: [],
    pools: poolPlans,
  };
}

/**
 * #9431: divisionens løb, inkl. terræntrinnet (Division 2-4, fra S7). Før S7, i Division 1 og for
 * trupperne er det præcis selectTierRaceSet.
 *
 * UDSNIT: en pulje der vågner midt i sæsonen, har en mindre kvote. Den vælger da blandt de løb
 * divisionen kører i en hel sæson, så den får samme løb som sine søsterpuljer. Kvoten er stadig
 * hård: går de løb ikke præcist op i den, fyldes resten fra kataloget. Målene er andele af en hel
 * sæson og dømmes derfor kun på den hele kvote.
 *
 * @param {{ tier: number, quota: number, seasonQuota: number, seasonNumber: number|null, selectArgs: any, coverage?: any }} args
 */
function selectTierRaces({ tier, quota, seasonQuota, seasonNumber, selectArgs, coverage = {} }) {
  if (tier === 1 || !s7CalendarRulesApply(seasonNumber)) {
    return { sel: selectTierRaceSet({ ...selectArgs, quota }), terrainSwaps: null, terrainViolations: [] };
  }
  const full = selectTierRaceSet({ ...selectArgs, quota: Math.max(quota, seasonQuota) });
  const planner = makeTierTerrainPlanner({ tier, seasonNumber: /** @type {number} */ (seasonNumber), classStageLengthBand: selectArgs.classStageLengthBand, ...coverage });
  const { swaps, violations, ...races } = rebalanceTierTerrain({
    selection: full, ...selectArgs, typeLimits: /** @type {any} */ (TIER_IDENTITY_DISTRIBUTION)[tier], ...planner,
  });
  if (quota >= seasonQuota) {
    return {
      sel: { ...full, ...races, stageGameDays: races.stageRaces.reduce((n, r) => n + r.stages, 0) },
      terrainSwaps: swaps,
      terrainViolations: violations.map((v) => `terrain targets cannot be met with this race catalogue, even after ${swaps.length} swaps — ${v} (#9431)`),
    };
  }
  const seasonIds = new Set([...races.stageRaces, ...races.oneDayRaces].map((r) => r.id));
  const sel = selectTierRaceSet({ ...selectArgs, quota, catalog: selectArgs.catalog.filter((/** @type {any} */ c) => seasonIds.has(c.id)) });
  if (sel.quotaHit) return { sel, terrainSwaps: swaps, terrainViolations: [], seasonIds };
  const names = new Set([...sel.stageRaces, ...sel.oneDayRaces].map((r) => r.name));
  const ids = new Set([...sel.stageRaces, ...sel.oneDayRaces].map((r) => r.id));
  const rest = selectTierRaceSet({
    ...selectArgs, quota: sel.shortfall, archetypeReservations: null, oneDayShareTarget: null,
    catalog: selectArgs.catalog.filter((/** @type {any} */ c) => !ids.has(c.id) && (c.name == null || !names.has(c.name))),
  });
  return {
    sel: {
      ...sel, stageRaces: [...sel.stageRaces, ...rest.stageRaces], oneDayRaces: [...sel.oneDayRaces, ...rest.oneDayRaces],
      stageGameDays: sel.stageGameDays + rest.stageGameDays, totalGameDays: sel.totalGameDays + rest.totalGameDays,
      quotaHit: rest.quotaHit, shortfall: rest.shortfall,
    },
    terrainSwaps: swaps, terrainViolations: [], seasonIds,
  };
}

/**
 * @param {{ pools, catalog, from?, realDays?, quotas?, density?, slots?, baseSeed?, seasonNumber?, miniEditionAnchors? }} args
 * @returns {{ tierPlans: Array<object> }}
 */
export function buildTierMaterializationPlan({
  pools = [],
  catalog = [],
  from = new Date(),
  realDays = DEFAULT_CALENDAR_REAL_DAYS,
  // #5658: null = density × realDays (tierGameDayQuotasFor). En eksplicit tabel bruges
  // uændret, også hvis den kun har ét tier (manglende tiers får kvote 0, som før).
  quotas = null,
  density = TIER_DENSITY,
  overlapCaps = TIER_OVERLAP_CAP,
  slots = TIER_STAGE_SLOTS,
  baseSeed = FIXED_CALENDAR_SEED,
  forceTiers = [],
  // #4845 (ejer 6/9): faelles antal loebsdage pr. saeson i ALLE divisioner. null = uaendret
  // adfaerd (antallet er et soegeresultat pr. division, som foer #4845).
  // #5267: maalet naas som EFTERBEHANDLING — den naturlige pakning beholdes, og de
  // manglende loebsdage lae­gges som rene traeningsdage paa de positioner hvor intet loeb
  // er i gang. Maalet flytter derfor ikke laengere et eneste loeb.
  raceDayTarget = null,
  raceTypeSpreadEnabled = true,
  classWhitelist = TIER_CLASS_WHITELIST,
  // #3327/#3328 (2026-08-04): data-drevne dækningsmål — se tierCalendarGuarantees.js.
  // Sendes videre til selectTierRaceSet, som selv falder tilbage til FØR-#3327-adfærd
  // hvis en tier's oneDayShareTarget er null/undefined eller classStageLengthBand=null —
  // bagudkompatibelt for kald der eksplicit overstyrer dem (fx ældre test-fixtures).
  oneDayShareTargets = TIER_ONE_DAY_SHARE_TARGET,
  classStageLengthBand = CLASS_STAGE_LENGTH_BAND,
  priorityArchetypes = SCARCE_TERRAIN_ARCHETYPES,
  archetypeReservations = TIER_ARCHETYPE_RESERVATIONS,
  // #2276: navne allerede brugt af ANDRE tiers før dette kald (fx allerede-materialiserede
  // races i DB for tier 1-3, når tier 4 aktiveres i et separat reconcile-kald der ikke ser
  // de andre tiers' selection i hukommelsen). Seedes af materializeTierCalendars.
  usedRaceNames = new Set(),
  // #5592 sæsonskifte-reglen: første etape mindst 24 timer efter sæsonskiftet.
  // undefined = konventionen (aftenen før første kalenderdag kl. 17); null = slået fra
  // (en pulje der aktiveres midt i sæsonen, §2e); en værdi = det faktiske sæsonskifte.
  seasonTransitionAt = undefined,
  // #5592: divisionens sidste etape i forrige sæson ({ [tier]: ISO }), så første etape også
  // ligger mindst 24 t efter den (spillerteksten lover 24 t fra den gamle sæsons sidste løb).
  // null = ukendt (kun sæsonskiftet tæller).
  previousSeasonLastStageAtByTier = null,
  // #5592: sæsonens SIDSTE løbsdag (dansk dato "YYYY-MM-DD"), der slutter kl. 15 så skiftet
  // kan ske tidligt. undefined = kalenderens sidste dato (from + realDays, lastCalendarDay);
  // null = slået fra; en dato = eksplicit (buildSeasonCalendar sender §2-vinduets sidste dag).
  seasonLastRaceDay = undefined,
  // #5644 (Y5): hvilken trups kalender. "senior" = den eksisterende division-kalender
  // (bit-identisk). "u23"/"junior" = truppens egen, med SQUAD_CALENDAR's taethed og
  // packSquadCalendar i stedet for selectTierRaceSet + packLaneCalendar. Alle truppens
  // puljer i samme tier deler EEN kalender (samme fan-out som senioren, #2276).
  // #5841: saesonens nummer - S6-placeringsreglerne gaelder kun fra S6. null = de gamle regler.
  seasonNumber = null,
  squad = "senior",
  // #7471: seniorens D1-ankre; sat = truppens kalender er mini-udgaverne (youthMiniEditions7471.js).
  miniEditionAnchors = null,
  // #9431: dæknings-gulvene terræntrinnet dømmer efter ({ oneDayShareMin, terrainFamilyMin, mountainFreeMin }).
  terrainCoverage = {},
} = {}) {
  assertCalendarSquad(squad);
  const squadCfg = squad === "senior" ? null : SQUAD_CALENDAR[squad];
  const catalogById = new Map(catalog.map((c) => [c.id, c]));
  const lastRaceDay = seasonLastRaceDay === undefined ? lastCalendarDay(from, realDays) : seasonLastRaceDay;
  const forced = new Set(forceTiers);

  // #3469: sæson-spændet beregnes ÉN GANG af det FULDE katalog (før tier-filtrering/dedup),
  // så seasonFraction-normaliseringen er ens på tværs af tiers (jf. computeSeasonSpan-
  // kontrakten i seasonPhaseProfiles.js). Løb uden parsebar date_text får fraction=null —
  // packLaneCalendar falder tilbage til sin fraction-frie algoritme for enhver liste der
  // indeholder ét eller flere sådanne løb (bit-identisk med før #3469).
  const seasonSpan = computeSeasonSpan(catalog);
  const seasonFractionOf = (raceId) => {
    const cat = catalogById.get(raceId);
    const parsed = cat ? parseRaceDateText(cat.date_text) : null;
    return parsed ? seasonFraction(parsed.startDoy, seasonSpan) : null;
  };
  const withSeasonFraction = (races) => races.map((r) => ({ ...r, seasonFraction: seasonFractionOf(r.id) }));

  // #3470: hviledags-antal pr. GT (≥15 etaper), udledt af SAMME date_text-kilde som
  // seasonFraction. 0 for alt der ikke er en GT eller mangler date_text — harmløst felt
  // på ikke-GT'er, og packLaneCalendar bruger det KUN i STREAM's fase-ankrede GT-gren
  // (bit-identisk uden). Rører ALDRIG hvilke løb der er valgt (kun rækkefølge/placering).
  const grandTourRestDaysOf = (raceId) => {
    const cat = catalogById.get(raceId);
    return cat ? grandTourRestDayCount({ dateText: cat.date_text, stages: cat.stages }) : 0;
  };
  const withGrandTourRestDays = (races) => races.map((r) => ({ ...r, restDays: grandTourRestDaysOf(r.id) }));

  const liveByTier = new Map();
  for (const p of pools) {
    // #5644: en pensioneret pulje faar ALDRIG en kalender — heller ikke via forceTiers.
    const retired = p.retiredAt != null || p.retired_at != null;
    if (retired) continue;
    if (!poolHasCalendar(p.tier, p.realManagerCount, { squad: p.squad ?? squad }) && !forced.has(p.tier)) continue;
    if (!liveByTier.has(p.tier)) liveByTier.set(p.tier, []);
    liveByTier.get(p.tier).push(p);
  }

  // #3469 (ejer-fund 8/8, klasse-bevidst — runde 6): forudberegn, pr. arketype, den
  // SORTEREDE liste af tiers der reserverer den (want > 0) — bruges nedenfor til (a) at
  // afgøre om DENNE tier er den SIDSTE til at reservere en given arketype (intet
  // nedstrøms at beskytte, fri walk) og (b) hvilke KLASSER der skal beskyttes for den
  // (kun klasser en senere reserverende tier faktisk kan vælge fra — se
  // selectTierRaceSet's downstreamProtectedArchetypes-docstring for rod-årsagen: D2
  // sultede D4's cobbled_tour; en første, klasse-BLIND udgave af fixet ville have beskåret
  // D1/D2's egen OWTB/OWTC/Monuments-brosten for at beskytte D3's urelaterede
  // ProSeries/Class1-forsyning).
  const reservationTiersByArchetype = new Map();
  for (const [tierKey, cfg] of Object.entries(archetypeReservations ?? {})) {
    const t = Number(tierKey);
    if (!Number.isFinite(t)) continue;
    for (const [arch, want] of Object.entries(cfg ?? {})) {
      if (Math.max(0, Number(want) || 0) <= 0) continue;
      if (!reservationTiersByArchetype.has(arch)) reservationTiersByArchetype.set(arch, []);
      reservationTiersByArchetype.get(arch).push(t);
    }
  }
  for (const arr of reservationTiersByArchetype.values()) arr.sort((a, b) => a - b);

  // Cross-tier dedup: øverste tier vælger først (de største løb), lavere fra resten.
  // usedRaceIds/usedRaceNamesRunning seedes med input (fx allerede-materialiserede tiers i DB)
  // så et enkelt-tier-kald (reconcilePoolCalendarOnActivation) ikke kan gense en navn/id der
  // allerede kører i en anden tier den samme sæson (#2276).
  const usedRaceIds = new Set();
  const usedRaceNamesRunning = new Set(usedRaceNames);
  // #5658: auto-stien sender ingen kvote-tabel. Den afledes da af tætheden og vinduet.
  const effectiveQuotas = quotas ?? tierGameDayQuotasFor(realDays, density);
  const tierPlans = [];
  for (const [tier, tierPools] of [...liveByTier.entries()].sort((a, b) => a[0] - b[0])) {
    let availableCatalog = usedRaceIds.size ? catalog.filter((c) => !usedRaceIds.has(c.id)) : catalog;
    if (usedRaceNamesRunning.size) {
      availableCatalog = availableCatalog.filter((c) => !usedRaceNamesRunning.has(c.name));
    }
    const quota = effectiveQuotas[tier] ?? 0;
    const dens = density[tier] ?? 1;
    const cap = overlapCaps[tier] ?? 2;
    const usedRaceNamesBeforeTier = new Set(usedRaceNamesRunning);

    // #2251: GT'er (≥15 etaper) er KUN tilladt i tier 1 (spec'ens GT-rygrad).
    // #2276: klasse-whitelist pr. tier (Monuments/GrandTour/OtherWorldTourA kun tier 1).
    // #3327: oneDayShareTarget styrer endagsløb/etapeløb-mixet mod tierens data-mål.
    // #3328: classStageLengthBand ekskluderer etapeløb uden for klassens etapeantal-bånd.
    // priorityArchetypes giver knappe specialist-arketyper (brosten/ITT/mountain-free)
    // forrang ved uafgjort prestige+størrelse.
    // #3469 (klasse-bevidst udgave, ejer-fund runde 6): arketyper hvor en SENERE tier
    // (højere tier-nummer) reserverer dem — kun DISSE må ikke dobbelt-dyppes af DENNE
    // tiers almindelige walk ud over hvad SENERE tier(s) selv skal bruge. VIGTIGT: dette
    // gælder UANSET om denne tier selv har en reservation for arketypen (rettet 8/8, runde
    // 6 — v1's `tiersList.includes(tier)`-guard fejlede stille for D3's cobbled_classic:
    // KUN tier 3 reserverer den, så tier 1/2 (som slet ikke selv reserverer den) fik ALDRIG
    // en beskyttelses-post og forblev fuldstændig ubegrænsede). PR. ARKETYPE begrænses
    // beskyttelsen til klasserne de(n) SENERE tier(s) reelt kan vælge fra (unionen af
    // deres class-whitelists) — ikke arketypen som helhed. Rod-årsag for klasse-skelnen:
    // uden den ville D1/D2's EGEN brostens-komposition (OWTB/OWTC/Monuments — klasser D3
    // slet ikke kan vælge fra) blive beskåret for at beskytte D3's ProSeries/Class1-
    // forsyning, som D1/D2 aldrig rørte ved i første omgang.
    const downstreamProtectedArchetypes = {};
    for (const [arch, tiersList] of reservationTiersByArchetype.entries()) {
      const laterTiers = tiersList.filter((t) => t > tier);
      if (!laterTiers.length) continue; // ingen SENERE tier reserverer denne arketype — intet at beskytte
      let unionClasses = new Set();
      let unrestricted = false;
      for (const t2 of laterTiers) {
        const wl = classWhitelist?.[t2];
        if (!Array.isArray(wl)) { unrestricted = true; break; } // en senere klasse-ubegrænset tier → beskyt alle klasser
        for (const c of wl) unionClasses.add(c);
      }
      downstreamProtectedArchetypes[arch] = unrestricted ? null : [...unionClasses];
    }

    // #5644 (Y5): en trups kalender springer seniorens udvalg + pakker over — se
    // squadCalendarPacker.js for hvorfor. Resten af planen (tider, fan-out, gates) er faelles.
    if (squadCfg) {
      tierPlans.push(buildSquadTierPlan({
        tier, tierPools, squad, squadCfg, catalog: availableCatalog, catalogById, from, realDays,
        raceDayTarget, seed: (baseSeed ^ tier) >>> 0, usedRaceNamesBeforeTier, seasonFractionOf,
        seasonTransitionAt, previousSeasonLastStageAtByTier, lastRaceDay,
        usedRaceIds, usedRaceNamesRunning, miniEditionAnchors, seasonNumber,
      }));
      continue;
    }

    const { sel, terrainSwaps, terrainViolations, seasonIds = null } = selectTierRaces({
      tier, quota, seasonQuota: dens * RACE_DATES_WITH_SUNDAY_TRANSITION, seasonNumber, coverage: terrainCoverage,
      selectArgs: {
        catalog: availableCatalog, seed: (baseSeed ^ tier) >>> 0,
        allowGrandTours: tier === 1, allowedClasses: classWhitelist?.[tier] ?? null,
        classStageLengthBand, oneDayShareTarget: oneDayShareTargets?.[tier] ?? null, priorityArchetypes,
        archetypeReservations: archetypeReservations?.[tier] ?? null,
        downstreamProtectedArchetypes,
      },
    });
    for (const r of sel.stageRaces) { usedRaceIds.add(r.id); if (r.name != null) usedRaceNamesRunning.add(r.name); }
    for (const r of sel.oneDayRaces) { usedRaceIds.add(r.id); if (r.name != null) usedRaceNamesRunning.add(r.name); }

    // #3469/#3470: berig FØRST NU (umiddelbart før packing) — usedRaceIds/usedRaceNamesRunning
    // ovenfor arbejder stadig på de urørte sel.*-arrays, selectionen selv rører #3469/#3470 aldrig.
    // restDays er kun meningsfuld på stageRaces (kun etapeløb kan være GT'er), men beriges
    // harmløst med 0 på oneDayRaces også for et ensartet enrich-mønster.
    const enrichedStageRaces = withGrandTourRestDays(withSeasonFraction(sel.stageRaces));
    // #3546 F: brostens-endagsløbenes (cobbled_classic) fraction omformes til to vinduer
    // (tidligt + sent i sæsonen) i stedet for deres rå, monotont-faldende date_text-
    // fordeling: se reshapeCobblesFractionToTwoWindows' docstring. isCobbles kigger op i
    // catalogById (denne funktions egen scope), så den rene shaping-funktion i
    // raceCalendarLanePacker.js forbliver katalog-uafhængig.
    //
    // #4203 (3/9): MONUMENTER er undtaget. To af katalogets cobbled_classic er monumenter
    // (De Vlaamse Ronde 5/4 og L'Enfer du Nord 12/4), og omformningen skubbede dem ud i
    // det SENE vindue (0,75-0,90). Det braekkede monument-kronologien: La Doyenne des
    // Ardennes (26/4) laa foer begge i den pakkede kalender, altsaa Liege foer Ronde og
    // Roubaix. #3546 F's rod-aarsag var brostens-FORSYNINGENS monotone fald hen over
    // saesonen (29->24->18->8 pr. uge); de to monumenter er ikke forsyning, de er
    // saesonens faste holdepunkter, og deres plads i kalenderen er selve pointen.
    const isCobbledClassic = (r) => catalogById.get(r.id)?.terrain_archetype === "cobbled_classic"
      && r.race_class !== "Monuments";
    const enrichedOneDayRaces = reshapeCobblesFractionToTwoWindows(withSeasonFraction(sel.oneDayRaces), isCobbledClassic);
    const packArgs = {
      stageRaces: enrichedStageRaces, oneDayRaces: enrichedOneDayRaces,
      density: dens, days: realDays, overlapCap: cap, spineMinStages: GRAND_TOUR_MIN_STAGES,
    };
    // #5267: EEN pakning. Foer #5267 pakkede vi to gange - foerst naturligt for at MAALE
    // aksen, saa igen med maalet som binding - fordi maalet aendrede selve soegningen.
    // Det goer det ikke laengere: soegningen finder den naturlige pakning, og
    // traeningsdagene lae­gges ovenpaa uden at flytte et loeb. Det naturlige antal
    // loebsdage kommer nu fra pakkeren selv (`naturalRaceDays`).
    const packed = packLaneCalendar({
      ...packArgs, raceDayTarget: raceDayTarget != null ? Number(raceDayTarget) : 0,
      raceTypeSpreadEnabled, placementRules: calendarPlacementRulesForSeason(seasonNumber, tier),
    });
    const naturalRaceDays = packed.naturalRaceDays ?? packed.timelineLength ?? 0;
    const raceDayDeficit = raceDayTarget != null ? Math.max(0, Number(raceDayTarget) - naturalRaceDays) : 0;
    // #5592: etape-tiderne pr. DATO fra den ene kilde (slotsFor). Kun de to dage omkring
    // sæsonskiftet afviger fra TIER_STAGE_SLOTS: sæsonens sidste løbsdag slutter kl. 15, og
    // sæsonens første dag starter tidligst 24 timer efter sæsonskiftet. Alle andre dage,
    // også søndage og mandage, er uændrede. Kun klokkeslættet flytter sig — dato, bane og
    // game_day er urørte.
    const planningNotBefore = resolveSeasonStartNotBefore({
      from, seasonTransitionAt, previousSeasonLastStageAt: previousSeasonLastStageAtByTier?.[tier] ?? null,
    });
    const slotsByDate = new Map();
    const slotsForDate = (localDate) => {
      if (!slotsByDate.has(localDate)) {
        slotsByDate.set(localDate, slotsFor(tier, localDate, { slots, notBefore: planningNotBefore, seasonLastRaceDay: lastRaceDay }));
      }
      return slotsByDate.get(localDate);
    };
    const { raceUpdates, stageRows } = buildScheduleRows({ placements: packed.placements, from, slots: slotsForDate });
    const planningWindows = measurePlanningWindows(stageRows);

    const scheduledForById = new Map(raceUpdates.map((u) => [u.id, u.scheduled_for]));
    // game_day_start = løbets første IRL-dag (real_day), IKKE binding-nøglen (game_day).
    const gameDayStartById = new Map();
    for (const pl of packed.placements) gameDayStartById.set(pl.id, Math.min(...pl.stagesPlaced.map((s) => s.real_day)));

    // #3469: fractionByRaceId + chronologyRaces — REN rapporterings-data til
    // calendarCompositionScorecard.js' "Kronologi"-sektion (fase-tabel + klumpning).
    // Rører aldrig apply-stien; billigt at beregne (samme størrelsesorden som packed.load).
    const fractionByRaceId = new Map([...enrichedStageRaces, ...enrichedOneDayRaces].map((r) => [r.id, r.seasonFraction]));
    const chronologyRaces = packed.placements.map((pl) => {
      const cat = catalogById.get(pl.id) || {};
      return {
        id: pl.id,
        race_class: cat.race_class ?? pl.race_class ?? null,
        terrain_archetype: cat.terrain_archetype ?? null,
        stages: pl.stages,
        game_day_start: gameDayStartById.get(pl.id),
        real_day_end: Math.max(...pl.stagesPlaced.map((s) => s.real_day)), // #3472 v3: til GT-real-day-spredning i rapportering
        seasonFraction: fractionByRaceId.get(pl.id) ?? null,
      };
    });

    const poolPlans = tierPools.slice().sort((a, b) => a.id - b.id).map((pool) => {
      const raceRows = packed.placements.map((pl) => {
        const cat = catalogById.get(pl.id) || {};
        return {
          pool_race_id: pl.id,
          name: cat.name ?? null,
          race_class: cat.race_class ?? pl.race_class ?? null,
          race_type: cat.race_type ?? (pl.type === "single" ? "single" : "stage_race"),
          stages: pl.stages,
          game_day_start: gameDayStartById.get(pl.id),
          scheduled_for: scheduledForById.get(pl.id) ?? null,
        };
      });
      const poolStageRows = stageRows.map((s) => ({ pool_race_id: s.race_id, stage_number: s.stage_number, scheduled_at: s.scheduled_at, game_day: s.game_day }));
      return { leagueDivisionId: pool.id, tier, raceRows, stageRows: poolStageRows };
    });

    const calendarViolations = [
      ...terrainViolations.map((v) => `tier ${tier}: ${v}`),
      ...detectCalendarViolations({ tier, placements: packed.placements, catalogById, classWhitelist, usedRaceNamesBeforeTier }),
      ...detectPoolSignatureMismatch({ tier, pools: poolPlans }),
      // #5592: første etape mindst 24 timer efter sæsonskiftet, sidste løbsdag slutter
      // kl. 15. Hårdt krav uden override, målt på de tider der faktisk ville blive skrevet.
      ...detectPlanningWindowViolations({ tier, stageRows, notBefore: planningNotBefore, seasonLastRaceDay: lastRaceDay }),
      // #5841: S6-placeringsreglerne (monumenter, sæsonens afslutning, etapeløb vs. GT, overlap-bånd).
      ...detectSeasonPlacementRuleViolations({ tier, rules: calendarPlacementRulesForSeason(seasonNumber, tier), raceRows: poolPlans[0]?.raceRows ?? [], stageRows: poolPlans[0]?.stageRows ?? [], realOrderByPoolRace: new Map(chronologyRaces.map((r) => [r.id, r.seasonFraction])) }),
    ];

    tierPlans.push({
      tier, quota, density: dens, realDays, overlapCap: cap, calendarViolations,
      ...(terrainSwaps ? { terrainSwaps } : {}), // #9431: kun fra S7
      // #9431: et udsnit bærer hele sæsonens løb med, så puljens ruter trækkes præcis som søsterpuljernes.
      ...(seasonIds ? { seasonRaceRows: availableCatalog.filter((c) => seasonIds.has(c.id)).map((c) => ({ pool_race_id: c.id, name: c.name ?? null, race_class: c.race_class, race_type: c.race_type, stages: c.stages })) } : {}),
      totalGameDays: sel.totalGameDays, quotaHit: sel.quotaHit, shortfall: sel.shortfall,
      raceCount: packed.placements.length,
      load: packed.load, emptyDays: packed.emptyDays, underfilledDays: packed.underfilledDays,
      overlapDays: packed.overlapDays, maxOverlap: packed.maxOverlap,
      overlapHistogram: packed.overlapHistogram, timelineLength: packed.timelineLength,
      // #4845: loebsdags-aksen pr. division — maalet, det naturlige antal, og hvad de
      // tomme loebsdage er. `raceDayTarget` er null naar reglen ikke er slaaet til.
      raceDayTarget: raceDayTarget != null ? Number(raceDayTarget) : null,
      raceDayAxisLength: packed.timelineLength ?? 0,
      naturalRaceDays,
      raceDayDeficit,
      trainingGameDays: packed.trainingGameDays ?? [],
      // Kalenderdagen (real_day-indeks) hver traeningsdag hoerer til — en tom loebsdag har
      // ingen raekke i stageRows, saa dens dato kan IKKE udledes af naboerne (§0's akse-
      // faelde: den ville lande paa nabo-datoens baand).
      trainingGameDayRealDays: packed.dateOfTrainingGameDay ?? [],
      trainingGameDayCount: (packed.trainingGameDays ?? []).length,
      restDayGameDayCount: (packed.restDayGameDays ?? []).length,
      // Doemmer paa AKSEN, ikke paa det nominelle underskud: naar traeningsdagene fordeles
      // jaevnt, kan en kalenderdato der allerede har FLERE naturlige loebsdage end sin kvote
      // ikke fyldes ned, og aksen bliver da laengere end maalet selv om `raceDayDeficit` er
      // 0. Den slags maa ikke rapporteres som "maalet holdt" — §1d's gate skal se det.
      raceDayPaddingHeld: raceDayTarget == null ? true : Boolean(packed.raceDayTargetHeld),
      freeAxisPositions: packed.freeAxisPositions ?? 0,
      longestDateStreakWithoutTraining: packed.longestDateStreakWithoutTraining ?? null,
      // #5267: loebsdage pr. kalenderdato, og prisen (traeningsdage inde i et etapeloebs
      // spaend). Rent rapporterings-data — dommen ligger i gates.
      raceDaysPerDate: packed.raceDaysPerDate ?? [],
      trainingDaysInsideStageRaceSpans: packed.trainingDaysInsideStageRaceSpans ?? 0,
      raceDayPerDateDeviations: packed.raceDayPerDateDeviations ?? [],
      straddleGameDays: packed.straddleGameDays,
      gtRealDaySeparationViolations: packed.gtRealDaySeparationViolations ?? [], // #3472 v3
      // #3546 C: dage uden afgørelse: forward fra packLaneCalendar's diagnostik, samme
      // "rapportér, gater ikke her"-princip som de øvrige dry-run-tal ovenfor.
      daysWithoutDecision: packed.daysWithoutDecision ?? [],
      daysWithoutDecisionCount: packed.daysWithoutDecisionCount ?? 0,
      // #4203: monument-placeringen, maalt paa begge akser + om pakningen blev fundet MED
      // reglerne aktive. Dommen selv ligger i calendarPlacementGates.js.
      monuments: packed.monuments ?? null,
      monumentRulesHeld: Boolean(packed.monumentRulesHeld),
      solveAttempts: packed.solveAttempts ?? [],
      unplacedStages: packed.unplaced.length, unplacedSingles: packed.leftoverSingles.length,
      // #5592: planlægningsvinduet — rent rapporterings-data til dry-runnet (dommen er
      // detectPlanningWindowViolations ovenfor, i calendarViolations).
      planningWindow: {
        notBefore: planningNotBefore ? planningNotBefore.toISOString() : null,
        firstStageAt: planningWindows.firstStageAt,
        seasonLastRaceDay: lastRaceDay,
        lastStageAt: planningWindows.lastStageAt,
      },
      chronologyRaces, // #3469: se docstring ved fractionByRaceId ovenfor.
      grandTourRestDays: packed.grandTourRestDays, // #3470: dry-run-diagnostik, se packLaneCalendar's docstring.
      pools: poolPlans,
    });
  }

  return { tierPlans };
}

/**
 * I/O-wrapper: byg planen mod live data og (apply) skriv den pr. pulje. dryRun=true → ingen writes.
 * Kræver at season-løb er ryddet først for en ren rebuild.
 */
export async function materializeTierCalendars({
  supabase, seasonId, seasonStartDate = null, from = new Date(),
  baseSeed = FIXED_CALENDAR_SEED, tiers = null, forceTiers = [], dryRun = true, log = () => {},
  // realDays + quotas definerer VINDUET (from..from+realDays) og kvoten pr. tier.
  // #5658: quotas = null (default) betyder density × realDays (tierGameDayQuotasFor), samme
  // afledning som CLI-stien. Før stod defaulten på TIER_GAME_DAY_QUOTA, hvis division 4 ikke
  // fulgte tætheden. #2276 rest-af-sæson-reparation
  // (ejer-beslutning 10/7) overstyrer BEGGE eksplicit for ét tier (fx tier 4: tæthed 3,
  // forkortet vindue) — se repair2276Div4Cascade.js. density overstyrer KUN når eksplicit
  // angivet; default TIER_DENSITY bruges ellers uændret (design-tæthederne må ikke røres).
  realDays = DEFAULT_CALENDAR_REAL_DAYS, quotas = null, density = TIER_DENSITY,
  // #4845 (ejer 6/9): faelles antal loebsdage i alle fire divisioner. null = uae­ndret
  // adfaerd. buildSeasonCalendar sender saesonens maal (SEASON_RACE_DAY_TARGET) eller
  // --race-day-target; se calendarRaceDayTargets.js og docs/CALENDAR_RULES.md §1d.
  raceDayTarget = null,
  // #3327/#3328 pass-through til buildTierMaterializationPlan + dækningsverifikationen.
  // Defaults = de skarpe produktions-garantier. Tests af FØR-#3327-mekanik (GT-gate,
  // overlap-cap, kronologi, dedup) med små syntetiske katalog-fixtures kan sende tomme
  // objekter for eksplicit at opt-out'e — se LEGACY_MIX i tierCalendarMaterializer.test.js.
  oneDayShareTargets = TIER_ONE_DAY_SHARE_TARGET,
  classStageLengthBand = CLASS_STAGE_LENGTH_BAND,
  priorityArchetypes = SCARCE_TERRAIN_ARCHETYPES,
  archetypeReservations = TIER_ARCHETYPE_RESERVATIONS,
  oneDayShareMin = TIER_ONE_DAY_SHARE_MIN,
  terrainFamilyMin = TIER_TERRAIN_FAMILY_MIN,
  mountainFreeMin = TIER_MOUNTAIN_FREE_STAGE_RACE_MIN,
  // #3295: hypotetiske race_pool-rækker lagt oven på det rigtige katalog. KUN dry-run —
  // se gaten nedenfor. Bruges af katalog-udvidelses-analysen til at måle effekten af
  // foreslåede løb før nogen af dem eksisterer.
  extraCatalogRows = [],
  // #4103 (ejer-beslutning 31/8): slå §6b's pr.-tier filler-tilt til (se
  // tierUniformFillerTilt.js). Default FRA — S3 er allerede materialiseret og må ikke
  // røres; en fremtidig S4-generering skal eksplicit sætte den til true. Sand betyder
  // at HVER tiers stage-profiler genereres med den tier-specifikke tiltede
  // ARCHETYPE_PROFILES-tabel i stedet for den globale default, i BÅDE
  // dæknings-verifikationen og selve skrive-stien (samme parcours måles og persisteres).
  useUniformTierTilt = false,
  // #5592 pass-through til buildTierMaterializationPlan (sæsonens første og sidste løbsdag)
  // — se dér. seasonTransitionAt: undefined = konventionen (aftenen før første kalenderdag
  // kl. 17), null = slået fra. seasonLastRaceDay: undefined = kalenderens sidste dato.
  seasonTransitionAt = undefined,
  previousSeasonLastStageAtByTier = null,
  seasonLastRaceDay = undefined,
  // #5644 (Y5): hvilken trups kalender der bygges. "senior" (default) er bit-identisk med
  // foer. "u23"/"junior" laeser KUN truppens puljer (league_divisions.squad), truppens
  // katalog (race_pool.squad) og truppens eksisterende loeb, og skriver races.squad.
  squad = "senior",
  // #7471: seniorens D1-ankre til mini-udgaverne (toerkoersel foer seniorkalenderen er skrevet);
  // null = laes dem fra DB (races + race_stage_schedule for saesonens D1).
  seniorMiniAnchors = null,
  // #5795: puljer der pensioneres VED SKIFTET (S4's målstruktur, calendarTargetStructure.js)
  // men endnu står aktive i databasen. De behandles i planen PRÆCIS som en pensioneret pulje
  // (retiredAt sat) og får ingen løb. Kun planen: retired_at i databasen røres ikke.
  // null/tom = uændret adfærd.
  cutoverRetiredPoolIds = null,
  // #6367: saesonens nummer. Afgoer profil-modellen (profileModelForSeason: v5 til og med S4,
  // "s5" fra S5) for BAADE daeknings-verifikationen, realisme-gen-traekket og skrive-stien.
  // null = slaa det op paa seasonId (resolveSeasonProfileModel).
  seasonNumber = null,
  // #6367: benchmark-gatens input ({ motorBenchPath } fra buildSeasonCalendar's --motor-bench,
  // eller { benchmark, motor } injiceret i tests). Det er INGEN override: gaten koeres altid
  // for S5-modellen, og en roed gate naegter apply. null = benchmarken + motor-stubben.
  s5BenchmarkInputs = null,
  remainingPoolCalendar = false,
  // #9431: udvalg + pakning. Kun robustheds-tests bytter den ud, for at genbruge én pakning over
  // mange sæson-id'er: planen kender ikke id'et, alt efter den gør.
  buildPlan = buildTierMaterializationPlan,
} = {}) {
  assertCalendarSquad(squad);
  const isSenior = squad === "senior";
  const { seasonNumber: resolvedSeasonNumber, profileModel } = await resolveSeasonProfileModel({ supabase, seasonId, seasonNumber });
  const fixedWindow = Number(resolvedSeasonNumber) >= SUNDAY_TRANSITION_FROM_SEASON;
  const fixedHorizon = fixedWindow && realDays === RACE_DATES_WITH_SUNDAY_TRANSITION;
  const remainingFrom = fixedWindow && remainingPoolCalendar ? calendarDayZero(from) : null;
  let dayOffset = 0;
  if (remainingFrom) {
    const fixedAnchor = resolveFixedCalendarAnchor({ seasonNumber: resolvedSeasonNumber, seasonStartDate });
    dayOffset = (Date.parse(remainingFrom) - Date.parse(fixedAnchor.firstRaceDay)) / 86_400_000;
    if (dayOffset < 0 || dayOffset + realDays !== fixedAnchor.raceDays) {
      throw new Error(`remaining calendar ${remainingFrom}: ${realDays} race dates would fall outside season ${resolvedSeasonNumber}`);
    }
  }
  const packedRaceDayTarget = remainingFrom
    ? realDays * MAX_TRAINING_DAYS_PER_DATE
    : fixedHorizon && isSenior && raceDayTarget == null
    ? (resolveCalendarRaceDayTarget({ seasonNumber: resolvedSeasonNumber }) ?? RACE_DATES_WITH_SUNDAY_TRANSITION * MAX_TRAINING_DAYS_PER_DATE)
    : raceDayTarget;
  const editionYear = editionYearFrom(seasonStartDate);
  const cutoverRetired = new Set(cutoverRetiredPoolIds ?? []);
  if (cutoverRetired.size && !isSenior) {
    throw new Error("cutoverRetiredPoolIds is senior-only (#5795): squad groups are never retired at the cutover");
  }

  // #5644: kun AKTIVE puljer (retired_at IS NULL, #4592 A2) i truppen.
  const { data: divisions, error: dErr } = await loadCalendarPools({ supabase, squad });
  if (dErr) throw new Error(`league_divisions: ${dErr.message}`);
  // #2962: helt ufiltreret teams-select (369 rækker 25/7, samme #2951-klasse) —
  // pagineret via fetchAllRows; .order("id") som stabilt tiebreak.
  // #5644: kun senioren tæller ægte managers (teams.league_division_id er seniorpuljen);
  // en trups grupper er altid live (poolHasCalendar), så læsningen springes over dér.
  let teams = [];
  if (isSenior) {
    try {
      teams = await fetchAllRows(() => (
        supabase
          .from("teams")
          .select("league_division_id, is_ai, is_bank, is_frozen, is_test_account")
          .order("id", { ascending: true })
      ));
    } catch (tErr) {
      throw new Error(`teams: ${tErr.message}`, { cause: tErr });
    }
  }
  const realByDiv = new Map();
  for (const t of teams || []) if (isRealManagerRow(t) && t.league_division_id != null) realByDiv.set(t.league_division_id, (realByDiv.get(t.league_division_id) || 0) + 1);
  const pools = (divisions || []).map((d) => ({
    id: d.id, tier: d.tier, label: d.label, realManagerCount: realByDiv.get(d.id) || 0,
    retiredAt: d.retired_at ?? (cutoverRetired.has(d.id) ? "cutover" : null), squad,
  }));

  // #3469: date_text tilføjet — race_pool's VIRKELIGE dato, kilden til seasonFraction
  // (se buildTierMaterializationPlan). READ-ONLY overalt: external_id = sha256(name|date_text)
  // er parcours-identitet, mutation ville ændre alle parcours (racePoolImport.js).
  // #4075: pensionerede katalog-rækker (retired_at sat af seedRacePool --prune, når en
  // række er ude af CSV'en men stadig FK-refereret af historiske sæsoners races) må
  // ALDRIG kunne vælges til nye kalendere — det var rod-årsagen til dublet-GT'erne i S3.
  // #5330: SENIOR-læser. race_pool rummer efter #4620/#5262 også U23-/juniorløb; uden
  // squad-filteret ville de kunne vælges til seniorkalenderen. NULL/manglende kolonne =
  // senior (se racePoolCatalog.js).
  // #5644 (Y5): en trup laeser KUN sit eget katalog (race_pool.squad = truppen).
  // #6857: + identitetsfelterne (additiv migration 2026-10-19, L1).
  const catalogColumns = `id, external_id, terrain_archetype, name, race_class, race_type, stages, date_text, ${RACE_IDENTITY_COLUMNS.join(", ")}`;
  const { data: dbCatalog, error: cErr } = isSenior
    ? await selectSeniorRacePool(
      (columns) => supabase.from("race_pool").select(columns).is("retired_at", null),
      { columns: catalogColumns },
    )
    : await supabase.from("race_pool").select(`${catalogColumns}, squad`).is("retired_at", null).eq("squad", squad);
  if (cErr) throw new Error(`race_pool: ${cErr.message}`);
  if (!isSenior && extraCatalogRows.length) {
    throw new Error("extraCatalogRows er seniorens katalog-analyse — de kan ikke laegges paa en trups katalog");
  }
  // #3295: HYPOTETISKE katalog-rækker til "hvad nu hvis vi tilføjede disse løb?"-analyse
  // (scripts/proposeCatalogExpansion.js). De findes ikke i race_pool, så de kan aldrig
  // materialiseres — apply afvises højlydt hvis nogen prøver. Analyse-stien kører altid
  // dryRun, og gaten her er defense-in-depth mod en fremtidig kalder der glemmer det.
  if (extraCatalogRows.length && !dryRun) {
    throw new Error("extraCatalogRows er KUN til dry-run-analyse — de findes ikke i race_pool og kan ikke materialiseres");
  }
  // #5330: extraCatalogRows er hypotetiske senior-rækker (uden squad → senior), men
  // filteret køres på det samlede katalog så en fremtidig kalder ikke kan smugle en
  // u23-/junior-række ind ad den vej.
  const baseCatalog = extraCatalogRows.length ? filterSeniorSquadRows([...(dbCatalog || []), ...extraCatalogRows]) : dbCatalog;
  // #7471: har truppen mini-udgaver, ER de dens katalog, og de koerer paa seniorens D1-dage.
  const miniMode = !isSenior && (baseCatalog || []).some(isMiniEditionRow);
  const catalog = miniMode ? withMiniEditionRoutes(baseCatalog.filter(isMiniEditionRow)) : baseCatalog;
  const miniEditionAnchors = miniMode ? (seniorMiniAnchors ?? await loadSeniorMiniAnchors({ supabase, seasonId })) : null;
  // Seed-nøgle pr. katalog-løb: external_id binder parcours til løbets VIRKELIGE
  // identitet (identisk parcours i en divisions puljer); terrain_archetype driver
  // terrænfordelingen (jf. raceStageProfileGenerator.js).
  const externalIdByPoolRace = new Map((catalog || []).map((c) => [c.id, c.external_id ?? null]));
  const archetypeByPoolRace = new Map((catalog || []).map((c) => [c.id, c.terrain_archetype ?? null]));
  const identityByPoolRace = new Map((catalog || []).map((c) => [c.id, identityFieldsOf(c)]));
  const identityTypeByPoolRace = new Map((catalog || []).map((c) => [c.id, c.race_identity_type ?? null]));
  // #4104: race_class laeses fra KATALOGET, ikke fra races-insertets .select(). Foerste
  // forsoeg hentede den fra den indsatte raekke - men selectet paa linjen nedenfor tager
  // kun (id, pool_race_id, name, race_type, stages) med, saa race_class var undefined og
  // monument-baandet faldt tavst tilbage til terraen-baandet. Praecis #3620-fejlklassen:
  // "kolonnen blev ikke selectet" forvekslet med "kolonnen er NULL". Katalog-opslaget er
  // immunt over for at nogen aendrer selectet senere.
  const raceClassByPoolRace = new Map((catalog || []).map((c) => [c.id, c.race_class ?? null]));

  // #5517: kun SENIORløbene — idempotens-nøglen og cross-tier-dedup'en gælder
  // seniorkalenderen (spec §4.2: navne-dedup pr. trup, ikke på tværs af trupper).
  // #5644: en trup ser kun sine egne løb — dedup og idempotens er pr. trup (spec §4.2).
  // squad-scope-ok: ungdomsgrenen er scopet med .eq("squad", <trup>), seniorgrenen med withSeniorSquadScope
  const { data: existing, error: exErr } = isSenior
    ? await withSeniorSquadScope((senior) => senior(supabase.from("races").select("league_division_id, pool_race_id, name")).eq("season_id", seasonId))
    : await supabase.from("races").select("league_division_id, pool_race_id, name").eq("squad", squad).eq("season_id", seasonId);
  if (exErr) throw new Error(`races (existing): ${exErr.message}`);
  const existingKey = new Set((existing || []).map((r) => `${r.league_division_id}:${r.pool_race_id}`));

  // #2276: navne allerede materialiseret i ANDRE tiers denne sæson — sikrer cross-tier
  // dedup selv når kun ÉN tier materialiseres i dette kald (reconcilePoolCalendarOnActivation
  // aktiverer typisk kun én pulje/tier ad gangen, uden de andre tiers' selection i hukommelsen).
  const tierByDivisionId = new Map(pools.map((p) => [p.id, p.tier]));
  const targetTiers = new Set(tiers && tiers.length ? tiers : pools.map((p) => p.tier));
  const usedRaceNames = new Set(
    (existing || [])
      .filter((r) => r.name != null && !targetTiers.has(tierByDivisionId.get(r.league_division_id)))
      .map((r) => r.name)
  );

  // Planlæg KUN mål-tiers: ikke-mål-tiers må ikke re-selektere i hukommelsen — deres egne
  // navne er dedup-blokeret (usedRaceNames), så de ville kannibalisere kataloget med NYE valg
  // og efterlade mål-tier'en med 0 løb (#2276-genkørsel: tier 4 fik selected=0 fordi tier 3's
  // in-memory-genvalg åd alle ledige Class1). Cross-tier-dedup er allerede dækket af
  // usedRaceNames-seedingen fra DB ovenfor.
  const plannedPools = tiers && tiers.length ? pools.filter((p) => targetTiers.has(p.tier)) : pools;
  const { tierPlans } = buildPlan({
    pools: plannedPools, catalog: catalog || [], from, baseSeed, forceTiers, realDays, quotas, density, usedRaceNames,
    oneDayShareTargets, classStageLengthBand, priorityArchetypes, archetypeReservations, raceDayTarget: packedRaceDayTarget,
    seasonTransitionAt, previousSeasonLastStageAtByTier, seasonLastRaceDay, squad, miniEditionAnchors,
    seasonNumber: resolvedSeasonNumber, // #5841: S6-placeringsreglerne
    terrainCoverage: { oneDayShareMin, terrainFamilyMin, mountainFreeMin }, // #9431
  });
  if (dayOffset > 0) {
    for (const tierPlan of tierPlans) {
      for (const pool of tierPlan.pools) {
        for (const stage of pool.stageRows) stage.game_day += dayOffset * MAX_TRAINING_DAYS_PER_DATE;
        for (const race of pool.raceRows) race.game_day_start += dayOffset;
      }
    }
  }
  const summary = {
    dryRun, squad, editionYear, racesInserted: 0, stageProfiles: 0, stageSchedules: 0, tiers: [],
    // #6367: hvilken model kalenderen er genereret med, saa en toerkoersel kan efterproeves.
    seasonNumber: resolvedSeasonNumber, profileModel,
  };

  // #6367: to gennemloeb. Det FOERSTE loeser hver tiers parcours (tilt, realisme-gen-traek,
  // profiler, daekning) uden at skrive. Derefter doemmer S5-benchmark-gaten HELE den
  // planlagte kalender, og foerst det ANDET gennemloeb skriver. Saa kan en roed gate aldrig
  // efterlade en halvt skrevet kalender.
  const preparedTiers = [];
  for (const tierPlan of tierPlans) {
    if (tiers && !tiers.includes(tierPlan.tier)) continue;
    for (const swap of tierPlan.terrainSwaps ?? []) log(`  tier ${tierPlan.tier}: terrænbytte (${swap.rule}): ${swap.out.join(", ")} → ${swap.in.join(", ")} (#9431)`);

    // #4103: ÉN gang pr. tier, genbrugt af BÅDE dæknings-verifikationen og skrive-stien
    // nedenfor — undefined (default-adfærd) medmindre useUniformTierTilt er slået til.
    // #5644: tilten er kalibreret pr. SENIORdivision (§6b) og gælder ikke en trup.
    // #6367: S5-modellen fordeler etapeloebenes filler-terraen efter KVOTE pr. division
    // (s5TierTerrainQuota.js) i stedet for S3-tilten: tilten flytter kun vaegtene, og en
    // divisions andel var stadig en stikproeve omkring dem. v5 (S1-S4) er uaendret.
    const isS5 = profileModel === S5_PROFILE_MODEL;
    const archetypeProfilesForTier = useUniformTierTilt && isSenior && !isS5 ? applyUniformTierTilt({ tier: tierPlan.tier }) : undefined;

    // #3327/#3328: dækningsverifikation EFTER selection/packing men FØR apply-gaten —
    // beregnet fra ÉN repræsentativ pulje (identisk kalender pr. tier, #2276). Fejl her
    // slutter sig til calendarViolations, så de rammer SAMME "nægt apply"-gate som
    // #2251/#2276-invarianterne nedenfor — ingen stille underdækning.
    const repPool = tierPlan.pools[0];
    // #3347: løs tierens realisme-re-draw FØR dæknings-verifikationen, så dækningstal,
    // gate-scorecard og de rækker der faktisk INSERTES alle beskriver det SAMME parcours.
    // attempt 0 (det kanoniske træk) er det normale svar og er bit-identisk med før #3347.
    let seasonVariant = 0;
    // #5405: tierens profiler (med kvote-fordelte finaler) — SAMME kort bruges af
    // dæknings-verifikationen, dry-run-scorecardet OG insert'et nedenfor.
    let tierProfiles = null;
    if (repPool) {
      // #9431: fra S7 trækkes ruterne over divisionens HELE sæson i en fast rækkefølge. En pulje der
      // vågner midt i sæsonen, får dermed samme etaper i et løb som de puljer der kørte fra start.
      const s7 = isSenior && s7CalendarRulesApply(resolvedSeasonNumber);
      const drawRows = s7
        ? [...(tierPlan.seasonRaceRows ?? repPool.raceRows)].sort((a, b) => (String(a.pool_race_id) < String(b.pool_race_id) ? -1 : 1))
        : repPool.raceRows;
      const seedRaces = drawRows.map((r) => seedRaceFor(r, { externalIdByPoolRace, archetypeByPoolRace, identityByPoolRace, seasonId, seasonNumber: resolvedSeasonNumber, squad }));
      // #6367: S5-seniorens profiler kommer fra divisionens kvote-generator (filler-terraen
      // fordelt over HELE loebssaettet, s5TierTerrainQuota.js). Den samme funktion bruges af
      // gen-traekket, daeknings-verifikationen og dermed insert'et (tierProfiles).
      const tierGenerate = isS5 && isSenior
        ? makeS5TierProfileGenerator({
          tier: tierPlan.tier, seedRaces,
          onAllocate: (a) => { if (a.changes) log(`  tier ${a.tier}: S5 terraen-kvote (#6367) aendrede ${a.changes} filler-etaper (variant ${a.variant})`); },
        })
        : null;
      // #5644: realisme-båndene er seniordivisionernes (#2755/#2769) — en trup bruger det
      // kanoniske træk (attempt 0) og måles ikke mod dem.
      if (isSenior) {
        // #6367: for S5 skal gen-traekket maale PRAECIS de profiler der skrives: S5-modellen
        // med divisionens terraen-kvote (samme generator som coverageProfilesFor og insert-stien).
        // v5 bruger drawTierAttempt's egen default og er bit-identisk med foer.
        const s5DrawArgs = profileModel === "v5" ? {} : {
          generateProfiles: tierGenerate ?? ((seedRace) => generateRaceStageProfiles(seedRace, { archetypeProfiles: archetypeProfilesForTier, profileModel })),
        };
        const s7DrawArgs = !s7 ? {} : {
          maxAttempts: S7_MAX_DRAW_ATTEMPTS,
          extraFailures: (/** @type {any} */ args) => seasonTargetFailures({
            ...args, seasonNumber: /** @type {number} */ (resolvedSeasonNumber), benchmark: s5BenchmarkInputs?.benchmark,
            coverage: { classStageLengthBand, oneDayShareMin, terrainFamilyMin, mountainFreeMin },
          }),
        };
        const draw = resolveTierDraw({ tier: tierPlan.tier, seedRaces, ...s5DrawArgs, ...s7DrawArgs });
        // #9431: fra S7 er et opbrugt gen-træk et hårdt brud med de mål der ikke kunne nås. Et udsnit
        // dømmes ikke: dets sæson blev dømt, da divisionens kalender blev skrevet.
        if (s7 && draw.exhausted && !tierPlan.seasonRaceRows) {
          tierPlan.calendarViolations = [...(tierPlan.calendarViolations ?? []),
            `tier ${tierPlan.tier}: no parcours draw met every season target in ${draw.attemptsTried} attempts — first draw: ${draw.failures.join(" · ")} (#9431)`];
        }
        seasonVariant = draw.attempt;
        tierPlan.realismDraw = { attempt: draw.attempt, exhausted: draw.exhausted, firstDrawFailures: draw.firstDrawFailures };
        if (draw.attempt > 0) log(`  tier ${tierPlan.tier}: kanonisk parcours-træk brød realisme-båndene (${draw.firstDrawFailures.join(" · ")}) → deterministisk gen-træk ${draw.attempt} (#3347)`);
        if (draw.exhausted) log(`  ⚠ tier ${tierPlan.tier}: alle ${draw.attemptsTried} gen-træk brød realisme-båndene — bruger det kanoniske træk; realisme-scorecardet vil melde NO-GO (#3347)`);
      } else if (youthRaceProgramForSeason(squad, resolvedSeasonNumber)) {
        // #9164 (ejer 22/12): hver ryttertype skal have mål i mindst to løb, talt på de etaper der
        // skrives. Første træk der holder reglen, bruges. Holder intet, er det et brud uden override.
        const goalsOf = (/** @type {number} */ variant) => youthRiderTypeGoals({
          raceRows: repPool.raceRows,
          profilesByPoolRaceId: coverageProfilesFor(drawRows, { externalIdByPoolRace, archetypeByPoolRace, identityByPoolRace, seasonId, seasonVariant: variant, seasonNumber: resolvedSeasonNumber, squad, archetypeProfiles: archetypeProfilesForTier, profileModel, generate: tierGenerate }),
        });
        const firstDrawFailures = youthRiderTypeGoalViolations(squad, goalsOf(0));
        let attempt = 0;
        while (attempt < S7_MAX_DRAW_ATTEMPTS && youthRiderTypeGoalViolations(squad, goalsOf(attempt)).length) attempt += 1;
        const exhausted = attempt === S7_MAX_DRAW_ATTEMPTS;
        seasonVariant = exhausted ? 0 : attempt;
        tierPlan.realismDraw = { attempt: seasonVariant, exhausted, firstDrawFailures };
        tierPlan.riderTypeGoals = goalsOf(seasonVariant);
        if (exhausted) {
          tierPlan.calendarViolations = [...(tierPlan.calendarViolations ?? []),
            ...firstDrawFailures.map((v) => `${v}: no route draw met the rule in ${S7_MAX_DRAW_ATTEMPTS} attempts`)];
        }
      }

      const profileContext = { externalIdByPoolRace, archetypeByPoolRace, identityByPoolRace, seasonId, seasonVariant, seasonNumber: resolvedSeasonNumber, squad, archetypeProfiles: archetypeProfilesForTier, profileModel, generate: tierGenerate };
      const profiles = coverageProfilesFor(drawRows, profileContext);
      // #9431: et løb der kun fylder et udsnits kvote op, er ikke med i divisionens sæson og trækkes for sig.
      for (const r of repPool.raceRows) if (!profiles.has(r.pool_race_id)) for (const [id, stages] of coverageProfilesFor([r], profileContext)) profiles.set(id, stages);
      tierProfiles = profiles;
      // #6857: identitets-tjekket gaelder kun S5 - v5 (S1-S4) laeser aldrig typerne.
      const coverageStats = computeTierCoverageStats({ raceRows: repPool.raceRows, profilesByPoolRaceId: profiles, classStageLengthBand, identityTypeByPoolRaceId: isS5 ? identityTypeByPoolRace : null });
      const coverageViolations = detectCoverageViolations({
        tier: tierPlan.tier, stats: coverageStats, oneDayShareMin, terrainFamilyMin, mountainFreeMin,
      });
      tierPlan.coverageStats = coverageStats;
      // #5644 (spec 2026-09-15 §4.3): dæknings-gulvene er kalibreret mod SENIORformen. For
      // en trup med 1-2 løb om ugen rapporteres de som måling, ikke som brud.
      if (isSenior) tierPlan.calendarViolations = [...(tierPlan.calendarViolations ?? []), ...coverageViolations];
      else tierPlan.coverageMeasurements = coverageViolations;

      // #3295 (K-B-komposition) + #3326/#3371 (rækkefølge + arketype-variation):
      // RAPPORTERES, gater IKKE. Kalibreringen mod K-B er ikke i mål endnu (målt
      // baseline 6/8: flad +3,3 pp, bjerg +4,9 pp), så en hård gate her ville blokere
      // S3-materialiseringen på et krav vi bevidst er på vej mod. Tallene skal derimod
      // være synlige i HVER dry-run, så scorecardet og apply-stien aldrig kan komme til
      // at måle hver sit parcours. Gaten strammes når kalibreringen lander (#3295).
      const measurable = measurableRacesFrom(repPool.raceRows, profiles, archetypeByPoolRace);
      tierPlan.compositionStats = computeCompositionStats(measurable);
      tierPlan.stageOrderStats = computeStageOrderStats(measurable);

      // #3295: den repræsentative puljes seedRaces, så en kalibrering kan køre mod den
      // PLANLAGTE sæsons løbssæt frem for en tidligere sæsons. De to er ikke ens —
      // selectTierRaceSet vælger forfra hver sæson (prestige-sortering + cross-tier-dedup),
      // så vægte kalibreret mod S2's udvalg overfitter til netop det udvalg. Kun i dry-run:
      // apply-stien har ingen brug for det, og summary'en skal ikke bære unødig vægt.
      if (dryRun) {
        tierPlan.seedRaces = repPool.raceRows.map((r) => seedRaceFor(r, { externalIdByPoolRace, archetypeByPoolRace, identityByPoolRace, seasonId, seasonVariant, seasonNumber: resolvedSeasonNumber, squad }));
      }
      // #4270: de PRÆCIS samme profiler dæknings-verifikationen (og dermed insert'et)
      // bruger — så kalender-scorecardet i buildSeasonCalendar.js's dry-run måler det
      // parcours der ville blive skrevet, med tilt og re-draw indregnet, og ikke et nyt
      // træk. #6367: sættes også ved apply, fordi S5-benchmark-gaten nedenfor måler dem
      // før noget skrives (planTiers returneres stadig kun i dry-run).
      tierPlan.profilesByPoolRaceId = profiles;
    }
    preparedTiers.push({ tierPlan, archetypeProfilesForTier, seasonVariant, tierProfiles });
  }

  // #6367 (spec §5, AGENTS.md): S5-BENCHMARK-GATEN paa HVER skrivesti. Koeres her, i den
  // ene funktion alle stier skriver igennem (buildSeasonCalendar --apply, admin-knappen
  // POST /admin/seasons/:id/generate-calendar, seasonTransition's auto_calendar-fase,
  // relaunch og reconcilePoolCalendarOnActivation), saa ingen kalder kan glemme den. Haardt
  // krav uden override: roed gate -> apply kaster FOER foerste insert (fail-closed). Dry-run
  // rapporterer den paa summary.s5Benchmark, saa kalderne kan vise og doemme den foer apply.
  // Et udsnit af saesonen (en del af divisionerne, eller en trup) doemmes med scope "partial".
  const liveTiers = new Set(pools.filter((p) => p.retiredAt == null).map((p) => p.tier));
  const fullSeason = isSenior && [...liveTiers].every((t) => targetTiers.has(t));
  // #8914 (ejer 30/11): traeningens dato-kontrakt, BLOKERENDE paa hele seniorsaesonen.
  // Vagten simulerer aftenens sweep dato for dato med samme regel som sweepen
  // (trainingCalendarGuard8914.js). Kun naar hele senioren planlaegges: et udsnit (en
  // pulje der aktiveres midt i saesonen, en trup) har ingen fuld akse at doemme. Og kun
  // for saesoner der traener paa kontrakten (TRAINING_DATE_CONTRACT_FIRST_SEASON).
  if (fixedWindow) {
    const divisions = preparedTiers.flatMap(({ tierPlan }) =>
      guardDivisionsFromPools(tierPlan.pools, { requireTrainingEveryDate: isSenior, validateGameDay: true })
        .map(division => ({ ...division, divisionId: `${squad}/${division.divisionId}`, raceDaysPerDate: tierPlan.raceDaysPerDate })));
    const fit = checkFixedSeasonTrainingCalendar({ seasonStartDate, seasonNumber: resolvedSeasonNumber, divisions, remainingFrom });
    const breaches = formatTrainingCalendarBreaches(fit, 20);
    summary.trainingCalendarFit = { ok: fit.ok, breachCount: fit.breaches.length, breaches, perDateSkippedCount: 0 };
    if (!dryRun && !fit.ok) {
      const error = new Error(`training date contract violated (apply refused, #9302): ${breaches.join(" · ")}`);
      captureException(error, { tags: { flow: "calendar-materialization", stage: "training-calendar-fit" }, extra: { seasonId, squad } });
      throw error;
    }
  } else if (fullSeason && trainingDateContractApplies(resolvedSeasonNumber)) {
    const trainingFit = checkTrainingCalendarFit({
      divisions: guardDivisionsFromPools(preparedTiers.flatMap((p) => p.tierPlan.pools ?? [])),
      raceDaysPerSeason: resolveCalendarRaceDayTarget({ seasonNumber: resolvedSeasonNumber }),
    });
    summary.trainingCalendarFit = {
      ok: trainingFit.ok, breachCount: trainingFit.breaches.length,
      breaches: formatTrainingCalendarBreaches(trainingFit, 20),
      perDateSkippedCount: trainingFit.perDateSkippedGameDays.length,
    };
    // `log` er typet som 0-arg af sin default (() => {}); kaldet her er en ops-linje.
    const logLine = /** @type {(line: string) => void} */ (log);
    if (!trainingFit.ok) for (const line of formatTrainingCalendarBreaches(trainingFit)) logLine(`  #8914 ${line}`);
    if (!dryRun && !trainingFit.ok) {
      throw new Error(`training date contract violated (apply refused, #8914): ${formatTrainingCalendarBreaches(trainingFit).join(" · ")}`);
    }
  }
  const s5 = runS5BenchmarkGateForPlan({
    plan: { planTiers: preparedTiers.map((p) => p.tierPlan), archetypeByPoolRace },
    seasonNumber: resolvedSeasonNumber,
    scope: fullSeason ? "season" : "partial",
    ...(s5BenchmarkInputs ?? {}),
  });
  if (s5.applies) for (const line of s5.lines) log(line);
  if (!dryRun && s5.applies && !s5.green) {
    const shown = s5.blocking.slice(0, 10).join(" · ");
    const more = s5.blocking.length > 10 ? ` · ... og ${s5.blocking.length - 10} flere` : "";
    throw new Error(`S5 benchmark gate red (apply refused, #6367): ${s5.blocking.length} brud — ${shown}${more}`);
  }
  // Apply-summary'en logges i admin-loggen (seasonTransition) og holdes kompakt.
  summary.s5Benchmark = dryRun
    ? { applies: s5.applies, scope: s5.scope, green: s5.green, blocking: s5.blocking, lines: s5.lines, gate: s5.gate }
    : { applies: s5.applies, scope: s5.scope, green: s5.green, blockingCount: s5.blocking.length };

  // #9431: fra S7 dømmes ALLE divisioner, før den første række skrives. Ellers kunne et brud i en
  // senere division efterlade en halvt skrevet sæson.
  if (!dryRun && s7CalendarRulesApply(resolvedSeasonNumber)) {
    const broken = preparedTiers.flatMap((p) => p.tierPlan.calendarViolations ?? []);
    if (broken.length) throw new Error(`calendar invariant violated (apply refused): ${broken.join(" · ")}`);
  }

  for (const { tierPlan, archetypeProfilesForTier, seasonVariant, tierProfiles } of preparedTiers) {
    // #2251: nægt at APPLY'e en plan med kalender-invariant-brud (GT i tier >1 /
    // GT-rygrad-overlap / #3327-#3328-dækningsbrud). dryRun må gerne rapportere planen,
    // så bruddene kan inspiceres.
    if (!dryRun && tierPlan.calendarViolations?.length) {
      throw new Error(`calendar invariant violated (apply refused): ${tierPlan.calendarViolations.join(" · ")}`);
    }
    const tLine = {
      tier: tierPlan.tier, quota: tierPlan.quota, density: tierPlan.density, realDays: tierPlan.realDays, totalGameDays: tierPlan.totalGameDays, quotaHit: tierPlan.quotaHit,
      shortfall: tierPlan.shortfall, emptyDays: tierPlan.emptyDays, overlapDays: tierPlan.overlapDays,
      unplacedStages: tierPlan.unplacedStages, unplacedSingles: tierPlan.unplacedSingles,
      calendarViolations: tierPlan.calendarViolations ?? [], coverageStats: tierPlan.coverageStats ?? null,
      compositionStats: tierPlan.compositionStats ?? null, stageOrderStats: tierPlan.stageOrderStats ?? null,
      seedRaces: tierPlan.seedRaces ?? null,
      realismDraw: tierPlan.realismDraw ?? null,
      ...(tierPlan.terrainSwaps ? { terrainSwaps: tierPlan.terrainSwaps } : {}), // #9431
      chronologyRaces: tierPlan.chronologyRaces ?? null, // #3469: dry-run-rapportering (Kronologi-sektionen)
      grandTourRestDays: tierPlan.grandTourRestDays ?? [], // #3470: dry-run-rapportering (hviledage + fillere)
      // #5644: en trups taethed (løb der starter pr. uge) + dæknings-måling uden gate.
      squad,
      weeklyRaceStarts: tierPlan.weeklyRaceStarts ?? null,
      racingDates: tierPlan.racingDates ?? null,
      coverageMeasurements: tierPlan.coverageMeasurements ?? [],
      // #5658: løbsdags-aksen og sæsonens mål, så seasonCalendarGate.gatePlan kan dømme
      // §1d (samme antal løbsdage i alle divisioner) på samme summary som resten af gaten.
      raceDayAxisLength: tierPlan.raceDayAxisLength ?? null,
      raceDayTarget: tierPlan.raceDayTarget ?? null,
      pools: [],
    };
    for (const poolPlan of tierPlan.pools) {
      const fresh = poolPlan.raceRows.filter((r) => !existingKey.has(`${poolPlan.leagueDivisionId}:${r.pool_race_id}`));
      const pLine = { pool_id: poolPlan.leagueDivisionId, selected: poolPlan.raceRows.length, fresh: fresh.length, inserted: 0 };
      if (dryRun || fresh.length === 0) { tLine.pools.push(pLine); continue; }

      const toInsert = fresh.map((r) => ({
        season_id: seasonId, league_division_id: poolPlan.leagueDivisionId, pool_race_id: r.pool_race_id,
        name: r.name, race_class: r.race_class, race_type: r.race_type, stages: r.stages,
        edition_year: editionYear, status: "scheduled", game_day_start: r.game_day_start, scheduled_for: r.scheduled_for,
        // #5644 (Y5): SKAL skrives — uden den bliver et ungdomsløb et seniorløb (kolonnens
        // default er 'senior', #5525).
        squad,
      }));
      const inserted = [];
      for (let i = 0; i < toInsert.length; i += INSERT_BATCH) {
        const { data, error } = await supabase.from("races").insert(toInsert.slice(i, i + INSERT_BATCH)).select("id, pool_race_id, name, race_type, stages");
        if (error) throw new Error(`races insert (pulje ${poolPlan.leagueDivisionId}): ${error.message}`);
        inserted.push(...(data || []));
      }
      summary.racesInserted += inserted.length;
      const idByPoolRace = new Map(inserted.map((x) => [x.pool_race_id, x.id]));

      const profileRows = [];
      for (const race of inserted) {
        // #5405: profilerne tages fra tierens kort (dæknings-verifikationen ovenfor), ikke
        // fra et nyt træk pr. løb. Finale-typerne er fordelt efter kvote over hele tierens
        // løbssæt, og det kan et enkelt løbs træk ikke genskabe. Alle puljer i en tier har
        // samme løbssæt (#2276, detectPoolSignatureMismatch nægter apply ellers), så kortet
        // dækker hvert løb i hver pulje.
        //
        // Faldbagud (bør ikke ske): et løb uden for kortet genereres som før — external_id
        // (samme parcours i alle puljer) + terrain_archetype + season_id + season_variant
        // (#3347, tierens resolverede re-draw) fra konteksten.
        let profiles = tierProfiles?.get(race.pool_race_id);
        if (!profiles) {
          const seedRace = { ...race, external_id: externalIdByPoolRace.get(race.pool_race_id) ?? null, terrain_archetype: archetypeByPoolRace.get(race.pool_race_id) ?? null, race_class: raceClassByPoolRace.get(race.pool_race_id) ?? race.race_class ?? null, season_id: seasonId, season_variant: seasonVariant, ...(identityByPoolRace.get(race.pool_race_id) ?? {}), ...seedSeasonFields({ seasonNumber: resolvedSeasonNumber, squad }) };
          profiles = generateRaceStageProfiles(seedRace, { archetypeProfiles: archetypeProfilesForTier, profileModel });
        }
        for (const p of profiles) profileRows.push(toStageProfileRow(race.id, p));
      }
      for (let i = 0; i < profileRows.length; i += INSERT_BATCH) {
        const { error } = await supabase.from("race_stage_profiles").insert(profileRows.slice(i, i + INSERT_BATCH));
        if (error) throw new Error(`race_stage_profiles insert (pulje ${poolPlan.leagueDivisionId}): ${error.message}`);
      }
      summary.stageProfiles += profileRows.length;

      const schedRows = poolPlan.stageRows
        .filter((s) => idByPoolRace.has(s.pool_race_id))
        .map((s) => ({ race_id: idByPoolRace.get(s.pool_race_id), stage_number: s.stage_number, scheduled_at: s.scheduled_at, game_day: s.game_day }));
      for (let i = 0; i < schedRows.length; i += INSERT_BATCH) {
        const { error } = await supabase.from("race_stage_schedule").insert(schedRows.slice(i, i + INSERT_BATCH));
        if (error) throw new Error(`race_stage_schedule insert (pulje ${poolPlan.leagueDivisionId}): ${error.message}`);
      }
      summary.stageSchedules += schedRows.length;

      pLine.inserted = inserted.length;
      tLine.pools.push(pLine);
      log(`  pulje ${poolPlan.leagueDivisionId} (tier ${tierPlan.tier}): +${inserted.length} løb · ${profileRows.length} profiler · ${schedRows.length} etape-tider`);
    }
    summary.tiers.push(tLine);
  }

  // #4270: den RÅ plan (pulje-rækker, etape-tider, profiler) videregives KUN i dry-run,
  // så kalender-scorecardet (lib/calendarScorecardReport.js) kan score den kalender der
  // faktisk ville blive skrevet. Apply-stiens summary er uændret — seasonTransition.js
  // logger `applied`-summary'en i admin-loggen, og den må ikke vokse med hele planen.
  if (dryRun) {
    summary.planTiers = tierPlans;
    summary.archetypeByPoolRace = archetypeByPoolRace;
  }

  // #3990: materialisér seasons.race_days_total fra den FAKTISKE kalender så snart
  // den er skrevet. Uden dette står en frisk sæson med schema-defaulten (60) indtil
  // recomputeSeasonRaceDays rammes REAKTIVT af det første resultat-import
  // (raceRunner.js/pcmResultsImport.js) — og wageDeductionSweep, der beregner
  // dagslønnen som salary / race_days_total, ville i mellemtiden opkræve ~47 % af
  // den tiltænkte dagsløn (målt i prod 20/8: sæson 3 stod med 60 mod kalenderens 28).
  //
  // Ét sted dækker ALLE materialiserings-stier: seasonTransition, manuel
  // buildSeasonCalendar.js, relaunch og reconcilePoolCalendarOnActivation.
  // recomputeSeasonRaceDays er idempotent + selv-helende (tæller distinkte
  // game_day_start på tværs af ALLE løb for sæsonen, ikke kun de netop indsatte),
  // så et redundant kald — fx en no-op-materialisering eller en aktivering der kun
  // rammer ÉN pulje — er harmløst og retter drift over tid.
  //
  // FAIL-SAFE: en fejlende recompute (fx netværk) må ALDRIG vælte selve
  // kalender-materialiseringen. Fejlen logges på summary + Sentry, og næste
  // materialisering retter sig selv. dryRun skriver intet og springes helt over.
  if (!dryRun) {
    try {
      // Returværdien er race_days_completed (skalar-kontrakten fra seasonRaceDays.js);
      // race_days_total skrives til seasons-rækken af selve kaldet.
      summary.raceDaysCompletedAfterRecompute = await recomputeSeasonRaceDays({ supabase, seasonId });
    } catch (err) {
      summary.raceDaysTotalError = err.message;
      captureException(err, {
        tags: { phase: "season_calendar_race_days" },
        extra: { seasonId },
      });
    }
  }

  return summary;
}

/**
 * Forward-guard (#2149, jf. .claude/learnings/2026-07-03-ghost-tier4-calendar-cleanup.md):
 * når signup-allokeringen aktiverer en SOVENDE pulje (første ægte manager i en tier 3/4-pulje),
 * bliver poolHasCalendar true — men intet materialiserede historisk kalenderen (kun manuel/
 * seasonTransition-kørsel). Denne reconcile lukker hullet idempotent:
 * - No-op hvis puljen allerede har løb i den aktive sæson (det normale for tier 1/2 + allerede
 *   aktive puljer) — billigt precheck før den tunge materialisering.
 * - Ellers materialiseres KUN den ramte puljes tier (tiers=[tier], ALDRIG forceTiers), fra
 *   næste dags UTC-midnat, så dagens allerede-planlagte afvikling ikke forstyrres.
 * - materializeTierCalendars gater selv på poolHasCalendar + dedup'er mod eksisterende løb,
 *   så et dobbelt-kald (samtidige signups) er harmløst.
 * - Horisonten AFKORTES til de-facto sæson-slut (sidste planlagte etape i den aktive sæson),
 *   så en midt-sæson-aktiveret pulje slutter sin kalender SAMME dag som alle andre divisioner
 *   (ejer-krav 4/7: div 4 — A endte 2/8 mens div 1-3 endte 26/7). Uden eksisterende løb i
 *   sæsonen (helt frisk sæson) bruges materializerens fulde default-horisont.
 * - #5272: LØBSDAGS-aksen får sit eget mål. Kalenderdagene afkortes af punktet ovenfor,
 *   men `game_day`-aksens længde har været et rent søgeresultat — så en pulje der vågner
 *   midt i sæsonen fik en anden udviklingstakt end alle andre i divisionen. Målet er
 *   sæsonens antal løbsdage MINUS de allerede afviklede (remaining horizon), udledt af
 *   calendarActivationRaceDays.js. Er der ingen anden kalender at måle mod (helt frisk
 *   sæson), sendes intet mål — adfærden er da bit-identisk med før #5272.
 *
 *   `raceDayTarget` forbruges af `buildTierMaterializationPlan`/`packLaneCalendar` (#5169),
 *   så målet påvirker den skrevne kalender. Sæsonens eget mål (`SEASON_RACE_DAY_TARGET`)
 *   bruges som `seasonRaceDayTarget` når kalderen ikke sender et — ellers ville en pulje
 *   der vågner midt i en sæson med et mål få den naturlige (skæve) akse, altså præcis den
 *   ulighed §1d lukker.
 */
export async function reconcilePoolCalendarOnActivation({
  supabase, poolId, now = new Date(), materialize = materializeTierCalendars, log = () => {},
  // #3327/#3328 pass-through til materialize() — se materializeTierCalendars for defaults
  // + opt-out-konvention (tests af FØR-#3327-mekanik sender tomme objekter).
  coverageOverrides = {},
  // #5272: sæsonens mål for antal LØBSDAGE pr. division. null = brug sæsonens eget mål
  // (#4845's SEASON_RACE_DAY_TARGET) hvis sæsonen har et, og ellers udled det ved at MÅLE
  // de divisioner der allerede har en kalender (se calendarActivationRaceDays.js).
  seasonRaceDayTarget = null,
  // #2743: injectable til tests, mirrorer stageScheduler.js/raceEntryGeneratorSweep.js.
  captureExceptionFn,
} = {}) {
  if (poolId == null) return { skipped: "no-pool" };

  // #2743: order+limit+maybeSingle (i stedet for et rent maybeSingle) + separat
  // fler-aktiv-alarm — se activeSeasonLookup.js.
  const season = await loadSingleActiveSeason(supabase, {
    select: "id, number, start_date",
    tag: "reconcile-pool-calendar-on-activation",
    captureExceptionFn,
  });
  if (!season) return { skipped: "no-active-season" };

  const { data: existingRaces, error: rErr } = await supabase
    .from("races").select("id").eq("season_id", season.id).eq("league_division_id", poolId);
  if (rErr) throw new Error(`races (precheck): ${rErr.message}`);
  if ((existingRaces || []).length > 0) return { skipped: "has-calendar", races: existingRaces.length };

  // #5644: "*" i stedet for en kolonneliste, så læsningen virker både før og efter
  // league_divisions.retired_at findes (#4592 A2 applies post-merge). En pensioneret pulje
  // får aldrig en kalender, og en trups gruppe (u23/junior) bygges af
  // buildSeasonCalendar --squad, ikke af en seniorpulje-aktivering.
  const { data: division, error: dErr } = await supabase
    .from("league_divisions").select("*").eq("id", poolId).maybeSingle();
  if (dErr) throw new Error(`league_divisions: ${dErr.message}`);
  if (!division) return { skipped: "unknown-pool" };
  if (division.retired_at != null) return { skipped: "retired-pool", poolId };
  if (division.squad != null && division.squad !== "senior") return { skipped: "squad-pool", poolId, squad: division.squad };

  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));

  // De-facto sæson-slut = sidste planlagte etape på tværs af HELE den aktive sæson.
  // Findes den, afkortes horisonten (realDays + kvote = density × dage), så puljens
  // kalender slutter samme dag som de øvrige divisioner. Etaper lægges på from+1..from+realDays.
  const horizon = {};
  let raceDayPlan = null; // #5272 — rapporteres i returværdien, også når intet mål kunne afgøres
  // #2951/#2962-klassen: begge læsninger herunder er UFILTREREDE op mod PostgREST's
  // 1000-rækkers loft. Målt på S3: ~530 races og ~1.240 race_stage_schedule-rækker pr.
  // sæson — stage-læsningen er altså allerede OVER loftet i dag. En afkortet side ville
  // give en for tidlig sæson-slut OG (efter #5272) en for kort løbsdags-akse, begge
  // tavst. Fanget af CodeRabbit 17/9.
  // #5517: kun SENIORløbene. Ungdomsaksen (140 løbsdage, de fleste tomme) må hverken
  // trække sæson-slut eller løbsdags-målet for en seniorpulje der vågner midt i sæsonen.
  let seasonRaces;
  try {
    seasonRaces = await withSeniorSquadScope((senior) => fetchAllRows(() => (
      senior(supabase.from("races").select("id, league_division_id"))
        .eq("season_id", season.id)
        .order("id", { ascending: true })
    )));
  } catch (allErr) {
    throw new Error(`races (season horizon): ${allErr.message}`, { cause: allErr });
  }
  const seasonRaceIds = (seasonRaces || []).map((r) => r.id);
  if (seasonRaceIds.length) {
    // #5272: game_day + race_id kom til her. scheduled_at alene kan afgøre HORISONTEN
    // (hvornår sæsonen slutter), men ikke LØBSDAGS-AKSEN — §0's grundregel er at game_day
    // ALDRIG kan udledes af scheduled_at, så aksen skal læses, ikke regnes ud.
    let sched;
    try {
      sched = await fetchAllRowsChunkedIn(seasonRaceIds, (chunk) => (
        supabase.from("race_stage_schedule").select("race_id, scheduled_at, game_day")
          .in("race_id", chunk)
          .order("race_id", { ascending: true })
          .order("stage_number", { ascending: true })
      ));
    } catch (schErr) {
      throw new Error(`race_stage_schedule (season horizon): ${schErr.message}`, { cause: schErr });
    }

    // #5272: mål de eksisterende divisioners løbsdags-akser og udled hvor meget der er
    // TILBAGE af sæsonens mål. Uden det får en pulje der vågner midt i sæsonen sin egen
    // naturlige (skæve) akse — altså en anden udviklingstakt end alle andre i spillet.
    const divisionByRaceId = new Map((seasonRaces || []).map((r) => [r.id, r.league_division_id]));
    raceDayPlan = resolveActivationRaceDayTarget({
      stageRows: (sched || []).map((s) => ({
        league_division_id: divisionByRaceId.get(s.race_id) ?? null,
        game_day: s.game_day,
        scheduled_at: s.scheduled_at,
      })),
      from,
      // #4845: sæsonens EGET mål vinder over en måling af naboerne. Måler vi i stedet, arver
      // den nye pulje en skæv akse hvis en af de eksisterende blev bygget uden målet.
      seasonTarget: seasonRaceDayTarget ?? (SEASON_RACE_DAY_TARGET[Number(season.number)] ?? null),
      excludeDivisionId: poolId,
    });
    if (raceDayPlan.raceDayTarget != null) {
      horizon.raceDayTarget = raceDayPlan.raceDayTarget;
      log(`  #5272: løbsdags-mål ${raceDayPlan.raceDayTarget} (sæsonens ${raceDayPlan.seasonRaceDayTarget} − ${raceDayPlan.elapsedRaceDays} afviklede, kilde: ${raceDayPlan.source})`);
      if (raceDayPlan.axisSpread > 0) {
        log(`  ⚠ #5272/#4845: de eksisterende divisioners akser er IKKE ens (spredning ${raceDayPlan.axisSpread} løbsdage) — målet er taget fra den længste`);
      }
    }

    let maxAt = null;
    for (const s of sched || []) {
      const t = Date.parse(s.scheduled_at);
      if (Number.isFinite(t) && (maxAt == null || t > maxAt)) maxAt = t;
    }
    if (maxAt != null) {
      const end = new Date(maxAt);
      const endDayUtc = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
      const realDays = Math.floor((endDayUtc - from.getTime()) / 86_400_000);
      if (realDays < 1) return { skipped: "season-ending", seasonEnd: end.toISOString() };
      horizon.realDays = realDays;
      // #2251 rod-årsag: denne override erstattede HELE kvote-tabellen med kun den
      // aktiverede tiers kvote → tier 1-3 fik kvote 0 i plan-genberegningen → deres
      // selection blev tom → cross-tier dedup så INGEN optagne løb → tier 4 valgte frit
      // fra hele kataloget (prestige-først = Grand Tours). Merge oven på defaults, så
      // de højere tiers' (ikke-appliede) selections stadig optager deres løb i dedup'en.
      // #5658: de højere tiers' kvoter afledes af tætheden (et fuldt standard-vindue), ikke af
      // den hardcodede TIER_GAME_DAY_QUOTA.
      horizon.quotas = {
        ...tierGameDayQuotasFor(DEFAULT_CALENDAR_REAL_DAYS),
        [division.tier]: (TIER_DENSITY[division.tier] ?? 1) * realDays,
      };
    }
  }

  const summary = await materialize({
    supabase, seasonId: season.id, seasonStartDate: season.start_date ?? null,
    from, tiers: [division.tier], dryRun: false, log, ...horizon, ...coverageOverrides,
    // #6367: den aktive saesons nummer afgoer profil-modellen (S5+ = "s5"). Raekken er
    // allerede laest, saa materializeren behoever ikke slaa den op igen.
    seasonNumber: season.number ?? null,
    remainingPoolCalendar: true,
    // #5592: en pulje der vågner midt i sæsonen er ikke en sæsonstart — første-dags-reglen
    // gælder ikke her. Sidste-dags-reglen gælder stadig: horisonten slutter på sæsonens
    // sidste etape-dato, så puljens sidste dag slutter kl. 15 som de øvrige divisioners.
    seasonTransitionAt: null,
  });
  return {
    skipped: null, poolId, tier: division.tier, from: from.toISOString(),
    realDays: horizon.realDays ?? null,
    // #5272: målet OG hvordan det blev udledt — så en aktivering kan efterprøves bagefter
    // uden at skulle regne aksen ud igen. null betyder "intet mål kunne afgøres", ikke
    // "målet var 0".
    raceDayTarget: horizon.raceDayTarget ?? null,
    raceDayPlan,
    ...summary,
  };
}

/**
 * Prepare one extra senior pool by inheriting the still-unstarted races of
 * an ordinary pool. Existing calendars and ongoing stage races are untouched.
 */
export async function prepareExtraSeniorPoolCalendar({
  supabase, tier, season, races, stageRows, ordinaryPoolIds, now,
  loadProfiles = (ids) => fetchAllRowsChunkedIn(ids, (chunk) => supabase.from("race_stage_profiles")
    .select("*").in("race_id", chunk).order("race_id").order("stage_number")),
}) {
  if (!season?.id || ![3, 4].includes(tier) || !Number.isFinite(now?.getTime())) {
    throw new Error("Missing active season, entry division or clock for overflow calendar");
  }
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const firstDay = new Date(today + 86_400_000);
  const horizon = measureOverflowRaceDayHorizon({ stageRows, ordinaryPoolIds, from: firstDay });
  if (horizon.remainingRaceDays === 0) return { seasonId: season.id, horizon, races: [] };

  const axes = measureDivisionRaceDayAxes({ stageRows, from: firstDay });
  const schedules = new Map();
  for (const stage of stageRows) {
    const rows = schedules.get(stage.race_id) ?? [];
    rows.push(stage);
    schedules.set(stage.race_id, rows);
  }
  let source;
  for (const poolId of [...ordinaryPoolIds].sort((a, b) => Number(a) - Number(b))) {
    const elapsed = axes.get(String(poolId)).elapsedRaceDays;
    const entries = races.filter((race) => race.league_division_id === poolId && race.status === "scheduled"
      && race.stages_completed === 0 && race.pool_race_id != null).flatMap((race) => {
      const stages = schedules.get(race.id) ?? [];
      if (stages.length !== race.stages
        || stages.some((stage) => Date.parse(stage.scheduled_at) < firstDay.getTime())) return [];
      return [{
        race,
        // #9700: keep the season's own numbers. Counting from 0 again reused numbers that
        // riders from the other pools had already trained and raced on.
        schedule: stages,
      }];
    });
    const copiedStages = entries.flatMap((entry) => entry.schedule);
    const axisLength = copiedStages.reduce((max, stage) => Math.max(max, stage.game_day + 1), 0);
    if (axisLength - elapsed === horizon.remainingRaceDays) {
      source = { entries, elapsed };
      break;
    }
  }
  if (!source) throw new Error("Whole future races cannot cover the remaining ordinary race days");
  assertOverflowCalendarFits({
    stageRows: source.entries.flatMap((entry) => entry.schedule), horizon, elapsedRaceDays: source.elapsed,
  });

  const profilesByRace = new Map();
  for (const profile of await loadProfiles(source.entries.map((entry) => entry.race.id))) {
    const rows = profilesByRace.get(profile.race_id) ?? [];
    rows.push(profile);
    profilesByRace.set(profile.race_id, rows);
  }
  const preparedRaces = source.entries.map(({ race, schedule }) => {
    const profiles = profilesByRace.get(race.id);
    if (profiles?.length !== race.stages) throw new Error("An overflow source race is missing a stage profile");
    const id = randomUUID();
    const start = schedule.find((stage) => stage.stage_number === 1);
    if (!start) throw new Error("An overflow source race is missing its first stage");
    if (!Number.isInteger(race.game_day_start)) throw new Error("An overflow source race is missing its calendar day");
    return {
      race: {
        id,
        name: race.name,
        pool_race_id: race.pool_race_id,
        race_class: race.race_class,
        race_type: race.race_type,
        stages: race.stages,
        edition_year: race.edition_year,
        scheduled_for: start.scheduled_at,
        // #10021: the calendar day in the season, like every other race. The stage's game_day
        // counts several race days per date, and seasonRaceDays.js would count both.
        game_day_start: race.game_day_start,
      },
      profiles: profiles.map((profile) => ({ ...toStageProfileRow(id, profile), is_manual: profile.is_manual === true })),
      schedule: schedule.map(({ stage_number, scheduled_at, game_day }) => ({
        race_id: id, stage_number, scheduled_at, game_day,
      })),
    };
  });
  return { seasonId: season.id, horizon, races: preparedRaces };
}
