// #6514 · Løbshistorik (Resultater → Arkiv bag race_library_v2). Ren model uden
// React/IO, så `node --test` kan loade den.
//
// Ejer-beslutning 15/10: kun afsluttede løb; pr. løb vindere pr. sæson, dit
// bedste resultat, forsvarende mester og terræn (ejer 14:06: "Afgøres i" udgår,
// terrænkolonnen dækker den; samme terrænsprog som kalenderens løbskort). Ingen km. Søgning og
// paginering genbruger idéerne fra codex/6514-loebsbibliotek (PR #6636):
// accent-uafhængig navnesøgning og faste sider.
//
// "Et løb" er en familie af udgaver med samme navn og løbstype i én pulje, én
// udgave pr. sæson. Vindere og placeringer læses af race_results:
//   - endagsløb: result_type "gc" ved etape 1 (kanonisk, GAME_INVARIANTS)
//   - etapeløb:  result_type "gc" ved løbets sidste etape (højeste stage_number),
//     samme regel som løbssiden ("endeligt klassement = højeste etape-nummer").

import { raceTerrain, type RaceTerrain } from "./racePeek.ts";

export interface HistoryRace {
  id: string;
  name: string;
  race_type?: string | null;
  race_class?: string | null;
  stages?: number | null;
  season_number?: number | null;
}
export interface ResultRow {
  race_id: string;
  stage_number?: number | null;
  result_type?: string | null;
  rank?: number | null;
  rider_id?: string | null;
  rider_name?: string | null;
  team_name?: string | null;
}
export interface ProfileRow { race_id: string; stage_number?: number | null; profile_type?: string | null }
export interface EditionWinner { riderId: string | null; name: string | null; teamName: string | null }
export interface Edition { raceId: string; season: number | null; winner: EditionWinner | null; myRank: number | null }
export interface Champion extends EditionWinner { season: number | null; raceId: string }
export interface HistoryRow {
  key: string;
  name: string;
  raceType: string | null;
  raceClass: string | null;
  stages: number;
  latestSeason: number | null;
  editions: Edition[];
  myBest: { rank: number; season: number | null; raceId: string } | null;
  terrain: RaceTerrain[];
  champion: Champion | null;
}

