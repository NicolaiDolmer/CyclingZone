import { deriveParticipationHistory } from "./raceParticipationHistory.ts";
import { isKnownRulesRevision, isOrdersGcRulesRevision, isOrdersGcV2OrLater, isOrdersGcV3OrLater, isS5ProfilesV1OrLater, isS5ProfilesV2OrLater, isS5ProfilesV3OrLater, preservesOfficialStageTimes, sharedTimeModelGeneration } from "./raceEngineRulesRevision.ts";
import { peakComponentForStage } from "./racePeaks.js";
import { scoreComponentToFormPoints } from "./plannerBoard.js";
import { compareIds } from "./compareIds.ts";
import { timeLimitFatigueSeverities7715 } from "./timeLimitFatigue7715.js"; // #7715
// Løbsmotor v4 — flip-infrastruktur, skridt 1 (#3855, #4707).
//
// HVAD DEN ER: seamen mellem den UÆNDREDE resultat-pipeline (raceRunner.js →
// race_results/race_stage_passages/race_stage_timelines) og v4-kernen
// (backend/lib/engine/v4/index.ts). Auditten 5/9 konstaterede at v4 hverken
// havde et flag, et kaldssted, en vej tilbage til databasen, et
// motor-versionsnummer eller en kill-switch. Denne fil er de fire midterste;
// flaget bor i raceEngineFlag.js.
//
// DESIGNVALG (bevidst, så PR'en kan være ren infrastruktur):
//
//  1. v4's output oversættes til PRÆCIS den `ranked`-form v3's simulateStage
//     returnerer ({rider_id, team_id, rank, stageGap, components}). Alt
//     nedstrøms — pushIndiv, computePassages, accumulateStageRows,
//     buildStageTimeline, GC/point/bjerg/ungdom — er derfor UÆNDRET og ser
//     ingen forskel på hvilken motor der kørte etapen. Det er også dét der gør
//     kill-switchen billig: etape 1 kan være skrevet af v4 og etape 2 af v3,
//     og klassementet regnes stadig ud af race_results som før.
//
//  2. Dynamisk import. v4-kernen er TypeScript (kører på Node 24's type-
//     stripping). Med `await import()` inde i den flag-tændte gren betaler et
//     flag-OFF-backend ikke ét eneste modul-load, og "flag off ⇒ ingen v4-
//     import" er testbart som en hård garanti, ikke en påstand.
//
//  3. Uheld OG tidsgrænse persisteres (#4879, opdateret 6/9). Da denne fil blev
//     skrevet havde v4 hverken uheldstrappe (#2944) eller tidsgrænse (#2582);
//     `incidents` var derfor hårdkodet til []. Begge mekanikker er nu koblet
//     ind i motoren, og broen oversætter dem til PRÆCIS de kolonner v3's
//     `race_incidents` har (se v4RowsFromIncidents nedenfor). Ryttere v4
//     markerer som `abandoned` ELLER `otl` udelades af `ranked` — flip-
//     kontrakten i mechanics/timeLimit.ts punkt 1: race_results har ingen
//     status-kolonne, så en rytter der er ude af løbet får INGEN etape-række,
//     præcis som v3's DNF. raceClassifications ekskluderer ham derefter
//     automatisk fra alle klassementer.
//
//  4. Neutral fortælling + v4's EGEN tidslinje (#4879, opdateret 6/9).
//     raceNarrative.extractStageMoments læser v3's score-komponenter
//     (terrain/team/work_cost/dayform), som v4 ikke producerer — alle de
//     grene er komponent-guardede, så kaldstedet kan kalde den med v4's
//     `ranked` og få Tier 0 (vinder + udfaldstype + udbrud + holddag +
//     GC-skifte) plus uheldsmomenterne, uden at opdigte et eneste tal.
//     Tidslinjen er IKKE længere v3's syntetiske buildStageTimeline: v4's egen
//     `StageOutput.timeline` (timeline_version 2) er den ægte hændelsesrække,
//     og den persisteres nu under sit eget versionsnummer i den SAMME tabel
//     (raceTimeline.buildStageTimelineV4). Broen validerer den mod v4's egen
//     timeline-validator FØR den slippes videre, så et fog-gate-brud aldrig
//     kan nå en spillerflade.

const V4_MODULE_SPECIFIERS = Object.freeze({
  core: "./engine/v4/index.ts",
  tuning: "./engine/v4/tuning.ts",
  entrants: "./engine/v4/adapters/entrantAdapter.ts",
  route: "./engine/v4/adapters/routeAdapter.ts",
  orders: "./engine/v4/orders/teamOrdersAdapter.ts",
  timeline: "./engine/v4/timeline.ts",
  riderTrack: "./riderTrack8737.ts", // #8737: positionssporet (kun observation)
});

// #8737: positionssporet holdes UDEN FOR adapterens resultat, saa run-identiteten
// (#1857 outputSha256 = hash af hele resultatet) og alle frosne scenarie-hashes er
// byte-identiske med og uden sporet. Kaldstedet henter det med riderTrackOf(resultat).
const riderTracks = new WeakMap();

/** #8737: sporet for et adapter-resultat, eller null (ingen v4, tidskoersel, fejl). */
export function riderTrackOf(result) {
  return result && typeof result === "object" ? riderTracks.get(result) ?? null : null;
}

// Observation maa aldrig vaelte en etape: enhver fejl giver intet spor.
function buildRiderTrackSafe(modules, input, v4Output, trace) {
  try {
    const build = modules.riderTrack?.buildRiderTrack;
    if (typeof build !== "function") return null;
    return build({
      riderIds: input.startlist.map((e) => e.rider_id),
      distanceKm: input.route.distance_km,
      groupSnapshots: v4Output?.groupSnapshots,
      snapshotFrontSeconds: trace?.snapshot_front_seconds,
      timeline: Array.isArray(v4Output?.timeline?.events) ? v4Output.timeline.events : Array.isArray(v4Output?.timeline) ? v4Output.timeline : null,
    });
  } catch {
    // best-effort: sporet er ren observation (#8737); en fejl her maa aldrig vaelte etapen, saa etapen koerer uden spor.
    return null;
  }
}

/**
 * race_simulation_runs.engine_version for v4.
 * 1 = light-motoren (#1102), 2 = race v3-scoring (#2352, flippet 12/7), 4 = v4.
 * 3 springes over med vilje: der findes ingen motor med det nummer, og at
 * genbruge det ville gøre "v3" tvetydigt i prod-loggen.
 */
export const ENGINE_VERSION_V4 = 4;

/** Sikkerhedsloft på etape-gaps — SAMME værdi som raceSimulator.MAX_STAGE_GAP_SECONDS. */
const MAX_STAGE_GAP_SECONDS = 1800;

function clampGap(seconds, rulesRevision) {
  if (!Number.isFinite(seconds)) return 0;
  if (preservesOfficialStageTimes(rulesRevision)) return Math.max(Math.round(seconds), 0);
  return Math.min(Math.max(Math.round(seconds), 0), MAX_STAGE_GAP_SECONDS);
}

/**
 * Hvilke ryttere var i et udbrud på et tidspunkt i løbet?
 *
 * v4 producerer ingen score-komponenter, men gruppe-snapshottene bærer
 * kind='breakaway'. #1499's konvention nedstrøms er `components.breakaway > 0`
 * (deriveBreakawayStatus + computePassages' inFront-gate), så broen sætter
 * netop dét felt — og kun dét. Ingen anden komponent opdigtes.
 *
 * @param {Array<{groups?: Array<{kind?: string, rider_ids?: string[]}>}>} groupSnapshots
 * @returns {Set<string>}
 */
export function breakawayRiderIdsFromSnapshots(groupSnapshots = []) {
  const ids = new Set();
  for (const snapshot of groupSnapshots) {
    for (const group of snapshot?.groups ?? []) {
      if (group?.kind !== "breakaway") continue;
      for (const riderId of group.rider_ids ?? []) ids.add(riderId);
    }
  }
  return ids;
}

