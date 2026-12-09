export const metrics = ["rated", "shipped", "strong", "authored"] as const;
export const columns = ["handle", ...metrics] as const;
export type SortColumn = (typeof columns)[number];
export type Metric = (typeof metrics)[number];
export type Period = "season" | "all";
export type Contribution = { teamId: number; handle: string } & Record<Metric, number>;

export function readPublicRows(payload: unknown): Contribution[] {
  if (
    !payload ||
    typeof payload !== "object" ||
    Object.keys(payload).length !== 1 ||
    !("rows" in payload) ||
    !Array.isArray(payload.rows)
  )
    throw new Error("Invalid leaderboard");
  const teamIds = new Set<number>();
  return payload.rows.map((row) => {
    if (
      !row ||
      typeof row !== "object" ||
      Object.keys(row).length !== 6 ||
      !Number.isSafeInteger(row.teamId) || row.teamId <= 0 || teamIds.has(row.teamId) ||
      typeof row.handle !== "string" ||
      !row.handle.trim() ||
      !metrics.every((key) => Number.isSafeInteger(row[key]) && row[key] >= 0)
    ) {
      throw new Error("Invalid public row");
    }
    teamIds.add(row.teamId);
    return {
      teamId: row.teamId,
      handle: row.handle,
      rated: row.rated,
      shipped: row.shipped,
      strong: row.strong,
      authored: row.authored,
    };
  });
}

export function sortRows(rows: readonly Contribution[], column: SortColumn, ascending: boolean, locale?: string) {
  const names = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  const direction = ascending ? 1 : -1;
  return [...rows].sort((a, b) => {
    const nameOrder = names.compare(a.handle, b.handle);
    const order = column === "handle" ? nameOrder : a[column] - b[column];
    return order * direction || nameOrder || a.teamId - b.teamId;
  });
}
