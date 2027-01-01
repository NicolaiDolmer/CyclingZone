// #7685 (Udvikling 2.0 trin 5, spec 2026-10-23-6110 §3.3): skriver de gemte
// potentiale-skøn. Samler holdets viden om en rytter, spørger planEstimateWrite
// (potentialEstimate.js) og upserter i rider_potential_estimates.
//
// Tre kaldere, alle bag flaget potential_estimate_writes:
//   recordScoutLooks                 et kig er fuldført (de tre scout_actions-steder)
//   sundayPotentialEstimateSweep.js  søndagskørslen
//   potentialEstimateTeamChangeSweep.js  holdskifte
//
// Det sande tal, skønnet skrives over:
//   XP-modellen slukket  talent_ceiling. Ryttere uden det springes over: det sande
//                        loft findes først efter omregningen (byggetrin 12).
//   XP-modellen tændt    rytterens forventede topniveau (developmentXpExpectedTop.ts,
//                        spec 2026-11-06 §6), når development_xp_model er on for
//                        datoen og XP-params er gyldige. Uden loft findes loftet ikke.
//
// Intet her må forlade serveren: tabellen er server-only, og logs tæller kun
// rækker. Tal og ord når først spilleren via publicEstimateView.

import { planEstimateWrite } from "./potentialEstimate.js";
import { isPotentialEstimateWritesEnabled } from "./potentialEstimateWritesFlag.js";
import { privateConfigHash, readPrivateConfig } from "./privateConfig.ts";
import { learningSpeed } from "./academyProspectKnowledge.ts";
import { loadTrainingStaffContext } from "./trainingStaffContext.js";
import { fetchAllRows, fetchAllRowsChunkedIn } from "./supabasePagination.js";
import { captureException } from "./sentry.js";
import {
  DEVELOPMENT_XP_FLAG_KEY, DEVELOPMENT_XP_PARAMS_KEY,
  isDevelopmentXpEnabled, readDevelopmentXpFromDate, readDevelopmentXpParams,
} from "./developmentXpFlag.ts";
import { expectedTopRating, lowestTopRating } from "./developmentXpExpectedTop.ts";
import { copenhagenDateString } from "./copenhagenTime.js";
import { ageForSeason } from "./riderSeasonAge.js";
import { FULL_SEASON, loadSeasonCourse } from "./seasonCourse8810.ts";
import { REGISTRY_ABILITY_KEYS } from "./abilityRegistry.js";
import {
  BOUGHT_MIN_LOOKS, loadBoughtOrigins, readBoughtKnowledgeSwitch, stampAcquiredBasis,
} from "./boughtRiderKnowledge8024.js";

export const POTENTIAL_ESTIMATES_TABLE = "rider_potential_estimates";
export const POTENTIAL_ESTIMATE_PARAMS_KEY = "potential_estimate_params";
export const ESTIMATE_RIDER_COLUMNS = "id, team_id, talent_ceiling, is_retired";

const UPSERT_CHUNK_SIZE = 500;

// Samme nøgle som scoutLevel i potentialEstimate.js. Nøglen er det eneste sted,
// hvor scoutens niveau ved et kig er gemt: scout_actions kender det ikke.
const SCOUT_KEY_RE = /^s(\d+)t(\d+)$/;

function parseScoutKey(key) {
  const match = SCOUT_KEY_RE.exec(String(key ?? ""));
  return match ? { looks: Number(match[1]), tier: Number(match[2]) } : null;
}

/**
 * XP-params, når XP-modellen gælder for datoen: kontakten er on, datoen er på eller
 * efter startdatoen, og params er gyldige. Off eller før startdatoen giver null.
 * Læsefejl og ugyldige opsætninger må ikke ligne en slukket model for en skriver.
 */
async function readEstimateDevelopmentXp(supabase, now) {
  if (!(await isDevelopmentXpEnabled(supabase, { strict: true }))) return null;
  const fromDate = await readDevelopmentXpFromDate(supabase, { strict: true });
  if (!fromDate) throw new Error("Missing XP start date");
  if (copenhagenDateString(now) < fromDate) return null;
  const params = await readDevelopmentXpParams({
    supabase, strict: true, log: { warn() {} }, now: () => +now,
  });
  if (!params) throw new Error("Missing XP parameters");
  return params;
}

