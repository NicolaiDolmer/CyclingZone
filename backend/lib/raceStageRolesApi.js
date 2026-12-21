// backend/lib/raceStageRolesApi.js
// Race Engine v3 (#2224), slice S3 (#2034) — GET/PUT /api/races/:raceId/stage-roles.
// Ren validering + DB-operationer (kaldes fra routes/api.js), mønster fra
// raceSelection.js. Fejl returneres som snake_case-koder (errors[0] til brugeren).
//
// #2034: dette endpoint er BEVIDST tilladt mens løbet er LIVE (status='scheduled',
// stages_completed>0) — taktik-skift undervejs (rolle/effort for KOMMENDE etaper)
// er hele pointen. Det omgår IKKE lineup-frysningen (#1825/selection_race_started):
// frysningen gælder STARTFELTET (race_entries — hvem der overhovedet er udtaget),
// ikke fremtidige etapers roller. Kun løbets FÆRDIGGØRELSE (status='completed')
// lukker for redigering; kørte etapers rækker (stage_number <= stages_completed)
// røres desuden ALDRIG, uanset request-body. #6095: heller ikke etaper hvis start
// er passeret, og et gem skriver kun de etaper klienten har ændret.

import { VALID_RACE_ROLES, VALID_EFFORTS_FIVE_STEP } from "./raceRoles.js";
import { readStartRoles, confirmedStartEntries } from "./raceStartRescueRoles.js";
import { loadAbandonedRiderIds } from "./raceIncidents.js";
import { buildRouteMatch, ROUTE_MATCH_STAGE_COLUMNS } from "./routeMatch.js"; // #6207
import { ABILITY_KEYS } from "./raceSimulator.js";
import { fetchAllRows } from "./supabasePagination.js";
import { isStageLocked } from "./raceTeamOrdersApi.js";
import { stageVersions } from "./stageRolesWriteScope.ts";
import { teamWillStart, loadTeamsInStartedField, overlapRuleApplies, loadStartDaySpentRiderIds } from "./raceStartOutlook.js";
import { splitWithdrawals } from "./raceWithdrawal.js"; // #6740
import { loadFatigueOutStages7715, loadStageStartFatigues7715, raceTimeLimitFatigue7715Applies, timeLimitRiskByRider7715 } from "./timeLimitFatigue7715.js"; // #7715, #7890
import { loadRaceTrainNowLock } from "./trainNowLock.js"; // #6740
import { loadSpentRaceDays } from "./raceSpentDays.js"; // #6740
import {
  applyRiderEligibilityFilter, raceSquadOf, isRiderInjured, raceSelectionReferenceDateStr,
} from "./riderEligibility.js";
import { copenhagenDateString } from "./copenhagenTime.js";
import { surfaceFatigueNow7801 } from "./raceSelection.js"; // #7801

