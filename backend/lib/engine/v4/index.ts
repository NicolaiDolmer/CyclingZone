// backend/lib/engine/v4/index.ts
// Race Engine v4 F2 (#4030): orkestrering — init -> segment-loop -> finale -> emission.
// SSOT: docs/superpowers/specs/2026-08-21-race-engine-v4-f2-core-design.md §2.
//
// Én deterministisk funktion: samme input => byte-identisk output (§2 invariant 1).
// REN — ingen import fra oevrigt backend.

import type {
  MechanicHooks,
  RiderLoad,
  StageIncident,
  StageInput,
  StageOutput,
  StagePassage,
  StageResult,
  TimelineEvent,
} from "./types.ts";
import { runSegmentLoop, type SegmentLoopResult } from "./segmentLoop.ts";
import { isBreakawayWin, settleBreakawaySurvivedEvents } from "./groups.ts";
import { climbSelectionHook } from "./mechanics/climbSelection.ts";
import { descentHook } from "./mechanics/descent.ts";
import { breakawayHook } from "./mechanics/breakaway.ts";
import { isS5V2BreakawayWin, withWinnerEscapeOutcome } from "./mechanics/chaseGroup.ts";
import { applyThreeKmRuleToResults, incidentHook } from "./mechanics/incidents.ts";
import { cobblesHook } from "./mechanics/cobbles.ts";
import { teamPlayHook } from "./mechanics/teamPlay.ts";
// M9 (#2770, #2413, ejer-beslutning 6/9): passager — bjergpoint, spurtpoint og
// bonussekunder. Se wiring-blokken i simulateStageV4 for hvorfor maalpassagen
// bygges efter finalen og ikke i segment-loopet.
import {
  buildFinishPassages,
  clampPassageBonusToPerRiderCap,
  passageTotals,
  passagesHook,
  passagesToTimelineEvents,
  sortPassages,
} from "./mechanics/bonusSeconds.ts";
import { finaleHook } from "./finale.ts";
import { winTypeFromFinaleEvents } from "./winType.ts";
import { sortTimeline } from "./timeline.ts";
// M15 (#2582, ejer-beslutning 6/9): tidsgraensen. Se wiring-blokken i
// simulateStageV4 nedenfor for hvorfor den koeres netop dér.
import {
  applyReinstatementPointPenalty,
  applyTimeLimit,
  reinstatedRiderIdsOf,
  timeLimitFatigue7715On,
  timeLimitTuningFor,
  type TimeLimitJuryInput,
} from "./mechanics/timeLimit.ts";
// M13 (#3463/#2412, ejer-beslutning 6/9): holdtidskoerslen. Den er IKKE et hook
// i segment-loopet men en hel ALTERNATIV etape-model (ét hold = én gruppe der
// koerer sammen), saa den forgrenes i simulateStageV4 — se TTT-blokken dér.
import { simulateTeamTimeTrialStage } from "./mechanics/teamTimeTrial.ts";
import { summitFinishSingleFor } from "./mechanics/komJersey6937.ts";
import { teamRostersFromStartlist } from "./adapters/teamRosterAdapter.ts";
// #5576: enkeltstarten. Samme kerne som holdtidskoerslen, én rytter pr. enhed —
// se ITT-blokken i simulateStageV4 og mechanics/individualTimeTrial.ts's filhoved.
import { isIndividualTimeTrial, simulateIndividualTimeTrialStage } from "./mechanics/individualTimeTrial.ts";
import { isOrdersGcV3OrLater, isS5ProfilesV2OrLater, usesSharedGroupTime } from "../../raceEngineRulesRevision.ts";
import { dayForm6649On } from "./mechanics/dayForm6649.ts"; // #6649
export { dayWordEvents7725 } from "./mechanics/dayForm6649.ts"; // #7725: kun til broen, motoren kalder den aldrig
import { withPointPlace } from "./exactPlace.ts";
import { stageInputForRulesRevision } from "./s5Profiles.ts";
import { chaseFilmEvents8824 } from "./mechanics/chaseFilm8824.ts";
import { compareIds } from "../../compareIds.ts";