export async function loadEstimateDevelopmentXp(supabase, { now = new Date(), log = console } = {}) {
  try {
    return await readEstimateDevelopmentXp(supabase, now);
  } catch {
    // best-effort: en visning falder tilbage til prognosen uden XP. Skriveren bruger
    // loadEstimateWriteConfig, som alarmerer og lader det gemte skøn stå.
    log?.warn?.(`[potential-estimate] Cannot resolve ${DEVELOPMENT_XP_FLAG_KEY} or ${DEVELOPMENT_XP_PARAMS_KEY}`);
    return null;
  }
}

/**
 * Flag + kalibrering. { enabled: false, reason } eller { enabled: true, params,
 * paramsVersion }. Versionen er en hash af kalibreringen, så en ny kalibrering kan
 * spores uden at tallene står i tabellen. Selve værdien sættes af ejeren (hard
 * rule 17); indtil da skrives intet, heller ikke med flaget tændt.
 *
 * Gælder XP-modellen for datoen, får konfigurationen også `developmentXp` (params),
 * og det sande tal bliver det forventede topniveau. Ellers er svaret som før.
 */
export async function loadEstimateWriteConfig(supabase, { now = new Date(), log = console } = {}) {
  if (!(await isPotentialEstimateWritesEnabled(supabase))) return { enabled: false, reason: "flag_off" };
  const params = await readPrivateConfig(supabase, POTENTIAL_ESTIMATE_PARAMS_KEY);
  if (!params) return { enabled: false, reason: "params_missing" };
  let developmentXp;
  try {
    developmentXp = await readEstimateDevelopmentXp(supabase, now);
  } catch {
    const message = `[potential-estimate] Cannot resolve ${DEVELOPMENT_XP_FLAG_KEY} or ${DEVELOPMENT_XP_PARAMS_KEY}; skipping estimate writes`;
    log.warn?.(message);
    captureException(new Error(message), { tags: { flow: "potential-estimate", stage: "xp-config" } });
    return { enabled: false, reason: "xp_config_unavailable" };
  }
  const config = { enabled: true, params, paramsVersion: privateConfigHash(params) };
  // #8024: kun med kontakten tændt får konfigurationen `boughtKnowledge`. Slukket er
  // objektet præcis som før, og ingen ejerskabshændelser læses.
  const bought = await readBoughtKnowledgeSwitch(supabase);
  if (bought.on) config.boughtKnowledge = { from: bought.from };
  return developmentXp ? { ...config, developmentXp } : config;
}

// ── Krogpunkter: viden om købte og tidligere ryttere (#6110, #8024) ───────────────
//
// KØBT rytter (#8024, ejer 7/12): et køb giver mindst ét kigs viden fra dag 1, "som om
// man kort har scoutet rytteren". Har holdet scoutet ham mere før købet, beholdes den
// højere viden. Købte ryttere læres IKKE hurtigere end andre egne ryttere: forslaget
// fra 12/11 om en fart-faktor er udgået, og krogen rører aldrig de afregnede datoer.
// Kun aktiv bag kontakten bought_keeps_knowledge_8024 og kun for køb fra tændingen
// (boughtRiderKnowledge8024.js læser ejerskabshændelserne). Uden kontakten sendes
// intet originByRider, og krogen kaldes ikke.
//
// TIDLIGERE rytter (ejervalg 12/11): viden bevares resten af sæsonen og falder
// derefter ét trin pr. sæson. Faldet regnes ved visning (formerRiderKnowledge.js);
// formerRiderKnowledgeSteps herunder er den oprindelige krog og er neutral uden
// `origin.former` i potential_estimate_params.

/** Købt egen rytter: mindst ét kigs viden. Andre: uændret (samme objekt). */
export function knowledgeForOrigin(knowledge, origin = null) {
  if (!knowledge?.own || origin?.origin !== "bought") return knowledge;
  const looks = Number(knowledge.looks) || 0;
  return looks >= BOUGHT_MIN_LOOKS ? knowledge : { ...knowledge, looks: BOUGHT_MIN_LOOKS };
}

