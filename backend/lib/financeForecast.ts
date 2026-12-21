/**
 * Slice 07g · Manager finance-forecast + risk-tier
 *
 * Pure function der projicerer næste sæsons cashflow for ét hold:
 *   indtægter (sponsor + præmie)
 *   − udgifter (løn + rente + upkeep + facilitets-upkeep + staff-løn + akademi-drift)
 * Returnerer 🟢/🟡/🔴 risk-tier + warnings.
 *
 * #3236 (økonomi-audit #3198, fund #1): forecastet medregnede tidligere KUN
 * sponsor+præmie−løn−lånerente. Upkeep, facilitets-/stab-udgifter og akademi-
 * drift er alle division-/roster-skalerede og kendte på forecast-tidspunktet,
 * ligesom løn — derfor tilføjet som deterministiske udgifter her, ikke som
 * estimater. Formlerne spejler economyEngine.processTeamSeasonPayroll (upkeep,
 * academy_drift) og economyEngine.chargeFacilityCosts (facility_upkeep,
 * staff_salary) 1:1, så forecast og faktisk sæson-start-opkrævning stemmer
 * overens. `sponsor_race_day` (den løbende variable sponsor-pulje) er BEVIDST
 * ikke modelleret her — den er resultatafhængig og kan ikke forudsiges
 * deterministisk (se audit-rapportens afsnit 3).
 *
 * Inputs er rå tal/arrays — alle DB-queries lever i route-handler. Det holder
 * funktionen testbar uden Supabase-mock og giver os deterministiske unit-tests.
 */

import { isContractAwaitingRelease } from "./contractOfferEligibility.js";
import { isParkedTeam } from "./managerParking.js";
import {
  buildSponsorStandingsContext,
  computeSponsorForSeason,
} from "./sponsorEngine.js";
import { resolveDivisionAdjustment } from "./divisionAdjustment.js";
// #7928 Q13: etapepuljen ved alle etaper (samme regnestykke som sæsonskiftet).
import { contractRaceDayPool } from "./sponsorOffers.js";
import {
  UPKEEP_BY_DIVISION,
  UPKEEP_BEFORE_FIRST_RACE_ENABLED,
  UPKEEP_PER_RACE_DAY_BY_DIVISION,
  UPKEEP_REFERENCE_RACE_DAYS_BY_DIVISION,
} from "./economyConstants.js";
import { getFacilityUpkeepTotal } from "./facilityEngine.js";
import { ACADEMY } from "./academyFlag.js";
// #3989 (ejer-beslutning 20/8): fra sæson 3 genberegnes ALLE lønninger ved
// cutover efter den globale produktions-sats, så prognosen for sæson 3+ skal
// vise dét tal — ikke de frosne sæson-2-kontrakter. Formlen importeres fra
// computeFrozenSalary, som er præcis den funktion spillet selv bruger ved enhver
// signering/genberegning. Prognosen kan dermed ikke drifte fra virkeligheden:
// der er kun ÉN formel. (#3899's midlertidige salaryBasis.js med
// markedsværdi-kurven er slettet sammen med denne ændring.)
import { computeFrozenSalary } from "./contractSeed.js";

type NumericInput = number | string | null | undefined;
type ForecastRiskTier = "green" | "yellow" | "red";
type ForecastTeam = {
  id?: string | null;
  division?: number | null;
  balance?: number | null;
  sponsor_income?: number | null;
  parked_at?: string | null;
};
type ForecastRider = {
  id?: string | null;
  salary?: number | null;
  prize_earnings_bonus?: number | null;
  contract_end_season?: NumericInput;
  current_production_value?: NumericInput;
};
type ForecastLoan = { amount_remaining?: number | null; interest_rate?: number | null };
type ForecastStanding = {
  team_id?: string | null;
  division?: number | null;
  rank_in_division?: number | null;
  total_points?: number | null;
};
type ForecastContract = {
  start_season?: number | null;
  expires_after_season?: number | null;
  signed_division?: number | null;
  guaranteed_base?: NumericInput;
  per_race_day_rate?: NumericInput;
  sponsor_name?: string | null;
  guaranteed_fraction?: NumericInput;
  race_day_share?: NumericInput;
  length_seasons?: number | null;
};
type ForecastFacility = { track?: string; tier: number };
type ForecastStaff = { salary?: number | null };
type ForecastOptions = {
  team?: ForecastTeam;
  boardModifier?: number;
  pulloutFactor?: number;
  riders?: ForecastRider[];
  activeLoans?: ForecastLoan[];
  totalDebt?: number;
  debtCeiling?: number | null;
  currentSeasonNumber?: number | null;
  targetSeasonNumber?: number | null;
  lastSeasonStanding?: ForecastStanding | null;
  lastSeasonStandings?: ForecastStanding[];
  realizedSeasonPrize?: NumericInput;
  activeContract?: ForecastContract | null;
  pendingContract?: ForecastContract | null;
  defaultContract?: ForecastContract | null;
  defaultContractUnavailable?: boolean;
  facilityTracks?: ForecastFacility[];
  activeStaffSalaries?: ForecastStaff[];
  academyRiderCount?: NumericInput;
  facilitiesEnabled?: boolean;
  upkeepPerRaceDay?: boolean;
  upkeepRaceDays?: NumericInput;
  noUpkeep?: boolean;
  retiringRiderIds?: ReadonlySet<unknown>;
};
// API-kaldere sender fortsat totalDebt; beregningen udleder gaelden fra activeLoans.
type MultiSeasonOptions = Omit<ForecastOptions, "targetSeasonNumber" | "upkeepRaceDays"> & {
  seasonsAhead?: NumericInput;
};
type RiskTierInput = {
  projectedNet: number;
  projectedEndingBalance: number;
  debtRatio: number;
  trendBreaches2Seasons: boolean;
};
type WarningInput = Pick<RiskTierInput, "projectedNet" | "debtRatio" | "trendBreaches2Seasons"> & {
  totalDebt: number;
  debtCeiling: number | null;
  projectedSalary: number;
  projectedSponsor: number;
};
type ForecastWarning = {
  severity: "high" | "med";
  code: "negative_net" | "debt_near_ceiling" | "debt_growing" | "debt_trend" | "salary_exceeds_sponsor";
  messageKey: "forecast.warning.negativeNet" | "forecast.warning.debtNearCeiling" | "forecast.warning.debtGrowing" | "forecast.warning.debtTrend" | "forecast.warning.salaryExceedsSponsor";
  params: Record<string, number>;
};
// These JavaScript helpers infer null-only parameters from their defaults.
// Describe the existing read-only input boundary without changing either helper.
type SponsorForecastInput = {
  seasonNumber: number | null;
  team: ForecastTeam;
  lastSeasonStanding: ForecastStanding | null;
  divisionStandings: ForecastStanding[];
  activeContract: ForecastContract | null;
};
type SponsorForecastSeason<T> = T extends unknown
  ? Omit<T, "season_number"> & { season_number: number | null }
  : never;
