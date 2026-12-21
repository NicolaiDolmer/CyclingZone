/**
 * S-03 Trupstørrelse-håndhævelse
 *
 * Når et transfervindue lukker, sikrer cron at hver human-manager holder sig
 * inden for division-grænserne (max = 30 for alle; min = 0 siden 2026-06-05 —
 * intet trup-floor, så kun over-max håndhæves i prod).
 *
 * Mekanik pr. afvigende manager:
 *   - Under min: auto-køb cheapeste tilgængelige AI-/fri-rytter til 150% market_value
 *     (opretter nødlån via createEmergencyLoan hvis balance utilstrækkelig).
 *     INERT i prod (min=0); grenen er stadig konfig-/param-styret (limitsOverride)
 *     og dækkes af unit-tests med en injiceret min>0.
 *   - Over max: auto-sælg seneste-erhvervede rytter tilbage til ai_team_id (eller fri agent)
 *     med fuld market_value som kredit
 *   - Bøde: 100K CZ$ + 200 fradrag-points pr. afvigende rytter (begge retninger)
 *
 * Idempotency (#606, 2026-05-24): To-faset window-claim med stale-recovery.
 *   1. squad_enforcement_started_at sættes FØR per-team loop (atomic claim mod 2-instans-race)
 *   2. squad_enforcement_completed_at sættes SIDST når alle teams er processed
 *   3. Stale recovery: hvis started_at sat men completed_at null AND started_at >10 min gammel,
 *      re-claimer næste tick windowet og replay'er loopen. Per-team structural self-idempotency
 *      i enforceTeamSquadCompliance + idempotency_key på squad_violation_fine sikrer replay-safety.
 *
 * Kendt restrisiko (B-pattern hvis observeret): single-team mid-crash mellem purchase og fine
 * vil få team within_limits ved replay → ingen fine. ~50-200ms vindue per team. Hvis det rammer,
 * skift til per-team squad_enforcement_records-tabel med in_progress/completed states.
 */

import { createEmergencyLoan, resumeEmergencyLoanCredit } from "./loanEngine.js";
import {
  closeTransferListingsForRiders,
  ensureNoError,
  expectMaybeSingle,
  expectMutation,
  expectSingle,
  getActiveAuctionRiderIds,
  getSquadLimits,
} from "./marketUtils.js";
import { incrementBalanceWithAudit } from "./balanceRpc.js";
import { buildKeyedNotification } from "./notificationKeys.js";
import {
  FINANCE_ACTOR_TYPE,
  FINANCE_REASON,
  FINANCE_RELATED_ENTITY,
  SQUAD_FINE_AMOUNT,
  SQUAD_PENALTY_POINTS,
} from "./economyConstants.js";
import { contractOnAcquirePatch, resolveContractSeasonNumber } from "./contractSeed.js";
import { clearFutureRaceEntriesSafe } from "./raceEntryCleanup.js";
import { getRidersInActiveStageRace, shouldDeferTeamChange } from "./stageRaceTransferDefer.js";
import { fetchLiveAcademyOffers, filterOutPromisedAcademyRiders } from "./academyOfferProtection.ts";
import { applySeniorSquadFilter } from "./squads.js";
import { loadProtectedSeniorRiderIds } from "./seasonSquadPromotion.js";

// #1309: sæson-number til contract_end_season-beregning.
// #7138 (ejer 26/11): kommende sæson i pausen, aldrig sæson 1.
async function fetchActiveSeasonNumber(supabase) {
  return resolveContractSeasonNumber(supabase);
}

const NOOP = async () => {};
export { SQUAD_FINE_AMOUNT, SQUAD_PENALTY_POINTS };
export const SQUAD_PURCHASE_MARKUP = 1.5;

// ─── Utility helpers ──────────────────────────────────────────────────────────

