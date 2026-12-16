// backend/lib/retirementRelease.js
// #2748 · Pension → fri trup-plads ved sæsonskifte.
//
// Ejer-beslutning 23/7: en pensioneret rytter forlader truppen AUTOMATISK, præcis
// som en rytter med udløbet kontrakt gør det (#2744-B, contractExpiryRelease.js).
// Manageren skal ikke selv opdage og frigive ham.
//
// HULLET DETTE LUKKER: riderProgressionEngine.developRidersForSeason satte kun
// `is_retired = true` (riderPatch, via apply_rider_development-RPC'en) og rørte
// ALDRIG team_id. Rytteren blev dermed hængende på holdet for evigt — usynlig for
// løbsudtagelse (riderEligibility.applyRiderEligibilityFilter ekskluderer
// is_retired), men fuldt tællende i alt der måler TRUP-STØRRELSE:
//   · squadEnforcement.getSquadSnapshot   (min/max-håndhævelse, tvangssalg)
//   · marketUtils.getTeamMarketState      (cap-spærre ved køb/handel/auktion)
//   · DashboardPage/TeamPage/AuctionsPage (managerens egen trup-visning)
// Resultatet ville være permanent dødvægt: en plads af MAX_SQUAD_SIZE=30 optaget
// af en rytter der aldrig kan køre et løb igen — og som payroll ville trække løn
// for hver sæson (loadHumanSeasonEndTeams filtrerer heller ikke is_retired).
//
// Pension har ALDRIG fyret i prod før (S1 → S2, 2026-07-27 er første gang), så
// der er nul historisk skade at rydde op i — men fra og med det skifte ville de
// hobe sig op sæson for sæson.
//
// HVORFOR DETTE ER DEN SEMANTIK #2748 ALLEREDE ER BYGGET PÅ: squadRiskGuard.js
// (#2748-A) klassificerer en pensionsmoden rytter som en der "forlader holdet AF
// SIG SELV ved næste transition" og spærrer salg der ville efterlade truppen for
// tynd. Uden denne frigivelse ville den spærre bygge på en afgang der aldrig sker.
// Samme retning som den eksisterende præcedens i legacyRiderRetirement.js, der
// pensionerer med `{ is_retired: true, team_id: null }`.
//
// IDEMPOTENS / SELV-HELING: forespørgslen er tilstands-baseret (is_retired = true
// AND team_id IS NOT NULL), ikke sæson-baseret. En frigjort rytter har team_id =
// null og findes derfor aldrig igen — og en kørsel der blev afbrudt midtvejs
// samler selv resten op ved næste transition. Det fanger også ryttere pensioneret
// ad andre veje end sæson-motoren (admin-endpointet i routes/api.js sætter
// ligeledes kun is_retired).
//
// #9258 · MIDT I ET ETAPELØB: rytteren kører løbet færdigt for sit hold. Løbets
// indlæsning udelukker en rytter, så snart is_retired er sat, så det er ikke nok at
// vente med team_id. Derfor i to led:
//   1. riderProgressionEngine skriver pensionen i udviklingsloggen
//      (retired_this_season, samme transaktion som evnerne), men lader is_retired stå
//      for en rytter, der kører et etapeløb.
//   2. Denne fase finder ham via loggen og lægger frigivelsen i pending_rider_releases
//      (#8153). Når løbet er slut, sættes is_retired, og han frigives præcis én gang.
// Kan løbene ikke læses, frigives ingen.

import { fetchAllRows, fetchAllRowsChunkedIn } from "./supabasePagination.js";
import {
  closeTransferListingsForRiders,
  withdrawOpenTransferDealsForRiders,
} from "./marketUtils.js";
import { clearFutureRaceEntriesSafe } from "./raceEntryCleanup.js";
import { captureException } from "./sentry.js";
import { notifyTeamOwner } from "./notificationService.js";
import {
  buildRiderRetiredNotice,
  deferSystemReleaseUntilRaceEnds,
  getActiveStageRaceByRider,
} from "./stageRaceTransferDefer.js";
import { isPendingReleaseGuardError } from "./riderReleaseDefer8153.js";
import { closePendingGraduationOnRelease } from "./academyGraduationRelease.ts";
import { refundSaleEscrowsForReleasedRiders } from "./saleEscrowFlow6181.js";

