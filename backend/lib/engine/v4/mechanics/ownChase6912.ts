// backend/lib/engine/v4/mechanics/ownChase6912.ts
// #6912 (KUN s5_profiles_v3 + kontakten breakaway_hold_6912, SLUKKET): et hold koerer forrest og jager
// dagens udbrud paa en bjergetape.
//
// Ejer 3/11: "en spillers egen jag-ordre virker altid". Foer jagede ingen et ufarligt udbrud paa bjerg,
// heller ikke hold paa Jag. Reglen ligger oven i den almindelige jagt og holdreglen (additivt, 11/10).
//
// Hvem:  hold hvis manager har valgt Jag, og ét hold der selv gaar i gang, i etapeloeb og endagsloeb (ejer 23/12,
//        selfTeamIds). Det venter, naar holdene paa Jag allerede jager mindst saa staerkt, som det selv ville:
//        andres arbejde taeller med (ejer 22/12), og en ordre om Jag goer aldrig jagten svagere.
//        I et etapeloeb sender det kun én hjaelper frem, for der er en dag i morgen; i et endagsloeb koerer det
//        med fuld styrke (ejer 23/12). Managerens Jag er altid fuld styrke.
// Hvor:  i favoritgruppen, fra feltet holder op med at give udbruddet plads, til den sidste stigning begynder.
//        Dér afgoer klatrerne etapen. Kan et hold jage, faar et ufarligt udbrud ikke mere plads end andre, og
//        koerer holdet foerst forrest, giver feltet slet ikke mere: ellers koerte hjaelperne forrest i et felt,
//        der lod udbruddet koere. Aldrig mod en egen rytter foran, og filmen siger hvorfor (aheadGroups6912).
// Fart:  efter behov. Fuld fart, naar forspringet er stort for de km, der er tilbage til stigningen, og
//        roligere, jo taettere udbruddet er, men aldrig langsommere, end hjaelperne betaler for: et udbrud lige
//        foran bliver hentet i stedet for at haenge. Der er ingen graense, hvor en ordre om Jag intet goer.
// Kraft: hjaelpernes antal, friskhed og motor mod udbrydernes. Et hold mere hjaelper, men mindre end det
//        foerste: der er kun plads til faa forrest. Er hjaelperne brugt op, stopper jagten.
//
// Kaptajnen koerer aldrig forrest. Det goer en rytter i fri rolle, og en hjaelper som manageren har bedt spare
// sig, heller ikke. Ryttere bag favoritterne taber kun den tid, jagten henter paa udbruddet.
// REN: ingen IO, ingen rng, muterer intet input. Al uafgjorthed ender i compareIds.

import type { Entrant, RaceGroup, RiderState } from "../types.ts";
import { compareIds } from "../../../compareIds.ts";
import { favouriteGroup6912, type TuningOf6912 } from "./breakawayHold6912.ts";
import type { FrontWork6912 } from "./frontWork6912.ts";
import { TEAM_REACTION_TUNING } from "./teamChaseReaction.ts";

/** Reglens knapper. Belaeg og maalinger er private (balance-internals). */
export const OWN_CHASE_6912_TUNING = Object.freeze({
  secondsPerKmToFoot: 6,
  closingSecondsPerKm: 1.5,
  nextTeamShare: 0.25,
  maxWorkers: 4,
  /** Et hold, der selv gaar i gang i et etapeloeb, saetter én hjaelper frem (ejer 23/12). I et endagsloeb er der ingen dag i morgen. */
  selfWorkersStageRace: 1,
  /** Motorens egen graense for en hjaelper, der er brugt op. */
  minFreshness: TEAM_REACTION_TUNING.minWorkerFreshness,
  minIntensity: 0.4,
  relativeEngineBounds: [0.5, 1.5] as readonly [number, number],
});

const KM_EPSILON = 1e-6;
const LEADER_ROLES: ReadonlySet<string> = new Set(["captain", "sprint_captain", "co_captain"]);

export type OwnChaseResult6912 = {
  groups: RaceGroup[];
  work: FrontWork6912 | null;
  /** Holdene der koerte forrest i stykket. */
  teamIds: string[];
  /** Sekunder jagten tog af forspringet i stykket. */
  closed: number;
};

type StanceOrder = { team_id: string; breakaway_stance: "chase" | "neutral" | "let_go"; own_stance_6912?: true };