async function getSquadSnapshot(supabase, teamId) {
  const team = await expectSingle(
    supabase
      .from("teams")
      .select("id, name, balance, division, user_id, is_ai, is_bank, is_frozen")
      .eq("id", teamId)
  );

  // #1308: akademiryttere tæller ikke mod senior-cap og må aldrig auto-sælges
  // #2748: pensionerede ryttere tæller heller ikke — de frigives ved sæsonskiftet
  // (retirementRelease.js) og skal aldrig kunne udløse en bøde eller blive valgt
  // som tvangssalg. Uden filteret ville en pensioneret rytter kunne skubbe et hold
  // over max og koste manageren en ÆGTE rytter i pickRidersToSell.
  // #4619: trup-leddet er delt (squads.applySeniorSquadFilter).
  const { data: ownedRiders, error: ownedError } = await applySeniorSquadFilter(
    supabase
      .from("riders")
      .select("id, firstname, lastname, acquired_at, created_at")
      .eq("team_id", teamId)
  ).eq("is_retired", false);
  ensureNoError(ownedError);

  return {
    team,
    ownedRiders: ownedRiders || [],
  };
}

// Sælg-kandidater: ejede ryttere sorteret efter senest erhvervet (DESC).
// Bruger created_at som tiebreak for ryttere med ens acquired_at (efter backfill).
function pickRidersToSell(ownedRiders, count) {
  const sorted = [...ownedRiders].sort((a, b) => {
    const aTs = new Date(a.acquired_at || a.created_at || 0).getTime();
    const bTs = new Date(b.acquired_at || b.created_at || 0).getTime();
    return bTs - aTs;
  });
  return sorted.slice(0, count);
}

async function findCheapestAvailableRiders(supabase, count, excludedTeamIds, acquiringTeamId = null) {
  // Tilgængelige = ingen team_id, eller ejet af AI-team. Begge kategorier kan auto-købes.
  // #2748 forward-guard: pensionerede ryttere er IKKE tilgængelige. Fra og med
  // retirementRelease.js lander de i fri-agent-poolen (team_id=null) — uden dette
  // filter ville auto-købet kunne betale for en rytter der aldrig kan køre et løb.
  // (Grenen er inert i prod i dag, min=0 for alle divisioner, men den er stadig
  // kaldbar via limitsOverride og ville være en fælde hvis floor'et genindføres.)
  const { data: aiTeams, error: aiError } = await supabase
    .from("teams")
    .select("id")
    .eq("is_ai", true);
  ensureNoError(aiError);
  const aiTeamIds = new Set((aiTeams || []).map(t => t.id));
  for (const id of excludedTeamIds) aiTeamIds.delete(id);

  // Hent rigeligt med kandidater: fri agents først, derefter AI-ejede.
  // Vi henter 3x count for at have buffer mod race conditions / duplicate-team-ownership.
  const limit = Math.max(count * 3, count + 10);

  // "Billigst" = laveste market_value — samme felt som prisen der betales
  // (SQUAD_PURCHASE_MARKUP), #1205. uci_points er frosset/afkoblet (#1101).
  // #3620: contract_end_season med i BEGGE kandidat-SELECTs — executeAutoPurchase
  // sender kandidaten videre til contractOnAcquirePatch, og uden kolonnen kan
  // guarden ikke skelne "kontraktløs" fra "ikke hentet" og regenererer en
  // AI-ejet rytters eksisterende kontrakt ved auto-købet.
  const { data: freeAgents, error: faError } = await supabase
    .from("riders")
    .select("id, firstname, lastname, team_id, ai_team_id, market_value, salary, base_value, prize_earnings_bonus, current_production_value, contract_end_season")
    .is("team_id", null)
    .eq("is_retired", false)
    .order("market_value", { ascending: true })
    .limit(limit);
  ensureNoError(faError);

  // #9618: filtrér før vi afgør, om der også skal hentes AI-ryttere.
  const freeOnAuction = new Set(await getActiveAuctionRiderIds(supabase, (freeAgents || []).map(r => r.id)));
  let pool = (freeAgents || []).filter(r => !freeOnAuction.has(r.id));

  if (pool.length < count && aiTeamIds.size > 0) {
    const { data: aiOwned, error: aiOwnedError } = await supabase
      .from("riders")
      .select("id, firstname, lastname, team_id, ai_team_id, market_value, salary, base_value, prize_earnings_bonus, current_production_value, contract_end_season")
      .in("team_id", [...aiTeamIds])
      .eq("is_retired", false)
      .order("market_value", { ascending: true })
      .limit(limit);
    ensureNoError(aiOwnedError);
    const aiOnAuction = new Set(await getActiveAuctionRiderIds(supabase, (aiOwned || []).map(r => r.id)));
    pool = pool.concat((aiOwned || []).filter(r => !aiOnAuction.has(r.id)));
  }

  // #4213: en akademi-intake-kandidat ER en fri agent (team_id null, is_academy
  // false — academyGenerator.js:152) og er derfor allerede med i `freeAgents`
  // ovenfor. Han er samtidig lovet væk til et menneskehold i et levende tilbud.
  // Uden dette filter køber auto-købet rytteren væk under manageren, og
  // akademikortet bliver stående med en signeringsknap der stjæler ham tilbage
  // (#4213's egentlige skade). Filteret sidder EFTER hentningen, ikke som et
  // .not()-prædikat i queryen, fordi markøren bor i en ANDEN tabel.
  //
  // Sorteringen nedenfor er `market_value` stigende, og akademikandidater er
  // systematisk de billigste ryttere i spillet (median 4.925 mod 37.956 for
  // almindelige frie agenter, målt 29/8) — de ligger altså i toppen af netop
  // denne liste. Uden filteret rammer auto-købet dem FØRST, ikke sjældent.
  const liveOffers = await fetchLiveAcademyOffers(supabase);
  const { kept } = filterOutPromisedAcademyRiders(pool, liveOffers, acquiringTeamId);

  kept.sort((a, b) => (a.market_value || 0) - (b.market_value || 0));
  return kept.slice(0, count);
}