type SponsorForecastResult = SponsorForecastSeason<ReturnType<typeof computeSponsorForSeason>>;
type DivisionAdjustmentInput = {
  team: ForecastTeam;
  contract: ForecastContract | null;
  seasonNumber: number | null;
  modifier: number;
};

const RISK_NET_GREEN_THRESHOLD = 50_000;
const RISK_NET_RED_THRESHOLD = -50_000;
const RISK_DEBT_GREEN_RATIO = 0.5;
const RISK_DEBT_YELLOW_RATIO = 0.8;
// Owner-selected forecast uncertainty band (#5940); not historical calibration.
const CONFIDENCE_BAND_PCT = 0.2;

// #3899: sæson hvorfra lønprognosen skifter til markedsværdi-kurven ("sæson 3-systemet").
export const NEW_WAGE_SYSTEM_SEASON = 3;

// #5940: owner-selected uncertainty band around the club's own estimate.
// This display choice is not a historically measured confidence interval.
function computePrizeInterval(projectedPrize: number) {
  const band = Math.round(Math.abs(projectedPrize) * CONFIDENCE_BAND_PCT);
  return { low: Math.max(0, projectedPrize - band), high: projectedPrize + band };
}
// #3332 (forward-guard mod tavs udeladelse, mønster fra #1464/#2957): eksplicit
// klassifikation af HVER finance_transactions.type koden rent faktisk skriver —
// enten { modeled: true, field } hvis strømmen indgår deterministisk i
// projected_net (feltet der bærer bidraget), eller { modeled: false, reason }
// hvis den BEVIDST udelades, med en kort begrundelse for hvorfor den ikke kan
// forudsiges. financeForecastTypeCoverage.test.js scanner backend-koden
// (samme extractCodeWrittenTypes som scripts/lint-finance-types.mjs) og fejler
// hvis en ny type dukker op her uklassificeret — det var PRÆCIS sådan
// upkeep/facilitets-/stab-/akademi-strømmene glemte at følge med, da
// economyEngine fik dem tilføjet over tid (postmortem
// .claude/learnings/2026-08-03-forecast-missing-expense-side.md, fixet #3236/
// #3251). Kanonisk kilde for hele type-universet: audit
// docs/audits/2026-08-03-economy-audit-3198.md afsnit 1 (29 mulige typer, 20
// observeret live 4/8 via read-only SELECT mod ghwvkxzhsbbltzfnuhhz).
//
// #2957-blind-spot (dokumenteret i scripts/lint-finance-types.mjs): 'loan_repayment'
// skrives kun via SQL-RPC'en repay_loan_atomic og fanges IKKE af den JS-kilde-
// scanner testen genbruger — testen tilføjer den manuelt til det scannede sæt.
// Reason-strings er bevidst ENGELSKE (ikke det sædvanlige danske kode-kommentar-
// sprog i denne fil) — #666/i18n-leak-guarden flagger danske string-literaler på
// linjer med `reason`-kontekst i backend/lib som en potentiel API-response-leak
// (#1053-mønstret). Disse er rene interne test-/dokumentationsdata (aldrig en del
// af computeFinanceForecast()'s return-værdi), men engelsk fjerner enhver tvivl.
export const FINANCE_FORECAST_TYPE_COVERAGE = Object.freeze({
  // ── Modelled: folds deterministically into projected_net ────────────────
  sponsor: { modeled: true, field: "projected_sponsor" },
  prize: { modeled: true, field: "projected_prize" },
  salary: { modeled: true, field: "projected_salary" },
  upkeep: { modeled: true, field: "projected_upkeep" },
  // #4385: upkeep pr. seniorløbsdag (flag upkeep_per_race_day). Samme sæsonsum,
  // modelleret som sats × løbsdage i projected_upkeep.
  travel_staff: { modeled: true, field: "projected_upkeep" },
  facility_upkeep: { modeled: true, field: "projected_facility_upkeep" },
  staff_salary: { modeled: true, field: "projected_staff_salary" },
  academy_drift: { modeled: true, field: "projected_academy_drift" },
  // #4376: fuldt forudsigelig — bestemt af holdets division og kontraktens
  // signed_division, uden nogen fremtidig begivenhed eller manager-beslutning.
  division_adjustment: { modeled: true, field: "projected_division_adjustment" },
  // #4376: engangs-tilbagefoersel i S3 (timing-hullet), ingen fremtidig forekomst at modellere.
  sponsor_division_correction_clawback: { modeled: false, reason: "one-off S3 correction (#4376) - not a recurring flow" },

  // ── Deliberately excluded: result-/event-dependent, not forecastable ────
  sponsor_race_day: { modeled: false, reason: "ongoing variable sponsor pool — result-dependent (race days not yet raced)" },
  sponsor_result_bonus: { modeled: false, reason: "sponsor bonus clause — result-dependent" },
  sponsor_objective_bonus: { modeled: false, reason: "sponsor bonus clause — season-objective-dependent" },
  sponsor_signing_bonus: { modeled: false, reason: "one-off bonus on signing a new sponsor contract — unknown until the contract is signed" },
  parachute: { modeled: false, reason: "relegation parachute — depends on the current season's not-yet-known final standing" },
  forced_debt_sale: { modeled: false, reason: "forced sale from a debt-ceiling breach — a risk symptom, not a normal cost (covered by risk-tier/warnings instead)" },
  interest: { modeled: false, reason: "negative-balance safety-net interest — contingent on the balance going negative after payroll, not a normal predictable line" },
  squad_violation_fine: { modeled: false, reason: "fine for a squad-size rule violation — avoidable, not a normal operating cost" },

  // ── Deliberately excluded: a future manager decision, not yet known ─────
  transfer_in: { modeled: false, reason: "future rider purchase — unknown until the manager chooses it" },
  transfer_out: { modeled: false, reason: "future rider sale — unknown until the manager chooses it" },
  academy_signing: { modeled: false, reason: "future academy signing — unknown until the manager chooses it" },
  facility_purchase: { modeled: false, reason: "future facility investment — unknown until the manager chooses it" },
  staff_severance: { modeled: false, reason: "future staff termination — unknown until the manager chooses it" },
  scout_travel: { modeled: false, reason: "manager-initiated scout mission — discretionary, unknown count/timing" },
  bonus: { modeled: false, reason: "board bonus offer — discretionary acceptance, unknown timing/amount" },
  loan_received: { modeled: false, reason: "future new loan — unknown until the manager takes it out" },
  loan_repayment: { modeled: false, reason: "voluntary extra principal repayment — interest is already modelled separately (projected_loan_interest); the repayment itself is a discretionary manager decision" },
  emergency_loan: { modeled: false, reason: "emergency-loan rescue — contingent on insolvency, ideally never triggered" },
  admin_adjustment: { modeled: false, reason: "manual admin correction — no game-mechanical pattern to forecast" },
  auto_squad_purchase: { modeled: false, reason: "automatic squad top-up — contingent on a future squad shortfall" },
  auto_squad_sale: { modeled: false, reason: "automatic squad trim — contingent on a future squad surplus" },
});

