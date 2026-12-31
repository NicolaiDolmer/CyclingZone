// AI-fill-generator (#1688, forever-relaunch AI-fill + race-scale) — additivt oven
// på den frosne 4-tier/15-pulje-pyramide (#1608). Et levedygtigt race-felt kan ikke
// afvikles i en tom pulje; denne modul fylder puljerne med AI-hold efter en frosset
// politik, så ægte managere altid har modstandere — UDEN nogensinde at fortrænge en
// ægte manager.
//
// POLITIK (frosset, ejer-direktiv #1688):
//   • tier 1 OG tier 2-puljer → fyld ALTID med AI op til POOL_TARGET_SIZE (24).
//     (Toppen skal være levende selv før spillere er rykket op dertil.)
//   • tier 3-puljer → fyld med AI KUN i puljer med >=1 ægte manager.
//     (Midten er bred; AI spildes ikke i tomme puljer der aldrig afvikler løb.)
//   • tier 4-puljer (#5642, ejer 24/9, pyramide 1/2/4/4) → fyld ALTID, som tier 1/2.
//     D4 har 4 aktive puljer fra S4 og skal have løb fra dag ét.
//   • pensionerede puljer (league_divisions.retired_at, #5642: D4 E-H) → 0 AI.
//
// IDEMPOTENT: hver pulje top-up'es kun til target ud fra det LIVE antal — re-run
// duplikerer aldrig. REMOVE-AI-WHEN-MANAGER-ARRIVES (reconcile): når en ægte manager
// joiner en pulje, trimmes overskuds-AI så pulje-størrelse <= target; ægte managere
// tælles FØRST og fjernes ALDRIG. En tier-3-pulje der mister sin sidste manager
// tømmes for AI (target falder til 0 → al AI trimmes); det samme gælder en
// pensioneret pulje.
//
// DETERMINISTISK: holdnavne + per-hold rytter-seed udledes af basis-seed XOR
// hash(pulje+indeks), så en re-run/replay giver identiske hold.
//
// Wiring: injiceret dep i relaunchOrchestrator (efter allocateLeaguePools, før
// sæson-transition) + runnable script (backend/scripts/generateAiTeams.js). Modulet
// rører ALDRIG prod af sig selv — kalderen leverer supabase-klienten.

import { randomUUID } from "node:crypto";
import { POOL_TARGET_SIZE, MIN_DIVISION, MAX_DIVISION, INITIAL_BALANCE } from "./economyConstants.js";
import { LAUNCH_POPULATION } from "./fictionalLaunchPopulation.js";
import {
  deriveTeamSeed,
  buildWeakStarterPool,
  AI_SQUAD,
  aiStatWindowsForTier,
  aiTierFractionsForTier,
  aiValueCapForTier,
  generateAiRiderBatchWithCap,
} from "./starterSquadAllocator.js";
import { generateFictionalRiders } from "./fictionalRiderGenerator.js";
import { seasonReferenceYear } from "./riderSeasonAge.js";
import { oldestAgeSafeFromRetirement } from "./riderProgression.js";
import { resolveContractSeasonNumber } from "./contractSeed.js";
import { deriveForRiderIds, deriveNewRiderRows } from "./backfillCores.js";
import { loadValuationModel, loadProductionValueModelStrict } from "./riderValuationModelSelect.js";
import { readPrimaryTypeMode } from "./primaryTypeModeFlag.js";
import { fetchExistingFoldedNamesForAi, makeAiTeamName } from "./aiTeamNames.js";
import { fetchAllRows, fetchAllRowsChunkedIn, SUPABASE_IN_CHUNK_SIZE } from "./supabasePagination.js";
import { teamInflightRaceIds } from "./aiTeamRaceObligations.js";
export { teamInflightRaceIds, getStalledInflightRaceIds } from "./aiTeamRaceObligations.js";
import { notifyAndClearWatchlistForRiders } from "./notificationService.js";
import { isAiTeamRetireEnabled } from "./aiTeamRetireFlag.js";
import { retireExcessAiTeamsForPool } from "./aiPoolRetirement.js";
import { retireAiTeam, teamHasLiveTransferOffers } from "./aiTeamRetirement.js";
// #5517: AI-hold allokeres KUN i seniorpuljer. En ungdomspulje (league_divisions.squad
// <> 'senior') er ikke et sted et hold kan bo — holdets ungdomspulje er en separat FK
// (teams.u23_league_division_id), ikke teams.league_division_id.
import { withSeniorSquadScope } from "./squads.js";

const INSERT_BATCH = 500;

// "Ægte manager" = samme diskriminator som ranglisten/kapacitets-logikken
// (feedback_match_ui_filter_for_capacity_logic): ikke-AI, ikke-bank, ikke-frossen,
// ikke-test. service_role/bulk bypasser RLS, så vi gentager filteret eksplicit.
// Eksporteret (#2407): aiTeamTrimHealSweep genbruger diskriminatoren til pr.-pulje
// trim-budgettet — én kilde til "hvem tæller som ægte manager".
export function isRealManager(team) {
  return team.is_ai === false
    && !team.is_bank
    && !team.is_frozen
    && !team.is_test_account;
}

function isAiTeam(team) {
  return team.is_ai === true && !team.is_bank;
}

// Politik: hvor mange AI skal en pulje have, givet antal ægte managere i den?
//   pensioneret pulje (league_divisions.retired_at sat, #5642): altid 0.
//   tier 1/2: altid op til target.
//   tier 4 (bunden, #5642 / ejer 24/9 "D4 med AI fra dag ét"): altid op til target,
//     også uden ægte managere — nye managers og comebacks lander her og skal have
//     modstandere og løb fra første dag.
//   tier 3: kun hvis >=1 manager — og da op til target (managere medregnes i feltet).
// Eksporteret (#2407): aiTeamTrimHealSweep genbruger politikken som hard-gate
// (sweep'en må aldrig slette en pulje under target).
// SQL-spejl: plan_ai_pool_retirements (database/2026-09-25-4592-d4-retire-pools.sql).
export function targetAiCountForPool(tier, realManagerCount, occupiedNonAi = realManagerCount, { retired = false } = {}) {
  if (retired) return 0;
  const alwaysFill = tier === MIN_DIVISION || tier === MIN_DIVISION + 1 || tier === MAX_DIVISION; // tier 1, 2 og 4
  if (alwaysFill) return Math.max(0, POOL_TARGET_SIZE - occupiedNonAi);
  // tier 3: kun puljer med mindst én ægte manager.
  if (realManagerCount <= 0) return 0;
  return Math.max(0, POOL_TARGET_SIZE - occupiedNonAi);
}