// Fase C-wiring (#4030) + F3-wiring (#4615, #2944, #3855): de rigtige
// M2/M3/M4/M5/M8/M10-
// implementeringer. M6 (leadout) kaldes inde fra finaleHook, M14 (AI-taktik)
// producerer ordrer OPSTROEMS og naar kernen som `StageInput.orders` — der er
// derfor ikke et hook for hver mekanik, kun for dem der raekker ind i
// segment-loopet. Harness/tests kan stadig injicere egne hooks via
// runSegmentLoop direkte.
//
// FASEAFGRAENSNING (opdateret 6/9, #2944 + #3855 + #4885 + #4246 + #2770;
// M12-linjen rettet 24/9, #5579).
// Audit'en 5/9 talte otte faerdige mekanikker uden ét eneste kaldssted. M10
// (incidents), M8 (brosten/grus), M7 (distance-slid), M11 (vejr), M16
// (holdspil) og M9 (passager/bonussekunder) er nu KOBLET IND og staar altsaa
// ikke laengere paa den liste. M7 og M11 har med vilje INTET hook her: de
// rammer den baeredygtige troeskel i selve segmentloekken (segmentLoop.ts's
// `riderCpForSegment`) og er dermed ikke terraen-udloeste hooks men et lag
// under dem. M11's anden arm — vejr-forstaerket styrt-risiko — ligger i
// mechanics/descent.ts og mechanics/cobbles.ts.
// M12 (effort) er ogsaa koblet ind (#4632, 6/9) og har af samme grund INTET
// hook her: rytterens eget indsatsvalg ganges paa kraftkravet i
// segmentLoop.ts's `tickGroupRiders` (`applyEffortToDemand`, se M12-blokken
// dér) og i enkeltstarten (mechanics/individualTimeTrial.ts).
// (M16/holdspillet gav `Entrant.team_id`, forudsaetningen for M13/
// holdtidskoerslen, der er wiret 6/9 som forgreningen i simulateStageV4
// nedenfor. Ordre-adapteren kaldes af broen.)
export const LIVE_MECHANIC_HOOKS: MechanicHooks = {
  climbSelection: climbSelectionHook,
  descent: descentHook,
  finale: finaleHook,
  breakaway: breakawayHook,
  incidents: incidentHook,
  // M8 (#3855, ejer-beslutning 6/9): brosten-/grus-sektorer. Kaldes paa
  // cobbles-segmenter af segmentLoop.ts.
  cobbles: cobblesHook,
  // M16 (#4246, ejer-beslutning 1 5/9): holdspillet — kaptajnen beskyttes,
  // hjaelperen betaler. Kaldes paa HVERT segment af segmentLoop.ts, som det
  // foerste hook. Kraever `Entrant.team_id`; en startliste uden hold-id
  // (fixtures, haandbyggede testlister) koerer bit-uaendret.
  teamPlay: teamPlayHook,
  // M9 (#2770/#2413, ejer-beslutning 6/9): passager. Kaldes paa hvert segment
  // af segmentLoop.ts; maalpassagen bygges nedenfor.
  passages: passagesHook,
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function buildResults(state: SegmentLoopResult["state"]): StageResult[] {
  // Placerings-raekkefolge ved LIGE tid (#4615): et massespurt-opgoer giver
  // hele den ankomne gruppe samme tid, saa raekkefolgen kan ikke laeses af
  // tiden alene. finale.ts's `finish_order` baerer den; uden den (fx et
  // hook-loest testkald) falder vi tilbage til rider_id, som foer.
  const orderIndex = new Map<string, number>();
  (state.finish_order ?? []).forEach((riderId, index) => orderIndex.set(riderId, index));
  const tieBreak = (riderId: string): number => orderIndex.get(riderId) ?? Number.MAX_SAFE_INTEGER;

  // #2944: en UDGAAET rytter sorterer altid EFTER alle der gennemfoerte.
  // Han faar stadig en placering (invariant 6, #4615: resultatet er en komplet
  // permutation 1..N af startlisten), men han kan aldrig staa foran nogen der
  // koerte over stregen — uanset hvilken tid hans gruppe endte med.
  const finishedFirst = (statusValue: string): number => (statusValue === "abandoned" ? 1 : 0);

  const sorted = Object.values(state.riders).sort(
    (a, b) =>
      finishedFirst(a.status) - finishedFirst(b.status) ||
      a.time_seconds - b.time_seconds ||
      tieBreak(a.rider_id) - tieBreak(b.rider_id) ||
      compareIds(a.rider_id, b.rider_id),
  );

  // #2944: skadedage pr. rytter. KUN styrt kan saette dem (#4520) — det er
  // allerede haandhaevet i mechanics/incidents.ts's resolveIncident; her
  // spejles blot den vaerdi protokollen baerer. Flere styrt paa samme etape
  // (muligt: hooket kaldes pr. segment) => den LAENGSTE skade taeller.
  const injuryDaysByRider = new Map<string, number>();
  for (const incident of state.stage_incidents ?? []) {
    if (incident.injury_days == null) continue;
    const current = injuryDaysByRider.get(incident.rider_id) ?? 0;
    if (incident.injury_days > current) injuryDaysByRider.set(incident.rider_id, incident.injury_days);
  }

  return sorted.map((rider, index) => ({
    rider_id: rider.rider_id,
    rank: index + 1,
    time_seconds: round2(rider.time_seconds),
    group_id: rider.group_id,
    // 'racing' -> 'finished' ved etapens slutning. Kun M10's trin 3 (alvorligt
    // styrt) kan saette 'abandoned' undervejs; alle andre krydser stregen.
    status: rider.status === "abandoned" ? ("abandoned" as const) : ("finished" as const),
    injury_days: injuryDaysByRider.get(rider.rider_id) ?? null,
  }));
}

/** Etapens uheldsprotokol i stabil (km, rider_id)-orden. */
function buildIncidents(state: SegmentLoopResult["state"]): StageIncident[] {
  return [...(state.stage_incidents ?? [])].sort(
    (a, b) => a.km - b.km || compareIds(a.rider_id, b.rider_id),
  );
}

function buildLoads(state: SegmentLoopResult["state"]): RiderLoad[] {
  return Object.values(state.riders)
    .map((rider) => ({
      rider_id: rider.rider_id,
      wprime_depleted_j_norm: round2(Math.max(0, rider.wprimeMax - rider.wprime)),
      seconds_over_cp: round2(rider.seconds_over_cp),
      work_norm: round2(rider.work_norm),
    }))
    .sort((a, b) => compareIds(a.rider_id, b.rider_id));
}

// #5577 (spec M2): sejrstypen er finalens EGEN afgoerelse (finale.ts
// klassificerer via winType.ts og baerer den paa sit afgoerelses-event), ikke
// laengere pladsholderen "group_finish" der stod paa hver massestart
// (RACE_ENGINE_RULES §7 raekke 18). Finish-eventet laeser den fra tidslinjen,
// saa de to aldrig kan vaere uenige.
//
// Fallback naar finalen ikke afgjorde noget (kun et tomt felt kan det): én
// rytter i maal er en solosejr, flere er en taet finish. Ingen gap-taerskel.
function buildFinishEvent(results: StageResult[], distanceKm: number, timeline: readonly TimelineEvent[]): TimelineEvent {
  const winnerTime = results[0]?.time_seconds ?? 0;
  const top = results.slice(0, Math.min(10, results.length)).map((r) => ({
    rider_id: r.rider_id,
    rank: r.rank,
    gap: round2(r.time_seconds - winnerTime),
  }));
  const winType = winTypeFromFinaleEvents(timeline) ?? (results.length > 1 ? "close_win" : "solo_win");
  return { km: round2(distanceKm), type: "finish", params: { top, win_type: winType } };
}

/**
 * Kerne-kontrakten (§2, frossen): route + startliste + ordrer + seed + tuning
 * -> tidslinje + resultater + belastninger + gruppe-snapshots.
 */
export function simulateStageV4(input: StageInput): StageOutput {
  return simulateStageV4WithTrace(input).output;
}

/**
 * #5578 (ADDITIVT): maaledata ved siden af den frosne StageOutput, til
 * harnessens ankre. Intet heri skrives nogen steder hen; `output` er
 * byte-identisk med simulateStageV4(input).
 *   breakaway_win: vandt dagens udbrud etapen (groups.isBreakawayWin)?
 *                  null paa tidskoersler, hvor der ikke findes et udbrud.
 */
// #8737: `snapshot_front_seconds` er frontens race-tid ved hvert groupSnapshots-element
// (samme indeks), kun for massestartsetaper. Rene maaledata ved siden af outputtet:
// StageOutput og dermed resultatet er byte-identiske med og uden.
export type StageTraceV4 = { breakaway_win: boolean | null; snapshot_front_seconds?: number[] };

const TIME_TRIAL_TRACE: StageTraceV4 = { breakaway_win: null };

export function simulateStageV4WithTrace(rawInput: StageInput): { output: StageOutput; trace: StageTraceV4 } {
  // #6363: S5-ordforraadet oversat til regel-revisionen (s5Profiles.ts). Samme
  // objekt for alle ruter uden S5-ord under en aeldre revision (byte-identisk).
  const input = stageInputForRulesRevision(rawInput);
  // ── M13: holdtidskoerslen (#3463/#2412, ejer-beslutning 6/9) ─────────────
  // En TTT er ikke en vejetape med et ekstra hook paa: hele gruppe-modellen er
  // en anden (ét hold = én gruppe der koerer sammen fra egen start, og holdets
  // tid er den k'te rytters passage — UCI-reglen, ikke foerstemandens tid).
  // Derfor en forgrening her og ikke en registrering i LIVE_MECHANIC_HOOKS.
  //
  // #3463's fund var praecis den manglende forgrening: "ni ryttere fra samme
  // hold ville hver faa deres egen tid", fordi `ttt` faldt igennem til
  // vejetape-vejen. Diskriminatoren er `profile_type` og IKKE `finale_type`
  // — raceStageProfileGenerator mapper baade itt/itt_hilly OG ttt til
  // finale_type "solo_tt", saa de kan ikke skelnes paa finalen alene.
  //
  // FALLBACK: en TTT-rute hvor INGEN rytter baerer hold-id (fixtures,
  // haandbyggede testlister) koerer den almindelige vejetape-vej, bit-uaendret
  // — se teamRostersFromStartlist' null-kontrakt.
  //
  // M10, M15 og M9 bor i segment-loopet og blokken nedenfor, som TTT-grenen
  // ikke gaar igennem. Holdtidskoerslen koerer dem SELV (#4915, se
  // mechanics/teamTimeTrial.ts's filhoved): uheldet rammer ankomstgruppen
  // (holdet), tidsgraensen er en HOLD-graense uden grupetto-redning (en
  // TTT-ankomstgruppe er et helt hold, og redningen er kalibreret mod et
  // massestartsfelt — anvendt uaendret ville den enten redde alle hold eller
  // intet), og maalpassagen koeres paa den endelige placeringsraekkefoelge.
  if (input.route.profile_type === "ttt") {
    const rosters = teamRostersFromStartlist(input.startlist);
    if (rosters) {
      // #7008 (KUN s5_profiles_v2): intet uheld lige efter starten.
      const tttOptions = { ...(isS5ProfilesV2OrLater(input.rules_revision) ? { incidentStartFloor: true as const } : {}), ...summitFinishSingleFor(input.rules_revision), ...(dayForm6649On(input) ? { dayForm6649: true as const } : {}) }; // #6649
      return { output: simulateTeamTimeTrialStage(input.route, rosters, input.seed, input.tuning, tttOptions), trace: TIME_TRIAL_TRACE };
    }
  }

  // ── Enkeltstarten (#5576) ────────────────────────────────────────────────
  // itt/itt_hilly faldt foer igennem til massestartens segment-loop: felt,
  // laee, udbrud og `sprint_decided`, og naesten hele feltet paa vindertiden.
  // §3 invariant 7 kraever individuelle tider paa en ITT. Kernen er
  // holdtidskoerslens med ét hold pr. rytter (egen start, intet laee, egen
  // tid), saa M10/M15/M9 koeres af den og IKKE af blokken nedenfor.
  //
  // Ingen fallback som TTT's: en enkeltstart kraever intet hold-id, saa den
  // forgrener altid — ogsaa for fixtures og haandbyggede testlister.
  if (isIndividualTimeTrial(input.route.profile_type)) {
    return {
      output: simulateIndividualTimeTrialStage(input.route, input.startlist, input.seed, input.tuning, { rulesRevision: input.rules_revision, ...(dayForm6649On(input) ? { dayForm6649: true as const } : {}), ...(input.itt_no_day_roll_7726 === true ? { ittNoDayRoll7726: true as const } : {}) }), // #6649, #7726
      trace: TIME_TRIAL_TRACE,
    };
  }

  const { state, timeline, groupSnapshots, finaleTrace, snapshotFrontSeconds, chaseEvidence8824 } = runSegmentLoop(input, LIVE_MECHANIC_HOOKS);

  // Hooks emitterer midt-segment-events (fx descent attack ved km 1,27) efter
  // loopets egne graense-events — stable-sort paa km genopretter #2410 §2.3's
  // monotoni uden at flytte raekkefoelgen inden for samme km. M10's uheldsevents
  // (#2944) emitteres inde i segment-loopet og ligger dermed allerede paa deres
  // egen km her.
  const sortedTimeline = sortTimeline(timeline);

  // M10's 3 km-regel er en PLACERINGS-konsekvens og kan derfor foerst paafoeres
  // naar rank eksisterer: efter buildResults, foer finish-eventet bygges paa
  // den endelige raekkefoelge (mechanics/incidents.ts's egen wiring-JSDoc).
  const resultsAfterThreeKmRule = applyThreeKmRuleToResults(buildResults(state), sortedTimeline);
  const loads = buildLoads(state);

  // ── M15: tidsgraensen (#2582, ejer-beslutning 6/9) ───────────────────────
  // Koeres HER og ikke i segment-loopet, fordi graensen maales mod VINDERTIDEN:
  // den findes foerst naar finale.ts har afgjort placeringerne og
  // runSegmentLoop's afsluttende applyGroupTimes har sat sluttiderne. Modulet
  // roerer kun `status` — rank, tid og raekkefoelge er uaendrede, saa
  // monotoni-invarianten (§3 punkt 3) og den laaste feltstoerrelse (§3 punkt 6)
  // er uberoerte per konstruktion.
  //
  // Den maaler paa resultatlisten EFTER M10's 3 km-regel (#2944): reglen giver
  // en styrtet rytter sin gruppes tid, og netop den tid er den graensen skal
  // doemme ham paa — ellers ville et styrt inden for de sidste 3 km foerst
  // blive neutraliseret og derefter alligevel udloese OTL. Udgaaede ryttere
  // (M10's trin 3) roerer M15 ikke: de har allerede en terminal udfaldsklasse.
  const timeLimit = applyTimeLimit({
    results: resultsAfterThreeKmRule,
    profileType: input.route.profile_type,
    distanceKm: input.route.distance_km,
    // Sammenhaengsvinduet er BEVIDST ikke tuning.groups.mergeThresholdSeconds:
    // finale.ts's placerings-tiers ligger per konstruktion mindst
    // mergeThresholdSeconds + margin fra hinanden, saa det vindue kunne aldrig
    // kaede to tiers til én grupetto. Modulet bruger sin egen ANKOMST-graense
    // (TIME_LIMIT_EXTRA_TUNING.grupettoCohesionWindowSeconds, se maalingen dér).
    //
    // #5582 (ejer 23/9): juryen. Et uheldsoffer doemmes paa sin tid minus
    // uheldets tidstab, og en holdkammerat der koerte med ham doemmes ens.
    // Reglen bor i mechanics/timeLimit.ts's juryReinstatements.
    jury: juryInputFor(input, state),
    // Ejer 28/9: ungdomsloeb har en mildere graense (timeLimitTuningFor).
    tuning: timeLimitTuningFor(input.squad),
    // #7715 (SLUKKET): meget traette ryttere paa en etape der passer dem daarligt.
    ...(timeLimitFatigue7715On(input) ? { fatigueSeverityByRider: input.time_limit_fatigue_7715, fatigueEffortByRider: state.stage_plan_load_efforts } : {}),
  });
  // #7713 (ejer 5/11): ingen lodtraekning efter maalstregen. En rytter udgaar kun af
  // en aegte aarsag: styrt og skade undervejs, sygdom foer start eller tidsgraensen.
  const results = timeLimit.results;
  const finishEvent = buildFinishEvent(results, input.route.distance_km, sortedTimeline);
  const winnerId = results[0]?.rider_id ?? null;
  // #6748 (KUN s5_profiles_v2): ogsaa en sejr fra et stykke af udbruddet (chaseGroup.ts).
  const s5V2 = isS5ProfilesV2OrLater(input.rules_revision);
  const breakawayWin = finaleTrace ? (s5V2 ? isS5V2BreakawayWin(finaleTrace, winnerId) : isBreakawayWin(finaleTrace, winnerId)) : false;

  // #5515: `breakaway_survived` er udsendt FOER finalen og betyder kun at
  // udbruddet stadig var sin egen gruppe. Nu hvor finalen og placeringerne er
  // afgjort, skrives et udbrud der blev hentet om til `breakaway_caught`, saa
  // loebsfilmen aldrig siger "udbruddet holdt" paa en etape udbruddet ikke vandt.
  // Samme dom som trace.breakaway_win, som etape-fortaellingen bruger.
  const settledBreakaway = settleBreakawaySurvivedEvents(sortedTimeline, {
    ...(usesSharedGroupTime(input.rules_revision) ? { physicalDescentOutcomes: true } : {}),
    breakawayWin,
    trace: finaleTrace,
    results,
    ...(s5V2 ? { escapeAnyKind: true } : {}),
  });
  // #6748 (KUN s5_profiles_v2): vinderen fra et stykke af udbruddet faar samme udfald som dommen.
  const settledTimeline = s5V2
    ? withWinnerEscapeOutcome(settledBreakaway, { trace: finaleTrace, winnerId, breakawayWin, km: input.route.distance_km })
    : settledBreakaway;

  // M15's events ligger paa maalstregen og hoerer kronologisk EFTER
  // finish-eventet: tidsgraensen kan foerst afgoeres naar vinderen er i maal.
  // Samme km => stabil sortering bevarer den raekkefoelge (#2410 §2.3 regel 4).
  // ── M9: passagerne goeres op (#2770/#2413, ejer-beslutning 6/9) ──────────
  // Segment-hooket har allerede afgjort bjergtoppene og de indlagte spurter
  // undervejs (de kraever gruppe-billedet PAA stedet). Maalstregens passager —
  // maalet selv og enhver bjergtop der ER maalstregen — kan foerst afgoeres
  // HER: de koeres paa den endelige placeringsraekkefolge, praecis som v3
  // ("Maalorden ER motorens rangering"), og den findes foerst efter finalen,
  // 3 km-reglen og tidsgraensen.
  //
  // Loftet (#2413: GC-effekten er bounded) klemmes paa BEGGE kilder SAMLET —
  // en rytter der baade tager en indlagt spurt og maalbonussen skal maales paa
  // sin sum, ikke pr. kilde.
  //
  // Passagerne roerer hverken tid, gruppe eller placering: `results` og `loads`
  // er faerdige foer denne blok og laeses kun.
  const finishPassages = buildFinishPassages({
    results,
    waypoints: input.route.waypoints,
    distanceKm: input.route.distance_km,
    profileType: input.route.profile_type,
    finaleType: input.route.finale_type,
    tuning: input.tuning.bonusSeconds,
    // #6937 (KUN s5_profiles_v3, ejer 25/10): topankomstens almindelige point.
    ...summitFinishSingleFor(input.rules_revision),
  });
  const passages: StagePassage[] = clampPassageBonusToPerRiderCap(
    sortPassages([...(state.stage_passages ?? []), ...finishPassages]),
  );
  // Passage-eventsene ligger paa deres eget km og sorteres ind blandt motorens
  // oevrige events; maalpassagen udsender intet eget event (finish-eventet ER
  // maalstregen), samme konvention som v3's tidslinje.
  const filmTimeline = input.chase_evidence_8824 === true && input.chase_film_8824 === true && input.rules_revision === "s5_profiles_v3"
    ? chaseFilmEvents8824(settledTimeline, chaseEvidence8824 ?? [], groupSnapshots, input.gc_context?.status === "standings", snapshotFrontSeconds)
    : settledTimeline;
  const timelineWithPassages = sortTimeline([...filmTimeline, ...passagesToTimelineEvents(passages)]);
  // #6199 (KUN official_times_v2): the segment loop placed its own events
  // exactly (exactPlace.ts); passages, the finish and the time limit sit on
  // their km. The finish carries the winner's time.
  const exactPlaces = usesSharedGroupTime(input.rules_revision) && isOrdersGcV3OrLater(input.rules_revision);
  const finalEvents = [...timelineWithPassages, finishEvent, ...timeLimit.events];

  const output: StageOutput = {
    timeline: { timeline_version: 2, events: exactPlaces
      ? finalEvents.map((event) => withPointPlace(event, event === finishEvent ? results[0]?.time_seconds : undefined))
      : finalEvents },
    results,
    loads,
    groupSnapshots,
    incidents: buildIncidents(state),
    passages,
    // #5582 (ejer 23/9, UCI 2.6.032): en genindsat rytter (juryen eller en
    // reddet grupetto) mister sine point i point- og bjergkonkurrencen.
    passage_totals: applyReinstatementPointPenalty(passageTotals(passages), reinstatedRiderIdsOf(timeLimit)),
    ...(state.stage_plan_load_efforts ? { stage_plan_load_efforts: state.stage_plan_load_efforts } : {}), // #7003
    ...(state.jag_front_km_6912 ? { jag_front_km_6912: { ...state.jag_front_km_6912 } } : {}), // #6912
  };
  return { output, trace: { breakaway_win: breakawayWin, snapshot_front_seconds: snapshotFrontSeconds } };
}

/** #5582: juryens input — etapens uheld, indsatsvalg og hold pr. rytter. */
function juryInputFor(input: StageInput, state: SegmentLoopResult["state"]): TimeLimitJuryInput {
  const effortByRider: Record<string, StageInput["startlist"][number]["effort"]> = {};
  const teamByRider: Record<string, string | null | undefined> = {};
  for (const entrant of input.startlist) {
    effortByRider[entrant.rider_id] = state.stage_plan_efforts?.[entrant.rider_id] ?? entrant.effort; // #7003
    teamByRider[entrant.rider_id] = entrant.team_id;
  }
  return {
    incidents: state.stage_incidents ?? [],
    effortByRider,
    teamByRider,
    chaseLossByRider: state.incident_chase_loss,
  };
}
