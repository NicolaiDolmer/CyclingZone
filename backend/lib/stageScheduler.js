// Stage-scheduler (WS1 Fase 3): cron-sweep der afvikler forfaldne etaper én ad gangen.
//
// Ejer-direktiv (20/6): "1-5 etaper om dagen, alt efter hvilke øvrige løb der køres.
// Systemet skal kunne køre 5 etaper om dagen, men på 5 forskellige tidspunkter."
//
// Synlige faste tider (Beslutning A+B): etape-tider bor i race_stage_schedule. En etape
// er FORFALDEN når scheduled_at <= now() OG stage_number = races.stages_completed + 1
// (= løbets næste uafviklede etape). scheduled_at ER tidsporten — derfor INGEN
// 22:00-vindue-gate (det ville bryde synlige dag-slots som 12:30/15:00/18:00; plan-
// Task 3.5's >= 22-gate hørte til den forkastede deterministisk-offset-variant).
//
// Loop-prævention (3 lag, mod 2026-05-21-incidenten):
//   1. stage_scheduler_enabled-flag (fail-safe OFF).
//   2. race_engine_v2-flag (ekstra lag — afvikling sker via samme motor).
//   3. countStagesDoneToday >= dagens cap (Beslutning D: runaway-backstop). Cap'et er
//      max(MAX_STAGES_PER_DAY, ceil(dagens planlagte etaper × 1,5)) — se loadDailyStageCap (#6764).
// + trackedTick (Sentry-capture) i cron-laget.

import { copenhagenMidnightUTC, copenhagenDateString } from "./copenhagenTime.js";
import { captureException } from "./sentry.js";
import { detectInFlightRacesWithoutEntries } from "./raceActiveGuard.js";
import { loadEmptyPoolFilter } from "./emptyPoolPolicy.js";
import { loadSingleActiveSeason } from "./activeSeasonLookup.js";
import { startTrainingDayCloseAfterStages } from "./trainingDayCloseTrigger.js"; // #5911

// Daglig afviklings-cap (loop-prævention, Beslutning D). Cap'et er en runaway-BACKSTOP
// (mod cron-loop-incidenten 2026-05-21), IKKE throughput-styring — den PRIMÆRE styring er
// scheduled_at-tiderne (planRaceSchedules). Derfor skal cap'et sidde KOMFORTABELT over
// reel peak-efterspørgsel, aldrig under.
//
// Reel peak ved fuld 1/2/4/8-pyramide med prestige-kalenderens tæthed 5/4/3/2 (28/6-rebuild):
//   Div 1: 5 etaper/dag × 1 pulje  =  5
//   Div 2: 4 etaper/dag × 2 puljer =  8
//   Div 3: 3 etaper/dag × 4 puljer = 12
//   Div 4: 2 etaper/dag × 8 puljer = 16
//                                  ── = 41 etaper/dag ved fuld belægning
//
// Den gamle formel STAGES_PER_DAY(2) × 15 puljer = 30 antog FLADT 2/pulje/dag og lå derfor
// UNDER den reelle 5/4/3/2-peak: den ville begynde at throttle allerede ved ~3 aktive Div-4-
// puljer (25/dag i dag + 3×2 = 31 > 30) og bygge en voksende backlog. Vi sætter nu cap'et
// til peak + ~50% margin, så det forbliver en ægte runaway-guard uden at klippe legitim
// afvikling ved fuld liga.
//
// #6764: seniorpyramiden er ikke hele kalenderen. Ungdomstrupperne kører deres egne løb
// gennem samme scheduler og samme cap, og flere managere giver flere puljer/grupper.
// Lasttesten (#6275) målte de travleste dage tæt på 62 allerede ved 1x, så ved vækst
// blev legitime etaper skubbet til næste døgn ("daily_cap_reached"). Derfor er 62 nu
// GULVET, og dagens cap følger kalenderen: max(62, ceil(dagens planlagte etaper × 1,5)).
// Runaway-værnet består: cap'et er stadig endeligt og bundet til hvad der faktisk er
// planlagt i dag, med samme ~50 % margin. Fejler tællingen, falder vi tilbage til gulvet.
const FULL_PYRAMID_PEAK_STAGES_PER_DAY = 5 * 1 + 4 * 2 + 3 * 4 + 2 * 8; // = 41
const DAILY_CAP_MARGIN = 1.5;
const MAX_STAGES_PER_DAY = Math.ceil(FULL_PYRAMID_PEAK_STAGES_PER_DAY * DAILY_CAP_MARGIN); // = 62 (gulv)