// #5642: league_divisions.retired_at. En pensioneret pulje (D4 E-H fra S4) findes
// stadig som række, fordi historiske hold, stillinger og løb peger på den.
export const POOL_RETIRED_COLUMN = "retired_at";

/** Er puljen pensioneret? Manglende felt (projektion uden kolonnen, fixtures) = aktiv. */
export function isPoolRetired(pool) {
  return pool?.[POOL_RETIRED_COLUMN] != null;
}

/**
 * Svarer databasen at league_divisions.retired_at ikke findes (42703)? Det sker kun i
 * auto-migrate-vinduet, hvor backend'en er deployet før migrationen er applied. Samme
 * dom som isMissingSquadColumnError (#5330): en PGRST204/stale schema-cache er IKKE et
 * bevis for at kolonnen mangler, og dér fejler vi lukket.
 */
export function isMissingPoolRetiredColumnError(error) {
  if (!error) return false;
  const code = String(error.code ?? "");
  const text = `${error.message ?? ""} ${error.details ?? ""} ${error.hint ?? ""}`.toLowerCase();
  if (!text.includes(POOL_RETIRED_COLUMN)) return false;
  if (code === "PGRST204" || text.includes("schema cache")) return false;
  if (code === "42703") return true;
  return /does not exist|undefined column/.test(text);
}

/**
 * Kør en league_divisions-læsning med `retired_at` i projektionen, og falder tilbage
 * til en læsning uden kolonnen i auto-migrate-vinduet (før
 * 2026-09-25-4592-d4-retire-pools.sql er applied findes ingen pensionerede puljer,
 * så "alle aktive" er det korrekte svar). `run(extraColumns)` skal bygge en frisk
 * builder ved hvert kald og tilføje `extraColumns` til sin select-streng.
 * Fallback'et caches ikke: næste kald prøver kolonnen igen.
 */
export async function withPoolRetiredColumn(run) {
  const extra = `, ${POOL_RETIRED_COLUMN}`;
  let result;
  try {
    result = await run(extra);
  } catch (err) {
    if (!isMissingPoolRetiredColumnError(err)) throw err;
    return run("");
  }
  if (result?.error && isMissingPoolRetiredColumnError(result.error)) return run("");
  return result;
}

// Indsæt ÉT AI-hold i en pulje (deterministisk navn + seed), allokér dets 8-rytter-
// trup. allocateSquadForTeam er injicérbar (test bruger en DB-fri fake; prod bruger
// defaultAllocateSquadForTeam = den svage pulje-mekanik + derive-kæden).
async function createAiTeam(supabase, { pool, ordinal, baseSeed, usedNames, allocateSquadForTeam, openingSeasonNumber }) {
  const productionValuationModel = await loadProductionValueModelStrict(supabase);
  const name = makeAiTeamName({ baseSeed, poolId: pool.id, ordinal, usedNames });
  const { data, error } = await supabase
    .from("teams")
    .insert({
      name,
      is_ai: true,
      division: pool.tier,
      league_division_id: pool.id,
      balance: INITIAL_BALANCE,
    })
    .select("id");
  if (error) throw new Error(`AI-team insert (pulje ${pool.id}): ${error.message}`);
  const teamId = (data && data[0] && data[0].id) || null;
  if (!teamId) throw new Error(`AI-team insert returnerede intet id (pulje ${pool.id})`);
  await allocateSquadForTeam(supabase, teamId, { pool, baseSeed, ordinal, openingSeasonNumber, productionValuationModel });
  return teamId;
}

// #2434: hvilke af inflightRaceIds har holdets ryttere entries i? Returnerer de
// DISTINKTE blokerende race_ids (tom liste = ikke blokeret). teamHasInflightEntries
// delegerer hertil. aiTeamTrimHealSweep bruger listen til at afgøre om et blokerende
// løb SELV er stallet (løbs-bevidst stale-detektion) — ikke bare OM holdet er blokeret.
// #2269: har holdets ryttere entries i et IGANGVÆRENDE løb (låst felt, samme
// definition som #2074-guarden: ikke-completed + stages_completed>0)? Et låst hold
// kan ikke hard-slettes — DB-triggeren trg_block_rider_delete_inflight kaster.
// Eksporteret (#2187): genbruges af aiTeamTrimHealSweep til at re-tjekke udskudte hold.
// Delegerer til teamInflightRaceIds (#2434) — én kilde til inflight-blokerings-logikken.
export async function teamHasInflightEntries(supabase, teamId, inflightRaceIds) {
  return (await teamInflightRaceIds(supabase, teamId, inflightRaceIds)).length > 0;
}