// #5945: stiller holdet op i løbet? Samme regel som trænings-badget og frontendens
// partialSquadOutlook (raceStartOutlook.teamWillStart): udtagne + frie egnede ryttere i
// løbets trup skal nå startgulvet. Frie = holdets løbs-berettigede ryttere i truppen der
// hverken er udtaget her eller skadet på løbets startdato.
//
// BEVIDST KONSERVATIVT: en rytter bundet i et ANDET løb samme dag trækkes ikke fra de
// frie her, så udsigten overvurderer de frie og fejler mod "stiller op". Banneret
// "stiller ikke op" vises derfor kun når holdet entydigt ikke kan nå gulvet. Ren
// berigelse: ALDRIG throw, enhver fejl giver { starts: true } (som før #5945).
//
// #6740: et afmeldt hold og et hold der ikke kom med i det faktiske felt (fjernet ved
// start) får ikke længere en taktik-matrix (Friis 16/10: "Lineup locked" + taktik for et
// løb holdet ikke kørte). Før start tæller Train now-låste ryttere ikke som frie.
async function loadStartOutlook({ supabase, race, teamId, entryRiderIds, now = new Date() }) {
  const fallback = { starts: true, min: teamWillStart({}).min, reason: null };
  try {
    const { data: wRows, error: wErr } = await supabase.from("race_withdrawals")
      .select("race_id, withdrawn_reason").eq("team_id", teamId).eq("race_id", race.id);
    if (wErr) return fallback;
    const { withdrawn, didNotStart } = splitWithdrawals(wRows);
    // #6740: holdet blev fjernet ved start og frigivet med en "did_not_start"-afmelding.
    if (didNotStart.has(race.id)) return teamWillStart({ stagesCompleted: race.stages_completed ?? 1, inField: false });
    if (withdrawn.has(race.id)) return teamWillStart({ withdrawn: true });
    const stagesCompleted = race.stages_completed ?? 0;
    if (stagesCompleted > 0) {
      const inField = (await loadTeamsInStartedField({ supabase, raceIds: [race.id], teamId })).get(race.id) ?? null;
      return teamWillStart({ stagesCompleted, inField });
    }
    const { data: roster, error: rosterErr } = await applyRiderEligibilityFilter(
      // pagination-safe: .eq("team_id") afgraenser til ÉT holds egen trup (typisk < 30 ryttere),
      // langt under PostgREST's 1000-raekkers-loft.
      supabase.from("riders").select("id").eq("team_id", teamId),
      { squad: raceSquadOf(race) },
    );
    if (rosterErr) return fallback;
    const rosterIds = (roster || []).map((r) => r.id);
    const candidateIds = [...new Set([...rosterIds, ...entryRiderIds])];
    let injuredIds = new Set();
    if (candidateIds.length) {
      const { data: cond, error: condErr } = await supabase
        .from("rider_condition").select("rider_id, injured_until").in("rider_id", candidateIds);
      if (!condErr) {
        const todayStr = raceSelectionReferenceDateStr(race, copenhagenDateString(now));
        injuredIds = new Set((cond || []).filter((c) => isRiderInjured(c.injured_until ?? null, todayStr)).map((c) => c.rider_id));
      }
    }
    const entered = new Set(entryRiderIds);
    const locked = (await loadRaceTrainNowLock({ supabase, raceId: race.id, riderIds: rosterIds })).riderIds;
    // #6740: kun udtagne der stadig er i løbets trup tæller (motoren dropper solgte,
    // akademi- og pensionerede ryttere før gulvet); ellers kunne regel B redde et hold her,
    // som motoren fjerner.
    // #6740 (Codex P2): en rytter der allerede har brugt løbsdagen fjernes også før regel B
    // og fyldes aldrig ind. Best-effort: svigter opslaget, tæller ingen som spent.
    const spentRows = await loadSpentRaceDays({ supabase, raceId: race.id, riderIds: [...new Set([...entryRiderIds, ...rosterIds])] }).catch(() => []);
    const spent = new Set(spentRows.map((row) => row.rider_id));
    // #6739: kun spent på startdagen er overlap (regel A, kun etapeløb).
    const spentStart = overlapRuleApplies(race) ? await loadStartDaySpentRiderIds({ supabase, raceId: race.id, spentRows }) : new Set();
    const rosterSet = new Set(rosterIds);
    const keptEntryIds = [...new Set(entryRiderIds)].filter((id) => rosterSet.has(id) && !spent.has(id));
    return teamWillStart({
      entryCount: keptEntryIds.filter((id) => !injuredIds.has(id)).length,
      // #6740 regel B: skadede udtagne holder holdet i løbet med de raske der er tilbage.
      injuredEntryCount: keptEntryIds.filter((id) => injuredIds.has(id)).length,
      freeEligibleCount: rosterIds.filter((id) => !entered.has(id) && !injuredIds.has(id) && !locked.has(id) && !spent.has(id)).length,
      // #6739 regel A: ryttere der har kørt et andet løb samme løbsdag giver start med mindst 4
      // (bundne ryttere tælles allerede som frie her, se BEVIDST KONSERVATIVT ovenfor).
      overlapCount: rosterIds.filter((id) => spentStart.has(id) && (entered.has(id) || (!injuredIds.has(id) && !locked.has(id)))).length,
      stagesCompleted,
    });
  } catch {
    // best-effort: ren berigelse, fejler mod "stiller op" (som før #5945).
    return fallback;
  }
}

