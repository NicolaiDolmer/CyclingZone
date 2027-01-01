// backend/lib/stageRaceTransferDefer.js
// #1995: udskudt holdskifte når en rytter handles MIDT i et aktivt fleretape-løb.
//
// Problem: markedet er altid åbent (#1996), så en rytter kan sælges midt i et
// etapeløb. Etape 1-resultatet krediteres det gamle hold, men GC/senere etaper
// (importeret ved løbs-slut) ville tilfalde det nye hold → splittet attribution.
//
// Løsning (ejer 2026-06-29, option c): handel + betaling sker STRAKS (uændret),
// men hvis rytteren er i et AKTIVT fleretape-løb parkeres selve holdskiftet på
// riders.pending_team_id. Rytteren kører løbet færdigt for sælgeren; når løbet
// finaliseres flyttes team_id = pending_team_id. Hele det aktive løb krediteres
// dermed sælgeren, og først næste løb tilfalder køberen.
//
// "Aktivt fleretape-løb" = SAMME grænse som raceActiveGuard.isRaceLineupFrozen:
// race_type='stage_race' AND status != 'completed' AND stages_completed > 0.
// (status forbliver 'scheduled' hele afviklingen — kun stages_completed er en
// pålidelig "i gang"-markør; #1825/#1844/#2074.)

import { fetchAllRows, SUPABASE_IN_CHUNK_SIZE } from "./supabasePagination.js";
import { withdrawOpenTransferDealsForRiders } from "./marketUtils.js";
import { closePendingGraduationOnRelease } from "./academyGraduationRelease.ts";
import { PENDING_RELEASES_TABLE, isMissingPendingReleasesTable, isPendingReleaseGuardError } from "./riderReleaseDefer8153.js";
import { clearFutureRaceEntriesSafe } from "./raceEntryCleanup.js";
import { recordRiderOwnershipEvent, RIDER_OWNERSHIP_REASON } from "./riderOwnershipAudit.ts";
import { loadWithdrawnPairs, withdrawalKey } from "./raceWithdrawal.js";
import { buildKeyedNotification } from "./notificationKeys.js";
import { ANY_SQUAD, isEligibleRider } from "./riderEligibility.js";
import { DEFAULT_SQUAD } from "./squads.js";
import { isHeldByTrainNowRace } from "./lockedRiderRace9499.js"; // #9499
import { releaseSaleEscrowForFlush } from "./saleEscrowFlow6181.js";

const NOOP = () => {};

/**
 * #7692: ghost-filteret for et etapeløbs committede entries, med én undtagelse for en
 * PARKERET rytter (pending_team_id sat) i et løb der allerede er startet.
 *
 * Rodårsag: handel, bytte og auktion skriver ungdoms-graduationen (squad -> senior,
 * is_academy -> false) med det samme ved parkeringen, mens team_id bliver hos sælgeren
 * til løbet er kørt. Fra etape 2 krydsede motoren hans entry mod U23-truppen, så han
 * faldt ud af U23-løbet midt i det. Ejer: en solgt rytter kører som altid, indtil
 * skiftet sker.
 *
 * Undtagelsen springer KUN trup-leddet over. Han skal stadig stå på entry'ens hold
 * (team_id = sælger), ikke være pensioneret, og han er stadig i etape-1-feltet
 * (#1844-frysningen tilføjer aldrig nogen). Et løb der ikke er startet, får den
 * almindelige dom: en solgt, gradueret rytter starter ikke et nyt U23-løb.
 *
 * @param {{ entries?: any[], ridersById: Map<string, any>, squad?: string, seasonNumber?: number|null, raceStarted?: boolean }} args
 *   ridersById-rækkerne skal projicere pending_team_id.
 * @returns {any[]} entries i uændret rækkefølge
 */
