// Akademi-promotion-flow ved 22 (#932). Akademiryttere der passerer 21 ved
// sæson-skift sættes i pending-graduering; holdet vælger promover/sælg/slip i et
// override-vindue, ellers auto-resolverer sweepet (academyGraduationSweep.js) via
// default-kæden. Spec: docs/superpowers/specs/2026-06-18-academy-promotion-flow-design.md
//
// Determinisme: detektion er sæson-diskret (ageForSeason), idempotent via
// UNIQUE(rider_id, season_id) + status-gating. Fair-premium (#1142): ingen
// rigtige penge — promover/sælg/slip købes/udføres med in-game-økonomi.

import { ageForSeason } from "./riderProgressionEngine.js";
import { SQUAD_MAX_AGE, SQUADS, effectiveSquad, transitionForRider, isYouthSquad, wouldExceedSquadCap } from "./squads.js";
import { readFlagStage } from "./featureStage.js";
import { fetchAllRows } from "./supabasePagination.js";
import { buildKeyedNotification, notifyTeamOwner, notifyIfContractExpiresThisSeason } from "./notificationService.js";
import { contractOnAcquirePatch } from "./contractSeed.js";
import { getTeamMarketState, calculateRiderMarketValue, closeTransferListingsForRiders } from "./marketUtils.js";
import { calculateAuctionEnd, DEFAULT_AUCTION_CONFIG, FREE_AGENT_MIN_DURATION_HOURS, getAuctionSeasonBoundaryIssue } from "./auctionEngine.js";
import { fetchSeasonTransitionBoundary } from "./seasonTransitionBoundary.js";
import { isAuctionsPausedError, seasonChangeLimit } from "./auctionSeasonChange8875.ts";
import { clearFutureRaceEntriesSafe } from "./raceEntryCleanup.js";
import { clearOffSquadEntriesSafe } from "./squadEntryCleanup.js";
import { captureException } from "./sentry.js";
import { safePauseTransferListingsForAuction } from "./auctionTransferListPause.ts";
import { deferSystemReleaseUntilRaceEnds, getActiveStageRaceByRider } from "./stageRaceTransferDefer.js";
import { getPendingReleaseForRider, isPendingReleaseGuardError } from "./riderReleaseDefer8153.js";

// Notifikationstypen for "manageren har et graduerings-valg at træffe". Den er
// eksporteret fordi den nu bruges TO steder: når vinduet åbnes, og når det
// løbende sweep leder efter pending-rækker hvis notifikation aldrig nåede frem.
export const GRADUATION_READY_TYPE = "academy_graduation_ready";

export const GRADUATION = Object.freeze({
  // #4619: sidste alder i U23-truppen + 1. Var 22 (akademiets MAX_AGE 21 + 1) og
  // er nu 23 — en BEVIDST REGELÆNDRING, ikke en bugfix: YOUTH_RULES §2.2 "Det
  // tvungne valg flytter fra 22 til 23" + §7 modsigelse 6 (akademi-promotion-
  // specen 18/6 sagde 22, trup-modellen vinder). En 22-årig er stadig U23, samme
  // grænse som UCIs egen U23-kategori og `isU23ForSeason`.
  //
  // Afledt af SQUAD_MAX_AGE frem for hardkodet, så aldersgrænsen bor ÉT sted
  // (backend/lib/squads.js) og ikke i to filer der kan drive fra hinanden.
  GRADUATE_AGE: SQUAD_MAX_AGE.u23 + 1,
  DEADLINE_DAYS: 7,   // override-vindue i dage. SIM-STARTPUNKT — ejer-godkendes (scorecard).
});

const VALID_ACTIONS = new Set(["promote", "sell", "release"]);

// ─── #6710: "Afventer oprykning" (plan-PR 1 i #5833, ejer-go 16/10) ──────────
//
// Før: fuld MÅL-trup ved en graduering → default-kæden sælger rytteren (og en
// usolgt auktion slipper ham). Ved 25/10 ville det ramme mange juniorer på
// menneskehold, hvis U23-trup allerede er fuld. Med flaget on bliver rytteren i
// stedet stående i sin GAMLE trup med klub og kontrakt og venter på plads:
// `riders.promotion_pending_to` (u23|senior) + `promotion_pending_since`.
// Manageren rykker ham selv op fra trupsiden, når der er plads
// (promotionPendingAction.js). Flag off = den gamle kæde, bit for bit.
//
// Grad-rækken lukkes med den EKSISTERENDE status 'expired' (CHECK-listen fra
// 2026-06-18-academy-graduation.sql): vinduet udløb, og rytteren venter. Den
// status brugtes aldrig før, så den er entydig — vagten (stuckAcademyGraduates)
// læser netop den og behøver ingen ny kolonne.
export const PROMOTION_PENDING_FLAG_KEY = "promotion_pending_enabled";
export const PROMOTION_PENDING_GRAD_STATUS = "expired";

/**
 * Er "afventer oprykning" slået til? Kun 'on'/true tænder — beta tæller som
 * slukket, fordi det er en live spilleregel uden skyggedata (samme valg som
 * development_v2_aging_enabled). Fail-safe: fejl/fravær → false (gammel kæde).
 *
 * @param {any} supabase
 * @returns {Promise<boolean>}
 */
export async function isPromotionPendingEnabled(supabase) {
  const value = await readFlagStage(supabase, PROMOTION_PENDING_FLAG_KEY);
  return value === true || value === "on";
}

/**
 * @param {string|null|undefined} squad
 * @returns {number} -1 for en ukendt trup
 */
function squadRank(squad) {
  return squad ? SQUADS.indexOf(squad) : -1;
}

/**
 * Venter rytteren STADIG på oprykning? Felterne ryddes ikke af de gamle stier
 * (manuel flytning, salg, Graduation Day) — de må ikke skrive nye kolonner, mens
 * flaget er off. Derfor afgøres tilstanden her: kun aktiv så længe rytterens
 * nuværende trup ligger UNDER mål-truppen. Flyttes han op ad en anden vej,
 * eller sælges han ud i en seniortrup, er de gamle felter harmløse.
 *
 * @param {{promotion_pending_to?:string|null, squad?:string|null, is_academy?:boolean|null}|null|undefined} rider
 * @param {number|null} [seasonAge]
 * @returns {boolean}
 */
export function isPromotionPendingActive(rider, seasonAge = null) {
  const to = rider?.promotion_pending_to;
  if (squadRank(to) < 0) return false;
  const current = effectiveSquad({
    squad: rider?.squad ?? undefined,
    is_academy: rider?.is_academy ?? undefined,
  }, seasonAge);
  return squadRank(current) >= 0 && squadRank(current) < squadRank(to);
}

/**
 * Notifikationen "rytteren venter på plads". Én kilde til koder og fallback.
 * Typen er den eksisterende 'academy_graduated' (notifications_type_check
 * kender den), så migrationen ikke skal røre constrainten.
 *
 * @param {{rider:{id:string, firstname:string, lastname:string}, targetSquad:string}} args
 */
export function buildPromotionPendingNotification({ rider, targetSquad }) {
  const name = `${rider.firstname} ${rider.lastname}`;
  return {
    type: "academy_graduated",
    relatedId: rider.id,
    ...buildKeyedNotification({
      titleCode: "notif.promotionPending.title",
      messageCode: targetSquad === "u23" ? "notif.promotionPending.u23" : "notif.promotionPending.senior",
      titleParams: { name },
      messageParams: { name },
      metadata: { riderId: rider.id, promotionPendingTo: targetSquad },
    }),
  };
}

/**
 * Sæt rytteren til "afventer oprykning" i stedet for at sælge/slippe ham.
 *
 * Rytteren beholder hold, kontrakt og NUVÆRENDE trup (riders.squad røres ikke),
 * så han tæller i den gamle trup og ikke i mål-truppen. Idempotent: står han
 * allerede og venter på samme trup, beholdes `promotion_pending_since`, og der
 * sendes ingen ny besked. Kaldes KUN når flaget er on (kolonnerne findes da).
 *
 * @param {any} supabase
 * @param {{teamId:string, riderId:string, targetSquad:string, grad?:{id:string}|null,
 *   gradStatusFrom?:string|null, now?:Date, notify?:Function}} args
 *   `grad` lukkes som 'expired'. `gradStatusFrom` (fx 'sold') restempler i stedet
 *   holdets nyeste række med den status — brugt af den usolgte auktions-sti.
 * @returns {Promise<{riderId:string, action:'pending'|'skipped', to?:string, reason?:string}>}
 */