/**
 * Udfald der betyder "ude af løbet" og derfor IKKE giver en etaperække.
 * 'abandoned' = M10's alvorlige styrt (#2944). 'otl' = M15's tidsgrænse
 * (#2582) — rytteren KOM i mål, men er ude af løbet alligevel, og
 * `race_results` har ingen status-kolonne at skrive forskellen i.
 */
const V4_OUT_OF_RACE_STATUSES = Object.freeze(new Set(["abandoned", "otl"]));

/**
 * v4's StageOutput → v3's `ranked`-form (den eneste form raceRunner kender).
 *
 * #5577 (spec M2): vinderens række bærer desuden motorens EGEN dom over
 * etapen, så fortællingen (raceNarrative.extractStageMoments) ikke skal gætte
 * ud fra gap-sekunder som under v3:
 *   - `win_type`: finish-eventets sejrstype (finalens afgørelse). Kun når
 *     finish-eventets vinder ER rækkens vinder.
 *   - `breakaway_win`: vandt dagens udbrud etapen (motorens trace, #5578)?
 *     Kun når kaldstedet kender svaret (boolean); tidskørsler har intet udbrud.
 * Felterne ligger UDEN FOR `components` (ingen score-komponent opdigtes) og
 * kun på vinderens række. Nedstrøms bygger rækker med eksplicitte kolonner, så
 * de når aldrig en tabel.
 *
 * @param {{results: Array<{rider_id, rank, time_seconds, status}>, groupSnapshots?: Array, timeline?: {events?: Array}}} output
 * @param {{teamIdByRider?: Map<string, string|null>, breakawayWin?: boolean|null, rulesRevision?: string}} [ctx]
 * @returns {Array<{rider_id, team_id, rank, stageGap, components, win_type?, breakaway_win?}>}
 */
export function rankedFromV4Output(output, { teamIdByRider = new Map(), breakawayWin = null, rulesRevision = "legacy" } = {}) {
  const results = (output?.results ?? []).filter((r) => !V4_OUT_OF_RACE_STATUSES.has(r.status));
  if (!results.length) return [];
  const recordedEvents = output?.timeline?.events;
  const projected = Array.isArray(recordedEvents) ? deriveParticipationHistory(recordedEvents, (output?.results ?? []).map((r) => r.rider_id)) : null;
  const history = projected && (projected.complete || projected.morningRiderIds.size > 0) ? projected : null;
  const inBreakaway = history ? history.morningRiderIds : breakawayRiderIdsFromSnapshots(output?.groupSnapshots);
  // v4 rangerer allerede (tid, finish_order, rider_id); vinderens tid er
  // referencen for etape-gappet, præcis som v3's gapFor er gap-til-vinder.
  const winnerTime = results[0].time_seconds;
  const ranked = results.map((r, index) => ({
    rider_id: r.rider_id,
    team_id: teamIdByRider.get(r.rider_id) ?? null,
    // Re-indekseret: v4's egen rank tælles over HELE feltet inkl. de udgåede
    // og OTL-ryttere, som vi netop har filtreret fra. 1..N uden huller er det
    // nedstrøms-kontrakten (pointopslag, countback) forudsætter.
    rank: index + 1,
    stageGap: clampGap(r.time_seconds - winnerTime, rulesRevision),
    components: { breakaway: inBreakaway.has(r.rider_id) ? 1 : 0 },
    ...(history ? { breakaway_status: { in_breakaway: inBreakaway.has(r.rider_id), breakaway_caught: !inBreakaway.has(r.rider_id) ? false : history.riders.get(r.rider_id)?.caught ? true : history.riders.get(r.rider_id)?.survived ? false : null, breakaway_dropped: inBreakaway.has(r.rider_id) && history.riders.get(r.rider_id)?.dropped === true, breakaway_swallowed: inBreakaway.has(r.rider_id) && history.riders.get(r.rider_id)?.swallowed === true } } : {}),
  }));
  // Begge domme gælder motorens vinder (finish-eventets top[0] = results[0]).
  // Er han filtreret fra (udgået/OTL), taler de om en anden rytter end rækkens
  // vinder og stemples ikke (CodeRabbit-fund).
  const winnerRow = ranked[0];
  const finish = winnerFinishEvent(output?.timeline?.events);
  if (!finish || finish.top?.[0]?.rider_id !== winnerRow.rider_id) return ranked;
  if (typeof finish.win_type === "string") winnerRow.win_type = finish.win_type;
  if (typeof breakawayWin === "boolean") winnerRow.breakaway_win = breakawayWin;
  return ranked;
}

/** Det (sidste) finish-events params, eller null. */
function winnerFinishEvent(events) {
  if (!Array.isArray(events)) return null;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]?.type === "finish") return events[i].params ?? null;
  }
  return null;
}

// ── v4-uheld → race_incidents (#4879) ────────────────────────────────────────
//
// `race_incidents` har UNIQUE (race_id, stage_number, rider_id): PRÆCIS ét
// uheld pr. rytter pr. etape. v3 opfylder det per konstruktion (én lodtrækning
// pr. rytter pr. etape); v4's M10-hook kaldes pr. SEGMENT og kan derfor ramme
// den samme rytter flere gange. Broen folder derfor etapens hændelser sammen
// til ÉN række pr. rytter efter en fast, deterministisk regel:
//
//   * REPRÆSENTANT = den mest indgribende hændelse (udgået > tidsgrænse >
//     hårdt styrt > let styrt > mekanisk; ved lighed den tidligste km, så
//     rækken er uafhængig af hook-kaldsrækkefølgen).
//   * time_loss_seconds = SUMMEN af dagens tidstab for rytteren. Det er dét
//     han faktisk tabte; at vise kun ét af to uheld ville underdrive dagen.
//   * injury_days = den LÆNGSTE skade fra et STYRT (#4520: kun styrt skader —
//     v4's mechanics/incidents.ts håndhæver det allerede i kontrolstrømmen,
//     her spejles værdien blot). Sættes uanset hvilken række der blev
//     repræsentant, så en rytter der både styrtede og røg uden for
//     tidsgrænsen stadig får sine skadedage.
const V4_INCIDENT_DB_OUTCOME = Object.freeze({
  abandoned: "abandon",
  time_loss: "time_loss",
  protected_three_km_rule: "protected_three_km_rule",
});

/** Hvor indgribende er hændelsen? Højere tal vinder repræsentant-valget. */
function incidentWeight(inc) {
  if (inc.outcome === "abandoned") return 4;
  if (inc.severity === "hard") return 3;
  if (inc.severity === "light") return 2;
  return 1; // mekanisk uheld (severity er null per konstruktion)
}

function roundSeconds(value) {
  return Number.isFinite(value) ? Math.round(value) : null;
}

/**
 * v4's StageOutput → race_incidents-kompatible rækker (uden race_id/stage_number,
 * som kaldstedet stempler på — samme form som v3's rollIncidents-output).
 *
 * Rækkefølgen er stabil (rider_id) så to identiske kørsler giver identiske
 * rækker — determinismen skal holde hele vejen ud i databasen, ikke kun i
 * motoren.
 *
 * @param {{incidents?: Array, results?: Array<{rider_id, status, injury_days}>}} output
 * @returns {Array<{rider_id, kind, severity, outcome, time_loss_seconds, injury_days}>}
 */