export function filterEligibleEntriesKeepingParked({ entries = [], ridersById, squad = DEFAULT_SQUAD, seasonNumber, raceStarted = false }) {
  // Samme prædikat som riderEligibility.filterEligibleEntries, pr. entry.
  return entries.filter((e) => {
    const rider = ridersById.get(e.rider_id);
    const keepParked = raceStarted && rider?.pending_team_id != null;
    const opts = { teamId: e.team_id, squad: keepParked ? ANY_SQUAD : squad, seasonNumber };
    return isEligibleRider(rider, opts);
  });
}

/**
 * Hvilke af `riderIds` er lige nu i et AKTIVT fleretape-løb?
 *
 * To-trins (samme robuste mønster som raceActiveGuard.detectInFlightRacesWithoutEntries):
 * find aktive stage races → find entries for dem blandt de givne ryttere. Undgår
 * PostgREST embedded-filter-usikkerhed.
 *
 * #5636: entries BEVARES ved afmelding (#4306, så holdet kan gen-deltage), så
 * "har en entry" ≠ "stiller op i løbet". Et afmeldt holds ryttere skal IKKE
 * tælles som "i et aktivt løb" — ellers udskydes et salg fejlagtigt, og
 * auktion/akademi/cron (alle kalder denne helper) arver samme fejl.
 *
 * @param {object} supabase
 * @param {string[]} riderIds
 * @param {{ excludeRaceId?: string|null }} [opts] excludeRaceId: ignorér ét løb (flush-guard mod overlap)
 * @returns {Promise<string[]>} delmængden af riderIds der er i et aktivt stage race
 */
export async function getRidersInActiveStageRace(supabase, riderIds, opts = {}) {
  return [...(await getActiveStageRaceByRider(supabase, riderIds, opts)).keys()];
}

/**
 * Som getRidersInActiveStageRace, men med løbet: rider_id -> race_id (laveste id, hvis
 * han mod forventning står i flere). #9258: systemets frigivelser skal vide, hvilket
 * løb de venter på.
 *
 * @param {object} supabase
 * @param {string[]} riderIds
 * @param {{ excludeRaceId?: string|null }} [opts]
 * @returns {Promise<Map<string, string>>}
 */
export async function getActiveStageRaceByRider(supabase, riderIds, { excludeRaceId = null } = {}) {
  const ids = [...new Set((riderIds || []).filter(Boolean))];
  if (ids.length === 0) return new Map();

  const { data: races, error: rErr } = await supabase
    .from("races")
    .select("id")
    .eq("race_type", "stage_race")
    .neq("status", "completed")
    .gt("stages_completed", 0);
  if (rErr) throw new Error(`getRidersInActiveStageRace: races lookup failed: ${rErr.message}`);

  let raceIds = (races || []).map((r) => r.id);
  if (excludeRaceId) raceIds = raceIds.filter((id) => id !== excludeRaceId);
  if (raceIds.length === 0) return new Map();

  // #9258: sæsonskiftet spørger for hundredvis af ryttere på én gang. I bidder, så hverken
  // URL-længden eller PostgREST's rækkeloft kan skjule en rytter, der kører (én rytter
  // står i ganske få aktive etapeløb, så en bid er langt under loftet).
  const entries = [];
  for (let i = 0; i < ids.length; i += SUPABASE_IN_CHUNK_SIZE) {
    const { data, error: eErr } = await supabase
      .from("race_entries")
      .select("rider_id, team_id, race_id")
      .in("race_id", raceIds)
      .in("rider_id", ids.slice(i, i + SUPABASE_IN_CHUNK_SIZE));
    if (eErr) throw new Error(`getRidersInActiveStageRace: entries lookup failed: ${eErr.message}`);
    entries.push(...(data || []));
  }
  // CodeRabbit: ingen entries → svaret er allerede tomt, uanset withdrawals.
  // Spring opslaget over, så et ubeslægtet salg/auktion ikke kan blive
  // afvist af en race_withdrawals-fejl der er irrelevant for netop dette kald.
  if (!entries.length) return new Map();

  // #5636: fejl i withdrawal-opslaget KASTES (samme kontrakt som ovenstående) —
  // "antag ikke afmeldt" ville udskyde et salg forkert, hvilket er præcis den
  // fejl vi retter her.
  const withdrawn = await loadWithdrawnPairs({ supabase, raceIds });
  const raceByRider = new Map();
  for (const e of entries) {
    if (withdrawn.has(withdrawalKey(e.race_id, e.team_id))) continue;
    const known = raceByRider.get(e.rider_id);
    if (known === undefined || e.race_id < known) raceByRider.set(e.rider_id, e.race_id);
  }
  return raceByRider;
}