// ─── Effekter pr. rytter ──────────────────────────────────────────────────────

async function executeAutoPurchase({
  supabase,
  team,
  rider,
  seasonId,
  createEmergencyLoanFn,
  resumeEmergencyLoanCreditFn,
  now,
  notifyTeamOwner,
}) {
  const price = Math.round((rider.market_value || 0) * SQUAD_PURCHASE_MARKUP);

  // #9543 · Et nødlån fra en nedbrudt kørsel udbetales før saldotjekket, så
  // gælden aldrig står uden pengene, heller ikke når saldoen siden er steget.
  // Genoptagelsen hører sammen med den rigtige låneoprettelse (cron.js giver
  // createEmergencyLoan); en prøve med egen låne-mock får ingen.
  const resumeFn = resumeEmergencyLoanCreditFn
    ?? (createEmergencyLoanFn === createEmergencyLoan ? resumeEmergencyLoanCredit : null);
  if (resumeFn) await resumeFn(team.id, seasonId, supabase);

  // Frisk balance — hvis foregående køb i denne kørsel har drænet kontoen.
  const freshTeam = await expectSingle(
    supabase.from("teams").select("balance").eq("id", team.id)
  );

  const shortfall = price - freshTeam.balance;
  if (shortfall > 0) {
    await createEmergencyLoanFn(team.id, shortfall, supabase, seasonId);
  }

  // Slice 07c: balance + finance_transactions atomic via RPC.
  // 07d Fase B: cron-trigger via processSquadEnforcementCron.
  await incrementBalanceWithAudit(supabase, {
    teamId: team.id,
    delta: -price,
    payload: {
      type: "auto_squad_purchase",
      amount: -price,
      description: `Auto-køb (trupstørrelse): ${rider.firstname} ${rider.lastname}`,
      season_id: seasonId,
      actor_type: FINANCE_ACTOR_TYPE.CRON,
      actor_id: null,
      source_path: "squadEnforcement.executeAutoPurchase",
      reason_code: FINANCE_REASON.SQUAD_AUTO_PURCHASE,
      related_entity_type: FINANCE_RELATED_ENTITY.SEASON,
      related_entity_id: seasonId || null,
    },
  });

  // #1309: kontrakt-on-acquire — fri agents har salary=null efter relaunch.
  // fetchActiveSeasonNumber giver korrekt contract_end_season; rider-objektet har
  // salary/base_value/prize_earnings_bonus fra candidate-SELECT (tilføjet i #1309).
  const activeSeasonNumber = await fetchActiveSeasonNumber(supabase);
  const contractPatch = contractOnAcquirePatch(rider, activeSeasonNumber);

  // #2617: samme #1995-guard som transfer-/swap-/auktions-flowene (#2579) —
  // kandidaten (typisk AI-ejet, kan i sjældne tilfælde være fri agent hvis han
  // lige er blevet frigjort midt i et løb) kan være midt i et aktivt fleretape-løb.
  // Betalingen sker STRAKS (uændret), men selve team_id-flytningen parkeres på
  // pending_team_id og flushes af flushDeferredTransfersForRace når løbet
  // finaliserer — ellers ville rytteren skifte hold midt i løbet og splitte
  // attribution af etaperesultater.
  const deferRegistration = await shouldDeferTeamChange(supabase, [rider.id]);

  await expectMutation(
    supabase
      .from("riders")
      .update(
        deferRegistration
          // #3330: updated_at stemples eksplicit HER (ikke en DB-trigger — riders
          // har ingen auto-touch-trigger) så ownershipInvariantWatch's forward-guard
          // kan måle "hvor længe har pending_team_id stået sådan" pålideligt. Uden
          // dette ville guarden læse en tilfældig, ofte ældgammel updated_at (typisk
          // row-creation-tidspunktet) og enten aldrig eller altid alarmere.
          ? { pending_team_id: team.id, updated_at: now.toISOString(), ...contractPatch }
          : {
              team_id: team.id,
              pending_team_id: null,
              acquired_at: now.toISOString(),
              ...contractPatch,
            }
      )
      .eq("id", rider.id)
  );

  // Dynamisk med vilje (#7337): frontend-tests importerer moduler der loader denne fil, og en
  // statisk import trækker notificationService -> sentry.js -> @sentry/node ind i frontend-testkørslen.
  const { notifyIfContractExpiresThisSeason } = await import("./notificationService.js");
  await notifyIfContractExpiresThisSeason({
    supabase, teamId: team.id, seasonNumber: activeSeasonNumber, now,
    rider: { ...rider, ...contractPatch },
    notify: ({ teamId, type, title, message, relatedId, metadata }) =>
      notifyTeamOwner(teamId, type, title, message, relatedId, metadata),
  });
  return {
    riderId: rider.id,
    riderName: `${rider.firstname} ${rider.lastname}`,
    price,
    deferred: deferRegistration,
  };
}