// #2389 (Sentry CYCLINGZONE-26/2E/2F): har holdet præmie-rækker i et løb hvis
// præmier endnu ikke er udbetalt (prize_paid_at IS NULL)? Slettes holdet før
// auto-prize-sweepen når at kreditere, kaster balance-RPC'en P0002 midt i payout-
// ticket, og en samtidig standings-recalc kan FK-fejle på det forsvundne hold.
// Sådan et hold udskydes (pending_removal_at) præcis som inflight-blokerede hold —
// auto-prize sweeper hvert 5. minut, så blokeringen klarer sig selv kort efter
// løbets finalization. Eksporteret: genbruges af aiTeamTrimHealSweep.
export async function teamHasUnpaidPrizeResults(supabase, teamId) {
  // fetchAllRows: et holds præmie-rækker kan overstige PostgREST's 1000-row-loft
  // sidst på sæsonen — en trunkeret liste kunne misse netop det uudbetalte løb.
  const resultRows = await fetchAllRows(() => supabase
    .from("race_results")
    .select("race_id")
    .eq("team_id", teamId)
    .gt("prize_money", 0)
    .order("id", { ascending: true }));
  const raceIds = [...new Set((resultRows || []).map((r) => r.race_id))];
  if (!raceIds.length) return false;
  const { data: unpaid, error: rErr } = await supabase
    .from("races")
    .select("id")
    .in("id", raceIds)
    .is("prize_paid_at", null);
  if (rErr) throw new Error(`AI-trim (unpaid races for ${teamId}): ${rErr.message}`);
  return (unpaid || []).length > 0;
}

// Delt inflight-race-lookup (#2187): samme "igangværende løb"-definition brugt af
// removeAiTeams OG heal-sweep-retryen, ét sted.
export async function getInflightRaceIds(supabase) {
  const { data: inflight, error: infErr } = await supabase
    .from("races")
    .select("id")
    .neq("status", "completed")
    .gt("stages_completed", 0);
  if (infErr) throw new Error(`AI-trim (inflight races): ${infErr.message}`);
  return (inflight || []).map((r) => r.id);
}

// #2086: hvilke af `riderIds` har LIGE NU en entry i et igangværende løb (samme
// "inflight"-definition som getInflightRaceIds/#2074-DB-triggeren — ingen
// race_type-filtrering, den matcher trg_block_rider_delete_inflight 1:1)? Delt
// rytter-niveau-lookup for de to hard-delete-stier i denne fil der (modsat
// removeAiTeams, #2269) ikke allerede pre-tjekker inflight-status FØR .delete():
// deleteAiTeamById (heal-sweep-retryen) og clearAllAiTeams (relaunchens
// engangs-wipe). Uden dette filter ville et bulk-delete blive rullet HELT
// tilbage af DB-triggeren hvis BARE ÉN rytter er ramt.
async function getBlockedRiderIds(supabase, riderIds) {
  const ids = [...new Set((riderIds || []).filter(Boolean))];
  if (!ids.length) return new Set();
  const inflightRaceIds = await getInflightRaceIds(supabase);
  if (!inflightRaceIds.length) return new Set();
  // #3331: race_entries er deny-listet for ubegrænset .select() (PostgREST'ens
  // stille 1000-rækkers-loft) — pagineret via fetchAllRows, samme mønster som
  // flushDeferredTransfersForRace/getRidersInActiveStageRace.
  // #10080: begge id-lister deles op, så adressen højst har 200 id'er. Primærnøglen
  // (race_id, rider_id) er sorteringen, så ingen række falder ud mellem to sider.
  const blocked = new Set();
  for (let i = 0; i < inflightRaceIds.length; i += SUPABASE_IN_CHUNK_SIZE) {
    const raceChunk = inflightRaceIds.slice(i, i + SUPABASE_IN_CHUNK_SIZE);
    const entries = await fetchAllRowsChunkedIn(ids, (riderChunk) => supabase
      .from("race_entries")
      .select("rider_id")
      .in("race_id", raceChunk)
      .in("rider_id", riderChunk)
      .order("rider_id", { ascending: true })
      .order("race_id", { ascending: true }));
    for (const entry of entries) blocked.add(entry.rider_id);
  }
  return blocked;
}

// #2434: hvilke inflight-løb er REELT STALLEDE? Et løb er stallet når dets NÆSTE
// uafviklede etape (stage_number = stages_completed + 1) skulle være kørt for mere end
// stageAlarmHours siden, men stages_completed er ikke rykket. Dette er præcis samme
// signal som stall-watchdogens etape-stall (b) — genbruger dens tærskel, så de to
// alarmer deler ÉN definition af "en etape hænger".
//
// Formål: aiTeamTrimHealSweep skal kun alarmere om et pending AI-hold når det er
// blokeret af et løb der SELV er gået i stå — ikke når det bare er blokeret af et
// lovligt kørende multi-dag etapeløb (rod-årsagen til CYCLINGZONE-31's falsk-positive
// spam: 48t-tærsklen var kortere end etapeløbenes kalender-spredning).
// #2187: markér AI-hold der IKKE kunne slettes nu (inflight-blokeret) til udskudt
// trim, så en heal-sweep kan fuldføre dem senere (uden at en ny signup i SAMME pulje
// skal ske for at give trimmet en ny chance — det var rod-årsagen til at Division 4
// B/C blev hængende på 26 hold, jf. #2187/#2377). IS NULL-guarden bevarer det
// ORIGINALE udskydelses-tidspunkt (idempotent — gentagne udskydelser af samme hold
// flytter ikke "uret" for heal-sweep'ens stale-detektion).
async function markPendingRemoval(supabase, teamIds) {
  if (!teamIds.length) return;
  const { error } = await supabase
    .from("teams")
    .update({ pending_removal_at: new Date().toISOString() })
    .in("id", teamIds)
    .is("pending_removal_at", null);
  if (error) throw new Error(`AI-trim (pending_removal_at mark): ${error.message}`);
}