export function computeFinanceForecast({
  team = {},
  boardModifier = 1.0,
  pulloutFactor = 1.0,
  riders = [],
  activeLoans = [],
  totalDebt = 0,
  debtCeiling = null,
  currentSeasonNumber = null,
  targetSeasonNumber = null,
  lastSeasonStanding = null,
  lastSeasonStandings = [],
  realizedSeasonPrize = 0,
  activeContract = null,
  pendingContract = null,
  // #7928 (ejer 4/12, W1): den sikre aftale manageren får, hvis han ikke vælger
  // (DEFAULT_RENEW_VARIANT, samme tilbud som Sponsorer → Næste sæson). Bruges kun
  // når hverken et pending valg eller den aktive kontrakt dækker target-sæsonen;
  // ellers faldt prognosen tilbage til den gamle base+variabel-model, som ingen
  // spiller længere kan få.
  // #8966: fra den sæson, hvor den begynder, gælder den også alle senere sæsoner i
  // prognosen. Uden et valg får holdet den sikre aftale igen ved hvert skifte.
  defaultContract = null,
  // #8966: true = den sikre aftale kunne ikke hentes. Skal en sæson bruge den, er
  // sponsor og netto null ("kan ikke beregnes"), aldrig den gamle models tal.
  defaultContractUnavailable = false,
  // #3236: næste sæsons kendte drift-udgifter — samme kilde-til-sandhed som
  // economyEngine's sæson-start-opkrævning. Tomme defaults ⇒ 0-bidrag, så
  // hold uden faciliteter/staff/akademi ikke ser en falsk udgift.
  facilityTracks = [],
  activeStaffSalaries = [],
  academyRiderCount = 0,
  facilitiesEnabled = true,
  // #4385: upkeep_per_race_day (app_config). ON = upkeep trækkes pr. senior-
  // løbsdag i løbet af sæsonen i stedet for fladt ved sæsonstart. Caller læser
  // flaget (fail-safe false = den gamle model). upkeepRaceDays = antal senior-
  // løbsdage satsen ganges med; null = divisionens reference-antal
  // (UPKEEP_REFERENCE_RACE_DAYS_BY_DIVISION), fordi næste sæsons kalender
  // typisk ikke findes endnu.
  upkeepPerRaceDay = false,
  upkeepRaceDays = null,
  // #6936: economy_no_upkeep_v1 (app_config). ON = upkeep (inkl. rejse og
  // personale), facilitets-upkeep og akademi-drift opkræves ikke længere, så
  // prognosen regner dem som 0. Caller læser flaget (fail-safe false).
  noUpkeep = false,
  // #4025: ryttere der går på pension ved det næste skifte. Lønkørslen trækker
  // ikke løn for dem (#4153), så de tæller ikke i prognosens løn. Caller henter
  // dem med loadTeamRetiringRiderIds (samme regel som lønkørslen).
  retiringRiderIds = new Set(),
}: ForecastOptions = {}) {
  const seasonNumber = Number.isInteger(targetSeasonNumber)
    ? targetSeasonNumber!
    : Number.isInteger(currentSeasonNumber)
      ? currentSeasonNumber! + 1
      : null;
  const sponsorContext = buildSponsorStandingsContext(lastSeasonStandings);
  const resolvedLastStanding = lastSeasonStanding
    ?? (team?.id ? sponsorContext.standingByTeamId.get(team.id) : null)
    ?? null;
  const divisionStandings = resolvedLastStanding
    ? sponsorContext.divisionStandingsByDivision.get(resolvedLastStanding.division) || []
    : [];
  // #2948 (rodårsag bag ~20 mio.-afvigelsen i #2926): prognosen skal bruge samme
  // kontrakt-gren som den faktiske udbetaling. For target-sæsonen gælder: et
  // pending valg der starter dér vinder; ellers en aktiv kontrakt der stadig er
  // låst i target-sæsonen; ellers falder computeSponsorForSeason tilbage til
  // intro/variable som før.
  const defaultApplies = Boolean(defaultContract)
    && Number.isInteger(seasonNumber)
    && (defaultContract!.start_season == null || defaultContract!.start_season <= seasonNumber!);
  const sponsorSource: "pending" | "active" | "default" | null =
    // #8966: en valgt aftale gælder alle sine år, ikke kun det første.
    pendingContract && Number.isInteger(seasonNumber)
      && (pendingContract.start_season as number) <= seasonNumber!
      && (pendingContract.expires_after_season ?? pendingContract.start_season) as number >= seasonNumber!
      ? "pending"
      : activeContract && (activeContract.expires_after_season as number) >= (seasonNumber as number)
        ? "active"
        : defaultApplies
          ? "default"
          : null;
  const contractForSeason = sponsorSource === "pending"
    ? pendingContract
    : sponsorSource === "active"
      ? activeContract
      : sponsorSource === "default"
        ? defaultContract
        : null;
  // #4592: et parkeret hold får hverken sponsor, faldskærm eller divisionstillæg ved skiftet.
  const parked = isParkedTeam(team);
  const sponsorUnknown = !parked && contractForSeason === null && defaultContractUnavailable;
  const known = <T>(value: T): T | null => (sponsorUnknown ? null : value);
  const sponsorBreakdown = (computeSponsorForSeason as (input: SponsorForecastInput) => SponsorForecastResult)({
    seasonNumber,
    team,
    lastSeasonStanding: resolvedLastStanding,
    divisionStandings,
    activeContract: contractForSeason,
  });
  const projectedSponsor = parked ? 0 : Math.round(sponsorBreakdown.gross_sponsor * boardModifier * pulloutFactor);
  // #3899 (låst design punkt 1): "sponsor base" og "sponsor variabel/løbsdag"
  // vises som to linjer i stedet for én. Base beregnes uafhængigt (samme
  // board/pullout-justering); variabel er RESIDUALET af projectedSponsor minus
  // den justerede base — det garanterer at de to linjer summer PRÆCIST til
  // projected_sponsor uden selvstændig afrundingsdrift.
  const projectedSponsorBase = parked ? 0 : Math.round(sponsorBreakdown.base * boardModifier * pulloutFactor);
  const projectedSponsorVariable = projectedSponsor - projectedSponsorBase;

  // #4376 · divisions-tillæg. Egen linje, ikke en del af sponsor-linjerne — spilleren
  // skal kunne se korrektionen for sig selv, og den udbetales som sin egen
  // finance_transactions-række. Samme modifier-stak som basen (ejer-valg 4 af 29/8).
  // Bruger SAMME kontrakt-gren som sponsoren ovenfor, så prognosen ikke kan modellere et
  // tillæg fra en aftale der slet ikke er aktiv i target-sæsonen.
  const projectedDivisionAdjustment = parked ? 0 : (resolveDivisionAdjustment as unknown as (input: DivisionAdjustmentInput) => ReturnType<typeof resolveDivisionAdjustment>)({
    team,
    contract: contractForSeason,
    seasonNumber,
    modifier: boardModifier * pulloutFactor,
  }).payout;

  // Præmie-estimat = sum af riders.prize_earnings_bonus, som DB allerede beregner
  // som rolling avg over sidste 1-3 afsluttede sæsoner. Roster'ets "track record"
  // er den mest robuste prognose vi har for næste sæson.
  //
  // #981: realiseret præmie+bonus i indeværende sæson er gulv for estimatet.
  // Rolling avg halter efter et roster i fremgang, og en prognose der viser
  // MINDRE end hvad samme roster allerede har tjent i år, er misvisende.
  // Friskeste evidens for roster'ets indtjeningsevne vinder.
  //
  // #8966: en rytter, der går på pension ved skiftet, kører ikke næste sæson.
  const stayingRiders = (riders || []).filter((r) => !retiringRiderIds.has(r?.id));
  const rollingPrize = stayingRiders.reduce(
    (sum, r) => sum + (r?.prize_earnings_bonus || 0),
    0
  );
  const realizedPrize = Math.max(0, Math.round(Number(realizedSeasonPrize) || 0));
  const projectedPrize = Math.max(rollingPrize, realizedPrize);

  // #3989 (ejer 20/8) prissatte fra sæson 3 lønnen efter leverance, fordi hele
  // populationen blev genberegnet ved S3-cutover. #7196 (ejer 25/10): det sker
  // ikke længere. Lønnen er frosset ved signering, og lønkørslen trækker
  // riders.salary. Prognosen viser derfor kontraktens løn. En rytter, hvis
  // kontrakt udløber før target-sæsonen, står med forlængelsens løn
  // (computeFrozenSalary, samme funktion som computeContractExtension), så
  // tallet svarer til at beholde den nuværende trup.
  const usesNewWageSystem = Number.isInteger(seasonNumber) && seasonNumber! >= NEW_WAGE_SYSTEM_SEASON;
  const riderSalaryForSeason = (r: ForecastRider) => {
    const end = Number(r?.contract_end_season);
    const expiresBefore = Number.isFinite(end) && Number.isInteger(seasonNumber) && end < seasonNumber!;
    if (expiresBefore || !Number.isFinite(Number(r?.salary))) {
      return computeFrozenSalary({ current_production_value: r?.current_production_value });
    }
    return Number(r.salary) || 0;
  };
  const payrollRiders = (riders || []).filter((r) => !retiringRiderIds.has(r?.id));
  const totalSalary = usesNewWageSystem
    ? stayingRiders.reduce((sum, r) => sum + riderSalaryForSeason(r), 0)
    : stayingRiders.reduce((sum, r) => sum + (r?.salary || 0), 0);
  const projectedSalary = -totalSalary || 0;

  // Lånerente = sum(amount_remaining × interest_rate). Forudsætter at lånet
  // stadig er aktivt næste sæson — afdrag mellem nu og sæsonstart kan reducere
  // den faktiske rente, så rente-estimatet er konservativt.
  //
  // #4023: renten er IKKE et cash-udlæg. processLoanInterest (loanEngine.js)
  // kapitaliserer den ind i loans.amount_remaining/accrued_interest og rører
  // ALDRIG teams.balance — se .claude/learnings/2026-07-10-loan-interest-
  // double-count.md (samme rodårsag som sæsonrapportens tidligere dobbelt-
  // tælling). Feltet holdes i return-værdien som transparens-linje (hvor
  // meget gælden vokser), men indgår BEVIDST ikke i projectedNet nedenfor —
  // det ville ellers vise et lavere/falsk cash-underskud end det holdet rent
  // faktisk oplever ved sæsonskiftet.
  const projectedLoanInterest = -(activeLoans || []).reduce(
    (sum, loan) =>
      sum + Math.round((loan?.amount_remaining || 0) * (loan?.interest_rate || 0)),
    0
  ) || 0;

  // #3236 · Upkeep — flad pr. division (economyEngine.processTeamSeasonPayroll).
  // #1678: udskudt i sæson 1 (før første løb) medmindre flaget slås til —
  // forecastet skal ramme samme 0 som den faktiske sæson-1-opkrævning.
  const upkeepDeferred = !UPKEEP_BEFORE_FIRST_RACE_ENABLED && seasonNumber === 1;
  const upkeepForDivision = (UPKEEP_BY_DIVISION as Readonly<Partial<Record<number, number>>>)[team?.division as number] || 0;
  // #4385: med upkeep_per_race_day on er sæsonens upkeep satsen pr. senior-
  // løbsdag × antal løbsdage (samme sæsonsum spredt ud, ejer-valg 1). Intet af
  // det trækkes ved sæsonstart: projected_upkeep_at_season_start er 0, og
  // sæsonskifte-kvitteringen (seasonSwitchPreview) læser netop det felt.
  const upkeepDivision = Number((team)?.division);
  const perRaceDayTable: Readonly<Partial<Record<number, number>>> = UPKEEP_PER_RACE_DAY_BY_DIVISION;
  const referenceDaysTable: Readonly<Partial<Record<number, number>>> = UPKEEP_REFERENCE_RACE_DAYS_BY_DIVISION;
  const upkeepRatePerRaceDay = perRaceDayTable[upkeepDivision] || 0;
  const referenceRaceDays = referenceDaysTable[upkeepDivision] || 0;
  const raceDaysInput = upkeepRaceDays === null || upkeepRaceDays === undefined ? NaN : Number(upkeepRaceDays);
  const resolvedUpkeepRaceDays = Number.isFinite(raceDaysInput) && raceDaysInput >= 0
    ? Math.round(raceDaysInput)
    : referenceRaceDays;
  const projectedUpkeep = noUpkeep
    ? 0
    : upkeepPerRaceDay
      ? (-(upkeepRatePerRaceDay * resolvedUpkeepRaceDays) || 0)
      : (upkeepDeferred ? 0 : (-upkeepForDivision || 0));
  const projectedUpkeepAtSeasonStart = upkeepPerRaceDay ? 0 : projectedUpkeep;

  // #3236 · Facilitets-upkeep + staff-sæsonløn — samme runtime-gate
  // (facilitiesEnabled, app_config "facilities_enabled") som
  // economyEngine.chargeFacilityCosts. Caller læser flaget; default true her
  // så unit-tests uden eksplicit flag ikke bliver stille nul-gated.
  const facilityUpkeepTotal = facilitiesEnabled && !noUpkeep
    ? getFacilityUpkeepTotal(facilityTracks)
    : 0;
  const projectedFacilityUpkeep = -facilityUpkeepTotal || 0;

  const staffSalaryTotal = facilitiesEnabled
    ? (activeStaffSalaries || []).reduce((sum, s) => sum + (s?.salary || 0), 0)
    : 0;
  const projectedStaffSalary = -staffSalaryTotal || 0;

  // #3236 · Akademi-drift — pr. plads, gated på count > 0 (economyEngine
  // springer helt over ved 0 akademi-ryttere, uanset flag).
  const academyCount = Math.max(0, Math.round(Number(academyRiderCount) || 0));
  const projectedAcademyDrift = academyCount > 0 && !noUpkeep
    ? -(academyCount * ACADEMY.DRIFT_PER_SEASON)
    : 0;

  // #3986: divisions-upkeep er IKKE en stabs- eller facilitetsudgift, og den
  // hørte aldrig hjemme i den linje. En D2-manager med tre ansatte så 164.910
  // hvor hans egen hovedregning gav 24.610 — differencen var præcis
  // UPKEEP_BY_DIVISION[2] = 140.000, gemt inde i en linje der hed noget andet.
  // Upkeep har nu sin egen række; denne aggregerer kun de to strømme manageren
  // rent faktisk har købt eller ansat sig til.
  const projectedStaffFacilities = projectedFacilityUpkeep + projectedStaffSalary;

  // #4023: projectedLoanInterest er BEVIDST udeladt her — se kommentaren ved
  // dens beregning ovenfor. Nettet skal matche den faktiske balanceændring
  // ved sæsonskiftet, og lånerenten rører aldrig teams.balance.
  const projectedNet =
    projectedSponsor +
    projectedDivisionAdjustment +
    projectedPrize +
    projectedSalary +
    projectedUpkeep +
    projectedFacilityUpkeep +
    projectedStaffSalary +
    projectedAcademyDrift;

  // #3899 (låst design punkt 2): usikkerheden i nettoet kommer UDELUKKENDE fra
  // præmie-linjen (sponsor/løn/upkeep er deterministiske i et givent sæson-
  // perspektiv). confidence_low/high er derfor net ± præcis den samme spredning
  // som prize_low/prize_high — ét sammenhængende interval, ikke to uafhængige.
  const prizeInterval = computePrizeInterval(projectedPrize);
  const confidenceLow = projectedNet - (projectedPrize - prizeInterval.low);
  const confidenceHigh = projectedNet + (prizeInterval.high - projectedPrize);

  const debtRatio = debtCeiling && debtCeiling > 0 ? totalDebt / debtCeiling : 0;

  // #982: risk-tier skal se på realiseret state (balance), ikke kun projicerede
  // flows. Et solvent hold med stor kassebeholdning er ikke konkurs-truet af et
  // sæson-underskud det nemt kan absorbere — underskud æder positiv balance FØR
  // det bliver til ny gæld.
  const startingBalance = Number.isFinite(team?.balance) ? (team.balance as number) : 0;
  // #8966: en ukendt saldo (null) giver ingen risiko, aldrig risikoen for 0.
  const balanceUnknown = team?.balance === null;
  const projectedEndingBalance = startingBalance + projectedNet;
  const deficitAfterBalance2Seasons = Math.max(
    0,
    Math.abs(projectedNet) * 2 - Math.max(0, startingBalance)
  );
  // Ukendt saldo: ingen gældsvarsel regnet ud fra en saldo på 0.
  const trendBreaches2Seasons =
    !balanceUnknown &&
    projectedNet < 0 &&
    debtCeiling !== null &&
    debtCeiling > 0 &&
    totalDebt + deficitAfterBalance2Seasons > debtCeiling;

  const riskTier = computeRiskTier({
    projectedNet,
    projectedEndingBalance,
    debtRatio,
    trendBreaches2Seasons,
  });

  const warnings = sponsorUnknown ? [] : buildWarnings({
    projectedNet,
    totalDebt,
    debtCeiling,
    debtRatio,
    trendBreaches2Seasons,
    projectedSalary,
    projectedSponsor,
  });

  return {
    projected_sponsor: known(projectedSponsor),
    // #3899: sponsor-linjen opsplittet i base (kontraktligt/division-fladt) og
    // variabel (rang/point-baseret) — sum == projected_sponsor.
    projected_sponsor_base: known(projectedSponsorBase),
    projected_sponsor_variable: known(projectedSponsorVariable),
    // #4376: divisions-tillægget står som sin EGEN linje og indgår i projected_net.
    // Det lægges bevidst ikke ind i projected_sponsor: de to har hver sin
    // finance_transactions-type, og at slå dem sammen ville gøre den ene usynlig.
    projected_division_adjustment: known(projectedDivisionAdjustment),
    projected_prize: projectedPrize,
    // #3899: interval i stedet for punktestimat — se computePrizeInterval.
    prize_low: prizeInterval.low,
    prize_high: prizeInterval.high,
    projected_salary: projectedSalary,
    projected_loan_interest: projectedLoanInterest,
    // #3236: de 4 tidligere fraværende udgiftsstrømme (audit #3198, fund #1).
    projected_upkeep: projectedUpkeep,
    // #4385: den del af upkeep der trækkes ved selve sæsonskiftet (0 når
    // upkeep_per_race_day er on; så trækkes det pr. seniorløbsdag i stedet).
    projected_upkeep_at_season_start: projectedUpkeepAtSeasonStart,
    projected_facility_upkeep: projectedFacilityUpkeep,
    projected_staff_salary: projectedStaffSalary,
    // #3986: UI-aggregatet af facilitets-upkeep + stabsløn. Divisions-upkeep
    // ligger i projected_upkeep og vises som sin egen række.
    projected_staff_facilities: projectedStaffFacilities,
    projected_academy_drift: projectedAcademyDrift,
    projected_net: known(projectedNet),
    confidence_low: known(confidenceLow),
    confidence_high: known(confidenceHigh),
    risk_tier: balanceUnknown ? null : known(riskTier),
    warnings,
    inputs: {
      sponsor_base: known(sponsorBreakdown.base),
      sponsor_variable: known(sponsorBreakdown.variable),
      sponsor_mode: known(sponsorBreakdown.mode),
      sponsor_gross: known(sponsorBreakdown.gross_sponsor),
      sponsor_breakdown: known(sponsorBreakdown),
      // #7928: hvor kontrakten kommer fra ("default" = ikke valgt endnu, regnet
      // med den sikre aftale). null = gammel base+variabel-model.
      sponsor_source: sponsorSource,
      // #8966: true = sponsoren kendes ikke, så sponsor, netto og risiko er null.
      sponsor_unavailable: sponsorUnknown,
      // #4592: true = holdet er parkeret, så sponsoren er 0.
      sponsor_parked: parked,
      // #7928 Q13 (ejer 4/12): hvad sponsoren betaler over sæsonen, hvis holdet
      // kører alle etaper. Informativt: ikke talt med i projected_net, fordi
      // etapepengene afhænger af deltagelse (sponsor_race_day er ikke modelleret).
      // "default" (ikke valgt endnu) giver null: UI'et beder spilleren vælge.
      // En kontrakt der fortsætter ind i en senere sæson (start_season før
      // target) beholder sin låste per_race_day_rate, og den sæsons etapetal
      // kendes ikke her. Puljen fra kontraktens brøker ville så være et gæt, så
      // linjen udelades (null) frem for at vise et forkert tal.
      sponsor_stage_pool: contractForSeason && sponsorSource !== "default"
        && !(contractForSeason.start_season != null && Number.isInteger(seasonNumber)
          && (contractForSeason.start_season as number) < (seasonNumber as number))
        ? (contractRaceDayPool as (c: ForecastContract) => number)(contractForSeason)
        : null,
      board_modifier: boardModifier,
      pullout_factor: pulloutFactor,
      // #981/#982: transparens om realiseret state der indgår i prognosen.
      prize_rolling_avg: rollingPrize,
      realized_season_prize: realizedPrize,
      prize_basis: realizedPrize > rollingPrize ? "realized_season_floor" : "rolling_avg",
      team_balance: startingBalance,
      total_salary: totalSalary,
      // #3899: hvilket lønsystem der faktisk blev brugt til denne sæson-projektion.
      salary_basis: usesNewWageSystem ? "contracts" : "status_quo",
      total_debt: totalDebt,
      debt_ceiling: debtCeiling,
      debt_ratio: debtRatio,
      rider_count: (riders || []).length,
      // #4025: hvor mange af dem der ikke er med i lønnen, fordi de stopper.
      retiring_rider_count: (riders || []).length - stayingRiders.length,
      active_loan_count: (activeLoans || []).length,
      current_season_number: currentSeasonNumber,
      target_season_number: seasonNumber,
      // #3236: transparens om de nye udgiftsstrømmes inputs.
      upkeep_deferred: upkeepDeferred,
      division_upkeep: upkeepForDivision,
      // #4385: hvilken upkeep-model prognosen regner med, og dens inputs.
      upkeep_model: upkeepPerRaceDay ? "per_race_day" : "season_start",
      upkeep_per_race_day: upkeepRatePerRaceDay,
      upkeep_race_days: upkeepPerRaceDay ? resolvedUpkeepRaceDays : null,
      // #6936: true = upkeep, facilitets-upkeep og akademi-drift er fjernet.
      no_upkeep: noUpkeep,
      facilities_enabled: facilitiesEnabled,
      facility_track_count: (facilityTracks || []).length,
      facility_upkeep_total: facilityUpkeepTotal,
      active_staff_count: (activeStaffSalaries || []).length,
      staff_salary_total: staffSalaryTotal,
      academy_rider_count: academyCount,
      academy_drift_per_slot: ACADEMY.DRIFT_PER_SEASON,
    },
  };
}