/**
 * Hvor mange vidensniveauer holdet har mistet om en tidligere rytter: 0 resten af
 * afgangssæsonen, derefter ét pr. hel sæson. 0 uden krogen.
 */
export function formerRiderKnowledgeSteps({ seasonsSinceLeft = 0 } = {}, hooks = null) {
  if (!hooks?.former) return 0;
  return Math.max(0, Math.floor(Number(seasonsSinceLeft) || 0));
}

/**
 * Hvad holdet ved fra scouting, når skønnet skrives. Ren funktion.
 *
 * scout_actions gemmer ikke scoutens niveau, så et kig bruger holdets nuværende
 * scout. Det må kun ske ved et kig: at ansætte en bedre scout er ikke ny viden om
 * en rytter, han aldrig har set (§3.3), og søndagskørslen må ikke flytte tallet af
 * den grund (H2). Uden et nyt kig gælder derfor det, der står i den gemte nøgle.
 *
 *   freshLook  dette er selve kigget, så det bedste niveau kan stige
 *   !stored    første skrivning for parret (fx et kig fra før flaget)
 *   flere kig end nøglen kender  en skrivning er gået tabt, og den indhentes her
 *   anden nøgle  holdets egen viden har allerede overhalet kiggene
 */
export function scoutKnowledgeForWrite({ stored = null, looks = 0, scoutTier = null, freshLook = false, maxLooks }) {
  const seen = parseScoutKey(stored?.knowledge_key);
  const capped = Math.min(Math.max(0, Number(looks) || 0), maxLooks);
  if (freshLook || (seen && capped > seen.looks)) {
    return { looks: capped, bestScoutTier: Math.max(seen?.tier ?? 0, Number(scoutTier) || 0) || null };
  }
  if (seen) return { looks: seen.looks, bestScoutTier: seen.tier };
  if (!stored) return { looks: capped, bestScoutTier: scoutTier };
  return { looks: 0, bestScoutTier: null };
}

/**
 * Planlægger skrivningen for ét hold. Ren funktion; `now` er et ISO-tidsstempel.
 * Returnerer { rows, counts }. rows er præcis det, der skal upsertes.
 *
 * Søndagskørslen skriver også par, der har et kig men ingen række. Det er ikke
 * søndagens opdatering men en indhentning, så grunden gemmes som "backfill".
 *
 * `truthByRider` (kun når XP-modellen gælder) er det sande tal pr. rytter: det
 * forventede topniveau. Uden den er det sande tal talent_ceiling som før. En rytter
 * uden sandt tal springes over og tælles i noCeiling. `originByRider` (#8024) er de
 * af holdets ryttere, der er købt efter tændingen (knowledgeForOrigin); uden den er
 * planen præcis som før.
 * `lowestByRider` er den lavest mulige top pr. rytter; skønnet skrives aldrig under den (#9230).
 */
export function planTeamEstimates({
  teamId, riders, storedByRider, looksByRider, datesByRider, staffSpeed = 0, scoutTier = null,
  trigger, params, paramsVersion, now, truthByRider = null, lowestByRider = null, originByRider = null,
}) {
  const rows = [];
  const counts = { written: 0, changed: 0, kept: 0, noKnowledge: 0, noCeiling: 0 };
  for (const rider of riders) {
    const truePot = truthByRider ? (truthByRider.get(rider.id) ?? null) : rider.talent_ceiling;
    if (truePot == null) { counts.noCeiling += 1; continue; }
    const stored = storedByRider.get(rider.id) ?? null;
    const own = rider.team_id === teamId;
    const scout = scoutKnowledgeForWrite({
      stored,
      looks: looksByRider.get(rider.id) ?? 0,
      scoutTier,
      freshLook: trigger === "new_knowledge",
      maxLooks: params.scout.maxLooks,
    });
    const knowledge = { own, trainingDates: datesByRider.get(rider.id) ?? 0, staffSpeed, ...scout };
    const plan = planEstimateWrite({
      stored,
      truePot,
      lowestTop: lowestByRider?.get(rider.id) ?? null,
      riderId: rider.id,
      teamId,
      knowledge: originByRider ? knowledgeForOrigin(knowledge, originByRider.get(rider.id)) : knowledge,
      trigger: trigger === "sunday" && !stored && !own ? "backfill" : trigger,
      paramsVersion,
      now,
    }, params);
    if (plan.action === "none") counts.noKnowledge += 1;
    else if (plan.action === "keep") counts.kept += 1;
    else {
      rows.push(plan.row);
      counts.written += 1;
      if (plan.changed) counts.changed += 1;
    }
  }
  return { rows, counts };
}