// Ren formel (#6764): gulvet, eller dagens planlagte etaper + margin hvis det er højere.
/**
 * @param {number | null | undefined} plannedToday
 * @returns {number}
 */
export function dailyStageCapFor(plannedToday) {
  const planned = typeof plannedToday === "number" && Number.isFinite(plannedToday) && plannedToday > 0 ? plannedToday : 0;
  return Math.max(MAX_STAGES_PER_DAY, Math.ceil(planned * DAILY_CAP_MARGIN));
}

// #6764: dagens planlagte scheduler-etaper = race_stage_schedule-rækker med scheduled_at
// i det danske døgn [midnat, næste midnat). Én billig HEAD-count pr. tick (ingen rækker
// overføres). Bevidst UDEN races.status-filteret fra due-queryen: doneToday tæller også
// etaper fra løb der blev færdige tidligere i dag, så nævneren skal gøre det samme —
// ellers ville cap'et skrumpe i løbet af dagen, efterhånden som løb afsluttes.
// Fejler tællingen, returneres gulvet (62) — logget og capturet, aldrig tavst.
/**
 * @param {{
 *   supabase: any,
 *   now: Date,
 *   seenKeys?: Map<string, any> | null,
 *   captureExceptionFn?: Function,
 * }} args
 * @returns {Promise<{ cap: number, plannedToday: number | null, fallback: boolean }>}
 */
export async function loadDailyStageCap({ supabase, now, seenKeys = null, captureExceptionFn = captureException }) {
  const midnight = copenhagenMidnightUTC(now);
  // +26 t lander altid på næste danske kalenderdag (døgn er 23-25 t ved DST-skift).
  const nextMidnight = copenhagenMidnightUTC(new Date(midnight.getTime() + 26 * 60 * 60 * 1000));
  try {
    const { count, error } = await supabase
      .from("race_stage_schedule")
      .select("race_id", { count: "exact", head: true })
      .gte("scheduled_at", midnight.toISOString())
      .lt("scheduled_at", nextMidnight.toISOString());
    if (error) throw new Error(`race_stage_schedule count: ${error.message}`);
    if (!Number.isFinite(count)) throw new Error("race_stage_schedule count: intet tal i svaret");
    return { cap: dailyStageCapFor(count), plannedToday: count, fallback: false };
  } catch (err) {
    console.error(JSON.stringify({
      event: "stage_scheduler_planned_count_failed",
      error: err instanceof Error ? err.message : String(err),
      fallbackCap: MAX_STAGES_PER_DAY,
      tick: now.toISOString(),
    }));
    // Capture én gang pr. dansk døgn (samme dedupe-Map som løbsfejlene), log hvert tick.
    const dedupeKey = `planned-count:${copenhagenDateString(now)}`;
    if (!seenKeys || !seenKeys.has(dedupeKey)) {
      if (seenKeys) seenKeys.set(dedupeKey, { firstFailedAt: now.getTime(), escalated: false });
      captureExceptionFn(err, { tags: { cron: "stage-scheduler", check: "planned-stage-count" } });
    }
    return { cap: MAX_STAGES_PER_DAY, plannedToday: null, fallback: true };
  }
}

// Source-markør på race_simulation_runs: KUN scheduler-drevne runs tæller i daglig cap.
// Skrives af persistRuns via simulateStageByIndex's runSource (sat = 'scheduler' fra
// cron-laget). Admin-fuld-sim (simulateRace) og manuelle stage-runs skriver NULL → tælles ikke.
const SCHEDULER_RUN_SOURCE = "scheduler";

// #2389: et løb der STADIG fejler så længe efter første capture har ikke løst sig
// selv (transient hikke gør) — send én NY capture med escalated=true så det ikke
// forsvinder i dagens dedupe. 3 timer = 36 fejlende 5-min-ticks.
const ESCALATION_AFTER_MS = 3 * 60 * 60 * 1000;

