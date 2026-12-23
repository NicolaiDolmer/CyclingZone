// Går rytteren på pension, når sæsonen starter? Motorens eget spørgsmål (riderProgressionEngine.js),
// flyttet uændret hertil (#8875): auktionskoden stiller det ved hvert bud tæt på skiftet, og frontendens
// typekontrol følger auktionskoden. Derfor må filen ikke importere motoren, beskeder eller databasen.
import { resolveSeasonRetirement } from "./riderProgression.js";
import { frozenNoticeFor } from "./retirementNotice.js";
import { ageForSeason } from "./riderSeasonAge.js";

// #5842: kun de felter udviklingen, aldringen og pensionen bruger.
// valuation_type og base_value hentes ikke længere: motoren regner ingen
// værdi (se motorens header). secondary_type er med for evne-loftet (buildCapsForRider).
export const SEASON_RIDER_COLUMNS =
  "id, primary_type, secondary_type, potentiale, birthdate, is_u25, is_retired, team_id, firstname, lastname";

/**
 * #4153 · Motorens pensions-input for ÉN rytter ved sæsonstart `seasonNumber`.
 * Det ENESTE sted input'et sammensættes: developRidersForSeason bruger det selv,
 * og willRetireAtSeasonStart (sæson-payrollens spørgsmål) bruger det også.
 *
 * Returnerer null når motoren springer rytteren over (mangler type, potentiale
 * eller en alder) — en sådan rytter pensioneres ikke i skiftet.
 *
 * `endingSeason` er null ved kald uden sæsonnummer (tests/orchestrator), og så
 * er der intet frosset varsel at læse (#5073).
 */
export function seasonStartRetirementInputs(riderRow: any, seasonNumber: number | null | undefined) {
  if (!riderRow?.primary_type || riderRow.potentiale == null) return null;
  const age = ageForSeason(riderRow.birthdate, seasonNumber);
  if (age == null) return null;
  const endingSeason = seasonNumber != null ? Number(seasonNumber) - 1 : null;
  const frozenRetirementNotice = endingSeason != null ? frozenNoticeFor(riderRow, endingSeason) : null;
  return { age, endingSeason, frozenRetirementNotice };
}

/**
 * #4153 · Pensioneres rytteren af motoren, når sæson `seasonNumber` starter?
 * Samme input (seasonStartRetirementInputs) og samme regel
 * (riderProgression.resolveSeasonRetirement) som developRiderSeasonV2 bruger i
 * developRidersForSeason — ingen kopi af reglen.
 */
export function willRetireAtSeasonStart(riderRow: any, seasonNumber: number): boolean {
  const inputs = seasonStartRetirementInputs(riderRow, seasonNumber);
  if (!inputs) return false;
  return resolveSeasonRetirement(
    { id: riderRow.id, frozenRetirementNotice: inputs.frozenRetirementNotice },
    inputs.age,
    seasonNumber,
  ).retire;
}