// Holdets bedste aktive scout. Eget lille opslag frem for loadScout: den bor i
// scoutAssignmentService.js, som selv importerer scoutTargetMaturation.js, så et
// import herfra ville lukke en cirkel gennem kig-stien.
async function loadScoutTier(supabase, teamId) {
  const { data, error } = await supabase
    .from("team_staff").select("tier").eq("team_id", teamId).eq("role", "scouting").eq("status", "active");
  if (error) throw new Error(`team_staff: ${error.message}`);
  return (data ?? []).reduce((best, row) => Math.max(best, Number(row.tier) || 0), 0) || null;
}

// Rapport-rækker fra den gamle kalenderdags-sti, hvor rytteren faktisk havde et pas.
// "rest" er skadet eller hvilende (samme dage får ingen rider_training_scores-række),
// og en rapport under afvikling (report.pending) har ingen ryttere endnu. Ren funktion.
export function legacyTrainingRiderDates(runs, riderIds) {
  const wanted = new Set(riderIds);
  return (runs ?? []).flatMap((run) => (run.report?.riders ?? [])
    .filter((rider) => wanted.has(rider.rider_id) && !["rest", "unknown_pending"].includes(rider.status))
    .map((rider) => ({ rider_id: rider.rider_id, tick_date: run.tick_date })));
}

// Afregnede datoer pr. egen rytter på DETTE hold (S18). Træning på en tidligere
// periode på holdet tæller med: filteret er historikkens hold, ikke rytterens.
//
// Tre kilder, fordi træningen har skiftet sti, og ingen af dem dækker alt:
//   training_rider_ticks   dato-afregningen
//   rider_training_scores  løbsdags-stien før kvitteringerne (og kalenderdage siden scoren)
//   training_day_runs      kalenderdage fra før scoren. Kun game_day NULL: de
//                          løbsdags-nøglede rapporter er dækket af de to andre, og
//                          kalenderdags-rækkerne er en lukket, lille mængde pr. hold.
// Samme dato i flere kilder tæller én gang.
async function loadTrainingDates(supabase, teamId, riderIds) {
  const [ticks, scores, runs] = await Promise.all([
    fetchAllRowsChunkedIn(riderIds, (chunk) => supabase
      .from("training_rider_ticks")
      .select("rider_id, tick_date, season_id, game_day")
      .eq("team_id", teamId)
      .in("rider_id", chunk)
      .order("rider_id").order("season_id").order("game_day")),
    fetchAllRowsChunkedIn(riderIds, (chunk) => supabase
      .from("rider_training_scores")
      .select("id, rider_id, tick_date")
      .eq("team_id", teamId)
      .in("rider_id", chunk)
      .order("id")),
    fetchAllRows(() => supabase
      .from("training_day_runs")
      .select("tick_date, report")
      .eq("team_id", teamId)
      .is("game_day", null)
      .order("tick_date")),
  ]);
  const dates = new Map();
  for (const row of [...ticks, ...scores, ...legacyTrainingRiderDates(runs, riderIds)]) {
    if (!dates.has(row.rider_id)) dates.set(row.rider_id, new Set());
    dates.get(row.rider_id).add(row.tick_date);
  }
  return new Map([...dates].map(([riderId, set]) => [riderId, set.size]));
}

