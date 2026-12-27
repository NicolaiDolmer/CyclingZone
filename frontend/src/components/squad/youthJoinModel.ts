// #8931 "Deltag": hvad fanen viser ud fra svaret fra GET /api/youth-seat.
//
// Ren .ts uden React, så hver tilstand kan prøves med node --test. Teksterne er nøgler i
// squad.json; komponenten (YouthJoinTab.tsx) sætter dem kun ind.
import { isYouthSquad, type YouthSquad } from "../../lib/youthSquadPages.ts";
import { youthSquadHref } from "./youthRoutes.ts";

export interface SeatRace { id: string; name: string; stages: number; startsAt: string }
export interface YouthSeat {
  squad: YouthSquad;
  status: "seated" | "waiting" | "short" | "full" | "preparing" | "ready" | "closed";
  required: number;
  /** Ryttere, der tæller med til de 6 (skadede tæller med). */
  startable: number;
  trainOnly: boolean;
  /** Får holdet pladsen med det samme? Nej, når ingen plads i gruppen er fri endnu. */
  startsNow: boolean;
  /** Egne ryttere på andre trupper og tilbud i akademiet, der kan hjælpe; kun når holdet mangler ryttere. */
  find: { junior: number; u23: number; senior: number; offers: number } | null;
  group: { id: number; name: string | null; letter: string | null; } | null;
  nextRaces: SeatRace[];
  /** Hvorfor et ventende hold ikke har en gruppe: mangler ryttere, alt er fyldt, grupperne lægges om, eller holdet er på pause. */
  waitingFor: "riders" | "places" | "groups" | "team" | null;
  /** ahead: klare hold foran i gruppen eller, uden en gruppe, i hele truppens kø. */
  wait: { ahead: number; raceId: string | null; raceName: string | null; until: string | null } | null;
  unavailable: { id: string; name: string; reason: "leaving" | "too_old" }[];
  joinedThisSeason: boolean;
  hasRaced: boolean;
}

const STATUSES = new Set<unknown>(["seated", "waiting", "short", "full", "preparing", "ready", "closed"]);

/** null = vis siden som i dag: kontakten er slukket, eller svaret er ikke til at stole på. */
export function parseYouthSeat(data: unknown): YouthSeat | null {
  const d = (data ?? {}) as Partial<YouthSeat> & { available?: boolean };
  if (d.available !== true || !STATUSES.has(d.status) || !isYouthSquad(d.squad)) return null;
  return { ...(d as YouthSeat), nextRaces: d.nextRaces ?? [], unavailable: d.unavailable ?? [] };
}

/** Et ventende hold skifter til Kør løb med pladsen, så dér er Fortryd vejen ud. Ellers kan valget altid ændres, som i dag. */
export const canChooseRaces = (seat: YouthSeat | null) => seat?.status !== "waiting";

/** Uden plads er der ingen løb, assistenten kan tilmelde til, så noten om Kun træning vises ikke. */
export const hasNoPlace = (seat: YouthSeat | null) =>
  seat != null && seat.status !== "seated" && seat.status !== "closed";

/** Et tryk uden svar (netfejl, timeout) kan være lykkedes alligevel. Pladsen afgør det. */
export const tookEffect = (action: "join" | "withdraw", seat: YouthSeat | null) =>
  seat != null && (action === "join" ? seat.status === "seated" || seat.status === "waiting" : seat.status !== "waiting");

export interface Sentence { key: string; params?: Record<string, string | number> }
export interface JoinView {
  kind: "ready" | "training" | "withdrawn" | "short" | "waiting" | "in" | "full" | "preparing";
  title: Sentence;
  /** Afsnit af hele sætninger. */
  text: Sentence[][];
  action: "join" | "withdraw" | "pick" | null;
}
interface ViewOptions {
  withdrawn: boolean;
  /** Er fanen den, manageren ser nu? Så forsvinder den ikke, når løbsvalget skifter. */
  open: boolean;
  /** endsSentence: datoen står sidst i sætningen. */
  day: (iso: string, endsSentence: boolean) => string;
}

/** Løbene under teksten. Et ventende hold ser ingen: det kan stadig få plads i en anden gruppe. */
export function listedRaces(seat: YouthSeat): SeatRace[] {
  return seat.status === "waiting" || (seat.status === "seated" && seat.trainOnly) || (seat.status === "ready" && !seat.startsNow) ? [] : seat.nextRaces;
}