async function defaultFetchRetiredOwnedRiders({ supabase }) {
  // Bemærk: INGEN is_academy-filtrering her (modsat contractExpiryRelease, hvor den
  // markerer "har ingen kontraktfelter"). Pension er ubetinget — en pensioneret
  // rytter er dødvægt uanset hvilken trup-liste han står på. I praksis kan en
  // akademirytter ikke nå pensionsvinduet (windowStartAge=36 vs. graduering ved 21),
  // så filteret ville alligevel være en no-op; at udelade det gør fasen robust hvis
  // en akademirytter nogensinde pensioneres ad en anden vej.
  return fetchAllRows(() =>
    supabase
      .from("riders")
      .select("id, firstname, lastname, team_id")
      .eq("is_retired", true)
      .not("team_id", "is", null)
      .order("id")
  );
}

/**
 * #9258: ryttere, som DETTE skifte pensionerede i loggen, men som stadig er aktive, fordi
 * de kørte et etapeløb. Kun denne sæsons log: en rytter, en admin siden har genaktiveret,
 * må aldrig pensioneres igen på en gammel række. team_id kan være null: løbet sluttede,
 * mens motoren skrev, og hans kontraktudløb frigav ham først. Så mangler kun is_retired.
 */
async function fetchRidersWithHeldRetirement({ supabase, seasonId }) {
  if (!seasonId) return [];
  const logs = await fetchAllRows(() =>
    supabase
      .from("rider_development_log")
      .select("rider_id, age")
      .eq("season_id", seasonId)
      .eq("retired_this_season", true)
      .order("rider_id")
  );
  const ageByRider = new Map(logs.map((l) => [l.rider_id, l.age]));
  const riders = await fetchAllRowsChunkedIn([...ageByRider.keys()], (ids) =>
    supabase
      .from("riders")
      .select("id, firstname, lastname, team_id")
      .in("id", ids)
      .eq("is_retired", false)
      .order("id")
  );
  return riders.map((r) => ({ ...r, heldRetirement: true, age: ageByRider.get(r.id) }));
}

/**
 * #2748 · Frigiv alle pensionerede ryttere der stadig står på et hold.
 *
 * Kaldes fra seasonTransition.js som en isoleret fase EFTER rytterudviklingen
 * (som er der pensioneringen sættes) — en fejl her må ALDRIG vælte resten af
 * transitionen, samme disciplin som contract_expiry_release/global_rank_decay.
 *
 * Notifikation sendes IKKE herfra: riderProgressionEngine udsender allerede
 * `rider_retired` til ejeren i samme transition, læst på team_id FØR denne fase
 * nulstiller det. En ekstra besked her ville dublere den. Undtagelsen er en pension,
 * motoren holdt tilbage (#9258): hans besked sendes først, når han forlader holdet. Ryttere som fasen
 * selv-heler (pensioneret ad anden vej, fx admin-endpointet) får derfor ingen
 * besked — bevidst, da den oprindelige handling ejer sin egen kommunikation.
 *
 * @param {object} args
 * @param {object} args.supabase
 * @param {string} [args.seasonId] — den NYE sæson (tilbageholdte pensioner, #9258)
 * @param {Function} [args.fetchRetiredOwnedRiders] — injicerbar (test)
 * @param {Function} [args.notify] — injicerbar (test)
 * @returns {Promise<{candidates:number, released:number, deferredByRacing:number, failed:number}>}
 *
 * Partial-failure-observability spejler contractExpiryRelease: hver rytter er
 * isoleret i sit eget try/catch, og kaster funktionen før loopet, hænges de indtil
 * da akkumulerede stats på `err.partialStats`.
 */