export function incidentRowsFromV4Output(output) {
  const perRider = new Map();
  for (const inc of output?.incidents ?? []) {
    const current = perRider.get(inc.rider_id) ?? {
      rider_id: inc.rider_id,
      representative: null,
      timeLoss: 0,
      hasTimeLoss: false,
      injuryDays: null,
    };
    // `Number(null)` er 0, ikke NaN — uden null-tjekket ville en 3 km-beskyttet
    // rytter (time_loss_seconds = null pr. konstruktion) få skrevet "tabte 0
    // sekunder" i stedet for "tabte ingen tid". Det er ikke det samme udsagn.
    const loss = inc.time_loss_seconds == null ? NaN : Number(inc.time_loss_seconds);
    if (Number.isFinite(loss)) {
      current.timeLoss += loss;
      current.hasTimeLoss = true;
    }
    // #4520: injury_days er ALDRIG sat på et mekanisk uheld — filteret her er
    // andet lag, så en fremtidig kaldsvej ikke kan genindføre koblingen.
    if (inc.kind === "crash" && Number.isFinite(inc.injury_days)) {
      current.injuryDays = Math.max(current.injuryDays ?? 0, inc.injury_days);
    }
    const best = current.representative;
    if (
      !best
      || incidentWeight(inc) > incidentWeight(best)
      || (incidentWeight(inc) === incidentWeight(best) && inc.km < best.km)
    ) {
      current.representative = inc;
    }
    perRider.set(inc.rider_id, current);
  }

  // M15's tidsgrænse (#2582): rytteren har ingen uheldsrække, men SKAL have en
  // markering — den er hele forklaringen på hvorfor hans etaperække mangler,
  // og den er dét loadAbandonedRiderIds læser for at holde ham ude af næste
  // etapes startliste. En udgået rytter kan ikke også være OTL (M15 rører dem
  // ikke), så de to grene kan aldrig skrive den samme rytter to gange.
  const otlRiderIds = new Set(
    (output?.results ?? []).filter((r) => r.status === "otl").map((r) => r.rider_id),
  );

  const rows = [];
  for (const riderId of new Set([...perRider.keys(), ...otlRiderIds])) {
    const folded = perRider.get(riderId);
    const isOtl = otlRiderIds.has(riderId);
    const rep = folded?.representative ?? null;
    const outOfRace = rep?.outcome === "abandoned";
    // Terminal-udfald vinder over et tidstab: rækken skal forklare hvorfor
    // rytteren er ude, ikke hvad han tabte undervejs.
    const kind = outOfRace ? rep.kind : isOtl ? "time_limit" : (rep?.kind ?? "crash");
    const outcome = outOfRace || isOtl ? "abandon" : V4_INCIDENT_DB_OUTCOME[rep?.outcome] ?? "time_loss";
    rows.push({
      rider_id: riderId,
      kind,
      severity: kind === "time_limit" ? null : (rep?.severity ?? null),
      outcome,
      // En udgået eller OTL-rytter har ingen etapetid at tabe.
      time_loss_seconds: outOfRace || isOtl ? null : (folded?.hasTimeLoss ? roundSeconds(folded.timeLoss) : null),
      injury_days: folded?.injuryDays ?? null,
    });
  }
  return rows.sort((a, b) => compareIds(String(a.rider_id), String(b.rider_id)));
}

// ── v4-passager → race_stage_passages/race_results (#2770/#2413) ────────────
//
// EJER-BESLUTNING 6/9 (LAAST): naar v4 koerer etapen er MOTORENS EGEN M9-mekanik
// eneste kilde til spurtpoint, bjergpoint og bonussekunder — laget uden for
// motoren (racePassages.computePassages) gates AF for netop den etape. Uden
// gaten ville en rytter faa point og bonussekunder TO gange (auditens aabne
// punkt 6, spec §4).
//
// Formen er PRAECIS computePassages' egen ({passages, perRider}), saa
// kaldstedet i raceRunner kun skal vaelge kilde — ikke oversaette. Alt
// nedstrøms (passageRows, pushIndiv, accumulateStageRows, klassementerne) er
// uaendret og kan ikke se hvilken motor der regnede passagerne.

/**
 * Har etapen overhovedet rutedata nok til at have passager?
 *
 * SAMME data-gate som racePassages.computePassages (#2784): en legacy-raekke
 * uden BAADE distance, stigninger og spurter er ikke en rute — den ville
 * ellers faa et fantom-maal ved km 0 og dele Tour-point ud midt i en sæson.
 * v4's routeAdapter syntetiserer segmenter for saadan en raekke, saa gaten SKAL
 * ligge her: motoren kan ikke selv se forskel paa en syntese og en rigtig rute.
 */
export function stageHasPassageRouteData(stageProfile = {}) {
  const rawDistance = stageProfile.distance_km;
  const distance = rawDistance == null ? NaN : Number(rawDistance);
  const hasDistance = Number.isFinite(distance) && distance > 0;
  const climbs = Array.isArray(stageProfile.climbs) ? stageProfile.climbs : [];
  const sprints = Array.isArray(stageProfile.sprints) ? stageProfile.sprints : [];
  return hasDistance || climbs.length > 0 || sprints.length > 0;
}

/**
 * v4's StageOutput → computePassages-kompatibelt passage-lag, eller `null` naar
 * v4 IKKE er kilden for denne etape (endagsloeb eller rutedata-loes raekke).
 * `null` betyder "brug det gamle lag" — og det gamle lag returnerer selv tomt
 * i praecis de to tilfaelde, saa ingen af dem giver point ad bagvejen.
 *
 * @param {{passages?: Array, passage_totals?: Array}} output
 * @param {{stageProfile?: object, isStageRace?: boolean}} ctx
 * @returns {{passages: Array, perRider: Map<string, {kom_points: number, sprint_points: number, bonus_seconds: number}>}|null}
 */
export function passagesFromV4Output(output, { stageProfile = {}, isStageRace = false } = {}) {
  if (!isStageRace) return null;
  if (!stageHasPassageRouteData(stageProfile)) return null;
  const passages = Array.isArray(output?.passages) ? output.passages : [];
  const perRider = new Map();
  for (const row of output?.passage_totals ?? []) {
    perRider.set(row.rider_id, {
      kom_points: row.kom_points ?? 0,
      sprint_points: row.sprint_points ?? 0,
      bonus_seconds: row.bonus_seconds ?? 0,
    });
  }
  return { passages, perRider };
}

/**
 * raceRunner's simEntrant-form → v4's Entrant (kerne-kontrakten).
 * Bruger v4's EGEN entrantAdapter — ingen parallel evne-normalisering her.
 *
 * `condition` er 0-1; raceRunner bærer `fatigue` på 0-100-skalaen, så den
 * inverteres. M7 (distance-slid) forbruger feltet siden 6/9.
 *
 * `team_id` (M16 holdspil, #4246): raceRunner's simEntrant bærer det allerede
 * (samme felt `rosterForOrders` nedenfor læser). Uden det kan v4 ikke kende
 * forskel på en kaptajn med tre hjælpere og en kaptajn helt alene — auditten
 * 5/9's "ved et flip forsvinder både hjælperens pris og kaptajnens fordel".
 * Rollen alene er IKKE nok: `mechanics/teamPlay.ts` kræver begge, præcis som
 * v3's `buildTeamContext` springer enhver entrant uden team_id ELLER
 * race_role over.
 */
function toV4Entrants(entrants, entrantAdapter, effortOverrideByRider = new Map(), { withForm = false, peakDay = null, roleOverrideByRider = null } = {}) {
  return entrants.map((e) => {
    const fatigue = Number(e.fatigue);
    const condition = Number.isFinite(fatigue) ? 1 - Math.min(Math.max(fatigue, 0), 100) / 100 : 1;
    const entrant = entrantAdapter.entrantFromAbilitiesRow(e.abilities ?? {}, {
      riderId: e.rider_id,
      // #5981 (KUN s5_profiles_v3): et AI-holds delte kaptajn (buildStageOrderPlan.aiRoleByRider).
      role: roleOverrideByRider?.get(String(e.rider_id)) ?? e.race_role,
      // #5571: et AI-holds indsats kommer fra dets ordre (M14), fordi motoren
      // laeser Entrant.effort og ikke ordrens effort-felt. Kortet indeholder
      // KUN AI-holdenes ryttere; menneskeholdenes kilde er uaendret.
      effort: effortOverrideByRider.get(String(e.rider_id)) ?? e.effort,
      condition,
      teamId: e.team_id,
    });
    // #6156: rytterens form KUN under official_times_v3 og kun naar der ER
    // form-data; ellers baerer Entrant intet form-felt (byte-identisk input).
    if (!withForm) return entrant;
    const form = riderFormForV4(e);
    const withRiderForm = form === null ? entrant : { ...entrant, form };
    // #6156 (KUN s5_profiles_v2 + race_form_peaks; ejer 21/10 "A: byg"): peakDay er sat =>
    // toppen/dykket som eget led (form_peak_points) oven i formen, som motoren ikke
    // klemmer ved 100. Uden top paa dagen (og i alle aeldre revisioner) intet felt.
    const peakPoints = peakDay === null ? null : peakFormPointsForV4(e, peakDay);
    return peakPoints === null ? withRiderForm : { ...withRiderForm, form_peak_points: peakPoints };
  });
}

