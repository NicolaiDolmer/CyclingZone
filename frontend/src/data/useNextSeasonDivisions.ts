import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase.ts";
import { fetchAllRows } from "../lib/supabasePagination.js";
import type { Tables } from "../types/database.types.ts";

type Season = Pick<Tables<"seasons">, "id" | "number" | "status">;
type DivisionRow = Pick<Tables<"season_standings">, "team_id" | "division">;
type DivisionResult = {
  seasonId: string;
  nextSeasonId: string;
  byTeam: ReadonlyMap<string, number>;
};

export function useNextSeasonDivisions(
  selectedSeason: Season | null,
  seasons: readonly Pick<Season, "id" | "number">[],
) {
  const seasonId = selectedSeason?.id;
  const nextSeasonId = selectedSeason?.status === "completed"
    ? seasons.find(season => season.number === selectedSeason.number + 1)?.id
    : undefined;
  const [result, setResult] = useState<DivisionResult | null>(null);

  useEffect(() => {
    if (!seasonId || !nextSeasonId) return;

    let active = true;
    fetchAllRows(() => supabase.from("season_standings")
      .select("team_id, division")
      .eq("season_id", nextSeasonId)
      .order("team_id"))
      .then((rows: DivisionRow[]) => {
        if (!active) return;
        const byTeam = new Map(rows.map(row => [row.team_id, row.division]));
        setResult({ seasonId, nextSeasonId, byTeam });
      })
      .catch(error => {
        if (!active) return;
        setResult(null);
        console.warn("SeasonEndPage: failed to load next-season standings", error);
      });

    return () => { active = false; };
  }, [seasonId, nextSeasonId]);

  return result && result.seasonId === seasonId && result.nextSeasonId === nextSeasonId
    ? result.byTeam
    : null;
}