/**
 * Ren validering af en PUT-body. Ingen DB. Fejlrækkefølge (errors[0] til brugeren,
 * spejler raceSelection.validateSelection's mønster): løb completed → stage-lås →
 * fremmed rytter → ugyldig rolle → ugyldig effort → rolle-overlap → dublet.
 *
 * @param {{
 *   overrides: Array<{stage_number, rider_id, race_role, effort}>,
 *   raceCompleted: boolean,
 *   stageCount: number,
 *   stagesCompleted: number,
 *   teamRiderIds: Set<string>,
 *   baseRoleByRider: Map<string, string|null>,
 *   abandonedRiderIds: Set<string>,
 * }} args
 * @returns {{ok: boolean, errors: string[]}}
 */
export function validateStageRoleOverrides({
  overrides = [],
  raceCompleted = false,
  stageCount = 0,
  stagesCompleted = 0,
  teamRiderIds = new Set(),
  baseRoleByRider = new Map(),
  abandonedRiderIds = new Set(),
  // #5981: delt kaptajn kun i loeb paa s5_profiles_v3+ (raceSelection.raceAllowsCoCaptain). Default FALSE.
  coCaptainAllowed = false,
}) {
  if (raceCompleted) return { ok: false, errors: ["stage_roles_race_completed"] };
  if (!Array.isArray(overrides)) return { ok: false, errors: ["stage_roles_invalid_body"] };

  const errors = [];

  for (const o of overrides) {
    const sn = o?.stage_number;
    if (!Number.isInteger(sn) || sn < 1 || sn > stageCount || sn <= stagesCompleted) {
      errors.push("stage_roles_stage_locked");
      break;
    }
  }
  for (const o of overrides) {
    if (!teamRiderIds.has(o?.rider_id)) { errors.push("stage_roles_rider_not_entered"); break; }
  }
  // #4538: en udgået/skadet rytter (race_incidents.outcome='abandon' — dækker
  // BÅDE styrt-DNF og skadet-inden-etapestart) kører ikke de resterende etaper.
  // Motoren ekskluderer ham allerede (raceRunner via loadAbandonedRiderIds) —
  // en ny taktik-override for ham ville derfor blive gemt uden nogensinde at
  // blive læst, og fladen ville løbe stille løbet fra virkeligheden.
  for (const o of overrides) {
    if (abandonedRiderIds.has(o?.rider_id)) { errors.push("stage_roles_rider_abandoned"); break; }
  }
  for (const o of overrides) {
    if (!VALID_RACE_ROLES.includes(o?.race_role)) { errors.push("stage_roles_invalid_role"); break; }
    // #5981: et aeldre loeb kender ikke rollen; samme fejlkode som en ukendt rolle.
    if (o?.race_role === "co_captain" && !coCaptainAllowed) { errors.push("stage_roles_invalid_role"); break; }
    // #5982: luksushjaelper har samme v3-gate (coCaptainAllowed = raceAllowsCoCaptain).
    if (o?.race_role === "luxury_helper" && !coCaptainAllowed) { errors.push("stage_roles_invalid_role"); break; }
  }
  // #4632: femtrins-intentionen (kontakten fjernet, krav 5): alle fem trin.
  for (const o of overrides) {
    if (!VALID_EFFORTS_FIVE_STEP.includes(o?.effort)) { errors.push("stage_roles_invalid_effort"); break; }
  }

  // >1 captain, >1 sprint_captain eller >1 hunter pr. etape for holdet — talt
  // på den EFFEKTIVE rolle (override → basis-rolle), ikke på bodyens rækker
  // alene.
  //
  // #4344: bodyen indeholder per kontrakt KUN celler der afviger fra basis-
  // rollen (frontendens diffToOverrides), så en urørt basis-kaptajn er aldrig
  // med i den. En tælling over bodyen alene så derfor præcis 1 kaptajn i det
  // ene tilfælde hvor der reelt var 2: basis-kaptajnen urørt + én forfremmet
  // hjælper. 3+ kaptajner blev afvist korrekt (2+ overrides), 2 slap igennem.
  // Motoren tog så den sidste af de to (raceSimulator.buildTeamContext) og gav
  // beskyttelsen til en rytter spilleren ikke havde valgt.
  //
  // #4746/#2405: `hunter` var udeladt her, selvom holdudtagelsen
  // (`race_entries`) allerede håndhæver den unikt via
  // `uq_race_entries_hunter` (database/2026-06-12-race-entries-roles.sql).
  // Gabet lod 119 af 760 hold-etape-hunter-grupper stå med mere end én hunter
  // samtidig (op til 6), målt 3/9 — se decision-spec §5 (option A) og
  // RACE_ENGINE_RULES.md §7 modsigelse 12. `hunter` er nu med her, og siden
  // #4613 er DENNE guard den ENESTE håndhævelse af reglen: rollen sættes ikke
  // længere pr. etape i UI'et (den gælder hele løbet, ejer 6/9), så frontendens
  // gamle EXCLUSIVE_ROLES/demoteOtherHoldersOfRole er væk sammen med etape-
  // taktik-matrixen. Et gem afvises konsekvent hvis en klient alligevel sender
  // to ledere for samme etape. Ingen DB-constraint tilføjet her — 119 eksisterende
  // grupper ville brække en unique-indeks med det samme, og en oprydning af
  // eksisterende data er ejer-gated (destruktivt), ikke en sidegevinst ved
  // denne visnings-fejl.
  //
  // Kun etaper der optræder i bodyen kan overhovedet få en ny leder: en etape
  // uden overrides falder tilbage til race_entries alene, hvor de partielle
  // unique-indexes (uq_race_entries_captain/_sprint_captain/_hunter) allerede
  // garanterer højst én af hver pr. (løb, hold).
  //
  // #5202: en udgået/skadet basis-indehaver af en eksklusiv rolle tæller
  // IKKE med. Et styrt ændrer aldrig race_entries.race_role (basis-rollen
  // består "på papiret"), men rytteren kører ikke flere etaper — samme
  // eksklusion som raceRunner/#4538 allerede bruger til at holde ham ude af
  // motoren. Uden denne linje så guarden den udgåede kaptajn som stadig
  // aktiv, og en forfremmet ny kaptajn blev afvist som et falsk overlap.
  const stagesInBody = [...new Set(overrides.map((o) => o?.stage_number))];
  const roleOverlap = stagesInBody.some((stageNumber) => {
    const rowsForStage = overrides.filter((o) => o?.stage_number === stageNumber);
    const overriddenRiders = new Set(rowsForStage.map((o) => o?.rider_id));
    return ["captain", "sprint_captain", "hunter", "co_captain", "luxury_helper"].some((role) => { // #5981/#5982: hoejst én delt kaptajn / luksushjaelper
      let count = rowsForStage.filter((o) => o?.race_role === role).length;
      // Ryttere UDEN override på etapen beholder deres basis-rolle —
      // medmindre de er udgået, for så tæller de slet ikke (#5202).
      for (const riderId of teamRiderIds) {
        if (
          !overriddenRiders.has(riderId) &&
          !abandonedRiderIds.has(riderId) &&
          baseRoleByRider.get(riderId) === role
        ) count += 1;
      }
      return count > 1;
    });
  });
  if (roleOverlap) errors.push("stage_roles_role_overlap");

  // #5981: en EFFEKTIV delt kaptajn (override eller urørt, ikke-udgaaet basis-rolle) kraever
  // en kaptajn paa etapen (override eller basis-rolle; en udgaaet basis-kaptajn taeller, saa
  // arven efter et styrt ikke blokeres). Samme regel som validateSelection.
  const coWithoutCaptain = stagesInBody.some((stageNumber) => {
    const rowsForStage = overrides.filter((o) => o?.stage_number === stageNumber);
    const overriddenRiders = new Set(rowsForStage.map((o) => o?.rider_id));
    const inheritedCo = [...teamRiderIds].some((riderId) =>
      !overriddenRiders.has(riderId) && !abandonedRiderIds.has(riderId) && baseRoleByRider.get(riderId) === "co_captain");
    if (!inheritedCo && !rowsForStage.some((o) => o?.race_role === "co_captain")) return false;
    if (rowsForStage.some((o) => o?.race_role === "captain")) return false;
    for (const riderId of teamRiderIds) {
      if (!overriddenRiders.has(riderId) && baseRoleByRider.get(riderId) === "captain") return false;
    }
    return true;
  });
  if (coWithoutCaptain) errors.push("stage_roles_co_captain_requires_captain");

  // Dublet (stage, rider) i body.
  const keys = overrides.map((o) => `${o?.stage_number}:${o?.rider_id}`);
  if (new Set(keys).size !== keys.length) errors.push("stage_roles_duplicate");

  return { ok: errors.length === 0, errors };
}