// #1847: navne-snapshot FØR rytter/hold-sletning. race_results.rider_id/team_id er
// ON DELETE SET NULL (bevidst: løbshistorik skal overleve AI-churn), og visningen
// hviler derefter alene på de denormaliserede rider_name/team_name-kolonner.
// Insert-stierne (raceRunner/raceResultsEngine) populerer navnene i dag, så dette
// er normalt en no-op (prod 16/7: 0 rækker manglede snapshot) — men skulle en
// (legacy/fremtidig) række mangle det, ville sletningen gøre den permanent
// visningsdød. Backfill de manglende navne mens FK'erne stadig peger på levende
// rækker. DB-triggerne (database/2026-07-16-race-results-orphan-guard.sql) er det
// blivende forsvar for ALLE delete-stier; denne JS-spejling dækker AI-trim-stierne
// uafhængigt af om migrationen er applied. Koster 2 selects pr. sletning i
// normal-tilfældet (0 at-risk rækker).
export async function snapshotRaceResultNamesForTeams(supabase, teamIds) {
  if (!teamIds.length) return { riderNames: 0, teamNames: 0 };

  // #3030-klassen: id-lister her er ubundne (INSERT_BATCH=500 hold ≈ 12.000+
  // ryttere) — rå .in() sprænger gateway-URL-grænsen (~16 KB; ramte 26/7 ved
  // 24 hold ≈ 600 rider-ids = 22,6 KB URL). Chunket via fetchAllRowsChunkedIn.
  let riders;
  try {
    riders = await fetchAllRowsChunkedIn(teamIds, (chunk) => supabase
      .from("riders")
      .select("id, firstname, lastname")
      .in("team_id", chunk)
      .order("id", { ascending: true }));
  } catch (e) {
    throw new Error(`navne-snapshot (riders for trim): ${e.message}`, { cause: e });
  }
  const nameByRider = new Map(
    (riders || []).map((r) => [r.id, [r.firstname, r.lastname].filter(Boolean).join(" ") || null]),
  );

  let riderNames = 0;
  const riderIds = [...nameByRider.keys()];
  if (riderIds.length) {
    const atRisk = await fetchAllRowsChunkedIn(riderIds, (chunk) => supabase
      .from("race_results")
      .select("id, rider_id")
      .in("rider_id", chunk)
      .is("rider_name", null)
      .order("id", { ascending: true }));
    for (const riderId of new Set(atRisk.map((row) => row.rider_id))) {
      const name = nameByRider.get(riderId);
      if (!name) continue;
      const { error } = await supabase
        .from("race_results")
        .update({ rider_name: name })
        .eq("rider_id", riderId)
        .is("rider_name", null);
      if (error) throw new Error(`navne-snapshot (rider_name ${riderId}): ${error.message}`);
      riderNames += 1;
    }
  }

  let teams;
  try {
    teams = await fetchAllRowsChunkedIn(teamIds, (chunk) => supabase
      .from("teams")
      .select("id, name")
      .in("id", chunk)
      .order("id", { ascending: true }));
  } catch (e) {
    throw new Error(`navne-snapshot (teams for trim): ${e.message}`, { cause: e });
  }
  const nameByTeam = new Map((teams || []).map((t) => [t.id, t.name || null]));

  let teamNames = 0;
  const teamAtRisk = await fetchAllRowsChunkedIn(teamIds, (chunk) => supabase
    .from("race_results")
    .select("id, team_id")
    .in("team_id", chunk)
    .is("team_name", null)
    .order("id", { ascending: true }));
  for (const teamId of new Set(teamAtRisk.map((row) => row.team_id))) {
    const name = nameByTeam.get(teamId);
    if (!name) continue;
    const { error } = await supabase
      .from("race_results")
      .update({ team_name: name })
      .eq("team_id", teamId)
      .is("team_name", null);
    if (error) throw new Error(`navne-snapshot (team_name ${teamId}): ${error.message}`);
    teamNames += 1;
  }

  return { riderNames, teamNames };
}

// #4233 (Sentry CYCLINGZONE-4W): har holdet raekker i `transfer_offers` der blokerer
// en hard delete? To FK'er paa den tabel er NO ACTION (ikke CASCADE):
//   transfer_offers.rider_id      -> riders  (blokerer `delete from riders`)
//   transfer_offers.seller_team_id -> teams  (blokerer `delete from teams`)
// Begge maa tjekkes: den foerste sprænger rytter-sletningen, den anden hold-sletningen.
//
// Uden dette pre-filter valgte trimmen et blokeret hold, ramte FK'en og kastede — hele
// reconcilen doede, og puljen blev staaende over target. Maalt i prod 27/8: D4-A stod
// paa 25 hold, og de TO foerste AI-hold i id-orden (Drivetrain Devo, Pinnacle Devo) var
// praecis de blokerede, mens 16 trimbare hold laa lige bagved i koeen. Trimmen skulle
// fjerne ét og valgte det ene den ikke kunne.
//
// Med filteret opfoerer blokeringen sig som de to eksisterende (#2074 inflight, #2389
// uudbetalte praemier): kandidaten springes over, naeste tages i stedet, og underskuddet
// udskydes via pending_removal_at. Dette er KUN den legacy hard-delete-sti.
// Ejer-design 9/9 (#4753): den aktive sti nedlaegger atomisk og bevarer tilbud.
export async function teamHasBlockingTransferOffers(supabase, teamId) {
  const { data: asSeller, error: sellerErr } = await supabase
    .from("transfer_offers").select("id").eq("seller_team_id", teamId).limit(1);
  if (sellerErr) throw new Error(`AI-trim (transfer_offers seller for ${teamId}): ${sellerErr.message}`);
  if ((asSeller || []).length > 0) return true;

  // fetchAllRows + id-order: et AI-holds trup er lille, men en trunkeret liste ville
  // misse praecis den rytter der blokerer — samme paginerings-disciplin som #2389.
  const riderRows = await fetchAllRows(() => supabase
    .from("riders").select("id").eq("team_id", teamId).order("id", { ascending: true }));
  const riderIds = (riderRows || []).map((r) => r.id);
  if (!riderIds.length) return false;

  // Chunkes som selve delete'en (100 ad gangen): en lang `in`-liste sprænger URL'en.
  for (let i = 0; i < riderIds.length; i += 100) {
    const chunk = riderIds.slice(i, i + 100);
    const { data: offers, error: offerErr } = await supabase
      .from("transfer_offers").select("id").in("rider_id", chunk).limit(1);
    if (offerErr) throw new Error(`AI-trim (transfer_offers riders for ${teamId}): ${offerErr.message}`);
    if ((offers || []).length > 0) return true;
  }
  return false;
}