async function executeAutoSale({
  supabase,
  team,
  rider,
  seasonId,
  windowId,
}) {
  // #9618: ejerskifte og kredit skal begge lykkes. Cron sender altid vinduets
  // id. Ved manuelle kald uden vindue identificerer vi den enkelte erhvervelse.
  const { data: credit, error } = await supabase.rpc("squad_auto_sale_atomic", {
    p_team_id: team.id,
    p_rider_id: rider.id,
    p_window_key: windowId ?? `manual:${team.id}:${rider.acquired_at ?? rider.created_at}`,
    p_finance_payload: {
      description: `Auto-salg (trupstørrelse): ${rider.firstname} ${rider.lastname}`,
      season_id: seasonId,
      actor_type: FINANCE_ACTOR_TYPE.CRON,
      actor_id: null,
      source_path: "squadEnforcement.executeAutoSale",
      reason_code: FINANCE_REASON.SQUAD_AUTO_SALE,
      related_entity_type: FINANCE_RELATED_ENTITY.SEASON,
      related_entity_id: seasonId || null,
    },
  });
  ensureNoError(error);

  // #1906 defense-in-depth: rytteren forlod holdet (tvangssalg til AI/fri agent) —
  // ryd hans fremtidige race_entries så de ikke hænger ved som ghost.
  await clearFutureRaceEntriesSafe({ supabase, riderId: rider.id, label: "squad_auto_sale" });

  // #776/#822 forward-guard: auto-salg til AI/fri agent er også et salg —
  // luk åbne transfer_listings så rytteren ikke står som zombie-"til salg".
  await closeTransferListingsForRiders(supabase, [rider.id], "sold");

  return { riderId: rider.id, riderName: `${rider.firstname} ${rider.lastname}`, credit };
}