export async function markPromotionPending(supabase, {
  teamId, riderId, targetSquad, grad = null, gradStatusFrom = null, now = new Date(), notify = notifyTeamOwner,
} = /** @type {any} */ ({})) {
  if (!supabase?.from) throw new Error("Supabase client required");
  if (!teamId || !riderId) throw new Error("markPromotionPending: teamId + riderId required");
  if (targetSquad !== "u23" && targetSquad !== "senior") throw new Error("markPromotionPending: invalid targetSquad");

  // schema-columns-ok: promotion_pending_* tilfoejes af database/2026-10-16-6710-promotion-pending.sql
  // (#6710). Laeses kun naar promotion_pending_enabled er on, og flaget flippes
  // foerst efter migrationen.
  const { data: rider, error } = await supabase.from("riders")
    .select("id, team_id, firstname, lastname, promotion_pending_to, promotion_pending_since")
    .eq("id", riderId).maybeSingle();
  if (error) throw new Error(`markPromotionPending rider lookup: ${error.message}`);
  if (!rider) return { riderId, action: "skipped", reason: "rider_not_found" };
  if (rider.team_id !== teamId) return { riderId, action: "skipped", reason: "not_on_team" };

  const alreadyWaiting = rider.promotion_pending_to === targetSquad && !!rider.promotion_pending_since;
  const since = alreadyWaiting ? rider.promotion_pending_since : now.toISOString();
  const { error: updErr } = await supabase.from("riders")
    .update({ promotion_pending_to: targetSquad, promotion_pending_since: since })
    .eq("id", riderId).eq("team_id", teamId);
  if (updErr) throw new Error(`markPromotionPending update: ${updErr.message}`);

  if (grad?.id) {
    const { error: gradErr } = await supabase.from("academy_graduation")
      .update({ status: PROMOTION_PENDING_GRAD_STATUS, resolved_at: now.toISOString() })
      .eq("id", grad.id);
    if (gradErr) throw new Error(`markPromotionPending grad update: ${gradErr.message}`);
  } else if (gradStatusFrom) {
    await restampSoldGraduation(supabase, { teamId, riderId, now, status: PROMOTION_PENDING_GRAD_STATUS, fromStatus: gradStatusFrom });
  }

  if (!alreadyWaiting) {
    await notify({ supabase, teamId, ...buildPromotionPendingNotification({ rider, targetSquad }) });
  }
  return { riderId, action: "pending", to: targetSquad };
}

/**
 * Slå den AKTUELLE pending graduerings-række op for (hold, rytter).
 *
 * #4484: academy_graduation er UNIQUE(rider_id, season_id) — én række pr.
 * rytter PR. SÆSON. En rytter der har været i akademiet over to sæsoner på
 * samme hold har derfor FLERE rækker, og et opslag på team_id+rider_id alene
 * rammer dem alle. PostgREST's maybeSingle() svarer da med en fejl + data=null,
 * hvilket alle fire kaldsteder læste som "ingen række":
 *   - resolveGraduation kastede 'not_pending' i evig løkke (graduerings-sweepet
 *     fejlede 23 gange på én nat, og manageren fik 409 på sin egen knap),
 *   - de tre best-effort-stier sprang stille deres oprydning over.
 *
 * Derfor: scope på status='pending' og tag den nyeste (den aktive sæsons).
 * Kaster ved DB-fejl — en fejlet SELECT må ikke maskere sig som "ingen række".
 */
export async function findPendingGraduation(supabase, { teamId, riderId } = {}) {
  // schema-columns-ok: from_squad/to_squad tilfoejes af
  // database/2026-09-15-4619-riders-squad.sql i SAMME PR (#4619); auto-migrate.yml
  // applier den ved merge, hvorefter schema-snapshot.json opdateres.
  const { data, error } = await supabase.from("academy_graduation")
    .select("id, status, from_squad, to_squad")
    .eq("team_id", teamId).eq("rider_id", riderId).eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`findPendingGraduation: ${error.message}`);
  return data ?? null;
}

export function isGraduateAge(age) {
  return Number.isFinite(age) && age >= GRADUATION.GRADUATE_AGE;
}

/**
 * Rytter-patch for "denne graduering blev gennemført": sæt BEGGE trup-felter.
 *
 * `riders.is_academy` er afledt af `riders.squad` i overgangsperioden (spec §3.2
 * — 35+ kaldsteder og RLS-funktionen `offered_intake_rider_ids()` læser den), så
 * de to må ALDRIG skrives hver for sig. Ét sted at gøre det, så promote-stien i
 * resolveGraduation, completeStuckPromotion og academyTransfer.promote() ikke kan
 * ende med tre lidt forskellige patches.
 *
 * `to_squad` er nullable på rækker fra før #4619 (og på rækker åbnet uden kendt
 * trup). Fallback er 'senior', præcis den adfærd stien havde før: en graduering
 * uden trup-information ER den gamle akademi → senior-overgang.
 *
 * @param {{to_squad?:string|null}|null|undefined} grad
 * @returns {{squad:string, is_academy:boolean}}
 */
export function graduationSquadPatch(grad) {
  const target = grad?.to_squad ?? "senior";
  return { squad: target, is_academy: isYouthSquad(target) };
}

/**
 * Antal ryttere holdet har i en given trup (#4619).
 *
 * Bor her frem for i academyTransfer.js fordi BEGGE filer skal bruge den, og
 * academyTransfer importerer allerede denne fil (findPendingGraduation) — den
 * omvendte retning ville lave en cyklisk import.
 *
 * @param {any} supabase
 * @param {{teamId?:string, riderId?:string, squad?:string}} [args]
 * @returns {Promise<number>}
 */
export async function countSquadMembers(supabase, { teamId, squad } = {}) {
  const { count, error } = await supabase.from("riders")
    .select("id", { count: "exact", head: true })
    .eq("team_id", teamId)
    .eq("squad", squad);
  if (error) throw new Error(`countSquadMembers: ${error.message}`);
  return count ?? 0;
}

/**
 * Er der plads til ÉN rytter mere i MÅL-truppen?
 *
 * #4619, CodeRabbit-fund: med to overgange er "har holdet plads" ikke længere
 * ét spørgsmål. Før gik ENHVER promovering gennem seniortruppens division-cap
 * (`squad_limits.max`), og det er forkert på begge ledder for en
 * junior → u23-overgang:
 *
 *   • FALSK BLOKERING — `getTeamMarketState` tæller kun seniorryttere
 *     (akademiryttere tæller ALDRIG mod 30-cappen, GAME_INVARIANTS). Et hold
 *     med fuld seniortrup ville derfor få blokeret en flytning der slet ikke
 *     rører seniortruppen.
 *   • MANGLENDE LOFT — U23-loftet (SQUAD_CAPS.u23 = 12) blev ikke tjekket, så
 *     den 13. U23-rytter kunne glide ind.
 *
 * Senior beholder division-cappen uændret; ungdomstrupperne bruger SQUAD_CAPS.
 *
 * @param {any} supabase
 * @param {{teamId?:string, targetSquad?:string, getMarketState?:Function, countSquad?:Function}} [args]
 * @returns {Promise<boolean>}
 */
export async function hasRoomInTargetSquad(supabase, {
  teamId, targetSquad, getMarketState = getTeamMarketState, countSquad = countSquadMembers,
} = {}) {
  if (isYouthSquad(targetSquad)) {
    const occupied = await countSquad(supabase, { teamId, squad: targetSquad });
    return !wouldExceedSquadCap({ squad: targetSquad, currentCount: occupied });
  }
  const state = await getMarketState(supabase, teamId);
  const cap = state?.squad_limits?.max ?? 30;
  const future = state?.future_count ?? state?.rider_count ?? 0;
  return future + 1 <= cap;
}

/**
 * Deadline for override-vinduet ud fra et tidspunkt. Ét sted, så season-
 * transitionen og det løbende sweep (missedGraduateSweep.js) ikke kan give to
 * forskellige vinduer for præcis samme hændelse.
 *
 * @param {Date} now
 * @returns {string} ISO-timestamp
 */
export function graduationDeadlineFrom(now = new Date()) {
  return new Date(now.getTime() + GRADUATION.DEADLINE_DAYS * 86_400_000).toISOString();
}

// UNIQUE(rider_id, season_id) er selve idempotens-garantien. Siden #5133 kan TO
// stier oprette rækken (season-transitionen og det løbende sweep), og de kan i
// princippet ramme samme rytter i samme sekund. Den tabende insert får 23505 —
// det er "en anden nåede det først", ikke en fejl der skal vælte en cron.
function isUniqueViolation(error) {
  return error?.code === "23505" || /duplicate key value/i.test(error?.message || "");
}