/** Accent- og tegn-uafhængig søgenøgle: "Tour de l'Hexagone" ≈ "tour de lhexagone". */
export function normalizeRaceName(s: unknown): string {
  return String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export function matchesSearch(name: string, query: string): boolean {
  const q = normalizeRaceName(query);
  return q === "" || normalizeRaceName(name).includes(q);
}

// #6514 (ejer 8/12): søgningen skal finde løb i ALLE divisioner, ikke kun den valgte
// pulje (Grand Tours findes kun i Division 1). Serveren kan ikke fjerne accenter, så
// vi spørger med et løst ilike-mønster af søgningens "sikre" tegn i rækkefølge og
// filtrerer præcist med matchesSearch bagefter. Bogstaver, der kan have accent eller
// cedille (a e i o u y c n s z), springes over i mønstret, så "iberica" også rammer
// "Ibérica". Returnerer null, når søgningen er for kort til at være meningsfuld.
const ACCENTABLE = new Set(["a", "e", "i", "o", "u", "y", "c", "n", "s", "z"]);
export function crossPoolSearchPattern(query: string): string | null {
  const q = normalizeRaceName(query);
  if (q.length < 3) return null;
  const safe = [...q].filter((ch) => !ACCENTABLE.has(ch));
  // Kun accent-bogstaver (fx "saison"): brug dem som de er i stedet for "%", der
  // ville hente alle løb. Kan misse en accentueret stavning i andre divisioner.
  const chars = safe.length ? safe : [...q];
  return `%${chars.join("%")}%`;
}

export interface PoolRaceRow {
  name: string;
  race_type?: string | null;
  race_class?: string | null;
  stages?: number | null;
  league_division_id: number | null;
}
export interface OtherPoolMatch {
  key: string;
  name: string;
  raceType: string | null;
  raceClass: string | null;
  stages: number;
  poolId: number;
  editions: number;
}

/**
 * Træffere i andre puljer end den viste: ét løb (navn + type) pr. pulje med antal
 * afsluttede udgaver. Den viste pulje udelades (den står allerede i tabellen).
 * Sorteret efter pulje-rækkefølgen (division først), derefter navn.
 */
export function otherPoolMatches(
  rows: readonly PoolRaceRow[], query: string, currentPoolId: number | null, poolOrder: readonly number[],
): OtherPoolMatch[] {
  if (!normalizeRaceName(query)) return [];
  const byKey = new Map<string, OtherPoolMatch>();
  for (const r of rows) {
    if (r.league_division_id == null || r.league_division_id === currentPoolId) continue;
    if (!matchesSearch(r.name, query)) continue;
    const key = `${r.league_division_id}|${r.race_type ?? ""}|${r.name}`;
    const cur = byKey.get(key);
    if (cur) { cur.editions += 1; continue; }
    byKey.set(key, {
      key, name: r.name, raceType: r.race_type ?? null, raceClass: r.race_class ?? null,
      stages: Number(r.stages) || 1, poolId: r.league_division_id, editions: 1,
    });
  }
  const rank = (id: number) => { const i = poolOrder.indexOf(id); return i === -1 ? Number.MAX_SAFE_INTEGER : i; };
  return [...byKey.values()].sort((a, b) => rank(a.poolId) - rank(b.poolId) || a.name.localeCompare(b.name));
}

const isStageRace = (race: HistoryRace | undefined) => race?.race_type === "stage_race";
// Motoren gemmer ALTID den endelige klassifikation som "gc" (endagsløb: etape 1).
const primaryType = (_race: HistoryRace | undefined) => "gc";

/** Sidste etapes nummer pr. løb ud fra rank-1-rækkerne (gc for etapeløb). */
export function finalStageByRace(races: readonly HistoryRace[] = [], winnerRows: readonly ResultRow[] = []): Map<string, number> {
  const byId = new Map(races.map((r) => [r.id, r]));
  const out = new Map<string, number>();
  for (const row of winnerRows) {
    const race = byId.get(row.race_id);
    if (!race || row.result_type !== primaryType(race)) continue;
    const n = Number(row.stage_number) || 1;
    const cur = out.get(row.race_id);
    if (cur === undefined || n > cur) out.set(row.race_id, n);
  }
  return out;
}

/** Udgavens vinder: rank 1 i den primære klassifikation ved sidste etape. */
function editionWinner(race: HistoryRace, rows: readonly ResultRow[], finalStage: number): EditionWinner | null {
  const want = primaryType(race);
  const hit = rows.find((r) => r.result_type === want && Number(r.rank) === 1
    && (Number(r.stage_number) || 1) === finalStage);
  if (!hit) return null;
  return { riderId: hit.rider_id ?? null, name: hit.rider_name || null, teamName: hit.team_name || null };
}

/** Bygger løbshistorikken: én række pr. løb, nyeste udgave først, så navn. */
const familyKey = (race: HistoryRace): string => `${race.name}|${race.race_type ?? ""}`;

// #7693: ruten er den nyeste udgaves, også når den ikke er kørt endnu. Ellers viser
// et løb sidste sæsons rute, indtil årets udgave er afsluttet. Vindere og placeringer
// tæller stadig kun afsluttede udgaver.
function newestRouteEditions(races: readonly HistoryRace[], upcoming: readonly HistoryRace[]): Map<string, HistoryRace[]> {
  const known = new Set(races.map(familyKey));
  const byFamily = new Map<string, HistoryRace[]>();
  for (const race of [...races, ...upcoming]) {
    const key = familyKey(race);
    if (!known.has(key)) continue;
    const list = byFamily.get(key) ?? [];
    list.push(race);
    byFamily.set(key, list);
  }
  for (const list of byFamily.values()) list.sort((a, b) => (b.season_number ?? 0) - (a.season_number ?? 0));
  return byFamily;
}

/** Id'er at hente ruter for: pr. familie den nyeste udgave og den før, hvis den nyeste ingen rute har. */
export function routeEditionIds(races: readonly HistoryRace[], upcoming: readonly HistoryRace[] = []): string[] {
  return [...newestRouteEditions(races, upcoming).values()].flatMap((list) => list.slice(0, 2).map((r) => r.id));
}

export function buildRaceHistory({ races = [], upcoming = [], winnerRows = [], myRows = [], profiles = [] }: {
  races?: readonly HistoryRace[];
  upcoming?: readonly HistoryRace[];
  winnerRows?: readonly ResultRow[];
  myRows?: readonly ResultRow[];
  profiles?: readonly ProfileRow[];
} = {}): HistoryRow[] {
  const finals = finalStageByRace(races, winnerRows);
  const winnersByRace = groupBy(winnerRows, (r) => r.race_id);
  const mineByRace = groupBy(myRows, (r) => r.race_id);
  const profilesByRace = groupBy(profiles, (p) => p.race_id);
  const routeEditions = newestRouteEditions(races, upcoming);

  const families = new Map<string, HistoryRace[]>();
  for (const race of races) {
    const key = familyKey(race);
    const list = families.get(key) ?? [];
    list.push(race);
    families.set(key, list);
  }

  const rows: HistoryRow[] = [];
  for (const [key, editions] of families) {
    editions.sort((a, b) => (b.season_number ?? 0) - (a.season_number ?? 0));
    const latest = editions[0];
    const eds: Edition[] = editions.map((race) => {
      const finalStage = finals.get(race.id) ?? 1;
      const mine = (mineByRace.get(race.id) || [])
        .filter((r) => r.result_type === primaryType(race) && (Number(r.stage_number) || 1) === finalStage)
        .map((r) => Number(r.rank))
        .filter((n) => Number.isFinite(n) && n > 0);
      return {
        raceId: race.id,
        season: race.season_number ?? null,
        winner: editionWinner(race, winnersByRace.get(race.id) || [], finalStage),
        myRank: mine.length ? Math.min(...mine) : null,
      };
    });

    // Dit bedste: laveste placering; ved lighed den nyeste sæson.
    let myBest: HistoryRow["myBest"] = null;
    for (const ed of eds) {
      if (ed.myRank == null) continue;
      if (!myBest || ed.myRank < myBest.rank) myBest = { rank: ed.myRank, season: ed.season, raceId: ed.raceId };
    }

    // Terræn og etapeantal: den nyeste udgave med en offentliggjort rute (#7693).
    const withProfiles = (routeEditions.get(key) ?? editions).find((r) => (profilesByRace.get(r.id) || []).length > 0);
    const profileTypes = withProfiles ? (profilesByRace.get(withProfiles.id) || []).map((p) => p.profile_type) : [];

    const row: HistoryRow = {
      key,
      name: latest.name,
      raceType: latest.race_type ?? null,
      raceClass: latest.race_class ?? null,
      stages: (withProfiles ?? latest).stages ?? 1,
      latestSeason: latest.season_number ?? null,
      editions: eds,
      myBest,
      terrain: raceTerrain(profileTypes),
      champion: null,
    };
    row.champion = defendingChampion(row);
    rows.push(row);
  }

  rows.sort((a, b) => (b.latestSeason ?? 0) - (a.latestSeason ?? 0) || a.name.localeCompare(b.name));
  return rows;
}

// Forsvarende mester = vinderen af den NYESTE udgave. Har den nyeste udgave
// ingen registreret vinder, er der ingen forsvarende mester (aldrig en ældre).
export function defendingChampion(row: Pick<HistoryRow, "editions"> | null | undefined): Champion | null {
  const latest = row?.editions?.[0];
  return latest?.winner ? { ...latest.winner, season: latest.season, raceId: latest.raceId } : null;
}

export const HISTORY_PAGE_SIZE = 25;

/** Side `page` (0-baseret) af rækkerne + tællere til "Viser 1-25 af 61". */
export function paginate<T>(rows: readonly T[] = [], page = 0, size = HISTORY_PAGE_SIZE) {
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const p = Math.min(Math.max(0, page), pages - 1);
  const from = p * size;
  return { rows: rows.slice(from, from + size), page: p, pages, total, from: total ? from + 1 : 0, to: Math.min(from + size, total) };
}

function groupBy<T>(list: readonly T[], keyFn: (item: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const item of list || []) {
    const k = keyFn(item);
    const arr = m.get(k) ?? [];
    arr.push(item);
    m.set(k, arr);
  }
  return m;
}