// Legacy read-only diagnostic, retained for historical incident tooling.
// Automatic retirement and its dry-run use ai_team_retirement_reason in SQL.
export async function teamRemovalBlockReason(supabase, teamId, inflightRaceIds, { retire = false } = {}) {
  if (await teamHasInflightEntries(supabase, teamId, inflightRaceIds)) return "inflight_entries";
  if (await teamHasUnpaidPrizeResults(supabase, teamId)) return "unpaid_prizes";
  if (retire) return (await teamHasLiveTransferOffers(supabase, teamId)) ? "live_transfer_offers" : null;
  return (await teamHasBlockingTransferOffers(supabase, teamId)) ? "transfer_offers_fk" : null;
}

export async function teamIsBlockedForRemoval(supabase, teamId, inflightRaceIds, opts = {}) {
  return (await teamRemovalBlockReason(supabase, teamId, inflightRaceIds, opts)) != null;
}

// Compatibility name for callers: retires through the atomic pool contract.
// A deferred result must never be counted as a successful removal.
export async function deleteAiTeamById(supabase, teamId, { now = new Date() } = {}) {
  if (!await isAiTeamRetireEnabled(supabase)) {
    return { deleted: false, deferred: true, retired: false, reason: "retirement_disabled", blockedRiderIds: [] };
  }
  const result = await retireAiTeam(supabase, teamId, { now });
  return { deleted: result.retired, deferred: !result.retired, retired: result.retired,
    reason: result.reason, blockedRiderIds: [] };
}

// Owner design-go 9/9: retirement is the only automatic trim path. Disabled or
// unavailable flag pauses removal; it can never fall back to destructive deletes.
// Selection, reservation, obligation checks and pool budget live in the SQL SSOT.
async function removeAiTeams(supabase, aiTeams, count, now = new Date()) {
  if (!aiTeams.length || count <= 0 || !await isAiTeamRetireEnabled(supabase)) return 0;
  const poolId = aiTeams[0].league_division_id;
  if (poolId == null) throw new Error("AI retirement requires pool context");
  return retireExcessAiTeamsForPool(supabase, poolId, now);
}

/**
 * Slet ALLE eksisterende AI-hold + deres ryttere. Bruges af relaunch-orchestratoren FØR
 * AI-fyld, så AI-feltet regenereres validt fra bunden (#1688). Et pre-eksisterende AI-hold
 * kan ellers overleve relaunchen som et phantom: reset'en bevarer is_ai-hold, og
 * generateAndAllocateAiTeams top-up'er kun rundt om dem i puljerne — fx prod's "AI"-hold i
 * div 1 med 0 ryttere ville blive stående som et tomt felt-medlem. Dette er en bevidst
 * engangs-wipe, IKKE en del af den idempotente reconcile-sti. Idempotent: no-op uden AI-hold.
 *
 * #2086: relaunchens engangs-wipe kører normalt mellem sæsoner hvor intet løb er i gang
 * (blockedTeamIds er tom i det normale tilfælde — INGEN adfærdsændring der). Men skulle
 * wipen falde sammen med et igangværende etapeløb, ville et ufiltreret bulk-delete blive
 * rullet HELT tilbage af #2074-DB-triggeren (trg_block_rider_delete_inflight) på FØRSTE
 * ramte rytter — og abortere resten af batchen (op til 500 hold) i stedet for kun at
 * springe det ene berørte hold over. Filtrér ryttere i et aktivt fleretape-løb fra FØR
 * delete: deres hold undlades fra denne omgang og markeres pending_removal_at (samme
 * udskudt-mekanik som removeAiTeams, #2187) — aiTeamTrimHealSweep fuldfører dem når
 * løbet er kørt færdigt, i stedet for at relaunchen crasher.
 *
 * @returns {Promise<{teams:number, deferred:number}>}
 */
export async function clearAllAiTeams(supabase) {
  if (!supabase?.from) throw new Error("Supabase client required");
  // Relaunch replaces active AI, not retained history. Retired teams/riders
  // intentionally survive this operation, including their terminal offers.
  // This owner-only maintenance path is not a live/concurrent cleanup API.
  const aiTeams = await fetchAllRows(() => supabase.from("teams").select("id")
    .eq("is_ai", true).is("retired_at", null).is("user_id", null)
    .order("id"));
  const ids = (aiTeams || []).map((t) => t.id);
  if (!ids.length) return { teams: 0, deferred: 0 };
  // Validate the entire destructive plan first. An uncleared market after the
  // relaunch reset requires investigation, not deletion of offer history here.
  for (const id of ids) {
    if (await teamHasBlockingTransferOffers(supabase,id)) {
      throw new Error('clearAllAiTeams: transfer offers still reference active AI; finish the owner-approved relaunch reset first');
    }
  }
  let deferred = 0;
  for (let i = 0; i < ids.length; i += INSERT_BATCH) {
    const batch = ids.slice(i, i + INSERT_BATCH);
    // #2524: hent navn+id FØR delete (rider_watchlist ingen FK-cascade — se
    // notifyAndClearWatchlistForRiders).
    // #3331: batch kan være op til 500 team-id'er × op til 38 ryttere/hold —
    // kan overstige 1000-rækkers-loftet, så pagineret. #10080: hold-id'erne deles op.
    const watchedRiders = await fetchAllRowsChunkedIn(batch, (chunk) => supabase
      .from("riders").select("id, firstname, lastname, team_id").in("team_id", chunk)
      .order("id", { ascending: true }));

    const blockedRiderIds = await getBlockedRiderIds(supabase, watchedRiders.map((r) => r.id));
    const blockedTeamIds = new Set(
      watchedRiders.filter((r) => blockedRiderIds.has(r.id)).map((r) => r.team_id)
    );
    const deletableRiders = watchedRiders.filter((r) => !blockedRiderIds.has(r.id));
    const deletableTeamIds = batch.filter((id) => !blockedTeamIds.has(id));

    if (deletableRiders.length) {
      const { error: rErr } = await supabase.from("riders").delete().in("id", deletableRiders.map((r) => r.id));
      if (rErr) throw new Error(`clearAllAiTeams (rider delete): ${rErr.message}`);
      await notifyAndClearWatchlistForRiders({ supabase, riders: deletableRiders });
    }
    if (deletableTeamIds.length) {
      const { error: tErr } = await supabase.from("teams").delete().in("id", deletableTeamIds);
      if (tErr) throw new Error(`clearAllAiTeams (team delete): ${tErr.message}`);
    }
    if (blockedTeamIds.size) {
      await markPendingRemoval(supabase, [...blockedTeamIds]);
      deferred += blockedTeamIds.size;
      console.warn(
        `  clearAllAiTeams: ${blockedTeamIds.size} AI-hold har ryttere i igangvaerende loeb (#2074) - sletning udskudt (#2086), markeret pending_removal_at.`
      );
    }
  }
  return { teams: ids.length - deferred, deferred };
}