/**
 * Åbn ÉT override-vindue: pending grad-række + notifikation til manageren.
 *
 * SSOT for "hvad sker der når en akademirytter er vokset ud". Både
 * detectGraduates (sæson-transition) og runMissedGraduateSweep (#5133's
 * løbende redningssti) går gennem den, så række-felter, deadline og copy ikke
 * kan divergere mellem de to opdagelses-veje.
 *
 * #4619: rækken bærer nu HVILKEN overgang det er (`from_squad`/`to_squad`).
 * Med tre trupper findes der to (junior → u23 ved sæsonalder 19, u23 → senior
 * ved 23), og Graduation Day skal kunne vise forskellen. Felterne er nullable i
 * skemaet, så en kalder der endnu ikke kender truppen (ældre sti, eller en rytter
 * uden fødselsdato) stadig kan åbne et vindue — vi gætter dem ikke.
 *
 * @param {any} supabase
 * @param {{rider?:any, seasonId?:string, deadline?:string, transition?:{from:string,to:string}|null, notify?:Function}} [args]
 * @returns {Promise<"created"|"duplicate">}
 */
export async function openGraduationWindow(supabase, { rider, seasonId, deadline, transition = null, notify = notifyTeamOwner } = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  if (!rider?.id || !rider?.team_id) throw new Error("openGraduationWindow: rider med id + team_id required");
  if (!seasonId || !deadline) throw new Error("openGraduationWindow: seasonId + deadline required");

  const { error } = await supabase.from("academy_graduation").insert({
    team_id: rider.team_id, rider_id: rider.id, season_id: seasonId, status: "pending", deadline,
    from_squad: transition?.from ?? null,
    to_squad: transition?.to ?? null,
  });
  if (error) {
    if (isUniqueViolation(error)) return "duplicate";
    throw new Error(`openGraduationWindow insert (${rider.id}): ${error.message}`);
  }

  await notifyGraduationReady(supabase, { rider, notify });
  return "created";
}

/**
 * Byg "graduerings-valget venter"-notifikationen. ÉN kilde til type, koder og
 * fallback-tekst, så vinduets åbning og #5133's efter-levering ikke kan sende
 * to forskellige beskeder om den samme hændelse.
 *
 * `name` hører til i messageParams, ikke titleParams: titlen har ingen
 * placeholder, mens beskeden ER "{name} has aged out ...". Før #5133's review
 * stod navnet i titleParams, og de to koder fandtes slet ikke i
 * backendMessages — i praksis fik hver manager derfor den rå EN-fallback,
 * også med users.language = 'da'.
 */
export function buildGraduationReadyNotification({ rider }) {
  const name = `${rider.firstname} ${rider.lastname}`;
  return {
    type: GRADUATION_READY_TYPE,
    relatedId: rider.id,
    ...buildKeyedNotification({
      titleCode: "notif.academyGraduationReady.title",
      messageCode: "notif.academyGraduationReady.message",
      messageParams: { name },
      metadata: { riderId: rider.id },
    }),
  };
}

/**
 * Send notifikationen om det åbne graduerings-valg til holdets manager.
 *
 * Bruges både af openGraduationWindow og af missedGraduateSweep's
 * efter-levering. AI-hold (teams.user_id = null) svarer
 * {delivered:false, reason:"missing_user"} og er IKKE en fejl — rækken skal
 * stadig findes, så det natlige sweep kan auto-resolvere den.
 */
export async function notifyGraduationReady(supabase, { rider, notify = notifyTeamOwner, now = undefined } = {}) {
  const payload = buildGraduationReadyNotification({ rider });
  return notify({ supabase, teamId: rider.team_id, ...payload, ...(now ? { now } : {}) });
}

/**
 * Opret pending-graduerings-rows for akademiryttere der har passeret 21 i den
 * aktive (ny) sæson. Idempotent: rytter med eksisterende grad-row for season
 * skippes. deadline = now + GRADUATION.DEADLINE_DAYS. Kaldes i season-transition.
 *
 * #5133: rytter-prædikatet er nu identisk med vagtens
 * (stuckAcademyGraduates.findStuckAcademyGraduates) på alders- OG ejerskabs-
 * leddet — se academyGraduationPredicate.test.js, der låser dem sammen.
 * `team_id IS NOT NULL` var den ENE reelle divergens: academy_graduation.team_id
 * er NOT NULL i skemaet, så en strandet akademi-fri-agent (invariant D, #2257)
 * ville få sin insert afvist, kaste, og afbryde HELE resten af batchen — hver
 * rytter efter ham i id-orden mistede lydløst sit override-vindue. Vagten har
 * altid ekskluderet den klasse; detektionen gør det nu også.
 *
 * #4619 — TO OVERGANGE. Før fandtes én (akademi → senior ved 22). Nu findes
 * junior → u23 (sæsonalder 19) og u23 → senior (sæsonalder 23), og rytterens
 * nuværende trup afgør hvilken. Truppen læses via `effectiveSquad`, IKKE direkte
 * fra `riders.squad`: mellem migrationen og backfill'en står alle rækker på
 * kolonnens DEFAULT ('senior'), og et direkte opslag ville derfor tavst holde op
 * med at finde nogen som helst i det vindue. Prædikatet er `transitionForRider`
 * fra backend/lib/squads.js — samme funktion backfill-scriptet bruger.
 *
 * @returns {Promise<{dryRun:boolean, graduates:number}>}
 */
export async function detectGraduates(supabase, { seasonId, seasonNumber, now = new Date(), dryRun = false, notify = notifyTeamOwner } = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  if (!seasonId || !Number.isFinite(seasonNumber)) throw new Error("detectGraduates: seasonId + seasonNumber required");

  // schema-columns-ok: riders.squad tilfoejes af database/2026-09-15-4619-riders-squad.sql
  // i SAMME PR (#4619); auto-migrate.yml applier den ved merge, hvorefter
  // schema-snapshot.json opdateres. Snapshotten kan ikke kende kolonnen foer da.
  const academy = await fetchAllRows(() =>
    supabase.from("riders")
      .select("id, team_id, firstname, lastname, birthdate, squad, is_academy")
      .eq("is_academy", true).eq("is_retired", false)
      .not("team_id", "is", null)
      .order("id"));

  const existing = await fetchAllRows(() =>
    supabase.from("academy_graduation").select("rider_id").eq("season_id", seasonId).order("rider_id"));
  const alreadyRowed = new Set(existing.map((r) => r.rider_id));

  const deadline = graduationDeadlineFrom(now);
  let graduates = 0;
  for (const r of academy) {
    if (alreadyRowed.has(r.id)) continue;
    const age = ageForSeason(r.birthdate, seasonNumber);
    const transition = transitionForRider({ squad: effectiveSquad(r, age), seasonAge: age });
    if (!transition) continue;
    if (dryRun) { graduates++; continue; }

    const outcome = await openGraduationWindow(supabase, { rider: r, seasonId, deadline, transition, notify });
    if (outcome === "created") graduates++;
  }
  return { dryRun, graduates };
}

/**
 * Udfør ét graduerings-udfald. action ∈ promote|sell|release.
 *
 * - promote: is_academy=false. #1309-kontrakt-invariant (#2881): kun en reelt
 *   kontraktløs rytter får en ny standard-kontrakt via contractOnAcquirePatch —
 *   en akademirytter der graduerer beholder næsten altid sin eksisterende
 *   kontrakt (arvet fra intake eller et tidligere akademi-ophold) UÆNDRET.
 *   Kræver ledig senior-plads (division-cap).
 * - sell:    opret senior-auktion (seller=hold, is_youth=false). Rytteren forbliver
 *   is_academy=true (uden for cap) indtil auktions-finalization afgør udfaldet.
 * - release: team_id=NULL, is_academy=false, salary/contract_length/
 *   contract_end_season=NULL (fri agent — #1309: kontrakter kun på ejede
 *   ryttere, ellers "arver" et senere erhvervelses-kald fejlagtigt akademi-
 *   kontrakten via contractOnAcquirePatch).
 *   #9258: kører han et etapeløb lige nu, venter frigivelsen til løbet er slut
 *   ('release_deferred'). Venter han allerede på en frigivelse, giver enhver action
 *   det samme svar, og er han solgt og parkeret, springes han over. I alle tre
 *   tilfælde lukkes grad-rækken uden besked.
 *
 * @throws 'invalid_action' | 'not_pending' | 'rider_not_found' | 'squad_cap_violation'
 */
