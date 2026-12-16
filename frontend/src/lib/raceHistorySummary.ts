// #6514 trin 2: ren model for løbssiden. Data kommer fra RPC'en
// race_history_summary (database/2026-12-08-6514-race-history-summary.sql):
// én request (målt 9/12: højst 45 KB, p95 136 ms) i stedet for alle race_results.
//
// Kanoniske tal: kun kørte udgaver; podie og trøjer er den endelige stilling;
// etapetal tæller kun etaper i etapeløb.

export type FinalType = "gc" | "points" | "mountain" | "young";
export const JERSEY_TYPES = ["points", "mountain", "young"] as const;
export type JerseyType = (typeof JERSEY_TYPES)[number];

/** Sæsonen følger af raceId via editions. Hold sendes kun for vinderen (gc 1). */
export interface SummaryFinal {
  raceId: string;
  type: FinalType;
  rank: number;
  riderId: string | null;
  name: string | null;
  nat: string | null;
  teamId: string | null;
  team: string | null;
}

export interface SummaryRiderSeason { season: number; raceId?: string; gc: number | null; stageWins: number }

export interface SummaryRider {
  key: string;
  name: string | null;
  nat: string | null;
  wins: number;
  podiums: number;
  jerseys: number;
  stageWins: number;
  stageTop3: number;
  points: number;
  seasons: SummaryRiderSeason[];
}

/**
 * Vinderen af én etape i én udgave (trin 3, fanen Etapevindere). Sæsonen
 * følger af raceId via summary'ens editions; to udgaver kan dele sæson.
 */
export interface StageWinner {
  raceId: string;
  stage: number;
  riderId: string | null;
  name: string | null;
  nat: string | null;
  teamId: string | null;
  team: string | null;
}

/** Et hold med top-3 i løbet (trin 3, fanen Hold). */
export interface SummaryTeam {
  /** Unik nøgle: team_id, eller "n:<holdnavn>" for AI-hold uden id. */
  key: string;
  /** null for resultater uden hold-id (AI-hold i de første sæsoner). */
  teamId: string | null;
  team: string | null;
  wins: number;
  podiums: number;
  stageWins: number;
  jerseys: number;
  teamWins: number;
  /** Udgaver med mindst én top-3 (pr. race_id). */
  editions: number;
}

/**
 * Fanerne Hold og Etapevindere (RPC race_history_tabs). Hentes først, når en
 * fane åbnes: uden division kan de fylde over 60 KB (målt 9/12), og
 * sidevisningen skal holde sig under 50 KB.
 */
export interface RaceHistoryTabs {
  stageWinners: StageWinner[];
  teams: SummaryTeam[];
}

export const EMPTY_TABS: RaceHistoryTabs = { stageWinners: [], teams: [] };

/** Normaliserer fane-svaret; RPC'en udelader tomme felter, her bliver de null. */
export function normalizeTabs(raw: unknown): RaceHistoryTabs {
  if (!raw || typeof raw !== "object") return EMPTY_TABS;
  const r = raw as Partial<RaceHistoryTabs>;
  return {
    stageWinners: Array.isArray(r.stageWinners)
      ? r.stageWinners.map((w) => ({ ...w, riderId: w.riderId ?? null, name: w.name ?? null, nat: w.nat ?? null, teamId: w.teamId ?? null, team: w.team ?? null }))
      : [],
    teams: Array.isArray(r.teams) ? r.teams.map((m) => ({ ...m, key: m.key ?? m.teamId ?? `n:${m.team}`, teamId: m.teamId ?? null, team: m.team ?? null, editions: m.editions ?? 0 })) : [],
  };
}

export interface RaceHistorySummary {
  editions: { season: number; raceId: string }[];
  finals: SummaryFinal[];
  riders: SummaryRider[];
  stageWinRecord: SummaryRider[];
}

export const EMPTY_SUMMARY: RaceHistorySummary = {
  editions: [], finals: [], riders: [], stageWinRecord: [],
};

/** Samme nøgle som RPC'en: rider_id, ellers "n:<navn>" (sæson 1-2 mangler id). */
export function riderKey(f: { riderId: string | null; name: string | null }): string {
  return f.riderId ?? `n:${f.name ?? ""}`;
}

/** rider_id fra en nøgle, eller null for ryttere uden id (ingen profil, intet flag). */
export function riderIdFromKey(key: string): string | null {
  return key.startsWith("n:") ? null : key;
}