/**
 * Generér + allokér AI-hold på tværs af alle 15 puljer efter den frosne politik.
 * Idempotent + reconcilende. Rører ALDRIG prod af sig selv (kalderen ejer klienten).
 *
 * @param {object}   args
 * @param {object}   args.supabase  Supabase-klient (service-role i prod-stien).
 * @param {number}  [args.seed]     Basis-seed (default LAUNCH_POPULATION.seed).
 * @param {number|null} [args.openingSeasonNumber]  se defaultAllocateSquadForTeam (#9808).
 * @param {object}  [args.deps]     { allocateSquadForTeam } — injicérbar for test.
 * @returns {Promise<{created:number, removed:number, pools:object[]}>}
 */
export async function generateAndAllocateAiTeams({ supabase, seed = LAUNCH_POPULATION.seed, openingSeasonNumber = null, deps = {}, now = new Date() } = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  const allocateSquadForTeam = deps.allocateSquadForTeam || defaultAllocateSquadForTeam;
  const baseSeed = (Number(seed) >>> 0);

  const { data: pools, error: poolErr } = await withPoolRetiredColumn((retiredCol) =>
    withSeniorSquadScope((senior) => senior(supabase
      .from("league_divisions")
      .select(`id, tier, pool_index, label${retiredCol}`))
      .order("tier")
      .order("pool_index")));
  if (poolErr) throw new Error(`league_divisions: ${poolErr.message}`);
  if (!pools || !pools.length) return { created: 0, removed: 0, pools: [] };

  const { data: teams, error: teamErr } = await supabase
    .from("teams")
    .select("id, name, is_ai, is_bank, is_frozen, is_test_account, division, league_division_id");
  if (teamErr) throw new Error(`teams: ${teamErr.message}`);

  // Eksisterende AI-holdnavne (for navne-unikhed på re-run/reconcile).
  const usedNames = new Set((teams || []).filter(isAiTeam).map((t) => t.name).filter(Boolean));

  let created = 0;
  let removed = 0;
  const poolSummaries = [];

  for (const pool of pools) {
    const inPool = (teams || []).filter((t) => t.league_division_id === pool.id);
    const realManagers = inPool.filter(isRealManager);
    const aiTeams = inPool.filter(isAiTeam);
    const targetAi = targetAiCountForPool(pool.tier, realManagers.length,
      inPool.filter(t => !t.is_ai && !t.is_bank).length, { retired: isPoolRetired(pool) });
    const delta = targetAi - aiTeams.length;

    if (delta > 0) {
      for (let k = 0; k < delta; k++) {
        await createAiTeam(supabase, {
          pool,
          ordinal: aiTeams.length + k,
          baseSeed,
          usedNames,
          allocateSquadForTeam,
          openingSeasonNumber,
        });
        created++;
      }
    } else if (delta < 0) {
      removed += await removeAiTeams(supabase, aiTeams, -delta, now);
    }

    poolSummaries.push({
      pool_id: pool.id,
      tier: pool.tier,
      real_managers: realManagers.length,
      target_ai: targetAi,
      ai_before: aiTeams.length,
      delta,
    });
  }

  return { created, removed, pools: poolSummaries };
}

// PROD-STI (default): allokér en 24-rytter-trup til et AI-hold, divisions-kvalitet
// afhængig af pool.tier (ejer 2026-06-30). To stier (#2065-postmortem — v1 klampede
// ALLE stats ind i et smalt vindue for alle tiers, hvilket gav urealistisk alsidige
// (og dermed grotesk overprissatte) ryttere for tier 1/2):
//   • tier 1/2: AI_TIER_FRACTIONS → den ÆGTE arketype-generator (samme tier-system
//     som det frie marked) i ÉT hug (ingen kerne/hale-opdeling — kvaliteten er
//     ensartet divisions-niveau, ikke "kerne vs reserve").
//   • tier 3/4: uændret clamp-vindue-sti (kerne+hale, lagdelt) — proven i prod.
// Gælder KUN nye AI-hold; eksisterende AI-rosters er urørte (ejer-beslutning).
// Indsætter med team_id sat (intet orphan-vindue). Deterministisk per-hold seed.
// `generate` er kun en test-søm (#5327); produktionen bruger altid den ægte generator.
function generateAiSquadPayload({
  pool, ordinal, baseSeed, teamId, referenceYear, existingFoldedNames,
  valuationModel, primaryTypeMode, generate: generateRiders, maxAge,
}) {
  const generate = maxAge == null ? generateRiders : (/** @type {any} */ opts) => generateRiders({ ...opts, maxAge });
  const tierFractions = aiTierFractionsForTier(pool.tier);
  let poolPayload;
  if (tierFractions) {
    const seed = deriveTeamSeed((baseSeed + 1688) >>> 0, `${pool.id}:${ordinal}`);
    poolPayload = generateAiRiderBatchWithCap({
      count: AI_SQUAD.TOTAL_SIZE, tierFractions, valueCap: aiValueCapForTier(pool.tier),
      seed, referenceYear, existingFoldedNames, valuationModel, generate, primaryTypeMode,
    }).map((r) => ({ ...r, team_id: teamId }));
  } else {
    const { core: coreWindow, tail: tailWindow } = aiStatWindowsForTier(pool.tier);
    // Per-hold seed: basis (+ et AI-offset så det ikke spejler start-trupperne) XOR
    // hash(pulje:indeks). Deterministisk + hold-unik. Eget seed-offset pr. tier (kerne
    // vs hale) → distinkte pools. Kernen bevarer (+1688) så eksisterende AI-holds kerne
    // forbliver deterministisk; halen bruger (+1688+7).
    const coreSeed = deriveTeamSeed((baseSeed + 1688) >>> 0, `${pool.id}:${ordinal}`);
    const tailSeed = deriveTeamSeed((baseSeed + 1688 + 7) >>> 0, `${pool.id}:${ordinal}`);
    const corePayload = buildWeakStarterPool({
      count: AI_SQUAD.CORE_SIZE, seed: coreSeed, referenceYear, existingFoldedNames,
      window: coreWindow, generate, primaryTypeMode,
    }).map((r) => ({ ...r, team_id: teamId }));
    const tailPayload = buildWeakStarterPool({
      count: AI_SQUAD.TAIL_SIZE, seed: tailSeed, referenceYear, existingFoldedNames,
      window: tailWindow, generate, primaryTypeMode,
    }).map((r) => ({ ...r, team_id: teamId }));
    poolPayload = [...corePayload, ...tailPayload];
  }
  return poolPayload;
}

