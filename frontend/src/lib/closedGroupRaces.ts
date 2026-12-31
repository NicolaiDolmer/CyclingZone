// #8931: En gruppe, der er lukket (league_divisions.retired_at), har ingen hold. Dens løb, der
// ikke er begyndt, bliver aldrig kørt, så de vises ikke. Løb, gruppen nåede at køre, er historik
// og bliver stående.
// Åbnes gruppen midt i sæsonen (open_youth_group), er de løb, den gik glip af, taget ud med grunden
// 'group_not_open'. Ingen hold var med, så de vises heller ikke bagefter.
export interface GroupRace {
  status?: string | null;
  stages_completed?: number | null;
  cancel_reason?: string | null;
  division?: { retired_at?: string | null } | null;
}

/** Indlejres i en races-forespørgsel, så isClosedGroupRace har gruppens lukketid. */
export const GROUP_CLOSED_EMBED = "division:league_division_id(retired_at)";

export function isClosedGroupRace(race: GroupRace): boolean {
  if (race.cancel_reason === "group_not_open") return true;
  return race.division?.retired_at != null && race.status === "scheduled" && !(Number(race.stages_completed) > 0);
}