/**
 * Hvem der jager udbruddet: holdene paa Jag, og dem der selv maa gaa i gang, stoerst chance for etapen foerst ("Lad gaa" er et nej).
 * Et hold med en rytter foran jager det aldrig (se aheadGroups6912): en ordre om Jag staar stille (stoppedTeamIds).
 */
export function chasingTeams6912(input: {
  orders: readonly StanceOrder[];
  ownAheadTeamIds: ReadonlySet<string>;
  /** Holdenes chance for etapen: samme maal som vurderingen af jagten (assignChase6912). */
  interestByTeam: () => ReadonlyMap<string, number>;
}): { teamIds: Set<string>; stoppedTeamIds: string[]; selfTeamIds: string[] } {
  const free = (teamId: string) => !input.ownAheadTeamIds.has(teamId);
  const ordered = input.orders.filter((o) => o.breakaway_stance === "chase" && o.own_stance_6912 === true).map((o) => o.team_id);
  const teamIds = new Set(ordered.filter(free)), stoppedTeamIds = ordered.filter((id) => !free(id));
  const letGo = new Set(input.orders.filter((o) => o.breakaway_stance === "let_go").map((o) => o.team_id));
  const selfTeamIds = [...input.interestByTeam()]
    .filter(([id, interest]) => interest > 0 && !letGo.has(id) && !teamIds.has(id) && free(id))
    .sort((a, b) => b[1] - a[1] || compareIds(a[0], b[0]))
    .map(([id]) => id);
  return { teamIds, stoppedTeamIds, selfTeamIds };
}

/** Et holds hjaelpere, der koerer forrest, og deres kraft mod udbrydernes (0..1). */
type Crew6912 = { teamId: string; riderIds: string[]; pull: number };

/** Holdene der vil jage dagens forreste udbrud, og loebet, som det er i stykket. */
export type Chase6912 = {
  /** Hold hvis manager har valgt Jag, og som ikke selv har en rytter foran. */
  teamIds: ReadonlySet<string>;
  /**
   * Hold uden ordre, der maa tage jagten selv, stoerst chance for etapen foerst. Kun det foerste, der kan,
   * koerer, og den bedste klatrer blandt dets friske hjaelpere bliver hos kaptajnen.
   */
  selfTeamIds: readonly string[];
  /** Endagsloeb: dér koerer holdet, der selv gaar i gang, med fuld styrke. */
  oneDay: boolean;
  /** Dem der ikke jager i dag: fri rolle, bedt om at spare sig, og kaptajnens sidste hjaelper (aldrig paa et hold med managerens Jag). */
  spared: { has(riderId: string): boolean };
  /** Hvor den sidste stigning begynder. */
  footKm: number;
  segment: { from_km: number; to_km: number };
  entrants: Readonly<Record<string, Entrant>>;
  riders: Readonly<Record<string, RiderState>>;
  favourites: () => readonly { rider_id: string; rank: number }[];
  workOf: (riderId: string) => number;
  engineOf: (riderId: string) => number;
  breakEngine: number;
};

const strongestFirst = (crews: readonly Crew6912[]) => crews.filter((c) => c.pull > 0).sort((a, b) => b.pull - a.pull || compareIds(a.teamId, b.teamId));
/** Holdenes samlede kraft, staerkest foerst. Der er kun plads til faa forrest, saa hvert hold mere hjaelper mindre. */
const strengthOf = (crews: readonly Crew6912[], share: number) => crews.reduce((sum, c, i) => sum + c.pull * share ** i, 0);