function computeRiskTier({
  projectedNet,
  projectedEndingBalance,
  debtRatio,
  trendBreaches2Seasons,
}: RiskTierInput): ForecastRiskTier {
  // Rød: (net < -50K OG projiceret slutbalance < 0) ELLER debt > 80% af ceiling
  // ELLER trend rammer ceiling inden for 2 sæsoner.
  //
  // #982: net-triggeren kræver nu at underskuddet faktisk gør holdet insolvent
  // (slutbalance < 0). Et hold med stor kassebeholdning og et absorberbart
  // underskud lander i gul (net < 50K-reglen nedenfor), ikke rød "konkurs-risiko".
  if (
    (projectedNet < RISK_NET_RED_THRESHOLD && projectedEndingBalance < 0) ||
    debtRatio > RISK_DEBT_YELLOW_RATIO ||
    trendBreaches2Seasons
  ) {
    return "red";
  }
  // Gul: net ∈ [-50K, 50K] ELLER debt ∈ [50%, 80%] af ceiling.
  if (
    projectedNet < RISK_NET_GREEN_THRESHOLD ||
    debtRatio >= RISK_DEBT_GREEN_RATIO
  ) {
    return "yellow";
  }
  // Grøn: net ≥ 50K AND debt < 50% af ceiling.
  return "green";
}