async function loadStoredEstimates(supabase, teamId, riderIds) {
  const rows = await fetchAllRowsChunkedIn(riderIds, (chunk) => supabase
    .from(POTENTIAL_ESTIMATES_TABLE)
    .select("rider_id, value, certainty, uncertainty, knowledge_key, ceiling_at_write, previous_value, previous_certainty, changed_at")
    .eq("team_id", teamId)
    .in("rider_id", chunk)
    .order("rider_id"));
  return new Map(rows.map((row) => [row.rider_id, row]));
}

async function loadLooks(supabase, teamId, riderIds) {
  const rows = await fetchAllRowsChunkedIn(riderIds, (chunk) => supabase
    .from("scout_actions").select("id, rider_id").eq("team_id", teamId).in("rider_id", chunk).order("id"));
  const looks = new Map();
  for (const row of rows) looks.set(row.rider_id, (looks.get(row.rider_id) ?? 0) + 1);
  return looks;
}

// Træner og facilitet fremskynder holdets viden om egne ryttere (som i akademiets
// kendskabstrin). learningSpeed er en faktor med 1 som neutral; lib'en vil have
// fremskyndelsen alene.
async function loadStaffSpeed(supabase, teamId) {
  return Math.max(0, learningSpeed(await loadTrainingStaffContext(supabase, teamId)) - 1);
}

// Kun de viste evner: ability_caps og hidden_potential på samme række skal ikke læses her.
const XP_ABILITY_COLUMNS = `rider_id, ${REGISTRY_ABILITY_KEYS.join(", ")}`;

/**
 * Rytterens to tal under XP: { top, lowest }. `top` er det sande tal, forventet topniveau
 * (spec 2026-11-06 §6); `lowest` er den lavest mulige top, som skønnet aldrig må ligge under.
 * Kun når XP-modellen gælder for datoen. En rytter uden evner, alder eller aktiv
 * sæson får null i begge og springes over: hellere intet skøn end et gættet.
 * Det sande tal bliver på serveren: det skrives kun som ceiling_at_write i den server-only
 * tabel og vises aldrig, kun skønnet over det.
 *
 * `cache` (valgfri Map) gælder én kørsel over mange hold: det forventede topniveau
 * afhænger kun af rytteren, ikke af holdet, så en rytter, som flere hold har
 * scoutet, regnes og læses kun én gang (søndagskørslen og tændingens backfill).
 */
export async function loadExpectedTops(supabase, riderIds, developmentXp, { cache = null, now = new Date() } = {}) {
  const none = { top: null, lowest: null };
  const wanted = [...new Set((riderIds ?? []).filter(Boolean))];
  if (cache) {
    const missing = wanted.filter((id) => !cache.has(id));
    if (missing.length) for (const [id, top] of await loadExpectedTops(supabase, missing, developmentXp, { now })) cache.set(id, top);
    return new Map(wanted.map((id) => [id, cache.get(id) ?? none]));
  }
  const ids = wanted;
  const truth = new Map(ids.map((id) => [id, none]));
  if (!ids.length) return truth;
  const [riderRows, abilityRows, season] = await Promise.all([
    fetchAllRowsChunkedIn(ids, (chunk) => supabase
      .from("riders").select("id, potentiale, birthdate, primary_type, secondary_type").in("id", chunk).order("id")),
    fetchAllRowsChunkedIn(ids, (chunk) => supabase
      .from("rider_derived_abilities").select(XP_ABILITY_COLUMNS).in("rider_id", chunk).order("rider_id")),
    supabase.from("seasons").select("number, start_date").eq("status", "active").maybeSingle(),
  ]);
  if (season.error) throw new Error(`seasons: ${season.error.message}`);
  const seasonNumber = Number(season.data?.number);
  if (!Number.isFinite(seasonNumber)) return truth;
  const course = await loadSeasonCourse(supabase, season.data, now);
  const abilities = new Map(abilityRows.map((row) => [row.rider_id, row]));
  for (const rider of riderRows) {
    const input = {
      id: rider.id,
      abilities: abilities.get(rider.id) ?? null,
      age: ageForSeason(rider.birthdate, seasonNumber),
      primaryType: rider.primary_type,
      secondaryType: rider.secondary_type,
      ...course,
    };
    const top = expectedTopRating({ ...input, potentiale: rider.potentiale }, developmentXp);
    // planEstimateWrite kræver 1-99; en rating på 0 er ikke et tal at skønne over.
    truth.set(rider.id, top != null && top >= 1 ? { top, lowest: lowestTopRating(input, developmentXp) } : none);
  }
  return truth;
}

