// #8931: beskeden til managerhold, der står til at miste deres plads i ungdomsløbene i sæson 7.
// Samme regel som selve omlægningen: mindst seks ryttere i den nye sæson og ikke "Train only".
// Rene funktioner. Teksten er godkendt af ejeren, og tallene regnes ud lige før afsendelsen.
import { MIN_RACE_ENTRIES } from "./raceAutopick.js";
import { YOUTH_PLAN_SQUADS, youthTeamsForSeason, type YouthSeasonState } from "./youthSeasonState8931.ts";
import type { YouthSquad } from "./youthSeasonGroups8931.ts";

/** Fristen, som teksten nævner: lørdag 26. december kl. 17 dansk tid, samme øjeblik som sæsonskiftet. */
export const YOUTH_SEAT_DEADLINE = "2026-12-26T16:00:00.000Z";
export const YOUTH_SEAT_TARGET_SEASON = 7;

export interface SquadAtRisk {
  squad: YouthSquad;
  /** Ryttere i truppen næste sæson, hvis ingen flere kontrakter forlænges. */
  riders: number;
  /** Ryttere, der kun mangler en forlængelse for at tælle med. */
  expiring: number;
  trainOnly: boolean;
}
export interface TeamAtRisk { teamId: string; squads: SquadAtRisk[] }

/** Managerhold med plads i dag, som ikke beholder den, hvis intet ændrer sig før skiftet. */
export function youthTeamsAtRisk(state: YouthSeasonState): TeamAtRisk[] {
  if (state.activeSeason >= state.targetSeason) throw new Error("Sæsonskiftet er sket, så beskeden er for sent på den");
  const extended: YouthSeasonState = {
    ...state,
    riders: state.riders.map((r) => (r.contract_end_season === null ? r : { ...r, contract_end_season: Math.max(r.contract_end_season, state.targetSeason) })),
  };
  const byTeam = new Map<string, SquadAtRisk[]>();
  for (const squad of YOUTH_PLAN_SQUADS) {
    const ifExtended = new Map(youthTeamsForSeason(extended, squad).map((t) => [t.id, t.riders]));
    for (const team of youthTeamsForSeason(state, squad)) {
      if (team.isAi || team.poolId === null) continue;
      if (team.riders >= MIN_RACE_ENTRIES && !team.trainOnly) continue;
      const risk = { squad, riders: team.riders, expiring: (ifExtended.get(team.id) ?? team.riders) - team.riders, trainOnly: team.trainOnly };
      byTeam.set(team.id, [...(byTeam.get(team.id) ?? []), risk]);
    }
  }
  return [...byTeam].map(([teamId, squads]) => ({ teamId, squads })).sort((a, b) => (a.teamId < b.teamId ? -1 : 1));
}

const OLDEST: Readonly<Record<YouthSquad, number>> = Object.freeze({ junior: 18, u23: 22 });

function lineEn({ squad, riders, expiring, trainOnly }: SquadAtRisk): string {
  const team = squad === "junior" ? "junior" : "U23", missing = MIN_RACE_ENTRIES - riders;
  const label = squad === "junior" ? "Junior" : "U23";
  if (missing <= 0) return `${label}: your team is set to Train only. Open your ${team} team and set Races to Enter races.`;
  const have = riders === 0 ? "no riders" : riders === 1 ? "1 rider" : `${riders} riders`;
  const contracts = expiring === 1 ? "1 contract expires" : `${expiring} contracts expire`;
  const it = expiring === 1 ? "it" : "them";
  const parts = expiring >= missing
    ? [`you will have ${have}, because ${contracts}. Extend ${expiring === 1 ? "it" : expiring === missing ? "all of them" : `at least ${missing} of them`} under Contracts on My Team.`]
    : [
      `you will have ${have}, so you need ${missing} more.`,
      ...(expiring > 0 ? [`${contracts}, and you can extend ${it} under Contracts on My Team.`] : []),
      `You can ${expiring > 0 ? "also " : ""}sign riders who are ${OLDEST[squad]} or younger next season.`,
    ];
  if (trainOnly) parts.push("Your team is also set to Train only, so set Races to Enter races.");
  return `${label}: ${parts.join(" ")}`;
}

function lineDa({ squad, riders, expiring, trainOnly }: SquadAtRisk): string {
  const team = squad === "junior" ? "juniorhold" : "U23-hold", missing = MIN_RACE_ENTRIES - riders;
  const label = squad === "junior" ? "Junior" : "U23";
  if (missing <= 0) return `${label}: dit hold står på Kun træning. Åbn dit ${team}, og sæt Løb til Kør løb.`;
  const have = riders === 0 ? "ingen ryttere" : riders === 1 ? "1 rytter" : `${riders} ryttere`;
  const contracts = expiring === 1 ? "1 kontrakt udløber" : `${expiring} kontrakter udløber`;
  const them = expiring === 1 ? "den" : "dem";
  const parts = expiring >= missing
    ? [`du får ${have}, fordi ${contracts}. Forlæng ${expiring === 1 ? "den" : expiring === missing ? "dem alle" : `mindst ${missing} af dem`} under Kontrakter på Mit Hold.`]
    : [
      `du får ${have}, så du mangler ${missing}.`,
      ...(expiring > 0 ? [`${contracts}, og du kan forlænge ${them} under Kontrakter på Mit Hold.`] : []),
      `Du kan ${expiring > 0 ? "også " : ""}hente ryttere, der er højst ${OLDEST[squad]} år næste sæson.`,
    ];
  if (trainOnly) parts.push("Dit hold står også på Kun træning, så sæt Løb til Kør løb.");
  return `${label}: ${parts.join(" ")}`;
}

/** Én besked pr. hold, også når begge trupper er ramt. Dansk til 'da', ellers engelsk. */
export function buildYouthSeatNotice(squads: readonly SquadAtRisk[], language: string | null): { title: string; message: string } {
  if (squads.length === 0) throw new Error("Ingen trup at skrive om");
  const both = squads.length > 1, only = squads[0].squad;
  // Indbakken viser ikke linjeskift for denne type, så teksten er skrevet til at blive læst i ét stræk.
  if (language === "da") {
    return {
      title: `Du er ved at miste din plads i ${both ? "junior- og U23-løbene" : only === "junior" ? "juniorløbene" : "U23-løbene"}`,
      message: [
        "I sæson 7 skal et hold have mindst 6 ryttere og stå på Kør løb for at beholde sin plads.",
        ...squads.map(lineDa),
        "Fristen er lørdag 26. december kl. 17. Derefter overtager et computerhold pladsen. Vil du hellere kun træne, skal du ikke gøre noget.",
      ].join("\n\n"),
    };
  }
  return {
    title: `You are about to lose your place in the ${both ? "junior and U23" : only === "junior" ? "junior" : "U23"} races`,
    message: [
      "In season 7, a team needs at least 6 riders and must be set to Enter races to keep its place.",
      ...squads.map(lineEn),
      "The deadline is Saturday 26 December at 17:00 Danish time. After that, a computer team takes the place. If you are happy to train only, you don't need to do anything.",
    ].join("\n\n"),
  };
}