/** Normaliserer RPC-svaret, så manglende felter aldrig vælter siden. */
export function normalizeSummary(raw: unknown): RaceHistorySummary {
  if (!raw || typeof raw !== "object") return EMPTY_SUMMARY;
  const r = raw as Partial<RaceHistorySummary>;
  return {
    editions: Array.isArray(r.editions) ? r.editions : [],
    // RPC'en udelader tomme felter; her bliver de null igen.
    finals: Array.isArray(r.finals)
      ? r.finals.map((f) => ({ ...f, riderId: f.riderId ?? null, name: f.name ?? null, nat: f.nat ?? null, teamId: f.teamId ?? null, team: f.team ?? null }))
      : [],
    riders: Array.isArray(r.riders) ? r.riders.map((x) => ({ ...x, seasons: Array.isArray(x.seasons) ? x.seasons : [] })) : [],
    stageWinRecord: Array.isArray(r.stageWinRecord) ? r.stageWinRecord : [],
  };
}

export interface StageRow { stage: number; byRace: Map<string, StageWinner> }

/**
 * Etapevindere som etape × udgave (samme tidsakse som palmarès). Nøglen er
 * raceId, så to udgaver i samme sæson (hver sin division) får hver sin kolonne.
 * Rækkerne er alle etaper, der er kørt i mindst én udgave; en udgave uden
 * etapen får ingen celle (vises som en streg).
 */
export function stageRows(t: RaceHistoryTabs): StageRow[] {
  const rows = new Map<number, StageRow>();
  for (const w of t.stageWinners) {
    let row = rows.get(w.stage);
    if (!row) { row = { stage: w.stage, byRace: new Map() }; rows.set(w.stage, row); }
    if (!row.byRace.has(w.raceId)) row.byRace.set(w.raceId, w);
  }
  return [...rows.values()].sort((a, b) => a.stage - b.stage);
}

/**
 * Sidste etape med en vinder pr. udgave. Udgaver har forskelligt antal etaper
 * (fx 21 i sæson 1, 17 i sæson 6); etaper efter den sidste blev aldrig kørt og
 * må ikke vises som "ingen vinder".
 */
export function lastStageByRace(t: RaceHistoryTabs): Map<string, number> {
  const last = new Map<string, number>();
  for (const w of t.stageWinners) last.set(w.raceId, Math.max(last.get(w.raceId) ?? 0, w.stage));
  return last;
}

/**
 * Divisionen bag en udgave. Uden valgt division har samme sæson flere udgaver,
 * og så er det divisionen, der skiller dem ad.
 */
export interface EditionDivision { tier: number; poolIndex: number; label: string | null; youth: boolean }

interface RawEditionRace {
  id: string;
  squad?: string | null;
  division?: { tier?: number | null; pool_index?: number | null; label?: string | null } | null;
}

/** raceId -> division ud fra races-rækkerne. Løb uden division får ingen post. */
export function divisionsByRace(races: readonly RawEditionRace[]): Map<string, EditionDivision> {
  const out = new Map<string, EditionDivision>();
  for (const r of races) {
    if (!r.division) continue;
    out.set(r.id, {
      tier: r.division.tier ?? 0,
      poolIndex: r.division.pool_index ?? 0,
      label: r.division.label ?? null,
      youth: r.squad === "u23" || r.squad === "junior",
    });
  }
  return out;
}

const NO_DIVISIONS: ReadonlyMap<string, EditionDivision> = new Map();

export interface EditionRow {
  season: number;
  raceId: string;
  /** Kun sat, når siden viser flere divisioner på én gang. */
  division: EditionDivision | null;
  podium: [SummaryFinal | null, SummaryFinal | null, SummaryFinal | null];
  jerseys: Record<JerseyType, SummaryFinal | null>;
}

/** Én række pr. kørt udgave, nyeste først og derefter efter division: podie + trøjevindere. */
export function editionRows(s: RaceHistorySummary, divisions: ReadonlyMap<string, EditionDivision> = NO_DIVISIONS): EditionRow[] {
  const order = (raceId: string) => {
    const d = divisions.get(raceId);
    return d ? d.tier * 100 + d.poolIndex : Number.MAX_SAFE_INTEGER;
  };
  const byRace = new Map<string, SummaryFinal[]>();
  for (const f of s.finals) {
    const list = byRace.get(f.raceId);
    if (list) list.push(f); else byRace.set(f.raceId, [f]);
  }
  return [...s.editions]
    .sort((a, b) => b.season - a.season || order(a.raceId) - order(b.raceId))
    .map((e) => {
      const fs = byRace.get(e.raceId) ?? [];
      const gc = (rank: number) => fs.find((f) => f.type === "gc" && f.rank === rank) ?? null;
      const jersey = (type: JerseyType) => fs.find((f) => f.type === type && f.rank === 1) ?? null;
      return {
        season: e.season,
        raceId: e.raceId,
        division: divisions.get(e.raceId) ?? null,
        podium: [gc(1), gc(2), gc(3)],
        jerseys: { points: jersey("points"), mountain: jersey("mountain"), young: jersey("young") },
      };
    });
}