export async function resolveGraduation(supabase, {
  teamId, riderId, action, seasonNumber, now = new Date(),
  getMarketState = getTeamMarketState, countSquad = countSquadMembers, auctionConfig, notify = notifyTeamOwner,
  clearEntriesOutsideSquad = clearOffSquadEntriesSafe,
} = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  if (!VALID_ACTIONS.has(action)) throw new Error("invalid_action");

  // #2997-intentionen (fejl må ikke blive til sentinel-kast) bor i helperen:
  // findPendingGraduation kaster med ægte årsag ved læsefejl.
  const grad = await findPendingGraduation(supabase, { teamId, riderId });
  if (!grad) throw new Error("not_pending");

  const { data: rider, error: riderError } = await supabase.from("riders")
    .select("id, team_id, pending_team_id, firstname, lastname, base_value, prize_earnings_bonus, current_production_value, market_value, salary, contract_length, contract_end_season")
    .eq("id", riderId).maybeSingle();
  if (riderError) throw new Error(`resolveGraduation rider lookup: ${riderError.message}`);
  if (!rider) throw new Error("rider_not_found");

  // #7488: rytteren er forlængst væk fra holdet (frigivet ved kontraktudløb,
  // pensionering osv.), men grad-rækken stod stadig 'pending'. Uden denne vagt
  // satte release/promote/sell is_academy=true bag på en rytter uden hold.
  // Samme not_on_team-vagt som søsterfunktionerne; rækken lukkes lydløst.
  if (rider.team_id !== teamId) {
    await closeGraduationSilently(supabase, { gradId: grad.id, now });
    return { riderId, action: "skipped", reason: "not_on_team" };
  }
  // #9258: han er allerede solgt og skifter hold efter løbet; handlen leveres.
  if (rider.pending_team_id) {
    await closeGraduationSilently(supabase, { gradId: grad.id, now, status: "sold" });
    return { riderId, action: "skipped", reason: "sold_awaiting_delivery" };
  }
  if (await getPendingReleaseForRider(supabase, riderId)) {
    await closeGraduationSilently(supabase, { gradId: grad.id, now });
    return { riderId, action: "release_deferred", reason: "pending_release" };
  }

  if (action === "promote") {
    // #4619: loftet er MÅL-truppens, ikke altid seniortruppens — se
    // hasRoomInTargetSquad for hvorfor den gamle enkelt-gate var forkert begge
    // veje ved en junior → u23-overgang.
    const targetSquad = grad?.to_squad ?? "senior";
    const room = await hasRoomInTargetSquad(supabase, { teamId, targetSquad, getMarketState, countSquad });
    if (!room) throw new Error("squad_cap_violation");

    // #2881/#1309: samme gate som academyTransfer.js promote() + al anden
    // erhvervelse — kun en rytter der reelt er kontraktløs (salary/end_season
    // == null, fx den sjældne healing-case) får en frisk standard-kontrakt.
    // En akademirytter der graduerer HAR næsten altid allerede en gyldig
    // kontrakt (fra intake eller et tidligere demote()-ophold) — den arves
    // UÆNDRET, regenerér ALDRIG (spec-beslutning 3 handlede om HVILKEN
    // løn-formel der bruges til en NY kontrakt, ikke om ubetinget overskrivning).
    const contractPatch = contractOnAcquirePatch(rider, seasonNumber);
    const { error } = await supabase.from("riders").update({
      ...graduationSquadPatch(grad),
      ...contractPatch,
    }).eq("id", riderId);
    if (error) throw new Error(`resolveGraduation promote update: ${error.message}`);
    await notifyIfContractExpiresThisSeason({
      supabase, teamId, seasonNumber, now, notify,
      rider: { ...rider, ...contractPatch, ...graduationSquadPatch(grad) },
    });
    // #5903: en graduate auto-udtaget i den GAMLE trups kommende løb (28/9:
    // junior → U23 efter autofyldet) må ikke blive stående dér. Samme regel som
    // moveRider() (#5843); kaster aldrig.
    await clearEntriesOutsideSquad(supabase, { riderId, squad: targetSquad, label: "graduation_promote" });
    await finishGraduation(supabase, { gradId: grad.id, status: "promoted", teamId, rider, now, action, notify });
    const salary = contractPatch.salary ?? rider.salary;
    return { riderId, action: "promoted", salary };
  }

  if (action === "sell") {
    const created = await createGraduateAuction(supabase, { teamId, rider, now, auctionConfig });
    // #4004: beregnede sluttid krydser sæson-transitionen — SPRING oprettelsen
    // over i dette kald i stedet for at oprette en auktion der ville sælge
    // rytteren på tal der flytter sig under salget. Grad-rækken forbliver
    // 'pending' (finishGraduation kaldes IKKE), så et senere kald (næste
    // sweep-run, eller manageren der prøver "sell" igen) opretter auktionen
    // naturligt, når sluttiden ikke længere krydser grænsen. Ingen
    // afvisnings-fejl, ingen kø — se createGraduateAuction.
    if (!created) return { riderId, action: "sell_deferred_season_boundary" };
    await finishGraduation(supabase, { gradId: grad.id, status: "sold", teamId, rider, now, action, notify });
    return { riderId, action: "sold" };
  }

  if (await deferReleaseWhileRacing(supabase, { teamId, riderId, now })) {
    await closeGraduationSilently(supabase, { gradId: grad.id, now });
    return { riderId, action: "release_deferred", reason: "in_stage_race" };
  }

  // release: fri agent — kontrakter kun på ejede ryttere (#1309), så salary/
  // contract_length/contract_end_season nulles her, samme mønster som
  // contractExpiryRelease.js/retirementRelease.js. Uden dette ville rytteren
  // stå som fri agent med en IKKE-null akademi-kontrakt, og et senere
  // contractOnAcquirePatch-kald (auktion/transfer) ville fejlagtigt "arve" den
  // stale kontrakt i stedet for at give en frisk (#2881-følgefund).
  const { error } = await supabase.from("riders")
    .update({
      team_id: null, squad: "senior", is_academy: false,
      salary: null, contract_length: null, contract_end_season: null,
    }).eq("id", riderId);
  if (error) throw new Error(`resolveGraduation release update: ${error.message}`);
  // #1906 defense-in-depth: ryd rytterens fremtidige race_entries så de ikke hænger ved som ghost.
  await clearFutureRaceEntriesSafe({ supabase, riderId, label: "academy_release" });
  // #7284: rytteren har forladt holdet, saa et aabent transfer_listing maa ikke staa tilbage.
  await closeListingsBestEffort(supabase, riderId);
  await finishGraduation(supabase, { gradId: grad.id, status: "released", teamId, rider, now, action, notify });
  return { riderId, action: "released" };
}

/**
 * #9258: kører rytteren et etapeløb lige nu, lægges frigivelsen i
 * pending_rider_releases og udføres, når løbet er slut. Kaster, hvis løbene ikke kan
 * læses; intet er da rørt. Holdets besked sendes først, når han faktisk går.
 * @param {any} supabase
 * @param {{ teamId: string, riderId: string, now: Date }} args
 * @returns {Promise<boolean>} true = frigiv ham ikke nu.
 */
async function deferReleaseWhileRacing(supabase, { teamId, riderId, now }) {
  const raceId = (await getActiveStageRaceByRider(supabase, [riderId])).get(riderId);
  if (raceId === undefined) return false;
  // Svaret er ligegyldigt her: blev han solgt imens, leveres handlen, og heller ikke da
  // må han frigives nu.
  await deferSystemReleaseUntilRaceEnds(supabase, { riderId, teamId, raceId, now, keepAgreedDeal: true });
  return true;
}

// #7284: luk rytterens aabne transfer_listings efter en release. Rytteren er allerede
// frigivet paa dette tidspunkt, og et retry rammer ownership-guarden, saa en fejl her maa
// IKKE springe grad-bogfoeringen/notifikationen over. Fejlen sendes til Sentry; de
// eventuelt tilbageblevne raekker ryddes af scripts/7284-withdraw-orphan-listings.mjs.
async function closeListingsBestEffort(supabase, riderId) {
  try {
    await closeTransferListingsForRiders(supabase, [riderId], "withdrawn");
  } catch (err) {
    captureException(new Error(`academy release close listings (${riderId}): ${err instanceof Error ? err.message : String(err)}`));
  }
}

/**
 * Soft default: promover hvis ledig plads OG holdet ikke er i gæld → ellers sælg.
 * Manuel promovering (via ruten) har ingen gælds-guard — det er spillerens valg;
 * kun AUTO-defaulten er konservativ (lægger ikke løn-byrde på et hold i minus).
 * Usolgt salg → free agent håndteres i auktions-finalization.
 */
