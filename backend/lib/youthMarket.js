// Ungdomsmarked (#1308 Fase B) — afviste akademi-kandidater listes som
// individuelle ungdomsauktioner (auctions.is_youth=true, ingen sælger). Vinderen
// placeres i køberens akademi (8-plads-cap håndhæves i auctionFinalization).
// #2456: usolgte ryttere SLETTES ved finalisering (forlader sporten) — fri-agent-
// butikken i akademiet (signFreeAgentYouth) er fjernet.

import { calculateAuctionEnd, DEFAULT_AUCTION_CONFIG, FREE_AGENT_MIN_DURATION_HOURS, getAuctionSeasonBoundaryIssue } from "./auctionEngine.js";
import { fetchSeasonTransitionBoundary } from "./seasonTransitionBoundary.js";
import { isAuctionsPausedError, seasonChangeLimit } from "./auctionSeasonChange8875.ts";
import { calculateRiderMarketValue } from "./marketUtils.js";
import { readYouthAuctionStartRateOverride } from "./marketValueLevelCorrectionConfig.js";

// Startpris for en ungdomsauktion = lav andel af markedsværdi. Afviste prospekter
// skal være billige at samle op, men ikke gratis. Gulv 1.
export const YOUTH_AUCTION_START_RATE = 0.25;

// #3550 (ejer-beslutning 19/8, punkt 6): BÅDE den manager-initierede afvisning
// (rejectAcademyCandidate → defaultListYouthAuction, IKKE tidligere sat) og
// academyIntakeExpirySweep-stien (allerede 24 via egen konstant) skal give en
// afvist/udløbet kandidat 24 timers liggetid — en bevidst REVERSERING af #2627's
// (dengang uparametriserede) længere-end-standard-liggetid til netop dette tal,
// nu ens for begge veje ind i en ungdomsauktion. Default herunder gør reject-
// stien konsistent UDEN at hver kalder skal huske at sende parameteren.
export const REJECTED_CANDIDATE_AUCTION_DURATION_HOURS = 24;

/**
 * Slå auktions-timing-config op (samme kilde som api.js' getAuctionConfig).
 * Kan injiceres i tests via opts.auctionConfig for at undgå tabel-mock.
 */
async function resolveAuctionConfig(supabase, auctionConfig) {
  if (auctionConfig) return auctionConfig;
  const { data } = await supabase
    .from("auction_timing_config")
    .select("*")
    .eq("id", 1)
    .single();
  return data || DEFAULT_AUCTION_CONFIG;
}

/**
 * Den ene aktive/extended auktion en rytter må have (uniq_auctions_one_active_per_rider),
 * eller null. Bruges til idempotens i listRejectedAsYouthAuction.
 */
async function findActiveAuctionForRider(supabase, riderId) {
  const { data } = await supabase
    .from("auctions")
    .select("*")
    .eq("rider_id", riderId)
    .in("status", ["active", "extended"])
    .maybeSingle();
  return data ?? null;
}

/**
 * Opret en ungdomsauktion for en afvist akademi-kandidat.
 *
 * Ingen sælger (seller_team_id=NULL) — klubben afviste prospektet, så der er
 * ingen at betale ud til. Vinderen betaler sit bud som academy_signing (sink)
 * og får rytteren i sit akademi; ingen bud → rytteren SLETTES ved finalisering
 * (forlader sporten, #2456 — der findes ingen fri-agent-liste længere).
 *
 * Idempotent (CYCLINGZONE-14): en rytter må kun have én aktiv/extended auktion
 * (DB-niveau via uniq_auctions_one_active_per_rider). Et dobbeltklik-race på
 * afvis-knappen sender to requests der begge består intake-tjekket før nogen af
 * dem skriver — den anden insert ville ellers ramme unique-indexet (23505) og
 * boble op som en 500. Afvisningens mål ("rytteren ER listet") er allerede
 * opfyldt i det tilfælde, så vi returnerer den eksisterende auktion i stedet for
 * at fejle. Samme TOCTOU-løsning som POST /api/auctions (se
 * database/2026-05-06-auctions-unique-active-rider.sql).
 *
 * @param {object} supabase
 * @param {object} opts
 * @param {string} opts.riderId
 * @param {Date}   [opts.now=new Date()]      — injicerbar til determinisme i test
 * @param {object} [opts.auctionConfig]       — injicerbar timing-config (test)
 * @param {string} [opts.expiredIntakeTeamId] — #2648: manager hvis intake-tilbud
 *   udløb (kompensation-mål). Sættes KUN af academyIntakeExpirySweep for
 *   kandidater der bestod ejerskabs-guarden (#2646) — aldrig af
 *   rejectAcademyCandidate (manager-initieret afvisning er ikke udløb).
 * @returns {Promise<object|null>} den oprettede (eller allerede eksisterende)
 *   auktion, eller `null` hvis oprettelsen blev SPRUNGET OVER fordi den
 *   beregnede sluttid ville krydse sæson-transitionen (#4004) — ingen fejl,
 *   kaldere skal tolerere en null-auktion (se academyIntakeExpirySweep.js/
 *   academyIntake.js's rejectAcademyCandidate, der begge allerede gør det).
 */