// Tæl KUN scheduler-drevne etape-runs siden dansk midnat (FIX 4). En admin-fuld-simulering
// skriver én race_simulation_runs-række PR. ETAPE (source=NULL); ville den blive talt med,
// kunne ét admin-fuld-sim af et 5-etapers løb opbruge hele dagens stage-budget. Dag-grænsen
// bruger den delte, DST-robuste copenhagenMidnightUTC (FIX 2).
async function countStagesDoneToday(supabase, now) {
  const since = copenhagenMidnightUTC(now).toISOString();
  // #6764: HEAD-count, ikke data.length. Med et kalender-afhængigt cap kan dagens antal
  // overstige PostgRESTs rækkeloft (1000); en afkortet liste ville så holde budgettet
  // positivt for evigt og slå runaway-værnet fra.
  const { count, error } = await supabase
    .from("race_simulation_runs")
    .select("id", { count: "exact", head: true })
    .eq("source", SCHEDULER_RUN_SOURCE)
    .gte("created_at", since); // race_simulation_runs bruger created_at (verificeret schema)
  if (error) throw new Error(`race_simulation_runs: ${error.message}`);
  if (!Number.isFinite(count)) throw new Error("race_simulation_runs: intet count i svaret");
  return count;
}

/**
 * @param {{
 *   supabase, now?: Date,
 *   isStageSchedulerEnabled, isRaceEngineV2Enabled,
 *   runStageFn: ({ raceId, stageIndex }) => Promise,
 *   seenKeys?: Map<string, any>,
 *   captureExceptionFn?: Function,
 *   startTrainingDayClose?: Function,
 * }} args
 * @returns {{ ran, errors, skipped?, dailyCap?: number }}
 */