// ── #9258: systemets egne frigivelser (pension, kontraktudløb) venter til løbet er slut ──
//
// Samme mekanik som managerens bestilling (#8153): en 'pending'-række i
// pending_rider_releases holder rytteren på holdet, databasens vagt afviser ethvert
// holdskifte imens, og execute_pending_rider_release_8153 frigiver ham præcis én gang,
// når løbet er slut (raceRunner, med heal-sweepet som sikkerhedsnet). Systemets række
// kendes på ordered_by = null; den koster intet gebyr. Uafhængig af kontakten
// release_defer_8153, som kun styrer managerens bestilling.

/**
 * Udskyd systemets frigivelse af én rytter til `raceId` er kørt færdigt. Idempotent: har
 * han allerede en ventende frigivelse (også managerens egen), oprettes ingen ny.
 *
 * Databasen låser rytteren, afgør handel eller frigivelse og skriver i én transaktion
 * (defer_system_release_9258), så et nedbrud eller en samtidig handel aldrig kan efterlade
 * begge dele. Kaster ved fejl, også når funktionen mangler lige efter et deploy: rytteren
 * er da ikke rørt, og kalderens næste kørsel prøver igen.
 *
 * keepAgreedDeal: er han allerede solgt og parkeret (pending_team_id), leveres handlen
 * stadig efter løbet, og han får ingen ventende frigivelse. Pensionen bruger den ikke: en
 * rytter, der har stoppet karrieren, kan ikke leveres.
 *
 * @param {any} supabase
 * @param {{ riderId: string, teamId: string, raceId: string, now: Date, keepAgreedDeal?: boolean }} args
 * @returns {Promise<boolean>} false = handlen vinder; intet venter.
 */
export async function deferSystemReleaseUntilRaceEnds(supabase, { riderId, teamId, raceId, now, keepAgreedDeal = false }) {
  const { data, error } = await supabase.rpc("defer_system_release_9258", {
    p_rider_id: riderId, p_team_id: teamId, p_race_id: raceId, p_keep_agreed_deal: keepAgreedDeal, p_now: now.toISOString(),
  });
  if (error) throw new Error(`deferSystemRelease(${riderId}): ${error.message}`);
  const status = data?.status;
  if (status === "pending" || status === "already_pending") return true;
  if (status === "kept_deal") return false;
  // Handlen er leveret, siden kalderen læste ham: intet at udskyde. Men en pension skal
  // følge ham til det nye hold, så den kastes og tages af næste kørsel.
  if (status === "rider_state_changed" && keepAgreedDeal) return false;
  // rider_on_auction: den, der byder, skal kunne få ham. Fasen melder fejl og køres igen.
  throw new Error(`deferSystemRelease(${riderId}): ${status ?? "no status"}`);
}

/**
 * Admins manuelle flytning (POST /admin/override-rider) af en rytter, der kører et
 * etapeløb lige nu: til et andet hold parkeres han som et salg (#1995), og ved
 * frigivelse venter han som systemets øvrige frigivelser. Penge er aldrig involveret.
 *
 * @param {any} supabase
 * @param {{ riderId: string, rider: { team_id?: string|null, pending_team_id?: string|null }, teamId: string|null, patch?: object, now?: Date }} args
 *   patch: de kontrakt- og trupfelter, flytningen skriver (som ved et salg, straks).
 * @returns {Promise<null | { status: number, body: { success?: true, message?: string, error?: string } }>}
 *   null = han kører ikke; flyt straks. Kaster ved læsefejl; intet er da rørt.
 */