/**
 * #6156 (ejer 21/10, KUN s5_profiles_v2): formtoppens tillaeg (positiv) eller dykket i
 * tilbagebetalingen (negativ) i formpoint paa etapedagen, eller null uden top/dyk.
 * Stoerrelsen er den formplanlaeggeren viser (racePeaks.peakComponentForStage +
 * plannerBoard.scoreComponentToFormPoints). Motoren laegger den oven i formen som eget
 * led (physiology.formPeakCpModifier), saa den IKKE klemmes ved form 100. REN.
 *
 * @param {{peakWindows?: Array<{start:number,end:number,trainingQuality?:number}>}} entrant
 * @param {number|null|undefined} peakDay
 * @returns {number|null}
 */
export function peakFormPointsForV4(entrant, peakDay) {
  const windows = entrant?.peakWindows;
  if (peakDay == null || !Array.isArray(windows) || windows.length === 0) return null;
  const component = peakComponentForStage({ stageDay: peakDay, windows });
  if (!component) return null;
  const points = scoreComponentToFormPoints(component);
  return points ? points : null;
}

/**
 * #6156: nulpunktet for en rytter uden form-data, naar han har en formtop at
 * laegge oven i. Samme neutrale middel som v3's formComponent og v4's
 * FORM_CP_TUNING.neutralForm (kontrakt-test i raceEngineV4Bridge.test.js).
 */
export const NEUTRAL_FORM_FOR_PEAK = 50;

/**
 * #6156: den SAMLEDE form (form + top, klampet 0-100). Siden ejer 21/10 ("A: byg") er
 * det KUN den form risikoen for en daarlig dag ser (motoren regner den selv af
 * Entrant.form + Entrant.form_peak_points); ydeevnen faar toppen som eget led, der
 * ikke klemmes ved 100. Beholdt som reference for den kontrakt (tests).
 *
 * Oprindelig: rytterens SAMLEDE form paa etapedagen, som v4 skal
 * se den (spec 2026-10-04 §3.1, ejer 4/10: "én samlet form"). Formen
 * (rider_condition.form) + formtoppens tillaeg, naar dagen ligger i et af
 * rytterens peak-vinduer, eller minus dykket, naar dagen ligger i
 * tilbagebetalingen efter et vindue. Klampes til skalaen 0-100.
 *
 * Toppens stoerrelse opfindes ikke her: fasen og tillaegget er v3's egen
 * racePeaks.peakComponentForStage (vinduets traeningskvalitet, samme konstanter),
 * omregnet til formpoint med planlaeggerens egen omregning
 * (plannerBoard.scoreComponentToFormPoints). Det er altsaa den samme vaerdi
 * formplanlaeggeren viser spilleren.
 *
 * Uden top/dyk paa dagen (ingen vinduer, ingen peakDay, dagen uden for alle
 * vinduer) er svaret praecis riderFormForV4 (byte-identisk med s5_profiles_v1).
 * En rytter uden form-data men med en top faar toppen oven i det neutrale
 * middel. REN: ingen DB, ingen kalender (peakDay og vinduerne er allerede
 * dag-ordinaler, sat af raceRunner.attachPeakContext).
 *
 * @param {{form?: number|string|null, peakWindows?: Array<{start:number,end:number,trainingQuality?:number}>}} entrant
 * @param {number|null|undefined} peakDay  etapens dag-ordinal (stage.peakDay)
 * @returns {number|null}
 */
export function combinedFormForV4(entrant, peakDay) {
  const base = riderFormForV4(entrant);
  const windows = entrant?.peakWindows;
  if (peakDay == null || !Array.isArray(windows) || windows.length === 0) return base;
  const component = peakComponentForStage({ stageDay: peakDay, windows });
  if (!component) return base;
  const points = scoreComponentToFormPoints(component);
  if (!points) return base;
  const combined = (base ?? NEUTRAL_FORM_FOR_PEAK) + points;
  return Math.min(Math.max(combined, 0), 100);
}

/**
 * #6156: rytterens form (rider_condition.form, 0-100) som v4 skal se den, eller
 * null naar der intet er at sende. raceRunner baerer den paa simEntrant.form;
 * foer #6156 smed toV4Entrants den vaek, og v4 kaldte jour sans med form=null.
 *
 * KUN formen: formtoppens tillaeg / dykket bagefter laegges IKKE til her (ejer
 * 10/10: formtoppe kobles paa ved S5; under s5_profiles_v2 goer
 * combinedFormForV4 det oven paa denne). Klampes til
 * skalaen 0-100. REN: ingen DB, ingen datoer.
 *
 * @param {{form?: number|string|null}} entrant
 * @returns {number|null}
 */
export function riderFormForV4(entrant) {
  const raw = entrant?.form;
  if (raw == null || raw === "") return null;
  const form = Number(raw);
  if (!Number.isFinite(form)) return null;
  return Math.min(Math.max(form, 0), 100);
}

/**
 * Løbet omkring etapen (#5571), sådan som M14 skal kende det: etapeløb eller
 * ej, og rute-typen på hver SENERE etape (til "den afgørende dag" og til om
 * sprinterne skal gemme benene til i morgen).
 *
 * `raceStages` er løbets etape-rækker (kaldstedet har dem allerede); de læses
 * gennem v4's egen routeAdapter, så profil og finale normaliseres præcis som
 * dagens rute. Uden rækker (null) er løbet ukendt, og M14 bruger hverken
 * grupettoen eller alt-ud.
 *
 * @returns {{is_stage_race: boolean, later_stages: Array<{profile_type: string, finale_type: string|null}>}|undefined}
 */
export function raceContextForStage({ raceStages, stageNumber, isStageRace, routeFromStageProfileRow }) {
  if (!Array.isArray(raceStages)) return undefined;
  const later = raceStages
    .filter((s) => (Number(s?.stage_number) || 1) > stageNumber)
    .sort((a, b) => (Number(a.stage_number) || 1) - (Number(b.stage_number) || 1))
    .map((s) => {
      const r = routeFromStageProfileRow(s);
      return { profile_type: r.profile_type, finale_type: r.finale_type ?? null };
    });
  return { is_stage_race: isStageRace === true, later_stages: later };
}

/**
 * #5978 (#5984 Task 4): StageInput.gc_context af det PUBLICEREDE klassement
 * foer etapen. REN. Kun dagens startere tæller; hullet regnes fra den bedste
 * starter (en udgået førende rytter er ikke med i dagens løb). Eksplicitte
 * tilstande, aldrig en tom liste der kunne læses som "alle står lige":
 *   - endagsløb                 -> { status: "one_day" }
 *   - standings === [] (ingen etaper kørt endnu) -> { status: "first_stage" }
 *   - standings null/ugyldig    -> { status: "missing" } (motoren diagnosticerer)
 *
 * @param {{ isStageRace: boolean, stageNumber: number,
 *   standings: Array<{rider_id: string, time: number}>|null|undefined,
 *   starterIds: Iterable<string> }} args  standings = rankByCumTimeAsc-output
 *   (kumuleret tid minus bonus, allerede rangeret) for etaperne FØR i dag.
 */