/**
 * Kontekst til GET-endpointet + PUT-validering: holdets ryttere i løbets
 * race_entries (navn + basis-race_role) og holdets eksisterende race_stage_roles-
 * overrides for ALLE etaper (også kørte — frontend viser låst historik).
 *
 * @param {{supabase, race: {id, stages, stages_completed}, teamId: string}} args
 */
// `now` er injicérbart (AGENTS.md regel 16: tests læser aldrig vægur-tiden).
export async function getStageRolesContext({ supabase, race, teamId, now = new Date(), forWrite = false }) {
  const { data: stored, error: entriesErr } = await readStartRoles(columns =>
    supabase.from("race_entries").select(columns).eq("race_id", race.id).eq("team_id", teamId));
  if (entriesErr) throw new Error(`race_entries: ${entriesErr.message}`);

  const rawRoleByRider = new Map((stored || []).map(e => [e.rider_id, e.race_role ?? null]));
  const entries = await confirmedStartEntries(supabase, stored || []);
  const riderIds = entries.map(e => e.rider_id);

  let ridersById = new Map();
  if (riderIds.length) {
    const { data: riderRows, error: riderErr } = await supabase
      .from("riders")
      .select("id, firstname, lastname")
      .in("id", riderIds);
    if (riderErr) throw new Error(`riders: ${riderErr.message}`);
    ridersById = new Map((riderRows || []).map((r) => [r.id, r]));
  }

  // #4538: rytterens deltagerstatus (udgået/skadet = 'abandon', samme kilde
  // som raceRunner bruger til at ekskludere ham fra kommende etapers felt).
  // Slås kun op når holdet har ryttere i løbet — spejler riders/overrides-
  // opslagene ovenfor.
  let abandonedRiderIds = new Set();
  if (riderIds.length) {
    abandonedRiderIds = await loadAbandonedRiderIds({ supabase, raceId: race.id });
  }

  // #4613 (holdfanen på løbssiden): fit / form / træthed pr. rytter. PRÆCIS de
  // tre tal holdudtagelses-panelet allerede viser (RaceSelectionPanel via
  // GET /selection → buildRiderRows: `suitability`, `rider_condition.form`,
  // `rider_condition.fatigue`) — samme kilder, samme skala, ingen anden
  // afledning. Uden dem taber Holdfanen sine kolonner i det øjeblik løbet er
  // startet, fordi /selection selv gater på race.status === 'scheduled'.
  //
  // FIT = løbs-snittet (suitabilityScore over løbets etape-profiler), ikke en
  // per-etape-værdi: rollen og udtagelsen gælder HELE løbet, så kolonnen skal
  // sige det samme hele vejen igennem. Ingen profiler / ingen evner → null
  // (degraderer til "—" på fladen, aldrig et opdigtet tal).
  // #4992 (spillerønske egomadsen 7/9): Taktik-fanens rute-match-kolonne skal
  // vise egnetheden mod DEN VALGTE ETAPE, ikke løbets snit — man sætter jo
  // taktik til én dag ad gangen. Tallene beregnes her fordi evnerne og etape-
  // profilerne ALLEREDE hentes til `fit` lige nedenfor: samme kald, samme
  // terrainScore, ét ekstra felt. Ingen ny tabel, intet nyt endpoint, og ingen
  // rå evne-tal på klienten (fog of war) — kun det færdige 0-100-tal.
  let stageFitByRider = new Map();
  let fitByRider = new Map();
  let conditionByRider = new Map();
  // #7715: maerket foer etapen (kun kommende etaper) og forklaringen efter den.
  let timeLimitRiskByRider = {};
  let fatigueOutStageByRider = new Map();
  /** @type {Map<string, number|null>|null} */
  let liveFatigue = null; // #7801
  if (riderIds.length) {
    const [abilitiesRes, conditionRes, profileRows] = await Promise.all([
      supabase.from("rider_derived_abilities").select(["rider_id", ...ABILITY_KEYS].join(", ")).in("rider_id", riderIds),
      supabase.from("rider_condition").select("rider_id, form, fatigue").in("rider_id", riderIds),
      // #3331: race_stage_profiles er deny-listed, fordi PostgREST TAVST kapper
      // et svar ved 1000 rækker. Et enkelt løb har langt færre etaper end det,
      // men guarden ratcheter på FORMEN og ikke på dagens tal — og et løb er
      // netop den slags "kan ikke blive stort" der har fejlet før. fetchAllRows
      // koster ét kald ekstra i værste fald og fjerner spørgsmålet helt.
      // .catch: samme ærlige degradering som de to andre (fetchAllRows kaster,
      // hvor PostgREST-klienten returnerer {error}).
      fetchAllRows(() => supabase.from("race_stage_profiles")
        .select(ROUTE_MATCH_STAGE_COLUMNS)
        .eq("race_id", race.id)
        .order("stage_number", { ascending: true })).catch(() => null),
    ]);
    // Degradér ærligt: en fejl på nogen af de tre må ALDRIG vælte taktik-
    // fladen — den er stadig fuldt brugbar uden kolonnerne.
    const stages = profileRows || [];
    if (!abilitiesRes.error && stages.length) {
      // #6207: samme tal som holdudtagelsen og sæsonmatrixen (routeMatch.js).
      const routeMatch = buildRouteMatch({ race, stages });
      fitByRider = new Map((abilitiesRes.data || []).map((ab) => [ab.rider_id, routeMatch.race(ab)]));
      // Nøglet på stage_number, ikke på arrayets indeks: et løb kan mangle en
      // profil-række, og så ville et indeks-array tavst forskyde etaperne.
      stageFitByRider = new Map((abilitiesRes.data || []).map((ab) => [ab.rider_id, routeMatch.stagesByNumber(ab)]));
    }
    if (!conditionRes.error) {
      conditionByRider = new Map((conditionRes.data || []).map((c) => [c.rider_id, c]));
    }
    if (!abilitiesRes.error && !conditionRes.error && stages.length && await raceTimeLimitFatigue7715Applies({ supabase, race })) {
      const riskRiders = (abilitiesRes.data || []).map((ab) => ({ rider_id: ab.rider_id, abilities: ab, fatigue: conditionByRider.get(ab.rider_id)?.fatigue }));
      const riskStages = stages.filter((s) => s.stage_number > (race.stages_completed ?? 0));
      timeLimitRiskByRider = timeLimitRiskByRider7715({
        riders: riskRiders,
        stages: riskStages,
        race,
        // #7890: traetheden ved etapens start, som motoren ser den (datoens tidligere etaper med).
        fatigueAtStage: await loadStageStartFatigues7715({ supabase, race, teamId, riders: riskRiders, stages }),
      });
    }
    fatigueOutStageByRider = await loadFatigueOutStages7715({ supabase, race, riderIds: riderIds.filter((id) => abandonedRiderIds.has(id)) });
    // #7801: samme tal som Træningssiden og Udtagelsen, ved løbets næste etape. Slukket: null.
    // Maerket ovenfor regner selv datoens etaper oveni og bruger derfor stadig aabningen.
    if (!conditionRes.error) {
      liveFatigue = await surfaceFatigueNow7801({
        supabase, race, stages, conditions: conditionRes.data || [], teamId, now,
        abilityByRider: abilitiesRes.error ? null : new Map((abilitiesRes.data || []).map((ab) => [ab.rider_id, ab])),
      });
    }
  }

  const riders = (entries || []).map((e) => {
    const r = ridersById.get(e.rider_id);
    const cond = liveFatigue && conditionByRider.has(e.rider_id)
      ? { ...conditionByRider.get(e.rider_id), fatigue: liveFatigue.get(e.rider_id) ?? null }
      : conditionByRider.get(e.rider_id);
    return {
      rider_id: e.rider_id,
      name: [r?.firstname, r?.lastname].filter(Boolean).join(" ") || null,
      race_role: e.race_role ?? null,
      abandoned: abandonedRiderIds.has(e.rider_id),
      fit: fitByRider.get(e.rider_id) ?? null,
      // #4992: { [stage_number]: 0-100 }. null når evner eller profiler mangler
      // — fladen viser da "—", aldrig et opdigtet tal.
      stage_fit: stageFitByRider.get(e.rider_id) ?? null,
      form: cond?.form ?? null,
      fatigue: cond?.fatigue ?? null,
      // #7715: kun naar der er noget at vise; aldrig et tal. Slukket kontakt = felterne findes ikke.
      ...(timeLimitRiskByRider[e.rider_id] ? { time_limit_risk: timeLimitRiskByRider[e.rider_id] } : {}),
      ...(fatigueOutStageByRider.has(e.rider_id) ? { time_limit_out_stage: fatigueOutStageByRider.get(e.rider_id) } : {}),
    };
  });

  let rawOverrides = [];
  if (rawRoleByRider.size) {
    const { data: overrideRows, error: ovErr } = await supabase
      .from("race_stage_roles")
      .select("stage_number, rider_id, race_role, effort")
      .eq("race_id", race.id)
      .in("rider_id", [...rawRoleByRider.keys()]);
    if (ovErr) throw new Error(`race_stage_roles: ${ovErr.message}`);
    rawOverrides = overrideRows || [];
  }
  const overrides = rawOverrides.filter(row => riderIds.includes(row.rider_id));

  // #6095: etaper hvis start er passeret er laast for skrivning, samme regel som
  // ordrerne (raceTeamOrdersApi.isStageLocked), ogsaa foer stages_completed bumpes.
  // Ét løbs etaper (≤ ~21) — pagineret alligevel, så PostgREST-cap'en aldrig
  // kan skjule en etape (pagination-guard, #3331). Kaster ved fejl.
  const schedRows = await fetchAllRows(() => supabase
    .from("race_stage_schedule")
    .select("stage_number, scheduled_at")
    .eq("race_id", race.id)
    .order("stage_number", { ascending: true }));
  const timeLockedStages = new Set(
    (schedRows || [])
      .filter((s) => isStageLocked({ stageNumber: s.stage_number, stagesCompleted: race.stages_completed ?? 0, scheduledAt: s.scheduled_at, now }))
      .map((s) => s.stage_number),
  );

  // #5945: kun relevant når holdet har en udtagelse at vise taktik for.
  const start_outlook = riderIds.length
    ? await loadStartOutlook({ supabase, race, teamId, entryRiderIds: riderIds, now })
    : { starts: true, min: teamWillStart({}).min, reason: null };

  return {
    stages_completed: race.stages_completed ?? 0,
    start_outlook,
    stage_count: race.stages ?? 0,
    riders,
    ...(forWrite ? { rawRoleByRider, rawOverrides } : {}),
    overrides,
    teamRiderIds: new Set(riderIds),
    // #4344: basis-rollen pr. rytter (race_entries.race_role) — validatoren
    // skal kunne tælle EFFEKTIVE roller, ikke kun bodyens. Samme felt som
    // raceTeamOrdersApi.getTeamOrdersContext returnerer.
    baseRoleByRider: new Map(riders.map((r) => [r.rider_id, r.race_role])),
    // #4538: PUT-validatoren afviser overrides for disse.
    abandonedRiderIds,
    // #6095: skrive-scope + samtidigheds-tjek pr. etape (stageRolesWriteScope.ts).
    timeLockedStages,
    stage_versions: stageVersions(overrides),
  };
}