export async function overrideRiderWhileRacing(supabase, { riderId, rider, teamId, patch = {}, now = new Date() }) {
  const fromTeamId = rider.team_id ?? null;
  if (!fromTeamId || fromTeamId === teamId) return null;
  const raceId = (await getActiveStageRaceByRider(supabase, [riderId])).get(riderId);
  if (raceId === undefined) return null;
  if (!teamId) {
    await deferSystemReleaseUntilRaceEnds(supabase, { riderId, teamId: fromTeamId, raceId, now });
    return { status: 200, body: { success: true, message: "The rider is in a running stage race and will be released when it ends" } };
  }
  const { data, error } = await supabase
    .from("riders")
    .update({ ...patch, pending_team_id: teamId, updated_at: now.toISOString() })
    .eq("id", riderId)
    .eq("team_id", fromTeamId)
    .is("pending_team_id", null)
    .select("id");
  if (error && !isPendingReleaseGuardError(error)) throw new Error(`overrideRiderWhileRacing(${riderId}): ${error.message}`);
  if (error || !data?.length) {
    return { status: 409, body: { error: "The rider is in a running stage race and is already waiting to change or leave team" } };
  }
  return { status: 200, body: { success: true, message: "The rider is in a running stage race and will change team when it ends" } };
}

/**
 * Alle ryttere med en ventende frigivelse. Sæsonskiftet bruger den: de får ikke den nye
 * sæsons løn trukket og rykkes ikke op i en anden trup. Manglende tabel = ingen.
 * @param {any} supabase
 * @returns {Promise<Set<string>>}
 */
export async function loadRiderIdsWaitingForRelease(supabase) {
  try {
    const rows = await fetchAllRows(() =>
      supabase.from(PENDING_RELEASES_TABLE).select("id, rider_id").eq("status", "pending").order("id"));
    return new Set(rows.map((r) => r.rider_id));
  } catch (err) {
    // Migrationen mangler (fx en lokal base): ingen ventende frigivelser. Alt andet kastes.
    if (isMissingPendingReleasesTable(err)) return new Set();
    throw err;
  }
}

/** Beskeden "rytteren har indstillet karrieren" (samme nøgler som sæsonmotoren sender). */
export function buildRiderRetiredNotice({ riderId, name, age }) {
  return {
    type: "rider_retired",
    ...buildKeyedNotification({
      titleCode: "notif.riderRetired.title",
      titleParams: { name },
      messageCode: "notif.riderRetired.message",
      messageParams: { name, age },
      metadata: { riderId },
    }),
  };
}

/**
 * Kaldes FØR execute_pending_rider_release_8153. En tilbageholdt pension gøres færdig her,
 * uanset om systemet eller manageren bestilte frigivelsen: sæsonmotoren har skrevet
 * retired_this_season i udviklingsloggen, men ladet is_retired stå, så han kunne køre
 * løbet. Rækken er stadig 'pending', så et nedbrud her samles op af næste kørsel; alle
 * skridt er idempotente. Kaster ved læsefejl (frigiv ikke).
 *
 * @param {any} supabase
 * @param {{ rider_id: string, team_id: string, ordered_by?: string|null }} row
 * @param {{ now: Date }} opts
 * @returns {Promise<{ bySystem: boolean, notice: null | { type: string, title: string, message: string, metadata: object } }>}
 *   notice = null: send den almindelige "rytteren har forladt holdet".
 */