// #9808: alder, evner, type, værdi og loft regnes alle af SAMME sæson. `openingSeasonNumber` er den
// sæson, et sæsonskifte er ved at åbne; dér ældes truppen straks efter, så ingen laves så gammel, at
// han kan gå på pension, før han har kørt. Uden den bruges den sæson, der er i gang.
async function defaultAllocateSquadForTeam(supabase, teamId, {
  pool, baseSeed, ordinal, openingSeasonNumber = null, generate = generateFictionalRiders, productionValuationModel,
}) {
  const seasonNumber = openingSeasonNumber ?? await resolveContractSeasonNumber(supabase);
  const referenceYear = seasonReferenceYear(seasonNumber);
  const maxAge = openingSeasonNumber == null ? null : oldestAgeSafeFromRetirement();
  const existingFoldedNames = await fetchExistingFoldedNamesForAi(supabase);

  // #5443: modellen læses ÉN gang for HELE denne allokering og sendes til
  // begge trin. Cap-gaten nedenfor og deriveForRiderIds til sidst skriver til
  // samme loft-kontrakt (#2065-klassen): læste de hver sin gang, kunne et flip
  // af app_config midt imellem lade en kandidat passere gaten på én model og
  // få persisteret en værdi fra en anden — over tier-loftet.
  const valuationModel = await loadValuationModel(supabase);
  const wageModel = productionValuationModel ?? await loadProductionValueModelStrict(supabase);
  // #5327: samme mønster for primær-type-kilden — én læsning, sendt til alle
  // generator-kald i denne allokering (cap-batchen hhv. kerne + hale).
  const primaryTypeMode = await readPrimaryTypeMode(supabase);

  const poolPayload = generateAiSquadPayload({
    pool, ordinal, baseSeed, teamId, referenceYear, existingFoldedNames,
    valuationModel, primaryTypeMode, generate, maxAge,
  });

  const insertedIds = [];
  for (let i = 0; i < poolPayload.length; i += INSERT_BATCH) {
    const batch = poolPayload.slice(i, i + INSERT_BATCH);
    const { data, error } = await supabase.from("riders").insert(batch).select("id");
    if (error) throw new Error(`AI starter-squad insert ${teamId}: ${error.message}`);
    insertedIds.push(...(data || []).map((r) => r.id));
  }
  // Data-hale-garanti. #5443: SAMME model som cap-gaten ovenfor brugte.
  await deriveForRiderIds(supabase, insertedIds, {
    dryRun: false, valuationModel, productionValuationModel: wageModel, seasonNumber,
  });
  return insertedIds;
}

/**
 * Reconcilér AI-fyld i ÉN pulje efter den frosne politik (#1688), efter at puljens
 * felt har ændret sig løbende (et nyt ægte hold er rykket ind — #1739). Når en ægte
 * manager joiner en pulje medregnes den i feltet, så AI-target falder med 1 og ét
 * overskuds-AI-hold trimmes; pulje-størrelsen holdes på POOL_TARGET_SIZE i stedet for
 * at vokse. Bug'en før dette: generateAndAllocateAiTeams (som ejer trim-logikken) kørte
 * KUN ved relaunch, så et nyt hold midt i sæsonen efterlod AI-feltet urørt og puljen
 * for stor. Dette er den samme delta-logik som den fulde generator, men afgrænset til
 * én pulje — så holdoprettelses-stien kan kalde den uden at scanne hele pyramiden.
 *
 * Symmetrisk: trimmer overskuds-AI (delta < 0) OG top-up'er en underfyldt pulje
 * (delta > 0, fx en tom tier-1/2-pulje), så funktionen også kan reparere drift.
 * Idempotent: no-op når puljen allerede er på target. Ægte managere tælles FØRST og
 * fjernes ALDRIG. Rører ALDRIG prod af sig selv (kalderen ejer klienten).
 *
 * @param {object}  args
 * @param {object}  args.supabase  Supabase-klient (service-role i prod-stien).
 * @param {string|number} args.poolId  league_divisions.id for puljen der skal reconciles.
 * @param {number} [args.seed]      Basis-seed (default LAUNCH_POPULATION.seed) — kun brugt ved top-up.
 * @param {number|null} [args.openingSeasonNumber]  se defaultAllocateSquadForTeam (#9808).
 * @param {object} [args.deps]      { allocateSquadForTeam } — injicérbar for test.
 * @returns {Promise<{created:number, removed:number, poolId:(string|number), tier:(number|null), realManagers:number, targetAi:number, aiBefore:number, delta:number}>}
 */
