// #9119: rækkerne i Rapporter-tabellen, som ren data (testes i scoutReportRows.test.ts).
// Én række pr. rytter. Kilder: missioners shortlists (completed, kind "mission")
// og enkelt-rytter-undersøgelser (teamHistory). Seneste rapport vinder kilde og
// dato; topfund bevares, hvis en mission kårede rytteren. Rækker uden rytter
// (serveren har fjernet en skjult rytter: rider_id null) springes over.

export type ScoutReportRow = {
  riderId: string;
  source: "mission" | "single";
  date: string | null;
  missionCriteria: unknown;
  isTop: boolean;
};

type Mission = {
  kind?: string;
  completed_at?: string | null;
  mission_criteria?: unknown;
  result?: { shortlist?: string[] | null; top_rider_id?: string | null } | null;
};

type History = { rider_id?: string | null; completed_at?: string | null };

function newer(a: string | null, b: string | null): boolean {
  const am = a ? Date.parse(a) : 0;
  const bm = b ? Date.parse(b) : 0;
  return am > bm;
}

export function buildScoutReportRows({ completed, teamHistory }: { completed: Mission[] | null | undefined; teamHistory: History[] | null | undefined }): ScoutReportRow[] {
  const byRider = new Map<string, ScoutReportRow>();
  const put = (row: ScoutReportRow) => {
    const prev = byRider.get(row.riderId);
    if (!prev) { byRider.set(row.riderId, row); return; }
    const isTop = prev.isTop || row.isTop;
    byRider.set(row.riderId, newer(row.date, prev.date) ? { ...row, isTop } : { ...prev, isTop });
  };
  for (const m of completed ?? []) {
    if (m?.kind !== "mission") continue;
    for (const id of m.result?.shortlist ?? []) {
      if (!id) continue;
      put({ riderId: id, source: "mission", date: m.completed_at ?? null, missionCriteria: m.mission_criteria ?? null, isTop: id === m.result?.top_rider_id });
    }
  }
  for (const h of teamHistory ?? []) {
    if (!h?.rider_id) continue;
    put({ riderId: h.rider_id, source: "single", date: h.completed_at ?? null, missionCriteria: null, isTop: false });
  }
  return [...byRider.values()];
}