/** En kørt udgave uden en eneste slutplacering vises som "Ingen resultater". */
export function editionHasResults(r: EditionRow): boolean {
  return r.podium.some(Boolean) || JERSEY_TYPES.some((type) => r.jerseys[type]);
}

/** Hvilke trøjer løbet faktisk har uddelt (endagsløb har typisk ingen). */
export function awardedJerseys(rows: EditionRow[]): JerseyType[] {
  return JERSEY_TYPES.filter((type) => rows.some((r) => r.jerseys[type]));
}

export interface RecordHolder { key: string; riderId: string | null; name: string | null; nat: string | null }
export interface CountRecord { count: number; holders: RecordHolder[] }

export interface RaceRecords {
  mostWins: CountRecord | null;
  mostStageWins: CountRecord | null;
  overallAndYouth: CountRecord | null;
  /**
   * knownPodiums/totalPodiums: hvor mange podiepladser der har en nationalitet.
   * Ryttere uden id (sæson 1-2) har ingen, så rekorden kan bygge på en del af dem.
   */
  strongestNation: { nat: string; podiums: number; jerseys: number; knownPodiums: number; totalPodiums: number } | null;
}

const holderOf = (f: { riderId: string | null; name: string | null; nat: string | null }): RecordHolder =>
  ({ key: riderKey(f), riderId: f.riderId, name: f.name, nat: f.nat });

/**
 * Rekordlinjen (wireframe B). Alle tal læses fra de endelige stillinger, ikke
 * fra top 25, så en rekord aldrig afhænger af listens længde.
 */
export function raceRecords(s: RaceHistorySummary, rows: EditionRow[] = editionRows(s)): RaceRecords {
  // Flest samlede sejre.
  const wins = new Map<string, { holder: RecordHolder; count: number }>();
  for (const r of rows) {
    const w = r.podium[0];
    if (!w) continue;
    const k = riderKey(w);
    const cur = wins.get(k);
    if (cur) cur.count += 1; else wins.set(k, { holder: holderOf(w), count: 1 });
  }
  const maxWins = Math.max(0, ...[...wins.values()].map((v) => v.count));
  const mostWins = maxWins > 0
    ? { count: maxWins, holders: [...wins.values()].filter((v) => v.count === maxWins).map((v) => v.holder) }
    : null;

  // Flest etapesejre (RPC'en sender alle, der deler rekorden).
  const rec = s.stageWinRecord.filter((r) => r.stageWins > 0);
  const mostStageWins = rec.length > 0
    ? { count: rec[0].stageWins, holders: rec.map((r) => ({ key: r.key, riderId: riderIdFromKey(r.key), name: r.name, nat: r.nat })) }
    : null;

  // Vandt både samlet og ungdomstrøjen i samme udgave.
  const both = rows.filter((r) => r.podium[0] && r.jerseys.young && riderKey(r.podium[0]) === riderKey(r.jerseys.young));
  const bothHolders = new Map<string, RecordHolder>();
  for (const r of both) bothHolders.set(riderKey(r.podium[0]!), holderOf(r.podium[0]!));
  const overallAndYouth = both.length > 0 ? { count: both.length, holders: [...bothHolders.values()] } : null;

  // Stærkeste nation: flest podiepladser, så flest trøjer.
  const nations = new Map<string, { podiums: number; jerseys: number }>();
  let knownPodiums = 0;
  let totalPodiums = 0;
  for (const r of rows) {
    for (const p of r.podium) {
      if (!p) continue;
      totalPodiums += 1;
      if (!p.nat) continue;
      knownPodiums += 1;
      const n = nations.get(p.nat) ?? { podiums: 0, jerseys: 0 };
      n.podiums += 1;
      nations.set(p.nat, n);
    }
    for (const type of JERSEY_TYPES) {
      const j = r.jerseys[type];
      if (!j?.nat) continue;
      const n = nations.get(j.nat) ?? { podiums: 0, jerseys: 0 };
      n.jerseys += 1;
      nations.set(j.nat, n);
    }
  }
  let strongestNation: RaceRecords["strongestNation"] = null;
  for (const [nat, n] of [...nations.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!strongestNation || n.podiums > strongestNation.podiums
      || (n.podiums === strongestNation.podiums && n.jerseys > strongestNation.jerseys)) {
      strongestNation = { nat, ...n, knownPodiums, totalPodiums };
    }
  }

  return { mostWins, mostStageWins, overallAndYouth, strongestNation };
}