export async function runStageScheduler({
  supabase,
  now = new Date(),
  isStageSchedulerEnabled,
  isRaceEngineV2Enabled,
  runStageFn,
  // #2251: per-løb-per-dag-dedup for BÅDE log-støj og Sentry-captures (mirror
  // stallWatchdog's seenKeys-mønster). Caller (cron.js) holder en persistent Map
  // på tværs af ticks, så et løb der er fastlåst (fx "No start list" — tyndt/tomt
  // felt i lav-division, #2251) kun logges/captures ÉN gang pr. dag, ikke hvert
  // 5-min-tick. #2389: Map (var Set) — værdien {firstFailedAt, escalated} driver
  // eskaleringen nedenfor, så en VEDVARENDE fejl ikke forstummer efter første capture.
  seenKeys = new Map(),
  captureExceptionFn = captureException,
  startTrainingDayClose = startTrainingDayCloseAfterStages, // #5911
}) {
  if (!(await isStageSchedulerEnabled(supabase))) return { ran: 0, errors: 0, skipped: "flag_off" };
  if (!(await isRaceEngineV2Enabled(supabase, { isBetaTester: true }))) {
    return { ran: 0, errors: 0, skipped: "engine_off" };
  }

  // #2743: order+limit+maybeSingle (i stedet for et rent maybeSingle) + separat
  // fler-aktiv-alarm — se activeSeasonLookup.js. En delvist fejlet sæson-transition
  // (2 rækker med status='active') skal ikke længere dø hvert tick.
  const season = await loadSingleActiveSeason(supabase, { tag: "stage-scheduler", captureExceptionFn });
  if (!season) return { ran: 0, errors: 0, skipped: "no_active_season" };

  // #2074 forward-guard (DETEKTION): alarmér hvis et igangværende løb har mistet sit
  // startfelt (0 race_entries). Read-only + best-effort — en fejl her må ALDRIG stoppe
  // etape-afviklingen. Genopretning er ejer-only (dette er kun en alarm, ingen mutation).
  try {
    await detectInFlightRacesWithoutEntries({ supabase, seasonId: season.id, now });
  } catch (err) {
    // Best-effort (må aldrig stoppe afviklingen) MEN ikke tavs: fejler selve
    // detektions-queryen, er #2074-guarden blind uden at nogen ved det (#2395,
    // "overvågeren uden overvågning"). raceActiveGuard capturer sine FUND, ikke
    // en fejl i selve detektionen — derfor capture her.
    console.error(`  ⚠️ stage-scheduler: startfelt-detektion fejlede (ikke-fatal): ${err.message}`);
    captureException(err, { tags: { cron: "stage-scheduler", check: "startfield-detection" } });
  }

  // Hard-cap: hvor mange etaper er allerede afviklet i dag? (loop-prævention)
  // #6764: cap'et følger dagens planlagte kalender (gulv 62, fallback 62 ved tællefejl).
  const doneToday = await countStagesDoneToday(supabase, now);
  const { cap: dailyCap } = await loadDailyStageCap({ supabase, now, seenKeys, captureExceptionFn });
  let budget = dailyCap - doneToday;
  if (budget <= 0) return { ran: 0, errors: 0, skipped: "daily_cap_reached", dailyCap };

  // Forfaldne etape-tider: scheduled_at <= now. Sorteret på tid → ældste først.
  // P0 2/7: races!inner-join filtrerer completede løbs rækker fra SERVER-SIDE.
  // Uden filteret bliver færdige løbs rækker liggende i svaret for evigt, og
  // PostgRESTs 1000-rækkers cap ville sidst på sæsonen (sæson-slots 1.148 > 1.000)
  // skygge for de reelt actionable etaper → afvikling går i stå ~dag 25-26.
  const { data: dueSchedule, error: schErr } = await supabase
    .from("race_stage_schedule")
    .select("race_id, stage_number, scheduled_at, races!inner(status)")
    .lte("scheduled_at", now.toISOString())
    .neq("races.status", "completed")
    .order("scheduled_at", { ascending: true });
  if (schErr) throw new Error(`race_stage_schedule: ${schErr.message}`);

  // Aktive (ikke-completede) løb i sæsonen, indekseret på id.
  const { data: races, error: rErr } = await supabase
    .from("races")
    // schema-columns-ok: finalize_state tilfoejes af
    // database/2026-09-04-4147-race-finalize-state.sql, som CI applier ved merge.
    // Snapshottet refreshes af ejer/orkestrator post-merge (#3586-kontrakten).
    // #4147: finalize_state med — den fortæller om en tidligere kørsel døde midt i
    // afslutningen af en etape, så vi kan tage netop dén etape op igen (se
    // resumeRaces nedenfor). NULL for alle løb før migrationen/flaget er i brug.
    .select("id, season_id, name, stages, stages_completed, status, league_division_id, finalize_state")
    .eq("season_id", season.id)
    .neq("status", "completed");
  if (rErr) throw new Error(`races: ${rErr.message}`);
  const raceById = new Map((races || []).map((r) => [r.id, r]));

  // P0 2/7: puljer uden hold (fx division 4-puljerne 8-15 mellem kalender-
  // materialisering og første manager/AI-fyld) må ikke give "No start list"-fejl
  // hvert tick (~4.600 tavse fejlforsøg/døgn). Fælles diskriminator
  // (emptyPoolPolicy.js) — samme definition som season-end/transition-gaterne.
  const { inEmptyPool } = await loadEmptyPoolFilter({ supabase });

  // P0 2/7: finalization-pending recovery. Løb hvor ALLE etaper er kørt men status
  // aldrig blev flippet til 'completed' (crash mellem trin — incidenten 30/6-2/7
  // efterlod 13 løb sådan) har intet "næste etape"-slot og blev derfor aldrig
  // genoptaget. runAdminSimulateStage falder nu igennem til den idempotente
  // finalization-sti, så scheduleren skal blot udvælge dem. Tælles IKKE i den
  // daglige stage-cap (ingen ny etape simuleres — kun finalization).
  const RECOVERY_MAX_PER_TICK = 20;
  // #9231: et løb holdt til ejer-gennemgang (condition_recovery_hold) kan ikke afvikles
  // eller genoptages af motoren. Det springes over, i stedet for at fejle hvert tick;
  // holdet alarmerede, da det blev sat (raceSettledDate9231.js).
  /** @param {{ finalize_state?: { condition_recovery_hold?: unknown } | null } | null | undefined} r */
  const isHeld = (r) => Boolean(r?.finalize_state?.condition_recovery_hold);
  const heldCount = (races || []).filter(isHeld).length;
  if (heldCount > 0) console.log(`  ⏸️ stage-scheduler: ${heldCount} løb holdt til ejer-gennemgang, springes over (#9231)`);
  const recoveryRaces = (races || [])
    .filter((r) => (r.stages_completed || 0) >= (r.stages || 1) && !inEmptyPool(r) && !isHeld(r))
    .slice(0, RECOVERY_MAX_PER_TICK);

  // #4147: genoptagelse af en afbrudt afslutning. recoveryRaces ovenfor fanger KUN løb
  // hvor alle etaper er kørt — en afbrydelse midt i en MELLEM-etape (write committet,
  // enrichment aldrig kørt) har hverken et "næste etape"-slot der peger tilbage eller
  // en færdig etape-tæller, og blev derfor aldrig taget op. Prod-målingen 4/9 fandt 34
  // etaper i den tilstand, permanent uden race_simulation_runs. Markeringen fortæller
  // præcis hvilken etape der mangler at blive gjort færdig.
  //
  // Tælles IKKE i den daglige stage-cap: ingen ny etape simuleres til DB — de allerede
  // skrevne resultater genbruges (simuleringen er seedet), og kun de manglende trin
  // køres.
  const resumeRaces = (races || [])
    .filter((r) => {
      if (isHeld(r)) return false;
      const st = r.finalize_state;
      if (!st || typeof st !== "object") return false;
      if (inEmptyPool(r)) return false;
      const idx = Number(st.stage_index);
      return Number.isInteger(idx) && idx >= 0 && idx < (r.stages || 1);
    })
    .slice(0, RECOVERY_MAX_PER_TICK);
  const resumeRaceIds = new Set(resumeRaces.map((r) => r.id));

  if (!dueSchedule?.length && !recoveryRaces.length && !resumeRaces.length) {
    return { ran: 0, errors: 0, recovered: 0, resumed: 0, skipped: "no_due_stages" };
  }

  // Vælg PRÆCIS de schedule-rækker hvis stage_number = løbets næste uafviklede etape.
  // Maks én etape pr. løb pr. tick (Beslutning D). Dedup på race_id.
  const seen = new Set();
  const dueRaces = [];
  let skippedEmptyPool = 0;
  for (const s of dueSchedule || []) {
    if (seen.has(s.race_id)) continue;
    const race = raceById.get(s.race_id);
    if (!race) continue;
    const nextStageNumber = (race.stages_completed || 0) + 1;
    if (s.stage_number !== nextStageNumber) continue; // ikke næste etape → ikke due endnu
    if (inEmptyPool(race)) { seen.add(s.race_id); skippedEmptyPool++; continue; }
    if (isHeld(race)) { seen.add(s.race_id); continue; } // #9231
    // #4147: har løbet en ufuldstændig afslutning fra en TIDLIGERE etape, skal den
    // gøres færdig først. At køre etape N+1 oven på en halv etape N ville cementere
    // hullet (standings/berigelse for etape N ville aldrig blive skrevet).
    if (resumeRaceIds.has(s.race_id)) { seen.add(s.race_id); continue; }
    seen.add(s.race_id);
    dueRaces.push(race);
  }
  if (skippedEmptyPool > 0) {
    // Én linje pr. tick (ikke pr. løb) — bevidst downgrade fra fejl til info.
    console.log(`  ⏭️ stage-scheduler: ${skippedEmptyPool} due løb sprunget over (pulje uden hold)`);
  }

  let ran = 0;
  let errors = 0;
  let recovered = 0;
  let resumed = 0;
  let benignSkips = 0;
  const failRace = (race, err) => {
    // #4026: benign 409 = forventet samtidigheds-skip (etape claimet af et andet
    // run / stale tick — begge betyder "en anden koerer/koerte netop denne etape").
    // Info-log uden Sentry-capture: guarden VIRKEDE, det er ikke en haendelse.
    // Beskeden baerer claimed_by/index-detaljen, saa en zombie-instans (to
    // samtidige deploys, 20/8) stadig er synlig i Railway-loggen.
    if (err?.benign && err?.status === 409) {
      benignSkips++;
      console.log(JSON.stringify({
        event: "stage_scheduler_race_skipped",
        raceId: race.id,
        raceName: race.name ?? null,
        reason: err.message,
        tick: now.toISOString(),
      }));
      return;
    }
    errors++;
    // #2251: løbet skippes (loopet fortsætter til øvrige due/recovery-løb nedenfor) —
    // men log + Sentry-capture dedupes ÉN gang pr. (løb, dag), så et fastlåst løb
    // (fx "No start list" — tyndt/tomt felt i lav-division) ikke spammer Railway-logs
    // og Sentry hvert 5-min-tick (P0 2/7 deduperede kun Sentry; #2251 dedup'er nu OGSÅ
    // selve loggen og gør den struktureret).
    const dedupeKey = `${race.id}:${now.toISOString().slice(0, 10)}`;
    const seen = seenKeys.get(dedupeKey);
    if (seen) {
      // #2389: eskalering. Dedupen gjorde vedvarende fejl USYNLIGE efter første
      // capture (Tour of the Isles fejlede tavst hvert tick i timevis). Fejler
      // samme løb stadig ESCALATION_AFTER_MS efter første capture, sendes ÉN ny
      // capture med escalated=true — derefter tavshed igen resten af dagen.
      if (!seen.escalated && now.getTime() - seen.firstFailedAt >= ESCALATION_AFTER_MS) {
        seen.escalated = true;
        console.error(JSON.stringify({
          event: "stage_scheduler_race_failed_escalated",
          raceId: race.id,
          raceName: race.name ?? null,
          leagueDivisionId: race.league_division_id ?? null,
          error: err.message,
          firstFailedAt: new Date(seen.firstFailedAt).toISOString(),
          tick: now.toISOString(),
        }));
        captureExceptionFn(err, {
          tags: { cron: "stage-scheduler", escalated: "true" },
          raceId: race.id,
          raceName: race.name,
        });
      }
      return;
    }
    if (seenKeys.size > 500) seenKeys.clear();
    seenKeys.set(dedupeKey, { firstFailedAt: now.getTime(), escalated: false });
    console.error(JSON.stringify({
      event: "stage_scheduler_race_failed",
      raceId: race.id,
      raceName: race.name ?? null,
      leagueDivisionId: race.league_division_id ?? null,
      error: err.message,
      tick: now.toISOString(),
    }));
    captureExceptionFn(err, { tags: { cron: "stage-scheduler" }, raceId: race.id, raceName: race.name });
  };

  // #4147: genoptagelser FØRST — de er blokerende for løbets videre afvikling.
  for (const race of resumeRaces) {
    try {
      await runStageFn({ raceId: race.id, stageIndex: Number(race.finalize_state.stage_index), resume: true });
      resumed++;
    } catch (err) {
      // catch-ok: failRace logger struktureret OG captureException'er (dedupet
      // pr. loeb/dag, eskaleret efter 3 timer) - fejlen sluges ikke.
      failRace(race, err);
    }
  }

  for (const race of recoveryRaces) {
    if (resumeRaceIds.has(race.id)) continue; // netop genoptaget ovenfor

    try {
      await runStageFn({ raceId: race.id, stageIndex: Math.max((race.stages || 1) - 1, 0), recovery: true });
      recovered++;
    } catch (err) {
      failRace(race, err);
    }
  }

  for (const race of dueRaces) {
    if (budget <= 0) break; // daglig cap-loft
    try {
      await runStageFn({ raceId: race.id, stageIndex: race.stages_completed || 0 });
      ran++;
      budget--;
    } catch (err) {
      failRace(race, err);
    }
  }
  // #5911: dagens sidste etape kan vaere afviklet nu - start traenings-lukningen straks (cron er fallback).
  startTrainingDayClose({ supabase, stagesRan: ran + recovered + resumed, captureExceptionFn });
  return { ran, errors, recovered, resumed, benignSkips, dailyCap };
}

export { MAX_STAGES_PER_DAY };