export async function defaultResolveGraduate(supabase, {
  teamId, riderId, seasonNumber, now = new Date(),
  getMarketState = getTeamMarketState, countSquad = countSquadMembers, auctionConfig, notify = notifyTeamOwner,
  isPendingEnabled = isPromotionPendingEnabled,
} = {}) {
  // #4619: "er der plads" måles mod MÅL-truppen (samme gate som
  // resolveGraduation's promote-gren bruger), ikke ubetinget mod seniortruppen.
  // Ellers ville et hold med fuld seniortrup få SOLGT sine junior-graduates i
  // stedet for at flytte dem op i en halvtom U23-trup.
  const grad = await findPendingGraduation(supabase, { teamId, riderId });
  // #9258: han forlader holdet efter løbet; hverken oprykning, salg eller venteliste.
  if (grad && await getPendingReleaseForRider(supabase, riderId)) {
    await closeGraduationSilently(supabase, { gradId: grad.id, now });
    return { riderId, action: "release_deferred", reason: "pending_release" };
  }
  const targetSquad = grad?.to_squad ?? "senior";
  const state = await getMarketState(supabase, teamId);
  const balance = Number(state?.balance ?? 0);
  const room = await hasRoomInTargetSquad(supabase, { teamId, targetSquad, getMarketState, countSquad });

  // #6710: fuld mål-trup → "afventer oprykning" i stedet for salg. Kun pladsen
  // ændrer udfaldet: plads + negativ saldo sælger stadig, som før. Flaget læses
  // kun når der IKKE er plads, så flag off koster intet ekstra opslag på den
  // almindelige sti.
  const pendingInstead = async () => grad
    && await isPendingEnabled(supabase)
    && await markPromotionPending(supabase, { teamId, riderId, targetSquad, grad, now, notify });
  if (!room) {
    const pending = await pendingInstead();
    if (pending) return pending;
  }

  const action = room && balance >= 0 ? "promote" : "sell";
  try {
    return await resolveGraduation(supabase, { teamId, riderId, action, seasonNumber, now, getMarketState, countSquad, auctionConfig, notify });
  } catch (err) {
    if (action === "promote") {
      // #6710: pladsen forsvandt mellem tjek og skriv → vent i stedet for at sælge.
      if (err?.message === "squad_cap_violation") {
        const pending = await pendingInstead();
        if (pending) return pending;
      }
      return await resolveGraduation(supabase, { teamId, riderId, action: "sell", seasonNumber, now, getMarketState, countSquad, auctionConfig, notify });
    }
    throw err;
  }
}

/**
 * #4495 — SIDSTE led i udgangen for en graduate-auktion der sluttede UDEN bud.
 *
 * Kontrakten har hele tiden staaet i createGraduateAuction's docblok: rytteren
 * forbliver `is_academy=true` (uden for cap) indtil auktions-finalization
 * saetter `is_academy=false` ved salg / **fri agent ved ingen bud**. Den anden
 * halvdel fandtes bare aldrig i koden: `graduatePatch` i auctionFinalization.js
 * saettes KUN paa vinder-stien, saa en auktion uden bud lukkede som 'completed'
 * uden at nogen roerte rytteren — han blev liggende hos saelgeren med
 * `is_academy=true`, mens grad-raekken allerede var stemplet 'sold'. Ingen sti
 * tilbage: hverken solgt, promoveret, sluppet eller fri agent (#4495, #4484).
 *
 * EJER-BESLUTNING 6/9: slip er IKKE laengere det foerste svar paa "ingen bud".
 * "Kan han ikke automatisk rykkes op paa seniorholdet, naar han ikke kan vaere
 * paa ungdomsholdet mere?" — jo. Kalderen er nu `resolveUnsoldGraduate`
 * nedenfor, som foerst proever oprykning med et FRISKT plads+raad-tjek og kun
 * lander her hvis truppen er fuld eller saldoen negativ. Denne funktion ejer
 * altsaa udelukkende slip-leddet (YOUTH_RULES §2.2's tredje led). Samme felter
 * som resolveGraduation's release-gren, af samme #1309-grund (kontrakter kun
 * paa ejede ryttere — ellers "arver" et senere erhvervelses-kald fejlagtigt
 * akademi-kontrakten via contractOnAcquirePatch).
 *
 * IDEMPOTENT + GENKOERBAR: opdateringen er conditional (id + team_id +
 * is_academy=true), saa et gentaget kald — cron-retry, reparations-script der
 * koeres to gange, eller en rytter der imens er kommet videre ad en anden sti —
 * rammer 0 raekker og rapporterer `released:false` i stedet for at flytte en
 * rytter der ikke laengere er fanget.
 *
 * #9258: kører han et etapeløb lige nu, venter frigivelsen til løbet er slut
 * (`released:false, deferred:true`). Grad-raekken rettes til 'released' med det samme, saa
 * ingen anden sti tager ham imens; beskeden sendes, naar han faktisk gaar.
 *
 * @param {any} supabase
 * @param {{teamId:string, riderId?:string, rider?:any, now?:Date, notify?:Function}} args
 * @returns {Promise<{released:boolean, riderId:string, deferred?:boolean, reason?:string}>}
 */
export async function releaseUnsoldGraduate(supabase, {
  teamId, riderId, rider = null, now = new Date(), notify = notifyTeamOwner,
} = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  const id = riderId ?? rider?.id;
  if (!teamId || !id) throw new Error("releaseUnsoldGraduate: teamId + riderId required");

  let target = rider;
  if (!target) {
    const { data, error } = await supabase.from("riders")
      .select("id, team_id, pending_team_id, is_academy, firstname, lastname")
      .eq("id", id).maybeSingle();
    if (error) throw new Error(`releaseUnsoldGraduate rider lookup: ${error.message}`);
    target = data;
  }
  if (!target) return { released: false, riderId: id, reason: "rider_not_found" };
  if (target.is_academy !== true) return { released: false, riderId: id, reason: "not_academy" };
  if (target.team_id !== teamId) return { released: false, riderId: id, reason: "not_on_team" };
  if (target.pending_team_id) return { released: false, riderId: id, reason: "sold_awaiting_delivery" };

  if (await deferReleaseWhileRacing(supabase, { teamId, riderId: id, now })) {
    await restampSoldGraduation(supabase, { teamId, riderId: id, now, status: "released" });
    return { released: false, deferred: true, riderId: id, reason: "in_stage_race" };
  }

  const { data: updated, error } = await supabase.from("riders")
    .update({
      team_id: null, squad: "senior", is_academy: false,
      salary: null, contract_length: null, contract_end_season: null,
    })
    .eq("id", id).eq("team_id", teamId).eq("is_academy", true)
    .select("id");
  // #9258: loebet sluttede lige nu, men hans ventende frigivelse er ikke udfoert endnu.
  if (isPendingReleaseGuardError(error)) return { released: false, deferred: true, riderId: id, reason: "pending_release" };
  if (error) throw new Error(`releaseUnsoldGraduate update: ${error.message}`);
  if ((updated ?? []).length === 0) return { released: false, riderId: id, reason: "already_resolved" };

  // #1906 defense-in-depth: samme oprydning som release-grenen — rytteren har
  // forladt holdet, saa hans fremtidige race_entries maa ikke haenge ved.
  await clearFutureRaceEntriesSafe({ supabase, riderId: id, label: "academy_unsold_graduate" });
  // #7284: samme som release-grenen, luk rytterens aabne transfer_listings.
  await closeListingsBestEffort(supabase, id);

  // Grad-raekken blev stemplet 'sold' i det oejeblik auktionen blev OPRETTET,
  // ikke da den blev afgjort (#4495 punkt 2). Salget skete aldrig, saa raekken
  // rettes til det der faktisk skete. Best-effort: en fejl her maa ikke rulle
  // en gennemfoert frigivelse tilbage — rytteren er allerede ude af akademiet.
  await restampSoldGraduation(supabase, { teamId, riderId: id, now, status: "released" });

  await notify({
    supabase, teamId, type: "academy_graduated", relatedId: id,
    title: "Academy graduate released",
    message: `${target.firstname} ${target.lastname} drew no bids and left your academy as a free agent.`,
    metadata: {
      titleCode: "notif.academyGraduated.unsoldTitle",
      messageCode: "notif.academyGraduated.unsold",
      titleParams: { name: `${target.firstname} ${target.lastname}` },
      messageParams: { name: `${target.firstname} ${target.lastname}` },
    },
  });

  return { released: true, riderId: id };
}