export async function prepareReleaseAfterRace(supabase, row, { now }) {
  const { data: logs, error: logError } = await supabase
    .from("rider_development_log")
    .select("season_number, age, retired_this_season")
    .eq("rider_id", row.rider_id)
    .order("season_number", { ascending: false })
    .limit(1);
  if (logError) throw new Error(`prepareReleaseAfterRace(${row.rider_id}): development log: ${logError.message}`);
  const latest = logs?.[0];

  /** @type {null | { type: string, title: string, message: string, metadata: object }} */
  let notice = null;
  if (latest?.retired_this_season) {
    const { data: riders, error } = await supabase
      .from("riders")
      .update({ is_retired: true })
      .eq("id", row.rider_id)
      .eq("team_id", row.team_id)
      .select("id, firstname, lastname");
    if (error) throw new Error(`prepareReleaseAfterRace(${row.rider_id}): retire: ${error.message}`);
    const rider = riders?.[0];
    if (rider) {
      notice = buildRiderRetiredNotice({
        riderId: rider.id, name: `${rider.firstname ?? ""} ${rider.lastname ?? ""}`.trim(), age: latest.age,
      });
    }
  }
  // Managerens egen bestilling er afvist for solgte ryttere (#8153), og ruten har lukket en juniors oprykning (#9988).
  if (row.ordered_by !== null) return { bySystem: false, notice };
  await withdrawOpenTransferDealsForRiders(supabase, [row.rider_id]);
  await closePendingGraduationOnRelease(supabase, { teamId: row.team_id, riderId: row.rider_id, now }); // #7488
  return { bySystem: true, notice };
}

/**
 * Skal et holdskifte for `riderIds` udskydes? (true hvis MINDST én er i et aktivt
 * fleretape-løb.) En handel er atomisk, så hvis én involveret rytter er låst,
 * parkeres hele handlen (begge ved swap).
 *
 * @param {object} supabase
 * @param {string[]} riderIds
 * @returns {Promise<boolean>}
 */
export async function shouldDeferTeamChange(supabase, riderIds) {
  const inActive = await getRidersInActiveStageRace(supabase, riderIds);
  return inActive.length > 0;
}

// #9955: ankomstbeskeden siger, hvilken trup rytteren er på. Egne nøgler pr. trup, fordi beskeder,
// der allerede ligger i en indbakke, kun har de gamle felter.
const ARRIVED_MESSAGE_CODES = new Map([
  ["senior", "notif.riderArrived.messageSenior"],
  ["u23", "notif.riderArrived.messageU23"],
  ["junior", "notif.riderArrived.messageJunior"],
]);

/**
 * Flush ÉN parkeret rytter: pending_team_id → team_id, hvis den fortsat peger
 * hvor kalderen læste den (TOCTOU/idempotency-guard). Delt kerne for BÅDE
 * race-scoped flush (flushDeferredTransfersForRace, kaldt fra raceRunner.js ved
 * løbs-finalisering) OG den periodiske self-heal-sweep (deferredTransferHealSweep.js,
 * #3330) der fanger ryttere hvis flush faldt på gulvet — løbet blev finaliseret
 * ad en anden vej, admin-genkørsel sprang over, etc. ÉN implementering af TOCTOU-
 * guarden forhindrer de to stier i at drifte fra hinanden (netop den slags drift
 * der lod Vasco Fernandes hænge parkeret 22/6→4/8, #3330).
 *
 * @param {object} supabase
 * @param {{ id: string, firstname?: string, lastname?: string, pending_team_id: string, squad?: string|null }} rider
 * @param {{ notifyTeamOwner: Function, flushedAt: string, arrival: { reason: "tourFinished" | "tourFinishedUnnamed" | "dealCompleted", raceName?: string } }} opts
 *   flushedAt: ISO-timestamp skrevet til acquired_at. arrival: ANKOMST-konteksten
 *   som noegle-parametre (notif.riderArrived.message, #6801), ikke en faerdig sætning.
 * @returns {Promise<boolean>} true hvis rytteren rent faktisk blev flushet nu.
 */