// #666: warnings emitter { code, messageKey, params } i stedet for færdig-
// formaterede DA-strings. Frontend renderer via i18next-namespace
// `backendMessages` med locale-aware tal-formattering. Legacy `code`-felt
// beholdes uændret for snapshot-tests + backwards-compat.
function buildWarnings({
  projectedNet,
  totalDebt,
  debtCeiling,
  debtRatio,
  trendBreaches2Seasons,
  projectedSalary,
  projectedSponsor,
}: WarningInput) {
  const warnings: ForecastWarning[] = [];
  if (projectedNet < 0) {
    warnings.push({
      severity: "high",
      code: "negative_net",
      messageKey: "forecast.warning.negativeNet",
      // value er altid negativ her — formatNumber() rammer minus-prefix natively.
      params: { value: projectedNet },
    });
  }
  if (debtCeiling && debtCeiling > 0) {
    if (debtRatio > RISK_DEBT_YELLOW_RATIO) {
      warnings.push({
        severity: "high",
        code: "debt_near_ceiling",
        messageKey: "forecast.warning.debtNearCeiling",
        params: {
          ratio: Math.round(debtRatio * 100),
          totalDebt,
          ceiling: debtCeiling,
        },
      });
    } else if (debtRatio >= RISK_DEBT_GREEN_RATIO) {
      warnings.push({
        severity: "med",
        code: "debt_growing",
        messageKey: "forecast.warning.debtGrowing",
        params: { ratio: Math.round(debtRatio * 100) },
      });
    }
  }
  if (trendBreaches2Seasons) {
    warnings.push({
      severity: "high",
      code: "debt_trend",
      messageKey: "forecast.warning.debtTrend",
      params: {},
    });
  }
  // Lønbyrde > sponsor er et klassisk varselstegn — manageren tjener mindre på
  // rolig drift end løn koster, så al likviditet skal komme fra præmier eller salg.
  if (Math.abs(projectedSalary) > projectedSponsor && projectedSponsor > 0) {
    warnings.push({
      severity: "med",
      code: "salary_exceeds_sponsor",
      messageKey: "forecast.warning.salaryExceedsSponsor",
      params: {
        salary: Math.abs(projectedSalary),
        sponsor: projectedSponsor,
      },
    });
  }
  return warnings;
}