async function applyFinesAndPenalty({
  supabase,
  team,
  deviatingCount,
  seasonId,
  windowId = null,
}) {
  if (deviatingCount <= 0) return { fineAmount: 0, penaltyPoints: 0 };

  const fineAmount = SQUAD_FINE_AMOUNT * deviatingCount;
  const penaltyPoints = SQUAD_PENALTY_POINTS * deviatingCount;

  // #606: idempotency_key per (window, team) sikrer at replay efter mid-loop-crash
  // ikke double-fine'r. allowDuplicate=true returnerer skipped=true ved 23505 og
  // hopper videre uden exception (samme mønster som auctionFinalization).
  const idempotencyKey = windowId ? `squad_fine:${windowId}:${team.id}` : null;
  const { skipped } = await incrementBalanceWithAudit(supabase, {
    teamId: team.id,
    delta: -fineAmount,
    payload: {
      type: "squad_violation_fine",
      amount: -fineAmount,
      description: null,
      season_id: seasonId,
      actor_type: FINANCE_ACTOR_TYPE.CRON,
      actor_id: null,
      source_path: "squadEnforcement.applyFinesAndPenalty",
      reason_code: FINANCE_REASON.SQUAD_VIOLATION_FINE,
      related_entity_type: FINANCE_RELATED_ENTITY.SEASON,
      related_entity_id: seasonId || null,
      idempotency_key: idempotencyKey,
      metadata: {
        code: deviatingCount === 1 ? "tx.squadFineSingle" : "tx.squadFineMulti",
        params: { count: deviatingCount, amount: SQUAD_FINE_AMOUNT },
      },
    },
  }, { allowDuplicate: Boolean(idempotencyKey) });

  // Hvis fine'n allerede er applied i en tidligere tick, skip også penalty_points-update.
  // Standings-update er ikke wrapped i idempotency_key, så vi må ikke double-increment her.
  if (skipped) return { fineAmount, penaltyPoints, skipped: true };

  // Increment penalty_points på det aktive sæsons standings-row.
  // Hvis der ikke findes en row endnu (sæsonen er lige startet), opretter vi den.
  if (seasonId) {
    const existing = await expectMaybeSingle(
      supabase
        .from("season_standings")
        .select("id, penalty_points")
        .eq("season_id", seasonId)
        .eq("team_id", team.id)
    );

    if (existing) {
      await expectMutation(
        supabase
          .from("season_standings")
          .update({
            penalty_points: (existing.penalty_points || 0) + penaltyPoints,
            updated_at: new Date().toISOString(),
          })
          .eq("id", existing.id)
      );
    } else {
      await expectMutation(
        supabase.from("season_standings").insert({
          season_id: seasonId,
          team_id: team.id,
          division: team.division || 3,
          total_points: 0,
          penalty_points: penaltyPoints,
        })
      );
    }
  }

  return { fineAmount, penaltyPoints };
}

// ─── Hovedfunktion: enforce et hold ──────────────────────────────────────────

