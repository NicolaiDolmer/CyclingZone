// Valgmulighederne i en menu over formtop-maal: samme loeb, raekkefoelge og advarsler, uanset hvor menuen staar
// (den gamle Formplans liste og Form paa planlaegningssiden, #8419).
import { riderSuitability } from "../../lib/suitability.js";
import { formatRaceDateLabel } from "./plannerShared.js";
import { targetableRacesFor, paybackRiskRaceIds, locksImmediatelyRaceIds } from "./plannerSquadModel.js";

const dateLabel = formatRaceDateLabel as (race: unknown, months: unknown) => string;
const targetableFor = targetableRacesFor as (args: Record<string, unknown>) => any[];
const riskyFor = paybackRiskRaceIds as (args: Record<string, unknown>) => Set<string>;
const locksNowFor = locksImmediatelyRaceIds as (args: Record<string, unknown>) => Set<string>;
const suitability = riderSuitability as (abilities: unknown, demand: unknown) => { score: number };

export function peakRaceOptions({ rider, races, todayOrd, currentTargetId = null, paybackDays, months, t }: {
  rider: any;
  races: any[];
  todayOrd: number | null;
  currentTargetId?: string | null;
  paybackDays: number;
  months: unknown;
  t: (key: string, values: any) => any;
}): Array<{ id: string; label: string }> {
  const targetable = targetableFor({ rider, races, todayOrd, currentTargetId });
  // Hul 2 fra #3093: payback-risikoen skal kunne ses FØR man vælger, pr. løb.
  // Vinduet kommer færdig-snappet fra boardet (race.peakWindow) — her laves kun
  // interval-tjekket mod rytterens program (alle entries + øvrige peak-mål).
  const risky = riskyFor({ rider, races, paybackDays, currentTargetId });
  // #3094 straks-plaster 1a: advar FØR valget når et mål-løbs vindue allerede
  // er i gang — det er stadig den ene måde en peak kan blive låst i samme
  // øjeblik den sættes, selv efter lås-tærsklen flyttede til "vinduet er
  // begyndt". Payback tjekkes FØRST: et løb kan i teorien ramme begge, og
  // "låser med det samme" er den mere overraskende af de to.
  const locksNow = locksNowFor({ races, todayOrd });
  return targetable.map((r) => ({
    id: r.id,
    // Audit-punkt 1 fra #2905: konsekvensen skal kunne ses FØR man vælger.
    // Formpoint-spændet er det samme for alle løb (det er motorens konstanter),
    // så det per-løb differentierende er egnetheden — den scoring findes
    // allerede klient-side i riderSuitability, samme tal som race-skuffen
    // rangerer med. Kronologisk rækkefølge (ejer-valg 27/7): en sæsonkalender
    // læst ud af dato-orden er svær at finde et bestemt løb i.
    label: t(
      locksNow.has(r.id) ? "squad.raceOptionLocksNow"
        : risky.has(r.id) ? "squad.raceOptionPayback"
          : "squad.raceOption",
      {
        date: dateLabel(r, months),
        race: r.name,
        fit: suitability(rider.abilities, r.demandVector).score,
      },
    ),
  }));
}