export function buildGcContext({ isStageRace, stageNumber, standings, starterIds }) {
  if (!isStageRace) return { status: "one_day" };
  const stage = Number(stageNumber);
  const stageNo = Number.isFinite(stage) && stage >= 1 ? stage : null;
  if (Array.isArray(standings) && standings.length === 0) {
    return stageNo ? { status: "first_stage", stage_number: stageNo } : { status: "missing" };
  }
  if (!Array.isArray(standings) || !stageNo) return stageNo ? { status: "missing", stage_number: stageNo } : { status: "missing" };
  const starters = new Set([...starterIds].map(String));
  const rows = standings
    .filter((s) => s && s.rider_id != null && starters.has(String(s.rider_id)) && Number.isFinite(Number(s.time)))
    .map((s) => ({ rider_id: String(s.rider_id), time: Number(s.time) }));
  if (rows.length === 0) return { status: "missing", stage_number: stageNo };
  // Rækkefølgen er klassementets egen (tid, countback, rider_id) — bevares.
  const best = Math.min(...rows.map((r) => r.time));
  const ranked = rows.map((r, i) => ({ rider_id: r.rider_id, rank: i + 1, gap_seconds: Math.max(0, Math.round((r.time - best) * 100) / 100) }));
  return { status: "standings", stage_number: stageNo, leader_id: ranked[0].rider_id, standings: ranked };
}

/**
 * #5978 (KUN s5_profiles_v1): GC-konteksten med S5-trusselsmodellens maerker
 * (mechanics/gcThreat.ts S5GcMarks). REN. Foerste etape bliver et klassement hvor
 * alle dagens startere staar lige (rang 1, intet hul, ingen foerer); et klassement
 * faar maerket; endagsloeb og manglende data er uaendrede.
 */
/**
 * #6818 (ejer 21/10, "Ja, med A"; KUN s5_profiles_v2): loebets etaper (profiltype + etapens
 * egne krav) til motorens loebsspecifikke klassementsevne (gcThreat.raceGcAbilityModel).
 * null uden etaper eller krav. REN.
 */
export function raceGcStagesFor(raceStages, routeFromStageProfileRow) {
  if (!Array.isArray(raceStages) || raceStages.length === 0) return null;
  const out = [];
  for (const s of raceStages) {
    const demand = s?.demand_vector;
    if (!demand || typeof demand !== "object") continue;
    out.push({ stage_number: Number(s.stage_number) || 1, profile_type: routeFromStageProfileRow(s).profile_type, demand });
  }
  return out.length ? out.sort((a, b) => a.stage_number - b.stage_number) : null;
}

/** #6818: klassementet med loebets etaper, kun naar det er et klassement og der er etaper. */
function withRaceGcStages(gcContext, raceGcStages) {
  return raceGcStages && gcContext?.status === "standings" ? { ...gcContext, race_gc_stages: raceGcStages } : gcContext;
}

export function withS5ThreatModel(gcContext, startlist) {
  if (gcContext?.status === "standings") return { ...gcContext, threat_model: "s5" };
  if (gcContext?.status !== "first_stage" || !Array.isArray(startlist) || startlist.length === 0) return gcContext;
  const standings = startlist.map((e) => ({ rider_id: String(e.rider_id), rank: 1, gap_seconds: 0 }));
  return { status: "standings", stage_number: gcContext.stage_number, leader_id: null, standings, threat_model: "s5", first_stage: true };
}

/**
 * #6912 (KUN med forspringskurven): marker team_tactics-ordren for hold hvis manager selv har
 * gemt stancen "chase" for etapen (samme raekke som ordre-adapteren laegger ovenpaa: sidste
 * raekke pr. hold for etapen). Ny liste; input muteres ikke. Parameternavnet er
 * breakawayCurve6912.ts's MANAGER_CHASE_6912_PARAM.
 */
export function withManagerChase6912(orders, teamOrderRows, stageNumber) {
  const rowByTeam = new Map();
  for (const row of teamOrderRows ?? []) if (row && row.stage_number === stageNumber) rowByTeam.set(String(row.team_id), row);
  const teams = new Set([...rowByTeam].filter(([, row]) => row.breakaway_stance === "chase").map(([teamId]) => teamId));
  if (teams.size === 0) return orders;
  return orders.map((o) => (o.kind === "team_tactics" && teams.has(String(o.team_id)) ? { ...o, params: { ...(o.params ?? {}), manager_chase_6912: true } } : o));
}

/**
 * #7557 (KUN s5_profiles_v3 + kontakten, SLUKKET): marker team_tactics-ordren for hold hvis
 * manager selv har gemt stancen "let_go" for etapen, saa ordren vinder over motorens egen jagt.
 * Ny liste; input muteres ikke. Parameternavnet er teamChaseReaction.ts's MANAGER_LET_GO_7557_PARAM.
 */
export function withManagerLetGo7557(orders, teamOrderRows, stageNumber) {
  const rowByTeam = new Map();
  for (const row of teamOrderRows ?? []) if (row && row.stage_number === stageNumber) rowByTeam.set(String(row.team_id), row);
  const teams = new Set([...rowByTeam].filter(([, row]) => row.breakaway_stance === "let_go").map(([teamId]) => teamId));
  if (teams.size === 0) return orders;
  return orders.map((o) => (o.kind === "team_tactics" && teams.has(String(o.team_id)) ? { ...o, params: { ...(o.params ?? {}), manager_let_go_7557: true } } : o));
}

/**
 * Byg v4's StageInput af PRÆCIS de data raceRunner allerede har i hånden.
 * REN: ingen DB-kald (kaldstedet henter etape-rækken og ordre-rækkerne).
 *
 * @param {{
 *   modules: object,
 *   entrants: Array<object>,
 *   stageProfile: object,
 *   seedString: string,
 *   stageNumber: number,
 *   teamOrderRows?: Array<object>,
 *   isStageRace?: boolean,
 *   raceStages?: Array<object>|null,
 *   squad?: string|null,
 *   jerseyLeaders?: {points?: string|null, kom?: string|null}|null,
 * }} args  squad: løbets trup; kun "u23"/"junior" sættes på input (mildere tidsgrænse, ejer 28/9).
 *   jerseyLeaders (#5914): point-/bjergfoererne foer etapen; sættes kun når mindst én findes.
 */