export async function reconcileAiTeamsForPool({ supabase, poolId, seed = LAUNCH_POPULATION.seed, openingSeasonNumber = null, deps = {}, now = new Date() } = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  if (poolId == null) throw new Error("poolId required");
  const allocateSquadForTeam = deps.allocateSquadForTeam || defaultAllocateSquadForTeam;
  const baseSeed = (Number(seed) >>> 0);

  const { data: poolRows, error: poolErr } = await withPoolRetiredColumn((retiredCol) => supabase
    .from("league_divisions")
    .select(`id, tier, pool_index, label${retiredCol}`)
    .eq("id", poolId));
  if (poolErr) throw new Error(`league_divisions (pulje ${poolId}): ${poolErr.message}`);
  const pool = (poolRows || [])[0];
  if (!pool) {
    // Pre-migration / mock-edge: puljen findes ikke (fx nyt hold med league_division_id=null).
    // Intet felt at reconcile mod → no-op.
    return { created: 0, removed: 0, poolId, tier: null, realManagers: 0, targetAi: 0, aiBefore: 0, delta: 0 };
  }

  const { data: inPool, error: teamErr } = await supabase
    .from("teams")
    .select("id, name, is_ai, is_bank, is_frozen, is_test_account, division, league_division_id")
    .eq("league_division_id", pool.id);
  if (teamErr) throw new Error(`teams (pulje ${pool.id}): ${teamErr.message}`);

  const teamsInPool = inPool || [];
  const realManagers = teamsInPool.filter(isRealManager);
  const aiTeams = teamsInPool.filter(isAiTeam);
  const targetAi = targetAiCountForPool(pool.tier, realManagers.length,
    teamsInPool.filter(t => !t.is_ai && !t.is_bank).length, { retired: isPoolRetired(pool) });
  const delta = targetAi - aiTeams.length;

  let created = 0;
  let removed = 0;

  if (delta < 0) {
    removed = await removeAiTeams(supabase, aiTeams, -delta, now);
  } else if (delta > 0) {
    // Navne-unikhed: hent eksisterende AI-navne globalt (re-run/reconcile-sikkerhed).
    const { data: allAi, error: aiErr } = await supabase
      .from("teams").select("name").eq("is_ai", true);
    if (aiErr) throw new Error(`teams (AI-navne): ${aiErr.message}`);
    const usedNames = new Set((allAi || []).map((t) => t.name).filter(Boolean));
    for (let k = 0; k < delta; k++) {
      await createAiTeam(supabase, {
        pool,
        ordinal: aiTeams.length + k,
        baseSeed,
        usedNames,
        allocateSquadForTeam,
        openingSeasonNumber,
      });
      created++;
    }
  }

  return {
    created,
    removed,
    poolId: pool.id,
    tier: pool.tier,
    realManagers: realManagers.length,
    targetAi,
    aiBefore: aiTeams.length,
    delta,
  };
}

export const __testables = { targetAiCountForPool, isRealManager, defaultAllocateSquadForTeam };

void MAX_DIVISION; // dokumenterer politik-domænet (tier 1..MAX_DIVISION); ingen direkte brug.

/**
 * Build a full extra pool's AI payload in memory. The caller publishes teams
 * and their derived, race-ready rosters in the same placement transaction.
 */
export async function prepareExtraPoolAiTeams(supabase, {
  tier, seasonNumber, now, seed, derive = deriveNewRiderRows,
}) {
  if (![3, 4].includes(tier) || !Number.isInteger(seasonNumber) || !Number.isFinite(Date.parse(now))
    || !Number.isInteger(seed)) throw new Error("Missing extra-pool AI seed, clock, season or division");
  const pool = { id: `extra:${tier}:${seasonNumber}`, tier };
  const [existingFoldedNames, existingTeams, primaryTypeMode, valuationModel] = await Promise.all([
    fetchExistingFoldedNamesForAi(supabase),
    fetchAllRows(() => supabase.from("teams").select("name").order("id")),
    readPrimaryTypeMode(supabase),
    loadValuationModel(supabase),
  ]);
  const usedNames = new Set(existingTeams.map(({ name }) => name).filter(Boolean));
  const rosters = Array.from({ length: POOL_TARGET_SIZE - 1 }, (_, ordinal) => {
    const id = randomUUID();
    const name = makeAiTeamName({ baseSeed: seed, poolId: pool.id, ordinal, usedNames });
    const riders = generateAiSquadPayload({
      pool, ordinal, baseSeed: seed, teamId: id, referenceYear: seasonReferenceYear(seasonNumber),
      existingFoldedNames, valuationModel, primaryTypeMode, generate: generateFictionalRiders, maxAge: null,
    }).map((rider) => ({ ...rider, id: randomUUID() }));
    return { id, name, riders };
  });
  const allRiders = rosters.flatMap(({ riders }) => riders);
  const { profiles, abilities, riderUpdates } = await derive(supabase, allRiders, { seasonNumber, now });
  const rowsByRider = new Map(allRiders.map((rider, index) => {
    const update = riderUpdates[index];
    const profile = profiles[index];
    const abilityRow = abilities[index];
    if (update?.id !== rider.id || !Number.isFinite(update.base_value)
      || !Number.isFinite(update.current_production_value)
      || profile?.rider_id !== rider.id || abilityRow?.rider_id !== rider.id) {
      throw new Error("Incomplete derived extra-pool AI roster");
    }
    return [rider.id, { rider: { ...rider, ...update }, profile, abilities: abilityRow }];
  }));
  return rosters.map(({ id, name, riders }) => ({
    id, name, balance: INITIAL_BALANCE, births: riders.map((rider) => rowsByRider.get(rider.id)),
  }));
}