/** Sætningen med holdets antal. Er det lavere end antallet i truppen, siger den også hvorfor (#9955). */
function countSentence(kind: "needs" | "have", { squad, required, startable, unavailable }: YouthSeat): Sentence {
  const params = { count: startable, ...(kind === "needs" ? { required } : {}) };
  if (!unavailable.length) return { key: `join.${kind}.${squad}`, params };
  const leaving = unavailable.filter((r) => r.reason === "leaving").length;
  const tooOld = unavailable.length - leaving;
  const why = leaving && tooOld ? "both" : leaving ? "leaving" : "tooOld";
  return { key: `join.${kind}Fewer.${squad}.${why}`, params: { ...params, leaving, tooOld } };
}

/** #9955: hvor mange ryttere holdet mangler, og reglen bag. null = det er ikke derfor, holdet er uden plads. */
export function riderShortage(seat: YouthSeat | null): { title: Sentence; needs: Sentence } | null {
  const signedUp = seat?.status === "waiting" && seat.waitingFor === "riders";
  if (!seat || (seat.status !== "short" && !signedUp)) return null;
  const { required, startable } = seat;
  return {
    title: { key: signedUp ? "join.title.signedUpShort" : "join.title.short", params: { count: required - startable } },
    needs: countSentence("needs", seat),
  };
}

/** null = ingen fane. */
export function joinView(seat: YouthSeat | null, { withdrawn, open, day }: ViewOptions): JoinView | null {
  if (!seat || seat.status === "closed") return null;
  const { squad, required } = seat;
  const have = countSentence("have", seat);
  const shortage = riderShortage(seat);
  const alsoTraining: Sentence[][] = seat.trainOnly ? [[{ key: "join.alsoTraining" }]] : [];
  const group = seat.group?.letter ?? seat.group?.name ?? "";
  const first = listedRaces(seat)[0];
  const nextRace: Sentence[] = first ? [{ key: "join.nextRace", params: { race: first.name, date: day(first.startsAt, true) } }] : [];

  const full: JoinView = { kind: "full", title: { key: "join.title.full" }, action: "join",
    text: [[have, { key: "join.signUp.full" }], ...alsoTraining] };

  switch (seat.status) {
    case "seated":
      // Fanen er for det hold, der lige er kommet med. Efter første løb er siden som før.
      if (!seat.joinedThisSeason || seat.hasRaced || (seat.trainOnly && !open)) return null;
      return { kind: "in", title: { key: "join.title.in", params: { group } }, action: first ? "pick" : null,
        text: seat.trainOnly ? [] : [first ? nextRace : [{ key: "join.noRaces" }]] };
    case "short": {
      const { title, needs } = shortage!;
      return { kind: "short", title, action: "join",
        text: [[needs], [{ key: "join.signUp.short", params: { required } }], ...alsoTraining] };
    }
    case "waiting": {
      const { raceName, until } = seat.wait ?? {};
      if (shortage) {
        return { kind: "waiting", title: shortage.title, action: "withdraw",
          text: [[shortage.needs], [{ key: "join.waiting.riders", params: { required } }], ...alsoTraining] };
      }
      // Pladserne gives efter ventetid, så ingen sætning lover en bestemt plads.
      const why: Sentence = seat.waitingFor === "places" ? { key: "join.waiting.places", params: { count: seat.wait?.ahead ?? 0 } }
        : seat.waitingFor ? { key: `join.waiting.${seat.waitingFor}` }
        : raceName && until && group ? { key: "join.waiting.race", params: { race: raceName, group, date: day(until, false) } }
        : { key: "join.waiting.notFree" };
      return { kind: "waiting", title: { key: "join.title.signedUp" }, action: "withdraw", text: [[why], ...alsoTraining] };
    }
    case "full":
      return full;
    case "preparing":
      return { kind: "preparing", title: { key: "join.title.preparing" }, action: "join",
        text: [[{ key: "join.signUp.preparing" }], ...alsoTraining] };
    default: {
      const switches = [{ key: "join.switch" }, ...nextRace];
      if (withdrawn) {
        return { kind: "withdrawn", title: { key: "join.title.withdrawn" }, action: "join",
          text: [[{ key: "join.withdrawn" }], ...(seat.trainOnly ? [switches] : [])] };
      }
      // Ingen plads kan gives nu: et løb er i gang, eller andre er foran. Holdet kommer i køen.
      if (!seat.startsNow) return full;
      if (seat.trainOnly) {
        return { kind: "training", title: { key: `join.title.training.${squad}` }, action: "join",
          text: [[{ key: "join.trainingPlace", params: { group } }], switches] };
      }
      return { kind: "ready", title: { key: "join.title.ready", params: { group } }, action: "join",
        text: [[have, ...nextRace]] };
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