export function buildV4StageInput({
  queenStageGap7236 = false, // #7236 (slukket)
  stagePlanDroppedFront7635 = false, // #7635 (slukket)
  splitAttackCause7640 = false, // #7640 (slukket)
  descentRegroupCap7644 = false, // #7644 (slukket)
  hillySelection8799 = false, // #8799 (slukket): #7645-selektionen + #8189-afslutningen bag én kontakt
  letGoOrder7557 = false, // #7557 (slukket)
  breakawayHold6912 = false, // #6912 (slukket)
  lateCatch6912 = null, attackEnergy7884 = null, // #6912 + #7884 (slukket)
  captainBunchSprint9895 = false, // #9895 (slukket)
  helperIfCaptainDropped5574 = false, // #5574 (slukket)
  ittNoDayRoll7726 = false, // #7726 (slukket)
  teamChase7730 = false, // #7730 (slukket)
  jerseyHunt7855 = false, // #7855 (slukket)
  longAttack7884 = false, // #8828 (slukket)
  timeLimitFatigue7715 = false, // #7715 (slukket)
  modules, entrants, stageProfile, seedString, stageNumber, teamOrderRows = [], isStageRace = false, raceStages = null, squad = null, jerseyLeaders = null,
  rulesRevision = "legacy", gcStandings = null, formPeaks = true, dayForm6649 = false, breakawayCurve6912 = false,
}) {
  // #5955: løbets bundne taktiske regel-revision (raceRunner.bindRaceRulesRevision).
  // En ukendt værdi er en fejl, aldrig nyeste regler.
  if (!isKnownRulesRevision(rulesRevision)) {
    throw new Error(`raceEngineV4Bridge: ukendt rulesRevision ${JSON.stringify(rulesRevision)}`);
  }
  const route = modules.route.routeFromStageProfileRow(stageProfile);
  // Ordrer (#4246): ROLLEN er standardordren, og etapens gemte række er dagens
  // overlay oven på den. Adapteren får derfor hele startlistens (hold, rytter,
  // rolle) — et løb hvor ingen har rørt taktik-kortet kører rollernes egen
  // standard (en `hunter` prøver udbruddet, et sprint-tog kører for holdets
  // spurt-kaptajn), ikke en tom neutral ordre.
  //
  // #5571: et AI-holds standardordre er M14's (samme TeamOrder-type, ingen
  // sidekanal). Adapteren skal derfor også vide hvilke hold der er AI-styrede
  // (`team_is_ai`, sat af raceRunner) og kende rytternes evner, dagens rute og
  // løbet omkring den. Et menneskehold får aldrig M14.
  const rosterForOrders = entrants
    .filter((e) => e.team_id != null && e.rider_id != null)
    .map((e) => ({
      team_id: String(e.team_id),
      rider_id: String(e.rider_id),
      role: e.race_role ?? null,
      is_ai: e.team_is_ai === true,
      abilities: e.abilities ?? null,
    }));
  const plan = modules.orders.buildStageOrderPlan({
    rows: teamOrderRows,
    stageNumber,
    roster: rosterForOrders,
    context: {
      route: { profile_type: route.profile_type, finale_type: route.finale_type ?? null },
      race: raceContextForStage({
        raceStages,
        stageNumber,
        isStageRace,
        routeFromStageProfileRow: modules.route.routeFromStageProfileRow,
      }),
      // #6097: kun orders_gc_v2 aendrer AI-holdenes udbrudsforsoeg (M14);
      // legacy/orders_gc_v1 faar et uaendret kontekst-objekt.
      ...(isOrdersGcV2OrLater(rulesRevision) ? { rules_revision: rulesRevision } : {}),
      // #6912 (KUN s5_profiles_v3 + kontakten, SLUKKET): adapteren markerer managerens eget valg.
      ...(breakawayHold6912 === true && isS5ProfilesV3OrLater(rulesRevision) ? { breakaway_hold_6912: true } : {}),
      ...(lateCatch6912 && isS5ProfilesV3OrLater(rulesRevision) ? { late_catch_6912: true } : {}),
      // #9895 (KUN s5_profiles_v3 + kontakten, SLUKKET): adapteren sender spillerens gemte indsats som ordre for spurten.
      ...(captainBunchSprint9895 === true && isS5ProfilesV3OrLater(rulesRevision) ? { captain_bunch_sprint_9895: true } : {}),
      // #5574 (KUN s5_profiles_v3 + kontakten, SLUKKET): adapteren sender hjaelpernes "Hvis kaptajnen er sat".
      ...(helperIfCaptainDropped5574 === true && isS5ProfilesV3OrLater(rulesRevision) ? { helper_if_captain_dropped_5574: true } : {}),
      // #6818 (KUN s5_profiles_v2): samme klassement som motoren faar, saa AI-holdene sender
      // en anden rytter i stedet for en klassementsrytter, motoren blokerer i morgenudbruddet.
      ...(isS5ProfilesV2OrLater(rulesRevision)
        ? { gc_context: withRaceGcStages(withS5ThreatModel(buildGcContext({ isStageRace, stageNumber, standings: gcStandings, starterIds: rosterForOrders.map((r) => r.rider_id) }), rosterForOrders), raceGcStagesFor(raceStages, modules.route.routeFromStageProfileRow)) }
        : {}),
      // #2757 S1 (KUN s5_profiles_v3): pointtroejens foerer, saa hans hold kan sende en pointjaeger.
      ...(isS5ProfilesV3OrLater(rulesRevision) && jerseyLeaders?.points ? { points_leader_rider_id: String(jerseyLeaders.points) } : {}),
      // #6937 B1 (KUN s5_profiles_v3): bjergjaegerne, saa et AI-hold kan sende sin i udbrud.
      ...(isS5ProfilesV3OrLater(rulesRevision) && jerseyLeaders?.komHunters?.length ? { kom_hunter_rider_ids: jerseyLeaders.komHunters.map(String) } : {}),
    },
  });
  // #6156: kun official_times_v3 baerer rytterens form (uden formtoppe);
  // KUN s5_profiles_v2 laegger formtoppen/dykket oveni (den samlede form).
  const startlist = toV4Entrants(entrants, modules.entrants, plan.aiEffortByRider, {
    withForm: sharedTimeModelGeneration(rulesRevision) === 3,
    // #6156 (ejer 19/10): og kun naar flaget race_form_peaks er taendt (formPeaks).
    peakDay: isS5ProfilesV2OrLater(rulesRevision) && formPeaks ? (stageProfile?.peakDay ?? null) : null,
    roleOverrideByRider: plan.aiRoleByRider ?? null,
  });
  // #6912 (KUN s5_profiles_v3 + kontakten, SLUKKET): en spillers gemte jag-ordre markeres, saa
  // forspringskurven kun begraenser den automatiske jagt (breakawayCurve6912.ts MANAGER_CHASE_6912_PARAM).
  const curve6912 = breakawayCurve6912 === true && isOrdersGcRulesRevision(rulesRevision) && isS5ProfilesV3OrLater(rulesRevision);
  const curveOrders = curve6912 ? withManagerChase6912(plan.orders, teamOrderRows, stageNumber) : plan.orders;
  // #7557 (KUN s5_profiles_v3 + kontakten, SLUKKET): markeringen paa ordren er hele kontakten.
  const orders = letGoOrder7557 === true && isOrdersGcRulesRevision(rulesRevision) && isS5ProfilesV3OrLater(rulesRevision) ? withManagerLetGo7557(curveOrders, teamOrderRows, stageNumber) : curveOrders;
  const input = { route, startlist, orders, seed: seedString, tuning: modules.tuning.RACE_V4_TUNING };
  // Ejer 28/9: kun ungdomsloeb baerer truppen; seniorens input er uaendret.
  if (squad === "u23" || squad === "junior") input.squad = squad;
  // #5914: kun naar der ER en foerer — et input uden foerere er uaendret.
  if (jerseyLeaders && (jerseyLeaders.points || jerseyLeaders.kom)) {
    input.jersey_leaders = { points: jerseyLeaders.points ?? null, kom: jerseyLeaders.kom ?? null };
    // #6937 B1 (KUN s5_profiles_v3): bjergjaegerne kaemper om bjergtoppene undervejs.
    if (isS5ProfilesV3OrLater(rulesRevision) && jerseyLeaders.komHunters?.length) input.jersey_leaders.kom_hunters = jerseyLeaders.komHunters.map(String);
  }
  // #5955: kun den nye revision bæres; legacy-input er byte-identisk med før.
  if (isOrdersGcRulesRevision(rulesRevision)) {
    input.rules_revision = rulesRevision;
    // #6649 (KUN s5_profiles_v3): dagsformen med forklaring kun naar kalderen eksplicit
    // sender dayForm6649=true. raceRunner goer det kun naar app_config day_form_6649 = "on"
    // (dayForm6649Flag.js); vaerdien er med i run-identiteten og #1857-genafspilningen.
    // #7236 (KUN s5_profiles_v3, SLUKKET): topgabets loft paa dronningeetaper; kun naar kalderen eksplicit sender queenStageGap7236=true (raceRunner: kun ved app_config queen_stage_gap_7236 = "on").
    if (queenStageGap7236 === true && isS5ProfilesV3OrLater(rulesRevision)) input.queen_stage_gap_7236 = true;
    // #7635 (KUN s5_profiles_v3, SLUKKET): etapeplanens "sat"-regel; kun naar kalderen eksplicit sender stagePlanDroppedFront7635=true (raceRunner: kun ved app_config stage_plan_dropped_front_7635 = "on").
    if (stagePlanDroppedFront7635 === true && isS5ProfilesV3OrLater(rulesRevision)) input.stage_plan_dropped_front_7635 = true;
    // #7640 (KUN s5_profiles_v3, SLUKKET): angrebets split faar aarsagen "attack"; kun naar kalderen eksplicit sender splitAttackCause7640=true.
    if (splitAttackCause7640 === true && isS5ProfilesV3OrLater(rulesRevision)) input.split_attack_cause_7640 = true;
    // #7644 (KUN s5_profiles_v3, SLUKKET): loftet paa nedkoerslens samling pr. km; kun ved app_config descent_regroup_cap_7644 = "on".
    if (descentRegroupCap7644 === true && isS5ProfilesV3OrLater(rulesRevision)) input.descent_regroup_cap_7644 = true;
    // #8799 (KUN s5_profiles_v3, SLUKKET): dalens selektion (#7645) og afslutningen efter dagens haardhed (#8189); kun for et loeb stemplet til app_config hilly_selection_8799 ved foerste etape.
    if (hillySelection8799 === true && isS5ProfilesV3OrLater(rulesRevision)) input.hilly_selection_8799 = true;
    // #6912 (KUN s5_profiles_v3, SLUKKET): udbrudsreglerne paa bjerg; kun for et loeb stemplet til kontakten ved foerste etape.
    if (breakawayHold6912 === true && isS5ProfilesV3OrLater(rulesRevision)) input.breakaway_hold_6912 = true;
    if (lateCatch6912 && isS5ProfilesV3OrLater(rulesRevision)) input.late_catch_6912 = lateCatch6912;
    if (attackEnergy7884 && isS5ProfilesV3OrLater(rulesRevision)) input.attack_energy_7884 = attackEnergy7884;
    // #9895 (KUN s5_profiles_v3, SLUKKET): kaptajnen i massespurten; kun for et etapeloeb stemplet til kontakten ved foerste etape.
    if (captainBunchSprint9895 === true && isS5ProfilesV3OrLater(rulesRevision)) input.captain_bunch_sprint_9895 = true;
    // #5574 (KUN s5_profiles_v3, SLUKKET): "Hvis kaptajnen er sat"; kun for et loeb stemplet til kontakten ved foerste etape.
    if (helperIfCaptainDropped5574 === true && isS5ProfilesV3OrLater(rulesRevision)) input.helper_if_captain_dropped_5574 = true;
    // #7726 (KUN s5_profiles_v3, SLUKKET): enkeltstart uden dagsudsving; kun for loeb bundet til kontakten ved foerste etape.
    if (ittNoDayRoll7726 === true && isS5ProfilesV3OrLater(rulesRevision)) input.itt_no_day_roll_7726 = true;
    // #7730 (KUN s5_profiles_v3, SLUKKET): jagt-gulvet afgoeres af de hold der jager; kun for et loeb der blev bundet til kontakten foer start.
    if (teamChase7730 === true && isS5ProfilesV3OrLater(rulesRevision)) input.team_chase_7730 = true;
    // #7855 (KUN s5_profiles_v3, SLUKKET): troejejagten i etapeplanen; kun for et loeb bundet til kontakten foer start.
    if (jerseyHunt7855 === true && isS5ProfilesV3OrLater(rulesRevision)) input.jersey_hunt_7855 = true;
    // #8828 (KUN s5_profiles_v3, SLUKKET): "Angrib paa"-stederne i etapeplanen; kun for et loeb stemplet til kontakten ved foerste etape.
    if (longAttack7884 === true && isS5ProfilesV3OrLater(rulesRevision)) input.long_attack_7884 = true;
    // #7715 (KUN s5_profiles_v3, SLUKKET): hvem der er for traette til etapen; kun naar raceRunner har bundet kontakten til loebet.
    if (timeLimitFatigue7715 === true && isS5ProfilesV3OrLater(rulesRevision)) input.time_limit_fatigue_7715 = timeLimitFatigueSeverities7715({ riders: entrants, stageRow: stageProfile, revision: rulesRevision });
    if (dayForm6649 === true && isS5ProfilesV3OrLater(rulesRevision)) input.day_form_6649 = true;
    // #6912 (KUN s5_profiles_v3, SLUKKET): forspringskurven; kun naar kalderen eksplicit sender breakawayCurve6912=true (testporten).
    if (curve6912) input.breakaway_curve_6912 = true;
    // #5978: GC-konteksten bæres KUN under orders_gc_v1 (legacy-input uændret).
    input.gc_context = buildGcContext({
      isStageRace,
      stageNumber,
      standings: gcStandings,
      starterIds: startlist.map((e) => e.rider_id),
    });
    // #5978 (KUN s5_profiles_v1): S5-trusselsmodellen (gcThreat.ts). Paa foerste etape
    // staar alle dagens startere lige (rang 1, intet hul), saa feltet ogsaa dér reagerer.
    if (isS5ProfilesV1OrLater(rulesRevision)) input.gc_context = withS5ThreatModel(input.gc_context, startlist);
    // #6818 (KUN s5_profiles_v2): loebets etaper til den loebsspecifikke klassementsevne.
    if (isS5ProfilesV2OrLater(rulesRevision)) input.gc_context = withRaceGcStages(input.gc_context, raceGcStagesFor(raceStages, modules.route.routeFromStageProfileRow));
    // #5978 (KUN orders_gc_v3): etaper tilbage efter i dag (farlighedens potentiale).
    if (isOrdersGcV3OrLater(rulesRevision) && input.gc_context.status === "standings" && Array.isArray(raceStages)) {
      input.gc_context.stages_remaining = raceStages.filter((s) => (Number(s?.stage_number) || 1) > Number(stageNumber)).length;
    }
  }
  return input;
}

