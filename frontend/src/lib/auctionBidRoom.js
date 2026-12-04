// #2701 bud-gate (frontend UX-spejl af backend getAuctionBidRoomBlock).
// En ung rytter (ungdomsauktion) er egnet til BÅDE senior-truppen OG akademiet, så
// buddet blokeres kun når begge er fulde. Ved gevinst går rytteren senior-først,
// akademi-fallback — det bruges til destinations-hintet.
//
// #5568: akademi-delen tæller pr. MÅL-trup (U23 / junior) mod loftet i
// squadCaps.ts, præcis som finalize_academy_acquisition gør siden #5547. Før
// sammenlignede vi ALLE akademiryttere med et fladt loft på 8, så et hold med 8
// akademiryttere fik bud-knappen spærret, selv om rytterens trup havde plads.
//
// Frontend er KUN en UX-pre-check: backend-endpointet (POST /auctions/:id/bid) er
// den autoritative gate (afviser med errorCode no_eligible_room_bid / squad_full_bid),
// inkl. multi-auktions-pladsreservation som denne coarse count-baserede check bevidst
// ikke replikerer. Vi deaktiverer derfor kun ved "bogstaveligt fuld" (count >= cap)
// for at undgå at over-blokere; reservations-edge-cases fanges af backend-fejlen.

import { academyTargetSquad, isSquadFull, marketYouthSquad, SQUAD_CAPS } from "./squadCaps.ts";

export const SENIOR_CAP = 30; // squad_limits.max, alle divisioner (backend MARKET_SQUAD_LIMITS)

// Returnerer { blocked, reason?, destination?, academySquad?, academyMax? }:
//   blocked=true  → deaktivér bud-knap + vis forklaring (reason: "both_full" | "senior_full").
//   blocked=false → byd tilladt. For youth sættes destination ("senior" | "academy")
//                   så UI kan vise hvor rytteren lander (senior-først).
//   academySquad  → ungdomstruppen rytteren lander i ved akademi-fallback
//                   ("u23" | "junior"), null hvis sæsonen endnu ikke er hentet.
// seniorCount/academySquadCounts kan være null (endnu ikke hentet) → "ikke fuld".
// #9158: does this lead hold a senior seat (as team_seat_commitment counts it)?
// The reservation trigger stores the squad; a lead without one is senior on the
// normal market and youth-first only at a youth auction.
export function holdsSeniorSeat(auction) {
  if (auction?.reservation_squad) return auction.reservation_squad === "senior";
  return !auction?.is_youth;
}

// #9158: seniorLeads = auctions the team leads that hold a senior seat.
// leadsThis drops this auction's own senior seat so a defending bid is not
// counted twice. heldSquad is the stored reservation when we already lead:
// a defending bid keeps it, so the hint shows where the rider will land.
/**
 * @param {{
 *   isYouth?: boolean,
 *   seniorCount?: number | null,
 *   seniorLeads?: number,
 *   leadsThis?: boolean,
 *   academySquadCounts?: { u23?: number, junior?: number } | null,
 *   birthdate?: string | null,
 *   seasonYear?: number | null,
 *   heldSquad?: string | null,
 * }} params
 */
export function computeBidRoom({ isYouth, seniorCount, seniorLeads = 0, leadsThis = false, academySquadCounts = null, birthdate = null, seasonYear = null, heldSquad = null }) {
  const otherLeads = Math.max(0, (Number.isFinite(seniorLeads) ? seniorLeads : 0) - (leadsThis ? 1 : 0));
  const seniorFull = typeof seniorCount === "number" && Number.isFinite(seniorCount) && seniorCount + otherLeads >= SENIOR_CAP;

  // #9158: a young rider on the normal market has the same youth fallback
  // when the senior squad is full. Season age 23+ or unknown has none.
  const marketSquad = isYouth ? null : marketYouthSquad(birthdate, seasonYear);
  if (!isYouth && !marketSquad) {
    return seniorFull ? { blocked: true, reason: "senior_full" } : { blocked: false };
  }

  const academySquad = isYouth ? academyTargetSquad(birthdate, seasonYear) : marketSquad;
  const academyMax = academySquad ? SQUAD_CAPS[academySquad] : null;

  if (heldSquad === "senior") return { blocked: false, destination: "senior", academySquad, academyMax };
  if (heldSquad === "junior" || heldSquad === "u23") {
    return { blocked: false, destination: "academy", academySquad: heldSquad, academyMax: SQUAD_CAPS[heldSquad] };
  }
  const academyFull = isSquadFull(academySquad, academySquadCounts);

  if (seniorFull && academyFull) {
    return { blocked: true, reason: "both_full", academySquad, academyMax };
  }
  return { blocked: false, destination: seniorFull ? "academy" : "senior", academySquad, academyMax };
}