/**
 * REPLACE-semantik for holdets ryttere på PRÆCIS de etaper i `stages` (#6095:
 * kun de etaper klienten har ændret; stageRolesWriteScope.resolveWriteScope har
 * allerede afvist kørte og tidslåste etaper). Andre etapers rækker røres ALDRIG.
 * Delete-then-insert i ÉN sekvens — ingen RPC (lav volumen, ejer-hold).
 *
 * @param {{supabase, raceId, teamRiderIds: Set<string>, stages: number[], overrides: Array}} args
 */
export async function saveStageRoleOverrides({ supabase, raceId, teamRiderIds, stages, overrides, now = new Date() }) {
  const riderIds = [...teamRiderIds];
  if (!Array.isArray(stages) || stages.length === 0) return;
  if (riderIds.length) {
    const { error: delErr } = await supabase
      .from("race_stage_roles")
      .delete()
      .eq("race_id", raceId)
      .in("stage_number", stages)
      .in("rider_id", riderIds);
    if (delErr) throw new Error(`race_stage_roles delete: ${delErr.message}`);
  }
  if (overrides.length) {
    const rows = overrides.map((o) => ({
      race_id: raceId,
      stage_number: o.stage_number,
      rider_id: o.rider_id,
      race_role: o.race_role,
      effort: o.effort,
      updated_at: now.toISOString(),
    }));
    const { error: insErr } = await supabase.from("race_stage_roles").insert(rows);
    if (insErr) throw new Error(`race_stage_roles insert: ${insErr.message}`);
  }
}
