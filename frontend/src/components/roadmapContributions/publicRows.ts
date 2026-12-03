export const metrics = ["rated", "shipped", "strong", "authored"] as const;
export type Metric = (typeof metrics)[number];
export type Period = "season" | "all";
export type Contribution = { handle: string } & Record<Metric, number>;

export function readPublicRows(payload: unknown): Contribution[] {
  if (
    !payload ||
    typeof payload !== "object" ||
    Object.keys(payload).length !== 1 ||
    !("rows" in payload) ||
    !Array.isArray(payload.rows)
  )
    throw new Error("Invalid leaderboard");
  const seen = new Set<string>();
  return payload.rows.map((row) => {
    if (
      !row ||
      typeof row !== "object" ||
      Object.keys(row).length !== 5 ||
      typeof row.handle !== "string" ||
      !row.handle.trim() ||
      seen.has(row.handle) ||
      !metrics.every((key) => Number.isSafeInteger(row[key]) && row[key] >= 0)
    ) {
      throw new Error("Invalid public row");
    }
    seen.add(row.handle);
    return {
      handle: row.handle,
      rated: row.rated,
      shipped: row.shipped,
      strong: row.strong,
      authored: row.authored,
    };
  });
}

export function sortRows(rows: readonly Contribution[], column: Metric, ascending: boolean) {
  return [...rows].sort(
    (a, b) =>
      (a[column] - b[column]) * (ascending ? 1 : -1) ||
      (a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0)
  );
}
