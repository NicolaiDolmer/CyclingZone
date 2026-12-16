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

export interface RaceHistorySummary {
  editions: { season: number; raceId: string }[];
  finals: SummaryFinal[];
  riders: SummaryRider[];
  stageWinRecord: SummaryRider[];
}

export const EMPTY_SUMMARY: RaceHistorySummary = { editions: [], finals: [], riders: [], stageWinRecord: [] };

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

export interface EditionRow {
  season: number;
  raceId: string;
  podium: [SummaryFinal | null, SummaryFinal | null, SummaryFinal | null];
  jerseys: Record<JerseyType, SummaryFinal | null>;
}

/** Én række pr. kørt udgave, nyeste først: podie + trøjevindere. */
export function editionRows(s: RaceHistorySummary): EditionRow[] {
  const byRace = new Map<string, SummaryFinal[]>();
  for (const f of s.finals) {
    const list = byRace.get(f.raceId);
    if (list) list.push(f); else byRace.set(f.raceId, [f]);
  }
  return [...s.editions]
    .sort((a, b) => b.season - a.season)
    .map((e) => {
      const fs = byRace.get(e.raceId) ?? [];
      const gc = (rank: number) => fs.find((f) => f.type === "gc" && f.rank === rank) ?? null;
      const jersey = (type: JerseyType) => fs.find((f) => f.type === type && f.rank === 1) ?? null;
      return {
        season: e.season,
        raceId: e.raceId,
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