export async function flushParkedRider(supabase, rider, { notifyTeamOwner, flushedAt, arrival }) {
  // Captur målholdet FØR update — rider-objektet kan være samme reference som
  // rækken der muteres (in-memory doubles), og notify skal bruge værdien bagefter.
  const targetTeamId = rider.pending_team_id;
  // #3582: samme grund — captur AFGIVER-holdet før update, til bevægelses-loggen.
  const sourceTeamId = rider.team_id ?? null;
  // TOCTOU/idempotency-guard: flush KUN hvis pending_team_id stadig peger hvor vi
  // læste. En genkørsel (recovery/heal-sweep) finder pending_team_id=null → 0 rows → skip.
  // #6181: med sale_escrow_enabled flytter settle_sale_escrow rytteren og krediterer
  // saelger i een transaktion; null = almindelig flush som foer.
  const viaEscrow = await releaseSaleEscrowForFlush(supabase, rider, { flushedAt });
  const { data: moved, error: mErr } = viaEscrow ?? await supabase
    .from("riders")
    .update({ team_id: targetTeamId, pending_team_id: null, acquired_at: flushedAt })
    .eq("id", rider.id)
    .eq("pending_team_id", targetTeamId)
    .select("id");
  // #9258: solgt, men han stoppede karrieren, mens han kørte løbet færdigt. Han kan ikke
  // leveres (som #6181 hul 6), og køberen får pengene tilbage, når frigivelsen udføres.
  // Udløb kun hans kontrakt, findes der ingen ventende frigivelse, og handlen leveres.
  if (isPendingReleaseGuardError(mErr)) return false;
  if (mErr) throw new Error(`flushParkedRider: flush update failed (${rider.id}): ${mErr.message}`);
  if (!moved || moved.length === 0) return false;

  // Rytteren forlod sælgeren for fremtidige løb — ryd hans ghost-entries så de
  // ikke phantom-binder en plads (samme forsvar som transfer/auktions-stierne, #1906).
  await clearFutureRaceEntriesSafe({ supabase, riderId: rider.id, label: "stage_race_deferred_flush" });

  // #3582: bevægelses-log — HER, ikke ved parkeringen, fordi det er HER
  // team_id faktisk ændrer sig (#1995-parkeringen holder rytteren hos
  // sælgeren indtil løbet er kørt færdigt). Dækker uanset om parkeringen
  // stammer fra en auktion, en handel eller et bytte — den oprindelige
  // udløsende entitet er ikke sporet på selve pending_team_id-parkeringen,
  // så related_entity er bevidst udeladt her. Best-effort, kaster aldrig.
  await recordRiderOwnershipEvent(supabase, {
    riderId: rider.id,
    riderFirstname: rider.firstname,
    riderLastname: rider.lastname,
    fromTeamId: sourceTeamId,
    toTeamId: targetTeamId,
    reason: RIDER_OWNERSHIP_REASON.STAGE_RACE_DEFERRED_FLUSH,
    actorType: "cron",
    occurredAt: flushedAt,
    idempotencyKey: `ownership:stage_race_deferred_flush:${rider.id}:${flushedAt}`,
  });

  const riderName = `${rider.firstname ?? ""} ${rider.lastname ?? ""}`.trim();
  // #6801: noegle + parametre; arrival = { reason, raceName? } i stedet for en dansk sætning.
  const notice = buildKeyedNotification({
    titleCode: "notif.riderArrived.title",
    messageCode: ARRIVED_MESSAGE_CODES.get(rider.squad ?? "") ?? "notif.riderArrived.message",
    messageParams: { riderName, reason: arrival?.reason ?? "other", raceName: arrival?.raceName ?? "" },
    metadata: { riderId: rider.id },
  });
  await notifyTeamOwner(
    targetTeamId,
    "transfer_offer_accepted",
    notice.title,
    notice.message,
    rider.id,
    notice.metadata
  );
  return true;
}