/**
 * @typedef {{id:string, team_id:string|null, is_academy:boolean, firstname:string|null, lastname:string|null,
 * current_production_value:number|null, salary:number|null, contract_length:number|null, contract_end_season:number|null}} PromotionRider
 */
/**
 * #4495 (reparation, 5/9) — fuldfør en promovering der blev haengende: en
 * akademirytter med en AFSLUTTET 'promoted' grad-raekke, hvor is_academy=false-
 * flippet paa selve rytter-raekken af en eller anden grund aldrig naaede at ske
 * (grad-raekken og rytter-raekken kom ud af trit). SAMME felter og cap-tjek som
 * resolveGraduation's promote-gren ovenfor — ingen ny promoverings-
 * implementation, kun konditional og genkoerbar (samme moenster som
 * releaseUnsoldGraduate): rammer 0 raekker hvis rytteren imens er kommet videre
 * ad en anden sti. Roerer IKKE grad-raekken — den er allerede 'promoted'.
 *
 * @param {{notification?: {title:string, message:string, titleCode:string, messageCode:string}}} [args.notification]
 *   Overstyrer standard-teksten "was promoted to your senior squad". Kalderen
 *   resolveUnsoldGraduate bruger den, saa ejeren faar at vide HVORFOR
 *   oprykningen skete (ingen bud paa auktionen) — samme handling, anden historie.
 * @throws 'squad_cap_violation' hvis der ikke er plads i seniortruppen (samme
 *   fejl som resolveGraduation's promote-gren — ingen automatisk fallback her,
 *   det er en ejer-beslutning at traeffe paa reparations-listen, se scriptet).
 * @returns {Promise<{completed:boolean, riderId:string, reason?:string, salary?:number|null}>}
 */
export async function completeStuckPromotion(supabase, {
  teamId, riderId, rider = /** @type {PromotionRider|null} */ (null), seasonNumber,
  getMarketState = getTeamMarketState, notify = notifyTeamOwner, notification = null, now = new Date(),
  clearEntriesOutsideSquad = clearOffSquadEntriesSafe,
} = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  if (!teamId || !riderId || !Number.isFinite(seasonNumber)) {
    throw new Error("completeStuckPromotion: teamId + riderId + seasonNumber required");
  }

  let target = rider;
  if (!target) {
    const { data, error } = await supabase.from("riders")
      // current_production_value SKAL med: computeFrozenSalary prissaetter en
      // evt. NY kontrakt paa den, og uden kolonnen ville en reelt kontraktloes
      // graduate faa BASE_VALUE_FALLBACK-loennen i stedet for sin egen (samme
      // klasse fejl som #3620's manglende contract_end_season).
      .select("id, team_id, pending_team_id, is_academy, firstname, lastname, current_production_value, salary, contract_length, contract_end_season")
      .eq("id", riderId).maybeSingle();
    if (error) throw new Error(`completeStuckPromotion rider lookup: ${error.message}`);
    target = data;
  }
  if (!target) return { completed: false, riderId, reason: "rider_not_found" };
  if (target.is_academy !== true) return { completed: false, riderId, reason: "not_academy" };
  if (target.team_id !== teamId) return { completed: false, riderId, reason: "not_on_team" };

  const state = await getMarketState(supabase, teamId);
  const cap = state?.squad_limits?.max ?? 30;
  const future = state?.future_count ?? state?.rider_count ?? 0;
  if (future + 1 > cap) throw new Error("squad_cap_violation");

  const contractPatch = contractOnAcquirePatch(target, seasonNumber);
  const { data: updated, error } = await supabase.from("riders")
    .update({ squad: "senior", is_academy: false, ...contractPatch })
    .eq("id", riderId).eq("team_id", teamId).eq("is_academy", true)
    .select("id");
  // #9258: han venter paa sin frigivelse efter et etapeloeb; databasens vagt holder truppen fast.
  if (isPendingReleaseGuardError(error)) return { completed: false, riderId, reason: "pending_release" };
  if (error) throw new Error(`completeStuckPromotion update: ${error.message}`);
  if ((updated ?? []).length === 0) return { completed: false, riderId, reason: "already_resolved" };
  await notifyIfContractExpiresThisSeason({
    supabase, teamId, seasonNumber, now, notify,
    rider: { ...target, ...contractPatch, squad: "senior", is_academy: false },
  });
  // #5903: rytteren er nu senior; hans kommende ungdomsløb ryddes (kaster aldrig).
  await clearEntriesOutsideSquad(supabase, { riderId, squad: "senior", label: "graduation_stuck_promotion" });

  const name = `${target.firstname} ${target.lastname}`;
  await notify({
    supabase, teamId, type: "academy_graduated", relatedId: riderId,
    title: notification?.title ?? "Academy graduate resolved",
    message: notification?.message ?? `${name} was promoted to your senior squad.`,
    metadata: {
      titleCode: notification?.titleCode ?? "notif.academyGraduated.title",
      messageCode: notification?.messageCode ?? "notif.academyGraduated.promote",
      titleParams: { name },
      messageParams: { name },
    },
  });

  return { completed: true, riderId, salary: contractPatch.salary ?? target.salary };
}

/**
 * #4495 (ejer-aendring 6/9) — HELE udgangen for en graduate-auktion der sluttede
 * UDEN bud: **oprykning foerst, slip kun hvis oprykning ikke kan lade sig goere.**
 *
 * Ejerens ord: "Kan han ikke automatisk rykkes op paa seniorholdet, naar han
 * ikke kan vaere paa ungdomsholdet mere?" Rytteren er hentet til akademiet af
 * manageren selv og er blot vokset ud af det — at smide ham gratis paa
 * fri-agent-markedet fordi ingen bood paa ham er den forkerte default.
 *
 * Kaeden (samme raekkefoelge og samme kriterier som YOUTH_RULES §2.2 og
 * defaultResolveGraduate):
 *   1. FRISKT plads+raad-tjek paa skrivetidspunktet — plads i seniortruppen
 *      (future_count + 1 <= squad_limits.max) OG ikke-negativ saldo. Bestaaet →
 *      completeStuckPromotion, dvs. PRAECIS samme felter, samme cap-tjek og
 *      samme contractOnAcquirePatch som resolveGraduation's promote-gren.
 *      Tjekket tages HER og ikke fra auktionens oprettelses-tidspunkt: der kan
 *      vaere gaaet dage, og truppen/saldoen kan have flyttet sig.
 *   2. Ellers (fuld trup / negativ saldo / squad_cap_violation i racet mellem
 *      tjek og skriv) → releaseUnsoldGraduate, fri agent.
 *
 * Grad-raekken blev stemplet 'sold' da auktionen blev OPRETTET. Salget skete
 * aldrig, saa den restemples til det der faktisk skete: 'promoted' her,
 * 'released' inde i releaseUnsoldGraduate.
 *
 * IDEMPOTENT + GENKOERBAR som resten af #4495: begge udgange er conditional
 * (`.eq("is_academy", true)`), saa en cron-retry eller en anden sti der naaede
 * frem foerst rammer 0 raekker og rapporteres som `skipped/already_resolved` i
 * stedet for at flytte en rytter der ikke laengere er fanget.
 *
 * #6710: med promotion_pending_enabled on kan udfaldet også være 'pending'.
 *
 * @returns {Promise<{riderId:string, action:'promoted'|'released'|'release_deferred'|'skipped'|'pending', reason?:string, salary?:number}>}
 */