/**
 * v4's egen tidslinje, kørt gennem motorens EGEN validator (#2410 §2.3 +
 * fog-gaten #1791) før den slippes videre til persistering.
 *
 * Auditten 5/9 fandt validatoren "bygget og slukket" — den havde nul
 * kaldssteder i drift. Her er kaldsstedet: præcis dér hvor motorens events
 * første gang forlader motoren på vej mod en spillerflade.
 *
 * KONTRAKT VED BRUD: tidslinjen er et ADDITIVT artefakt oven på resultatet
 * (spec §2.1) — den må aldrig vælte en etape. Et brud logges (så det larmer i
 * prod-loggen) og etapen kører videre UDEN tidslinje, hvilket er præcis den
 * degradering `race_stage_timeline`-flaget allerede beskriver for flag-off.
 *
 * @returns {{timeline_version: number, events: Array}|null}
 */
function safeV4Timeline({ modules, v4Output, riderIds, distanceKm, stageNumber }) {
  const timeline = v4Output?.timeline;
  if (!timeline || !Array.isArray(timeline.events)) return null;
  const validate = modules?.timeline?.validateTimelineEvents;
  if (typeof validate !== "function") return timeline;
  const violations = validate(timeline.events, {
    distanceKm: Number(distanceKm) || 0,
    knownRiderIds: new Set(riderIds),
  });
  if (violations.length) {
    console.error(
      `  ⚠️  loebsmotor v4 etape ${stageNumber}: tidslinjen brød #2410 §2.3 og persisteres IKKE — `
      + violations.map((v) => `[${v.rule}] ${v.message}`).join("; "),
    );
    return null;
  }
  return timeline;
}

/**
 * #7725: dagsformens ord på tidslinjen, lige før målstregen. Kun på det der går mod
 * spillerfladen: motorens output returneres uændret, og resultatet kan ikke flytte
 * sig. Kræver at motoren faktisk kørte #6649-dagsformen, ellers ville ordene lyve.
 */
function withDayWords7725({ modules, input, v4Output }) {
  const events = v4Output?.timeline?.events;
  if (!Array.isArray(events) || input.day_form_6649 !== true) return v4Output;
  const words = modules.core.dayWordEvents7725(input.startlist, input.route, input.seed);
  const at = events.findIndex((e) => e.type === "finish");
  const merged = at < 0 ? [...events, ...words] : [...events.slice(0, at), ...words, ...events.slice(at)];
  return { ...v4Output, timeline: { ...v4Output.timeline, events: merged } };
}

/**
 * Byg en drop-in-erstatning for raceSimulator.simulateStage oven på et sæt
 * allerede-indlæste v4-moduler. Eksporteret separat fra loadRaceEngineV4 så
 * tests kan bygge adapteren af rigtige imports uden dynamisk import.
 *
 * @param {object} modules  { core, tuning, entrants, route, orders, timeline }
 * @returns {{ version: number, simulateStage: Function }}
 */
