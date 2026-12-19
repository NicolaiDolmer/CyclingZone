// #9447 (ejer 17/12, valg 3c) · Linjen over truppen med det, manageren kan gøre noget ved.
//
// Hver sætning har sin egen regel her og sin egen test. Ledige pladser er et link til
// Auktioner (ejer 17/12). De to andre filtrerer: samme regel tæller tallet og vælger
// rækkerne, så et tryk altid viser præcis det antal, der står i sætningen.
// Et punkt uden noget at sige findes ikke i listen; er listen tom, er linjen væk.
import { isContractAwaitingRelease } from "../../../../backend/lib/contractOfferEligibility.js";
import { contractExpiringBadgeKey } from "../../lib/riderAge.js";

/** De punkter, der filtrerer tabellen. */
export type SquadFilterKey = "contracts" | "listed";
export type SquadActionKey = "places" | SquadFilterKey;

export interface SquadActionRider {
  id: string;
  is_academy?: boolean | null;
  squad?: string | null;
  contract_end_season?: number | null;
  _isIncoming?: boolean;
  _isOutgoing?: boolean | string | null;
}

export interface SquadActionContext {
  /** Sæson-nummeret (ikke året); null indtil sæsonen er kendt. */
  seasonNumber: number | null;
  /** Divisionens loft over seniorryttere. */
  squadCap: number;
  /** Egne ryttere med en åben annonce: { [riderId]: annonce }. */
  listings: Record<string, unknown>;
  /**
   * Aktive auktioner, holdet fører, der kan tage en seniorplads (leadingSeniorSeats).
   * null = ukendt (opslaget fejlede): så nævnes ledige pladser ikke.
   */
  leadingSeats?: number | null;
}

/** Auktion som holdet fører: kolonnerne fra auctions, som Mit hold henter. */
export interface LeadingAuction {
  is_youth?: boolean | null;
  reservation_squad?: string | null;
}

/**
 * Førende auktioner, der kan tage en seniorplads. Samme regel som databasen
 * (auction_effective_reservation_squad_8034): et bud er senior, medmindre det er
 * reserveret til U23/junior. En ungdomsauktion uden reservation tager en seniorplads,
 * så længe der er en; ellers går den til ungdomstruppen. Derfor tæller den med her,
 * og freeSeniorSeats stopper ved 0.
 */
export function leadingSeniorSeats(auctions: LeadingAuction[]): number {
  return auctions.filter((a) => a.reservation_squad == null || a.reservation_squad === "senior").length;
}

export interface SquadAction {
  key: SquadActionKey;
  count: number;
}

/** Ryttere der tæller mod truploftet: egne seniorer nu. Samme tal som i fanen ("25/30"). */
export function countsTowardCap(rider: SquadActionRider): boolean {
  return !rider._isIncoming && !rider.is_academy;
}

// En seniorplads i backendens regel (team_seat_commitment): senior-truppen, ikke akademi.
const holdsSeniorSeat = (rider: SquadActionRider) => !rider.is_academy && (rider.squad ?? "senior") === "senior";

/**
 * #9492: ledige pladser, som backenden ser dem, når et nyt seniorbud tjekkes
 * (getAuctionBidSquadBlock): egne seniorer, eller fremtidens trup (minus udgående, plus
 * indgående) hvis den er større, plus de auktioner holdet fører. Så kan et tryk på
 * "ledige pladser" aldrig føre til et bud, der afvises med squad_full_bid.
 */
export function freeSeniorSeats(riders: SquadActionRider[], squadCap: number, leadingSeats: number): number {
  const own = riders.filter((r) => !r._isIncoming && holdsSeniorSeat(r));
  const outgoing = own.filter((r) => r._isOutgoing).length;
  const incoming = riders.filter((r) => r._isIncoming && holdsSeniorSeat(r)).length;
  const base = Math.max(own.length, own.length - outgoing + incoming);
  return Math.max(0, squadCap - base - leadingSeats);
}

/** Kontrakten udløber efter denne sæson: mærket "Udløber", men ikke den, der allerede er udløbet. */
export function expiresAfterSeason(rider: SquadActionRider, seasonNumber: number | null): boolean {
  return countsTowardCap(rider)
    && contractExpiringBadgeKey(rider, seasonNumber) !== null
    && !isContractAwaitingRelease(rider.contract_end_season, seasonNumber);
}

/** Rytteren har en åben annonce på transferlisten (uanset trup). */
export function isOnTransferList(rider: SquadActionRider, listings: Record<string, unknown>): boolean {
  return !rider._isIncoming && Boolean(listings[rider.id]);
}

/** Hvilke ryttere tabellen viser, når der trykkes på punktet. */
export function matchesSquadAction(key: SquadFilterKey, rider: SquadActionRider, ctx: SquadActionContext): boolean {
  if (key === "contracts") return expiresAfterSeason(rider, ctx.seasonNumber);
  return isOnTransferList(rider, ctx.listings);
}

export function squadActions(riders: SquadActionRider[], ctx: SquadActionContext): SquadAction[] {
  // En helt tom trup har sin egen tomme tilstand med knapper til markedet.
  if (riders.length === 0) return [];
  const all: SquadAction[] = [
    { key: "places", count: ctx.leadingSeats == null ? 0 : freeSeniorSeats(riders, ctx.squadCap, ctx.leadingSeats) },
    { key: "contracts", count: riders.filter((r) => expiresAfterSeason(r, ctx.seasonNumber)).length },
    { key: "listed", count: riders.filter((r) => isOnTransferList(r, ctx.listings)).length },
  ];
  return all.filter((action) => action.count > 0);
}

/** Det aktive filter, eller null når dets punkt er forsvundet (fx annoncen er trukket). */
export function activeSquadAction(picked: SquadFilterKey | null, actions: SquadAction[]): SquadFilterKey | null {
  return picked && actions.some((action) => action.key === picked) ? picked : null;
}

/** Sumlinjens tal: en rytter uden kendt beløb tæller 0, så der aldrig står NaN. */
export function sumOf(values: unknown[]): number {
  return values.reduce<number>((sum, value) => sum + (Number.isFinite(Number(value)) ? Number(value) : 0), 0);
}

/** Gennemsnitsalderen af de viste ryttere; ryttere uden kendt alder tæller ikke med. */
export function averageAge(ages: (number | null | undefined)[]): number | null {
  const known = ages.filter((age): age is number => typeof age === "number" && Number.isFinite(age));
  return known.length === 0 ? null : known.reduce((sum, age) => sum + age, 0) / known.length;
}