export async function resolveUnsoldGraduate(supabase, {
  teamId, riderId, rider = null, seasonNumber, now = new Date(),
  getMarketState = getTeamMarketState, notify = notifyTeamOwner,
  isPendingEnabled = isPromotionPendingEnabled,
} = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  const id = riderId ?? rider?.id;
  if (!teamId || !id) throw new Error("resolveUnsoldGraduate: teamId + riderId required");

  let target = rider;
  if (!target) {
    const { data, error } = await supabase.from("riders")
      .select("id, team_id, pending_team_id, is_academy, firstname, lastname, current_production_value, salary, contract_length, contract_end_season")
      .eq("id", id).maybeSingle();
    if (error) throw new Error(`resolveUnsoldGraduate rider lookup: ${error.message}`);
    target = data;
  }
  if (!target) return { riderId: id, action: "skipped", reason: "rider_not_found" };
  if (target.is_academy !== true) return { riderId: id, action: "skipped", reason: "not_academy" };
  if (target.team_id !== teamId) return { riderId: id, action: "skipped", reason: "not_on_team" };
  if (await getPendingReleaseForRider(supabase, id)) { // #9258
    await restampSoldGraduation(supabase, { teamId, riderId: id, now, status: "released" });
    return { riderId: id, action: "release_deferred", reason: "pending_release" };
  }

  // Oprykning kraever en saeson at datere en evt. NY kontrakt efter
  // (contractOnAcquirePatch). Mangler den, springes led 1 over i stedet for at
  // gaette en saeson og skrive et forkert contract_end_season — slip er stadig
  // en gyldig, dokumenteret udgang.
  if (Number.isFinite(seasonNumber)) {
    const state = await getMarketState(supabase, teamId);
    const cap = state?.squad_limits?.max ?? 30;
    const future = state?.future_count ?? state?.rider_count ?? 0;
    const balance = Number(state?.balance ?? 0);
    let noRoom = future + 1 > cap;

    if (!noRoom && balance >= 0) {
      const name = `${target.firstname} ${target.lastname}`;
      try {
        const res = await completeStuckPromotion(supabase, {
          teamId, riderId: id, rider: target, seasonNumber, getMarketState, notify, now,
          notification: {
            title: "Academy graduate promoted",
            message: `${name} drew no bids, so he moves up to your senior squad.`,
            titleCode: "notif.academyGraduated.unsoldPromotedTitle",
            messageCode: "notif.academyGraduated.unsoldPromoted",
          },
        });
        if (res.completed) {
          await restampSoldGraduation(supabase, { teamId, riderId: id, now, status: "promoted" });
          return { riderId: id, action: "promoted", salary: res.salary };
        }
        // Rytteren kom videre ad en anden sti mellem laesning og skrivning —
        // slip ham IKKE bagefter, han er ikke laengere fanget.
        return { riderId: id, action: "skipped", reason: res.reason };
      } catch (err) {
        if (err.message !== "squad_cap_violation") throw err;
        // Racet mellem tjek og skriv (en anden handling tog pladsen imens) —
        // fald igennem til slip, samme fallback som defaultResolveGraduate.
        noRoom = true;
      }
    }

    // #6710: en usolgt auktion slipper aldrig rytteren PGA. PLADS. Med flaget on
    // venter han i sin trup på en senior-plads (samme mål som oprykningen ovenfor
    // bruger). Plads + negativ saldo slipper stadig, som før.
    if (noRoom && await isPendingEnabled(supabase)) {
      const res = await markPromotionPending(supabase, {
        teamId, riderId: id, targetSquad: "senior", gradStatusFrom: "sold", now, notify,
      });
      return res.action === "pending"
        ? { riderId: id, action: "pending" }
        : { riderId: id, action: "skipped", reason: res.reason };
    }
  }

  const released = await releaseUnsoldGraduate(supabase, { teamId, riderId: id, rider: target, now, notify });
  if (released.released) return { riderId: id, action: "released" };
  return { riderId: id, action: released.deferred ? "release_deferred" : "skipped", reason: released.reason };
}

/**
 * #4495 (reparation, 5/9) — default-kaeden (YOUTH_RULES §2.2: promovér → saelg
 * → slip) for en akademirytter der ALDRIG fik et graduerings-vindue, dvs. ingen
 * academy_graduation-raekke overhovedet findes for ham. Der er ingen pending
 * raekke at resolve'e imod (resolveGraduation kraever én), saa denne funktion
 * orkestrerer de samme byggeklodser direkte: completeStuckPromotion, den
 * eksporterede createGraduateAuction og releaseUnsoldGraduate — INGEN ny
 * promoverings-, salgs- eller frigivelses-logik.
 *
 * Samme plads+raad-betingelse som defaultResolveGraduate: plads i seniortruppen
 * OG ikke-negativ saldo giver promovér, ellers forsoeges salg. Findes der ikke
 * plads (squad_cap_violation), eller er den beregnede auktions-sluttid ramt af
 * #4004's saeson-transitions-graense (createGraduateAuction returnerer false),
 * er sidste led i kaeden slip — samme udgang som en usolgt graduate-auktion.
 *
 * @returns {Promise<{riderId:string, action:'promoted'|'sold'|'released'|'release_deferred'|'skipped', reason?:string, salary?:number}>}
 */
export async function resolveNeverGraduated(supabase, {
  teamId, riderId, rider = null, seasonNumber, now = new Date(),
  getMarketState = getTeamMarketState, auctionConfig, notify = notifyTeamOwner,
} = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  if (!teamId || !riderId) throw new Error("resolveNeverGraduated: teamId + riderId required");

  let target = rider;
  if (!target) {
    const { data, error } = await supabase.from("riders")
      .select("id, team_id, pending_team_id, is_academy, firstname, lastname, base_value, prize_earnings_bonus, current_production_value, market_value, salary, contract_length, contract_end_season")
      .eq("id", riderId).maybeSingle();
    if (error) throw new Error(`resolveNeverGraduated rider lookup: ${error.message}`);
    target = data;
  }
  if (!target) return { riderId, action: "skipped", reason: "rider_not_found" };
  if (target.is_academy !== true || target.team_id !== teamId) {
    return { riderId, action: "skipped", reason: "already_resolved" };
  }
  if (await getPendingReleaseForRider(supabase, riderId)) return { riderId, action: "release_deferred", reason: "pending_release" }; // #9258

  const state = await getMarketState(supabase, teamId);
  const cap = state?.squad_limits?.max ?? 30;
  const future = state?.future_count ?? state?.rider_count ?? 0;
  const balance = Number(state?.balance ?? 0);
  const hasRoom = future + 1 <= cap;
  const canAfford = balance >= 0;

  if (hasRoom && canAfford) {
    try {
      const res = await completeStuckPromotion(supabase, { teamId, riderId, rider: target, seasonNumber, now, getMarketState, notify });
      if (res.completed) return { riderId, action: "promoted", salary: res.salary };
      return { riderId, action: "skipped", reason: res.reason };
    } catch (err) {
      if (err.message !== "squad_cap_violation") throw err;
      // Race mellem tjek og skriv (en anden handling brugte pladsen imens) —
      // proev saelg i stedet, samme fallback som defaultResolveGraduate.
    }
  }

  const created = await createGraduateAuction(supabase, { teamId, rider: target, now, auctionConfig });
  if (created) return { riderId, action: "sold" };

  // Saelg udskudt (#4004 saeson-transitions-graense) → slip, sidste led i kaeden.
  const released = await releaseUnsoldGraduate(supabase, { teamId, riderId, rider: target, now, notify });
  if (released.released) return { riderId, action: "released" };
  return { riderId, action: released.deferred ? "release_deferred" : "skipped", reason: released.reason };
}

// ─── interne helpers ──────────────────────────────────────────────────────────

// #4495: ret den 'sold'-stemplede grad-raekke til det der FAKTISK skete, naar
// salget aldrig blev til noget — 'released' hvis rytteren blev sluppet,
// 'promoted' hvis han i stedet blev rykket op paa seniorholdet (ejer 6/9).
// Nyeste raekke foerst — en rytter kan have grad-raekker i flere saesoner
// (UNIQUE(rider_id, season_id), #4484), og det er den seneste der hoerer til den
// netop afsluttede auktion. Best-effort som resolvePendingGraduationOnSale:
// log og fortsaet.
// #6710: `fromStatus` lader "Ryk op" rette en 'expired' (afventer oprykning)
// række til 'promoted' med samme best-effort-mønster.
/**
 * @param {any} supabase
 * @param {{teamId:string, riderId:string, now:Date, status:string, fromStatus?:string}} args
 */
export async function restampSoldGraduation(supabase, { teamId, riderId, now, status, fromStatus = "sold" }) {
  try {
    const { data, error } = await supabase.from("academy_graduation")
      .select("id")
      .eq("team_id", teamId).eq("rider_id", riderId).eq("status", fromStatus)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return;
    const { error: updErr } = await supabase.from("academy_graduation")
      .update({ status, resolved_at: now.toISOString() })
      .eq("id", data.id);
    if (updErr) throw new Error(updErr.message);
  } catch (err) {
    // best-effort: restemplingen er en BOGFOERINGS-rettelse, ikke selve
    // udgangen. Rytteren er paa dette tidspunkt allerede frigivet/promoveret
    // (conditional update bekraeftet), saa en fejl her maa ALDRIG kaste og rulle
    // det tilbage — den logges for synlighed og fanges naeste gang af
    // ownershipInvariantWatch invariant G. Samme moenster som
    // resolvePendingGraduationOnSale nedenfor.
    // CodeQL #376: vaerdier som argumenter, aldrig i format-strengen (%-tegn i data).
    console.error("restampSoldGraduation(%s) failed (%s):", status, riderId, err.message);
  }
}