export function createRaceEngineV4Adapter(modules) {
  return {
    version: ENGINE_VERSION_V4,
    /**
     * @param {{entrants, stageProfile, seedString, stageNumber, teamOrderRows?, isStageRace?, raceStages?}} args
     *   raceStages (#5571): løbets etape-rækker, så AI-holdene kender løbet
     *   omkring etapen. Udeladt = løbet er ukendt for M14.
     * @returns {{ranked: Array, incidents: Array, passages: object|null, timeline: object|null, v4Output: object}}
     */
    simulateStage({ entrants, stageProfile, seedString, stageNumber, teamOrderRows = [], isStageRace = false, raceStages = null, squad = null, jerseyLeaders = null, rulesRevision = "legacy", gcStandings = null, formPeaks = true, dayForm6649 = false, breakawayCurve6912 = false, queenStageGap7236 = false, stagePlanDroppedFront7635 = false, splitAttackCause7640 = false, descentRegroupCap7644 = false, hillySelection8799 = false, letGoOrder7557 = false, breakawayHold6912 = false, lateCatch6912 = null, attackEnergy7884 = null, captainBunchSprint9895 = false, helperIfCaptainDropped5574 = false, dayWords7725 = false, ittNoDayRoll7726 = false, teamChase7730 = false, jerseyHunt7855 = false, longAttack7884 = false, timeLimitFatigue7715 = false }) {
      if (!Array.isArray(entrants) || entrants.length === 0) {
        throw new Error("raceEngineV4Bridge: entrants kraeves (tomt startfelt)");
      }
      if (typeof seedString !== "string" || !seedString) {
        throw new Error("raceEngineV4Bridge: seedString (streng) kraeves");
      }
      const input = buildV4StageInput({
        modules, entrants, stageProfile, seedString, stageNumber, teamOrderRows, isStageRace, raceStages, squad, jerseyLeaders, rulesRevision, gcStandings, formPeaks, dayForm6649, breakawayCurve6912, queenStageGap7236, stagePlanDroppedFront7635, splitAttackCause7640, descentRegroupCap7644, hillySelection8799, letGoOrder7557, breakawayHold6912, lateCatch6912, attackEnergy7884, captainBunchSprint9895, helperIfCaptainDropped5574, ittNoDayRoll7726, teamChase7730, jerseyHunt7855, longAttack7884, timeLimitFatigue7715,
      });
      // #5577: med trace, når kernen har den (#5578), så fortællingen får
      // motorens egen dom over udbruddet. `output` er byte-identisk med
      // simulateStageV4(input) — tracen er rene måledata ved siden af.
      const { output: v4Output, trace } = typeof modules.core.simulateStageV4WithTrace === "function"
        ? modules.core.simulateStageV4WithTrace(input)
        : { output: modules.core.simulateStageV4(input), trace: null };
      const teamIdByRider = new Map(entrants.map((e) => [e.rider_id, e.team_id ?? null]));
      const result = {
        ranked: rankedFromV4Output(v4Output, { teamIdByRider, breakawayWin: trace?.breakaway_win ?? null, rulesRevision }),
        // #4879: M10 (#2944) + M15 (#2582) er koblet ind i motoren, så broen
        // oversætter nu deres udfald til v3's race_incidents-form.
        incidents: incidentRowsFromV4Output(v4Output),
        // #2770/#2413: v4's egen M9-mekanik ER passage-laget naar motoren
        // koerer etapen. `null` => kaldstedet bruger det gamle lag (endagsloeb
        // eller en raekke uden rutedata) — de to kan aldrig begge give point.
        passages: passagesFromV4Output(v4Output, { stageProfile, isStageRace }),
        // #4879: v4's EGEN tidslinje, valideret mod motorens egen vagt (se
        // safeV4Timeline). Null ⇒ kaldstedet skriver ingen tidslinje for
        // etapen, i stedet for at persistere et artefakt der bryder §2.3.
        timeline: safeV4Timeline({
          modules,
          v4Output: dayWords7725 === true ? withDayWords7725({ modules, input, v4Output }) : v4Output, // #7725 (slukket)
          riderIds: entrants.map((e) => e.rider_id),
          distanceKm: input.route.distance_km,
          stageNumber,
        }),
        v4Output,
        // #5928: the effort the engine actually raced each rider on (AI orders included),
        // so the stage's fatigue load follows the same intent as the race itself.
        // #7003: med en etapeplan er det den haardeste indsats rytteren faktisk koerte.
        efforts: new Map(input.startlist.map((e) => [String(e.rider_id), v4Output.stage_plan_load_efforts?.[e.rider_id] ?? e.effort])),
      };
      const track = buildRiderTrackSafe(modules, input, v4Output, trace);
      if (track) riderTracks.set(result, track);
      return result;
    },
  };
}

// Modul-cache: v4-kernen er ren og statsløs, så ét load pr. proces rækker.
let cachedAdapterPromise = null;

/**
 * Indlæs v4-motoren (dynamisk import) og returnér adapteren.
 * Kaldes KUN når flaget `race_engine_v4` er tændt — flag-off rører aldrig
 * TypeScript-modulerne.
 */
export function loadRaceEngineV4({ importModule = (spec) => import(spec) } = {}) {
  if (cachedAdapterPromise) return cachedAdapterPromise;
  cachedAdapterPromise = (async () => {
    const [core, tuning, entrants, route, orders, timeline] = await Promise.all([
      importModule(V4_MODULE_SPECIFIERS.core),
      importModule(V4_MODULE_SPECIFIERS.tuning),
      importModule(V4_MODULE_SPECIFIERS.entrants),
      importModule(V4_MODULE_SPECIFIERS.route),
      importModule(V4_MODULE_SPECIFIERS.orders),
      importModule(V4_MODULE_SPECIFIERS.timeline),
    ]);
    // #8737: sporet er observation; kan modulet ikke laeses, koerer motoren uden spor.
    const riderTrack = await Promise.resolve().then(() => importModule(V4_MODULE_SPECIFIERS.riderTrack)).catch(() => null);
    return createRaceEngineV4Adapter({ core, tuning, entrants, route, orders, timeline, riderTrack });
  })().catch((err) => {
    // Fejlet load må ikke forgifte cachen: næste afvikling skal kunne prøve igen
    // (og kaldstedet falder tilbage til v3, se raceRunner's resolveRaceEngine).
    cachedAdapterPromise = null;
    throw err;
  });
  return cachedAdapterPromise;
}

/** Kun til tests. */
export function __resetRaceEngineV4Cache() {
  cachedAdapterPromise = null;
}

/**
 * Hent ALLE holdordre-rækker for ét løb (v4's ordre-input). Kaldes KUN når
 * v4-flaget er tændt, så flag-off ikke betaler et ekstra DB-kald.
 *
 * Pagination-safe: PK-scopet (team, race, stage) — maks holdantal × etaper
 * rækker for ét løb. Fejl → tom liste (motoren kræver ALDRIG ordrer, T4:
 * neutral default), aldrig et væltet løb.
 */
export async function loadTeamOrderRows({ supabase, raceId }) {
  try {
    const { data, error } = await supabase
      .from("race_team_orders")
      .select("team_id, stage_number, breakaway_stance, riders")
      .eq("race_id", raceId);
    if (error) {
      console.error(`  ⚠️  race ${raceId}: race_team_orders kunne ikke laeses (${error.message}) - v4 koerer med neutrale ordrer`);
      return [];
    }
    return (data ?? []).map((row) => ({ ...row, team_id: String(row.team_id) }));
  } catch (err) {
    // best-effort: motoren KRAEVER aldrig ordrer (T4 = neutral default), saa et
    // fejlet opslag maa aldrig vaelte en etape. Fejlen logges med race-id, og
    // etapen koerer videre uden holdtaktik i stedet for slet ikke at koere.
    console.error(`  ⚠️  race ${raceId}: race_team_orders-opslag fejlede (${err?.message}) - v4 koerer med neutrale ordrer`);
    return [];
  }
}
