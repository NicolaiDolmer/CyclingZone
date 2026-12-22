// #9700: en kvittering i training_rider_ticks har noeglen (rytter, saeson, loebsdag). Puljer kan
// taelle loebsdage forskelligt (en ny pulje midt i saesonen begynder ved 0), saa en rytter, der har
// skiftet hold, kan allerede have brugt datoens dagsnumre paa en anden dato hos sit gamle hold.
// Han kan ikke goeres op paa den dato, og det maa aldrig stoppe resten af holdet.
export const RACE_DAYS_USED_REASON = "race_days_used_on_previous_team";

/**
 * PURE: rytterne, hvis kvittering for en af datoens loebsdage er skrevet af et ANDET hold paa en
 * ANDEN dato. Samme hold med en anden dato er en fejl i kalenderen og skal stadig stoppe hoejlydt.
 */
export function ridersWithDaysUsedElsewhere({ riderIds, receipts, teamId, tickDate }: {
  riderIds: readonly string[]; teamId: string; tickDate: string;
  receipts: ReadonlyArray<{ rider_id: string; team_id: string | null; tick_date: string }>;
}): string[] {
  const used = new Set(receipts
    .filter((row) => row.tick_date !== tickDate && row.team_id != null && row.team_id !== teamId)
    .map((row) => row.rider_id));
  return riderIds.filter((id) => used.has(id));
}