// Betinget skrivning: et kig og søndagskørslen kan planlægge samme par samtidig, og
// en blind upsert ville lade den sidste overskrive en stærkere viden og historikken,
// uden om monotoni-værnet. Nye rækker må derfor kun oprettes, og gemte rækker kun
// ændres, hvis de stadig står som da de blev læst. Returnerer de ryttere, hvor en
// anden skrivning kom først.
async function persistRows(supabase, rows, storedByRider) {
  const lost = new Set();
  const created = rows.filter((row) => !storedByRider.has(row.rider_id));
  for (let i = 0; i < created.length; i += UPSERT_CHUNK_SIZE) {
    const chunk = created.slice(i, i + UPSERT_CHUNK_SIZE);
    const { data, error } = await supabase
      .from(POTENTIAL_ESTIMATES_TABLE)
      .upsert(chunk, { onConflict: "rider_id,team_id", ignoreDuplicates: true })
      .select("rider_id");
    if (error) throw new Error(`${POTENTIAL_ESTIMATES_TABLE} upsert: ${error.message}`);
    const inserted = new Set((data ?? []).map((row) => row.rider_id));
    for (const row of chunk) if (!inserted.has(row.rider_id)) lost.add(row.rider_id);
  }
  for (const row of rows) {
    const stored = storedByRider.get(row.rider_id);
    if (!stored) continue;
    const { data, error } = await supabase
      .from(POTENTIAL_ESTIMATES_TABLE)
      .update(row)
      .eq("rider_id", row.rider_id)
      .eq("team_id", row.team_id)
      .eq("knowledge_key", stored.knowledge_key)
      .eq("ceiling_at_write", stored.ceiling_at_write)
      .select("rider_id");
    if (error) throw new Error(`${POTENTIAL_ESTIMATES_TABLE} update: ${error.message}`);
    if (!data?.length) lost.add(row.rider_id);
  }
  return lost;
}

const emptyCounts = () => ({ written: 0, changed: 0, kept: 0, noKnowledge: 0, noCeiling: 0 });

/**
 * Læser holdets viden og planlægger skrivningen for ét hold, uden at skrive noget.
 * Returnerer { rows, counts, context }: `context` er de læste data, så en kalder
 * (tændingens backfill) kan planlægge igen på samme data, fx for gate H2.
 * `config.truthCache` (valgfri Map) deles på tværs af hold i samme kørsel.
 */
// `scoutTier` (#3854 A2, valgfri): niveauet hos spejderen, der lavede netop dette
// kig. undefined = holdets bedste aktive spejder (som før).
export async function planTeamEstimatesFromDb({ supabase, teamId, riders, trigger, config, now = new Date(), scoutTier: lookTier }) {
  const candidates = riders.filter((rider) => rider.is_retired !== true);
  if (!candidates.length) return { rows: [], counts: emptyCounts(), context: null };
  const riderIds = candidates.map((rider) => rider.id);
  const ownIds = candidates.filter((rider) => rider.team_id === teamId).map((rider) => rider.id);
  const [storedByRider, looksByRider, datesByRider, scoutTier, staffSpeed, tops] = await Promise.all([
    loadStoredEstimates(supabase, teamId, riderIds),
    loadLooks(supabase, teamId, riderIds),
    ownIds.length ? loadTrainingDates(supabase, teamId, ownIds) : new Map(),
    lookTier !== undefined ? lookTier : loadScoutTier(supabase, teamId),
    ownIds.length ? loadStaffSpeed(supabase, teamId) : 0,
    // XP slukket: ingen ekstra opslag, og det sande tal er talent_ceiling som før.
    config.developmentXp ? loadExpectedTops(supabase, riderIds, config.developmentXp, { cache: config.truthCache ?? null, now }) : null,
  ]);
  // #8024: kun med kontakten tændt, og kun holdets egne ryttere kan være købt.
  const originByRider = config.boughtKnowledge && ownIds.length
    ? await loadBoughtOriginsSafe(supabase, { teamId, riderIds: ownIds, from: config.boughtKnowledge.from })
    : null;
  const pick = (key) => (tops ? new Map([...tops].map(([id, entry]) => [id, entry[key]])) : null);
  const context = {
    teamId, riders: candidates, storedByRider, looksByRider, datesByRider, staffSpeed, scoutTier,
    params: config.params, paramsVersion: config.paramsVersion, now: now.toISOString(),
    truthByRider: pick("top"), lowestByRider: pick("lowest"),
    ...(originByRider?.size ? { originByRider } : {}),
  };
  const { rows, counts } = planTeamEstimates({ ...context, trigger });
  return { rows, counts, context };
}

