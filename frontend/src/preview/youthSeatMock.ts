// #8931: preview- og prøvedata til fanen "Deltag". Hold, ryttere og løb er opdigtede eksempler.
//
// Slukket som standard, ligesom kontakten youth_join: siden er som i dag. På preview tændes en
// tilstand med ?youthSeat=ready (se SEAT_STATES; off slukker); valget huskes.
import type { YouthSeat } from "../components/squad/youthJoinModel.ts";
import { previewYouthSquadsPayload } from "./youthSquadsMock.ts";
import type { YouthSquad } from "../lib/youthSquadPages.ts";

export const SEAT_STATES = ["ready", "short", "training", "training-short", "waiting", "full", "preparing",
  "waiting-riders", "waiting-places", "waiting-groups", "waiting-team", "in"] as const;
export type SeatState = (typeof SEAT_STATES)[number];

const RIVALS = ["Brabant Wielerclub", "Costa Verde", "Étoile du Léman", "Nordkyst Racing", "Team Alderbrook"];
const RACES: Record<YouthSquad, YouthSeat["nextRaces"]> = {
  junior: [
    { id: "youth-race-j1", name: "De Vlaamse Ronde", stages: 1, startsAt: "2026-12-31T18:20:00Z" },
    { id: "youth-race-j2", name: "Giro della Penisola", stages: 4, startsAt: "2027-01-02T14:20:00Z" },
    { id: "youth-race-j3", name: "L'Enfer du Nord", stages: 1, startsAt: "2027-01-08T18:20:00Z" },
  ],
  u23: [
    { id: "youth-race-u1", name: "Classique des Collines", stages: 1, startsAt: "2027-01-01T18:20:00Z" },
    { id: "youth-race-u2", name: "Ronde der Polders", stages: 3, startsAt: "2027-01-04T14:20:00Z" },
    { id: "youth-race-u3", name: "Gran Premio Serrano", stages: 1, startsAt: "2027-01-09T18:20:00Z" },
  ],
};

export function previewYouthSeat(squad: YouthSquad, state: SeatState, over: Partial<YouthSeat> = {}): YouthSeat {
  const short = state === "short" || state === "training-short" || state === "waiting-riders";
  const queued = state === "waiting-riders" ? "riders" : state === "waiting-places" ? "places" : state === "waiting-groups" ? "groups"
    : state === "waiting-team" ? "team" : null;
  const placed = !short && !queued && state !== "full" && state !== "preparing";
  const races = RACES[squad];
  const startable = short ? 4 : squad === "junior" ? 7 : 9;
  return {
    squad, required: 6, startable, startsNow: state !== "waiting", waitingFor: queued,
    status: queued || state === "waiting" ? "waiting" : short ? "short" : state === "in" ? "seated" : state === "training" ? "ready" : state as YouthSeat["status"],
    trainOnly: state === "training" || state === "training-short",
    joinedThisSeason: state === "in", hasRaced: false,
    group: placed ? {
      id: squad === "junior" ? 912 : 922, name: squad === "junior" ? "Junior Group B" : "U23 Group B", letter: "B",
      managers: RIVALS.length + (state === "in" ? 1 : 0), computerTeams: 24 - RIVALS.length,
      rivals: RIVALS.map((name, i) => ({ id: `youth-rival-${i + 1}`, name })),
    } : null,
    nextRaces: !placed ? [] : state === "waiting" ? races.slice(2) : races,
    wait: state === "waiting" ? { ahead: 0, raceId: races[1].id, raceName: races[1].name, until: "2027-01-05T14:20:00Z" }
      : queued && queued !== "team" ? { ahead: queued === "places" ? 2 : 0, raceId: null, raceName: null, until: null } : null,
    unavailable: !short ? [] : [squad === "junior"
      ? { id: "youth-jun-2", name: "Théo Garnier", reason: "leaving" }
      : { id: "youth-u23-3", name: "Mateo Ferrer", reason: "leaving" }],
    find: short ? { junior: squad === "u23" ? 3 : 0, u23: squad === "junior" ? 1 : 0, senior: squad === "u23" ? 1 : 0, offers: 3 } : null,
    ...over,
  };
}

/** Trupperne med det antal ryttere, som fanen siger (den på vej væk tæller med i truppen). */
export function previewSeatSquads(state: SeatState) {
  const size = (squad: YouthSquad) => {
    const seat = previewYouthSeat(squad, state);
    return seat.startable + seat.unavailable.length;
  };
  return previewYouthSquadsPayload({ u23: size("u23"), junior: size("junior") });
}

/** Før og efter tilmeldingen, når der ikke er en plads nu. */
const QUEUES: SeatState[][] = [["short", "waiting-riders", "training-short"], ["full", "waiting-places"], ["preparing", "waiting-groups"]];

/** Et tryk på knappen, som serveren ville svare. */
export function previewSeatAnswer(squad: YouthSquad, method: string, state: SeatState | null = null) {
  // Et hold på pause, der fortryder, kan ikke tilmelde sig igen, så fanen forsvinder.
  if (state === "waiting-team" && method === "DELETE") {
    return { outcome: { status: "withdrawn" }, seat: previewYouthSeat(squad, state, { status: "closed", waitingFor: null }) };
  }
  const queue = QUEUES.find((pair) => state !== null && pair.includes(state));
  if (queue) {
    return method === "DELETE" ? { outcome: { status: "withdrawn" }, seat: previewYouthSeat(squad, queue[0]) }
      : { outcome: { status: "waiting", groupId: null }, seat: previewYouthSeat(squad, queue[1]) };
  }
  return method === "DELETE"
    ? { outcome: { status: "withdrawn" }, seat: previewYouthSeat(squad, "ready", { startsNow: false }) }
    : { outcome: { status: "accepted" }, seat: previewYouthSeat(squad, "in") };
}

/** Den valgte tilstand på preview, eller null (slukket). */
export function previewSeatState(search: string, storage: Pick<Storage, "getItem" | "setItem">): SeatState | null {
  const picked = new URLSearchParams(search).get("youthSeat");
  if (picked) storage.setItem("cz_mock_youth_seat", picked);
  const state = storage.getItem("cz_mock_youth_seat");
  return SEAT_STATES.find((s) => s === state) ?? null;
}
