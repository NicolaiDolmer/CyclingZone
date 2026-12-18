// #9329: opdigtede ryttere til Rytterranglistens test og billeder. Mockens egne
// to ryttere er for få til at vise rul, fast overskrift og skinne. Ingen spillerdata.

const FIRST = ["Anton", "Bastien", "Carlos", "Daan", "Emil", "Felix", "Gianni", "Henrik", "Ivo", "Jonas", "Kasper", "Luca", "Mads", "Nils", "Oscar", "Pieter", "Quentin", "Rasmus", "Sander", "Tobias"];
const LAST = ["Lindqvist", "Moreau", "Castellanos", "van der Heijden", "Sørensen", "Baumgartner", "Rossetti", "Halvorsen", "Novak", "Vermeulen"];
const NATIONS = ["dk", "fr", "es", "nl", "no", "de", "it", "be", "si", "gb"];
// team-e2e er mock-managerens eget hold (rækken får «mit hold»-markeringen).
const TEAMS = [
  { id: "team-e2e", name: "E2E Racing", is_ai: false, division: 2, league_division_id: 2 },
  { id: "team-rival", name: "Regression VC", is_ai: false, division: 2, league_division_id: 2 },
  { id: "team-north-9329", name: "Northwind Cycling", is_ai: false, division: 1, league_division_id: 1 },
  { id: "team-ai-9329", name: "Preview Cirrus Pro Cycling", is_ai: true, division: 3, league_division_id: 3 },
  null,
];

export type RankingRider = {
  id: string;
  firstname: string;
  lastname: string;
  birthdate: string;
  nationality_code: string;
  is_u25: boolean;
  is_retired: boolean;
  team: (typeof TEAMS)[number];
};

export function rankingRiders(count = 60): RankingRider[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `rider-9329-${i + 1}`,
    firstname: FIRST[i % FIRST.length],
    lastname: LAST[(i * 3) % LAST.length],
    birthdate: `${1993 + (i % 12)}-0${1 + (i % 9)}-1${i % 9}`,
    nationality_code: NATIONS[i % NATIONS.length],
    is_u25: i % 12 >= 8,
    is_retired: false,
    team: TEAMS[i % TEAMS.length],
  }));
}

/** Sæsontal pr. rytter; point falder med placeringen, så standardsorteringen er rækkefølgen. */
export function rankingStats(riders: RankingRider[]) {
  return riders.map((r, i) => ({
    rider_id: r.id,
    points: 2400 - i * 37,
    prize_earned: 310000 - i * 4900,
    stage_wins: Math.max(0, 6 - Math.floor(i / 4)),
    gc_wins: i % 7 === 0 ? 2 : i % 5 === 0 ? 1 : 0,
    classic_wins: i % 6 === 1 ? 2 : i % 4 === 1 ? 1 : 0,
    pts_wins: i % 9 === 2 ? 1 : 0,
    mtn_wins: i % 11 === 3 ? 1 : 0,
    young_wins: i % 12 >= 8 && i % 2 === 0 ? 1 : 0,
    yellow_days: i % 7 === 0 ? 9 - (i % 5) : 0,
    green_days: i % 9 === 2 ? 6 : 0,
    polka_days: i % 11 === 3 ? 5 : 0,
    white_days: i % 12 >= 8 ? 3 : 0,
    top3: Math.max(0, 14 - Math.floor(i / 3)),
    top10: Math.max(1, 30 - Math.floor(i / 2)),
  }));
}