export async function enforceTeamSquadCompliance({
  supabase,
  teamId,
  seasonId = null,
  windowId = null,
  notifyTeamOwner = NOOP,
  createEmergencyLoanFn,
  resumeEmergencyLoanCreditFn,
  now = new Date(),
  // Injicerbar limits-override (default = division-konfigurationen). I prod er
  // min=0 (intet trup-floor) → under-min-grenen er inert og kun over-max
  // håndhæves. Tests injicerer min>0 for at dække auto-køb-maskineriet.
  limitsOverride = null,
}) {
  const snapshot = await getSquadSnapshot(supabase, teamId);
  const { team, ownedRiders } = snapshot;

  if (team.is_ai || team.is_bank || !team.user_id) {
    return { ok: true, code: "skipped_non_human", teamId };
  }
  if (team.is_frozen) {
    return { ok: true, code: "skipped_frozen", teamId };
  }

  const limits = limitsOverride ?? getSquadLimits(team.division);
  const effectiveCount = ownedRiders.length;
  const protectedIds = effectiveCount > limits.max
    ? await loadProtectedSeniorRiderIds(supabase, new Map(ownedRiders.map(({ id }) => [id, teamId])))
    : new Set();
  const enforcementMax = limits.max + protectedIds.size;

  let purchases = [];
  let sales = [];
  let salesDeferredByRacing = 0;
  let salesDeferredByAuction = 0;
  let deviatingCount = 0;

  if (effectiveCount < limits.min) {
    deviatingCount = limits.min - effectiveCount;
    const ownedTeamIds = new Set([teamId]);
    const candidates = await findCheapestAvailableRiders(
      supabase,
      deviatingCount,
      ownedTeamIds,
      teamId
    );

    if (candidates.length < deviatingCount) {
      // Pool tom — kan ikke ske i praksis (tusinde+ ryttere). Fail-soft, log.
      return {
        ok: false,
        code: "rider_pool_empty",
        teamId,
        needed: deviatingCount,
        available: candidates.length,
      };
    }

    for (const rider of candidates) {
      const result = await executeAutoPurchase({
        supabase,
        team,
        rider,
        seasonId,
        createEmergencyLoanFn,
        resumeEmergencyLoanCreditFn,
        now,
        notifyTeamOwner,
      });
      purchases.push(result);
    }
  } else if (effectiveCount > enforcementMax) {
    deviatingCount = effectiveCount - enforcementMax;
    // #2617/#1995: auto-salget flipper team_id direkte (og KAN ikke parkeres —
    // pending_team_id=null betyder "intet pending", så et salg til fri agent
    // (ai_team_id=null) har ingen parkerings-repræsentation). Vælg derfor kun
    // salgs-kandidater der IKKE er midt i et aktivt fleretape-løb; er hele
    // overskuddet låst i løb, udskydes salget til næste vindues-enforcement
    // (bøden dækker stadig hele afvigelsen — holdet slipper ikke billigere).
    // #9618: aktive auktioner udskyder salg på samme måde som etapeløb.
    const ownedIds = ownedRiders.map(r => r.id);
    const racingIds = new Set(await getRidersInActiveStageRace(supabase, ownedIds));
    const onAuction = new Set(await getActiveAuctionRiderIds(supabase, ownedIds));
    const sellable = ownedRiders.filter(r => !racingIds.has(r.id) && !protectedIds.has(r.id) && !onAuction.has(r.id));
    const candidates = pickRidersToSell(sellable, deviatingCount);
    // #9618: del udskydelsen i løb og auktion, så beskeden siger den rigtige grund.
    const deferred = deviatingCount - candidates.length;
    const blockedByAuction = ownedRiders.filter(r => !protectedIds.has(r.id) && !racingIds.has(r.id) && onAuction.has(r.id)).length;
    salesDeferredByAuction = Math.min(deferred, blockedByAuction);
    salesDeferredByRacing = deferred - salesDeferredByAuction;

    for (const rider of candidates) {
      const result = await executeAutoSale({
        supabase,
        team,
        rider,
        seasonId,
        windowId,
      });
      sales.push(result);
    }
  } else {
    return { ok: true, code: "within_limits", teamId, totalCount: effectiveCount };
  }

  const { fineAmount, penaltyPoints } = await applyFinesAndPenalty({
    supabase,
    team,
    deviatingCount,
    seasonId,
    windowId,
  });

  // Notifikation til ramt manager (ikke spam — én pr. enforcement).
  // #666/#6801: teksten ligger i backendMessages (notif.squadEnforced.*) som
  // ICU-plurals pr. linje, saa modtageren faar den i eget sprog. Antal + navne
  // sendes som parametre; en linje med antal 0 er tom i skabelonen.
  //   #2617/#1995: købte ryttere midt i et aktivt etapeløb er betalt for, men
  //   skifter først synligt hold når løbet er slut. Overskuds-ryttere midt i et
  //   aktivt fleretape-løb sælges ikke mid-løb, de tages ved næste vindues-enforcement.
  const deferredPurchases = purchases.filter(p => p.deferred);
  const squadNotice = buildKeyedNotification({
    titleCode: "notif.squadEnforced.title",
    messageCode: "notif.squadEnforced.message",
    messageParams: {
      purchasedCount: purchases.length,
      purchasedNames: purchases.map(p => p.riderName).join(", "),
      deferredCount: deferredPurchases.length,
      deferredNames: deferredPurchases.map(p => p.riderName).join(", "),
      soldCount: sales.length,
      soldNames: sales.map(s => s.riderName).join(", "),
      salesDeferredCount: salesDeferredByRacing,
      salesDeferredAuctionCount: salesDeferredByAuction,
      fine: fineAmount,
      points: penaltyPoints,
    },
  });

  await notifyTeamOwner(
    teamId,
    "squad_enforced",
    squadNotice.title,
    squadNotice.message,
    null,
    squadNotice.metadata
  );

  return {
    ok: true,
    code: purchases.length ? "auto_purchased" : "auto_sold",
    teamId,
    deviatingCount,
    purchases,
    sales,
    salesDeferredByRacing,
    salesDeferredByAuction,
    fineAmount,
    penaltyPoints,
  };
}