export const FORECAST_THRESHOLDS = Object.freeze({
  RISK_NET_GREEN_THRESHOLD,
  RISK_NET_RED_THRESHOLD,
  RISK_DEBT_GREEN_RATIO,
  RISK_DEBT_YELLOW_RATIO,
  CONFIDENCE_BAND_PCT,
});

/**
 * Multi-sæson forecast (2026-05-21). Iterativ rolling-forward fra nuværende
 * state. Sæson +1 er præcis (faktisk roster + standings); sæson +2 til +N er
 * estimater baseret på "intet ændrer sig"-antagelse:
 *   - Roster = uændret (vi ved ikke fremtidige transfers)
 *   - Sponsor = den aktive eller valgte aftale, så længe den løber; derefter den
 *     sikre aftale (#8966)
 *   - Salary = sum(riders.salary) — uændret (rytter-værdier justeres dog
 *     i live ved updateRiderValues, men det modellerer vi ikke her)
 *   - Loan-interest = decay: amount_remaining × 0.75 per sæson som proxy for
 *     gradvis afdrag (manager kan også optage nye lån — ikke modelleret)
 *   - Balance ruller frem: balance_{N+1} = balance_N + projected_net_N
 *   - #3236: facilities/staff/akademi = uændret (samme "intet ændrer sig"-
 *     status-quo-antagelse som roster/salary — vi kender ikke fremtidige
 *     facility-opgraderinger/ansættelser/akademi-optag)
 *
 * Sæson 0 (open-beta): forecast giver kun mening fra sæson 1+. Hvis target
 * er sæson 0 returneres tomt array.
 *
 * @param {object} args
 * @param {number} [args.seasonsAhead=1] — 1-5, clamped.
 */