/**
 * Kaldes NÅR et løb er finaliseret (status='completed'). Flusher parkerede
 * holdskifter (rider.pending_team_id → team_id) for de af LØBETS deltagere der
 * ikke længere er i et andet aktivt fleretape-løb og ikke er låst af "Træn nu" til
 * et løb, der ikke er startet (#9499).
 *
 * Idempotent (TOCTOU-guard på pending_team_id) + pagineret (#879). Model: selve
 * handlen (offer/swap/auktion) blev allerede fuldført + notificeret ved
 * bekræftelsen — her flyttes KUN rytteren fysisk + en ankomst-besked sendes.
 *
 * @param {object} supabase
 * @param {{ id: string, race_type?: string, name?: string }} race det netop finaliserede løb
 * @param {{ notifyTeamOwner?: Function, now?: Date|null, originalRiderIds?: string[]|null }} [deps] Recovery can scope to immutable original participants instead of current entries.
 * @returns {Promise<{ ridersFlushed: number, riderIds: string[] }>}
 */
export async function flushDeferredTransfersForRace(supabase, race, { notifyTeamOwner = NOOP, now = null, originalRiderIds = null } = {}) {
  const empty = { ridersFlushed: 0, riderIds: [] };
  // Kun fleretape-løb kan have parkeret et skifte pga. sig selv (single races
  // importeres atomisk, så ingen handel kan ramme "midt i").
  if (!race || race.race_type !== "stage_race" || !race.id) return empty;
  const raceId = race.id;

  const entries = Array.isArray(originalRiderIds) ? originalRiderIds.map(rider_id=>({rider_id})) : await fetchAllRows(() =>
    supabase.from("race_entries").select("rider_id").eq("race_id", raceId).order("rider_id")
  );
  const riderIds = [...new Set((entries || []).map((e) => e.rider_id))];
  if (riderIds.length === 0) return empty;

  // #10080: feltet deles op, så et stort felt ikke giver en for lang adresse.
  const parked = [];
  for (let i = 0; i < riderIds.length; i += SUPABASE_IN_CHUNK_SIZE) {
    const { data, error: pErr } = await supabase
      .from("riders")
      .select("id, firstname, lastname, pending_team_id, squad")
      .in("id", riderIds.slice(i, i + SUPABASE_IN_CHUNK_SIZE))
      .not("pending_team_id", "is", null);
    if (pErr) throw new Error(`flushDeferredTransfersForRace: parked riders lookup failed: ${pErr.message}`);
    parked.push(...(data || []));
  }
  if (parked.length === 0) return empty;

  // Overlap-guard: en rytter i FLERE aktive etapeløb flushes først når det SIDSTE
  // finaliseres (ellers ville han skifte hold midt i det andet løb).
  const stillActive = new Set(
    await getRidersInActiveStageRace(supabase, parked.map((r) => r.id), { excludeRaceId: raceId })
  );
  const toFlush = parked.filter((r) => !stillActive.has(r.id));
  if (toFlush.length === 0) return empty;

  const flushedAt = (now || new Date()).toISOString();
  const arrival = race.name
    ? { reason: "tourFinished", raceName: race.name }
    : { reason: "tourFinishedUnnamed" };
  const flushedIds = [];
  for (const rider of toFlush) {
    // #9499: låst af "Træn nu" og udtaget til et løb, der ikke er startet. Han skifter hold, når
    // det er kørt (deferredTransferHealSweep). Kan låsen ikke læses, venter kun denne rytter.
    try {
      if (await isHeldByTrainNowRace(supabase, rider.id)) continue;
    } catch (/** @type {any} */ err) {
      // best-effort pr. rytter: parkeringen står urørt, og oprydningen prøver igen og melder fejlen.
      console.error(`flushDeferredTransfersForRace: train-now lock could not be read (${rider.id}):`, err?.message || err);
      continue;
    }
    const flushed = await flushParkedRider(supabase, rider, { notifyTeamOwner, flushedAt, arrival });
    if (flushed) flushedIds.push(rider.id);
  }

  return { ridersFlushed: flushedIds.length, riderIds: flushedIds };
}
