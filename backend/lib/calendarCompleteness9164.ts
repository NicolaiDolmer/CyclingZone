// #9164: er kalenderen skrevet helt færdig? Sammenligner databasen med planen, løb for løb.
// Ren funktion, så både seniorens og ungdommens skrivning dømmes af samme regel.

interface PlannedPool { leagueDivisionId?: number | string | null; raceRows?: readonly unknown[] }
export interface PlannedTier { pools?: readonly PlannedPool[] }
export interface WrittenRace { id: string; name?: string | null; league_division_id: number | string | null; stages?: number | null }
export interface WrittenProfile { race_id: string; stage_number: number }
export interface WrittenStageTime extends WrittenProfile { scheduled_at: string | null }

function stagesByRace(rows: readonly WrittenProfile[]): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const row of rows) {
    const stages = out.get(row.race_id) ?? new Set<number>();
    stages.add(Number(row.stage_number));
    out.set(row.race_id, stages);
  }
  return out;
}

/** Hver mangel som én linje. Tom liste betyder, at alt fra planen står i databasen. */
export function calendarShortfalls({ planTiers = [], races, profiles, schedule }: {
  planTiers?: readonly PlannedTier[]; races: readonly WrittenRace[];
  profiles: readonly WrittenProfile[]; schedule: readonly WrittenStageTime[];
}): string[] {
  const lines: string[] = [];
  const written = new Map<string, number>();
  for (const race of races) written.set(String(race.league_division_id), (written.get(String(race.league_division_id)) ?? 0) + 1);
  const planned = new Map<string, number>();
  for (const pool of planTiers.flatMap((tier) => tier.pools ?? [])) {
    if (pool.leagueDivisionId != null) planned.set(String(pool.leagueDivisionId), pool.raceRows?.length ?? 0);
  }
  for (const [id, count] of planned) {
    if ((written.get(id) ?? 0) !== count) lines.push(`gruppe ${id}: ${written.get(id) ?? 0} løb i databasen, ${count} i planen`);
  }

  const withProfile = stagesByRace(profiles);
  const withTime = stagesByRace(schedule.filter((row) => row.scheduled_at !== null));
  for (const race of races) {
    const wanted = Array.from({ length: Math.max(1, Number(race.stages) || 1) }, (_, i) => i + 1);
    const without = (found: Map<string, Set<number>>) => wanted.filter((stage) => !found.get(race.id)?.has(stage));
    const noProfile = without(withProfile), noTime = without(withTime);
    if (!noProfile.length && !noTime.length) continue;
    const parts = [
      ...(noProfile.length ? [`profil mangler på etape ${noProfile.join(", ")}`] : []),
      ...(noTime.length ? [`tid mangler på etape ${noTime.join(", ")}`] : []),
    ];
    lines.push(`gruppe ${race.league_division_id}, ${race.name ?? race.id}: ${parts.join(" og ")}`);
  }
  return lines;
}

const SHOWN = 20;

/** Teksten til terminalen: de første mangler og hvor mange der er i alt. */
export function formatShortfalls(shortfalls: readonly string[]): string[] {
  if (!shortfalls.length) return [];
  const rest = shortfalls.length - SHOWN;
  return [
    `\n❌ #9164: kalenderen er IKKE skrevet færdig (${shortfalls.length} mangler). Skriv den igen med --apply --replace-existing, før nogen bruger den.`,
    ...shortfalls.slice(0, SHOWN).map((line) => `   · ${line}`),
    ...(rest > 0 ? [`   · og ${rest} mere`] : []),
  ];
}
