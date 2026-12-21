// #5087. To rent fiktive øjeblikke i samme klub. Ingen ændring af standardpreview.
// Brug /teams/team-rival?club=day1 eller ?club=s4 (starten af sæson fem).
import { ACTIVE_SEASON, RIDERS, RIVAL_TEAM, SEED_TRANSFER_HISTORY } from "./seedData.js";
import { PREVIEW_YOUTH_RIDERS } from "./youthSquadsMock.ts";
import { seasonReferenceYear } from "../lib/riderAge.js";

type Squad = "Senior" | "U23" | "Junior";
type Person = [string, string, string, number, boolean?];
const original: Person[] = [
  ["Jonas", "Vang", "dk", 2008], ["Mads", "Birk", "dk", 2009],
  ["Elias", "Lund", "se", 2010], ["Felix", "Holm", "no", 2009],
  ["Jules", "Morel", "fr", 2008], ["Oscar", "Lind", "dk", 2010],
];
const seniors: Person[] = [
  ["Luca", "Riva", "it", 2003], ["Erik", "Dahl", "no", 2004, true],
  ["Theo", "Marin", "fr", 2002], ["Hugo", "Costa", "pt", 2001],
  ["Bram", "de Wit", "nl", 2000], ["Filip", "Berg", "se", 2003],
  ["Nils", "Koch", "de", 2004], ["Iker", "Vidal", "es", 2002, true],
];
const juniors: Person[] = [
  ["Aksel", "Riis", "dk", 2012], ["Emil", "Skov", "dk", 2013],
  ["Owen", "Price", "gb", 2012], ["Anton", "Sund", "se", 2014],
  ["Piet", "Vos", "nl", 2013], ["Leon", "Roux", "fr", 2014],
];

export function clubScene(key: string | null) {
  if (key !== "day1" && key !== "s4") return null;
  const mature = key === "s4";
  const number = mature ? 5 : 1;
  const year = seasonReferenceYear(number)!;
  const team = { ...RIVAL_TEAM, name: "Nordvik Cycling", manager_name: "Alma Friis", division: mature ? 2 : 3 };
  const make = (squad: Squad, [firstname, lastname, nation, born, listed = false]: Person) => {
    const id = "nv-" + lastname.toLowerCase().replaceAll(" ", "-");
    const examples = squad === "Senior" ? [...RIDERS, ...PREVIEW_YOUTH_RIDERS.slice(0, 3)] : PREVIEW_YOUTH_RIDERS;
    const example = examples[(born + firstname.charCodeAt(0)) % examples.length];
    return {
      id, firstname, lastname, team_id: team.id, team, nationality_code: nation,
      birthdate: born + "-04-12", age: year - born, is_u25: year - born <= 25,
      squad, listed, is_academy: squad !== "Senior", pending_team_id: null,
      primary_type: example.primary_type, secondary_type: null,
      market_value: example.market_value, rider_derived_abilities: example.rider_derived_abilities,
    };
  };
  const riders = mature ? [
    make("Senior", original[0]), ...seniors.map(p => make("Senior", p)),
    make("U23", original[2]), { ...make("U23", original[3]), listed: true },
    make("U23", original[5]), ...juniors.map(p => make("Junior", p)),
  ] : original.map(p => make("Junior", p));
  const history = (mature ? [5, 1, 8, 3] : []).map((rank, i) => ({
    team_id: team.id, id: "nv-s" + (i + 1), season: { number: i + 1, status: "completed" },
    rank_in_division: rank, division: i < 2 ? 3 : 2, pool: { label: i < 2 ? "3A" : "2A" },
  }));
  riders.sort((a, b) => b.market_value - a.market_value);
  const former = mature ? [make("U23", original[1]), make("U23", original[4])].map(r => ({
    id: r.id, firstname: r.firstname, lastname: r.lastname,
  })) : [];
  // I dette eksempel har manageren selv valgt oprykningen og delt den.
  const honour = mature ? history[1] : null;
  const season = { ...ACTIVE_SEASON, number, season_number: number, name: "Season " + number };
  const now = { team_id: team.id, id: "nv-now", division: team.division,
    total_points: 0, stage_wins: 0, gc_wins: 0, races_completed: 0, season: { number, status: "active" } };
  return { team, riders, former, history, honour, now, season };
}

export function clubPreview(page: Location, request: string, single: boolean) {
  const manager = page.pathname === "/managers/" + RIVAL_TEAM.id;
  if (!manager && page.pathname !== "/teams/" + RIVAL_TEAM.id) return;
  if (!page.search.includes("club=")) return;
  const scene = clubScene(new URLSearchParams(page.search).get("club"));
  if (!scene) return;
  const { team, riders, season, history, now, former } = scene;
  const { searchParams: q, pathname } = new URL(request, page.origin);
  const eq = "eq." + team.id;
  const rows = (items: unknown[]) => single ? items[0] ?? null : items;
  if (pathname === "/rest/v1/rpc/founder_public_list") return [];
  if (pathname === "/api/rankings/global" && q.get("team_id") === team.id) return { data: [] };
  if (pathname === "/api/managers/" + team.id) {
    return { team, user: { username: team.manager_name, id: team.user_id },
      riders, season_history: history, achievements: [], transfer_activity: [] };
  }
  if (pathname === "/api/teams/" + team.id + "/transfer-history") {
    return former.map((rider, i) => ({ ...SEED_TRANSFER_HISTORY[0], id: "nv-out-" + i, rider,
      season_number: i + 3, counterparty: { id: "nv-away", name: "Kysten", is_ai: false } }));
  }
  if (!pathname.startsWith("/rest/v1/")) return;
  const table = pathname.slice("/rest/v1/".length);
  if (table === "teams" && q.get("id") === eq) return rows([team]);
  if (table === "seasons" && q.get("number") === "gt.0") return rows([season]);
  if (table === "riders" && q.get("pending_team_id") === eq) return rows([]);
  if (q.get("team_id") !== eq) return;
  if (table === "riders") return rows(riders);
  if (table === "season_standings") return rows([now, ...history.slice().reverse()]);
  if (table === "global_rank_mv" || table === "hall_of_fame") return rows([]);
}