/** Holdene der koerer forrest i stykket, staerkest foerst, og gruppen de koerer i. Null, naar ingen vil eller kan. */
export function chasingCrews6912(input: Chase6912 & { groups: readonly RaceGroup[] }, t: TuningOf6912<typeof OWN_CHASE_6912_TUNING> = OWN_CHASE_6912_TUNING): { ref: RaceGroup; crews: Crew6912[] } | null {
  if (input.teamIds.size + input.selfTeamIds.length === 0 || input.segment.to_km > input.footKm + KM_EPSILON) return null;
  const ref = favouriteGroup6912(input.groups, input.favourites());
  if (!ref) return null;

  const fresh = (id: string): number => {
    const f = input.riders[id]?.team_cp_factor;
    return Number.isFinite(f) ? Math.max(0, Math.min(1, f as number)) : 1;
  };
  const climbing = (id: string) => input.entrants[id].abilities.climbing ?? 0;
  const [lo, hi] = t.relativeEngineBounds;
  const engine = (id: string) => (input.breakEngine > 0 ? Math.max(lo, Math.min(hi, input.engineOf(id) / input.breakEngine)) : 1);
  const crewOf = (teamId: string, ordered: boolean): Crew6912 => {
    const able = ref.rider_ids
      .filter((id) => input.entrants[id]?.team_id === teamId && input.riders[id]?.status === "racing" && !LEADER_ROLES.has(input.entrants[id].role)
        && input.workOf(id) >= 1 && fresh(id) >= t.minFreshness && !input.spared.has(id))
      .sort((a, b) => fresh(b) - fresh(a) || compareIds(a, b));
    const stays = ordered ? undefined : [...able].sort((a, b) => climbing(b) - climbing(a) || compareIds(a, b))[0];
    const riderIds = able.filter((id) => id !== stays).slice(0, ordered || input.oneDay ? t.maxWorkers : t.selfWorkersStageRace);
    return { teamId, riderIds, pull: Math.min(1, riderIds.reduce((sum, id) => sum + fresh(id) * engine(id), 0) / t.maxWorkers) };
  };
  const ordered = strongestFirst([...input.teamIds].map((id) => crewOf(id, true)));
  const self = input.selfTeamIds.map((id) => crewOf(id, false)).find((c) => c.pull > 0);
  const crews = self && strengthOf(ordered, t.nextTeamShare) < self.pull ? strongestFirst([...ordered, self]) : ordered;
  return crews.length > 0 ? { ref, crews } : null;
}

/** Ét stykke af etapen for dagens forreste udbrud. */
export function ownChase6912(input: Chase6912 & {
  groups: RaceGroup[];
  /** Dagens forreste udbrud (frontBreakaway6912). */
  breakaway: RaceGroup;
  /** Hvor jagten begynder i stykket: feltet giver ikke laengere udbruddet plads. */
  fromKm: number;
  /** Nedkoerslen mod maal har sit eget loft (timeModel.ts); reglen lukker ikke oven i det. */
  descentFinish: boolean;
  /** Loebets egen skala for forspring (endagsloebets loft), se progressChase. */
  scale: number;
  /** Faa mand foran er lettere at hente (smallBreakPaceV3). */
  closingScale: number;
  /** Hvor meget udbruddets forspring voksede i stykket, foer nogen jagede. */
  grownSeconds: number;
}, t: TuningOf6912<typeof OWN_CHASE_6912_TUNING> = OWN_CHASE_6912_TUNING): OwnChaseResult6912 {
  const { groups, segment } = input;
  const none: OwnChaseResult6912 = { groups, work: null, teamIds: [], closed: 0 };
  const front = groups.find((g) => g.id === input.breakaway.id);
  const chase = input.descentFinish || !front ? null : chasingCrews6912(input, t);
  if (!front || !chase) return none;
  const { ref, crews } = chase;
  const km = segment.to_km - input.fromKm;
  const gap = ref.gap_seconds - front.gap_seconds;
  if (!(gap > 0) || !(km > 0)) return none;

  const full = strengthOf(crews, t.nextTeamShare) * t.closingSecondsPerKm * km * input.scale * input.closingScale;
  const farAway = t.secondsPerKmToFoot * Math.max(0, input.footKm - (input.fromKm + segment.to_km) / 2) * input.scale;
  const closed = Math.min(gap, full * Math.max(t.minIntensity, gap >= farAway ? 1 : gap / farAway));
  const target = ref.gap_seconds - closed;
  const share = Math.max(t.minIntensity, Math.min(1, closed / full));
  // Som i holdreglen: grupper mellem udbruddet og favoritgruppen koeres op af den. Den del der kun standser
  // vaeksten, er ikke et ryk, saa ryttere bag favoritterne beholder deres afstand til dem.
  const kept = Math.min(closed, Math.max(0, input.grownSeconds));
  return {
    closed, teamIds: crews.map((c) => c.teamId),
    groups: groups.map((g) => {
      if (g.kind === "breakaway" || g.gap_seconds <= target) return g;
      return { ...g, gap_seconds: g.gap_seconds <= ref.gap_seconds ? target : g.gap_seconds - kept };
    }),
    work: { groupId: ref.id, km, byRider: new Map(crews.flatMap((c) => c.riderIds.map((id) => [id, share] as const))) },
  };
}