// Kan købene ikke læses, skrives skønnene som uden kontakten (en egen rytter har
// allerede altid et skøn, #8855). Fejlen går til Sentry; søndagskørslen prøver igen.
async function loadBoughtOriginsSafe(supabase, { teamId, riderIds, from }) {
  try {
    return await loadBoughtOrigins(supabase, { teamId, riderIds, from });
  } catch (err) {
    console.error(`  bought-rider origins could not be read for team ${teamId}:`, err.message);
    captureException(err, { tags: { flow: "potential-estimate", stage: "bought-origins-8024" }, teamId });
    return null;
  }
}

/**
 * Skriver skønnene for ét hold. `riders`: rækker med ESTIMATE_RIDER_COLUMNS.
 * Kaster ved databasefejl; kalderne isolerer selv pr. hold.
 *
 * Kom en anden skrivning først, læses de ryttere igen og planlægges forfra én gang,
 * så et nyt kig ikke går tabt. Taber den også, indhenter søndagskørslen det.
 * `changed` tæller første forsøg; tallet bruges kun i logs.
 */
export async function writeTeamEstimates({ supabase, teamId, riders, trigger, config, now = new Date(), retryLost = true, scoutTier }) {
  const { rows, counts, context } = await planTeamEstimatesFromDb({ supabase, teamId, riders, trigger, config, now, scoutTier });
  if (!context) return counts;
  const candidates = context.riders;
  const lost = await persistRows(supabase, rows, context.storedByRider);
  // #8024: målekolonnen for købte ryttere, efter at skønnene er gemt. Kaster aldrig.
  if (context.originByRider) {
    await stampAcquiredBasis(supabase, { teamId, origins: context.originByRider, table: POTENTIAL_ESTIMATES_TABLE });
  }
  if (!lost.size) return counts;
  counts.written -= lost.size;
  if (!retryLost) return counts;
  const retried = await writeTeamEstimates({
    supabase, teamId, riders: candidates.filter((rider) => lost.has(rider.id)), trigger, config, now, retryLost: false, scoutTier,
  });
  return { ...counts, written: counts.written + retried.written, kept: counts.kept + retried.kept };
}

// Så mange ryttere pr. portion, når bunden regnes; event-loopet får fri imellem.
const RAISE_CHUNK_SIZE = 50;

/**
 * Den daglige kontrol af bunden (#9230): evnerne flytter sig hver dag, men skønnene skrives kun
 * ved nyt kig, holdskifte og om søndagen. Hvert gemt skøn under rytterens lavest mulige top
 * løftes til den. Kun tallet ændres, aldrig ordet, viden eller det loft, skønnet blev skrevet
 * med. Idempotent. Læser ikke det skjulte potentiale. `course` er sæsonens forløb (seasonCourse8810.ts).
 * Returnerer { checked, raised }. Kaster ved databasefejl.
 */