export async function listRejectedAsYouthAuction(supabase, {
  riderId, now = new Date(), auctionConfig, durationHours = REJECTED_CANDIDATE_AUCTION_DURATION_HOURS, expiredIntakeTeamId,
  // #3449 neutralitets-bundt (a): injicerbar override-læser (test-seam, samme
  // mønster som auctionConfig). Default læser den ægte config-nøgle — NULL
  // (ingen korrektion har kørt endnu) betyder UÆNDRET adfærd (den hardcodede
  // konstant), fail-safe i begge retninger (læse-fejl ⇒ også NULL).
  readStartRateOverride = readYouthAuctionStartRateOverride,
} = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  if (!riderId) throw new Error("listRejectedAsYouthAuction: riderId required");

  const { data: rider, error } = await supabase
    .from("riders")
    .select("id, firstname, lastname, base_value, market_value, prize_earnings_bonus, team_id, pending_team_id")
    .eq("id", riderId)
    .maybeSingle();
  if (error) throw new Error(`listRejectedAsYouthAuction rider lookup: ${error.message}`);
  if (!rider) throw new Error(`listRejectedAsYouthAuction: rider ${riderId} not found`);

  // ⚠️ Hændelse 18/7 (#2627): en EJET rytter må ALDRIG kunne listes som
  // ungdomsauktion — 16 hold-ejede ryttere blev auktioneret fordi en opstrøms
  // kaldesti stolede på en forældet intake-status. Ejerskabs-sandheden tjekkes
  // derfor HÅRDT her, uanset kaldesti (defense-in-depth; kaster i stedet for
  // tavst at springe over, så opstrøms-buggen bliver synlig i logs/Sentry).
  if (rider.team_id !== null && rider.team_id !== undefined) {
    throw new Error(`listRejectedAsYouthAuction: rider ${riderId} is OWNED by team ${rider.team_id} — refusing to auction`);
  }
  if (rider.pending_team_id !== null && rider.pending_team_id !== undefined) {
    throw new Error(`listRejectedAsYouthAuction: rider ${riderId} has a parked team change (pending_team_id) — refusing to auction`);
  }

  // Hurtig vej: ligger rytteren allerede på en aktiv auktion (gentaget afvisning
  // eller dobbeltklik), så er afvisningen idempotent — returnér den i stedet for
  // at forsøge en dublet-insert der ville fejle på unique-indexet.
  const existing = await findActiveAuctionForRider(supabase, riderId);
  if (existing) return existing;

  const value = Math.max(1, calculateRiderMarketValue(rider));
  // #3449 (a): dræn-neutral bankrate — hvis niveau-korrektionen har kørt,
  // effectiveRate = YOUTH_AUCTION_START_RATE / c, så start_pris i kroner er
  // UÆNDRET for den nye (c×værdi)-skala. Se marketValueLevelCorrectionNeutrality.js.
  const effectiveRate = (await readStartRateOverride(supabase)) ?? YOUTH_AUCTION_START_RATE;
  const startPrice = Math.max(1, Math.round(value * effectiveRate));

  let cfg = await resolveAuctionConfig(supabase, auctionConfig);
  // #2627/ejer-ønske 18/7: udløbne intake-ryttere skal ligge LÆNGERE på markedet
  // end standard-varigheden (1 aktiv time i prod) — de har ingen ejer der venter,
  // og en længere auktion giver flere hold chancen for at byde. Override rører
  // kun varigheden; vindues-/extension-mekanikken er uændret (auktioner slutter
  // stadig aldrig om natten, jf. active-window-modellen).
  if (durationHours) cfg = { ...cfg, duration_hours: durationHours };
  // #4004: free-agent-auktion (ungdomsmarked, ingen sælger) — 12t-gulv, se
  // FREE_AGENT_MIN_DURATION_HOURS (auctionEngine.js). Sammensætter korrekt med
  // durationHours-override ovenfor via Math.max i calculateAuctionEnd.
  const calculatedEnd = calculateAuctionEnd(now, cfg, { minHours: FREE_AGENT_MIN_DURATION_HOURS });

  // #4004: beregnede sluttid krydser sæson-transitionen — SPRING oprettelsen
  // over (én af de to "automatiserede FA-stier" PR-body'en dokumenterer som
  // scope-afgrænset fra api.js's POST /auctions-guard). Ingen afvisnings-fejl:
  // kaldere tolererer allerede en falsy auction (se JSDoc). Rytteren afvises
  // ikke permanent — en efterfølgende kørsel efter grænsen opretter naturligt.
  const seasonTransitionBoundary = await fetchSeasonTransitionBoundary(supabase, { now });
  if (getAuctionSeasonBoundaryIssue(calculatedEnd, seasonTransitionBoundary) && await seasonChangeLimit(supabase, riderId)) {
    console.log(`listRejectedAsYouthAuction: skipped rider ${riderId} — calculated end ${calculatedEnd.toISOString()} crosses season transition boundary ${seasonTransitionBoundary.toISOString()}`);
    return null;
  }

  const { data: auction, error: insErr } = await supabase
    .from("auctions")
    .insert({
      rider_id: riderId,
      seller_team_id: null,
      starting_price: startPrice,
      current_price: startPrice,
      current_bidder_id: null,
      min_increment: 1,
      calculated_end: calculatedEnd.toISOString(),
      is_youth: true,
      // #2648: NULL medmindre kaldt fra academyIntakeExpirySweep — se JSDoc.
      expired_intake_team_id: expiredIntakeTeamId ?? null,
    })
    .select()
    .single();
  if (isAuctionsPausedError(insErr)) return null; // #8875: skiftet koerer; som sprunget over ovenfor
  if (insErr) {
    // TOCTOU-race: to afvisninger i sub-sekund-vindue består begge pre-tjekket og
    // når frem til insert; den anden rammer unique-indexet (23505). Behandl det
    // idempotent — hent og returnér vinderens auktion frem for at fejle.
    if (insErr.code === "23505") {
      const raced = await findActiveAuctionForRider(supabase, riderId);
      if (raced) return raced;
    }
    throw new Error(`listRejectedAsYouthAuction insert: ${insErr.message}`);
  }
  return auction;
}