// ─── Cron-entrypoint: window-level claim + iter alle human teams ─────────────

// #606: stale started_at-claims overwrittes efter 10 min. Skal være > loop-tid
// (14-30 sek ved 20 teams) men < cron-interval (5 min) × 2 så vi ikke holder
// døde claims for længe. 10 min er konservativt buffer.
export const SQUAD_ENFORCEMENT_STALE_CLAIM_MINUTES = 10;

export async function processSquadEnforcementCron({
  supabase,
  notifyTeamOwner = NOOP,
  createEmergencyLoanFn,
  resumeEmergencyLoanCreditFn,
  now = new Date(),
  onError = () => {},
  captureExceptionFn,
  // Override af squad-grænser pr. team (default = division-konfig). Bruges af
  // tests til at dække under-min-maskineriet; prod udelader → min=0 (intet floor).
  limitsOverride = null,
}) {
  // Find seneste lukkede vindue der ikke er enforced endnu.
  // closed_at IS NOT NULL skelner deadline-lukkede vinduer fra racing-windows
  // (oprettet via transitionToNextSeason med status='closed' men closed_at=null).
  // Uden dette filter ville squad enforcement fyre på det nyfødte racing-window
  // og dermed bidrage til sæson-loop-bug'en (rettet 2026-05-21).
  //
  // Lag 1 (kode-filter) i 2-lags forsvar-i-dybden: dette filter + DB CHECK
  // (2026-05-22-transfer-window-racing-guard.sql, strukturelt). En tidligere lag 3 —
  // admin-close-endpointet #544 — er fjernet siden #1996 del 1 og ikke længere nødvendig.
  //
  // Denne cron kører UBETINGET hvert 5. min (cron.js) og fyrer reelt: closePrevTransferWindow
  // sætter closed_at på det afgående vindue ved hver sæsonstart/-transition (manuel
  // admin-handling, #1155), hvilket matcher filtret her. Sæson-skiftet selv har ingen
  // cron (auto-skifte-cron'en er fjernet, #6796).
  const window = await expectMaybeSingle(
    supabase
      .from("transfer_windows")
      .select("id, season_id, status, closes_at, closed_at, squad_enforcement_started_at, squad_enforcement_completed_at")
      .eq("status", "closed")
      .not("closed_at", "is", null)
      .is("squad_enforcement_completed_at", null)
      .order("created_at", { ascending: false })
      .limit(1)
  );

  if (!window) return { enforced: 0, claimed: false };

  // #606 to-faset claim. FØRST atomic claim på started_at — accept hvis enten
  // (a) aldrig started, eller (b) stale (>10min siden start uden completed).
  // Det forhindrer 2-instans-race samtidig med at vi recovery'er crashes mid-loop.
  // wasResume capture'es FØR claim-update så vi rapporterer pre-claim state.
  const wasResume = Boolean(window.squad_enforcement_started_at);
  const nowIso = now.toISOString();
  const staleCutoffIso = new Date(
    now.getTime() - SQUAD_ENFORCEMENT_STALE_CLAIM_MINUTES * 60 * 1000
  ).toISOString();

  const { data: claimed, error: claimError } = await supabase
    .from("transfer_windows")
    .update({ squad_enforcement_started_at: nowIso })
    .eq("id", window.id)
    .is("squad_enforcement_completed_at", null)
    .or(`squad_enforcement_started_at.is.null,squad_enforcement_started_at.lt.${staleCutoffIso}`)
    .select("id");
  if (claimError) throw claimError;

  if (!claimed?.length) {
    // Anden instans claim'ede først (started_at sat for nylig, ikke stale).
    return { enforced: 0, claimed: false, reason: "concurrent_claim" };
  }

  // Hent alle human-managers (ikke bank, ikke AI, ikke frosset, har user_id).
  // is_frozen=false matcher samme filter som processSeasonStart + seasonTransition
  // så frosne hold ikke får forceret køb/salg + bøder på trods af at de er
  // ekskluderet fra sponsor + payroll.
  const { data: teams, error: teamsError } = await supabase
    .from("teams")
    .select("id")
    .eq("is_ai", false)
    .eq("is_bank", false)
    .eq("is_frozen", false)
    .not("user_id", "is", null);
  if (teamsError) throw teamsError;

  const results = [];
  for (const t of teams || []) {
    try {
      const result = await enforceTeamSquadCompliance({
        supabase,
        teamId: t.id,
        seasonId: window.season_id,
        windowId: window.id,
        notifyTeamOwner,
        createEmergencyLoanFn,
        resumeEmergencyLoanCreditFn,
        now,
        limitsOverride,
      });
      results.push(result);
    } catch (error) {
      onError({ teamId: t.id, error });
      if (captureExceptionFn) {
        captureExceptionFn(error, {
          tags: { cron: "squad-enforcement" },
          extra: { teamId: t.id, windowId: window.id, seasonId: window.season_id },
        });
      }
      results.push({ ok: false, code: "error", teamId: t.id, error: error.message });
    }
  }

  // Marker complete SIDST — hvis processen crasher før dette punkt, lader stale-recovery
  // næste tick replay'e (per-team self-idempotency + squad_fine idempotency_key sikrer
  // replay-safety). Per-team-fails (try/catch ovenfor) markeres til onError men blokerer
  // ikke fremgang — kronisk-fejlende team ville ellers holde windowet for evigt.
  const { error: completeError } = await supabase
    .from("transfer_windows")
    .update({ squad_enforcement_completed_at: nowIso })
    .eq("id", window.id);
  if (completeError) throw completeError;

  const enforced = results.filter(
    r => r.ok && (r.code === "auto_purchased" || r.code === "auto_sold")
  ).length;

  return {
    enforced,
    claimed: true,
    wasResume,
    windowId: window.id,
    results,
  };
}