const MAX_SEASONS_AHEAD = 5;
const LOAN_DECAY_FACTOR = 0.75; // proxy for gradvis afdrag

export function computeMultiSeasonForecast({
  team = {},
  boardModifier = 1.0,
  pulloutFactor = 1.0,
  riders = [],
  activeLoans = [],
  debtCeiling = null,
  currentSeasonNumber = null,
  lastSeasonStanding = null,
  lastSeasonStandings = [],
  realizedSeasonPrize = 0,
  seasonsAhead = 1,
  activeContract = null,
  pendingContract = null,
  defaultContract = null,
  defaultContractUnavailable = false,
  // #3236: status-quo over hele horisonten, ligesom roster/salary.
  facilityTracks = [],
  activeStaffSalaries = [],
  academyRiderCount = 0,
  facilitiesEnabled = true,
  // #4385: samme upkeep-model over hele horisonten.
  upkeepPerRaceDay = false,
  // #6936: samme no-upkeep-tilstand over hele horisonten.
  noUpkeep = false,
  // #4025: den, der stopper ved det næste skifte, er væk i alle sæsonerne.
  // Senere pensioner er ikke varslet endnu og gættes ikke.
  retiringRiderIds = new Set(),
}: MultiSeasonOptions = {}) {
  const clamped = Math.max(1, Math.min(MAX_SEASONS_AHEAD, Math.round(Number(seasonsAhead) || 1)));
  const forecasts: Array<ReturnType<typeof computeFinanceForecast> & {
    season_number: number;
    is_estimate: boolean;
    estimate_basis: "actual_state" | "rolling_status_quo";
    starting_balance: number | null;
    ending_balance: number | null;
  }> = [];

  // null = en tidligere sæson kunne ikke beregnes, så resten kan heller ikke.
  // #8966: null = saldoen kendes ikke, så heller ingen slutbalance. Mangler feltet, er den 0.
  const knownStart: number | null = team?.balance === null ? null : (team?.balance ?? 0);
  let rollingBalance: number | null = knownStart;
  let rollingActiveLoans = (activeLoans || []).map((loan) => ({ ...loan }));
  let rollingLastStanding = lastSeasonStanding;
  let rollingLastStandings = lastSeasonStandings;

  for (let i = 0; i < clamped; i++) {
    const targetSeasonNumber = (Number.isInteger(currentSeasonNumber) ? currentSeasonNumber! : 0) + 1 + i;
    const isPrecise = i === 0;

    const rollingTotalDebt = rollingActiveLoans.reduce(
      (sum, loan) => sum + (loan?.amount_remaining || 0),
      0
    );

    const forecast = computeFinanceForecast({
      team: { ...team, balance: rollingBalance },
      boardModifier,
      pulloutFactor,
      riders,
      activeLoans: rollingActiveLoans,
      totalDebt: rollingTotalDebt,
      debtCeiling,
      currentSeasonNumber: targetSeasonNumber - 1,
      targetSeasonNumber,
      lastSeasonStanding: rollingLastStanding,
      lastSeasonStandings: rollingLastStandings,
      // #981: gulvet gælder alle sæsoner — status-quo-antagelsen er at samme
      // roster bevarer den indtjeningsevne den allerede har bevist i år.
      realizedSeasonPrize,
      activeContract,
      pendingContract,
      defaultContract,
      defaultContractUnavailable,
      // #3236: uændret over hele horisonten (status-quo).
      facilityTracks,
      activeStaffSalaries,
      academyRiderCount,
      facilitiesEnabled,
      upkeepPerRaceDay,
      noUpkeep,
      retiringRiderIds,
    });

    const endingBalance: number | null = rollingBalance === null || forecast.projected_net === null
      ? null
      : rollingBalance + forecast.projected_net;

    forecasts.push({
      ...forecast,
      season_number: targetSeasonNumber,
      is_estimate: !isPrecise,
      estimate_basis: isPrecise ? "actual_state" : "rolling_status_quo",
      starting_balance: rollingBalance,
      ending_balance: endingBalance,
    });

    // Roll state forward for næste iteration
    rollingBalance = endingBalance;
    rollingActiveLoans = rollingActiveLoans
      .map((loan) => ({
        ...loan,
        amount_remaining: Math.max(0, Math.round((loan.amount_remaining || 0) * LOAN_DECAY_FACTOR)),
      }))
      .filter((loan) => loan.amount_remaining > 0);
    // Sæson +1's "rank" som proxy for sæson +2's lastSeasonStanding kender
    // vi ikke uden simulation; behold rollingLastStanding uændret (= "samme
    // placering som hidtil"). Hvis vi senere vil have bedre estimat, kan vi
    // bruge median/p50 fra forrige standings — men "status quo" er ærlig.
  }

  const totalNet = forecasts.reduce<number | null>(
    (sum, f) => (sum === null || f.projected_net === null ? null : sum + f.projected_net), 0);
  const startingBalance = knownStart;
  const endingBalance = forecasts.length > 0
    ? forecasts[forecasts.length - 1].ending_balance
    : startingBalance;
  const tierOrder = { green: 0, yellow: 1, red: 2 };
  const worstRiskTier = forecasts.reduce<ForecastRiskTier | null>((worst, f) => {
    if (worst === null || f.risk_tier === null) return null;
    return tierOrder[f.risk_tier] > tierOrder[worst] ? f.risk_tier : worst;
  }, "green");
  const allWarnings = forecasts.flatMap((f, idx) =>
    (f.warnings || []).map((w) => ({ ...w, season_number: f.season_number, is_estimate: idx > 0 }))
  );

  return {
    forecasts,
    summary: {
      seasons_ahead: clamped,
      starting_balance: startingBalance,
      ending_balance: endingBalance,
      total_net: totalNet,
      worst_risk_tier: worstRiskTier,
      from_season: Number.isInteger(currentSeasonNumber) ? currentSeasonNumber! + 1 : null,
      to_season: Number.isInteger(currentSeasonNumber) ? currentSeasonNumber! + clamped : null,
    },
    warnings_all: allWarnings,
  };
}

/**
 * #8966 · Truppen, prognosen regner med: uden ryttere, hvis kontrakt allerede er
 * udløbet, og som kun kører et etapeløb færdigt. Lønkørslen springer dem over, og de
 * kan ikke forlænges. Kaldes med den aktive sæson, ikke den sæson, der regnes frem til.
 */
export function forecastRoster<R extends { id?: unknown; contract_end_season?: number | null; pending_team_id?: string | null }>(
  riders: R[], activeSeasonNumber: number | null, waitingReleaseRiderIds: ReadonlySet<unknown> = new Set(),
): R[] {
  // Samme undtagelse som skiftet: en solgt rytter, der venter på holdskiftet, frigives ikke
  // og lønnes. En rytter med en ventende frigivelse lønnes ikke (#9258).
  return riders.filter((rider) => !waitingReleaseRiderIds.has(rider.id)
    && (rider.pending_team_id || !isContractAwaitingRelease(rider.contract_end_season, activeSeasonNumber)));
}