export async function raiseEstimatesToLowest({ supabase, developmentXp, seasonNumber, course = FULL_SEASON, now = new Date() }) {
  if (!developmentXp || !Number.isFinite(seasonNumber) || !(await isPotentialEstimateWritesEnabled(supabase))) return { checked: 0, raised: 0 };
  const stored = await fetchAllRows(() => supabase.from(POTENTIAL_ESTIMATES_TABLE)
    .select("rider_id, team_id, value, certainty").order("rider_id").order("team_id"));
  const byRider = new Map();
  for (const row of stored) {
    if (!byRider.has(row.rider_id)) byRider.set(row.rider_id, []);
    byRider.get(row.rider_id).push(row);
  }
  const ids = [...byRider.keys()];
  let raised = 0;
  for (let i = 0; i < ids.length; i += RAISE_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + RAISE_CHUNK_SIZE);
    const [riders, abilityRows] = await Promise.all([
      fetchAllRows(() => supabase.from("riders").select("id, birthdate, primary_type, secondary_type, is_retired").in("id", chunk).order("id")),
      fetchAllRows(() => supabase.from("rider_derived_abilities").select(XP_ABILITY_COLUMNS).in("rider_id", chunk).order("rider_id")),
    ]);
    const abilities = new Map(abilityRows.map((row) => [row.rider_id, row]));
    for (const rider of riders) {
      if (rider.is_retired === true) continue;
      const lowest = lowestTopRating({
        id: rider.id, abilities: abilities.get(rider.id) ?? null, age: ageForSeason(rider.birthdate, seasonNumber),
        primaryType: rider.primary_type, secondaryType: rider.secondary_type, ...course,
      }, developmentXp);
      if (lowest == null) continue;
      const floor = Math.min(99, lowest);
      for (const row of byRider.get(rider.id)) {
        if (Number(row.value) >= floor) continue;
        // Betinget på det læste tal OG ord: et nyt kig, der nåede at skrive imens, står, også når
        // det kun skiftede ordet (#9511); ellers fik historikken et forældet ord. Løftet tages næste dag.
        const { data, error } = await supabase.from(POTENTIAL_ESTIMATES_TABLE)
          .update({ value: floor, previous_value: row.value, previous_certainty: row.certainty, changed_at: now.toISOString() })
          .eq("rider_id", row.rider_id).eq("team_id", row.team_id).eq("value", row.value)
          .eq("certainty", row.certainty).select("rider_id");
        if (error) throw new Error(`${POTENTIAL_ESTIMATES_TABLE} raise: ${error.message}`);
        raised += data?.length ?? 0;
      }
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { checked: stored.length, raised };
}

/** Hold der kan se et skøn: alle undtagen AI-hold og banken. */
export async function loadEstimateTeamIds(supabase) {
  const rows = await fetchAllRows(() => supabase.from("teams").select("id, is_ai, is_bank").order("id"));
  return rows.filter((team) => !team.is_ai && !team.is_bank).map((team) => team.id);
}

/**
 * Et kig er fuldført (§3.3 punkt 1). Kaldes efter scout_actions-indsættelsen, så
 * kigget er talt med. Kaster ALDRIG: kigget er allerede betalt og gemt, og et
 * skøn der ikke blev skrevet, indhentes af søndagskørslen.
 */
// `scoutTier` (#3854 A2): spejderen, der lavede kigget; undefined = holdets bedste.
export async function recordScoutLooks({ supabase, teamId, riderIds, now = new Date(), scoutTier }) {
  try {
    const config = await loadEstimateWriteConfig(supabase, { now });
    if (!config.enabled) return { skipped: config.reason };
    const ids = [...new Set((riderIds ?? []).filter(Boolean))];
    // schema-columns-ok: talent_ceiling kommer fra 2026-11-04-6110-potential-estimates.sql, snapshottet er ældre
    const riders = await fetchAllRowsChunkedIn(ids, (chunk) => supabase
      .from("riders").select(ESTIMATE_RIDER_COLUMNS).in("id", chunk).order("id"));
    return await writeTeamEstimates({ supabase, teamId, riders, trigger: "new_knowledge", config, now, scoutTier });
  } catch (err) {
    console.error(`  potential estimate after look failed for team ${teamId}:`, err.message);
    captureException(err, { tags: { flow: "potential-estimate", stage: "new-look" }, teamId });
    return { failed: true };
  }
}