// #7488: luk en 'pending' grad-række for en rytter der ikke længere ligger på holdet
// (#9258: eller som er solgt eller forlader det, når hans etapeløb er slut).
// Compare-and-set som finishGraduation, men UDEN besked til manageren og UDEN at røre rytteren.
/**
 * @param {any} supabase
 * @param {{ gradId: string, now: Date, status?: string }} args
 */
async function closeGraduationSilently(supabase, { gradId, now, status = "released" }) {
  const { error } = await supabase.from("academy_graduation")
    .update({ status, resolved_at: now.toISOString() }).eq("id", gradId).eq("status", "pending")
    .select("id");
  if (error) throw new Error(`closeGraduationSilently update: ${error.message}`);
}

export { closePendingGraduationOnRelease } from "./academyGraduationRelease.ts";

async function finishGraduation(supabase, { gradId, status, teamId, rider, now, action, notify = notifyTeamOwner }) {
  // #7474: compare-and-set. Kun den afgørelse der flytter rækken fra 'pending'
  // sender beskeden; en samtidig afgørelse af samme række får 0 rækker og stopper.
  const { data, error } = await supabase.from("academy_graduation")
    .update({ status, resolved_at: now.toISOString() }).eq("id", gradId).eq("status", "pending")
    .select("id");
  if (error) throw new Error(`finishGraduation update: ${error.message}`);
  if (Array.isArray(data) && data.length === 0) return;
  const verb = action === "promote" ? "promoted to your senior squad"
    : action === "sell" ? "listed for transfer" : "released";
  const name = `${rider.firstname} ${rider.lastname}`;
  await notify({
    supabase, teamId, type: "academy_graduated", relatedId: rider.id,
    title: "Academy graduate resolved",
    message: `${name} was ${verb}.`,
    metadata: {
      titleCode: "notif.academyGraduated.title",
      messageCode: `notif.academyGraduated.${action}`,
      titleParams: { name },
      // #4495 (6/9): messageParams SKAL med — locale-strengene i
      // backendMessages.json bærer nu {name} i selve beskeden. Uden dem ville
      // manageren se den rå placeholder i stedet for rytterens navn.
      messageParams: { name },
    },
  });
}

// Opret en senior-salgs-auktion for en graduate (spejler youthMarket.js, men med
// seller_team_id=holdet + is_youth=false). Rytteren forbliver is_academy=true til
// auktions-finalization (Task 6) sætter is_academy=false ved salg / afgør udfaldet ved ingen bud.
// #4495: udgangen ved ingen bud fandtes IKKE i koden før 5/9 — kun vinder-stien
// flippede flaget, så en usolgt graduate blev fanget i akademiet for evigt.
// Udgangen er nu resolveUnsoldGraduate ovenfor (oprykning hvis plads + råd, ellers
// fri agent — ejer 6/9), kaldt fra auctionFinalization.js's no-bid-gren; vagten
// mod klassen er ownershipInvariantWatch invariant G.
//
// #4004: hvis den beregnede sluttid ville krydse sæson-transitionen, springes
// oprettelsen over (returnerer false, ingen insert, ingen fejl) i stedet for at
// sælge rytteren på tal der flytter sig under selve salget. Dette er en af de to
// "automatiserede FA-stier" PR-body'en dokumenterer som scope-afgrænset fra
// api.js's POST /auctions-guard (findes intet menneske at returnere en 400 til
// her — se resolveGraduation's kalder for hvordan "sælg igen senere" håndteres).
//
// Eksporteret (#4495-reparation, 5/9): repairStuckAcademyGraduates.js genbruger
// den til default-kædens saelg-led for ryttere der aldrig fik en grad-raekke
// overhovedet — samme oprettelses-logik, ingen kopi.
export async function createGraduateAuction(supabase, { teamId, rider, now = new Date(), auctionConfig }) {
  const value = Math.max(1, calculateRiderMarketValue(rider));
  const cfg = auctionConfig || await resolveAuctionConfig(supabase);
  // #4004: free-agent-auktion (graduate sælges via "banken") — 12t-gulv, se
  // FREE_AGENT_MIN_DURATION_HOURS (auctionEngine.js).
  const calculatedEnd = calculateAuctionEnd(now, cfg, { minHours: FREE_AGENT_MIN_DURATION_HOURS });

  const seasonTransitionBoundary = await fetchSeasonTransitionBoundary(supabase, { now });
  if (getAuctionSeasonBoundaryIssue(calculatedEnd, seasonTransitionBoundary) && await seasonChangeLimit(supabase, rider.id)) {
    console.log(`createGraduateAuction: skipped rider ${rider.id} — calculated end ${calculatedEnd.toISOString()} crosses season transition boundary ${seasonTransitionBoundary.toISOString()}`);
    return false;
  }

  const { error } = await supabase.from("auctions").insert({
    rider_id: rider.id,
    seller_team_id: teamId,
    starting_price: value,
    current_price: value,
    current_bidder_id: null,
    min_increment: 1,
    calculated_end: calculatedEnd.toISOString(),
    is_youth: false,
  });
  if (isAuctionsPausedError(error)) return false; // #8875: skiftet koerer; saelges senere som ovenfor
  if (error) throw new Error(`createGraduateAuction: ${error.message}`);
  // #4211: akademiryttere maa listes direkte (#3650); en listing pauses mens
  // rytteren er paa auktion. Best-effort som POST /auctions: auktionen staar.
  await safePauseTransferListingsForAuction(supabase, { riderId: rider.id });
  return true;
}

async function resolveAuctionConfig(supabase) {
  // #2997: DEFAULT_AUCTION_CONFIG-fallbacken er designet til at dække en
  // MANGLENDE config-række (auctionEngine.js), ikke en fejlet læsning. Uden
  // `error` bundet blev de to tilfælde ens, og en graduate-auktion kunne få en
  // helt anden varighed end den konfigurerede — en kontrakt manageren ikke kan
  // rulle tilbage bagefter. PGRST116 = ingen række → behold fallbacken; alt
  // andet kaster, og da kaldet ligger FØR insert'et fejler vi lukket.
  const { data, error } = await supabase.from("auction_timing_config").select("*").eq("id", 1).single();
  if (error && error.code !== "PGRST116") {
    throw new Error(`resolveAuctionConfig: could not read auction_timing_config: ${error.message}`);
  }
  return data || DEFAULT_AUCTION_CONFIG;
}

/**
 * #2793 (bølge 3-følgefund): resolver en evt. PENDING academy_graduation-row
 * når en akademi-rytter forlader akademiet via et DIREKTE salg (auktion eller
 * transfermarked, #3845 åbnede begge veje for akademi-ryttere UDEN om det
 * almindelige graduerings-vindue). Kaldes fra auctionFinalization.js og
 * transferExecution.js's graduatePatch-sti, samme mønster som
 * academyTransfer.js's promote() allerede bruger for manuel promote.
 *
 * Uden dette ville en rytter der turnerede 22 (fik en pending grad-row,
 * status='pending', is_academy stadig true i override-vinduet) og DEREFTER
 * blev solgt direkte via #3845 efterlade rækken hængende som 'pending' —
 * academyGraduationSweep ville senere finde den efter deadline og forsøge at
 * auto-resolve (promote/sell) en rytter der allerede har skiftet ejer/status,
 * inkl. risikoen for at oprette en PHANTOM sælg-auktion (createGraduateAuction)
 * for en rytter sælgerens hold ikke længere ejer.
 *
 * Best-effort: en fejl her må ALDRIG vælte selve salget — pengene er allerede
 * flyttet og rytteren allerede overdraget på dette tidspunkt. Log og fortsæt.
 */
export async function resolvePendingGraduationOnSale(supabase, { teamId, riderId, now = new Date() } = {}) {
  if (!supabase?.from || !teamId || !riderId) return;
  try {
    // best-effort: en fejlet SELECT her er samme klasse fejl som resten af
    // funktionen (se docblok) — sluges bevidst af den ydre catch, aldrig kastet.
    const grad = await findPendingGraduation(supabase, { teamId, riderId });
    if (!grad) return;
    const { error } = await supabase.from("academy_graduation")
      .update({ status: "sold", resolved_at: now.toISOString() })
      .eq("id", grad.id);
    if (error) throw new Error(error.message);
  } catch (err) {
    // best-effort: se docblok — en fejl her må ALDRIG vælte det allerede
    // gennemførte salg, kun logges for synlighed.
    console.error(`resolvePendingGraduationOnSale failed (${riderId}):`, err.message);
  }
}