export async function releaseRetiredRiders({
  supabase,
  seasonId,
  fetchRetiredOwnedRiders = defaultFetchRetiredOwnedRiders,
  notify = notifyTeamOwner,
  now = new Date(),
}) {
  const stats = { candidates: 0, released: 0, deferredByRacing: 0, failed: 0 };
  if (!supabase?.from) throw new Error("Supabase client required");

  let candidates;
  let raceByRider;
  try {
    candidates = [
      ...await fetchRetiredOwnedRiders({ supabase }),
      ...await fetchRidersWithHeldRetirement({ supabase, seasonId }),
    ];
    stats.candidates = candidates.length;
    raceByRider = await getActiveStageRaceByRider(supabase, candidates.map((r) => r.id));
  } catch (err) {
    err.partialStats = { ...stats };
    throw err;
  }
  if (!candidates.length) return stats;

  for (const rider of candidates) {
    try {
      if (rider.team_id == null) {
        const { error } = await supabase
          .from("riders").update({ is_retired: true }).eq("id", rider.id).is("team_id", null).select("id");
        if (error) throw new Error(`releaseRetiredRiders(${rider.id}): ${error.message}`);
        continue;
      }
      const raceId = raceByRider.get(rider.id);
      if (raceId !== undefined) {
        await deferSystemReleaseUntilRaceEnds(supabase, { riderId: rider.id, teamId: rider.team_id, raceId, now });
        stats.deferredByRacing += 1;
        continue;
      }
      // Concurrency-guard: frigiv kun hvis rytteren stadig står på det hold vi læste.
      const { data: released, error } = await supabase
        .from("riders")
        .update({
          team_id: null,
          pending_team_id: null,
          salary: null,
          contract_length: null,
          contract_end_season: null,
          acquired_at: null,
          ...(rider.heldRetirement ? { is_retired: true } : {}),
        })
        .eq("id", rider.id)
        .eq("team_id", rider.team_id)
        .select("id");
      // Løbet sluttede lige før en genkørsel: hans ventende frigivelse udføres af heal-sweepet.
      if (isPendingReleaseGuardError(error)) { stats.deferredByRacing += 1; continue; }
      if (error) throw new Error(`releaseRetiredRiders(${rider.id}): ${error.message}`);
      if (!released || released.length === 0) continue;

      // #1906 ghost-guard + #776/#822 zombie-listing-guard. Modsat #2744-B trækker vi
      // OGSÅ åbne transfer-/swap-tilbud tilbage: en pensioneret rytter må ikke kunne
      // købes videre via et tilbud oprettet før pensionen (oprettelses-gaterne i
      // routes/api.js afviser retirede ryttere, men gen-tjekker ikke ved accept).
      await clearFutureRaceEntriesSafe({ supabase, riderId: rider.id, label: "retirement_release" });
      await closeTransferListingsForRiders(supabase, [rider.id], "withdrawn");
      await withdrawOpenTransferDealsForRiders(supabase, [rider.id]);
      await closePendingGraduationOnRelease(supabase, { teamId: rider.team_id, riderId: rider.id, now }); // #7488
      // #6181 hul 6: var han solgt og ventede paa holdskiftet, faar koeberen pengene tilbage.
      await refundSaleEscrowsForReleasedRiders(supabase, [rider.id], { now, sourcePath: "retirementRelease.saleEscrowRefund" });
      stats.released += 1;
      if (rider.heldRetirement) await notifyHeldRetirement({ supabase, rider, notify, now });
    } catch (err) {
      stats.failed += 1;
      console.error(`  ❌ retirement-release fejlede for rytter ${rider.id}:`, err?.message || err);
      captureException(err, { tags: { flow: "season-transition", stage: "retirement-release" }, riderId: rider.id });
    }
  }

  return stats;
}

/** @param {{ supabase: any, rider: any, notify: Function, now: Date }} args */
async function notifyHeldRetirement({ supabase, rider, notify, now }) {
  const name = `${rider.firstname ?? ""} ${rider.lastname ?? ""}`.trim();
  try {
    await notify({
      supabase, teamId: rider.team_id, relatedId: rider.id, now,
      ...buildRiderRetiredNotice({ riderId: rider.id, name, age: rider.age }),
    });
  } catch (err) {
    // best-effort: frigivelsen er gennemført; en fejlet besked må ikke tælle som en fejlet frigivelse.
    console.error(`  ❌ retirement-release: beskeden fejlede for rytter ${rider.id}:`, err?.message || err);
  }
}
