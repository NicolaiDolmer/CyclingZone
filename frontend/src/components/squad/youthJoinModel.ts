// #8931 "Deltag": hvad fanen viser ud fra svaret fra GET /api/youth-seat.
//
// Ren .ts uden React, så hver tilstand kan prøves med node --test. Teksterne er nøgler i
// squad.json; komponenten (YouthJoinTab.tsx) sætter dem kun ind.
import { isYouthSquad, type YouthSquad } from "../../lib/youthSquadPages.ts";
import { youthSquadHref } from "./youthRoutes.ts";

export interface SeatRace { id: string; name: string; stages: number; startsAt: string }
export interface YouthSeat {
  squad: YouthSquad;
  status: "seated" | "waiting" | "short" | "full" | "ready" | "closed";
  required: number;
  /** Ryttere, der tæller med til de 6 (skadede tæller med). */
  startable: number;
  trainOnly: boolean;
  /** Får holdet pladsen med det samme? Nej, når ingen plads i gruppen er fri endnu. */
  startsNow: boolean;
  /** Egne ryttere på andre trupper og tilbud i akademiet, der kan hjælpe; kun når holdet mangler ryttere. */
  find: { junior: number; u23: number; senior: number; offers: number } | null;
  group: { id: number; name: string | null; letter: string | null; managers: number; computerTeams: number; rivals: { id: string; name: string }[] } | null;
  nextRaces: SeatRace[];
  wait: { ahead: number; raceId: string | null; raceName: string | null; until: string | null } | null;
  unavailable: { id: string; name: string; reason: "leaving" | "too_old" }[];
  joinedThisSeason: boolean;
  hasRaced: boolean;
}

const STATUSES = new Set<unknown>(["seated", "waiting", "short", "full", "ready", "closed"]);

/** null = vis siden som i dag: kontakten er slukket, eller svaret er ikke til at stole på. */
export function parseYouthSeat(data: unknown): YouthSeat | null {
  const d = (data ?? {}) as Partial<YouthSeat> & { available?: boolean };
  if (d.available !== true || !STATUSES.has(d.status) || !isYouthSquad(d.squad)) return null;
  return { ...(d as YouthSeat), nextRaces: d.nextRaces ?? [], unavailable: d.unavailable ?? [] };
}

/** Uden plads er der ingen løb at vælge til eller fra, så "Kør løb / Kun træning" skjules. */
export const hasNoPlace = (seat: YouthSeat | null) =>
  seat != null && (seat.status === "ready" || seat.status === "short" || seat.status === "waiting" || seat.status === "full");

/** Et tryk uden svar (netfejl, timeout) kan være lykkedes alligevel. Pladsen afgør det. */
export const tookEffect = (action: "join" | "withdraw", seat: YouthSeat | null) =>
  seat != null && (action === "join" ? seat.status === "seated" || seat.status === "waiting" : seat.status !== "waiting");

export interface Sentence { key: string; params?: Record<string, string | number> }
export interface JoinView {
  kind: "ready" | "training" | "withdrawn" | "short" | "waiting" | "in" | "full";
  title: Sentence;
  /** Afsnit af hele sætninger. */
  text: Sentence[][];
  action: "join" | "withdraw" | "pick" | null;
}
interface ViewOptions {
  withdrawn: boolean;
  /** endsSentence: datoen står sidst i sætningen. */
  day: (iso: string, endsSentence: boolean) => string;
}

/** Løbene under teksten. Et ventende hold ser kun det næste, når det er med, og kun når datoen er kendt. */
export function listedRaces(seat: YouthSeat): SeatRace[] {
  if (seat.status === "ready" && !seat.startsNow) return [];
  if (seat.status === "waiting") return seat.wait?.until ? seat.nextRaces.slice(0, 1) : [];
  return seat.nextRaces;
}

/** null = ingen fane. */
export function joinView(seat: YouthSeat | null, { withdrawn, day }: ViewOptions): JoinView | null {
  if (!seat || seat.status === "closed") return null;
  const { squad } = seat;
  const group = seat.group?.letter ?? seat.group?.name ?? "";
  const first = listedRaces(seat)[0];
  const nextRace: Sentence[] = first ? [{ key: "join.nextRace", params: { race: first.name, date: day(first.startsAt, true) } }] : [];

  switch (seat.status) {
    case "seated":
      // Fanen er for det hold, der lige er kommet med. Efter første løb er siden som før.
      if (!seat.joinedThisSeason || seat.hasRaced || seat.trainOnly) return null;
      return { kind: "in", title: { key: "join.title.in", params: { group } }, action: first ? "pick" : null,
        text: [first ? nextRace : [{ key: "join.noRaces" }]] };
    case "short":
      return { kind: "short", title: { key: "join.title.short", params: { count: seat.required - seat.startable } }, action: null,
        text: [[{ key: `join.needs.${squad}`, params: { count: seat.startable, required: seat.required } }],
          ...(seat.trainOnly ? [[{ key: "join.alsoTraining" }]] : [])] };
    case "waiting": {
      const { raceName, until } = seat.wait ?? {};
      return { kind: "waiting", title: { key: "join.title.waiting", params: { group } }, action: "withdraw",
        text: [[raceName && until ? { key: "join.waiting.race", params: { race: raceName, date: day(until, false) } } : { key: "join.waiting.notFree" }]] };
    }
    case "full":
      return { kind: "full", title: { key: "join.title.full" }, action: null, text: [[{ key: "join.full" }]] };
    default: {
      const start = seat.startsNow ? nextRace : [{ key: "join.notFree" }];
      const switches = [{ key: "join.switch" }, ...start];
      if (withdrawn) {
        return { kind: "withdrawn", title: { key: "join.title.withdrawn" }, action: "join",
          text: [[{ key: "join.withdrawn" }], ...(seat.trainOnly ? [switches] : [])] };
      }
      if (seat.trainOnly) {
        return { kind: "training", title: { key: `join.title.training.${squad}` }, action: "join",
          text: [[{ key: "join.trainingPlace", params: { group } }], switches] };
      }
      return { kind: "ready", title: { key: "join.title.ready", params: { group } }, action: "join",
        text: [[{ key: `join.have.${squad}`, params: { count: seat.startable } }, ...start]] };
    }
  }
}

export interface FindWay { kind: "junior" | "u23" | "senior" | "academy" | "auctions"; to: string; count: number | null }

/** Vejene til flere ryttere. En vej vises kun, når den findes; auktioner er der altid. */
export function waysToFind({ squad, find }: YouthSeat): FindWay[] {
  const moves: FindWay[] = [
    { kind: squad === "junior" ? "u23" : "junior", to: youthSquadHref(squad === "junior" ? "u23" : "junior"), count: find?.[squad === "junior" ? "u23" : "junior"] ?? 0 },
    { kind: "senior", to: "/team", count: find?.senior ?? 0 },
    { kind: "academy", to: "/academy", count: find?.offers ?? 0 },
  ];
  return [...moves.filter((w) => (w.count ?? 0) > 0), { kind: "auctions", to: "/auctions", count: null }];
}
